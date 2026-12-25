/**
 * The render core's views and passes of a frame (ADR 0827, ADR 0829; the proof's task P3b): while a core host runs
 * for the scene, every view the mesh feature lists drawables for has a row in the core's view table, its visibility
 * result is the view's block of the view inputs, and every pass the feature builds a list for has a row in the pass
 * table (`proof-layouts.md` sections 2.5 and 2.6, revision 2). With the scene's rows (`coreMeshRows.ts`) that is all
 * the core needs to build the lists the feature's `prepareViews` builds today.
 *
 * **Nothing here loops over renderers.** A view's inputs are five block copies of the visibility service's result
 * arrays (`TypedArray.set`), whatever the scene holds; the rest is a row a view and a row a pass.
 *
 * **Rows.** View `v` of the frame is row `first + v` of the view table, where `first` is the frame's view count
 * when this feed prepares (0: the mesh feature's feed is the host's first). Its inputs are rows
 * `row × vis_slots` onwards of the view inputs, with the `vis_slots` the host sent the core (`CoreHost.sent`), not
 * the service's count of the moment. Passes likewise from the frame's pass count: one for each view the feature
 * lists (its key is the view's), then the casters pass (`CASTERS_PASS`). A feed that runs later (the cascades', task
 * P7b) writes its passes after these.
 *
 * **What the rows say** beyond the layout's columns:
 *
 * - A view's `planes` and `view_projection` are the visibility view's own arrays (`visibility/views.ts`), copied:
 *   column-major, depth 0 to 1, relative to the render origin.
 * - A view pass is `SEEN_ONLY` unless the GPU culls the view (`MeshBatches.culledOnGpu`), and `CLUSTERS` where the
 *   view draws cluster meshes.
 * - The casters pass names the view whose inputs carry `caster_levels` (flag `CASTERS`): the view the casters'
 *   result is of. Without a casters result, or when it is of no listed view, that is a view row of its own.
 * - A scene view that tints what it draws (the editor's debug views) has a view row and **no pass**: the feature
 *   lists it itself, in materials no batch row stands for.
 * - A view the service gave no outgoing levels for does not crossfade: its `fade` block is 0.
 *
 * The view table's `jitter` and `dr_scale` are written 0 and 1: a visibility view carries neither.
 *
 * Loaded with the core (`coreFeeds.ts`): never in the product while every switch of `Graphics.renderCore` is off.
 */
import { PASS, PASS_FLAGS, PASS_KIND_CASTERS, PASS_KIND_VIEW, VIEW, VIEW_FLAGS, VIEW_INPUTS, VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW, VIEW_KIND_PROBE, VIEW_KIND_SCENE, VIEW_KIND_TEXTURE } from "../core/abi";
import { fnv1aUtf16 } from "../../core/hash";
import type { CoreHost, FrameCapacities, FrameInputs } from "../core/CoreHost";
import { LOD_CULLED, type VisibilityResult, type VisibilityView } from "../visibility/types";
import type { CoreMeshRows } from "./coreMeshRows";
import type { FeatureView } from "./feature";
import { CASTERS_PASS } from "./meshBatches";

/** What the view rows ask of the mesh feature. */
export interface ViewSource {
  /** Whether the GPU culls the pass of this key: it then lists the instances its view does not see too. */
  culledOnGpu(pass: string): boolean;
  /** How many slots the visibility service's results hold now. */
  slots(): number;
  /** A result's outgoing levels while it crossfades, or null (`VisibilityService.fadeLevels`). */
  fadeLevels(result: VisibilityResult): Uint8Array | null;
  /** The main camera's result this frame, or null. */
  main(): VisibilityResult | null;
}

/** A drawable's `vis_mask` has a bit a view: the core takes no more views a frame. */
const MAX_VIEWS = 32;
/** Every layer a node can be on (bits 0 to 30), and with the editor's (bit 31). */
const NODE_LAYERS = 0x7fffffff;
const EVERY_LAYER = 0xffffffff;

const KINDS: Record<VisibilityView["kind"], number> = { camera: VIEW_KIND_CAMERA, texture: VIEW_KIND_TEXTURE, sceneView: VIEW_KIND_SCENE, preview: VIEW_KIND_PREVIEW, probe: VIEW_KIND_PROBE };

/** A key's hash, as the rows' `key_hash`: over its UTF-16 units, because that reads the string in place (the UTF-8 hash encodes it first, an allocation a frame; the value is never stored). */
const hashKey = fnv1aUtf16;

/** `from`'s first `n` values to `to` from `at`: the whole array where that is what it holds, so nothing is made. */
function put<T extends Uint8Array | Float32Array>(to: T, from: T, at: number, n: number): void {
  to.set(from.length === n ? from : from.subarray(0, n), at);
}

/** See the file's header. */
export class CoreViewRows {
  /** What `prepareViews` last listed, until a frame of the core takes it. */
  private views: readonly FeatureView[] | null = null;
  private casters: VisibilityResult | null = null;
  private clusterViews: readonly boolean[] = [];
  private tinted: readonly boolean[] | null = null;

  /** This frame's view rows, from row `firstView`: the view, its result, its flags. */
  private firstView = 0;
  private readonly rowViews: VisibilityView[] = [];
  private readonly rowResults: (VisibilityResult | null)[] = [];
  private readonly rowFlags: number[] = [];
  /** This frame's pass rows, from row `firstPass`: its key, kind, flags, layers and its view's row. */
  private firstPass = 0;
  private readonly passKeys: string[] = [];
  private readonly passKinds: number[] = [];
  private readonly passFlags: number[] = [];
  private readonly passMasks: number[] = [];
  private readonly passViews: number[] = [];
  private castersAt = -1;
  private warned = false;

  constructor(private readonly source: ViewSource, private readonly meshes: CoreMeshRows) {}

  /** The views this frame has rows for, and the passes. */
  get viewCount(): number {
    return this.rowViews.length;
  }
  get passCount(): number {
    return this.passKeys.length;
  }

  /** The row of the view with this key in the frame last prepared, or -1. */
  viewRowOf(key: string): number {
    const views = this.rowViews;
    for (let i = 0; i < views.length; i++) if (views[i]!.key === key) return this.firstView + i;
    return -1;
  }

  /**
   * The row of the pass with this key in the frame last prepared (a view's key, or `CASTERS_PASS`), or -1: the pass
   * has no row, and its list is the feature's own. A range of the core's lists names its pass by this row.
   */
  passRowOf(key: string): number {
    const keys = this.passKeys;
    for (let i = 0; i < keys.length; i++) if (keys[i] === key) return this.firstPass + i;
    return -1;
  }

  /**
   * The key of the pass at `row` in the frame last prepared (a view's key, or `CASTERS_PASS`), or null for a row that
   * is none of this frame's view and casters passes: {@link passRowOf} the other way, for whoever walks the core's
   * ranges (task P5).
   */
  passKey(row: number): string | null {
    return this.passKeys[row - this.firstPass] ?? null;
  }

  /** The casters pass's row in the frame last prepared, or -1; and the row of the view its caster levels are of. */
  get castersPass(): number {
    return this.castersAt < 0 ? -1 : this.firstPass + this.castersAt;
  }
  get castersView(): number {
    return this.castersAt < 0 ? -1 : this.passViews[this.castersAt]!;
  }

  /**
   * The mesh feature's, from `prepareViews`: the views it just listed, the casters' result, which views draw
   * clusters, and which are tinted (null: none). The core's next frame takes them.
   */
  record(views: readonly FeatureView[], casters: VisibilityResult | null, clusterViews: readonly boolean[], tinted: readonly boolean[] | null): void {
    this.views = views;
    this.casters = casters;
    this.clusterViews = clusterViews;
    this.tinted = tinted;
  }

  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    const { rowViews, rowResults, rowFlags, passKeys, passKinds, passFlags, passMasks, passViews, source } = this;
    rowViews.length = rowResults.length = rowFlags.length = 0;
    passKeys.length = passKinds.length = passFlags.length = passMasks.length = passViews.length = 0;
    this.castersAt = -1;
    this.firstView = settings.viewCount;
    this.firstPass = settings.passCount;
    const views = this.views, casters = this.casters;
    this.views = null;
    this.casters = null;
    if (!views || !views.length) return; // no view was listed this frame: no rows, and the core plans nothing
    const main = source.main();
    const room = MAX_VIEWS - this.firstView;
    let castersRow = -1;
    for (let k = 0; k < views.length; k++) {
      if (rowViews.length >= room) {
        this.tooMany();
        break;
      }
      const v = views[k]!;
      const row = this.firstView + rowViews.length;
      rowViews.push(v.visibility);
      rowResults.push(v.result);
      rowFlags.push(v.result !== null && v.result === main ? VIEW_FLAGS.MAIN : 0);
      if (casters !== null && v.result === casters && castersRow < 0) castersRow = row;
      if (this.tinted?.[k]) continue;
      const key = v.visibility.key;
      passKeys.push(key);
      passKinds.push(PASS_KIND_VIEW);
      passFlags.push((this.clusterViews[k] ? PASS_FLAGS.CLUSTERS : 0) | (source.culledOnGpu(key) ? 0 : PASS_FLAGS.SEEN_ONLY));
      // A camera draws its culling mask's layers; a probe's capture, which has no camera, every node's.
      passMasks.push(v.camera ? v.camera.layerMask >>> 0 : NODE_LAYERS);
      passViews.push(row);
    }
    // The casters' levels are a view's inputs: the view of their result, else a view row of their own.
    if (castersRow < 0) {
      if (rowViews.length < room) {
        castersRow = this.firstView + rowViews.length;
        rowViews.push(casters ? casters.view : views[0]!.visibility);
        rowResults.push(casters);
        rowFlags.push(0);
      } else this.tooMany();
    }
    if (castersRow >= 0) {
      rowFlags[castersRow - this.firstView]! |= VIEW_FLAGS.CASTERS;
      this.castersAt = passKeys.length;
      passKeys.push(CASTERS_PASS);
      passKinds.push(PASS_KIND_CASTERS);
      passFlags.push(0);
      passMasks.push(EVERY_LAYER);
      passViews.push(castersRow);
    }
    settings.viewCount += rowViews.length;
    settings.passCount += passKeys.length;
    capacities.views = Math.max(capacities.views, settings.viewCount);
    capacities.passes = Math.max(capacities.passes, settings.passCount);
    let slots = Math.max(capacities.visSlots, source.slots());
    for (let i = 0; i < rowResults.length; i++) {
      const result = rowResults[i];
      if (result && result.levels.length > slots) slots = result.levels.length;
    }
    capacities.visSlots = slots;
    // The lists' bounds, with no walk over anything: a pass lists a drawable once, or twice while it crossfades,
    // which only a persistent view's drawables that can fade do; a casting drawable has a caster row a submesh.
    const drawables = this.meshes.drawables, fading = this.meshes.fading;
    let instances = 0;
    for (let p = 0; p < passKeys.length; p++) instances += drawables + (rowViews[passViews[p]! - this.firstView]!.persistent ? fading : 0);
    capacities.instances += instances;
    capacities.ranges += passKeys.length * this.meshes.batchCount;
    if (this.castersAt >= 0) capacities.casters = Math.max(capacities.casters, (drawables + fading) * this.meshes.submeshesMost);
  }

  write(host: CoreHost): void {
    const { rowViews, rowResults, rowFlags, passKeys, source } = this;
    if (!rowViews.length) return;
    const view = host.table(VIEW), pass = host.table(PASS), inputs = host.table(VIEW_INPUTS);
    const slots = host.sent.visSlots;
    const { levels, hidden, fadeLevels, casterLevels, fade } = inputs;
    for (let i = 0; i < rowViews.length; i++) {
      const row = this.firstView + i;
      if (row >= view.viewId.length || (row + 1) * slots > levels.length) break; // the frame holds fewer than were asked for
      const v = rowViews[i]!;
      view.viewId[row] = row;
      view.keyHash[row] = hashKey(v.key);
      view.kind[row] = KINDS[v.kind];
      view.cascadeCount[row] = 0;
      view.flags[row] = rowFlags[i]!;
      view.width[row] = Math.min(0xffff, Math.round((v.heightPx * v.sy) / (v.sx || 1)));
      view.height[row] = Math.min(0xffff, v.heightPx);
      view.drScale[row] = 1;
      view.near[row] = v.near;
      view.far[row] = v.far;
      view.fovY[row] = v.fovY;
      view.jitter[row * 2] = view.jitter[row * 2 + 1] = 0;
      view.viewProjection.set(v.viewProjection, row * 16);
      view.planes.set(v.planes, row * 24);

      // The view's block of the inputs: the service's arrays as they are, and past their end a renderer with no
      // answer, which draws whole at level 0 as one without a slot does.
      const at = row * slots, end = at + slots;
      const result = rowResults[i];
      if (!result) {
        levels.fill(0, at, end);
        hidden.fill(0, at, end);
        fadeLevels.fill(LOD_CULLED, at, end);
        fade.fill(0, at, end);
        if (rowFlags[i]! & VIEW_FLAGS.CASTERS) casterLevels.fill(0, at, end);
        continue;
      }
      // The slots the result answers for: its arrays' length, which `prepare` made the frame's `vis_slots` hold.
      const n = Math.min(result.levels.length, result.hidden.length, slots);
      put(levels, result.levels, at, n);
      put(hidden, result.hidden, at, n);
      const outgoing = source.fadeLevels(result);
      if (outgoing && outgoing.length >= n && result.fade.length >= n) {
        put(fadeLevels, outgoing, at, n);
        put(fade, result.fade, at, n);
      } else {
        // No outgoing levels: nothing of this view crossfades.
        fadeLevels.fill(LOD_CULLED, at, at + n);
        fade.fill(0, at, at + n);
      }
      if (rowFlags[i]! & VIEW_FLAGS.CASTERS) {
        if (result.casterLevels.length >= n) put(casterLevels, result.casterLevels, at, n);
        else casterLevels.fill(0, at, at + n);
      }
      if (n < slots) {
        levels.fill(0, at + n, end);
        hidden.fill(0, at + n, end);
        fadeLevels.fill(LOD_CULLED, at + n, end);
        fade.fill(0, at + n, end);
        if (rowFlags[i]! & VIEW_FLAGS.CASTERS) casterLevels.fill(0, at + n, end);
      }
    }
    for (let p = 0; p < passKeys.length; p++) {
      const row = this.firstPass + p;
      if (row >= pass.kind.length) break;
      pass.kind[row] = this.passKinds[p]!;
      pass.which[row] = 0;
      pass.flags[row] = this.passFlags[p]!;
      pass.view[row] = this.passViews[p]!;
      pass.layerMaskLo[row] = this.passMasks[p]! & 0xffff;
      pass.layerMaskHi[row] = this.passMasks[p]! >>> 16;
      pass.keyHash[row] = hashKey(passKeys[p]!);
    }
  }

  /** The host is gone: no frame's rows are held. */
  detach(): void {
    this.rowViews.length = this.rowResults.length = this.rowFlags.length = 0;
    this.passKeys.length = this.passKinds.length = this.passFlags.length = this.passMasks.length = this.passViews.length = 0;
    this.castersAt = -1;
    this.views = null;
    this.casters = null;
  }

  private tooMany(): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[myco] the render core takes ${MAX_VIEWS} views a frame: the views past that have no rows in it this frame, and the renderer lists them itself.`);
  }
}
