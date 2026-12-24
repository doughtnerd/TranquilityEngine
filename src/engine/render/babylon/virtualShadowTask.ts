/**
 * Virtual shadow maps in the Babylon frame graph (ADR 0782, wave-2 task T12; local lights wave 4, T23): on WebGPU, with
 * the tier's `virtualShadows` on, the sun casts through paged maps instead of cascades, and shadowed spot and point
 * lights through local maps instead of Babylon's shadow maps. WebGL2, and tiers without it, keep Babylon's maps (the
 * lighting rig asks for one or the other; nothing here runs on WebGL2).
 *
 * **The seam.** The lighting rig (`lighting.ts`) hands the frame's requests to `setVirtualShadowRequests` (the sun and
 * the drawn shadowed spot and point lights), made by `virtualShadowRequest`, and keeps those Babylon lights' shadow
 * generators off. With no request the scene's state stays idle and materials compile no VSM code.
 *
 * **Local lights** (ADR 0782 §7): each view keeps 16 slots (`vsm/locals.ts`'s `VsmViewLocals`: the nearest lights whose
 * sphere it sees, with hysteresis), worked out for every view when the frame begins; the lights in any view's slots get
 * maps (`VsmLocalMaps`, at most `LOCAL_LIGHTS` at once: past it the core refuses a light's maps and it is lit
 * unshadowed), each view marks its slots' pixels and projects them into its local mask, and lit materials read their
 * slot of it (`virtualShadowMaterial.ts`). A light in no slot is lit unshadowed.
 *
 * **0783 under `manyLights`** (T22): the lights the pass samples (`sampled` requests: the shadow-casting spot and point
 * lights it holds) keep their slots and maps, ordered by their `shadowMethod` (T21), but their slots carry an empty
 * `rect` (`VsmViewLocals.texels`): no pixel-range marking, and the local mask never holds them (the materials light
 * them through the pass, not the mask). The pass's task runs before this one, so it pulls its camera's view early
 * (`virtualShadowMapsFor`): the frame's work, the view's marking (the sun, and lights it doesn't sample), then its
 * samples request their pages (`VsmBuffers.requests`, T20), then `drawPages` records the page work and raster, then
 * its trace reads them. This task then projects alone. Lights the pass doesn't hold (cookies, IES, layer masks) keep
 * 0782's marking and mask.
 *
 * **Per scene** (made on the first frame with a request; again when the tier changes): the core (`vsm/shadows.ts`), the
 * raster (`vsm/raster.ts`), the projection (`vsm/project.ts`) and the caster feed (`virtualShadowCasters.ts`), and what
 * lit materials bind (`virtualShadowMaterial.ts`).
 *
 * **Per view:** a task after the camera's geometry pass (`addVirtualShadowView`). The first view to run in a frame feeds
 * the casters, sets the maps (the sun's direction, the casters' bounds, the camera as centre) and records the frame's
 * work (`encodeFrame`); then each view marks its depth, records its page work, draws its pages and projects its mask,
 * all on the renderer's encoder between the geometry pass and the render pass. A camera past the views' capacity reads
 * the maps through the lookup (its mask is null).
 *
 * **The sun's light space** is the core's (`vsm/maps.ts`, wave 3's T20): each level keeps its basis until the light
 * turns past that level's band, one level redrawn a frame, all at once on a jump; each level's depth range follows the
 * casters' bounds. The receivers' level bias follows the core's pool pressure (`vsm/pressure.ts`) each frame.
 *
 * Relies on Babylon internals: `engine._device`, `_renderEncoder`, `_uploadEncoder`, `_endCurrentRenderPass`,
 * `wrapWebGPUTexture` and a wrapped texture's `_hardwareTexture.view`, a frame-graph texture's
 * `_hardwareTexture.underlyingResource`. Re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { FrameCommands, type GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { CONTACT_SHADOW_FLOATS, contactShadowLights, packContactShadowView } from "../lights/contactShadowMarch";
import { PHYSICAL_SOFTNESS, shadowFilterFor } from "../lights/lightRules";
import type { LightShadowMethod } from "../lights/manyLightRules";
import { slotMethod, type VirtualShadowRequest, type VirtualShadowTier } from "../lights/virtualShadowRules";
import type { ManyLightsVirtualMaps } from "../manyLights/index";
import { createVirtualShadows, type VirtualShadows, type VsmCounters, type VsmLocalState, type VsmFroxels, type VsmViewId, type VsmViewSlot } from "../vsm/index";
import { LOCAL_MAX_RANGE, VsmLocalLights, VsmLocalMaps, VsmViewLocals } from "../vsm/locals";
import { OriginFollower } from "../renderOrigin";
import { sceneOrigin } from "./sceneRenderSpace";
import { coarseLevel, LOCAL_POSE } from "../vsm/pageMath";
import { VsmProjection, VSM_NORMAL_BIAS, type VsmProjectSun } from "../vsm/project";
import { VsmRaster, type VsmRenderEncoder } from "../vsm/raster";
import type { CoreCasterFeed } from "./coreCasterFeed";
import { offerCasterFeed } from "./coreFeeds";
import { VsmCasterFeed, type VsmClusteredCasters } from "./virtualShadowCasters";
import { disposeVirtualShadowClusters, encodeVirtualShadowClusters, virtualShadowClustersDrawn } from "./virtualShadowClusters";
import { disposeVirtualShadowPageDraws, encodeVirtualShadowPageDraws } from "./virtualShadowPageDraws";
import { rawStorageBuffer } from "./rawStorageBuffer";
import { setVirtualShadowMaterials, type VsmMaterialMask, type VsmMaterialState, type VsmStorage } from "./virtualShadowMaterial";
import type { ViewportScale } from "./viewportScale";

/** A world vector as read here. */
interface Xyz {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A request with the Babylon light it shadows. */
export interface BabylonVirtualShadowRequest extends VirtualShadowRequest {
  /**
   * The Babylon light (a `DirectionalLight` for the sun, a `SpotLight` or `PointLight`, unparented, for a local light);
   * its shadow generator stays off. Read when the frame begins: the sun's direction; a local light's position, range
   * and, a spot's, direction and full cone angle (radians).
   */
  readonly babylonLight: { readonly uniqueId: number; readonly direction?: Xyz; readonly position?: Xyz; readonly range?: number; readonly angle?: number };
}

/** What `virtualShadowRequest` reads of a Light (the component's fields). */
export interface VirtualShadowLight {
  readonly type: string;
  readonly shadowQuality: "pcf" | "pcss";
  readonly shadowNormalBias: number;
  readonly shadowSoftness: number;
  /** Directional: its angular diameter, degrees (0.53 when absent). */
  readonly lightSize?: number;
  /** Spot and point: the emitter's radius, metres (0 when absent: hard). */
  readonly sourceRadius?: number;
  /** Spot and point: ADR 0783's Shadow Method (read only when `sampled`; `auto` when absent). */
  readonly shadowMethod?: LightShadowMethod;
}

/**
 * @internal The lighting rig's request for a Light shadowed through virtual maps this frame: `babylonLight` its Babylon
 * light, `drawn` whether the Light is on (ADR 0699), `softShadows` the tier's. Written into `into` when given (the
 * rig keeps one per light and updates it each frame, W1-A: the owner's zero-allocation goal), else a new request.
 *
 * The sun's softness is its cone (`lightSize × shadowSoftness`, degrees). A local light's is SMRT's sphere radius,
 * `sourceRadius` scaled as PCSS scales it (`shadowSoftness` clamped to 0…1, the physical size at 0.3; worked out here, a
 * call returning a fractional number boxes it), and 0 (the hard filter)
 * unless the Light asks for `pcss` and the tier has soft shadows; point lights too (SMRT has no cube-map limit, unlike
 * Babylon's PCSS, `shadowFilterFor`).
 *
 * `sampled` (ADR 0783 T22): the many-lights pass samples and traces the light (a spot or point light it holds), so its
 * pages come from the samples' requests and its `shadowMethod` orders the slots (`auto` otherwise).
 */
export function virtualShadowRequest(babylonLight: BabylonVirtualShadowRequest["babylonLight"], l: VirtualShadowLight, drawn: boolean, softShadows: boolean, into?: BabylonVirtualShadowRequest, sampled = false): BabylonVirtualShadowRequest {
  const kind = l.type === "spot" || l.type === "point" ? l.type : "directional";
  const sun = kind === "directional";
  const filter = sun ? shadowFilterFor(l.shadowQuality, l.type, softShadows) : l.shadowQuality === "pcss" && softShadows ? "pcss" : "pcf";
  const softness = sun ? (l.lightSize ?? 0.53) * l.shadowSoftness : filter === "pcss" ? (Math.max(0, l.sourceRadius ?? 0) * Math.max(0, Math.min(1, l.shadowSoftness))) / PHYSICAL_SOFTNESS : 0;
  const traced = sampled && !sun;
  const shadowMethod = traced ? (l.shadowMethod ?? "auto") : "auto";
  if (!into) return { babylonLight, light: babylonLight.uniqueId, kind, drawn, slot: -1, filter, normalBias: l.shadowNormalBias, softness, shadowMethod, sampled: traced };
  const r = into as { -readonly [K in keyof BabylonVirtualShadowRequest]: BabylonVirtualShadowRequest[K] };
  r.babylonLight = babylonLight;
  r.light = babylonLight.uniqueId;
  r.kind = kind;
  r.drawn = drawn;
  r.slot = -1;
  r.filter = filter;
  r.shadowMethod = shadowMethod;
  r.sampled = traced;
  // Numbers stored only when changed: storing a fractional number in a field can box it each frame (W1-A).
  if (r.normalBias !== l.shadowNormalBias) r.normalBias = l.shadowNormalBias;
  if (r.softness !== softness) r.softness = softness;
  return into;
}

/** The frame's requests (`setVirtualShadowRequests`). */
interface Requests {
  tier: VirtualShadowTier | null;
  shadowDistance: number;
  sun: BabylonVirtualShadowRequest | null;
  /** The drawn spot and point lights' requests (`localCount` of them; the array is kept). */
  readonly locals: BabylonVirtualShadowRequest[];
  localCount: number;
}

/** One view's state (a camera's). */
interface View {
  readonly id: VsmViewId;
  readonly camera: TargetCamera;
  mask: VsmMaterialMask | null;
  maskTexture: unknown;
  footprint: number;
  footprintBase: number;
  depthTexture: unknown;
  depthView: unknown;
  readonly toWorld: Float32Array;
  readonly rayX: Float32Array;
  readonly rayY: Float32Array;
  readonly eye: Float32Array;
  readonly viewport: Uint32Array;
  /** Its local-light slots. */
  readonly locals: VsmViewLocals;
  /** The frame the many-lights pass pulled its marking and page work (`SceneShadows.pull`), else older. */
  pulled: number;
  /** Its camera's world to clip, view depth row, near and far, for the slots (`localScreenRect`). */
  readonly viewProjection: Matrix;
  readonly depthRow: Float64Array;
}

/** Babylon's WebGPU engine internals read here. */
interface Internals {
  _device?: GpuDevice & { features?: { has(feature: string): boolean }; createSampler?(d: object): unknown };
  _uploadEncoder: GpuEncoder;
  _renderEncoder: GpuEncoder & { beginRenderPass(d: unknown): { executeBundles(b: readonly unknown[]): void; end(): void } };
  _endCurrentRenderPass(): void;
  wrapWebGPUTexture(texture: unknown): InternalTexture;
  frameId: number;
}

/** Views a frame (cameras with their own mask; more read the lookup). */
const VIEWS = 4;

/**
 * Local lights with maps at once, every view's slots together (`VsmCapacities.localLights`): one view's slots. Page-table
 * memory sets it (a point light's six maps are 1 MB of table, ADR 0782 §9); a second view's other lights past it are
 * refused maps and lit unshadowed there.
 */
const LOCAL_LIGHTS = 16;

/** Each `VsmPages` made: a new scene state's buffers and pools are new ones. */
let pagesMade = 0;

/** A scene's maps as the many-lights pass reads them (ADR 0783 T20, T22): its buffers and pools, and one view's page work. */
class VsmPages implements ManyLightsVirtualMaps {
  readonly maps: GpuBuffer;
  readonly pageTable: GpuBuffer;
  readonly lists: GpuBuffer;
  readonly items: GpuBuffer;
  readonly requests: GpuBuffer;
  readonly staticPool: unknown;
  readonly compositePool: unknown;
  readonly staticColumns: number;
  readonly compositeColumns: number;
  localBias = 0;
  readonly version = ++pagesMade;
  /** The view whose page work `drawPages` records (the last pulled). */
  view = 0 as VsmViewId;

  constructor(
    private readonly shadows: VirtualShadows,
    private readonly raster: VsmRaster,
    private readonly casters: (encoder: GpuEncoder, view: VsmViewId) => void,
  ) {
    const b = shadows.buffers;
    this.maps = b.maps;
    this.pageTable = b.pageTable;
    this.lists = b.lists;
    this.items = b.items;
    this.requests = b.requests;
    this.staticPool = raster.staticPool.view;
    this.compositePool = raster.compositePool.view;
    this.staticColumns = raster.staticPool.columns;
    this.compositeColumns = raster.compositePool.columns;
  }

  drawPages(encoder: GpuEncoder): void {
    this.shadows.encodeView(encoder, this.view);
    this.casters(encoder, this.view); // cluster pairs (T25) and Babylon-path page draws (T26), as `encodeView` does
    // The pass records on Babylon's render encoder (`manyLightsTask.ts`), outside a render pass: the raster opens its own.
    this.raster.encode(encoder as unknown as VsmRenderEncoder);
  }
}

/** One scene's virtual shadow maps (see the head of this file). */
class SceneShadows {
  readonly shadows: VirtualShadows;
  readonly raster: VsmRaster;
  readonly projection: VsmProjection;
  readonly feed: VsmCasterFeed;
  readonly material: VsmMaterialState;
  private readonly views = new Map<TargetCamera, View>();
  private frame = -1;
  private readonly direction = new Float64Array(3);
  private readonly centre = new Float32Array(3);
  /** The sun as the core takes it: its direction, the casters' bounds (the feed's, set in the constructor). */
  private readonly sunState: { direction: ArrayLike<number>; bounds: ArrayLike<number>; invalidate: boolean } = { direction: this.direction, bounds: [], invalidate: false };
  /** The frame's maps (`setMaps`), read by the Babylon-path page draws for its local lights. */
  readonly mapsState = { sun: null as typeof this.sunState | null, locals: [] as ArrayLike<VsmLocalState>, localCount: 0, shadowDistance: 0, centre: this.centre as ArrayLike<number> };
  private readonly matrix = new Matrix();
  /** How long this frame's caster table update took (ms), until `takeVirtualShadowFeedMs` reads it (ADR 0830). */
  feedMs = 0;
  /**
   * The render core's caster feed (ADR 0827, the proof's task P4c), once a core's host has had it loaded: with
   * `Graphics.renderCore.casterFeed` on, the caster table takes the thin batches' casters from the core's rows. Null
   * with every switch off (no host is made, so nothing loads it); with that switch off it says no frame is its own.
   */
  private coreCasters: CoreCasterFeed | null = null;
  private readonly takeCoreCasters: () => void;

  constructor(
    private readonly scene: Scene,
    private readonly engine: Internals,
    readonly tier: VirtualShadowTier,
  ) {
    const device = engine._device!;
    const commands = new FrameCommands(device, { encoder: () => engine._uploadEncoder, afterFrame: (done) => void (engine as unknown as AbstractEngine).onEndFrameObservable.addOnce(done) });
    this.shadows = createVirtualShadows(device, commands, { tier, capacities: { localLights: LOCAL_LIGHTS, casters: 65536, dirty: 4096, bins: 1024, views: VIEWS, tiles: 65536 }, renderOrigin: () => sceneOrigin(scene) });
    this.raster = new VsmRaster(device, this.shadows, { tier, bins: 1024, clipDistances: !!device.features?.has("clip-distances") });
    this.projection = new VsmProjection(device, this.shadows, this.raster, { tier, views: VIEWS });
    this.feed = new VsmCasterFeed(this.shadows, this.raster, device, () => sceneOrigin(scene));
    this.sunState.bounds = this.feed.bounds;
    this.takeCoreCasters = offerCasterFeed(scene, (feed) => {
      this.coreCasters = feed;
    });
    this.pages = new VsmPages(this.shadows, this.raster, (encoder, view) => this.encodeCasters(encoder, view));
    void Promise.all([this.shadows.compiled, this.raster.compiled, this.projection.compiled]).then((e) => {
      const errors = e.flat();
      if (errors.length) console.warn(`[myco] virtual shadow maps: their shaders didn't compile:\n${errors.join("\n")}`);
    });
    // Bound whole (their sizes, not 0) by the receivers' draws; the core's to destroy.
    const storage: (buffer: GpuBuffer) => VsmStorage = rawStorageBuffer;
    const wrap = (texture: unknown, view: unknown): ThinTexture => {
      const internal = engine.wrapWebGPUTexture(texture);
      (internal._hardwareTexture as unknown as { view: unknown }).view = view;
      return new ThinTexture(internal);
    };
    const b = this.shadows.buffers;
    const views = this.views;
    this.material = {
      sun: null,
      pageTable: storage(b.pageTable),
      maps: storage(b.maps),
      lists: storage(b.lists),
      items: storage(b.items),
      staticPool: wrap(this.raster.staticPool.texture, this.raster.staticPool.view),
      compositePool: wrap(this.raster.compositePool.texture, this.raster.compositePool.view),
      levels: tier.lastLevel - tier.firstLevel + 1,
      staticColumns: this.raster.staticPool.columns,
      compositeColumns: this.raster.compositePool.columns,
      sunBias: tier.lodBias,
      normalBias: VSM_NORMAL_BIAS,
      lightBias: 0,
      coarseLevel: tier.lastLevel,
      mask: (camera) => views.get(camera)?.mask ?? null,
      footprint: (camera, out) => {
        const v = views.get(camera);
        out[0] = v ? v.footprint : 0;
        out[1] = v ? v.footprintBase : 0;
      },
      localSlot: (camera, light) => {
        const v = views.get(camera);
        return v && light ? v.locals.slotOf((light as { uniqueId: number }).uniqueId) : -1;
      },
      // The local lookup (blended draws, probe faces): the frame's lights with maps, whatever the camera.
      lights: storage(b.lights),
      localBias: tier.localLodBias,
      forwardLight: (light) => {
        const i = light ? this.localMaps.indexOf((light as { uniqueId: number }).uniqueId) : -1;
        return i < 0 ? -1 : this.shadows.firstForwardLight + i;
      },
    };
  }

  /** The view of `camera`, made the first time (null past the capacity). */
  view(camera: TargetCamera): View | null {
    let v = this.views.get(camera);
    if (v) return v;
    const id = this.shadows.addView();
    if (id === null) return null;
    v = {
      id,
      camera,
      mask: null,
      maskTexture: null,
      footprint: 0,
      footprintBase: 0,
      depthTexture: null,
      depthView: null,
      toWorld: new Float32Array(16),
      rayX: new Float32Array(4),
      rayY: new Float32Array(4),
      eye: new Float32Array(3),
      viewport: new Uint32Array(4),
      locals: new VsmViewLocals(this.tier.slots),
      pulled: -1,
      viewProjection: new Matrix(),
      depthRow: new Float64Array(6),
    };
    this.views.set(camera, v);
    camera.onDisposeObservable.addOnce(() => {
      this.views.delete(camera);
      this.shadows.removeView(id);
      this.projection.removeView(id);
    });
    return v;
  }

  /** The frame's work, once: casters, every view's slots, maps, `encodeFrame`. */
  beginFrame(r: Requests, casters: readonly AbstractMesh[], camera: TargetCamera, clusters: VsmClusteredCasters | null): void {
    const frame = this.engine.frameId;
    if (frame === this.frame) return;
    this.frame = frame;
    const sun = r.sun;
    (this.material as { sun: unknown }).sun = sun ? sun.babylonLight : null;
    (this.material as { lightBias: number }).lightBias = sun ? sun.normalBias : 0;
    // T26: Babylon-path casters near it. 0781 §7: instances casting through clusters (T25) leave the raw raster while
    // the cluster pairs draw them.
    const feedFrom = performance.now(); // ADR 0830: the caster table is part of the frame's draw lists
    this.feed.update(casters, camera.globalPosition, this.tier.shadowMovesDistance, clusters && virtualShadowClustersDrawn(this.scene) ? clusters : null, this.coreCasters);
    this.feedMs = performance.now() - feedFrom;
    if (sun) this.updateSun(sun);
    const eye = camera.globalPosition;
    this.centre[0] = eye.x;
    this.centre[1] = eye.y;
    this.centre[2] = eye.z;
    this.mapsState.sun = sun ? this.sunState : null;
    this.mapsState.shadowDistance = r.shadowDistance;
    this.updateLocals(r, camera);
    this.shadows.setMaps(this.mapsState);
    this.engine._endCurrentRenderPass();
    this.shadows.encodeFrame(this.engine._renderEncoder);
    // The receivers look up at marking's level: the tier's bias plus this frame's pool pressure (`vsm/pressure.ts`).
    (this.material as { sunBias: number }).sunBias = this.tier.lodBias + this.shadows.lodBias;
    const localBias = this.tier.localLodBias + this.shadows.lodBias;
    if (this.material.localBias !== localBias) (this.material as { localBias: number }).localBias = localBias;
    // Volumetric fog goes to the coarse level, the one marking keeps resident, where a froxel's page is missing.
    (this.material as { coarseLevel: number }).coarseLevel = coarseLevel(r.shadowDistance, this.tier.firstLevel, this.tier.lastLevel);
  }

  private readonly lights = new VsmLocalLights();
  private readonly localMaps = new VsmLocalMaps();
  /** The render origin the local maps' poses are in (ADR 0786 §3.2). */
  private readonly origin = new OriginFollower();

  /**
   * The frame's local lights: the drawn requests' poses, every view's slots from them (the frame's camera's view made
   * first, so a new camera has slots on its first frame), and maps for the lights in any view's slots.
   */
  private updateLocals(r: Requests, camera: TargetCamera): void {
    const lights = this.lights;
    lights.clear();
    for (let i = 0; i < r.localCount; i++) {
      const q = r.locals[i]!, b = q.babylonLight;
      const at = lights.add(q.light, q.kind === "point" ? "point" : "spot"), p = lights.poses, o = at * LOCAL_POSE.WORDS;
      const position = b.position, direction = b.direction;
      p[o + LOCAL_POSE.X] = position ? position.x : 0;
      p[o + LOCAL_POSE.Y] = position ? position.y : 0;
      p[o + LOCAL_POSE.Z] = position ? position.z : 0;
      p[o + LOCAL_POSE.DX] = direction ? direction.x : 0;
      p[o + LOCAL_POSE.DY] = direction ? direction.y : -1;
      p[o + LOCAL_POSE.DZ] = direction ? direction.z : 0;
      p[o + LOCAL_POSE.ANGLE] = b.angle ?? Math.PI / 2;
      // A Light with no range (Babylon's `Number.MAX_VALUE`) reaches as far as its map does.
      p[o + LOCAL_POSE.RANGE] = Math.min(b.range ?? LOCAL_MAX_RANGE, LOCAL_MAX_RANGE);
      lights.softness[at] = q.softness;
      lights.normalBias[at] = q.normalBias;
      lights.methods[at] = slotMethod(q.shadowMethod ?? "auto");
      lights.sampled[at] = q.sampled ? 1 : 0;
    }
    this.view(camera);
    this.views.forEach(this.slotView);
    const maps = this.localMaps;
    const o = this.origin;
    if (o.follow(sceneOrigin(this.scene))) maps.rebase(o.dx, o.dy, o.dz);
    maps.begin();
    this.views.forEach(this.mapView);
    maps.end();
    this.mapsState.locals = maps.states;
    this.mapsState.localCount = maps.count;
  }

  /** View `v`'s slots this frame from its camera now. */
  private readonly slotView = (v: View): void => {
    const camera = v.camera, lights = this.lights;
    if (lights.count === 0) {
      v.locals.update(lights, v.viewProjection.m, v.depthRow, v.eye);
      return;
    }
    const view = camera.getViewMatrix();
    view.multiplyToRef(camera.getProjectionMatrix(), v.viewProjection);
    const m = view.m, zs = this.scene.useRightHandedSystem ? -1 : 1, d = v.depthRow;
    d[0] = m[2]! * zs;
    d[1] = m[6]! * zs;
    d[2] = m[10]! * zs;
    d[3] = m[14]! * zs;
    d[4] = camera.minZ;
    d[5] = camera.maxZ > 0 ? camera.maxZ : Number.MAX_VALUE;
    const eye = camera.globalPosition;
    v.eye[0] = eye.x;
    v.eye[1] = eye.y;
    v.eye[2] = eye.z;
    v.locals.update(lights, v.viewProjection.m, d, v.eye);
  };

  /** Maps for view `v`'s slotted lights (`VsmLocalMaps.add` gives a light once however many views hold it). */
  private readonly mapView = (v: View): void => {
    const lights = this.lights, maps = this.localMaps, slots = v.locals.slots;
    for (let s = 0; s < v.locals.slotCount; s++) {
      const id = slots[s]!.light;
      const i = id < 0 ? -1 : lights.indexOf(id);
      if (i < 0) continue;
      for (let k = 0; k < LOCAL_POSE.WORDS; k++) maps.pose[k] = lights.poses[i * LOCAL_POSE.WORDS + k]!;
      maps.normalBias[0] = lights.normalBias[i]!;
      maps.add(id, lights.points[i] ? "point" : "spot");
    }
  };

  /**
   * View `v`'s marking, page work, raster and projection, from its depth (`depth`, the geometry pass's). A view the
   * many-lights pass pulled this frame (`pull`) has marked and drawn its pages already: it projects alone.
   */
  encodeView(v: View, depth: InternalTexture, viewport: ViewportScale | undefined, sun: BabylonVirtualShadowRequest | null, froxels: VsmFroxels | null): void {
    if (!this.prepareView(v, depth, viewport, froxels)) return;
    const state = this.viewState;
    const e = this.engine;
    e._endCurrentRenderPass();
    const encoder = e._renderEncoder;
    if (v.pulled !== e.frameId) {
      this.shadows.markView(encoder, v.id, state);
      this.shadows.encodeView(encoder, v.id);
      this.encodeCasters(encoder, v.id);
      this.raster.encode(encoder);
    }
    const s = this.sun;
    s.normalBias = sun ? sun.normalBias : 0;
    s.filter = sun ? sun.filter : "pcf";
    s.softness = sun ? sun.softness : 0;
    s.frame = e.frameId;
    this.projection.encode(encoder, v.id, state, s);
  }

  /** The casters drawn outside the raw raster into the view's pages this frame: cluster pairs (T25), then the Babylon path's placed pages (T26). */
  private encodeCasters(encoder: GpuEncoder | VsmRenderEncoder, view: VsmViewId): void {
    const state = this.viewState;
    encodeVirtualShadowClusters(this.scene, this, encoder as unknown as GpuEncoder, view, state);
    encodeVirtualShadowPageDraws(this.scene, this, state);
  }

  /**
   * ADR 0783 T22: the many-lights pass's view `v`, before its samples request pages: marks its depth (the sun's pages,
   * and the pixel ranges of slotted lights it doesn't sample) and returns the maps whose `drawPages` records the page
   * work and raster after its requests. The view's own task then projects alone. Null without its depth.
   */
  pull(v: View, depth: InternalTexture, viewport: ViewportScale | undefined, froxels: VsmFroxels | null): ManyLightsVirtualMaps | null {
    if (!this.prepareView(v, depth, viewport, froxels)) return null;
    const e = this.engine;
    e._endCurrentRenderPass();
    this.shadows.markView(e._renderEncoder, v.id, this.viewState);
    v.pulled = e.frameId;
    const pages = this.pages;
    pages.view = v.id;
    const bias = this.tier.localLodBias + this.shadows.lodBias;
    if (pages.localBias !== bias) pages.localBias = bias; // stored only when changed (W1-A)
    return pages;
  }

  /** The maps as the many-lights pass reads them (`pull`). */
  private readonly pages: VsmPages;

  /** Fills `viewState` with `v` this frame (and its fog grid, ADR 0812); false without its depth's GPU texture. */
  private prepareView(v: View, depth: InternalTexture, viewport: ViewportScale | undefined, froxels: VsmFroxels | null): boolean {
    const gpuTexture = (depth._hardwareTexture as { underlyingResource?: { createView(d?: object): unknown } } | null)?.underlyingResource;
    if (!gpuTexture) return false;
    if (v.depthTexture !== gpuTexture) {
      v.depthTexture = gpuTexture;
      v.depthView = gpuTexture.createView({ label: "vsm view depth" });
    }
    const width = depth.width, height = depth.height;
    this.packView(v, width, height, viewport);
    const mask = this.projection.mask(v.id, width, height);
    if (v.maskTexture !== mask.texture) {
      v.maskTexture = mask.texture;
      const internal = this.engine.wrapWebGPUTexture(mask.texture);
      (internal._hardwareTexture as unknown as { view: unknown }).view = mask.view;
      const local = this.engine.wrapWebGPUTexture(mask.local);
      (local._hardwareTexture as unknown as { view: unknown }).view = mask.localView;
      v.mask = { texture: new ThinTexture(internal), local: new ThinTexture(local), width, height };
    }
    v.locals.texels(v.viewport[2]!, v.viewport[3]!);
    const state = this.viewState;
    state.depth = v.depthView;
    state.depthWidth = width;
    state.depthHeight = height;
    state.viewport = v.viewport;
    state.toWorld = v.toWorld;
    state.rayX = v.rayX;
    state.rayY = v.rayY;
    state.eye = v.eye;
    state.footprint = v.footprint;
    state.footprintBase = v.footprintBase;
    state.far = v.camera.maxZ;
    state.slots = v.locals.slots;
    state.slotCount = v.locals.slotCount;
    state.froxels = froxels;
    return true;
  }

  private readonly sun: { -readonly [K in keyof VsmProjectSun]: VsmProjectSun[K] } = { normalBias: 0, filter: "pcf", softness: 0, frame: 0 };
  private readonly packed = new Float32Array(CONTACT_SHADOW_FLOATS);
  private readonly contactCamera = { view: [] as ArrayLike<number>, projection: [] as ArrayLike<number>, rightHanded: false, near: 0, far: 0, width: 0, height: 0 };
  private readonly viewState = {
    depth: null as unknown,
    depthWidth: 0,
    depthHeight: 0,
    viewport: [0, 0, 0, 0] as ArrayLike<number>,
    toWorld: [] as ArrayLike<number>,
    rayX: [] as ArrayLike<number>,
    rayY: [] as ArrayLike<number>,
    eye: [] as ArrayLike<number>,
    footprint: 0,
    footprintBase: 0,
    far: 0,
    minSize: 0,
    slots: [] as ArrayLike<VsmViewSlot>,
    slotCount: 0,
    froxels: null as VsmFroxels | null,
  };

  /** `v`'s camera packed as marking and the projection read it (`contactShadowMarch.ts`'s rays, ADR 0782 §2). */
  private packView(v: View, width: number, height: number, viewport: ViewportScale | undefined): void {
    const camera = v.camera;
    const right = this.scene.useRightHandedSystem;
    const zs = right ? -1 : 1;
    const p = camera.getProjectionMatrix().m;
    const c = this.contactCamera;
    c.view = camera.getViewMatrix().m;
    c.projection = p;
    c.rightHanded = right;
    c.near = camera.minZ;
    c.far = camera.maxZ;
    c.width = width;
    c.height = height;
    packContactShadowView(c, NO_LIGHTS, this.packed);
    for (let i = 0; i < 4; i++) {
      v.rayX[i] = this.packed[i]!;
      v.rayY[i] = this.packed[4 + i]!;
    }
    camera.getViewMatrix().invertToRef(this.matrix);
    const m = this.matrix.m;
    for (let i = 0; i < 16; i++) v.toWorld[i] = m[i]!;
    for (let i = 8; i < 12; i++) v.toWorld[i]! *= zs;
    const eye = camera.globalPosition;
    v.eye[0] = eye.x;
    v.eye[1] = eye.y;
    v.eye[2] = eye.z;
    // This frame's sub-rectangle (ADR 0780 §2.2), from the first texel (the bottom left: ADR 0810); the footprint at the upscaling mode's scale
    // (the allocated height, §2.1), not dynamic resolution's current one.
    v.viewport[0] = 0;
    v.viewport[1] = 0;
    v.viewport[2] = Math.max(1, Math.min(width, viewport ? viewport.width : width));
    v.viewport[3] = Math.max(1, Math.min(height, viewport ? viewport.height : height));
    const allocated = viewport ? viewport.allocatedHeight : height;
    const perspective = p[15] === 0;
    const pixel = 2 / (Math.abs(p[5]!) * Math.max(1, allocated));
    v.footprint = perspective ? pixel : 0;
    v.footprintBase = perspective ? 0 : pixel;
  }

  /** The sun's direction this frame (its levels' bases and depth ranges are the core's, `vsm/maps.ts`). */
  private updateSun(sun: BabylonVirtualShadowRequest): void {
    const d = sun.babylonLight.direction;
    if (!d) return;
    this.direction[0] = d.x;
    this.direction[1] = d.y;
    this.direction[2] = d.z;
  }

  /** What the debug views read of `camera`'s view (`virtualShadowDebugSource`); false when it has no mask yet. */
  debugSource(camera: TargetCamera, out: VsmDebugSource): boolean {
    const v = this.views.get(camera);
    if (!v?.mask) return false;
    out.mask = this.projection.mask(v.id, v.mask.width, v.mask.height).view; // the view's own (same size: made before)
    out.viewport = v.viewport;
    out.staticPool = this.raster.staticPool.view;
    out.compositePool = this.raster.compositePool.view;
    out.pools[0] = this.tier.staticPool.width;
    out.pools[1] = this.tier.staticPool.height;
    out.pools[2] = this.tier.compositePool.width;
    out.pools[3] = this.tier.compositePool.height;
    return true;
  }

  dispose(): void {
    disposeVirtualShadowClusters(this);
    disposeVirtualShadowPageDraws(this);
    this.feed.dispose(); // before the core's feed is taken back: its casters there are removed through it
    this.takeCoreCasters();
    this.projection.dispose();
    this.raster.dispose();
    this.shadows.dispose();
  }
}

/**
 * @internal What the virtual shadow maps' debug views read (ADR 0782, T18; `virtualShadowDebugView.ts`): a camera's
 * mask (its GPU texture view; r the sun, g the rays, b the level, a the page's cache state and hash: `vsm/project.ts`)
 * and the sub-rectangle of it this frame drew (x, y, width, height in texels), the pools' GPU views and their sizes
 * (static width and height, composite width and height, texels).
 */
export interface VsmDebugSource {
  mask: unknown;
  viewport: ArrayLike<number>;
  staticPool: unknown;
  compositePool: unknown;
  readonly pools: Float32Array;
}

/**
 * @internal Fills `out` with what the debug views read of `camera` in `scene` this frame; false when the scene has no
 * virtual shadow maps (WebGL2, a tier without them, no sun) or the camera no mask yet. Allocates nothing.
 */
export function virtualShadowDebugSource(scene: Scene, camera: TargetCamera, out: VsmDebugSource): boolean {
  return scenes.get(scene)?.debugSource(camera, out) ?? false;
}

/**
 * @internal `scene`'s virtual shadow maps' counters (ADR 0782 §8: read back a few frames late, one object updated in
 * place), or null without them: the Profiler's shadow pages row (`RenderStats`' `vsm…` fields).
 */
export function virtualShadowCounters(scene: Scene): VsmCounters | null {
  return scenes.get(scene)?.shadows.counters() ?? null;
}

/** @internal The time `scene`'s caster table update took since this was last read (ms; ADR 0830): 0 without virtual shadows. */
export function takeVirtualShadowFeedMs(scene: Scene): number {
  const s = scenes.get(scene);
  if (!s) return 0;
  const ms = s.feedMs;
  s.feedMs = 0;
  return ms;
}

/** No contact lights: the view packing alone. */
const NO_LIGHTS = contactShadowLights();

const requests = new WeakMap<Scene, Requests>();
const scenes = new WeakMap<Scene, SceneShadows>();

/**
 * @internal The lighting rig, each frame: the tier's virtual shadow settings (null: off, or not WebGPU's), the tier's
 * `shadowDistance`, and the lights shadowed through virtual maps (wave 2: the sun alone; any other is ignored).
 */
export function setVirtualShadowRequests(scene: Scene, tier: VirtualShadowTier | null, shadowDistance: number, frameRequests: readonly BabylonVirtualShadowRequest[]): void {
  let r = requests.get(scene);
  if (!r) requests.set(scene, (r = { tier: null, shadowDistance: 0, sun: null, locals: [], localCount: 0 }));
  r.tier = virtualShadowsRun(scene.getEngine()) ? tier : null;
  r.shadowDistance = shadowDistance;
  r.sun = null;
  r.localCount = 0;
  for (let i = 0; i < frameRequests.length; i++) {
    const q = frameRequests[i]!;
    if (!q.drawn) continue;
    if (q.kind === "directional") r.sun = q;
    else r.locals[r.localCount++] = q; // the array grows to the most lights a frame has had, then is kept
  }
  const s = scenes.get(scene);
  if (s && (!r.tier || s.tier !== r.tier)) {
    setVirtualShadowMaterials(scene, null);
    s.dispose();
    scenes.delete(scene);
  }
  if ((!r.sun && r.localCount === 0) || !r.tier) setVirtualShadowMaterials(scene, null);
}

/** @internal Whether `engine` runs virtual shadow maps (WebGPU with a device; the lighting rig asks before it requests one). */
export function virtualShadowsRun(engine: AbstractEngine): boolean {
  return engine.isWebGPU && !!(engine as unknown as Internals)._device;
}

/** What a view's task takes. */
export interface VirtualShadowViewInputs {
  readonly index: number;
  readonly camera: TargetCamera;
  /** The geometry pass's view depth. */
  readonly depth: FrameGraphTextureHandle;
  /** The frame's shadow casters (the cascades' list, refilled in place each frame). */
  readonly casters: readonly AbstractMesh[];
  /** The camera's internal viewport (ADR 0780 §2.2). */
  readonly viewport?: ViewportScale;
  /** Which casters' instances cast through clusters (the frame's cascade expander, read each frame), or none. */
  readonly clusters?: () => VsmClusteredCasters | null;
  /** ADR 0812: the camera's volumetric fog grid whose froxels mark the sun's pages (read each frame), or none. */
  readonly froxels?: () => VsmFroxels | null;
}

/** @internal A view's virtual shadow task (see the head of this file). */
export class FrameGraphVirtualShadowTask extends FrameGraphTask {
  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly scene: Scene,
    private readonly inputs: VirtualShadowViewInputs,
  ) {
    super(name, frameGraph);
    viewTasks.set(inputs.camera, this);
  }

  override getClassName(): string {
    return "MycoVirtualShadowTask";
  }

  record(): void {
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => this.execute());
    const disabled = this._frameGraph.addPass(`${this.name}_disabled`, true);
    disabled.setExecuteFunc(() => {});
  }

  private execute(): void {
    const s = this.begin();
    if (!s) return;
    const { camera, depth, viewport } = this.inputs;
    const v = s.view(camera);
    const internal = this._frameGraph.textureManager.getTextureFromHandle(depth);
    if (v && internal) s.encodeView(v, internal, viewport, requests.get(this.scene)!.sun, this.inputs.froxels?.() ?? null);
  }

  /**
   * @internal ADR 0783 T22: the many-lights pass of this task's camera, before its samples request pages (its task runs
   * before this one): the frame's work, this view's marking, and the maps it traces; null when the scene has no virtual
   * shadow maps this frame or the view none (past the capacity, no depth yet).
   */
  pull(): ManyLightsVirtualMaps | null {
    const s = this.begin();
    if (!s) return null;
    const { camera, depth, viewport } = this.inputs;
    const v = s.view(camera);
    const internal = this._frameGraph.textureManager.getTextureFromHandle(depth);
    return v && internal ? s.pull(v, internal, viewport, this.inputs.froxels?.() ?? null) : null;
  }

  /** The scene's maps with the frame's work recorded (once a frame, by whichever view asks first), or null without requests. */
  private begin(): SceneShadows | null {
    const scene = this.scene;
    const r = requests.get(scene);
    if (!r?.tier || (!r.sun && r.localCount === 0)) return null;
    let s = scenes.get(scene);
    if (!s) {
      s = new SceneShadows(scene, scene.getEngine() as unknown as Internals, r.tier);
      scenes.set(scene, s);
      const made = s;
      scene.onDisposeObservable.addOnce(() => {
        if (scenes.get(scene) === made) scenes.delete(scene);
        made.dispose();
      });
    }
    s.beginFrame(r, this.inputs.casters, this.inputs.camera, this.inputs.clusters?.() ?? null);
    setVirtualShadowMaterials(scene, s.material);
    return s;
  }

  override dispose(): void {
    if (viewTasks.get(this.inputs.camera) === this) viewTasks.delete(this.inputs.camera);
    super.dispose();
  }
}

/** Each camera's virtual shadow task (the latest graph's). */
const viewTasks = new WeakMap<TargetCamera, FrameGraphVirtualShadowTask>();

/**
 * @internal ADR 0783 T22: the many-lights pass of `camera`, when it runs (before its virtual shadow task): the maps its
 * samples request and trace, with this view marked (`FrameGraphVirtualShadowTask.pull`); null where the camera has no
 * virtual shadow task or the scene no maps this frame.
 */
export function virtualShadowMapsFor(camera: TargetCamera): ManyLightsVirtualMaps | null {
  return viewTasks.get(camera)?.pull() ?? null;
}

/**
 * @internal ADR 0783 T20: local light `light`'s (a Babylon light's `uniqueId`) first map row in `scene`'s map table this
 * frame (`VirtualShadows.localMap`), or −1 (no map, or no maps). Valid once the frame's work is recorded (after
 * `virtualShadowMapsFor`).
 */
export function virtualShadowLocalMap(scene: Scene, light: number): number {
  const s = scenes.get(scene);
  return s ? s.shadows.localMap(light) : -1;
}

/**
 * @internal Adds camera `inputs.index`'s virtual shadow task (after its geometry pass, before its render pass), on
 * WebGPU only; null elsewhere.
 */
export function addVirtualShadowView(graph: FrameGraph, scene: Scene, inputs: VirtualShadowViewInputs): FrameGraphVirtualShadowTask | null {
  if (!virtualShadowsRun(scene.getEngine())) return null;
  const task = new FrameGraphVirtualShadowTask(`virtualShadows${inputs.index}`, graph, scene, inputs);
  graph.addTask(task);
  return task;
}
