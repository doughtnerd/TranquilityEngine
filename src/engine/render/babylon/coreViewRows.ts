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
 * - A view's `view_matrix` and `projection` are its camera's, on either path (the lights stage reads them); a row
 *   with no camera (a probe's capture, the casters' own) keeps the plan's, or by hand has the identity and its
 *   view-projection.
 * - Flags of revision 7: `ORTHOGRAPHIC` for an orthographic view, `TRANSIENT` for one that is not `persistent`,
 *   `OCCLUDE` for one that asks for occlusion (not the casters' own row, which no view draws).
 * - Each row's parameters (table 20, `ViewParams`) are written whole every frame: the eye, field of view or
 *   orthographic half height, near, far, projection scales, the layers drawn, the drawn size, the level offset, the
 *   earlier row whose levels the view took (`levelsFrom: "parent"`, as the service's `followed` says), and for the
 *   scene view the editor's level preview.
 *
 * **The LOD stage** (task B23; while {@link ViewSource.lod} gives the visibility service). Each of the service's
 * `LODGroup`s has a row in the core's LOD group table (`LodWriter`), written when its selection input changes;
 * {@link CoreViewRows.lodGroupRow} gives a group's row to the mesh rows, whose drawables name it (`lod_group`). Each
 * frame the core is asked for `LOD_SELECT` with the quality tier's fields and the service's clock, so it selects the
 * service's levels, crossfades and caster levels itself, operation for operation, and its lists take them in place of
 * the view inputs'. That holds only while the core has selected every frame the service has: after a frame it did not
 * run (refused, a feed that threw before the writes, extraction off), it is not asked again on that host, and the lists
 * take the view inputs' levels, which are the service's.
 *
 * **The occlusion stage** (task B26). While `extraction` is on, the World runs its visibility stage, the quality tier
 * occludes and a view row asks, the core is asked for `OCCLUSION` with the tier's fields; the mesh rows declare what
 * each renderer occludes with (`CoreMeshRows.occluders`) and name it on its row, and the rows here carry each view's
 * occlusion inputs. The core's lists then leave out what its occlusion hides as well as what the view inputs' `hidden`
 * says: the TypeScript pass still runs and still writes its `hidden` 2 (other features read it, and it is the off arm),
 * so a drawable is left out where either hides it.
 *
 * **The requests path** (task B16; on while {@link ViewSource.planViews} says so, off by default). When this feed's
 * view rows start at row 0 and number at most `MAX_VIEW_REQUESTS`, `write` sends the core one view request a row
 * (`CoreHost.requestView`) and has it plan them (`CoreHost.planViews`, `render-plan`'s `plan_views`) instead of writing
 * the rows itself. Each request is a canvas camera at depth 0 drawing the row's own width and height whole, so the
 * plan keeps the rows' order (a stable sort of equal depths) and writes `view_id` (the core's handle of the key, kept
 * from frame to frame), `key_hash`, the drawn size, `near`, `far`, `fov_y`, `rect`, `view_matrix` and `projection`. Its
 * world matrix is the view's axes as its arrays hold them: forward the near plane's normal, right and up the
 * view-projection's first two rows normalised, the view's position. Then `kind` and `flags` are written over with this
 * feed's (the plan's say what `planFrame()` would of cameras; these rows are the mesh feature's views, the casters' own
 * among them), and so are `view_projection` and `planes`, with the visibility view's own: the lists must be the ones
 * the renderer's own culling makes, and the axes read back from `f32` arrays give the same matrices within rounding,
 * not to the bit. When the core refuses, or plans another count, the rows are written by hand and a warning says so,
 * once.
 *
 * Loaded with the core (`coreFeeds.ts`): never in the product while every switch of `Graphics.renderCore` is off.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { PASS, PASS_FLAGS, PASS_KIND_CASTERS, PASS_KIND_VIEW, VIEW, VIEW_FLAGS, VIEW_INPUTS, VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW, VIEW_KIND_PROBE, VIEW_KIND_SCENE, VIEW_KIND_TEXTURE, VIEW_PARAMS, type TableViews } from "../core/abi";
import { fnv1aUtf16 } from "../../core/hash";
import type { CoreHost, FrameCapacities, FrameInputs } from "../core/CoreHost";
import { LOD_GROUP_LEVELS, LodWriter, lodGroupRow, type LodGroupRow } from "../core/LodWriter";
import { HANDLE_INDEX_MASK } from "../core/MeshWriter";
import { occlusionTier } from "../core/Occluders";
import { MAX_VIEW_REQUESTS, type ViewRequest } from "../core/ViewRequests";
import { Graphics } from "../Graphics";
import type { SelectionGroups } from "../visibility/select";
import { LOD_CULLED, type VisibilityResult, type VisibilityView } from "../visibility/types";
import type { CoreMeshRows } from "./coreMeshRows";
import type { FeatureView } from "./feature";
import { cameraOfView } from "./featureViews";
import { CASTERS_PASS } from "./meshBatches";

/**
 * What the core's LOD stage reads of the visibility service (task B23; `VisibilityService`'s readers): its groups'
 * selection input by group index, which index holds an `LODGroup`, its clock, the scene view's preview, and which view
 * took another's levels.
 */
export interface LodSource {
  /** Changes when members join, leave or change group. */
  readonly membership: number;
  /** Group indices in use (the highest + 1). */
  readonly groupIndices: number;
  readonly groupInput: Readonly<SelectionGroups & { readonly fadeDuration: Float32Array }>;
  /** The `LODGroup` at a group index (compared by identity), or null: none there. */
  lodGroupAt(index: number): object | null;
  /** Its node's ECS entity, -1 for none. */
  lodGroupEntityAt(index: number): number;
  readonly clock: number;
  /** The previewed group's index (-1: none) and its level (-1: culled). */
  readonly previewGroup: number;
  readonly previewLevel: number;
  /** The result whose levels `result`'s view took this frame, or null. */
  followed(result: VisibilityResult): VisibilityResult | null;
}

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
  /**
   * Whether the view rows come from the core's plan (`CoreHost.planViews`, task B16) rather than being written here
   * by hand: see "The requests path" in the file's header. Absent or false: by hand, as before B16.
   */
  planViews?(): boolean;
  /**
   * The visibility service, for the core's LOD stage (task B23): its groups get rows in the core's LOD group table and
   * the stage is asked for. Absent or null (the World runs no visibility stage): the core is not asked to select.
   */
  lod?(): LodSource | null;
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

/** The identity, a row's view matrix when it has no camera and the core did not plan it. */
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/**
 * The view table's flags a visibility view gives (layout revision 7, read by the LOD and occlusion stages only):
 * `ORTHOGRAPHIC`, `TRANSIENT` for a view that keeps no hysteresis or fade, `OCCLUDE` for one that asks for occlusion.
 */
function viewFlagsOf(v: VisibilityView): number {
  return (v.projection === "orthographic" ? VIEW_FLAGS.ORTHOGRAPHIC : 0) | (v.persistent ? 0 : VIEW_FLAGS.TRANSIENT) | (v.occlusion ? VIEW_FLAGS.OCCLUDE : 0);
}

/** The view's drawn width: its height over its projection's aspect. */
function widthOf(v: VisibilityView): number {
  return Math.min(0xffff, Math.round((v.heightPx * v.sy) / (v.sx || 1)));
}

/** Writes `v`'s axes and position into `world` (column-major) as columns: right, up, forward, position. */
function axesOf(v: VisibilityView, world: Float32Array): void {
  const m = v.viewProjection, p = v.planes;
  const rl = Math.hypot(m[0]!, m[4]!, m[8]!) || 1, ul = Math.hypot(m[1]!, m[5]!, m[9]!) || 1;
  world[0] = m[0]! / rl;
  world[1] = m[4]! / rl;
  world[2] = m[8]! / rl;
  world[3] = 0;
  world[4] = m[1]! / ul;
  world[5] = m[5]! / ul;
  world[6] = m[9]! / ul;
  world[7] = 0;
  world[8] = p[0]!;
  world[9] = p[1]!;
  world[10] = p[2]!;
  world[11] = 0;
  world[12] = v.position[0];
  world[13] = v.position[1];
  world[14] = v.position[2];
  world[15] = 1;
}

/** Numbers of a group's row kept to tell a change: sphere (4), size, heights (8), count, forced level, fade duration. */
const GROUP_VALUES = 16;

/**
 * The visibility service's `LODGroup`s as rows of the core's LOD group table (task B23; see "The LOD stage" in the
 * file's header). A group index that holds an `LODGroup` has a row while it does; a group index handed to another
 * group gives its row back and takes a new one (the core forgets the old one's hysteresis, as the service does). A
 * row is written when the group's selection input differs from what it was last written with, which a still group
 * never does. Nothing here allocates a frame but when the indices in use grow.
 */
class LodGroupRows {
  readonly writer = new LodWriter();
  private host: CoreHost | null = null;
  private source: LodSource | null = null;
  /** The membership the rows were last brought up to, and how many groups wait for a row the table had none for. */
  private membership = -1;
  private missing = 0;
  /** By group index: its row's handle (0: none), the `LODGroup` it is for, and what the row was last written with. */
  private handles = new Uint32Array(16);
  private owners: (object | null)[] = [];
  private entities = new Int32Array(16);
  private values = new Float32Array(16 * GROUP_VALUES);
  private written = new Uint8Array(16);
  /** Indices with a row or an `LODGroup` at the last walk: the walk's end. */
  private indices = 0;
  private readonly row: LodGroupRow = lodGroupRow();
  /**
   * Whether the core has selected every frame on this host that the service has, so its hysteresis and crossfades
   * are the service's: only then is it asked to select. A frame the core did not run (refused, a feed that threw before
   * the writes, the extraction switch off) leaves its state behind the service's for good, and the lists then take
   * the service's levels from the view inputs, which are written every frame, until the next host.
   */
  private inStep = true;
  /** A frame was prepared whose writes have not run yet. */
  private awaiting = false;

  /**
   * The row of group index `index` in the core's table: 0 for none (-1 in, or an index that holds no `LODGroup`), -1
   * for an `LODGroup` that has no row yet (the table was full, or no frame has run on this host yet).
   */
  rowOf(index: number): number {
    if (index < 0) return 0;
    if (this.source === null || this.host === null) return -1; // not prepared on this host yet
    this.sync();
    if (index >= this.indices || (this.owners[index] ?? null) === null) return 0;
    const h = this.handles[index]!;
    return h === 0 ? -1 : h & HANDLE_INDEX_MASK;
  }

  /** The host of this frame: another than the last, and every row is that one's no more. */
  attach(host: CoreHost): void {
    if (host !== this.host) this.reset(host);
  }

  /** A feed's `prepare`, after {@link attach}: the rows asked for, the stage asked for, and the frame's tier and clock. */
  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs, source: LodSource | null): void {
    this.attach(host);
    if (source !== this.source) {
      // Another service (or none): every row is given back, and the next one's groups take new rows.
      // Its groups' rows are all new, so the core holds no history of them: in step with the new service.
      this.release();
      this.source = source;
      this.membership = -1;
      this.inStep = true;
      this.awaiting = false;
    }
    if (source === null) return;
    const groups = source.groupIndices;
    capacities.lodGroups = Math.max(capacities.lodGroups ?? 0, groups);
    this.writer.reserve(host, groups);
    this.sync();
    if (this.awaiting || !Graphics.renderCore.extraction) this.inStep = false;
    this.awaiting = true;
    if (!this.inStep) return;
    this.writer.request(host);
    settings.time = source.clock; // the service's own clock, which the selection's crossfades advance on
    this.writer.frame(settings, Graphics.tier);
  }

  /** A feed's `write`: each group's row whose input changed. */
  write(host: CoreHost): void {
    const source = this.source;
    if (source === null || host !== this.host) return;
    this.awaiting = false;
    this.sync();
    const input = source.groupInput;
    const { sphere, size, heights, heightStart, heightCount, forceLevel, fadeDuration } = input;
    const row = this.row, values = this.values;
    for (let g = 0; g < this.indices; g++) {
      const handle = this.handles[g]!;
      if (handle === 0) continue;
      const at = g * GROUP_VALUES, s = g * 4, h = heightStart[g]!;
      const count = Math.min(heightCount[g]!, LOD_GROUP_LEVELS);
      const entity = source.lodGroupEntityAt(g);
      let same = this.written[g] === 1 && this.entities[g] === entity;
      // The numbers the row is written with, compared as the f32 the row holds.
      same = same && values[at] === sphere[s] && values[at + 1] === sphere[s + 1] && values[at + 2] === sphere[s + 2] && values[at + 3] === sphere[s + 3];
      same = same && values[at + 4] === size[g] && values[at + 13] === count && values[at + 14] === forceLevel[g] && values[at + 15] === (fadeDuration[g] ?? 0);
      for (let k = 0; k < count && same; k++) same = values[at + 5 + k] === heights[h + k];
      if (same) continue;
      row.x = values[at] = sphere[s]!;
      row.y = values[at + 1] = sphere[s + 1]!;
      row.z = values[at + 2] = sphere[s + 2]!;
      row.radius = values[at + 3] = sphere[s + 3]!;
      row.size = values[at + 4] = size[g]!;
      row.heights.fill(0);
      for (let k = 0; k < count; k++) row.heights[k] = values[at + 5 + k] = heights[h + k]!;
      row.count = values[at + 13] = count;
      row.forceLevel = values[at + 14] = forceLevel[g]!;
      row.fadeDuration = values[at + 15] = fadeDuration[g] ?? 0;
      row.owner = entity < 0 ? 0 : entity;
      this.entities[g] = entity;
      this.written[g] = this.writer.write(host, handle, row) === 0 ? 0 : 1;
    }
  }

  /** The host is gone, or another came: its rows went with it. */
  reset(host: CoreHost | null): void {
    this.host = host;
    this.writer.detach();
    this.handles.fill(0);
    this.owners.length = 0;
    this.written.fill(0);
    this.indices = 0;
    this.missing = 0;
    this.membership = -1;
    this.inStep = true;
    this.awaiting = false;
  }

  /** Every row given back to the host (the service went). */
  private release(): void {
    const host = this.host;
    for (let g = 0; g < this.indices; g++) {
      if (host !== null) this.writer.free(host, this.handles[g]!);
      this.handles[g] = 0;
      this.written[g] = 0;
    }
    this.owners.length = 0;
    this.indices = 0;
    this.missing = 0;
  }

  /**
   * Brings the rows up to the service's groups when its membership changed, or a group still waits for a row: a
   * group index whose `LODGroup` changed gives its row back, one that holds an `LODGroup` with no row takes one.
   */
  private sync(): void {
    const source = this.source, host = this.host;
    if (source === null || host === null) return;
    const membership = source.membership;
    if (membership === this.membership && this.missing === 0) return;
    this.membership = membership;
    const n = source.groupIndices;
    if (this.handles.length < n) this.grow(n);
    const end = Math.max(n, this.indices);
    let missing = 0;
    for (let g = 0; g < end; g++) {
      const owner = g < n ? source.lodGroupAt(g) : null;
      if (owner !== (this.owners[g] ?? null)) {
        this.writer.free(host, this.handles[g]!);
        this.handles[g] = 0;
        this.written[g] = 0;
        this.owners[g] = owner;
      }
      if (owner !== null && this.handles[g] === 0) {
        this.handles[g] = this.writer.alloc(host);
        if (this.handles[g] === 0) missing++;
      }
    }
    this.owners.length = n;
    this.indices = n;
    this.missing = missing;
  }

  private grow(n: number): void {
    const size = Math.max(n, this.handles.length * 2);
    const handles = new Uint32Array(size), entities = new Int32Array(size), values = new Float32Array(size * GROUP_VALUES), written = new Uint8Array(size);
    handles.set(this.handles);
    entities.set(this.entities);
    values.set(this.values);
    written.set(this.written);
    this.handles = handles;
    this.entities = entities;
    this.values = values;
    this.written = written;
  }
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
  /** And its camera (null: a probe's capture, or the casters' own row) and the layers it draws. */
  private readonly rowCameras: (TargetCamera | null)[] = [];
  private readonly rowMasks: number[] = [];
  /** The visibility service's groups as the core's LOD group rows (task B23). */
  private readonly groups = new LodGroupRows();
  private lod: LodSource | null = null;
  /** This frame's pass rows, from row `firstPass`: its key, kind, flags, layers and its view's row. */
  private firstPass = 0;
  private readonly passKeys: string[] = [];
  private readonly passKinds: number[] = [];
  private readonly passFlags: number[] = [];
  private readonly passMasks: number[] = [];
  private readonly passViews: number[] = [];
  private castersAt = -1;
  private warned = false;
  private warnedPlan = false;
  /** The one request the requests path fills again for each row. */
  private readonly request: ViewRequest = {
    keyHash: 0, owner: 0, target: 0, post: 0, layerMask: 0, kind: VIEW_KIND_CAMERA, projection: 0, flags: 0,
    targetWidth: 0, targetHeight: 0, depth: 0, aspect: 0, fovY: 0, orthoSize: 0, near: 0, far: 0,
    rect: new Float32Array([0, 0, 1, 1]), background: new Float32Array(4), world: new Float32Array(16),
  };

  constructor(private readonly source: ViewSource, private readonly meshes: CoreMeshRows) {}

  /** The views this frame has rows for, and the passes. */
  get viewCount(): number {
    return this.rowViews.length;
  }
  get passCount(): number {
    return this.passKeys.length;
  }

  /**
   * The row in the core's LOD group table of the visibility service's group at `index` (`VisibilityService.lodGroupIndexOf`;
   * -1 in: none), which a drawable's `lod_group` names: 0 for none, -1 for a group with no row yet (its drawables wait
   * a frame). Task B23.
   */
  lodGroupRow(index: number): number {
    return this.groups.rowOf(index);
  }

  /** The row of the view with this key in the frame last prepared, or -1. */
  viewRowOf(key: string): number {
    const views = this.rowViews;
    for (let i = 0; i < views.length; i++) if (views[i]!.key === key) return this.firstView + i;
    return -1;
  }

  /**
   * The row of the view `camera` draws in the frame last prepared, whose `view_matrix` and `projection` are that
   * camera's (`write` writes them for every row with a camera), or -1: no row of this frame is drawn by it. The lights
   * stage's reader (`clusteredLightCulling.ts`) takes the core's lists only for such a row.
   */
  cameraRowOf(camera: object): number {
    const cameras = this.rowCameras;
    for (let i = 0; i < cameras.length; i++) if (cameras[i] === camera) return this.firstView + i;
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
    const { rowViews, rowResults, rowFlags, rowCameras, rowMasks, passKeys, passKinds, passFlags, passMasks, passViews, source } = this;
    rowViews.length = rowResults.length = rowFlags.length = rowCameras.length = rowMasks.length = 0;
    passKeys.length = passKinds.length = passFlags.length = passMasks.length = passViews.length = 0;
    this.castersAt = -1;
    this.firstView = settings.viewCount;
    this.firstPass = settings.passCount;
    this.groups.attach(host);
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
      // A camera draws its culling mask's layers; a probe's capture, which has no camera, every node's.
      const camera = cameraOfView(v.view);
      const mask = camera ? camera.layerMask >>> 0 : NODE_LAYERS;
      rowViews.push(v.visibility);
      rowResults.push(v.result);
      rowFlags.push((v.result !== null && v.result === main ? VIEW_FLAGS.MAIN : 0) | viewFlagsOf(v.visibility));
      rowCameras.push(camera);
      rowMasks.push(mask);
      if (casters !== null && v.result === casters && castersRow < 0) castersRow = row;
      if (this.tinted?.[k]) continue;
      const key = v.visibility.key;
      passKeys.push(key);
      passKinds.push(PASS_KIND_VIEW);
      passFlags.push((this.clusterViews[k] ? PASS_FLAGS.CLUSTERS : 0) | (source.culledOnGpu(key) ? 0 : PASS_FLAGS.SEEN_ONLY));
      passMasks.push(mask);
      passViews.push(row);
    }
    // The casters' levels are a view's inputs: the view of their result, else a view row of their own.
    if (castersRow < 0) {
      if (rowViews.length < room) {
        castersRow = this.firstView + rowViews.length;
        const v = casters ? casters.view : views[0]!.visibility;
        rowViews.push(v);
        rowResults.push(casters);
        // No view draws this row's inputs (its pass is the casters', which occlusion leaves alone): it asks for no
        // occlusion, so it takes none of the tier's occluding views (task B26).
        rowFlags.push(viewFlagsOf(v) & ~VIEW_FLAGS.OCCLUDE);
        rowCameras.push(null);
        rowMasks.push(EVERY_LAYER);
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
    // Task B23: the service's groups have rows, and the core selects their levels for these views.
    this.lod = source.lod?.() ?? null;
    this.groups.prepare(host, capacities, settings, this.lod);
    this.askOcclusion(host, capacities, settings);
  }

  /**
   * Task B26: the core's occlusion stage (`core/Occluders.ts`, task B25) for this frame, asked for while `extraction`
   * is on, the World runs its visibility stage, the quality tier occludes (a buffer, a budget, a view) and a view row
   * asks (`OCCLUDE` on a perspective view): the stage, the tier's fields in the frame's settings, and the arena's room
   * for the occluders' declarations waiting (the mesh rows declare them in their `write`, after `frame_begin`). Each
   * view row's occlusion inputs are what `write` writes for every row: its `OCCLUDE` flag in the view table and its eye,
   * near, far and projection scales in its parameters (table 20). The core then leaves
   * out of a view's lists what its occlusion hides, beside what the view inputs' `hidden` says.
   */
  private askOcclusion(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    if (this.lod === null || !Graphics.renderCore.extraction) return;
    const tier = Graphics.tier;
    if (tier.occlusionBuffer === "off" || tier.occluderBudget <= 0 || tier.occlusionViews <= 0) return;
    const flags = this.rowFlags;
    let asks = false;
    for (let i = 0; i < flags.length && !asks; i++) asks = (flags[i]! & (VIEW_FLAGS.OCCLUDE | VIEW_FLAGS.ORTHOGRAPHIC)) === VIEW_FLAGS.OCCLUDE;
    if (!asks) return;
    const occluders = this.meshes.occluders;
    occluders.request(host);
    occlusionTier(tier, settings);
    occluders.prepare(capacities);
  }

  write(host: CoreHost): void {
    const { rowViews, rowResults, rowFlags, passKeys, source } = this;
    if (!rowViews.length) return;
    this.groups.write(host);
    const view = host.table(VIEW), pass = host.table(PASS), inputs = host.table(VIEW_INPUTS), params = host.table(VIEW_PARAMS);
    const slots = host.sent.visSlots;
    const { levels, hidden, fadeLevels, casterLevels, fade } = inputs;
    const planned = this.plan(host);
    const lod = this.lod;
    for (let i = 0; i < rowViews.length; i++) {
      const row = this.firstView + i;
      if (row >= view.viewId.length || row >= params.fovY.length || (row + 1) * slots > levels.length) break; // the frame holds fewer than were asked for
      const v = rowViews[i]!;
      view.kind[row] = KINDS[v.kind];
      view.flags[row] = rowFlags[i]!;
      view.viewProjection.set(v.viewProjection, row * 16);
      view.planes.set(v.planes, row * 24);
      // The view and projection matrices as its camera draws them (the lights stage reads them); a row with no camera
      // (a probe's capture, the casters' own) keeps the plan's, or by hand has the identity and the view-projection.
      const camera = this.rowCameras[i]!;
      if (camera !== null) {
        view.viewMatrix.set(camera.getViewMatrix().m, row * 16);
        view.projection.set(camera.getProjectionMatrix().m, row * 16);
      } else if (!planned) {
        view.viewMatrix.set(IDENTITY, row * 16);
        view.projection.set(v.viewProjection, row * 16);
      }
      this.writeParams(params, row, i, v, lod);
      if (!planned) {
        view.viewId[row] = row;
        view.keyHash[row] = hashKey(v.key);
        view.cascadeCount[row] = 0;
        view.width[row] = widthOf(v);
        view.height[row] = Math.min(0xffff, v.heightPx);
        view.drScale[row] = 1;
        view.near[row] = v.near;
        view.far[row] = v.far;
        view.fovY[row] = v.fovY;
        view.jitter[row * 2] = view.jitter[row * 2 + 1] = 0;
      }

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

  /**
   * Row `row`'s parameters (table 20, rewritten whole each frame; task B23): view `v` (this frame's `i`-th) as the
   * stages read it in doubles, the layers it draws, and what the LOD stage reads beyond the view table: its level
   * offset, the earlier row whose levels it takes (`levelsFrom: "parent"`, when the service's selection took them), and
   * the scene view's level preview.
   */
  private writeParams(params: TableViews<typeof VIEW_PARAMS>, row: number, i: number, v: VisibilityView, lod: LodSource | null): void {
    params.eye[row * 3] = v.position[0];
    params.eye[row * 3 + 1] = v.position[1];
    params.eye[row * 3 + 2] = v.position[2];
    params.fovY[row] = v.fovY;
    params.orthoHalfHeight[row] = v.orthoHalfHeight;
    params.near[row] = v.near;
    params.far[row] = v.far;
    params.sx[row] = v.sx;
    params.sy[row] = v.sy;
    params.layerMask[row] = this.rowMasks[i]!;
    params.levelOffset[row] = v.levelOffset ?? 0;
    params.targetWidth[row] = widthOf(v);
    params.targetHeight[row] = Math.min(0xffff, v.heightPx);
    params.owner[row] = 0;
    let parent = 0, previewGroup = 0, previewLevel = 0;
    if (lod !== null) {
      const result = this.rowResults[i];
      const from = result ? lod.followed(result) : null;
      if (from !== null) {
        const results = this.rowResults;
        for (let j = 0; j < i; j++) {
          if (results[j] === from) {
            parent = this.firstView + j + 1;
            break;
          }
        }
      }
      if (v.kind === "sceneView" && lod.previewGroup >= 0) {
        const at = this.groups.rowOf(lod.previewGroup);
        if (at > 0) {
          previewGroup = at;
          previewLevel = lod.previewLevel;
        }
      }
    }
    params.lodParent[row] = parent;
    params.previewGroup[row] = previewGroup;
    params.previewLevel[row] = previewLevel;
  }

  /** The host is gone: no frame's rows are held. */
  detach(): void {
    this.groups.reset(null);
    this.lod = null;
    this.rowViews.length = this.rowResults.length = this.rowFlags.length = this.rowCameras.length = this.rowMasks.length = 0;
    this.passKeys.length = this.passKinds.length = this.passFlags.length = this.passMasks.length = this.passViews.length = 0;
    this.castersAt = -1;
    this.views = null;
    this.casters = null;
  }

  /**
   * The requests path (the file's header): one request a row, and the core plans them. Whether it planned this frame's
   * rows; false (the rows are written by hand) while the switch is off, when the rows start past row 0 or are more
   * than a frame's requests, and when the core refuses or plans another count.
   */
  private plan(host: CoreHost): boolean {
    const rowViews = this.rowViews;
    if (!this.source.planViews?.() || this.firstView !== 0 || rowViews.length > MAX_VIEW_REQUESTS) return false;
    const r = this.request;
    for (let i = 0; i < rowViews.length; i++) {
      const v = rowViews[i]!;
      r.keyHash = hashKey(v.key);
      r.projection = v.projection === "orthographic" ? 1 : 0;
      r.targetWidth = widthOf(v);
      r.targetHeight = Math.min(0xffff, v.heightPx);
      r.fovY = v.fovY;
      r.orthoSize = v.orthoHalfHeight;
      r.near = v.near;
      r.far = v.far;
      axesOf(v, r.world as Float32Array);
      if (host.requestView(r) < 0) return this.notPlanned();
    }
    return host.planViews() === rowViews.length || this.notPlanned();
  }

  private notPlanned(): false {
    if (!this.warnedPlan) {
      this.warnedPlan = true;
      console.warn("[myco] the render core did not plan this frame's views from their requests: their rows are written as before.");
    }
    return false;
  }

  private tooMany(): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[myco] the render core takes ${MAX_VIEWS} views a frame: the views past that have no rows in it this frame, and the renderer lists them itself.`);
  }
}
