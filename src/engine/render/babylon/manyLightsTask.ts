/**
 * The many-lights pass in a camera's frame graph (ADR 0783 §1, T17): the scene's `"manyLights"` frame-pass provider
 * (`framePasses.ts`), registered by the frame graph on WebGPU with compute shaders (`provideManyLights`), and the task
 * that records the pass (`render/manyLights/`'s `ManyLights` port: depth chain, light grid, sampling, screen traces,
 * shading, denoising) between the camera's geometry pass and its render pass. Not public API (ADR 0010).
 *
 * - **Which cameras** (`request`): the tier's `manyLights` is on and it anti-aliases with `taa` (`manyLightsLevel`), and
 *   the camera is perspective, draws to the screen at its own size and isn't the overdraw view (probes, planar views and
 *   render textures keep the clustered lights). Everything else, and WebGL2, never asks: the provider isn't registered.
 * - **One module a scene** (`ManyLightsHost`): made for the tier's quality and the largest camera's internal size, made
 *   again (the old one disposed once the frame that used it is submitted) when the quality changes or a camera grows past
 *   it. Its kernels compile asynchronously: until they have, no camera is lit by the pass (its materials keep the
 *   clustered loop) and a compile error is warned once and leaves the pass off.
 * - **Each frame** (`update`, before the graph runs): the feed's lights (`manyLightsFeed.ts`, the rig's) go to the table
 *   once; the camera's view, its last frame's view-projection, its cut (`CameraCutDetector`, as TAA's) and exposure are
 *   copied in place. **When the pass runs** (`execute`): the geometry targets' GPU views (made again only for a new
 *   texture), this frame's internal sub-rectangle (`ViewportScale`, from its bottom-left: texture row 0, as the kernels
 *   read and write), the camera's virtual shadow maps where it has them (`virtualShadowMapsFor`, T22: this runs before
 *   the camera's virtual shadow task, so it records the frame's map work and the view's marking first; then each fed
 *   shadow-casting light's map row goes to the table), then the compute passes on Babylon's render encoder, outside any
 *   render pass. Then the camera's draws read the pass's textures (`manyLightsMaterial.ts`'s `setManyLightsView`).
 * - **A camera that stops running the pass** (the graph rebuilt without it, the tier switched off) is taken out of the
 *   materials' registry at the next frame's first request, so they compile the clustered loop back in. A graph rebuilt
 *   with the camera keeps it registered: its new view brings new textures and nothing recompiles.
 *
 * Relies on Babylon internals (`_device`, `_uploadEncoder`, `_renderEncoder`, `_endCurrentRenderPass`, a texture's
 * `_hardwareTexture`), as `gpuParticles.ts` and `cascadeCopy.ts` do: re-check on each Babylon upgrade. Nothing here
 * allocates on a steady frame.
 */
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { onceWarner } from "../../core/onceWarnings";
import { FrameCommands, type GpuEncoder } from "../gpuKernels/commands";
import type { GpuDevice } from "../gpuKernels/webgpu";
import { Graphics } from "../Graphics";
import { MANY_LIGHTS_TIERS, manyLightsLevel, type ManyLightsLevel } from "../lights/manyLightRules";
import { createManyLights } from "../manyLights/create";
import type { ManyLights, ManyLightsDistanceField, ManyLightsTexture, ManyLightsViewId, ManyLightsVirtualMaps, ManyLightsVolume, ManyLightsVolumeGrid } from "../manyLights/index";
import type { ManyLightsPlan } from "../passPlan";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "../temporalHistory";
import { areaLightTableFloats } from "./areaLightTables";
import type { CameraView } from "./cameraView";
import { provideFramePasses, type FramePassContext, type FramePassTasks, type ManyLightsFramePasses } from "./framePasses";
import type { GeometryHandles } from "./geometryPasses";
import { sceneDistanceField } from "./distanceFieldTask";
import { setManyLightsView } from "./manyLightsMaterial";
import { manyLightsFeed } from "./manyLightsFeed";
import { cameraJitter } from "./taaJitter";
import { virtualShadowLocalMap, virtualShadowMapsFor } from "./virtualShadowTask";
import type { ViewportScale } from "./viewportScale";

/** The views one module holds: the cameras of a frame that run the pass. */
const MAX_VIEWS = 8;

/** Babylon's WebGPU internals this file uses. */
interface WebGpuInternals {
  _device?: GpuDevice;
  _uploadEncoder: GpuEncoder;
  _renderEncoder: GpuEncoder;
  _endCurrentRenderPass(): void;
}

/** A Babylon texture's GPUTexture (WebGPU). */
interface GpuTextureLike {
  createView(): unknown;
}

function gpuTextureOf(t: { _hardwareTexture?: { underlyingResource?: unknown } | null } | null | undefined): GpuTextureLike | null {
  return (t?._hardwareTexture?.underlyingResource as GpuTextureLike | undefined) ?? null;
}

const warnOnce = onceWarner({ prefix: "[myco] " });

const commandsOf = new WeakMap<AbstractEngine, FrameCommands>();

/** The engine's frame commands for the pass: uploads on Babylon's upload encoder, which runs before the frame's passes. */
function frameCommands(engine: AbstractEngine, device: GpuDevice): FrameCommands {
  let c = commandsOf.get(engine);
  if (!c) {
    c = new FrameCommands(device, {
      encoder: () => (engine as unknown as WebGpuInternals)._uploadEncoder,
      afterFrame: (done) => void engine.onEndFrameObservable.addOnce(done),
    });
    commandsOf.set(engine, c);
  }
  return c;
}

/** The plan each quality asks for (kept: `request` returns one of these). */
const PLANS: Readonly<Record<ManyLightsLevel, ManyLightsPlan>> = Object.freeze({
  low: Object.freeze({ quality: "low", rg11b10: false }),
  medium: Object.freeze({ quality: "medium", rg11b10: false }),
  high: Object.freeze({ quality: "high", rg11b10: false }),
});

/** One scene's module, the cameras its materials read, and when each last ran. */
class ManyLightsHost {
  module: ManyLights | null = null;
  /** Bumped by every new module: a task's view belongs to the generation it was added in. */
  generation = 0;
  /** The module's kernels compiled. */
  ready = false;
  /** The quality's tier samples a froxel volume for fog (§7). */
  samplesVolume = false;
  /** A compile error: the pass stays off on this scene. */
  failed = false;
  private quality: ManyLightsLevel | null = null;
  private maxWidth = 0;
  private maxHeight = 0;
  /** The feed's frame the table last took. */
  private fed = -1;
  /** This module asked for the area lights' LTC tables. */
  private tablesAsked = false;
  /** Each registered camera and the scene frame it last ran the pass in. */
  private readonly ran = new Map<Camera, number>();
  private swept = -1;
  private readonly sweep = (frame: number, camera: Camera): void => {
    if (frame < this.sweepBefore) {
      this.ran.delete(camera);
      setManyLightsView(this.scene, camera, null);
    }
  };
  private sweepBefore = 0;
  private readonly commands: FrameCommands;
  private readonly textures = (width: number, height: number, label: string): ManyLightsTexture => {
    const t = new RawTexture(null, width, height, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_CREATIONFLAG_STORAGE);
    t.name = label;
    const gpu = gpuTextureOf(t.getInternalTexture() as never);
    if (!gpu) throw new Error("many lights: Babylon made no GPU texture");
    return { storage: gpu.createView(), sampled: t, destroy: () => t.dispose() };
  };

  constructor(
    readonly scene: Scene,
    private readonly device: GpuDevice,
  ) {
    this.commands = frameCommands(scene.getEngine(), device);
  }

  /** A module for `quality` at least `width × height` (the one there, or a new one). */
  ensure(quality: ManyLightsLevel, width: number, height: number): void {
    if (this.failed) return;
    if (this.module && quality === this.quality && width <= this.maxWidth && height <= this.maxHeight) return;
    const old = this.module;
    if (old) this.commands.submitted(() => old.dispose());
    if (quality !== this.quality) this.maxWidth = this.maxHeight = 0;
    this.quality = quality;
    this.samplesVolume = MANY_LIGHTS_TIERS[quality].fog === "sampled" && MANY_LIGHTS_TIERS[quality].volumeSamples > 0;
    this.maxWidth = Math.max(this.maxWidth, width);
    this.maxHeight = Math.max(this.maxHeight, height);
    this.module = createManyLights(this.device, this.commands, { quality, maxWidth: this.maxWidth, maxHeight: this.maxHeight, views: MAX_VIEWS, rg11b10: false, textures: this.textures });
    this.ready = false;
    this.fed = -1;
    const generation = ++this.generation;
    this.tablesAsked = false;
    void this.module.compiled.then((errors) => {
      if (generation !== this.generation) return;
      if (errors.length > 0) {
        this.failed = true;
        warnOnce("many-lights-compile", `The many-lights pass didn't compile; local lights stay clustered and unshadowed: ${errors.join("; ")}`);
        return;
      }
      this.ready = true;
    });
  }

  /**
   * ADR 0783 T20, T22: each fed shadow-casting light's first virtual map row this frame (`maps` null: none), the table
   * given the lights again when a row changed. After the frame's virtual shadow work (`virtualShadowMapsFor`).
   */
  mapLights(maps: ManyLightsVirtualMaps | null): void {
    const feed = manyLightsFeed(this.scene);
    const module = this.module;
    if (!module) return;
    let changed = false;
    for (let i = 0; i < feed.count; i++) {
      const row = maps !== null && feed.lights[i]!.castShadows ? virtualShadowLocalMap(this.scene, feed.ids[i]!) : -1;
      if (feed.setVirtualMap(i, row)) changed = true;
    }
    if (changed) module.setLights(feed.lights, feed.count);
  }

  /** This frame's lights, from the rig's feed, once a frame. */
  feedLights(): void {
    const feed = manyLightsFeed(this.scene);
    const module = this.module;
    if (!module || feed.frame === this.fed) return;
    this.fed = feed.frame;
    module.setLights(feed.lights, feed.count);
    if (feed.areas > 0 && !this.tablesAsked) {
      // T23: the first area light asks for Babylon's LTC tables, the materials' copy (area lights shade their diffuse
      // only until they come).
      this.tablesAsked = true;
      const generation = this.generation;
      void areaLightTableFloats()
        .then(([ltc1, ltc2]) => {
          if (generation === this.generation && !module.lost) module.setAreaTables(ltc1, ltc2);
        })
        .catch(() => {}); // `provideAreaLightTables` reports a failed load
    }
  }

  /** `camera` ran the pass this frame, its draws reading `diffuse` and `specular`. */
  ranFor(camera: Camera, frame: number): void {
    this.ran.set(camera, frame);
  }

  /** Once a frame: cameras that didn't run the pass last frame go out of the materials' registry. */
  sweepStale(frame: number): void {
    if (frame === this.swept) return;
    this.swept = frame;
    this.sweepBefore = frame - 1;
    this.ran.forEach(this.sweep);
  }

  dispose(): void {
    this.ran.forEach((_frame, camera) => setManyLightsView(this.scene, camera, null));
    this.ran.clear();
    const old = this.module;
    this.module = null;
    this.generation++;
    if (old) this.commands.submitted(() => old.dispose());
  }
}

/** A mutable `ManyLightsViewState`, filled in place each frame. */
interface ViewState {
  readonly view: Float32Array;
  readonly inverseView: Float32Array;
  readonly previousClip: Float32Array;
  width: number;
  height: number;
  near: number;
  far: number;
  projectX: number;
  projectY: number;
  jitterX: number;
  jitterY: number;
  exposure: number;
  cut: boolean;
}

/** The geometry pass's four targets, as GPU views, and when one was last replaced. */
interface Inputs {
  depth: unknown;
  normals: unknown;
  reflectivity: unknown;
  velocity: unknown;
  version: number;
  /** The frame's virtual shadow maps (ADR 0783 T20, T22), null without. */
  virtualMaps: ManyLightsVirtualMaps | null;
  /** The scene's distance field (ADR 0783 T31), null while none runs. */
  distanceField: ManyLightsDistanceField | null;
}

const scratch = new Matrix();

/** One camera's many-lights pass in a frame graph. */
class ManyLightsTask extends FrameGraphTask {
  private readonly state: ViewState = {
    view: new Float32Array(16),
    inverseView: new Float32Array(16),
    previousClip: new Float32Array(16),
    width: 0,
    height: 0,
    near: 0.1,
    far: 0,
    projectX: 1,
    projectY: 1,
    jitterX: 0,
    jitterY: 0,
    exposure: 1,
    cut: true,
  };
  /** This frame's world to clip, the next frame's `previousClip`. */
  private readonly clip = new Float32Array(16);
  private readonly cuts = new CameraCutDetector();
  private readonly inputs: Inputs = { depth: null, normals: null, reflectivity: null, velocity: null, version: 0, virtualMaps: null, distanceField: null };
  /** The GPU textures behind `inputs`, to see a new one. */
  private readonly sources: (GpuTextureLike | null)[] = [null, null, null, null];
  private readonly handles: readonly FrameGraphTextureHandle[];
  private view: ManyLightsViewId | null = null;
  private viewGeneration = -1;
  private outputsVersion = -1;
  private updated = false;
  /** The frame the pass last ran (`execute`), for the volume. */
  private ranFrame = -1;
  readonly graph: FrameGraph;
  private volumeVersion = -1;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly host: ManyLightsHost,
    private readonly camera: TargetCamera,
    private readonly viewport: ViewportScale,
    geometry: Readonly<GeometryHandles>,
  ) {
    super(name, graph);
    this.graph = graph;
    cameraTasks.set(camera, this);
    this.handles = [geometry.geometryViewDepthTexture, geometry.geometryViewNormalTexture, geometry.geometryReflectivityTexture, geometry.geometryLinearVelocityTexture];
  }

  override getClassName(): string {
    return "FrameGraphManyLightsTask";
  }

  /** Before the graph runs: the lights, and the camera's pose this frame. */
  update(v: CameraView): void {
    const host = this.host;
    host.feedLights();
    const c = this.camera;
    const view = c.getViewMatrix();
    const projection = c.getProjectionMatrix();
    const s = this.state;
    const p = c.globalPosition;
    s.cut = this.cuts.step(p.x, p.y, p.z, view.m, projection.m, v.resetHistoryOnMove ? 0 : TAA_RESET_DISTANCE) || !this.updated;
    s.view.set(view.m);
    view.invertToRef(scratch);
    s.inverseView.set(scratch.m);
    // Last frame's world to clip (this frame's after a cut), then this frame's for the next.
    const transform = c.getTransformationMatrix();
    s.previousClip.set(s.cut ? transform.m : this.clip);
    this.clip.set(transform.m);
    s.near = c.minZ;
    s.far = c.maxZ;
    s.projectX = 1 / Math.abs(projection.m[0]!);
    s.projectY = 1 / Math.abs(projection.m[5]!);
    s.exposure = v.exposure;
    this.updated = true;
  }

  record(): void {
    // A plain pass names no textures: the render passes name the geometry targets it reads (the provider's `reads`).
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => this.execute());
  }

  private execute(): void {
    const host = this.host;
    const module = host.module;
    if (!module || !host.ready || module.lost || !this.updated) return;
    if (this.viewGeneration !== host.generation) {
      this.viewGeneration = host.generation;
      this.view = module.addView();
      this.outputsVersion = -1;
      this.state.cut = true;
    }
    const id = this.view;
    if (id === null) return;
    const tm = this._frameGraph.textureManager;
    const inputs = this.inputs;
    for (let k = 0; k < 4; k++) {
      const gpu = gpuTextureOf(tm.getTextureFromHandle(this.handles[k]!) as never);
      if (!gpu) return;
      if (gpu === this.sources[k]) continue;
      this.sources[k] = gpu;
      const made = gpu.createView();
      if (k === 0) inputs.depth = made;
      else if (k === 1) inputs.normals = made;
      else if (k === 2) inputs.reflectivity = made;
      else inputs.velocity = made;
      inputs.version++;
    }
    const s = this.state;
    s.width = this.viewport.width;
    s.height = this.viewport.height;
    // TAA's or the upscaler's jitter this frame (written before the graph ran): the geometry pass drew with it, so the
    // kernels take it out where they rebuild surfaces and march the depth (`mlPixelPosition`, `mlViewPixel`).
    const jitter = cameraJitter(this.camera);
    s.jitterX = jitter.x;
    s.jitterY = jitter.y;
    module.setView(id, s);
    // T22: the camera's virtual shadow work first (its task runs after this one), then the lights' map rows.
    const maps = virtualShadowMapsFor(this.camera);
    host.mapLights(maps);
    inputs.virtualMaps = maps;
    // T31: the scene's field, when it runs (its task records its update before the frame's passes).
    inputs.distanceField = sceneDistanceField(host.scene)?.bindings ?? null;
    const e = this._frameGraph.engine as unknown as WebGpuInternals;
    e._endCurrentRenderPass();
    module.encodeView(e._renderEncoder, id, inputs);
    s.cut = false;
    const outputs = module.outputs(id);
    const scene = host.scene;
    if (outputs.version !== this.outputsVersion) {
      this.outputsVersion = outputs.version;
      setManyLightsView(scene, this.camera, { diffuse: outputs.diffuse as BaseTexture, specular: outputs.specular as BaseTexture });
    }
    host.ranFor(this.camera, scene.getFrameId());
    this.ranFrame = scene.getFrameId();
  }

  /** Whether the pass samples a froxel volume for volumetric fog (the tier's `fog` is `sampled`, ADR 0783 §7). */
  get samplesVolume(): boolean {
    return this.host.samplesVolume;
  }

  /**
   * T28: the camera's froxel volume for fog grid `grid`, recorded now on the render encoder (after this frame's pass),
   * or null (the pass didn't run this frame, the module isn't ready, the tier samples no volume). Its texture samples
   * bilinearly.
   */
  encodeVolume(grid: ManyLightsVolumeGrid): ManyLightsVolume | null {
    const host = this.host;
    const module = host.module;
    if (!module || !host.ready || module.lost || this.view === null || this.viewGeneration !== host.generation || this.ranFrame !== host.scene.getFrameId()) return null;
    const e = this._frameGraph.engine as unknown as WebGpuInternals;
    e._endCurrentRenderPass();
    const volume = module.encodeVolume(e._renderEncoder, this.view, grid);
    if (volume && volume.version !== this.volumeVersion) {
      this.volumeVersion = volume.version;
      (volume.texture as BaseTexture).updateSamplingMode(Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    }
    return volume;
  }

  override dispose(): void {
    if (cameraTasks.get(this.camera) === this) cameraTasks.delete(this.camera);
    const module = this.host.module;
    if (module && this.view !== null && this.viewGeneration === this.host.generation) module.removeView(this.view);
    this.view = null;
    super.dispose();
  }
}

/** Each camera's many-lights task (its latest graph's). */
const cameraTasks = new WeakMap<Camera, ManyLightsTask>();

/** @internal ADR 0783 §7 (T28): whether `camera`'s many-lights pass in `graph` samples a froxel volume for its fog. */
export function manyLightsSamplesVolume(camera: Camera, graph: FrameGraph): boolean {
  const t = cameraTasks.get(camera);
  return !!t && t.graph === graph && t.samplesVolume;
}

/**
 * @internal ADR 0783 §7 (T28): `camera`'s froxel volume for its fog grid `grid` this frame, recorded on the render encoder
 * (volumetric fog's media pass calls it before it draws, after the many-lights pass ran); null without one.
 */
export function encodeManyLightsVolume(camera: Camera, grid: ManyLightsVolumeGrid): ManyLightsVolume | null {
  return cameraTasks.get(camera)?.encodeVolume(grid) ?? null;
}

/** The scene's `"manyLights"` provider. */
class ManyLightsProvider implements ManyLightsFramePasses {
  constructor(private readonly host: ManyLightsHost) {}

  request(v: CameraView, _index: number): ManyLightsPlan | null {
    const host = this.host;
    host.sweepStale(host.scene.getFrameId());
    if (host.failed) return null;
    const tier = Graphics.tier;
    const eligibleCamera = v.camera.mode === Camera.PERSPECTIVE_CAMERA && !v.overdraw && !v.target;
    const level = manyLightsLevel({ quality: tier.manyLights, antialias: tier.antialias, webgpu: true, eligibleCamera });
    return level ? PLANS[level] : null;
  }

  add(graph: FrameGraph, _scene: Scene, o: FramePassContext & { manyLights: ManyLightsPlan; geometry: Readonly<GeometryHandles> }): FramePassTasks {
    const host = this.host;
    host.ensure(o.manyLights.quality, o.size.width, o.size.height);
    const task = new ManyLightsTask(`manyLights${o.index}`, graph, host, o.camera, o.viewport, o.geometry);
    graph.addTask(task);
    // The geometry targets the pass reads, named as the render passes' reads so the graph keeps them until it has run.
    const g = o.geometry;
    return {
      reads: [g.geometryViewDepthTexture, g.geometryViewNormalTexture, g.geometryReflectivityTexture, g.geometryLinearVelocityTexture],
      update: (view) => task.update(view),
    };
  }
}

const provided = new WeakSet<Scene>();

/**
 * @internal The frame graph, once per scene: registers the scene's `"manyLights"` provider where the engine is WebGPU
 * with compute shaders (elsewhere nothing: the clustered lights, unchanged). Disposed with the scene.
 */
export function provideManyLights(scene: Scene): void {
  if (provided.has(scene)) return;
  const engine = scene.getEngine();
  const device = engine.isWebGPU && engine.getCaps().supportComputeShaders ? ((engine as unknown as WebGpuInternals)._device ?? null) : null;
  if (!device) return;
  provided.add(scene);
  const host = new ManyLightsHost(scene, device);
  const remove = provideFramePasses(scene, "manyLights", new ManyLightsProvider(host));
  scene.onDisposeObservable.addOnce(() => {
    remove();
    host.dispose();
  });
}
