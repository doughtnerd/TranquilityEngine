/**
 * Occlusion culling for one World's visibility stage (ADR 0543, 0553): after a view's levels are selected, it picks the
 * occluders (in the frustum and drawn, not dissolving in from nothing, opaque, with geometry, wide enough on screen;
 * biggest first up to the tier's triangle budget), gathers each drawn group's box as an occludee, runs the core and marks what the buffer proves
 * hidden. It also owns the per-frame view limit, each view's back-off, the core's lazy load, the debug captures and the
 * effective-role rule the Inspector shows. Renderer-neutral; it reads members and groups through the narrow shapes
 * below, so it knows nothing of how membership is kept. Not public API.
 *
 * HLOD proxies (ADR 0786 §2.4 "Occlusion", T22) occlude too: each proxy drawn whole this frame (its selection opacity
 * 1; a fading one may show what it hides) adds its meshes' stand-ins (`occluderGeometry`: the trimmed stand-in its entry
 * carries, else a mesh of up to 512 triangles itself) at `origin − O`, after the renderers and within the triangle
 * budget they left. A merged proxy's mesh occludes when its material asset is opaque; an approximate proxy's always
 * (it draws opaque). They aren't occludees: a proxy has no group.
 */
import type { QualityTier } from "../../../core/graphics";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import { materialSlots, modelLoadVersion, type ModelMesh } from "../../../scene/models";
import { MeshRenderer } from "../../components";
import type { GroupBounds, RendererBounds } from "../bounds";
import type { SelectionOut } from "../select";
import { LOD_CULLED, type LodMember, type ViewKey, type VisibilityStats, type VisibilityView } from "../types";
import { loadOcclusionCore, type OcclusionCoreLoader, type WasmOcclusionCore } from "./core";
import { occluderGeometry, occluderParts, opaqueMaterial, slotMaterialPath, worldOccluder, type OccluderGeometry, type WorldOccluder } from "./occluders";
import { sortIndicesDescending } from "../../../core/sortIndices";
import { effectiveOcclusionRole, type EffectiveOcclusionRole } from "./role";
import { renderSpace, type RenderOriginFrame } from "../../renderOrigin";
import { hlodProxiesOf, type HlodProxyDecoded } from "../../hlod/proxies";
import { OcclusionRemote, occlusionWorker, type OcclusionPort, type OcclusionReply, type OcclusionRequest } from "./remote";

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
  /** Grows when members join, leave or change group: group indices hold while it's the same (ADR 0795's answers). */
  readonly version: number;
  readonly members: readonly OcclusionMember[];
  readonly groups: readonly OcclusionGroup[];
  entryAt(index: number): OcclusionGroup | null;
  /** A member's entry, or undefined while it has none. */
  memberOf(member: LodMember): OcclusionMember | undefined;
}

/** A view's back-off (ADR 0543 §4): frames in a row that culled under 10 %, and frames left paused. Kept per view. */
export interface OcclusionBackoff {
  lowFrames: number;
  pausedFrames: number;
}

/** A view's occlusion statistics as a run fills them (`VisibilityStats["occlusion"]`): the caller's record, reused. */
export type OcclusionStatsRecord = { -readonly [K in keyof NonNullable<VisibilityStats["occlusion"]>]: NonNullable<VisibilityStats["occlusion"]>[K] };

/** A material slot as a renderer's occluder was worked out with: its surface's name, its material asset and that file's value. */
interface SlotFacts {
  readonly name: string;
  readonly path: string;
  readonly raw: unknown;
}

/** What a renderer could occlude with, for the meshes and the material of every slot it was worked out for. */
interface OccluderInfo {
  readonly meshes: readonly ModelMesh[];
  readonly slots: readonly SlotFacts[];
  readonly geometries: readonly OccluderGeometry[];
  readonly triangles: number;
  readonly opaque: boolean;
}

/** A member's cached occluder: its facts, and those facts' triangles in world space for a `tVersion`. */
interface OccluderCache {
  info: OccluderInfo | null;
  /** The facts epoch `info` was last checked at (`factsEpoch`): while it holds, the check is skipped (ADR 0801). */
  epoch: number;
  world: { tv: number; origin: number; info: OccluderInfo; triangles: WorldOccluder } | null;
}

/** Frames of low culling before occlusion pauses, and frames it pauses for (ADR 0543 §4). */
const BACKOFF_FRAMES = 60;

/**
 * A worker's answer older than this many gathers isn't applied (ADR 0795), nor one sent from an eye this far away or a
 * direction this far turned (a camera cut, where Unreal drops its last frame's occlusion too): the view then draws what
 * selection kept.
 */
const ANSWER_AGE = 3;
const CUT_DISTANCE = 4;
const CUT_COS = Math.cos((25 * Math.PI) / 180);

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
  private candidateSize = new Float64Array(64);
  private candidateOrder = new Int32Array(64);
  private sortScratch = new Int32Array(64);
  /** How many `candidates` this run has. */
  private candidateCount = 0;
  /** The merge sort's scratch, and the facts the role rule reads per candidate (reused: no object a candidate). */
  private readonly facts = { geometry: false, opaque: false, widthPx: null };
  // Its fields in another order: the same order would share `facts`' shape, where `widthPx` holds null, and box each
  // width written.
  private readonly measured = { widthPx: 0.5, geometry: false, opaque: false };
  /** The camera the core reads, refilled per run; this run's statistics, a new record only while capturing. */
  private readonly camera = { near: 0, far: 0, sx: 1, sy: 1, eye: [0, 0, 0] as readonly [number, number, number] };
  /** This run's occluders (`gatherOccluders`). */
  private occluderCount = 0;
  /** The slots of this run's occluders, while capturing. */
  private occluderSlots: number[] = [];
  /** Scratch for one view's occluders and occludees, grown as needed. */
  private occ = { triangles: new Float32Array(0), errors: new Float32Array(0), neighbors: new Uint32Array(0), boxes: new Float32Array(0), hidden: new Uint8Array(0), groups: [] as number[] };
  /** Whether runs are kept for `debug`. */
  private capturing = false;
  /** Each view's last run while capturing, by view key (dropped when a run doesn't happen). */
  private readonly captures = new Map<ViewKey, OcclusionDebug>();
  /** Whether the scene view asks for occlusion: it then keeps one of the tier's `occlusionViews` for itself. */
  private sceneReserved = false;
  /** Each HLOD proxy mesh's occluder in render space, for the origin epoch it was made at (null: it doesn't occlude). */
  private readonly proxyOccluders = new WeakMap<ModelMesh, { origin: number; triangles: WorldOccluder } | null>();
  private readonly proxyMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** The last view occlusion ran for, and its buffer height (the width test of `roleOf`). */
  private lastView: VisibilityView | null = null;
  private lastHeight = 0;

  /** The worker the latent runs use (ADR 0795): undefined until the first, null where there is none. */
  private remote: OcclusionRemote | null | undefined;
  /** The last request's occluders and triangles, reported while the next is in flight. */
  private sentOccluders = 0;
  private sentTriangles = 0;
  private readonly forward = new Float64Array(3);
  /**
   * ADR 0800: per group index, 1 when the group can be an occludee (no member is "none", one has bounds), kept from
   * frame to frame and worked out again for the groups whose renderers reported a change; every group when membership
   * was rebuilt, a model load started or settled, or the change log fell behind. Groups with other member types are read
   * each frame (`polled`).
   */
  private testable = new Uint8Array(0);
  private testableVersion = -1;
  private testableLoads = -1;
  private testableRead = -1;
  private readonly polled: OcclusionGroup[] = [];
  /** ADR 0801: a worker run's occluders, as their kept triangle lists, and what it sends (refilled each run). */
  private readonly refs: WorldOccluder[] = [];
  private readonly gathered: { occluders: readonly WorldOccluder[]; count: number; boxes: Float32Array; groups: readonly number[] } = { occluders: this.refs, count: 0, boxes: new Float32Array(0), groups: [] };
  /**
   * ADR 0801: occluder facts are checked against their renderer's material once per epoch. The epoch grows when the
   * assets may have changed or the change log fell behind; a renderer that reported a change has its own check redone.
   */
  private factsEpoch = 0;
  private factsAssets = -1;
  private factsRead = -1;

  constructor(
    private readonly world: World,
    private readonly loadCore: OcclusionCoreLoader = loadOcclusionCore,
    private readonly makeWorker: () => OcclusionPort<OcclusionReply, OcclusionRequest> | null = occlusionWorker,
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
    this.remote?.forget(key);
  }

  dispose(): void {
    this.captures.clear();
    this.remote?.dispose();
    this.remote = null;
  }

  /**
   * Occlusion for one view after selection (`frame`: the stage's gather generation): marks groups the buffer proves
   * hidden with 2 in `out.hidden` (1 is off-screen). Runs for perspective views that ask for it, on tiers with a buffer,
   * for at most the tier's `occlusionViews` views per frame (the first selected first), unless backed off; until the
   * core has loaded (lazily, here) the view draws unculled. Returns its statistics, or null when it didn't run.
   *
   * `latent` (ADR 0795): the World steps and draws every frame, so the view may apply the answer a worker gave to last
   * frame's request rather than wait for this frame's; where the page has a worker (and debug captures are off) the raster
   * and tests then leave this thread.
   */
  run(view: VisibilityView, scene: OcclusionScene, out: SelectionOut, backoff: OcclusionBackoff, tier: Readonly<QualityTier>, frame: number, into: OcclusionStatsRecord, latent = false): OcclusionStatsRecord | null {
    const stats = this.occlude(view, scene, out, backoff, tier, frame, into, latent);
    if (!stats) this.captures.delete(view.key);
    return stats;
  }

  private occlude(view: VisibilityView, scene: OcclusionScene, out: SelectionOut, backoff: OcclusionBackoff, tier: Readonly<QualityTier>, frame: number, into: OcclusionStatsRecord, latent: boolean): OcclusionStatsRecord | null {
    if (!view.occlusion || view.projection !== "perspective" || tier.occlusionBuffer === "off" || tier.occluderBudget <= 0) return null;
    if (this.frame !== frame) {
      this.frame = frame;
      this.viewsRun = 0;
    }
    // The scene view, while its toggle is on, keeps one of the tier's views for itself (ADR 0543 §4): an editor World's
    // main camera, selected first each frame, would otherwise take the only one.
    const limit = view.kind !== "sceneView" && this.sceneReserved ? tier.occlusionViews - 1 : tier.occlusionViews;
    if (this.viewsRun >= limit) return null;
    const high = tier.occlusionBuffer === "high";
    const width = high ? 320 : 256, height = high ? 180 : 128;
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
    const remote = latent && !this.capturing ? this.remoteFor() : null;
    if (remote) return this.occludeRemote(remote, view, scene, out, backoff, tier, frame, into, width, height);
    core.resize(width, height);
    // The run's start time, kept in the caller's record rather than a local: fewer numbers live across calls.
    into.ms = performance.now();
    const world = this.world;
    this.lastView = view;
    this.lastHeight = height;
    // 1–2. Occluders: in the frustum and drawn, opaque, with geometry; "auto" ones only while at least 2 buffer pixels
    // wide; biggest on screen first, up to the tier's triangle budget.
    const nc = this.gatherCandidates(view, scene, out, height);
    sortIndicesDescending(this.candidateOrder, nc, this.candidateSize, this.sortScratch);
    const scratch = this.occ;
    const capturing = this.capturing;
    const occluderSlots = capturing ? (this.occluderSlots = []) : this.occluderSlots;
    const n = this.gatherOccluders(tier, capturing);
    const occluders = this.occluderCount;
    // 5. Occludees.
    const ng = n > 0 ? this.gatherOccludees(scene, out) : this.clearOccludees();
    const groups = scratch.groups;
    const hidden = scratch.hidden;
    hidden.fill(0, 0, groups.length);
    let culled = 0, tested = 0, rasterised = false;
    if (n > 0 && groups.length > 0) {
      rasterised = true;
      const camera = this.camera;
      camera.near = view.near;
      camera.far = view.far;
      camera.sx = view.sx;
      camera.sy = view.sy;
      camera.eye = view.position;
      const result = core.occlude(view, camera, scratch.triangles, scratch.errors, scratch.neighbors, scratch.boxes, hidden, n, groups.length);
      tested = result.tested;
      for (let k = 0; k < groups.length; k++) {
        if (!hidden[k]) continue;
        out.hidden[groups[k]] = 2;
        culled++;
      }
    }
    backOff(backoff, culled, groups.length);
    // The caller's record, refilled each run (the service keeps one per view); a capture keeps a copy of its own.
    const stats = into;
    stats.occluders = occluders;
    stats.triangles = n;
    stats.tested = tested;
    stats.culled = culled;
    stats.ms = performance.now() - stats.ms;
    if (capturing) {
      const boxes = new Float32Array(culled * 6);
      for (let k = 0, c = 0; k < groups.length; k++) if (hidden[k]) boxes.set(scratch.boxes.subarray(k * 6, k * 6 + 6), 6 * c++);
      this.captures.set(view.key, { key: view.key, kind: view.kind, stats: { ...stats }, depth: rasterised ? core.depth() : null, culled: boxes, occluders: occluderSlots });
    }
    return stats;
  }

  /** The worker's runs, made on the first latent run; null where the page has none or its core can't load. */
  private remoteFor(): OcclusionRemote | null {
    if (this.remote === undefined) {
      const port = this.makeWorker();
      this.remote = port ? new OcclusionRemote(port) : null;
    }
    if (this.remote?.unsupported) {
      this.remote.dispose();
      this.remote = null;
    }
    return this.remote;
  }

  /**
   * A latent run (ADR 0795): sends this frame's occluders and occludees to the worker unless the view's last request is
   * still there, then marks what the latest answer proved hidden, where it still applies (`ANSWER_AGE`, a cut, the same
   * membership) and the group is still drawn. The request is gathered first: it reads `out.hidden` before the answer
   * marks it, so what the last answer hid is tested again. The view's back-off counts the frames an answer applied in.
   */
  private occludeRemote(remote: OcclusionRemote, view: VisibilityView, scene: OcclusionScene, out: SelectionOut, backoff: OcclusionBackoff, tier: Readonly<QualityTier>, frame: number, into: OcclusionStatsRecord, width: number, height: number): OcclusionStatsRecord {
    into.ms = performance.now();
    this.lastView = view;
    this.lastHeight = height;
    let nothingToTest = false;
    if (!remote.inFlight(view.key)) {
      const nc = this.gatherCandidates(view, scene, out, height);
      sortIndicesDescending(this.candidateOrder, nc, this.candidateSize, this.sortScratch);
      const n = this.gatherOccluders(tier, false, true);
      const ng = n > 0 ? this.gatherOccludees(scene, out) : this.clearOccludees();
      this.sentOccluders = this.occluderCount;
      this.sentTriangles = n;
      if (n > 0 && ng > 0) {
        const camera = this.camera;
        camera.near = view.near;
        camera.far = view.far;
        camera.sx = view.sx;
        camera.sy = view.sy;
        camera.eye = view.position;
        const g = this.gathered;
        g.count = this.refs.length;
        g.boxes = this.occ.boxes;
        g.groups = this.occ.groups;
        remote.send(view.key, frame, scene.version, view, camera, width, height, g, n);
      } else nothingToTest = true;
    }
    let culled = 0, tested = 0, total = 0;
    const a = remote.answer(view.key);
    if (a && a.version === scene.version && frame - a.frame <= ANSWER_AGE && !this.cut(a.eye, a.forward, view)) {
      tested = a.tested;
      total = a.m;
      const hidden = a.hidden, groups = a.groups, oh = out.hidden, ol = out.levels;
      for (let k = 0; k < a.m; k++) {
        if (!hidden[k]) continue;
        const g = groups[k]!;
        if (oh[g] || ol[g] === LOD_CULLED) continue;
        oh[g] = 2;
        culled++;
      }
      // Only an answer is judged. A frame without one (the first, one after a cut, and the retry after a pause, whose
      // answer comes a frame later) says nothing about how much occlusion hides: counted as a low frame, the retry
      // paused the view again before its answer arrived, and a view that had backed off never woke.
      backOff(backoff, culled, total);
    } else if (nothingToTest) backOff(backoff, 0, 0); // no occluders or nothing to hide: a low frame, as on this thread
    into.occluders = this.sentOccluders;
    into.triangles = this.sentTriangles;
    into.tested = tested;
    into.culled = culled;
    into.ms = performance.now() - into.ms;
    return into;
  }

  /** Whether `view` is a cut from an answer's eye and direction (`CUT_DISTANCE`, `CUT_COS`). */
  private cut(eye: Float64Array, forward: Float64Array, view: VisibilityView): boolean {
    const p = view.position;
    const dx = p[0] - eye[0]!, dy = p[1] - eye[1]!, dz = p[2] - eye[2]!;
    if (dx * dx + dy * dy + dz * dz > CUT_DISTANCE * CUT_DISTANCE) return true;
    const vp = view.viewProjection, f = this.forward;
    const l = Math.hypot(vp[3]!, vp[7]!, vp[11]!) || 1;
    f[0] = vp[3]! / l;
    f[1] = vp[7]! / l;
    f[2] = vp[11]! / l;
    return f[0] * forward[0]! + f[1] * forward[1]! + f[2] * forward[2]! < CUT_COS;
  }

  /**
   * This run's occluders, biggest first, up to `budget` triangles: into the scratch, or (`byRef`, for the worker, ADR
   * 0801) as their kept triangle lists into `refs`. Returns the triangles (`occluderCount`: the occluders).
   */
  private gatherOccluders(tier: Readonly<QualityTier>, capturing: boolean, byRef = false): number {
    this.refs.length = 0;
    let budget = tier.occluderBudget;
    const world = this.world, candidates = this.candidates, order = this.candidateOrder, occluderSlots = this.occluderSlots;
    const space = renderSpace(world);
    let n = 0, occluders = 0;
    for (let o = 0, nc = this.candidateCount; o < nc; o++) {
      const m = candidates[order[o]!]!;
      const cache = this.caches.get(m)!;
      const info = cache.info!;
      if (info.triangles > budget) continue;
      budget -= info.triangles;
      const tv = m.entity >= 0 ? world.tVersion[m.entity] : 0;
      // ADR 0786 §3.2: the triangles are render space; a rebase remakes them, as a move does.
      const origin = space.frame.epoch;
      if (!cache.world || cache.world.tv !== tv || cache.world.info !== info || cache.world.origin !== origin) {
        const mat = m.entity >= 0 ? space.matrix(world, m.entity) : IDENTITY;
        cache.world = { tv, origin, info, triangles: worldOccluder(info.geometries, mat, m.entity >= 0 ? m.entity * 16 : 0) };
      }
      const wo = cache.world.triangles;
      if (byRef) this.refs.push(wo);
      else this.copyOccluder(wo, n);
      n += wo.count;
      occluders++;
      if (capturing) occluderSlots.push(m.slot);
    }
    this.occluderCount = occluders;
    return this.gatherProxyOccluders(n, budget, byRef);
  }

  /** One occluder's triangles into the scratch at triangle `n`, its neighbours rebased. */
  private copyOccluder(wo: WorldOccluder, n: number): void {
    const scratch = this.occ;
    this.growOccluders(n + wo.count);
    scratch.triangles.set(wo.triangles, n * 9);
    scratch.errors.set(wo.errors, n);
    for (let k = 0; k < wo.count * 3; k++) {
      const nb = wo.neighbors[k]!;
      scratch.neighbors[n * 3 + k] = nb === 0xffffffff ? nb : nb + n;
    }
  }

  /** The HLOD proxies drawn whole this frame, appended to the run's occluders within `budget` triangles (module comment). */
  private gatherProxyOccluders(n: number, budget: number, byRef: boolean): number {
    const proxies = hlodProxiesOf(this.world);
    const decoded = proxies.decoded, opacity = proxies.opacity;
    if (decoded.length === 0) return n;
    const frame = renderSpace(this.world).frame;
    for (let i = 0; i < decoded.length; i++) {
      const p = decoded[i];
      if (!p || i >= opacity.length || opacity[i]! < 1) continue;
      for (let k = 0; k < p.meshes.length; k++) {
        const mesh = p.meshes[k]!;
        let cached = this.proxyOccluders.get(mesh);
        if (cached === undefined || (cached !== null && cached.origin !== frame.epoch)) {
          cached = this.proxyOccluder(p, k, frame);
          this.proxyOccluders.set(mesh, cached);
        }
        if (!cached || cached.triangles.count > budget) continue;
        const wo = cached.triangles;
        budget -= wo.count;
        if (byRef) this.refs.push(wo);
        else this.copyOccluder(wo, n);
        n += wo.count;
        this.occluderCount++;
      }
    }
    return n;
  }

  /** Proxy `p`'s mesh `k` as an occluder at its origin in `frame`'s render space, or null when it doesn't occlude. */
  private proxyOccluder(p: HlodProxyDecoded, k: number, frame: RenderOriginFrame): { origin: number; triangles: WorldOccluder } | null {
    const mesh = p.meshes[k]!;
    const geometry = occluderGeometry(mesh);
    if (!geometry) return null;
    if (!p.header.baked && !opaqueMaterial(p.header.materials[k] ?? "", [mesh])) return null;
    const m = this.proxyMatrix, o = p.header.origin;
    m[12] = o[0] - frame.x;
    m[13] = o[1] - frame.y;
    m[14] = o[2] - frame.z;
    return { origin: frame.epoch, triangles: worldOccluder([geometry], m, 0) };
  }

  /**
   * This run's occludees: each drawn group once with its bounds (a lone renderer with its own), unless a member is
   * "none"; their indices into `occ.groups`, their boxes into `occ.boxes`. Returns how many. (Without an occluder
   * nothing can be hidden: `clearOccludees` instead.)
   */
  private gatherOccludees(scene: OcclusionScene, out: SelectionOut): number {
    const scratch = this.occ;
    const groups = scratch.groups;
    let ng = 0;
    const testable = this.refreshTestable(scene), hidden = out.hidden, levels = out.levels;
    for (let i = 0; i < testable.length; i++) {
      if (!testable[i] || hidden[i] || levels[i] === LOD_CULLED) continue;
      if (ng < groups.length) groups[ng] = i;
      else groups.push(i);
      ng++;
    }
    if (groups.length !== ng) groups.length = ng;
    this.growBoxes(groups.length);
    for (let k = 0; k < groups.length; k++) {
      const g = scene.entryAt(groups[k])!;
      const b = g.owner ? g.bounds.world : g.members[0].bounds.world;
      const boxes = scratch.boxes, o = k * 6;
      boxes[o] = b[0]!;
      boxes[o + 1] = b[1]!;
      boxes[o + 2] = b[2]!;
      boxes[o + 3] = b[3]!;
      boxes[o + 4] = b[4]!;
      boxes[o + 5] = b[5]!;
    }
    return ng;
  }

  /** Starts a new facts epoch when the assets changed, or redoes the check of the renderers that reported a change. */
  private refreshFacts(scene: OcclusionScene): void {
    const changes = MeshRenderer._changes, assets = Assets._version;
    if (assets !== this.factsAssets || !changes.readable(this.factsRead)) {
      this.factsEpoch++;
      this.factsAssets = assets;
    } else {
      for (let p = this.factsRead; p < changes.end; p++) {
        const m = scene.memberOf(changes.at(p));
        const cache = m && this.caches.get(m);
        if (cache) cache.epoch = -1;
      }
    }
    this.factsRead = changes.end;
  }

  /** The groups that can be occludees (`testable`), brought up to date. */
  private refreshTestable(scene: OcclusionScene): Uint8Array {
    const changes = MeshRenderer._changes, loads = modelLoadVersion();
    let t = this.testable;
    if (scene.version !== this.testableVersion || loads !== this.testableLoads || !changes.readable(this.testableRead)) {
      const groups = scene.groups;
      let n = 0;
      for (let k = 0; k < groups.length; k++) n = Math.max(n, groups[k]!.index + 1);
      if (t.length !== n) t = this.testable = new Uint8Array(n);
      else t.fill(0);
      this.polled.length = 0;
      for (let k = 0; k < groups.length; k++) {
        const g = groups[k]!;
        t[g.index] = occludee(g) ? 1 : 0;
        for (let j = 0; j < g.members.length; j++) {
          if (g.members[j]!.member instanceof MeshRenderer) continue;
          this.polled.push(g);
          break;
        }
      }
    } else {
      for (let p = this.testableRead; p < changes.end; p++) {
        const index = scene.memberOf(changes.at(p))?.group?.index ?? -1;
        const g = index >= 0 && index < t.length ? scene.entryAt(index) : null;
        if (g) t[index] = occludee(g) ? 1 : 0;
      }
      const polled = this.polled;
      for (let k = 0; k < polled.length; k++) t[polled[k]!.index] = occludee(polled[k]!) ? 1 : 0;
    }
    this.testableVersion = scene.version;
    this.testableLoads = loads;
    this.testableRead = changes.end;
    return t;
  }

  /** No occludees this run. */
  private clearOccludees(): number {
    this.occ.groups.length = 0;
    return 0;
  }

  /** This run's occluder candidates (`candidates`) and their sizes on screen (`candidateSize`); returns how many. */
  private gatherCandidates(view: VisibilityView, scene: OcclusionScene, out: SelectionOut, height: number): number {
    this.refreshFacts(scene);
    const candidates = this.candidates;
    let sizes = this.candidateSize, order = this.candidateOrder;
    const ex = view.position[0], ey = view.position[1], ez = view.position[2];
    // Kept lists written by index, their lengths set once at the end: `length = 0` and pushes would make V8 drop their
    // storage and grow it again every run (`babylon/refill.ts`).
    let nc = 0;
    const facts = this.facts, measured = this.measured;
    const members = scene.members, fadeFrom = out.fadeFrom;
    for (let k = 0; k < members.length; k++) {
      const m = members[k]!;
      const role = m.member.occlusion;
      if ((role !== "auto" && role !== "occluder") || !(m.member instanceof MeshRenderer)) continue;
      const g = m.group!.index;
      if (out.hidden[g] || out.levels[g] === LOD_CULLED || !m.meshes || !m.bounds.hasLocal) continue;
      // Dissolving in from a culled level, with nothing drawn where it isn't yet: it may show what it hides. (Between
      // two drawn levels every pixel is one's or the other's.)
      if (out.fade[g] !== 0 && fadeFrom?.[g] === LOD_CULLED) continue;
      const info = this.infoOf(m, m.member, m.meshes);
      // Two kept records, one with a width and one without: a number written where null was is boxed each time.
      const f = role === "auto" ? measured : facts;
      f.geometry = info.geometries.length > 0;
      f.opaque = info.opaque;
      if (f === measured) {
        // `occluderWidthPx`, written out: a number a call returns is boxed unless V8 inlines it.
        const sp = m.bounds.sphere, w = m.bounds.world;
        const qx = sp[0] - ex, qy = sp[1] - ey, qz = sp[2] - ez;
        const dist = Math.max(Math.sqrt(qx * qx + qy * qy + qz * qz) - sp[3], view.near);
        measured.widthPx = (Math.min(w[3] - w[0], w[4] - w[1], w[5] - w[2]) / dist) * view.sy * (height / 2);
      }
      if (!effectiveOcclusionRole(role, f).occluder) continue;
      const s = m.bounds.sphere;
      const dx = s[0] - ex, dy = s[1] - ey, dz = s[2] - ez;
      const d = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) - s[3], view.near);
      // Each in `order` too, in place: the sort orders them from here (ties keep this order).
      if (nc < candidates.length) candidates[nc] = m;
      else candidates.push(m);
      if (nc === sizes.length) {
        sizes = this.candidateSize = grownFloats(sizes);
        order = this.candidateOrder = grownInts(order);
        this.sortScratch = new Int32Array(order.length);
      }
      sizes[nc] = s[3] / d;
      order[nc] = nc;
      nc++;
    }
    if (candidates.length !== nc) candidates.length = nc;
    this.candidateCount = nc;
    return nc;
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
    const info = entry ? this.infoOf(entry, member, meshes, true) : occluderFacts(member, meshes);
    const last = this.lastView;
    const widthPx = entry && last && entry.bounds.hasLocal ? occluderWidthPx(entry.bounds, last, this.lastHeight) : null;
    return effectiveOcclusionRole(member.occlusion, { geometry: info.geometries.length > 0, opaque: info.opaque, widthPx });
  }

  /**
   * A member's occluder facts, worked out again when its meshes or material change. A run checks the material once a
   * facts epoch (`refreshFacts`); `checked` (the Inspector, between frames) checks it now.
   */
  private infoOf(m: OcclusionMember, r: MeshRenderer, meshes: readonly ModelMesh[], checked = false): OccluderInfo {
    let cache = this.caches.get(m);
    if (!cache) this.caches.set(m, (cache = { info: null, epoch: -1, world: null }));
    const info = cache.info;
    if (!checked && info && cache.epoch === this.factsEpoch && info.meshes === meshes) return info;
    cache.epoch = this.factsEpoch;
    if (info && info.meshes === meshes && sameSlots(r, info.slots)) return info;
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

/** Back-off (ADR 0543 §4): under 10 % of `total` culled for 60 frames in a row pauses a view for 60, then it retries for one. */
function backOff(backoff: OcclusionBackoff, culled: number, total: number): void {
  if (culled < 0.1 * Math.max(1, total)) {
    if (++backoff.lowFrames >= BACKOFF_FRAMES) {
      backoff.pausedFrames = BACKOFF_FRAMES;
      backoff.lowFrames = BACKOFF_FRAMES - 1;
    }
  } else backoff.lowFrames = 0;
}

/** `a` twice as long, its values kept. */
function grownFloats(a: Float64Array): Float64Array<ArrayBuffer> {
  const b = new Float64Array(a.length * 2);
  b.set(a);
  return b;
}

function grownInts(a: Int32Array): Int32Array<ArrayBuffer> {
  const b = new Int32Array(a.length * 2);
  b.set(a);
  return b;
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

/** Whether every slot of `r` still draws the material asset, and that file's value, its occluder was worked out with. */
function sameSlots(r: MeshRenderer, slots: readonly SlotFacts[]): boolean {
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!, path = slotMaterialPath(r.materials, r.material, r.mesh, i, s.name);
    if (path !== s.path || materialRaw(path) !== s.raw) return false;
  }
  return true;
}

/** The material asset's parsed value now (null without a path, undefined when it can't be read). */
function materialRaw(path: string): unknown {
  if (!path) return null;
  try {
    return Assets.get(path);
  } catch {
    return undefined;
  }
}

/** What a renderer drawing `meshes` could occlude with (ADR 0543 §3): what its materials leave of its meshes' occluder geometry (`occluderParts`), and its triangles. */
function occluderFacts(r: MeshRenderer, meshes: readonly ModelMesh[]): OccluderInfo {
  const slots = materialSlots(meshes).map(({ surface }, i): SlotFacts => {
    const path = slotMaterialPath(r.materials, r.material, r.mesh, i, surface.name);
    return { name: surface.name, path, raw: materialRaw(path) };
  });
  const { geometries, opaque } = occluderParts(r.materials, r.material, meshes, r.mesh);
  let triangles = 0;
  for (const geo of geometries) triangles += geo.indices.length / 3;
  return { meshes, slots, geometries, triangles, opaque };
}

/** A renderer's narrowest world-box side on screen, in pixels of a buffer `height` high (the width test, ADR 0543 §3). */
function occluderWidthPx(b: RendererBounds, view: VisibilityView, height: number): number {
  const s = b.sphere, w = b.world;
  const dx = s[0] - view.position[0], dy = s[1] - view.position[1], dz = s[2] - view.position[2];
  const d = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) - s[3], view.near);
  const narrowest = Math.min(w[3] - w[0], w[4] - w[1], w[5] - w[2]);
  return (narrowest / d) * view.sy * (height / 2);
}

/** Whether group `g` can be hidden: it has members, none of them "none", and one with bounds. */
function occludee(g: OcclusionGroup): boolean {
  const members = g.members;
  if (!members.length) return false;
  let any = false;
  for (let j = 0; j < members.length; j++) {
    const m = members[j]!;
    if (m.member.occlusion === "none") return false;
    if (m.bounds.hasLocal) any = true;
  }
  return any;
}
