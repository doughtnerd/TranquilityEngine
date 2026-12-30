/**
 * The visibility stage's World service (ADR 0542 §3, 0135): once per frame, after transform propagation, it brings the
 * stage's members, groups and bounds up to date (`membership.ts`) and runs selection for the main camera (the enabled
 * `Camera` with the lowest depth, as `Camera.main` and the animation core's views). That result feeds
 * `LODGroup.currentLevel` and `visibility` with no renderer, so a headless or server World behaves the same. The
 * renderer reads it for its main view and asks `select(view)` for its other views; occlusion runs per view after
 * selection (`occlusion/pass.ts`). Not public API. ADR 0553 splits the stage into these three parts.
 *
 * **A World the core frame draws** (ADR 0834; K74): the render core selects for it, and `LODGroup`'s reads ask the core
 * first (`coreAnswer.ts`). So the run after propagation is not made while the core has an answer for the World; it is
 * before the core's first answer, and again once the answer is gone (the surface disposed, the core started again).
 * What still asks the service meanwhile (a group with no `MeshRenderer` the core has rows for, such as one of skinned
 * meshes alone; the Inspector's occlusion role) has it select then, at most once a propagation (`catchUp`); the
 * animation gather brings it up to date itself (`update`). With no such reader a frame costs one lookup.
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
import { _registerWorldService, _startWorldService, _worldServiceOf, _worldServiceStarting } from "../../core/worldServices";
import { Graphics } from "../Graphics";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { coreVisibilityOf } from "./coreAnswer";
import { VisibilityMembership } from "./membership";
import { followLevels, SelectionState, screenHeightOf, selectLevels, type SelectionGroups, type SelectionOut } from "./select";
import { LOD_CULLED, type LodMember, type LodVisibility, type ViewKey, type VisibilityResult, type VisibilityStats, type VisibilityView } from "./types";
import { cameraView } from "./views";
import { loadOcclusionCore, type OcclusionCoreLoader } from "./occlusion/core";
import { OcclusionPass, occlusionRoleWithout, type OcclusionBackoff, type OcclusionDebug, type OcclusionScene, type OcclusionStatsRecord } from "./occlusion/pass";
import { occlusionWorker, type OcclusionPort, type OcclusionReply, type OcclusionRequest } from "./occlusion/remote";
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

/** A view's statistics as `run` refills them. */
interface StatsRecord {
  groups: number;
  perLevel: number[];
  lodCulled: number;
  fading: number;
  occlusion: OcclusionStatsRecord | null;
}

/** One view's buffers, and its occlusion back-off. */
interface ViewEntry extends OcclusionBackoff {
  /** Its key (the map's), so the list of views can be walked without an iterator. */
  readonly key: ViewKey;
  result: { -readonly [K in keyof VisibilityResult]: VisibilityResult[K] };
  /** Per slot during a fade: the outgoing level (`LOD_CULLED` when fading in from culled, or steady). */
  fadeLevels: Uint8Array;
  groupOut: SelectionOut;
  /** Refilled each run (W2-A: no record a view a frame); `stats` gives it as `VisibilityStats`, counting its groups when asked. */
  stats: StatsRecord;
  /** Whether `stats` has counted this run's groups yet: a run leaves that until someone asks (`count`). */
  counted: boolean;
  /** What it was last selected with (copied: callers refill their views in place, W2-A). */
  readonly selected: { viewProjection: Float32Array; heightPx: number; projection: VisibilityView["projection"] };
  /** The record occlusion fills for this view. */
  readonly occlusionStats: OcclusionStatsRecord;
  /** The gather generation it was last selected with. */
  generation: number;
  /** The view whose levels its last run took (`followLevels`), or null: it selected for itself (read by `followed`). */
  followed: ViewEntry | null;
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
  /** Whether the World steps each frame it's drawn (a playing World): occlusion may then answer a frame late (ADR 0795). */
  private stepping = false;
  private readonly views = new Map<ViewKey, ViewEntry>();
  /** The same entries as a list, walked by index each gather (a Map's iterator is an object a walk). */
  private readonly viewList: ViewEntry[] = [];
  /** The main camera's view, refilled each `update` (`cameraView`'s `into`). */
  private mainView: VisibilityView | null = null;
  /** The occluding tier for the view the renderer depth-tests (`setDepthTested`), kept while the tier is the same. */
  private coarseTier: { of: Readonly<QualityTier> | null; tier: Readonly<QualityTier> | null } = { of: null, tier: null };
  /** The level preview as the selection reads it, refilled (`previewOf`). */
  private readonly preview = { group: 0, level: 0 };
  private generation = 0;
  /** A propagation's run was left out (`propagated`) and nothing has selected for the main camera since. */
  private behind = false;
  private mainEntry: ViewEntry | null = null;
  private readonly removeHook: () => void;
  /** The editor's level preview (ADR 0542 §7): applied to scene views only. */
  private lodPreview: { group: LODGroup; level: number } | null = null;
  /** The scene view's tools (`setSceneViewTools`). */
  private tools: SceneViewTools = { freeze: false, capture: false };

  /** The view whose instances the renderer tests against depth itself (`setDepthTested`). */
  private depthTested: ViewKey | null = null;
  /**
   * ADR 0801: per member (in `memberEntries` order) its slot, its group's index and whether it casts shadows, as flat
   * arrays a view's results are scattered by. Made again when membership is rebuilt or the change log fell behind;
   * otherwise only the renderers that reported a change, and members of other types, have `casts` read again.
   */
  private readonly scatter = { rebuilds: -1, read: -1, count: 0, slots: -1, dense: false, slot: new Int32Array(0), group: new Int32Array(0), casts: new Uint8Array(0), at: new Map<LodMember, number>(), polled: [] as number[] };

  constructor(
    private readonly world: World,
    loadCore: OcclusionCoreLoader = loadOcclusionCore,
    occlusionPort: () => OcclusionPort<OcclusionReply, OcclusionRequest> | null = occlusionWorker,
  ) {
    const scene = (this.scene = new VisibilityMembership(world, (index) => this.state.forget(index)));
    this.occlusion = new OcclusionPass(world, loadCore, occlusionPort);
    this.occlusionScene = {
      get version() {
        return scene.rebuilds;
      },
      get members() {
        return scene.memberEntries;
      },
      get groups() {
        return scene.groupEntries;
      },
      entryAt: (index) => scene.entryAt(index),
      memberOf: (member) => scene.memberOf(member),
    };
    this.removeHook = world._afterPropagation(() => this.propagated());
  }

  /**
   * After each transform propagation: `update`, or, in a World the core frame answers for, nothing until a reader asks.
   * The frame is counted all the same: views expire and a worker's occlusion answer ages by frames, read or not.
   */
  private propagated(): void {
    if (coreVisibilityOf(this.world) === null) return this.update();
    this.generation++;
    this.behind = true;
  }

  /** The run the last propagation left out, for a reader of its result. */
  private catchUp(): void {
    if (this.behind) this.update();
  }

  /**
   * Bring members, groups and bounds up to date and select for the main camera. Runs after each transform propagation
   * (but see the file's header for a World the core frame draws); callers that need this frame's result before it (the
   * animation gather) may call it themselves.
   */
  update(): void {
    this.behind = false;
    this.gather();
    const camera = mainCamera(this.world);
    if (!camera) {
      this.mainEntry = null;
      return;
    }
    const px = camera._devicePixelSize();
    this.mainView = cameraView(camera, px.width, px.height, undefined, this.mainView);
    this.mainEntry = this.run(this.mainView);
  }

  /** The main camera's result this frame, or null without an enabled camera. */
  get main(): VisibilityResult | null {
    this.catchUp();
    return this.mainEntry?.result ?? null;
  }

  /**
   * One view's result. The main camera's view (same key, same matrix and height) reuses the frame's result; any other
   * view is selected now, with hysteresis kept per view key when the view is persistent. `parent`: the result of the
   * view it is drawn for, which a view with `levelsFrom: "parent"` takes its levels from (ADR 0801).
   */
  select(view: VisibilityView, parent: VisibilityResult | null = null): VisibilityResult {
    this.catchUp();
    const main = this.mainEntry;
    if (main && main.generation === this.generation && sameView(main, view)) {
      this.rendered = true;
      return main.result;
    }
    // A renderer selects each view once a frame: a view selected again with no gather since is a new frame (an
    // edit-mode World that isn't stepped), so gather first.
    if (this.generation === 0 || this.views.get(view.key)?.generation === this.generation) this.gather();
    this.rendered = true;
    return this.run(view, parent).result;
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

  // --- Readers of the selection's input, for the render core's LOD stage (task B23; nothing here changes a selection) ---

  /**
   * The index of the `LODGroup` group a member belongs to, or -1: it has none (it is outside any `LODGroup`, a group
   * of one; disabled; or not seen since it was enabled). Indices are those of {@link groupInput}.
   */
  lodGroupIndexOf(member: LodMember): number {
    const g = this.scene.memberOf(member)?.group;
    return g && g.owner ? g.index : -1;
  }

  /** The `LODGroup` at group index `index`, or null for an index that holds none (free, or a lone member's). */
  lodGroupAt(index: number): LODGroup | null {
    return this.scene.entryAt(index)?.owner ?? null;
  }

  /** The ECS entity of the node of the `LODGroup` at group index `index`, or -1 for an index that holds none. */
  lodGroupEntityAt(index: number): number {
    const g = this.scene.entryAt(index);
    return g && g.owner ? g.entity : -1;
  }

  /** How many group indices are in use (the highest + 1): {@link groupInput}'s rows. */
  get groupIndices(): number {
    return this.scene.groupIndices;
  }

  /**
   * Each group's selection input as of the last gather (sphere, size, heights, levels, forced level, fade duration),
   * by group index: the arrays the selection reads. The object is the service's: read it, never write it.
   */
  get groupInput(): Readonly<SelectionGroups & { readonly fadeDuration: Float32Array }> {
    return this.scene.input;
  }

  /** The clock the selection's crossfades advance on, in seconds (a view's fade steps by its change since that view was last selected). */
  get clock(): number {
    return this.now;
  }

  /** The group index the editor's level preview shows in scene views (`setLodPreview`), or -1: none, or its group is not live. */
  get previewGroup(): number {
    const p = this.lodPreview;
    return p ? (this.scene.groupOf(p.group)?.index ?? -1) : -1;
  }

  /** The level that preview draws; -1: culled. */
  get previewLevel(): number {
    return this.lodPreview?.level ?? 0;
  }

  /**
   * The result whose levels `result`'s view took this frame (`levelsFrom: "parent"`, ADR 0801), or null: it selected
   * for itself, or it is not a result this service holds.
   */
  followed(result: VisibilityResult): VisibilityResult | null {
    const v = this.views.get(result.view.key);
    return v && v.result === result && v.followed && v.followed.generation === v.generation ? v.followed.result : null;
  }

  /** A group's level for the main camera: 0 without a camera or before its first frame, -1 when LOD-culled. */
  levelOf(group: LODGroup): number {
    this.catchUp();
    const e = this.scene.groupOf(group);
    const main = this.mainEntry;
    if (!e || !main || e.index >= main.groupOut.levels.length) return 0;
    const level = main.groupOut.levels[e.index];
    return level === LOD_CULLED ? -1 : level;
  }

  /** Why a group is or isn't drawn for the main camera: `"drawn"` without a camera or before its first frame. */
  visibilityOf(group: LODGroup): LodVisibility {
    this.catchUp();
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
    this.catchUp();
    return this.occlusion.roleOf(member, this.scene.memberOf(member) ?? null);
  }

  /** The statistics of a view's last selection (`LODGroup`s only), or null when it hasn't been selected. */
  stats(key: ViewKey): VisibilityStats | null {
    const v = this.views.get(key);
    if (!v) return null;
    if (!v.counted) this.count(v);
    return v.stats;
  }

  /** The statistics of a view's last occlusion run, or null when it hasn't been selected or occlusion didn't run. */
  occlusionStats(key: ViewKey): OcclusionStatsRecord | null {
    return this.views.get(key)?.stats.occlusion ?? null;
  }

  /** Forget a view: its buffers, hysteresis and occlusion capture (a camera removed, a probe face done). */
  forgetView(key: ViewKey): void {
    const v = this.views.get(key);
    this.views.delete(key);
    if (v) this.viewList.splice(this.viewList.indexOf(v), 1);
    this.state.dropView(key);
    this.occlusion.forget(key);
    if (!v) return;
    if (this.mainEntry === v) this.mainEntry = null;
    // A scene view gone gives back the occlusion view it kept for itself.
    if (v.result.view.kind === "sceneView" && !this.viewList.some((o) => o.result.view.kind === "sceneView")) this.occlusion.reserveForSceneView(false);
  }

  dispose(): void {
    this.removeHook();
    this.scene.clear();
    this.views.clear();
    this.viewList.length = 0;
    this.occlusion.dispose();
    this.mainEntry = null;
  }

  // --- gathering -------------------------------------------------------------------------------------------------

  /** Once a frame: the fade clock, the views no one draws any more, then members, bounds and the selection input. */
  private gather(): void {
    ++this.generation;
    this.tick();
    const list = this.viewList;
    for (let i = list.length - 1; i >= 0; i--) {
      const v = list[i]!;
      if (this.generation - v.generation > VIEW_EXPIRY_GATHERS) this.forgetView(v.key);
    }
    this.scene.gather();
  }

  /** Advance the fade clock: by the World's real time, or a 60th of a second where it doesn't advance. */
  private tick(): void {
    const time = this.world.time;
    const real = time.realtimeSinceStartup;
    const delta = this.lastRealtime >= 0 ? real - this.lastRealtime : 0;
    this.lastRealtime = real;
    const frame = time.frameCount;
    // A new frame steps; the same frame drawn again doesn't; the same frame gathered again (before it's drawn) keeps it.
    if (frame !== this.lastFrame) this.stepping = true;
    else if (this.rendered) this.stepping = false;
    if (delta > 0) this.now += delta;
    else if (frame === this.lastFrame && this.rendered) this.now += 1 / 60; // a World that isn't stepped, drawn again
    // Otherwise the same frame again (the animation gather's `update`, then the one after propagation): no advance.
    this.lastFrame = frame;
    this.rendered = false;
  }

  // --- selecting -------------------------------------------------------------------------------------------------

  private previewOf(p: { group: LODGroup; level: number }): { group: number; level: number } | null {
    const e = this.scene.groupOf(p.group);
    if (!e) return null;
    this.preview.group = e.index;
    this.preview.level = p.level;
    return this.preview;
  }

  /** The tier occlusion runs with for the view the renderer depth-tests: the Medium tier's buffer and budget, made once per tier. */
  private coarse(tier: Readonly<QualityTier>): Readonly<QualityTier> {
    const c = this.coarseTier;
    if (c.of !== tier) {
      c.of = tier;
      c.tier = { ...tier, occlusionBuffer: "low", occluderBudget: Math.min(tier.occluderBudget, COARSE_OCCLUDERS) };
    }
    return c.tier!;
  }

  /** The members' flat slots, group indices and shadow flags (`scatter`), brought up to date. */
  private refreshScatter(): typeof this.scatter {
    const sc = this.scatter, scene = this.scene, changes = MeshRenderer._changes;
    const members = scene.memberEntries;
    if (sc.rebuilds !== scene.rebuilds || !changes.readable(sc.read) || sc.count !== members.length) {
      const n = members.length;
      if (sc.slot.length < n) {
        sc.slot = new Int32Array(n * 2);
        sc.group = new Int32Array(n * 2);
        sc.casts = new Uint8Array(n * 2);
      }
      sc.at.clear();
      sc.polled.length = 0;
      for (let k = 0; k < n; k++) {
        const m = members[k]!;
        sc.slot[k] = m.slot;
        sc.group[k] = m.group!.index;
        sc.casts[k] = castsShadows(m.member) ? 1 : 0;
        sc.at.set(m.member, k);
        if (!(m.member instanceof MeshRenderer)) sc.polled.push(k);
      }
      sc.count = n;
      sc.slots = scene.slots;
      // Whether the members hold every slot once, so a run writes each of a result's slots and needn't clear them first.
      let dense = n === sc.slots;
      if (dense) {
        const seen = new Uint8Array(n);
        for (let k = 0; k < n && dense; k++) {
          const s = sc.slot[k]!;
          if (s < 0 || s >= n || seen[s]) dense = false;
          else seen[s] = 1;
        }
      }
      sc.dense = dense;
      sc.rebuilds = scene.rebuilds;
    } else {
      for (let p = sc.read; p < changes.end; p++) {
        const k = sc.at.get(changes.at(p));
        if (k !== undefined) sc.casts[k] = castsShadows(members[k]!.member) ? 1 : 0;
      }
      for (let i = 0; i < sc.polled.length; i++) sc.casts[sc.polled[i]!] = castsShadows(members[sc.polled[i]!]!.member) ? 1 : 0;
    }
    sc.read = changes.end;
    return sc;
  }

  private run(view: VisibilityView, parent: VisibilityResult | null = null): ViewEntry {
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
      const previous = v;
      v = {
        key: view.key,
        result: { view, levels: new Uint8Array(sn), casterLevels: new Uint8Array(sn), hidden: new Uint8Array(sn), fade: new Float32Array(sn) },
        fadeLevels: new Uint8Array(sn),
        groupOut: { levels: new Uint8Array(gn), casterLevels: new Uint8Array(gn), hidden: new Uint8Array(gn), fade: new Float32Array(gn), fadeFrom: new Uint8Array(gn) },
        stats: { groups: 0, perLevel: [], lodCulled: 0, fading: 0, occlusion: null },
        counted: false,
        occlusionStats: { occluders: 0, triangles: 0, tested: 0, culled: 0, ms: 0 },
        selected: { viewProjection: new Float32Array(16), heightPx: 0, projection: "perspective" },
        generation: 0,
        followed: null,
        lowFrames: 0,
        pausedFrames: 0,
      };
      if (previous) this.viewList[this.viewList.indexOf(previous)] = v;
      else this.viewList.push(v);
      this.views.set(view.key, v);
    } else v.result.view = view;
    v.generation = this.generation;
    const selected = v.selected;
    selected.viewProjection.set(view.viewProjection);
    selected.heightPx = view.heightPx;
    selected.projection = view.projection;
    const tier: Readonly<QualityTier> = Graphics.tier;
    const out = v.groupOut;
    const preview = view.kind === "sceneView" && this.lodPreview ? this.previewOf(this.lodPreview) : null;
    // The fade clock goes in as the state's (a number passed to `selectLevels` would be boxed each call).
    this.state.clock = this.now;
    const from = view.levelsFrom === "parent" && parent ? this.views.get(parent.view.key) : undefined;
    if (from && from !== v && from.result === parent && from.generation === this.generation && from.groupOut.levels.length >= groups) {
      followLevels(view, scene.input, from.groupOut, out);
      v.followed = from;
    } else {
      selectLevels(view, scene.input, tier, this.state, out, undefined, preview);
      v.followed = null;
    }
    const occluding: Readonly<QualityTier> = view.key === this.depthTested && tier.occlusionBuffer === "high" ? this.coarse(tier) : tier;
    const occlusion = this.occlusion.run(view, this.occlusionScene, out, v, occluding, this.generation, v.occlusionStats, this.stepping);
    const r = v.result;
    const levels = r.levels as Uint8Array, casters = r.casterLevels as Uint8Array, hidden = r.hidden as Uint8Array, fade = r.fade as Float32Array;
    const fadeLevels = v.fadeLevels, fadeFrom = out.fadeFrom!;
    const sc = this.refreshScatter();
    // Slots no member holds are drawn by no one: all of them, or (every slot held, `dense`) those past the last.
    const clearFrom = sc.dense && sc.slots === slots ? slots : 0;
    levels.fill(LOD_CULLED, clearFrom);
    casters.fill(LOD_CULLED, clearFrom);
    hidden.fill(1, clearFrom);
    fade.fill(0, clearFrom);
    fadeLevels.fill(LOD_CULLED, clearFrom);
    const slotOf = sc.slot, groupOf = sc.group, casts = sc.casts;
    const ol = out.levels, oh = out.hidden, oc = out.casterLevels, of = out.fade;
    for (let k = 0; k < sc.count; k++) {
      const s = slotOf[k]!, g = groupOf[k]!;
      levels[s] = ol[g]!;
      hidden[s] = oh[g]!;
      casters[s] = casts[k] ? oc[g]! : LOD_CULLED;
      fade[s] = of[g]!;
      fadeLevels[s] = fadeFrom[g]!;
    }
    v.stats.occlusion = occlusion;
    v.counted = false;
    return v;
  }

  /** Count a view's groups for its statistics (`stats`), as its last run selected them. */
  private count(v: ViewEntry): void {
    const scene = this.scene, out = v.groupOut;
    let count = 0, lodCulled = 0, fading = 0;
    const stats = v.stats, perLevel = stats.perLevel;
    // Counted in place: zeroed, then cut to the highest level drawn (a steady frame keeps its length, so its store).
    for (let i = 0; i < perLevel.length; i++) perLevel[i] = 0;
    let levelsUsed = 0;
    const groupEntries = scene.groupEntries;
    for (let k = 0; k < groupEntries.length; k++) {
      const g = groupEntries[k]!;
      if (!g.owner) continue;
      count++;
      const level = out.levels[g.index];
      if (out.fade[g.index] !== 0) fading++;
      if (level === LOD_CULLED) lodCulled++;
      else if (!out.hidden[g.index]) {
        while (perLevel.length <= level) perLevel.push(0);
        perLevel[level]!++;
        if (level >= levelsUsed) levelsUsed = level + 1;
      }
    }
    if (perLevel.length !== levelsUsed) perLevel.length = levelsUsed;
    stats.groups = count;
    stats.lodCulled = lodCulled;
    stats.fading = fading;
    v.counted = true;
  }
}

/** Whether a member casts shadows now. */
const castsShadows = (m: LodMember): boolean => !!m.castShadows;

/** The World's main camera: the enabled `Camera` with the lowest depth (the first such, as `Camera.main`). */
function mainCamera(world: World): Camera | null {
  let best: Camera | null = null;
  const cameras = world._componentsOfType(Camera);
  for (let i = 0; i < cameras.length; i++) {
    const c = cameras[i]!;
    if (c.isActiveAndEnabled && (!best || c.depth < best.depth)) best = c;
  }
  return best;
}

/** Whether `b` is the view entry `a` was last selected with: same key, height, projection and matrix. */
function sameView(a: ViewEntry, b: VisibilityView): boolean {
  const s = a.selected;
  if (a.key !== b.key || s.heightPx !== b.heightPx || s.projection !== b.projection) return false;
  const m = s.viewProjection, n = b.viewProjection;
  for (let i = 0; i < 16; i++) if (m[i] !== n[i]) return false;
  return true;
}

/**
 * @internal The World's visibility stage, or null while it isn't running there (no `LODGroup` yet, and no drawer asked
 * for it with {@link requireVisibilityService}).
 */
export function visibilityService(world: World): VisibilityService | null {
  return (_worldServiceOf(world, VISIBILITY_SERVICE_ID) as VisibilityService | null) ?? null;
}

/**
 * @internal Start the stage in `world` for a drawer that needs levels per view where no `LODGroup` asked for them: a
 * renderer whose model mesh draws through clusters (ADR 0781 §5), as Unreal draws a Nanite mesh with no LOD component in
 * the level. The service's `neededBy` can't say it: whether a model has clusters is known only once it has loaded, and
 * only the drawer knows whether clusters draw at all (`Graphics.clusters`, WebGPU). Nothing while it runs or is starting,
 * so a drawer may ask on every sync; it runs from the next frame (or at once, once its code has loaded on the page).
 */
export function requireVisibilityService(world: World): void {
  if (_worldServiceOf(world, VISIBILITY_SERVICE_ID) !== null || _worldServiceStarting(world, VISIBILITY_SERVICE_ID)) return;
  _startWorldService(world, VISIBILITY_SERVICE_ID).catch((err: unknown) => console.error(`[myco] World service "${VISIBILITY_SERVICE_ID}" couldn't start:`, err));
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
  // An `LODGroup` starts it; so does a renderer that draws through clusters, once its drawer sees one (`requireVisibilityService`).
  neededBy: { components: ["engine.LODGroup"] },
  // Every World selects: the editor's (its scene view and `currentLevel` in edit mode), the player's, servers'.
  runsIn: () => true,
});
