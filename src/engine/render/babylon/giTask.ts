/**
 * Dynamic GI's screen gather and traced reflections in a camera's frame graph (ADR 0784 §6–§8, §11, T39, T40, T42): the
 * scene's `"gi"` frame-pass provider (`framePasses.ts`), registered by the frame graph on WebGPU (`provideGi`), and two
 * tasks per camera: the gather (`GlobalIllumination.encodeView`: screen probes, their traces, filter, integrate, the
 * reflections, history) between the camera's geometry pass and its render pass, and the opaque colour's copy for the
 * next frame's screen traces (`gi/colorHistory.ts`) once the opaque image is finished. Not public API (ADR 0010).
 *
 * - **Which cameras** (`request`): the scene's GI runs with a gather (`giWorldTask.ts`; the tier's `globalIllumination`
 *   at `medium` or `high`, on WebGPU, the scene not `baked`), the tier anti-aliases with `taa`, and the camera is
 *   perspective, draws to the screen and isn't the overdraw view. The plan (`passPlan.ts`) then drops SSGI, and SSR with
 *   traced reflections. At `low` the scene view's camera asks for the pass only while a world debug view (`giScene`,
 *   `giWorldProbes`) is shown: it draws the image and gathers nothing.
 * - **Each frame** (`update`, before the graph runs): the camera's view, last frame's world to clip, its cut
 *   (`CameraCutDetector`, as TAA's). **When the pass runs**: the geometry targets' GPU views (made again only for a new
 *   texture), this frame's internal sub-rectangle, the jitter, the colour history; then `encodeView` on Babylon's render
 *   encoder, outside any render pass. Then the camera's opaque draws read its outputs (`giMaterial.ts`' `setGiView`).
 * - **A camera that stops running the pass** is taken out of the materials' registry, and its view and colour history
 *   freed, at the next frame's first request.
 * - **Debug views and reference mode** (§11, T42): the renderer names the scene view's camera and the mode each frame
 *   (`setGiDebug`); its image is drawn over the canvas after the frame (`giViewDebug.ts`).
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, a texture's `_hardwareTexture`), as
 * `manyLightsTask.ts` does: re-check on each Babylon upgrade. Nothing here allocates on a steady frame.
 */
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { GpuEncoder } from "../gpuKernels/commands";
import { ColorHistory } from "../gi/colorHistory";
import type { GiDevice } from "../gi/create";
import { GI_WORLD_DEBUG_MODES, type GiDebugMode } from "../gi/debugKernel";
import { giCameraPlan } from "../gi/giRules";
import type { GiView, GiViewTexture } from "../gi/index";
import { Graphics } from "../Graphics";
import type { GiPassPlan } from "../passPlan";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "../temporalHistory";
import type { CameraView } from "./cameraView";
import { provideFramePasses, type FramePassContext, type FramePassTasks, type GiFramePasses } from "./framePasses";
import type { GeometryHandles } from "./geometryPasses";
import { setGiView, type GiViewTextures } from "./giMaterial";
import { sceneGiInUse } from "./giWorldTask";
import { cameraJitter } from "./taaJitter";
import type { ViewportScale } from "./viewportScale";
import { rebaseTransform } from "../../core/renderOrigin";
import { sceneOrigin } from "./sceneRenderSpace";

/** Babylon's WebGPU internals this file uses. */
interface WebGpuInternals {
  _device?: GiDevice;
  _renderEncoder: GpuEncoder;
  _endCurrentRenderPass(): void;
}

interface GpuTextureLike {
  createView(): unknown;
}

function gpuTextureOf(t: { _hardwareTexture?: { underlyingResource?: unknown } | null } | null | undefined): GpuTextureLike | null {
  return (t?._hardwareTexture?.underlyingResource as GpuTextureLike | undefined) ?? null;
}

/** One scene's cameras with the pass. */
class GiHost {
  /** The tasks of the scene's graphs. */
  readonly tasks: GiTask[] = [];
  /** The camera whose view shows a debug image or runs reference mode (the editor's scene view), and which. */
  debugCamera: Camera | null = null;
  debugMode: GiDebugMode | null = null;
  reference = false;
  /** Each camera's view number, colour history and the scene frame it last ran the pass in. */
  private readonly cameras = new Map<Camera, { id: number; history: ColorHistory; ran: number }>();
  private nextId = 1;
  private swept = -1;
  private sweepBefore = 0;
  private readonly sweep = (c: { id: number; history: ColorHistory; ran: number }, camera: Camera): void => {
    if (c.ran >= this.sweepBefore) return;
    this.cameras.delete(camera);
    setGiView(this.scene, camera, null);
    c.history.dispose();
    sceneGiInUse(this.scene)?.gi.removeView(c.id);
  };

  constructor(
    readonly scene: Scene,
    readonly device: GiDevice,
  ) {}

  /** `camera`'s record (made on its first frame). */
  camera(camera: Camera): { id: number; history: ColorHistory; ran: number } {
    let c = this.cameras.get(camera);
    if (!c) this.cameras.set(camera, (c = { id: this.nextId++, history: new ColorHistory(this.device), ran: -1 }));
    return c;
  }

  /** Once a frame: cameras that didn't run the pass last frame leave. */
  sweepStale(frame: number): void {
    if (frame === this.swept) return;
    this.swept = frame;
    this.sweepBefore = frame - 1;
    this.cameras.forEach(this.sweep);
  }

  dispose(): void {
    this.sweepBefore = Number.MAX_SAFE_INTEGER;
    this.cameras.forEach(this.sweep);
  }
}

/** A mutable `GiView`, filled in place each frame. */
type ViewState = { -readonly [K in keyof GiView]: GiView[K] };

const scratch = new Matrix();

/** One camera's gather in a frame graph. */
class GiTask extends FrameGraphTask {
  /** The scene frame this task last ran the pass in (-1: never). */
  ranFrame = -1;
  /** Its debug image that frame (null: none). */
  debugImage: GiViewTexture | null = null;
  private readonly clip = new Float32Array(16);
  private readonly previousClip = new Float32Array(16);
  private readonly eye = new Float32Array(3);
  private readonly view = new Float32Array(16);
  private readonly inverseView = new Float32Array(16);
  private readonly state: ViewState;
  private readonly cuts = new CameraCutDetector();
  private readonly handles: readonly FrameGraphTextureHandle[];
  private readonly sources: (GpuTextureLike | null)[] = [null, null, null, null];
  /**
   * The gather's outputs as handed to the materials (`setGiView`), kept so a frame allocates nothing: the pass writes
   * two pairs in turn (each the next frame's history), and makes new ones only for another size.
   */
  private readonly shown: GiViewTextures[] = [];
  private updated = false;
  private cut = true;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly host: GiHost,
    private readonly forCamera: TargetCamera,
    private readonly viewport: ViewportScale,
    geometry: Readonly<GeometryHandles>,
  ) {
    super(name, graph);
    host.tasks.push(this);
    this.handles = [geometry.geometryViewDepthTexture, geometry.geometryViewNormalTexture, geometry.geometryReflectivityTexture, geometry.geometryLinearVelocityTexture];
    this.state = {
      id: 0,
      width: 0,
      height: 0,
      clip: this.clip,
      previousClip: this.previousClip,
      eye: this.eye,
      depth: null,
      normals: null,
      velocity: null,
      reflectivity: null,
      sceneColorHistory: null,
      sceneColorMips: 0,
      sceneColorExposure: 1, // ADR 0707: the scene colour isn't pre-exposed
      reset: true,
      view: this.view,
      inverseView: this.inverseView,
      near: 0.1,
      far: 1000,
      projectX: 1,
      projectY: 1,
      jitterX: 0,
      jitterY: 0,
      debug: null,
      reference: false,
    };
  }

  override getClassName(): string {
    return "FrameGraphGiTask";
  }

  /** Before the graph runs: the camera's pose this frame. */
  update(v: CameraView): void {
    const c = this.forCamera;
    const view = c.getViewMatrix();
    const projection = c.getProjectionMatrix();
    const p = c.globalPosition;
    const cuts = this.cuts;
    if (v.cut) cuts.forget(); // ADR 0821: another camera draws the view, wherever it stands
    this.cut = cuts.step(p.x, p.y, p.z, view.m, projection.m, v.resetHistoryOnMove ? 0 : TAA_RESET_DISTANCE, sceneOrigin(c.getScene())) || !this.updated;
    // ADR 0786 §3.2: last frame's view-projection in this frame's render space on a rebase frame (no reset).
    rebaseTransform(this.clip, 0, cuts.origin.dx, cuts.origin.dy, cuts.origin.dz);
    const transform = c.getTransformationMatrix();
    this.previousClip.set(this.cut ? transform.m : this.clip);
    this.clip.set(transform.m);
    this.view.set(view.m);
    view.invertToRef(scratch);
    this.inverseView.set(scratch.m);
    this.eye[0] = p.x;
    this.eye[1] = p.y;
    this.eye[2] = p.z;
    const s = this.state;
    s.near = c.minZ;
    s.far = c.maxZ;
    s.projectX = 1 / Math.abs(projection.m[0]!);
    s.projectY = 1 / Math.abs(projection.m[5]!);
    this.updated = true;
  }

  record(): void {
    // A plain pass names no textures: the render passes name the geometry targets it reads (the provider's `reads`).
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => this.execute());
  }

  private execute(): void {
    const host = this.host;
    const used = sceneGiInUse(host.scene);
    if (!used || !this.updated) return;
    const tm = this._frameGraph.textureManager;
    const s = this.state;
    for (let k = 0; k < 4; k++) {
      const gpu = gpuTextureOf(tm.getTextureFromHandle(this.handles[k]!) as never);
      if (!gpu) return;
      if (gpu === this.sources[k]) continue;
      this.sources[k] = gpu;
      const made = gpu.createView();
      if (k === 0) s.depth = made;
      else if (k === 1) s.normals = made;
      else if (k === 2) s.reflectivity = made;
      else s.velocity = made;
    }
    const record = host.camera(this.forCamera);
    s.id = record.id;
    s.width = this.viewport.width;
    s.height = this.viewport.height;
    // TAA's or the upscaler's jitter this frame: the geometry pass drew with it.
    const jitter = cameraJitter(this.forCamera);
    s.jitterX = jitter.x;
    s.jitterY = jitter.y;
    s.reset = this.cut;
    s.sceneColorHistory = record.history.view;
    s.sceneColorMips = record.history.mips;
    const shown = host.debugCamera === this.forCamera;
    s.debug = shown ? host.debugMode : null;
    s.reference = shown && host.reference;
    const e = this._frameGraph.engine as unknown as WebGpuInternals;
    e._endCurrentRenderPass();
    used.gi.encodeView(e._renderEncoder, s);
    this.cut = false;
    this.debugImage = used.gi.debugImage(record.id);
    const scene = host.scene;
    const outputs = used.gi.outputs(record.id);
    // Every frame the pass has outputs, whatever was handed over before (`setGiView` keeps what it already has): the
    // camera's entry may have been swept meanwhile (it skipped a frame), and its draws read black without it.
    if (outputs) setGiView(scene, this.forCamera, this.texturesOf(outputs.diffuse as BaseTexture, outputs.specular as BaseTexture));
    this.ranFrame = scene.getFrameId();
    record.ran = this.ranFrame;
  }

  /** The kept pair for these outputs. */
  private texturesOf(diffuse: BaseTexture, specular: BaseTexture): GiViewTextures {
    const shown = this.shown;
    for (let i = 0; i < shown.length; i++) if (shown[i]!.diffuse === diffuse && shown[i]!.specular === specular) return shown[i]!;
    if (shown.length >= 2) shown.length = 0; // other textures (another size): the old pairs are gone
    const pair = { diffuse, specular };
    shown.push(pair);
    return pair;
  }

  /** The camera the task lights. */
  get camera(): Camera {
    return this.forCamera;
  }

  get width(): number {
    return this.state.width;
  }

  get height(): number {
    return this.state.height;
  }

  override dispose(): void {
    const tasks = this.host.tasks;
    const at = tasks.indexOf(this);
    if (at >= 0) tasks.splice(at, 1);
    super.dispose();
  }
}

/** One camera's opaque colour copied into its history, once the opaque image is finished. */
class GiColorHistoryTask extends FrameGraphTask {
  private source: GpuTextureLike | null = null;
  private sourceView: unknown = null;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly host: GiHost,
    private readonly forCamera: Camera,
    private readonly viewport: ViewportScale,
    private readonly opaque: FrameGraphTextureHandle,
  ) {
    super(name, graph);
  }

  override getClassName(): string {
    return "FrameGraphGiColorHistoryTask";
  }

  record(): void {
    // A plain pass names no textures: it runs before the blended queues' pass, which reads the copy (`scenePasses.ts`).
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => this.execute());
  }

  private execute(): void {
    const host = this.host;
    if (!sceneGiInUse(host.scene)) return;
    const gpu = gpuTextureOf(this._frameGraph.textureManager.getTextureFromHandle(this.opaque) as never);
    if (!gpu) return;
    if (gpu !== this.source) {
      this.source = gpu;
      this.sourceView = gpu.createView();
    }
    const v = this.viewport;
    const e = this._frameGraph.engine as unknown as WebGpuInternals;
    e._endCurrentRenderPass();
    host.camera(this.forCamera).history.encode(e._renderEncoder, this.sourceView, v.width, v.height, v.allocatedWidth, v.allocatedHeight);
  }
}

/** The scene's `"gi"` provider. */
class GiProvider implements GiFramePasses {
  constructor(private readonly host: GiHost) {}

  request(v: CameraView, _index: number): GiPassPlan | null {
    const host = this.host;
    host.sweepStale(host.scene.getFrameId());
    const used = sceneGiInUse(host.scene);
    if (!used) return null;
    const eligible = v.camera.mode === Camera.PERSPECTIVE_CAMERA && !v.overdraw && !v.target;
    const worldDebug = host.debugCamera === v.camera && host.debugMode !== null && GI_WORLD_DEBUG_MODES.includes(host.debugMode);
    return giCameraPlan(used.rules, Graphics.tier.antialias, eligible, worldDebug);
  }

  add(graph: FrameGraph, _scene: Scene, o: FramePassContext & { gi: GiPassPlan; geometry: Readonly<GeometryHandles> }): FramePassTasks {
    const task = new GiTask(`gi${o.index}`, graph, this.host, o.camera, o.viewport, o.geometry);
    graph.addTask(task);
    const g = o.geometry;
    return {
      reads: [g.geometryViewDepthTexture, g.geometryViewNormalTexture, g.geometryReflectivityTexture, g.geometryLinearVelocityTexture],
      update: (view) => task.update(view),
    };
  }

  addHistory(graph: FrameGraph, _scene: Scene, o: FramePassContext & { opaque: FrameGraphTextureHandle }): FramePassTasks {
    graph.addTask(new GiColorHistoryTask(`giColorHistory${o.index}`, graph, this.host, o.camera, o.viewport, o.opaque));
    return { reads: [] };
  }
}

const hosts = new WeakMap<Scene, GiHost>();

/**
 * @internal The frame graph, once per scene: registers the scene's `"gi"` provider where the engine is WebGPU with
 * compute shaders (elsewhere nothing). It asks for nothing while the scene's GI has no gather. Disposed with the scene.
 */
export function provideGi(scene: Scene): void {
  if (hosts.has(scene)) return;
  const engine = scene.getEngine();
  const device = engine.isWebGPU && engine.getCaps().supportComputeShaders ? ((engine as unknown as WebGpuInternals)._device ?? null) : null;
  if (!device) return;
  const host = new GiHost(scene, device);
  hosts.set(scene, host);
  const remove = provideFramePasses(scene, "gi", new GiProvider(host));
  scene.onDisposeObservable.addOnce(() => {
    remove();
    host.dispose();
  });
}

/**
 * @internal §11: the camera whose view shows the debug image `mode` (null: none) or runs reference mode, set by the
 * renderer each frame before the graph runs (the editor's scene view). Allocates nothing.
 */
export function setGiDebug(scene: Scene, camera: Camera | null, mode: GiDebugMode | null, reference: boolean): void {
  const host = hosts.get(scene);
  if (!host) return;
  host.debugCamera = mode !== null || reference ? camera : null;
  host.debugMode = mode;
  host.reference = reference;
}

/** @internal Where a camera's debug image is this frame (filled in place). */
export interface GiDebugSource {
  /** The image's `rgba16float` texture view (internal resolution, row 0 the viewport's bottom). */
  image: unknown;
  width: number;
  height: number;
}

/** @internal `camera`'s debug image this frame into `out`; false when it has none. */
export function giDebugSource(scene: Scene, camera: Camera, out: GiDebugSource): boolean {
  const tasks = hosts.get(scene)?.tasks;
  if (!tasks) return false;
  const frame = scene.getFrameId();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i]!;
    if (t.camera !== camera || t.debugImage === null || t.ranFrame < frame) continue;
    out.image = t.debugImage.view;
    out.width = t.width;
    out.height = t.height;
    return true;
  }
  return false;
}
