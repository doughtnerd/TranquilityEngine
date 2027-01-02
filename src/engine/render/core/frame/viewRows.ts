/**
 * @internal The World's cameras as the core frame's views and geometry passes (ADR 0834; task F3,
 * `docs/design/0827-render-core/core-frame.md` §5.4 and §3's f1), without Babylon: from the `Camera` components and the
 * surface's pixel grid only.
 *
 * **Which cameras.** Every canvas camera that may draw (`frameCameras.ts`), at most `MAX_VIEW_REQUESTS` a frame (the ones
 * past that are left out and said once). The surface's `CoreRenderHost.viewCamera` takes its main camera by the same test.
 *
 * **A frame.** Before `frame_begin` ({@link ViewRows.prepare}) it counts a view and a pass a camera into the frame's
 * inputs and capacities, and what the passes may list: for each camera's pass, the instances and the draws one list
 * can hold (`listRoom.ts`, counted by `worldRows.ts` from its rows: every drawable and a second copy of each that can
 * crossfade; a draw for each submesh of each batch, which is what the core's draw lists are sized from). Between `frame_begin` and `plan`
 * ({@link ViewRows.write}) it makes one view request a camera and has the core plan them (`CoreHost.requestView`,
 * `planViews`; `render-plan`'s `views.rs` states the rules): camera order (canvas cameras by ascending `depth`, ties
 * in the World's order), the matrices, the drawn size, and layout revision 8's columns. The previous view-projection
 * and jitter and the viewport are the planner's own history; this writer gives each request:
 *
 * - `geometryTargets`: the five targets f1 always makes (view depth, normal, velocity, reflectivity, albedo:
 *   `wave2` plan, "From the wave's review"; blur velocity waits for the task that makes it).
 * - `presentSurface`: 0. The surface the views are shown on is the presenter's (task D23's `present.ts`), which this
 *   writer cannot see; the frame's present surface goes to `executeFrame` beside the plan.
 *
 * After the plan, a planned view whose camera asks for occlusion (task O1: `cameraView`'s `occlusion`, its
 * `occlusionCulling` on a perspective camera) has `VIEW_FLAGS.OCCLUDE` in the view table, and its parameters below carry
 * what the occlusion stage reads (eye, near, far, the projection's scales); {@link ViewRows.occludes} says whether any
 * camera asks, so `worldRows.ts` asks the core for the stage.
 *
 * Then one geometry pass row a planned view (pass kind 7): the view's row, its camera's culling mask as the layers it
 * draws, its key, every target cleared (`load_mask` 0: the geometry pass creates and clears its targets, seam T17),
 * and the view's parameters (table 20: eye, projection, distances, layers, drawn size), which the LOD stage reads.
 * And layout revision 9's tone map of the view, its camera's as Babylon's finish reads them (`postChain.ts:307` from
 * `postEffects.ts`' `resolvePostEffects`): `toneCurve` the camera's enabled PostProcessing component's curve (none
 * without one) and `exposure` its exposure (1 without one; an exposure of 0 is written as the least normal `f32`, since
 * 0 in the column reads 1). The planner writes 0 in both; no view request field holds them.
 *
 * **A view the GPU culls** (task F25; `render-core`'s `instance_cull`): while the tier keeps an occlusion buffer and a
 * camera asks for occlusion, {@link ViewRows.prepare} asks the core for `FRAME_FLAGS.GPU_CULLING`, and the pass of
 * each camera that asks is written without `SEEN_ONLY`: the core then tests the instances of its `GPU_CULLED` batches
 * against the depth of the frame before and draws the ones it keeps. Every other pass keeps `SEEN_ONLY` and is drawn
 * as before. `GPU_CULL` is the switch for every view (on since task F25b).
 *
 * Per frame it allocates nothing once its cameras are seen: one request object, one view record a camera slot
 * (`visibility/views.ts`'s `cameraView` fills it again), a camera's key hashed once, when it is first drawn.
 *
 * Owned by `worldRows.ts`, which calls it from its row writer's steps; never registered on its own.
 */
import { fnv1aUtf16 } from "../../../core/hash";
import type { World } from "../../../core/World";
import type { Camera } from "../../camera";
import { PostProcessing } from "../../components";
import { Graphics } from "../../Graphics";
import { finishExposure, sharpeningOf, upscaleModeOf, type ToneMappingName } from "../../postEffects";
import { renderSpace } from "../../renderOrigin";
import type { PixelGrid } from "../../RenderSurface";
import { upscaleScale } from "../../upscaling";
import { viewportRectInto, type ViewportRect } from "../../viewportRect";
import { cameraView } from "../../visibility/views";
import type { VisibilityView } from "../../visibility/types";
import {
  FRAME_FLAGS,
  GEOMETRY_TARGETS,
  PASS,
  PASS_FLAGS,
  PASS_KIND_GEOMETRY,
  TONE_CURVE_ACES,
  TONE_CURVE_AGX,
  TONE_CURVE_NEUTRAL,
  TONE_CURVE_NONE,
  VIEW,
  VIEW_KIND_CAMERA,
  VIEW_FLAGS,
  VIEW_PARAMS,
  VIEW_REQUEST_FLAGS,
} from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { MAX_VIEW_REQUESTS, type ViewRequest } from "../ViewRequests";
import { frameCameras } from "./frameCameras";
import { viewPixelSize, type PixelSize } from "./viewPixels";

/** The targets every view's geometry pass writes (see the file's header). */
const CORE_FRAME_GEOMETRY_TARGETS = GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.NORMAL | GEOMETRY_TARGETS.VELOCITY | GEOMETRY_TARGETS.REFLECTIVITY | GEOMETRY_TARGETS.ALBEDO;

/** A PostProcessing component's curve as `View.tone_curve` has it (the tone map shader's and Babylon's codes). */
const TONE_CURVE: Readonly<Record<ToneMappingName, number>> = { none: TONE_CURVE_NONE, aces: TONE_CURVE_ACES, agx: TONE_CURVE_AGX, neutral: TONE_CURVE_NEUTRAL };

/** The views a frame draws clusters in at most: `render-core`'s `clusters::plan::VIEWS_MOST` (it takes the first that many flagged passes). */
const CLUSTER_VIEWS_MOST = 16;

/**
 * Whether the core frame's views are culled on the GPU (task F25), unless a `ViewRows` is made with another answer.
 * **On** since task F25b: the core's scene passes bind each culled draw's instance records at its region (an indirect
 * draw starts at instance 0, since WebGPU's `indirect-first-instance` is optional and the core's device never asks for
 * it, so a draw whose records do not start the buffer binds group 2's instances from its region's first record:
 * `passes/scene.rs`, `docs/design/0827-render-core/layouts.md` §19, "What the scene passes bind"). What was culled is
 * `Results.diagnostics().gpuCulledInstances`, and the draws it made are in `indirectDraws`.
 */
const GPU_CULL = true;

/** The least normal `f32`: what an exposure of 0 is written as, since 0 in `View.exposure` reads 1. */
const LEAST_EXPOSURE = 1.1754943508222875e-38;

/** See the file's header. One per core host and World. */
export class ViewRows {
  /** This frame's cameras, in the World's order (the planner orders them), each one's view and its key's hash. */
  private readonly cameras: Camera[] = [];
  private readonly views: (VisibilityView | null)[] = [];
  private readonly hashes: number[] = [];
  /** The hash of each camera's own view key ({@link firstSeen}), and how many cameras were seen under each name. */
  private readonly keyHashes = new WeakMap<Camera, number>();
  private readonly seen = new Map<string, number>();
  private firstView = 0;
  private firstPass = 0;
  /** The view rows the last plan wrote. */
  private plannedCount = 0;
  private warnedMany = false;
  private warnedPlan = false;
  private warnedClusters = false;
  private readonly rect: ViewportRect = { x: 0, y: 0, width: 1, height: 1 };
  /** A camera's view in pixels, filled for each camera (`viewPixelSize`). */
  private readonly size: PixelSize = { width: 0, height: 0 };
  private readonly request: ViewRequest = {
    keyHash: 0,
    owner: 0,
    target: 0,
    post: 0,
    layerMask: 0,
    kind: VIEW_KIND_CAMERA,
    projection: 0,
    flags: 0,
    targetWidth: 0,
    targetHeight: 0,
    depth: 0,
    aspect: 0,
    fovY: 0,
    orthoSize: 0,
    near: 0,
    far: 0,
    rect: new Float32Array(4),
    background: new Float32Array(3),
    world: new Float32Array(16),
    presentSurface: 0,
    geometryTargets: CORE_FRAME_GEOMETRY_TARGETS,
  };

  /** Whether this frame's views are culled on the GPU ({@link prepare}): the stage was asked for. */
  private gpuCulls = false;

  /**
   * `gpuCull`: whether the views may be culled on the GPU at all (task F25; {@link GPU_CULL}).
   */
  constructor(
    private readonly host: CoreHost,
    private readonly pixelGrid: () => PixelGrid,
    private readonly gpuCull: boolean = GPU_CULL,
  ) {}

  /** The view rows the last {@link write} had the core plan (0 before the first, or when it could not plan). */
  get planned(): number {
    return this.plannedCount;
  }

  /** How many cameras this frame counts (after {@link prepare}). */
  get cameraCount(): number {
    return this.cameras.length;
  }

  /**
   * Whether a camera this frame counts asks for occlusion (after {@link prepare}): its `occlusionCulling` on and a
   * perspective projection, as `cameraView` decides a canvas camera's `occlusion` (task O1).
   */
  get occludes(): boolean {
    const cameras = this.cameras;
    for (let i = 0; i < cameras.length; i++) if (cameras[i]!.occlusionCulling && cameras[i]!.projection === "perspective") return true;
    return false;
  }

  /**
   * Before `frame_begin`: this frame's cameras, a view and a geometry pass each counted into `settings` and
   * `capacities`, with room for `instances` instances and `draws` draws of ranges a pass (`listRoom.ts`: what one list
   * can hold; `Capacities.ranges` takes the draws, see there).
   */
  prepare(world: World, capacities: FrameCapacities, settings: FrameInputs, instances: number, draws: number): void {
    const cameras = this.cameras;
    if (frameCameras(world, cameras) && !this.warnedMany) {
      this.warnedMany = true;
      console.warn(`[myco] the core frame draws ${MAX_VIEW_REQUESTS} cameras a frame: the cameras past that are not drawn. Said once.`);
    }
    const n = cameras.length;
    this.firstView = settings.viewCount;
    this.firstPass = settings.passCount;
    // Task F25: the core's GPU instance cull, asked for while the tier keeps an occlusion buffer and a camera asks for
    // occlusion (the cameras `occludes` counts: no pyramid is tested for the others). Asked every frame it is wanted.
    this.gpuCulls = this.gpuCull && Graphics.tier.occlusionBuffer !== "off" && this.occludes;
    if (this.gpuCulls) this.host.requestStages(FRAME_FLAGS.GPU_CULLING);
    if (n === 0) return;
    // The planner keeps to it where every camera of the canvas is one the anti-aliasing puts together (`JITTER` below).
    settings.drScaleMax = upscaleScale(upscaleModeOf(Graphics.tier, Graphics.upscaling));
    settings.textureMipBias = world.settings.graphics?.textureMipBias ?? 0;
    settings.viewCount += n;
    settings.passCount += n;
    capacities.views = Math.max(capacities.views, settings.viewCount);
    capacities.passes = Math.max(capacities.passes, settings.passCount);
    capacities.instances += instances * n;
    capacities.ranges += draws * n;
  }

  /**
   * Between `frame_begin` and `plan`: the requests planned into view rows, and a geometry pass row a view. `clusters`:
   * the World holds a cluster mesh (task D8b″), so the views' passes draw clusters (`PASS_FLAGS.CLUSTERS`).
   */
  write(clusters = false): void {
    const host = this.host, cameras = this.cameras, n = cameras.length;
    this.plannedCount = 0;
    if (n === 0) return;
    const flagged = clusters;
    if (clusters && n > CLUSTER_VIEWS_MOST && !this.warnedClusters) {
      this.warnedClusters = true;
      console.warn(`[myco] the core frame draws clusters in ${CLUSTER_VIEWS_MOST} cameras a frame: the cameras past that draw a cluster mesh's plain mesh. Said once.`);
    }
    if (this.firstView !== 0) {
      // The planner writes from row 0; a writer before this one took rows there.
      this.notPlanned();
      return;
    }
    const grid = this.pixelGrid();
    const targetWidth = Math.min(0xffff, Math.max(1, Math.round(grid.width * grid.pixelRatio)));
    const targetHeight = Math.min(0xffff, Math.max(1, Math.round(grid.height * grid.pixelRatio)));
    const r = this.request;
    r.targetWidth = targetWidth;
    r.targetHeight = targetHeight;
    for (let i = 0; i < n; i++) {
      const c = cameras[i]!;
      const rect = viewportRectInto(this.rect, c.viewportPosition, c.viewportSize);
      // The pixels the planner will give the view (`viewPixels.ts`: the rectangle's edges rounded, the size between
      // them), which a pixel-perfect camera's orthographic size is counted from: a width or a height rounded on its
      // own is a pixel off for the view that starts on an odd edge (P7).
      const size = viewPixelSize(this.size, rect, targetWidth, targetHeight);
      const v = (this.views[i] = cameraView(c, Math.max(1, size.width), Math.max(1, size.height), undefined, this.views[i] ?? null));
      r.keyHash = this.hashes[i] = this.keyHashes.get(c) ?? this.firstSeen(c, v.key);
      r.owner = c.gameObject.entity;
      r.layerMask = c.cullingMask >>> 0;
      r.projection = v.projection === "orthographic" ? 1 : 0;
      const background = c.backgroundColor;
      // Temporal anti-aliasing (task D10′): the planner moves the picture by part of a pixel, another each frame, and
      // the core puts the frames together. An orthographic camera has none (`worldScan.ts`: it takes SMAA there).
      const moves = r.projection === 0 && Graphics.tier.antialias === "taa";
      r.flags = (background ? VIEW_REQUEST_FLAGS.BACKGROUND : 0) | (moves ? VIEW_REQUEST_FLAGS.JITTER : 0);
      if (background) {
        const into = r.background as Float32Array;
        into[0] = background.r;
        into[1] = background.g;
        into[2] = background.b;
      }
      r.depth = c.depth;
      r.fovY = v.fovY;
      r.orthoSize = v.orthoHalfHeight;
      r.near = v.near;
      r.far = v.far;
      const out = r.rect as Float32Array;
      out[0] = rect.x;
      out[1] = rect.y;
      out[2] = rect.width;
      out[3] = rect.height;
      axes(c, r.world as Float32Array);
      if (host.requestView(r) < 0) return this.notPlanned();
    }
    const count = host.planViews();
    if (count !== n) return this.notPlanned();
    this.plannedCount = count;
    const views = host.table(VIEW), pass = host.table(PASS), params = host.table(VIEW_PARAMS);
    // Task C23: the view the casters' levels are of (`VIEW_FLAGS.CASTERS`) is the main camera's, the row the planner
    // flags `MAIN` (row 0 when none is): the plan's casters pass draws the levels of the first row flagged `CASTERS`
    // (`render_plan::shadows` `followed_views`, else the main row), and the core's LOD stage gives a row caster levels
    // only when it has the flag (`render_core::lod`). Without it, a World with an `LODGroup` (the LOD stage on) listed
    // no caster at all, its groups' or any other renderer's, and the sun's map was drawn empty and kept so. A caster
    // draws in every shadow view the level its group shows the main camera (the outgoing one until a crossfade's
    // midpoint; the last level for a group culled by LOD within the shadow distance: `selectLevels`, `lod/select.rs`),
    // as `coreViewRows.ts` flags the view its casters' result is of on Babylon's frame.
    let castersRow = 0;
    for (let row = 0; row < count; row++) {
      if (views.flags[row]! & VIEW_FLAGS.MAIN) {
        castersRow = row;
        break;
      }
    }
    for (let row = 0; row < count; row++) views.flags[row] = row === castersRow ? views.flags[row]! | VIEW_FLAGS.CASTERS : views.flags[row]! & ~VIEW_FLAGS.CASTERS;
    for (let row = 0; row < count; row++) {
      const i = this.cameraAt(views.keyHash[row]!);
      if (i < 0) continue;
      const c = cameras[i]!, v = this.views[i]!, mask = c.cullingMask >>> 0;
      // Task O1: `OCCLUDE` on a view whose camera asks (`cameraView`'s `occlusion`: its `occlusionCulling`, a
      // perspective camera drawing to the canvas), over the flags the planner wrote; the stage takes no orthographic
      // view whatever its flag, and the core's own rows (the casters', the shadow maps') are not these rows.
      views.flags[row] = v.occlusion ? views.flags[row]! | VIEW_FLAGS.OCCLUDE : views.flags[row]! & ~VIEW_FLAGS.OCCLUDE;
      const p = this.firstPass + row;
      if (p < pass.kind.length) {
        pass.kind[p] = PASS_KIND_GEOMETRY;
        pass.which[p] = 0;
        // `SEEN_ONLY` (tasks O1, F25): the pass's `GPU_CULLED` ranges are drawn direct, by the mesh kinds, as every
        // other range. Clear for a view the GPU culls (a frame that asked for the stage, `prepare`, and a camera that
        // asks for occlusion): the core's GPU cull then draws those ranges, indirect. Either way a geometry pass
        // lists nothing its view does not see (the occlusion stage's `hidden` 2; ruling R147, task F25c): the GPU
        // tests what the occluders left. Every other view (a camera with `occlusionCulling` off, an orthographic
        // one, every view of a tier without an occlusion buffer) keeps the flag and draws every instance listed.
        // `CLUSTERS` (task D8b″): the pass draws a `CLUSTERED` drawable by its cluster model's pages and leaves it
        // out of its mesh lists (`render-core`'s `clusters::plan`), for the first `CLUSTER_VIEWS_MOST` views.
        const seen = this.gpuCulls && v.occlusion ? 0 : PASS_FLAGS.SEEN_ONLY;
        pass.flags[p] = flagged && row < CLUSTER_VIEWS_MOST ? seen | PASS_FLAGS.CLUSTERS : seen;
        pass.view[p] = row;
        pass.layerMaskLo[p] = mask & 0xffff;
        pass.layerMaskHi[p] = mask >>> 16;
        pass.keyHash[p] = this.hashes[i]!;
        pass.targetSlot[p] = pass.targetLayer[p] = pass.sourceSlot[p] = pass.sourceLayer[p] = 0;
        pass.loadMask[p] = 0;
      }
      if (row < params.fovY.length) {
        params.eye[row * 3] = v.position[0];
        params.eye[row * 3 + 1] = v.position[1];
        params.eye[row * 3 + 2] = v.position[2];
        params.fovY[row] = v.fovY;
        params.orthoHalfHeight[row] = v.orthoHalfHeight;
        params.near[row] = v.near;
        params.far[row] = v.far;
        params.sx[row] = v.sx;
        params.sy[row] = v.sy;
        params.layerMask[row] = mask;
        params.levelOffset[row] = 0;
        params.lodParent[row] = 0;
        params.previewGroup[row] = 0;
        params.previewLevel[row] = 0;
        params.targetWidth[row] = views.width[row]!;
        params.targetHeight[row] = views.height[row]!;
        params.owner[row] = c.gameObject.entity;
      }
      const component = c.gameObject.getComponent(PostProcessing);
      const post = component?.isActiveAndEnabled ? component : null;
      if (row < params.fovY.length) params.sharpening[row] = sharpeningOf(post?.enabled ? post : null);
      views.toneCurve[row] = post?.enabled ? (TONE_CURVE[post.toneMapping] ?? TONE_CURVE_NONE) : TONE_CURVE_NONE;
      const exposure = finishExposure(post);
      views.exposure[row] = exposure > 0 || Number.isNaN(exposure) ? exposure : LEAST_EXPOSURE;
    }
  }

  /**
   * Gives camera `c`, drawn for the first time, its view key for its life: the planner's history (the previous
   * view-projection) is kept under it. It is `cameraView`'s `key` (the node's id), or for a node with no id (made at run
   * time) its entity's, and for a camera that is not the first seen under that name how many were before it: another
   * on the same node, one added where one was destroyed, a new node in a destroyed one's place.
   */
  private firstSeen(c: Camera, key: string): number {
    const node = c.gameObject, name = node.id !== "" ? key : `#${node.entity}/camera`, before = this.seen.get(name) ?? 0;
    this.seen.set(name, before + 1);
    const hash = fnv1aUtf16(before === 0 ? name : `${name}#${before}`);
    this.keyHashes.set(c, hash);
    return hash;
  }

  /** The host is gone, or the World let go: nothing of it is held, but the names seen (the next World's cameras are not this one's). */
  forget(): void {
    this.cameras.length = this.views.length = this.hashes.length = 0;
    this.plannedCount = 0;
  }

  /** This frame's camera whose key hashes to `hash`, or -1. */
  private cameraAt(hash: number): number {
    const hashes = this.hashes;
    for (let i = 0; i < this.cameras.length; i++) if (hashes[i] === hash) return i;
    return -1;
  }

  private notPlanned(): void {
    this.plannedCount = 0;
    if (this.warnedPlan) return;
    this.warnedPlan = true;
    console.warn("[myco] the render core did not plan the core frame's views from their cameras: the frame draws no camera. Said once.");
  }
}

/**
 * Camera `camera`'s placement as a view request's `world` (16 numbers, column-major, origin-relative): its node's world
 * matrix's axes normalised (scale ignored) and its translation, as `cameraView` reads them (`visibility/views.ts`); the
 * identity for a node with no transform.
 */
function axes(camera: Camera, out: Float32Array): void {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  const node = camera.gameObject;
  if (!node.transform) return;
  const w = node.world, e = node.entity;
  const m = renderSpace(w).matrix(w, e), o = e * 16;
  for (let c = 0; c < 3; c++) {
    const x = m[o + c * 4]!, y = m[o + c * 4 + 1]!, z = m[o + c * 4 + 2]!;
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    out[c * 4] = x / l;
    out[c * 4 + 1] = y / l;
    out[c * 4 + 2] = z / l;
    out[c * 4 + 3] = 0;
  }
  out[12] = m[o + 12]!;
  out[13] = m[o + 13]!;
  out[14] = m[o + 14]!;
  out[15] = 1;
}
