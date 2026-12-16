// The skinning render feature for the Babylon backend (ADR 0370 "Rendering", 0135; T16): `SkinningSync` over
// `BabylonSkinnedMeshes`. Loaded on demand (`register.ts` names it only in a dynamic import), so Babylon stays out of
// `myco` and games without SkinnedMeshRenderers never download it. Skinned meshes cast shadows through `casters` and are
// picked, framed and outlined through `drawn` like MeshRenderers' (ADR 0276).
//
// Levels per view (ADR 0542 §6, as the Meshes feature does, §3): while the World runs the visibility stage the renderer
// calls `prepareViews` with every view's result, and each view draws, for each renderer, the level the result gives
// (each model mesh draws min(level, its last level)), as meshes that share the draw's skinned vertex buffer and
// skeleton. Hidden and LOD-culled renderers are left out of that view's list; casters follow the main view's
// `casterLevels`. Without the stage the feature draws level 0 as it always did.
import type { Component } from "../../../../../engine/core/Component";
import type { World } from "../../../../../engine/core/World";
import { PICK_ORDER, type BabylonFeature, type BabylonFeatureFactory, type DrawnDescription, type DrawnNode, type FeatureView, type ViewDrawing } from "../../../../../engine/render/babylon/feature";
import { BabylonSkinnedMeshes, type BabylonSkinnedMesh } from "../../../../../engine/render/babylon/skinnedMeshes";
import { visibilityService } from "../../../../../engine/render/visibility/service";
import { LOD_CULLED, type VisibilityResult } from "../../../../../engine/render/visibility/types";
import { SkinnedMeshRenderer } from "../../components/SkinnedMeshRenderer";
import { SkinningSync } from "./sync";

/** A drawn Babylon mesh, as the feature interface names it (Babylon is imported only inside the backend, ADR 0075). */
type AbstractMesh = Parameters<Parameters<NonNullable<BabylonFeature["casters"]>>[0]["push"]>[0];

type Casters = Parameters<NonNullable<BabylonFeature["casters"]>>[0];

/** What a renderer drew in the first view at the last `prepareViews` (picking, framing, outlines): reused frame to frame. */
interface Shown {
  readonly meshes: (AbstractMesh | null)[];
  count: number;
  /** The `prepareViews` it was filled by (`shownStamp`). */
  at: number;
}

/** The feature: the sync, plus the hooks the renderer asks (casters, drawn, loaded, describe, prepareViews). */
class SkinningFeature implements BabylonFeature {
  private world: World | null = null;
  /** Syncs so far, and the sync count when `prepareViews` last ran. */
  private syncs = 0;
  private preparedAt = -1;
  /**
   * What each view drew at the last `prepareViews` (the first `viewCounts[k]` of `viewLists[k]`, for the first
   * `viewCount` views), and the casters (the first `casterCount`). Kept from frame to frame and overwritten, so a steady
   * frame makes no arrays; slots past a count are null.
   */
  private readonly viewLists: (AbstractMesh | null)[][] = [];
  private readonly viewCounts: number[] = [];
  private viewCount = 0;
  private readonly casterMeshes: (BabylonSkinnedMesh | null)[] = [];
  private casterCount = 0;
  /** Per model mesh of the renderer being placed: the levels some pass draws (bit i = level i). */
  private readonly masks: number[] = [];
  /** The first view's meshes per renderer (picking, framing, outlines), valid when `at` is `shownStamp`. */
  private readonly shown = new Map<SkinnedMeshRenderer, Shown>();
  private shownStamp = 0;
  private readonly drawing: ViewDrawing;

  constructor(private readonly skinning: SkinningSync<BabylonSkinnedMesh>) {
    this.drawing = {
      owns: (mesh) => this.skinning.owns(mesh as BabylonSkinnedMesh),
      meshes: (i, out) => {
        if (i >= this.viewCount) return;
        const list = this.viewLists[i]!;
        for (let j = 0, n = this.viewCounts[i]!; j < n; j++) out.push(list[j]!);
      },
      cascades: null,
    };
  }

  /** Whether `prepareViews` ran since the latest sync (levels are per view this frame). */
  private get prepared(): boolean {
    return this.preparedAt === this.syncs;
  }

  sync(world: World): void {
    this.world = world;
    // A frame that didn't prepare views after one that did: back to level 0 alone.
    if (this.preparedAt >= 0 && this.preparedAt !== this.syncs) {
      const all = this.skinning.list();
      for (let e = 0; e < all.length; e++) {
        const levels = all[e]!.levels;
        for (let i = 0; i < levels.length; i++) levels[i]!.show(null);
      }
      this.preparedAt = -1;
    }
    this.syncs++;
    this.skinning.sync(world);
    this.shownStamp++;
  }

  /**
   * ADR 0542 §3, §6: each view's meshes from its visibility result and the casters from `casters`' `casterLevels`.
   * Null (every view lists the scene's meshes, level 0 as always) when the World runs no visibility stage.
   */
  prepareViews(views: readonly FeatureView[], casters: VisibilityResult | null): ViewDrawing | null {
    const service = this.world ? visibilityService(this.world) : null;
    if (!service || !anyResult(views)) return null;
    this.preparedAt = this.syncs;
    const stamp = ++this.shownStamp;
    const lists = this.viewLists;
    const counts = this.viewCounts;
    const n = views.length;
    for (let k = 0; k < n; k++) {
      lists[k] ??= [];
      counts[k] = 0;
    }
    this.viewCount = n;
    const casterMeshes = this.casterMeshes;
    let casterCount = 0;
    const masks = this.masks;
    const all = this.skinning.list();
    for (let e = 0; e < all.length; e++) {
      const { renderer: r, levels: draws, shows: visible } = all[e]!;
      for (let i = 0; i < draws.length; i++) masks[i] = 0;
      if (visible) {
        const slot = service.slotOf(r);
        for (let k = 0; k < n; k++) {
          const result = views[k]!.result;
          let level = 0;
          if (result && slot >= 0 && slot < result.levels.length) {
            if (result.hidden[slot]) continue;
            level = result.levels[slot]!;
            if (level === LOD_CULLED) continue;
          }
          const list = lists[k]!;
          for (let i = 0; i < draws.length; i++) {
            const d = draws[i]!;
            const mesh = d.mesh(level);
            masks[i]! |= 1 << Math.min(level, d.levels - 1);
            list[counts[k]!++] = mesh;
            if (k === 0) this.show(r, mesh, stamp);
          }
        }
        // Casters: the main view's caster levels (LOD-culled groups cast at their coarsest level within the tier's
        // shadow distance; hidden ones still cast); a renderer without a slot casts level 0, as its views draw it.
        let casterLevel = r.castShadows ? 0 : LOD_CULLED;
        if (casters && slot >= 0 && slot < casters.casterLevels.length) casterLevel = casters.casterLevels[slot]!;
        if (casterLevel !== LOD_CULLED)
          for (let i = 0; i < draws.length; i++) {
            const d = draws[i]!;
            casterMeshes[casterCount++] = d.mesh(casterLevel);
            masks[i]! |= 1 << Math.min(casterLevel, d.levels - 1);
          }
      }
      // Every mesh a pass draws stays enabled (a cull task drops disabled meshes); the rest are disabled.
      for (let i = 0; i < draws.length; i++) draws[i]!.show(masks[i]!);
    }
    // What last frame listed past this frame's counts goes (no meshes kept alive by a stale slot).
    for (let k = 0; k < lists.length; k++) {
      const list = lists[k]!;
      for (let j = k < n ? counts[k]! : 0; j < list.length; j++) list[j] = null;
    }
    for (let j = casterCount; j < casterMeshes.length; j++) casterMeshes[j] = null;
    this.casterCount = casterCount;
    return this.drawing;
  }

  /** Adds `mesh` to what `r` shows in the first view this `prepareViews` (`stamp`). */
  private show(r: SkinnedMeshRenderer, mesh: AbstractMesh, stamp: number): void {
    let own = this.shown.get(r);
    if (!own) this.shown.set(r, (own = { meshes: [], count: 0, at: stamp }));
    if (own.at !== stamp) {
      for (let j = 0; j < own.count; j++) own.meshes[j] = null;
      own.at = stamp;
      own.count = 0;
    }
    own.meshes[own.count++] = mesh;
  }

  release(c: Component): void {
    if (c instanceof SkinnedMeshRenderer) {
      this.skinning.release(c);
      this.shown.delete(c);
    }
  }

  casters(out: Casters): void {
    if (this.prepared) {
      const meshes = this.casterMeshes;
      for (let j = 0; j < this.casterCount; j++) out.push(meshes[j]!);
      return;
    }
    const all = this.skinning.list();
    for (let e = 0; e < all.length; e++) {
      const r = all[e]!;
      if (!r.shows || !r.renderer.castShadows) continue;
      for (let i = 0; i < r.meshes.length; i++) out.push(r.meshes[i]!);
    }
  }

  *drawn(): Iterable<DrawnNode> {
    if (this.prepared) {
      for (const e of this.skinning.list()) {
        const own = this.shown.get(e.renderer);
        if (own && own.at === this.shownStamp && own.count > 0) {
          yield { component: e.renderer, shape: { kind: "meshes", meshes: own.meshes.slice(0, own.count) as AbstractMesh[] }, order: PICK_ORDER.depthTested };
        }
      }
      return;
    }
    for (const r of this.skinning.list()) if (r.shows) yield { component: r.renderer, shape: { kind: "meshes", meshes: r.meshes.slice() }, order: PICK_ORDER.depthTested };
  }

  describe(drawn: object): DrawnDescription | null {
    const r = this.skinning.rendererOf(drawn as BabylonSkinnedMesh);
    return r ? { node: r.node, what: `"${r.node.name}" (skinned)` } : null;
  }

  loaded(): boolean {
    return this.skinning.loaded();
  }

  dispose(): void {
    this.skinning.dispose();
  }
}

/** Whether any view has a visibility result. */
function anyResult(views: readonly FeatureView[]): boolean {
  for (let k = 0; k < views.length; k++) if (views[k]!.result) return true;
  return false;
}

/** @internal Builds the feature from the renderer's shared services: matrices from the skeleton instances, meshes from the models. */
export const createSkinningFeature: BabylonFeatureFactory = (host) => new SkinningFeature(new SkinningSync(new BabylonSkinnedMeshes({ scene: host.scene, materials: host.materials })));
