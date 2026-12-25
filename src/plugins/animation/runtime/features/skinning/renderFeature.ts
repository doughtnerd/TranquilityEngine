// The skinning render feature (ADR 0370 "Rendering", 0135; T16), on the plugin-facing render interface (ADR 0827 stage
// (a), task A8): `SkinningSync` over the renderer's skinning drawer (`host.makeBuiltin("skinning")`, whose port is the
// interface's `SkinHost`: skinned drawables and bone palettes by handle). Loaded on demand (`register.ts` names it only in
// a dynamic import, with its drawer in `builtins`), so games without SkinnedMeshRenderers never download it. Skinned
// meshes cast shadows through `casters` and are picked, framed and outlined through `drawn` like MeshRenderers'
// (ADR 0276); every hook names them by drawable id.
//
// Levels per view (ADR 0542 §6, as the Meshes feature does, §3): while the World runs the visibility stage the renderer
// calls `prepareViews` with every view's result, and each view draws, for each renderer, the level the result gives
// (each model mesh draws min(level, its last level)), as drawables that share the draw's skinned vertices and skeleton.
// Hidden and LOD-culled renderers are left out of that view's list; casters follow the main view's `casterLevels`.
// Without the stage the feature draws level 0 as it always did.
//
// Warm-up (ADR 0816 §4, ADR 0080): `warm` gives one item per distinct skinned draw of the content (a scene's saved
// SkinnedMeshRenderers, a World's live ones), built by the drawer as play's draws are (`SkinHost.warmItem`), so the
// vertex layout, the materials and the shadow flags, which is what a pipeline is keyed on, are play's by construction.
// `describe` names the item that would have warmed a drawn mesh, so editor play records a miss (ADR 0616 §3).
import type { Component } from "../../../../../engine/core/Component";
import type { World } from "../../../../../engine/core/World";
import {
  defineRenderFeature,
  NULL_HANDLE,
  PICK_ORDER,
  type DrawableId,
  type DrawnDescription,
  type DrawnNode,
  type FeatureView,
  type RenderFeature,
  type RenderFeatureFactory,
  type Sink,
  type SkinHost,
  type ViewDrawing,
  type WarmItem,
} from "../../../../../engine/render/feature";
import { visibilityService } from "../../../../../engine/render/visibility/service";
import { LOD_CULLED, type VisibilityResult } from "../../../../../engine/render/visibility/types";
import { warmMeshKey } from "../../../../../engine/scene/warmRecording";
import { warmSkinnedOf, type WarmContent } from "../../../../../engine/scene/warmUp";
import { skinnedSourcesOf, SkinningSync, type SkinnedRenderer, type SkinnedScene } from "./sync";

const NONE = NULL_HANDLE as DrawableId;

/** What a renderer drew in the first view at the last `prepareViews` (picking, framing, outlines): reused frame to frame. */
interface Shown {
  readonly drawables: DrawableId[];
  count: number;
  /** The `prepareViews` it was filled by (`shownStamp`). */
  at: number;
}

/** The feature: the sync, plus the hooks the renderer asks (casters, drawn, loaded, describe, prepareViews). */
class SkinningFeature implements RenderFeature {
  private world: World | null = null;
  /** Syncs so far, and the sync count when `prepareViews` last ran. */
  private syncs = 0;
  private preparedAt = -1;
  /**
   * What each view drew at the last `prepareViews` (the first `viewCounts[k]` of `viewLists[k]`, for the first
   * `viewCount` views), and the casters (the first `casterCount`). Kept from frame to frame and overwritten, so a steady
   * frame makes no arrays; slots past a count are the null handle.
   */
  private readonly viewLists: DrawableId[][] = [];
  private readonly viewCounts: number[] = [];
  private viewCount = 0;
  private readonly casterIds: DrawableId[] = [];
  private casterCount = 0;
  /** Per model mesh of the renderer being placed: the levels some pass draws (bit i = level i). */
  private readonly masks: number[] = [];
  /** The first view's drawables per renderer (picking, framing, outlines), valid when `at` is `shownStamp`. */
  private readonly shown = new Map<SkinnedRenderer, Shown>();
  private shownStamp = 0;
  private readonly drawing: ViewDrawing;

  constructor(
    private readonly skinning: SkinningSync,
    /** The drawer `skinning` draws with: a warm-up's draws are made by it too, so they are play's draws. */
    private readonly skin: SkinHost,
    /** The Animation plugin's side: which components are SkinnedMeshRenderers. */
    private readonly scene: SkinnedScene,
  ) {
    this.drawing = {
      owns: (d) => this.skinning.owns(d),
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
   * ADR 0542 §3, §6: each view's drawables from its visibility result and the casters from `casters`' `casterLevels`.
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
    const casterIds = this.casterIds;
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
            const drawable = d.drawable(level);
            masks[i]! |= 1 << Math.min(level, d.levels - 1);
            list[counts[k]!++] = drawable;
            if (k === 0) this.show(r, drawable, stamp);
          }
        }
        // Casters: the main view's caster levels (LOD-culled groups cast at their coarsest level within the tier's
        // shadow distance; hidden ones still cast); a renderer without a slot casts level 0, as its views draw it.
        let casterLevel = r.castShadows ? 0 : LOD_CULLED;
        if (casters && slot >= 0 && slot < casters.casterLevels.length) casterLevel = casters.casterLevels[slot]!;
        if (casterLevel !== LOD_CULLED)
          for (let i = 0; i < draws.length; i++) {
            const d = draws[i]!;
            casterIds[casterCount++] = d.drawable(casterLevel);
            masks[i]! |= 1 << Math.min(casterLevel, d.levels - 1);
          }
      }
      // Every drawable a pass draws stays enabled (a cull task drops disabled meshes); the rest are disabled.
      for (let i = 0; i < draws.length; i++) draws[i]!.show(masks[i]!);
    }
    // What last frame listed past this frame's counts goes (no drawable named by a stale slot).
    for (let k = 0; k < lists.length; k++) {
      const list = lists[k]!;
      for (let j = k < n ? counts[k]! : 0; j < list.length; j++) list[j] = NONE;
    }
    for (let j = casterCount; j < casterIds.length; j++) casterIds[j] = NONE;
    this.casterCount = casterCount;
    return this.drawing;
  }

  /** Adds `drawable` to what `r` shows in the first view this `prepareViews` (`stamp`). */
  private show(r: SkinnedRenderer, drawable: DrawableId, stamp: number): void {
    let own = this.shown.get(r);
    if (!own) this.shown.set(r, (own = { drawables: [], count: 0, at: stamp }));
    if (own.at !== stamp) {
      for (let j = 0; j < own.count; j++) own.drawables[j] = NONE;
      own.at = stamp;
      own.count = 0;
    }
    own.drawables[own.count++] = drawable;
  }

  release(c: Component): void {
    if (this.scene.isRenderer(c)) {
      this.skinning.release(c);
      this.shown.delete(c);
    }
  }

  casters(out: Sink<DrawableId>): void {
    if (this.prepared) {
      const ids = this.casterIds;
      for (let j = 0; j < this.casterCount; j++) out.push(ids[j]!);
      return;
    }
    const all = this.skinning.list();
    for (let e = 0; e < all.length; e++) {
      const r = all[e]!;
      if (!r.shows || !r.renderer.castShadows) continue;
      for (let i = 0; i < r.drawables.length; i++) out.push(r.drawables[i]!);
    }
  }

  *drawn(): Iterable<DrawnNode> {
    if (this.prepared) {
      for (const e of this.skinning.list()) {
        const own = this.shown.get(e.renderer);
        if (own && own.at === this.shownStamp && own.count > 0) {
          yield { component: e.renderer, shape: { kind: "meshes", drawables: own.drawables.slice(0, own.count) }, order: PICK_ORDER.depthTested };
        }
      }
      return;
    }
    for (const r of this.skinning.list()) if (r.shows) yield { component: r.renderer, shape: { kind: "meshes", drawables: r.drawables.slice() }, order: PICK_ORDER.depthTested };
  }

  describe(drawn: object): DrawnDescription | null {
    const id = this.skin.drawableOf(drawn);
    const r = id === null ? null : this.skinning.rendererOf(id);
    if (!r) return null;
    const skinned = warmSkinnedOf(r);
    return { node: r.node, what: `"${r.node.name}" (skinned)`, ...(skinned ? { warm: { skinned } } : {}) };
  }

  /**
   * ADR 0816 §4, ADR 0080: one warm item per distinct skinned draw of the content (`warmMeshKey`: materials that differ
   * only in their values share shaders, but each material asset is drawn, as a MeshRenderer's warm mesh is).
   */
  warm(content: WarmContent): WarmItem[] {
    const items: WarmItem[] = [];
    const keys = new Set<string>();
    for (const skinned of content.skinned ?? []) {
      const key = `skinned|${warmMeshKey(skinned)}`;
      if (keys.has(key)) continue;
      keys.add(key);
      items.push(this.skin.warmItem(key, skinned, () => skinnedSourcesOf(skinned.mesh)));
    }
    return items;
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

/**
 * @internal The feature's factory over `scene` (the plugin's renderers, skeletons and their matrices, `scene.ts`): it draws
 * through the renderer's skinning drawer, meshes from the models.
 */
export function createSkinningFeature(scene: SkinnedScene): RenderFeatureFactory {
  return defineRenderFeature((host) => host.makeBuiltin("skinning", { feature: (skin) => new SkinningFeature(new SkinningSync(skin, scene), skin, scene) }));
}
