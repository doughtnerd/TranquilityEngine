/**
 * The sun's virtual shadow maps in the Babylon frame graph (ADR 0782, wave-2 task T12): on WebGPU, with the tier's
 * `virtualShadows` on, the sun casts through paged maps instead of cascades. WebGL2, and tiers without it, keep
 * cascades (the lighting rig asks for one or the other; nothing here runs on WebGL2).
 *
 * **The seam.** The lighting rig (`lighting.ts`) hands the frame's requests to `setVirtualShadowRequests` (the sun only
 * on wave 2), made by `virtualShadowRequest`, and keeps the sun's Babylon light's shadow generator off. With no request
 * the scene's state stays idle and materials compile no VSM code.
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
import { shadowFilterFor } from "../lights/lightRules";
import type { VirtualShadowRequest, VirtualShadowTier } from "../lights/virtualShadowRules";
import { createVirtualShadows, type VirtualShadows, type VsmCounters, type VsmViewId } from "../vsm/index";
import { coarseLevel } from "../vsm/pageMath";
import { VsmProjection, VSM_NORMAL_BIAS, type VsmProjectSun } from "../vsm/project";
import { VsmRaster } from "../vsm/raster";
import { VsmCasterFeed } from "./virtualShadowCasters";
import { rawStorageBuffer } from "./rawStorageBuffer";
import { setVirtualShadowMaterials, type VsmMaterialMask, type VsmMaterialState, type VsmStorage } from "./virtualShadowMaterial";
import type { ViewportScale } from "./viewportScale";

/** A request with the Babylon light it shadows. */
export interface BabylonVirtualShadowRequest extends VirtualShadowRequest {
  /** The Babylon light (a `DirectionalLight` for the sun); its shadow generator stays off. */
  readonly babylonLight: { readonly direction: { x: number; y: number; z: number }; readonly uniqueId: number };
}

/** What `virtualShadowRequest` reads of a Light (the component's fields). */
export interface VirtualShadowLight {
  readonly type: string;
  readonly shadowQuality: "pcf" | "pcss";
  readonly shadowNormalBias: number;
  readonly shadowSoftness: number;
  readonly lightSize?: number;
}

/**
 * @internal The lighting rig's request for a Light shadowed through virtual maps this frame: `babylonLight` its Babylon
 * light, `drawn` whether the Light is on (ADR 0699), `softShadows` the tier's. Written into `into` when given (the
 * rig keeps one per light and updates it each frame, W1-A: the owner's zero-allocation goal), else a new request.
 */
export function virtualShadowRequest(babylonLight: BabylonVirtualShadowRequest["babylonLight"], l: VirtualShadowLight, drawn: boolean, softShadows: boolean, into?: BabylonVirtualShadowRequest): BabylonVirtualShadowRequest {
  const kind = l.type === "spot" || l.type === "point" ? l.type : "directional";
  const filter = shadowFilterFor(l.shadowQuality, l.type, softShadows);
  const softness = (kind === "directional" ? (l.lightSize ?? 0.53) : 0) * l.shadowSoftness;
  if (!into) return { babylonLight, light: babylonLight.uniqueId, kind, drawn, slot: -1, filter, normalBias: l.shadowNormalBias, softness };
  const r = into as { -readonly [K in keyof BabylonVirtualShadowRequest]: BabylonVirtualShadowRequest[K] };
  r.babylonLight = babylonLight;
  r.light = babylonLight.uniqueId;
  r.kind = kind;
  r.drawn = drawn;
  r.slot = -1;
  r.filter = filter;
  r.normalBias = l.shadowNormalBias;
  r.softness = softness;
  return into;
}

/** The frame's requests (`setVirtualShadowRequests`). */
interface Requests {
  tier: VirtualShadowTier | null;
  shadowDistance: number;
  sun: BabylonVirtualShadowRequest | null;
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
  private readonly mapsState = { sun: null as typeof this.sunState | null, locals: [], localCount: 0, shadowDistance: 0, centre: this.centre as ArrayLike<number> };
  private readonly matrix = new Matrix();

  constructor(
    private readonly scene: Scene,
    private readonly engine: Internals,
    readonly tier: VirtualShadowTier,
  ) {
    const device = engine._device!;
    const commands = new FrameCommands(device, { encoder: () => engine._uploadEncoder, afterFrame: (done) => void (engine as unknown as AbstractEngine).onEndFrameObservable.addOnce(done) });
    this.shadows = createVirtualShadows(device, commands, { tier, capacities: { localLights: 0, casters: 65536, dirty: 4096, bins: 1024, views: VIEWS, tiles: 65536 } });
    this.raster = new VsmRaster(device, this.shadows, { tier, bins: 1024, clipDistances: !!device.features?.has("clip-distances") });
    this.projection = new VsmProjection(device, this.shadows, this.raster, { tier, views: VIEWS });
    this.feed = new VsmCasterFeed(this.shadows, this.raster, device);
    this.sunState.bounds = this.feed.bounds;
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
    };
  }

  /** The view of `camera`, made the first time (null past the capacity). */
  view(camera: TargetCamera): View | null {
    let v = this.views.get(camera);
    if (v) return v;
    const id = this.shadows.addView();
    if (id === null) return null;
    v = { id, camera, mask: null, maskTexture: null, footprint: 0, footprintBase: 0, depthTexture: null, depthView: null, toWorld: new Float32Array(16), rayX: new Float32Array(4), rayY: new Float32Array(4), eye: new Float32Array(3), viewport: new Uint32Array(4) };
    this.views.set(camera, v);
    camera.onDisposeObservable.addOnce(() => {
      this.views.delete(camera);
      this.shadows.removeView(id);
      this.projection.removeView(id);
    });
    return v;
  }

  /** The frame's work, once: casters, maps, `encodeFrame`. */
  beginFrame(sun: BabylonVirtualShadowRequest, shadowDistance: number, casters: readonly AbstractMesh[], camera: TargetCamera): void {
    const frame = this.engine.frameId;
    if (frame === this.frame) return;
    this.frame = frame;
    (this.material as { sun: unknown }).sun = sun.babylonLight;
    (this.material as { lightBias: number }).lightBias = sun.normalBias;
    this.feed.update(casters);
    this.updateSun(sun);
    const eye = camera.globalPosition;
    this.centre[0] = eye.x;
    this.centre[1] = eye.y;
    this.centre[2] = eye.z;
    this.mapsState.sun = this.sunState;
    this.mapsState.shadowDistance = shadowDistance;
    this.shadows.setMaps(this.mapsState);
    this.engine._endCurrentRenderPass();
    this.shadows.encodeFrame(this.engine._renderEncoder);
    // The receivers look up at marking's level: the tier's bias plus this frame's pool pressure (`vsm/pressure.ts`).
    (this.material as { sunBias: number }).sunBias = this.tier.lodBias + this.shadows.lodBias;
    // Volumetric fog reads the coarse level, the one marking keeps resident (ADR 0782 §5, T17).
    (this.material as { coarseLevel: number }).coarseLevel = coarseLevel(shadowDistance, this.tier.firstLevel, this.tier.lastLevel);
  }

  /** View `v`'s marking, page work, raster and projection, from its depth (`depth`, the geometry pass's). */
  encodeView(v: View, depth: InternalTexture, viewport: ViewportScale | undefined, sun: BabylonVirtualShadowRequest): void {
    const gpuTexture = (depth._hardwareTexture as { underlyingResource?: { createView(d?: object): unknown } } | null)?.underlyingResource;
    if (!gpuTexture) return;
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
      v.mask = { texture: new ThinTexture(internal), width, height };
    }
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
    const e = this.engine;
    e._endCurrentRenderPass();
    const encoder = e._renderEncoder;
    this.shadows.markView(encoder, v.id, state);
    this.shadows.encodeView(encoder, v.id);
    this.raster.encode(encoder);
    const s = this.sun;
    s.normalBias = sun.normalBias;
    s.filter = sun.filter;
    s.softness = sun.softness;
    s.frame = e.frameId;
    this.projection.encode(encoder, v.id, state, s);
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
    slots: [],
    slotCount: 0,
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
    // This frame's sub-rectangle (ADR 0780 §2.2), from the top-left texel; the footprint at the upscaling mode's scale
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
    this.feed.dispose();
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
  if (!r) requests.set(scene, (r = { tier: null, shadowDistance: 0, sun: null }));
  r.tier = virtualShadowsRun(scene.getEngine()) ? tier : null;
  r.shadowDistance = shadowDistance;
  r.sun = null;
  for (let i = 0; i < frameRequests.length; i++) if (frameRequests[i]!.kind === "directional" && frameRequests[i]!.drawn) r.sun = frameRequests[i]!;
  const s = scenes.get(scene);
  if (s && (!r.tier || s.tier !== r.tier)) {
    setVirtualShadowMaterials(scene, null);
    s.dispose();
    scenes.delete(scene);
  }
  if (!r.sun || !r.tier) setVirtualShadowMaterials(scene, null);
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
    const scene = this.scene;
    const r = requests.get(scene);
    if (!r?.tier || !r.sun) return;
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
    const { camera, depth, casters, viewport } = this.inputs;
    s.beginFrame(r.sun, r.shadowDistance, casters, camera);
    setVirtualShadowMaterials(scene, s.material);
    const v = s.view(camera);
    const internal = this._frameGraph.textureManager.getTextureFromHandle(depth);
    if (v && internal) s.encodeView(v, internal, viewport, r.sun);
  }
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
