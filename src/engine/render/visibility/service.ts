/**
 * The visibility stage's World service (ADR 0542 §3, 0135): once per frame, after transform propagation, it brings the
 * stage's members, groups and bounds up to date (`membership.ts`) and runs selection for the main camera (the enabled
 * `Camera` with the lowest depth, as `Camera.main` and the animation core's views). That result feeds
 * `LODGroup.currentLevel` and `visibility` with no renderer, so a headless or server World behaves the same. The
 * renderer reads it for its main view and asks `select(view)` for its other views; occlusion runs per view after
 * selection (`occlusion/pass.ts`). Not public API. ADR 0553 splits the stage into these three parts.
 *
 * **Slots.** Every enabled member (a `MeshRenderer`, or a plugin's registered member type) has a renderer slot, stable
 * while it stays enabled; `slotOf` gives it, and each `VisibilityResult`'s arrays are indexed by it. A member outside
 * any group draws LOD0 and is hidden only when off-screen. A member's level byte is its group's level: each of its
 * meshes draws min(level, its last level) (ADR 0542 §2).
 *
 * **Crossfades (ADR 0542 §4).** Persistent views fade a group with `fade: "crossfade"` between levels over its
 * `fadeDuration`, on the World's real time (a 60th of a second per gather where it stands still, as in an edit-mode
 * World). During a fade a result's `levels` holds the incoming level and `fade` its value (`fadeIn`), and `fadeLevels`
 * gives the outgoing one, which draws with `outgoingOf(fade)`.
 *
 * **Views** keep their buffers, hysteresis and occlusion back-off by key while they are drawn; a view no one selected
 * for `VIEW_EXPIRY_GATHERS` gathers (a camera removed, a probe gone, the scene view closed) is forgotten (ADR 0553).
 */
import type { QualityTier } from "../../core/graphics";
import type { World } from "../../core/World";
import { _registerWorldService, _worldServiceOf } from "../../core/worldServices";
import { Graphics } from "../Graphics";
import { Camera, LODGroup } from "../components";
import { VisibilityMembership } from "./membership";
import { SelectionState, screenHeightOf, selectLevels, type SelectionOut } from "./select";
import { LOD_CULLED, type LodMember, type LodVisibility, type ViewKey, type VisibilityResult, type VisibilityStats, type VisibilityView } from "./types";
import { cameraView } from "./views";
import { loadOcclusionCore, type OcclusionCoreLoader } from "./occlusion/core";
import { OcclusionPass, occlusionRoleWithout, type OcclusionBackoff, type OcclusionDebug, type OcclusionScene } from "./occlusion/pass";
import type { EffectiveOcclusionRole } from "./occlusion/role";

export type { OcclusionDebug } from "./occlusion/pass";
export { MAX_LOD_LEVELS } from "./membership";

/** The scene view's debugging tools (ADR 0543 §6), as the renderer hands them over each frame. */
export interface SceneViewTools {
  /** Keep the scene view's last visibility set (levels and hidden bits) while its camera moves. */
  readonly freeze: boolean;
  /** Keep each occlusion run's buffer and culled boxes for `occlusionDebug`. */
  readonly capture: boolean;
}

/** The service's id (ADR 0135). */
export const VISIBILITY_SERVICE_ID = "myco.visibility";

/** Gathers a view may go unselected before it is forgotten (about a second at one or two gathers a frame). */
export const VIEW_EXPIRY_GATHERS = 120;

/** One view's buffers, and its occlusion back-off. */
interface ViewEntry extends OcclusionBackoff {
  result: VisibilityResult;
  /** Per slot during a fade: the outgoing level (`LOD_CULLED` when fading in from culled, or steady). */
  fadeLevels: Uint8Array;
  groupOut: SelectionOut;
  stats: VisibilityStats;
  /** The gather generation it was last selected with. */
  generation: number;
}

/** Occluder triangles for a view the renderer tests against depth as well: the Medium tier's. */
const COARSE_OCCLUDERS = 10000;

/** @internal One World's visibility stage. */
export class VisibilityService {
  private readonly state = new SelectionState();
  private readonly scene: VisibilityMembership;
  private readonly occlusion: OcclusionPass;
  /** The members and groups as occlusion reads them (a view over `scene`). */
  private readonly occlusionScene: OcclusionScene;
  /** The fade clock in seconds (`tick`), and the World's real time it last read. */
  private now = 0;
  private lastRealtime = -1;
  /** The World's frame count at the last tick, and whether a renderer selected a view since (`select`). */
  private lastFrame = -1;
  private rendered = false;
  private readonly views = new Map<ViewKey, ViewEntry>();
  private generation = 0;
  private mainEntry: ViewEntry | null = null;
  private readonly removeHook: () => void;
  /** The editor's level preview (ADR 0542 §7): applied to scene views only. */
  private lodPreview: { group: LODGroup; level: number } | null = null;
  /** The scene view's tools (`setSceneViewTools`). */
  private tools: SceneViewTools = { freeze: false, capture: false };

  /** The view whose instances the renderer tests against depth itself (`setDepthTested`). */
  private depthTested: ViewKey | null = null;

  constructor(
    private readonly world: World,
    loadCore: OcclusionCoreLoader = loadOcclusionCore,
  ) {
    const scene = (this.scene = new VisibilityMembership(world, (index) => this.state.forget(index)));
    this.occlusion = new OcclusionPass(world, loadCore);
    this.occlusionScene = {
      get members() {
        return scene.memberEntries;
      },
      get groups() {
        return scene.groupEntries;
      },
      entryAt: (index) => scene.entryAt(index),
    };
    this.removeHook = world._afterPropagation(() => this.update());
  }

  /**
   * Bring members, groups and bounds up to date and select for the main camera. Runs after each transform propagation;
   * callers that need this frame's result before it (the animation gather) may call it themselves.
   */
  update(): void {
    this.gather();
    const camera = mainCamera(this.world);
    if (!camera) {
      this.mainEntry = null;
      return;
    }
    const px = camera._devicePixelSize();
    this.mainEntry = this.run(cameraView(camera, px.width, px.height));
  }

  /** The main camera's result this frame, or null without an enabled camera. */
  get main(): VisibilityResult | null {
    return this.mainEntry?.result ?? null;
  }

  /**
   * One view's result. The main camera's view (same key, same matrix and height) reuses the frame's result; any other
   * view is selected now, with hysteresis kept per view key when the view is persistent.
   */
  select(view: VisibilityView): VisibilityResult {
    const main = this.mainEntry;
    if (main && main.generation === this.generation && sameView(main.result.view, view)) {
      this.rendered = true;
      return main.result;
    }
    // A renderer selects each view once a frame: a view selected again with no gather since is a new frame (an
    // edit-mode World that isn't stepped), so gather first.
    if (this.generation === 0 || this.views.get(view.key)?.generation === this.generation) this.gather();
    this.rendered = true;
    return this.run(view).result;
  }

  /**
   * The outgoing level per slot of a result this service gave (`LOD_CULLED` where it doesn't fade, or fades in from
   * culled), or null for a result it no longer holds. A slot fades while its `fade` value isn't 0.
   */
  fadeLevels(result: VisibilityResult): Uint8Array | null {
    const v = this.views.get(result.view.key);
    return v && v.result === result ? v.fadeLevels : null;
  }

  /** Whether a member's group crossfades level changes now (its `fade` is `"crossfade"` and the tier allows it). */
  crossfades(member: LodMember): boolean {
    const m = this.scene.memberOf(member);
    if (!m || !m.group || !Graphics.tier.lodCrossfade) return false;
    return (this.scene.input.fadeDuration[m.group.index] ?? 0) > 0;
  }

  /** A member's renderer slot, or -1 while it has none (disabled, or not seen since it was enabled). */
  slotOf(member: LodMember): number {
    return this.scene.memberOf(member)?.slot ?? -1;
  }

  /** Grows when members join, leave or change group: until then each keeps its slot. */
  get membership(): number {
    return this.scene.rebuilds;
  }

  /** How many slots results hold (the highest slot + 1). */
  get slots(): number {
    return this.scene.slots;
  }

  /** A group's level for the main camera: 0 without a camera or before its first frame, -1 when LOD-culled. */
  levelOf(group: LODGroup): number {
    const e = this.scene.groupOf(group);
    const main = this.mainEntry;
    if (!e || !main || e.index >= main.groupOut.levels.length) return 0;
    const level = main.groupOut.levels[e.index];
    return level === LOD_CULLED ? -1 : level;
  }

  /** Why a group is or isn't drawn for the main camera: `"drawn"` without a camera or before its first frame. */
  visibilityOf(group: LODGroup): LodVisibility {
    const e = this.scene.groupOf(group);
    const main = this.mainEntry;
    if (!e || !main || e.index >= main.groupOut.levels.length) return "drawn";
    const hidden = main.groupOut.hidden[e.index];
    if (hidden === 2) return "occluded";
    if (hidden) return "offScreen";
    return main.groupOut.levels[e.index] === LOD_CULLED ? "lodCulled" : "drawn";
  }

  /**
   * Preview `level` (-1: culled) of `group` in the editor's scene view (ADR 0542 §7), or null to stop. Only views of
   * kind `"sceneView"` honour it: game views, the simulation's main view and `currentLevel` are unchanged.
   */
  setLodPreview(group: LODGroup | null, level = 0): void {
    this.lodPreview = group ? { group, level } : null;
  }

  /**
   * The screen-relative height of a group in the scene view as last selected (what the LOD bar's camera marker
   * shows), or null when no scene view has been selected or the group isn't known to the stage.
   */
  sceneViewHeight(group: LODGroup): number | null {
    const e = this.scene.groupOf(group);
    if (!e) return null;
    for (const v of this.views.values()) {
      if (v.result.view.kind !== "sceneView") continue;
      const input = this.scene.input;
      const s = e.index * 4, sphere = input.sphere;
      const view = v.result.view;
      const d = Math.hypot(sphere[s] - view.position[0], sphere[s + 1] - view.position[1], sphere[s + 2] - view.position[2]);
      return screenHeightOf(view, input.size[e.index], d, Graphics.tier.lodBias);
    }
    return null;
  }

  /**
   * The scene view's debugging tools (ADR 0543 §6): freezing keeps its last visibility set, levels and hidden bits,
   * while the camera moves (views of other kinds select as usual); capturing keeps each occlusion run for
   * `occlusionDebug`. The renderer hands them over from its render policy each frame.
   */
  setSceneViewTools(tools: SceneViewTools): void {
    if (tools.freeze === this.tools.freeze && tools.capture === this.tools.capture) return;
    this.tools = { freeze: tools.freeze, capture: tools.capture };
    this.occlusion.setCapture(tools.capture);
  }

  /**
   * The view whose instances the renderer tests against last frame's depth on the GPU (ADR 0740), or null. Occlusion here
   * then finds only what large occluders hide, at the Medium tier's cost: what isn't an instance and what
   * `LODGroup.visibility` says still come from it.
   */
  setDepthTested(view: ViewKey | null): void {
    this.depthTested = view;
  }

  /**
   * The last occlusion run of the view the debug view shows (ADR 0543 §6): the scene view's when it ran occlusion,
   * else the main camera's, else any view's; null when none ran or capturing is off.
   */
  occlusionDebug(): OcclusionDebug | null {
    return this.occlusion.debug(this.mainEntry?.result.view.key);
  }

  /**
   * What a member's `occlusion` does now (ADR 0543 §3, §6; the Inspector shows it): occluder and occludee, or occludee
   * only and why. The width test uses the last view occlusion ran for; before any, it passes.
   */
  occlusionRoleOf(member: LodMember): EffectiveOcclusionRole {
    return this.occlusion.roleOf(member, this.scene.memberOf(member) ?? null);
  }

  /** The statistics of a view's last selection (`LODGroup`s only), or null when it hasn't been selected. */
  stats(key: ViewKey): VisibilityStats | null {
    return this.views.get(key)?.stats ?? null;
  }

  /** Forget a view: its buffers, hysteresis and occlusion capture (a camera removed, a probe face done). */
  forgetView(key: ViewKey): void {
    const v = this.views.get(key);
    this.views.delete(key);
    this.state.dropView(key);
    this.occlusion.forget(key);
    if (!v) return;
    if (this.mainEntry === v) this.mainEntry = null;
    // A scene view gone gives back the occlusion view it kept for itself.
    if (v.result.view.kind === "sceneView" && ![...this.views.values()].some((o) => o.result.view.kind === "sceneView")) this.occlusion.reserveForSceneView(false);
  }

  dispose(): void {
    this.removeHook();
    this.scene.clear();
    this.views.clear();
    this.occlusion.dispose();
    this.mainEntry = null;
  }

  // --- gathering -------------------------------------------------------------------------------------------------

  /** Once a frame: the fade clock, the views no one draws any more, then members, bounds and the selection input. */
  private gather(): void {
    ++this.generation;
    this.tick();
    for (const [key, v] of this.views) if (this.generation - v.generation > VIEW_EXPIRY_GATHERS) this.forgetView(key);
    this.scene.gather();
  }

  /** Advance the fade clock: by the World's real time, or a 60th of a second where it doesn't advance. */
  private tick(): void {
    const time = this.world.time;
    const real = time.realtimeSinceStartup;
    const delta = this.lastRealtime >= 0 ? real - this.lastRealtime : 0;
    this.lastRealtime = real;
    const frame = time.frameCount;
    if (delta > 0) this.now += delta;
    else if (frame === this.lastFrame && this.rendered) this.now += 1 / 60; // a World that isn't stepped, drawn again
    // Otherwise the same frame again (the animation gather's `update`, then the one after propagation): no advance.
    this.lastFrame = frame;
    this.rendered = false;
  }

  // --- selecting -------------------------------------------------------------------------------------------------

  private previewOf(p: { group: LODGroup; level: number }): { group: number; level: number } | null {
    const e = this.scene.groupOf(p.group);
    return e ? { group: e.index, level: p.level } : null;
  }

  private run(view: VisibilityView): ViewEntry {
    const scene = this.scene;
    const groups = scene.groupIndices, slots = scene.slots;
    let v = this.views.get(view.key);
    if (view.kind === "sceneView") {
      this.occlusion.reserveForSceneView(view.occlusion);
      // Frozen (ADR 0543 §6): the last set again, levels and hidden bits, wherever the camera is now.
      if (this.tools.freeze && v && v.groupOut.levels.length >= groups && v.result.levels.length >= slots) {
        v.generation = this.generation;
        return v;
      }
    }
    if (!v || v.groupOut.levels.length < groups || v.result.levels.length < slots) {
      const gn = Math.max(groups, 16), sn = Math.max(slots, 16);
      v = {
        result: { view, levels: new Uint8Array(sn), casterLevels: new Uint8Array(sn), hidden: new Uint8Array(sn), fade: new Float32Array(sn) },
        fadeLevels: new Uint8Array(sn),
        groupOut: { levels: new Uint8Array(gn), casterLevels: new Uint8Array(gn), hidden: new Uint8Array(gn), fade: new Float32Array(gn), fadeFrom: new Uint8Array(gn) },
        stats: { groups: 0, perLevel: [], lodCulled: 0, fading: 0, occlusion: null },
        generation: 0,
        lowFrames: 0,
        pausedFrames: 0,
      };
      this.views.set(view.key, v);
    } else v.result = { ...v.result, view };
    v.generation = this.generation;
    const tier: Readonly<QualityTier> = Graphics.tier;
    const out = v.groupOut;
    const preview = view.kind === "sceneView" && this.lodPreview ? this.previewOf(this.lodPreview) : null;
    selectLevels(view, scene.input, tier, this.state, out, this.now, preview);
    const occluding: Readonly<QualityTier> = view.key === this.depthTested && tier.occlusionBuffer === "high" ? { ...tier, occlusionBuffer: "low", occluderBudget: Math.min(tier.occluderBudget, COARSE_OCCLUDERS) } : tier;
    const occlusion = this.occlusion.run(view, this.occlusionScene, out, v, occluding, this.generation);
    const r = v.result;
    const levels = r.levels as Uint8Array, casters = r.casterLevels as Uint8Array, hidden = r.hidden as Uint8Array, fade = r.fade as Float32Array;
    const fadeLevels = v.fadeLevels, fadeFrom = out.fadeFrom!;
    levels.fill(LOD_CULLED);
    casters.fill(LOD_CULLED);
    hidden.fill(1);
    fade.fill(0);
    fadeLevels.fill(LOD_CULLED);
    for (const m of scene.memberEntries) {
      const g = m.group!.index;
      levels[m.slot] = out.levels[g];
      hidden[m.slot] = out.hidden[g];
      casters[m.slot] = m.member.castShadows ? out.casterLevels[g] : LOD_CULLED;
      fade[m.slot] = out.fade[g];
      fadeLevels[m.slot] = fadeFrom[g];
    }
    let count = 0, lodCulled = 0, fading = 0;
    const perLevel: number[] = [];
    for (const g of scene.groupEntries) {
      if (!g.owner) continue;
      count++;
      const level = out.levels[g.index];
      if (out.fade[g.index] !== 0) fading++;
      if (level === LOD_CULLED) lodCulled++;
      else if (!out.hidden[g.index]) perLevel[level] = (perLevel[level] ?? 0) + 1;
    }
    for (let i = 0; i < perLevel.length; i++) perLevel[i] ??= 0;
    v.stats = { groups: count, perLevel, lodCulled, fading, occlusion };
    return v;
  }
}

/** The World's main camera: the enabled `Camera` with the lowest depth (the first such, as `Camera.main`). */
function mainCamera(world: World): Camera | null {
  let best: Camera | null = null;
  for (const c of world._componentsOfType(Camera)) if (c.isActiveAndEnabled && (!best || c.depth < best.depth)) best = c;
  return best;
}

function sameView(a: VisibilityView, b: VisibilityView): boolean {
  if (a === b) return true;
  if (a.key !== b.key || a.heightPx !== b.heightPx || a.projection !== b.projection) return false;
  for (let i = 0; i < 16; i++) if (a.viewProjection[i] !== b.viewProjection[i]) return false;
  return true;
}

/** @internal The World's visibility stage, or null while it isn't running there (no `LODGroup` yet). */
export function visibilityService(world: World): VisibilityService | null {
  return (_worldServiceOf(world, VISIBILITY_SERVICE_ID) as VisibilityService | null) ?? null;
}

/**
 * @internal What a member's `occlusion` does now (ADR 0543 §6, the Inspector): the stage's answer while its World runs
 * one, else the same rule without the width test (nothing has been drawn with occlusion to measure it by).
 */
export function occlusionRoleOf(member: LodMember & { readonly node: { readonly isValid: boolean; readonly world: World } }): EffectiveOcclusionRole {
  const service = member.node.isValid ? visibilityService(member.node.world) : null;
  return service ? service.occlusionRoleOf(member) : occlusionRoleWithout(member);
}

_registerWorldService<null, VisibilityService>({
  id: VISIBILITY_SERVICE_ID,
  load: () => Promise.resolve(null),
  create: (world) => new VisibilityService(world),
  dispose: (service) => service.dispose(),
  neededBy: { components: ["engine.LODGroup"] },
  // Every World selects: the editor's (its scene view and `currentLevel` in edit mode), the player's, servers'.
  runsIn: () => true,
});
