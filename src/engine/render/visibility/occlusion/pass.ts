/**
 * Occlusion culling for one World's visibility stage (ADR 0543, 0553): after a view's levels are selected, it picks the
 * occluders (in the frustum and drawn, opaque, with geometry, wide enough on screen; biggest first up to the tier's
 * triangle budget), gathers each drawn group's box as an occludee, runs the core and marks what the buffer proves
 * hidden. It also owns the per-frame view limit, each view's back-off, the core's lazy load, the debug captures and the
 * effective-role rule the Inspector shows. Renderer-neutral; it reads members and groups through the narrow shapes
 * below, so it knows nothing of how membership is kept. Not public API.
 */
import type { QualityTier } from "../../../core/graphics";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import type { ModelMesh } from "../../../scene/models";
import { MeshRenderer } from "../../components";
import type { GroupBounds, RendererBounds } from "../bounds";
import type { SelectionOut } from "../select";
import { LOD_CULLED, type LodMember, type ViewKey, type VisibilityStats, type VisibilityView } from "../types";
import { loadOcclusionCore, type OcclusionCoreLoader, type WasmOcclusionCore } from "./core";
import { occluderGeometry, opaqueMaterial, worldOccluder, type OccluderGeometry, type WorldOccluder } from "./occluders";
import { effectiveOcclusionRole, type EffectiveOcclusionRole } from "./role";

/**
 * One view's last occlusion run for the editor's debug view (ADR 0543 §6): its statistics, the core's buffer and the
 * culled groups' world boxes. Engine types only.
 */
export interface OcclusionDebug {
  readonly key: ViewKey;
  readonly kind: VisibilityView["kind"];
  readonly stats: NonNullable<VisibilityStats["occlusion"]>;
  /** The buffer: 1/w per pixel (0 where nothing was drawn), row by row from the top; null when nothing was rasterised. */
  readonly depth: { readonly width: number; readonly height: number; readonly data: Float32Array } | null;
  /** The culled groups' world boxes, 6 floats each (min xyz, max xyz). */
  readonly culled: Float32Array;
  /** The renderer slots whose triangles went into the buffer (the debug view tints them). */
  readonly occluders: readonly number[];
}

/** A member as occlusion reads it. */
export interface OcclusionMember {
  readonly member: LodMember;
  readonly slot: number;
  readonly group: { readonly index: number } | null;
  readonly bounds: RendererBounds;
  /** The node whose world matrix it draws at, or -1. */
  readonly entity: number;
  /** The meshes its bounds are up to date for. */
  readonly meshes: readonly ModelMesh[] | null | undefined;
}

/** A group as occlusion reads it: lone members have no owner and test with their own bounds. */
export interface OcclusionGroup {
  readonly owner: object | null;
  readonly index: number;
  readonly members: readonly OcclusionMember[];
  readonly bounds: GroupBounds;
}

/** The stage's members and groups this frame. */
export interface OcclusionScene {
  readonly members: readonly OcclusionMember[];
  readonly groups: readonly OcclusionGroup[];
  entryAt(index: number): OcclusionGroup | null;
}

/** A view's back-off (ADR 0543 §4): frames in a row that culled under 10 %, and frames left paused. Kept per view. */
export interface OcclusionBackoff {
  lowFrames: number;
  pausedFrames: number;
}

/** What a renderer could occlude with, for the meshes, material path and material file value it was worked out for. */
interface OccluderInfo {
  readonly meshes: readonly ModelMesh[];
  readonly path: string;
  readonly raw: unknown;
  readonly geometries: OccluderGeometry[];
  readonly triangles: number;
  readonly opaque: boolean;
}

/** A member's cached occluder: its facts, and its triangles in world space for a `tVersion` and meshes. */
interface OccluderCache {
  info: OccluderInfo | null;
  world: { tv: number; meshes: readonly ModelMesh[]; triangles: WorldOccluder } | null;
}

/** Frames of low culling before occlusion pauses, and frames it pauses for (ADR 0543 §4). */
const BACKOFF_FRAMES = 60;

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** @internal One World's occlusion pass. */
export class OcclusionPass {
  /** The core once loaded (ADR 0543 §2): loading starts the first time a view asks for it. */
  private core: WasmOcclusionCore | null = null;
  private loading: Promise<unknown> | null = null;
  /** Views occlusion ran for in the frame `frame` (the tier's `occlusionViews`). */
  private viewsRun = 0;
  private frame = -1;
  /** Per member, its occluder facts and world triangles (dropped with the member). */
  private readonly caches = new WeakMap<OcclusionMember, OccluderCache>();
  /** One view's occluder candidates and their sizes on screen (reused). */
  private candidates: OcclusionMember[] = [];
  private candidateSize: number[] = [];
  private candidateOrder: number[] = [];
  /** Scratch for one view's occluders and occludees, grown as needed. */
  private occ = { triangles: new Float32Array(0), errors: new Float32Array(0), neighbors: new Uint32Array(0), boxes: new Float32Array(0), hidden: new Uint8Array(0), groups: [] as number[] };
  /** Whether runs are kept for `debug`. */
  private capturing = false;
  /** Each view's last run while capturing, by view key (dropped when a run doesn't happen). */
  private readonly captures = new Map<ViewKey, OcclusionDebug>();
  /** Whether the scene view asks for occlusion: it then keeps one of the tier's `occlusionViews` for itself. */
  private sceneReserved = false;
  /** The last view occlusion ran for, and its buffer height (the width test of `roleOf`). */
  private last: { view: VisibilityView; height: number } | null = null;

  constructor(
    private readonly world: World,
    private readonly loadCore: OcclusionCoreLoader = loadOcclusionCore,
  ) {}

  /** Keep (or stop keeping, dropping what was kept) each run for `debug`. */
  setCapture(capture: boolean): void {
    this.capturing = capture;
    if (!capture) this.captures.clear();
  }

  /** Whether the scene view, drawn now, asks for occlusion (it reserves one of the tier's views); false once it's gone. */
  reserveForSceneView(reserve: boolean): void {
    this.sceneReserved = reserve;
  }

  /** A view's last run while capturing: the scene view's, else `preferred`'s (the main camera), else any. */
  debug(preferred: ViewKey | undefined): OcclusionDebug | null {
    let main: OcclusionDebug | null = null, any: OcclusionDebug | null = null;
    for (const d of this.captures.values()) {
      if (d.kind === "sceneView") return d;
      if (d.key === preferred) main = d;
      any ??= d;
    }
    return main ?? any;
  }

  /** Forget a view's capture. */
  forget(key: ViewKey): void {
    this.captures.delete(key);
  }

  dispose(): void {
    this.captures.clear();
  }

  /**
   * Occlusion for one view after selection (`frame`: the stage's gather generation): marks groups the buffer proves
   * hidden with 2 in `out.hidden` (1 is off-screen). Runs for perspective views that ask for it, on tiers with a buffer,
   * for at most the tier's `occlusionViews` views per frame (the first selected first), unless backed off; until the
   * core has loaded (lazily, here) the view draws unculled. Returns its statistics, or null when it didn't run.
   */
  run(view: VisibilityView, scene: OcclusionScene, out: SelectionOut, backoff: OcclusionBackoff, tier: Readonly<QualityTier>, frame: number): VisibilityStats["occlusion"] {
    const stats = this.occlude(view, scene, out, backoff, tier, frame);
    if (!stats) this.captures.delete(view.key);
    return stats;
  }

  private occlude(view: VisibilityView, scene: OcclusionScene, out: SelectionOut, backoff: OcclusionBackoff, tier: Readonly<QualityTier>, frame: number): VisibilityStats["occlusion"] {
    if (!view.occlusion || view.projection !== "perspective" || tier.occlusionBuffer === "off" || tier.occluderBudget <= 0) return null;
    if (this.frame !== frame) {
      this.frame = frame;
      this.viewsRun = 0;
    }
    // The scene view, while its toggle is on, keeps one of the tier's views for itself (ADR 0543 §4): an editor World's
    // main camera, selected first each frame, would otherwise take the only one.
    const limit = view.kind !== "sceneView" && this.sceneReserved ? tier.occlusionViews - 1 : tier.occlusionViews;
    if (this.viewsRun >= limit) return null;
    const [width, height] = tier.occlusionBuffer === "high" ? [320, 180] : [256, 128];
    const core = this.core;
    if (!core) {
      this.loading ??= this.loadCore(width, height).then((load) => {
        if (load.status === "ready") this.core = load.core;
      });
      return null;
    }
    if (backoff.pausedFrames > 0) {
      backoff.pausedFrames--;
      return null;
    }
    this.viewsRun++;
    core.resize(width, height);
    const start = performance.now();
    const world = this.world;
    const ex = view.position[0], ey = view.position[1], ez = view.position[2];
    this.last = { view, height };
    // 1–2. Occluders: in the frustum and drawn, opaque, with geometry; "auto" ones only while at least 2 buffer pixels
    // wide; biggest on screen first, up to the tier's triangle budget.
    const candidates = this.candidates, sizes = this.candidateSize, order = this.candidateOrder;
    candidates.length = 0;
    sizes.length = 0;
    for (const m of scene.members) {
      const role = m.member.occlusion;
      if ((role !== "auto" && role !== "occluder") || !(m.member instanceof MeshRenderer)) continue;
      const g = m.group!.index;
      if (out.hidden[g] || out.levels[g] === LOD_CULLED || !m.meshes || !m.bounds.hasLocal) continue;
      const info = this.infoOf(m, m.member, m.meshes);
      const widthPx = role === "auto" ? occluderWidthPx(m.bounds, view, height) : null;
      if (!effectiveOcclusionRole(role, { geometry: info.geometries.length > 0, opaque: info.opaque, widthPx }).occluder) continue;
      const s = m.bounds.sphere;
      const dx = s[0] - ex, dy = s[1] - ey, dz = s[2] - ez;
      const d = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) - s[3], view.near);
      candidates.push(m);
      sizes.push(s[3] / d);
    }
    order.length = candidates.length;
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((a, b) => sizes[b] - sizes[a]);
    const scratch = this.occ;
    let budget = tier.occluderBudget, n = 0, occluders = 0;
    const occluderSlots: number[] = [];
    for (const i of order) {
      const m = candidates[i];
      const cache = this.caches.get(m)!;
      const info = cache.info!;
      if (info.triangles > budget) continue;
      budget -= info.triangles;
      const tv = m.entity >= 0 ? world.tVersion[m.entity] : 0;
      if (!cache.world || cache.world.tv !== tv || cache.world.meshes !== m.meshes) {
        const mat = m.entity >= 0 ? world.worldMatrix(m.entity) : IDENTITY;
        cache.world = { tv, meshes: m.meshes!, triangles: worldOccluder(info.geometries, mat, m.entity >= 0 ? m.entity * 16 : 0) };
      }
      const wo = cache.world.triangles;
      this.growOccluders(n + wo.count);
      scratch.triangles.set(wo.triangles, n * 9);
      scratch.errors.set(wo.errors, n);
      for (let k = 0; k < wo.count * 3; k++) {
        const nb = wo.neighbors[k];
        scratch.neighbors[n * 3 + k] = nb === 0xffffffff ? nb : nb + n;
      }
      n += wo.count;
      occluders++;
      if (this.capturing) occluderSlots.push(m.slot);
    }
    // 5. Occludees: each drawn group once with its bounds (a lone renderer with its own), unless a member is "none".
    // Without an occluder nothing can be hidden: skip gathering them.
    const groups = scratch.groups;
    groups.length = 0;
    if (n > 0) for (const g of scene.groups) {
      const i = g.index;
      if (out.hidden[i] || out.levels[i] === LOD_CULLED || !g.members.length) continue;
      let testable = true, any = false;
      for (const m of g.members) {
        if (m.member.occlusion === "none") testable = false;
        if (m.bounds.hasLocal) any = true;
      }
      if (!testable || !any) continue;
      groups.push(i);
    }
    this.growBoxes(groups.length);
    for (let k = 0; k < groups.length; k++) {
      const g = scene.entryAt(groups[k])!;
      const b = g.owner ? g.bounds.world : g.members[0].bounds.world;
      scratch.boxes.set(b.subarray(0, 6), k * 6);
    }
    const hidden = scratch.hidden.subarray(0, groups.length);
    hidden.fill(0);
    let culled = 0, tested = 0, rasterised = false;
    if (n > 0 && groups.length > 0) {
      rasterised = true;
      const result = core.occlude(view, { near: view.near, far: view.far, sx: view.sx, sy: view.sy, eye: view.position }, scratch.triangles.subarray(0, n * 9), scratch.errors.subarray(0, n), scratch.neighbors.subarray(0, n * 3), scratch.boxes.subarray(0, groups.length * 6), hidden);
      tested = result.tested;
      for (let k = 0; k < groups.length; k++) {
        if (!hidden[k]) continue;
        out.hidden[groups[k]] = 2;
        culled++;
      }
    }
    // Back-off: under 10 % culled for 60 frames in a row pauses it for 60, then it retries for one frame.
    if (culled < 0.1 * Math.max(1, groups.length)) {
      if (++backoff.lowFrames >= BACKOFF_FRAMES) {
        backoff.pausedFrames = BACKOFF_FRAMES;
        backoff.lowFrames = BACKOFF_FRAMES - 1;
      }
    } else backoff.lowFrames = 0;
    const stats = { occluders, triangles: n, tested, culled, ms: performance.now() - start };
    if (this.capturing) {
      const boxes = new Float32Array(culled * 6);
      for (let k = 0, c = 0; k < groups.length; k++) if (hidden[k]) boxes.set(scratch.boxes.subarray(k * 6, k * 6 + 6), 6 * c++);
      this.captures.set(view.key, { key: view.key, kind: view.kind, stats, depth: rasterised ? core.depth() : null, culled: boxes, occluders: occluderSlots });
    }
    return stats;
  }

  /**
   * What a member's `occlusion` does now (ADR 0543 §3, §6; the Inspector shows it): occluder and occludee, or occludee
   * only and why. `entry` is the member as the stage holds it (null while it holds none); the width test uses the last
   * view occlusion ran for, and passes before any.
   */
  roleOf(member: LodMember, entry: OcclusionMember | null): EffectiveOcclusionRole {
    if (!(member instanceof MeshRenderer)) return occlusionRoleWithout(member);
    const meshes = entry?.meshes ?? member.lodMeshes();
    if (!meshes) return effectiveOcclusionRole(member.occlusion, { geometry: false, opaque: false, widthPx: null });
    const info = entry ? this.infoOf(entry, member, meshes) : occluderFacts(member, meshes);
    const last = this.last;
    const widthPx = entry && last && entry.bounds.hasLocal ? occluderWidthPx(entry.bounds, last.view, last.height) : null;
    return effectiveOcclusionRole(member.occlusion, { geometry: info.geometries.length > 0, opaque: info.opaque, widthPx });
  }

  /** A member's occluder facts, worked out again when its meshes or material change. */
  private infoOf(m: OcclusionMember, r: MeshRenderer, meshes: readonly ModelMesh[]): OccluderInfo {
    let cache = this.caches.get(m);
    if (!cache) this.caches.set(m, (cache = { info: null, world: null }));
    const info = cache.info;
    const { path, raw } = materialOf(r);
    if (info && info.meshes === meshes && info.path === path && info.raw === raw) return info;
    return (cache.info = occluderFacts(r, meshes));
  }

  private growOccluders(n: number): void {
    const s = this.occ;
    if (s.errors.length >= n) return;
    const size = Math.max(n, s.errors.length * 2, 1024);
    const t = new Float32Array(size * 9), e = new Float32Array(size), nb = new Uint32Array(size * 3);
    t.set(s.triangles);
    e.set(s.errors);
    nb.set(s.neighbors);
    s.triangles = t;
    s.errors = e;
    s.neighbors = nb;
  }

  private growBoxes(m: number): void {
    const s = this.occ;
    if (s.hidden.length >= m) return;
    const size = Math.max(m, s.hidden.length * 2, 256);
    s.boxes = new Float32Array(size * 6);
    s.hidden = new Uint8Array(size);
  }
}

/**
 * What a member's `occlusion` does in a World without the stage (ADR 0543 §6): the same rule as `roleOf` without the
 * width test, since nothing has been drawn with occlusion to measure it by.
 */
export function occlusionRoleWithout(member: LodMember): EffectiveOcclusionRole {
  // Skinned meshes (and any member type but MeshRenderer) are occludees only (ADR 0543 §3).
  if (!(member instanceof MeshRenderer)) return effectiveOcclusionRole(member.occlusion, { skinned: true, geometry: false, opaque: false, widthPx: null });
  const meshes = member.lodMeshes();
  if (!meshes) return effectiveOcclusionRole(member.occlusion, { geometry: false, opaque: false, widthPx: null });
  const info = occluderFacts(member, meshes);
  return effectiveOcclusionRole(member.occlusion, { geometry: info.geometries.length > 0, opaque: info.opaque, widthPx: null });
}

/** A renderer's slot 0 material asset path (empty: the models' own surfaces) and the asset's parsed value now. */
function materialOf(r: MeshRenderer): { path: string; raw: unknown } {
  const path = r.materials[0] || r.material;
  let raw: unknown = null;
  if (path) {
    try {
      raw = Assets.get(path);
    } catch {
      raw = undefined;
    }
  }
  return { path, raw };
}

/** What a renderer drawing `meshes` could occlude with (ADR 0543 §3): its meshes' occluder geometry, their triangles, and whether its material is opaque. */
function occluderFacts(r: MeshRenderer, meshes: readonly ModelMesh[]): OccluderInfo {
  const { path, raw } = materialOf(r);
  const geometries: OccluderGeometry[] = [];
  let triangles = 0;
  for (const mesh of meshes) {
    const geo = occluderGeometry(mesh);
    if (geo) {
      geometries.push(geo);
      triangles += geo.indices.length / 3;
    }
  }
  return { meshes, path, raw, geometries, triangles, opaque: opaqueMaterial(path, meshes) };
}

/** A renderer's narrowest world-box side on screen, in pixels of a buffer `height` high (the width test, ADR 0543 §3). */
function occluderWidthPx(b: RendererBounds, view: VisibilityView, height: number): number {
  const s = b.sphere, w = b.world;
  const d = Math.max(Math.hypot(s[0] - view.position[0], s[1] - view.position[1], s[2] - view.position[2]) - s[3], view.near);
  const narrowest = Math.min(w[3] - w[0], w[4] - w[1], w[5] - w[2]);
  return (narrowest / d) * view.sy * (height / 2);
}
