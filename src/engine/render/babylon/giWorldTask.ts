/**
 * Dynamic GI's world lighting in the frame (ADR 0784 §4–§5, §8, T31): one `GlobalIllumination` per scene, over the
 * scene's distance field (`distanceFieldTask.ts`), updated by a frame graph task right after the field's, centred on the
 * first camera. Runs on WebGPU when the tier's `globalIllumination` isn't `off` and the scene's Environment doesn't ask
 * for its bake (`sceneGiRules`); otherwise it holds nothing. While it runs:
 * - the scene's lightmaps are inactive and its `baked` lights live (§8: `lightmapPlugin.ts`' `setLightmapsInactive`);
 * - the lighting rig hands it the lights it lights (`giLightFeed.ts`);
 * - its world-probe clipmaps are the scene's probe volumes (§5: `probeVolumePlugin.ts`' `setProbeVolumeSource`), so
 *   every probe-volume reader reads dynamic light. Each frame it is told the scene's cameras' side planes (the views that
 *   may read those volumes: the main view's fog and blended draws, planar views, probe captures; ADR 0805).
 * The cameras' gathers (`giTask.ts`) read it through `sceneGiInUse`; their textures are `viewTexture`'s (storage
 * `rgba16float` raw textures the materials sample). Counters are read back through frame commands on the upload encoder.
 * Relies on Babylon internals: `_device`, `_uploadEncoder`, `_hardwareTexture`. Internal: not public API.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { RawTexture3D } from "@babylonjs/core/Materials/Textures/rawTexture3D.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { FrameCommands, type GpuEncoder } from "../gpuKernels/commands";
import type { DistanceField } from "../distanceField";
import type { FieldInstanceDesc } from "../distanceField/instances";
import { INSTANCE_SOURCE, NONE } from "../distanceField/layout";
import { createGlobalIllumination, type GiDevice } from "../gi/create";
import type { GiRules } from "../gi/giRules";
import type { GiViewTexture, GlobalIllumination } from "../gi/index";
import { GiLightTable } from "../gi/lights";
import { GI_READER_VIEWS } from "../gi/layout";
import type { ProbeVolumeSource } from "../probeVolume/selection";
import { Graphics } from "../Graphics";
import { sceneDistanceField, sceneDistanceFieldFeed } from "./distanceFieldTask";
import { sceneGiRules, worldIndirectLighting } from "./distanceFieldRules";
import { GiMaterialFeed } from "./giMaterialFeed";
import { setGiLights, type GiSun } from "./giLightFeed";
import { cookieTable } from "./cookieLights";
import { COOKIE_ROW_FLOATS } from "../lights/cookieRows";
import { setLightmapsInactive } from "./lightmapPlugin";
import { setProbeVolumeSource } from "./probeVolumePlugin";
import { OriginFollower } from "../renderOrigin";
import { sceneOrigin } from "./sceneRenderSpace";

interface Internals {
  readonly isWebGPU?: boolean;
  _device?: GiDevice;
  _uploadEncoder: GpuEncoder;
  frameId: number;
}

/** The sun's angular radius' tangent (0.27°): its field shadow rays' cone. */
const SUN_CONE_TAN = 0.0047;

const commandsOf = new WeakMap<AbstractEngine, FrameCommands>();

/** The engine's frame commands for GI's counter readback: on Babylon's upload encoder, which runs before the frame's passes. */
function frameCommands(engine: AbstractEngine, device: GiDevice): FrameCommands {
  let c = commandsOf.get(engine);
  if (!c) {
    c = new FrameCommands(device, {
      encoder: () => (engine as unknown as Internals)._uploadEncoder,
      afterFrame: (done) => void engine.onEndFrameObservable.addOnce(done),
    });
    commandsOf.set(engine, c);
  }
  return c;
}

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Nothing, in a box that holds the clipmaps wherever the eye is (the render origin keeps it within kilometres). */
const EVERYWHERE: FieldInstanceDesc = { source: INSTANCE_SOURCE.NONE, localBox: [-1e6, -1e6, -1e6, 1e6, 1e6, 1e6], coverage: 0, flags: 0, material: NONE };

/** One scene's GI, its feeds and what the frame wants of it. */
class SceneGi {
  gi: GlobalIllumination | null = null;
  /** `gi` and the rules it was made for (`sceneGiInUse`), kept. */
  readonly inUse = { gi: null as unknown as GlobalIllumination, rules: null as unknown as GiRules };
  private rules: GiRules | null = null;
  private field: DistanceField | null = null;
  private materials: GiMaterialFeed | null = null;
  private lights: GiLightTable | null = null;
  private readonly sun: GiSun = { on: false, direction: [0, 1, 0], irradiance: [0, 0, 0], cookieOn: false, cookie: new Float32Array(COOKIE_ROW_FLOATS) };
  private readonly volumes: BaseTexture[] = [];
  private readCounters = false;
  private encodedFrame = -1;
  private cut = true;
  private readonly eye = [0, 0, 0];
  /** The render origin GI's clipmaps are in (ADR 0786 §3.2) and its move this frame. */
  private readonly origin = new OriginFollower();
  private readonly originShift = new Float64Array(3);
  private readonly frame = {
    eye: this.eye as ArrayLike<number>,
    cut: true,
    originShift: null as ArrayLike<number> | null,
    sunDirection: null as ArrayLike<number> | null,
    sunIrradiance: null as ArrayLike<number> | null,
    sunConeTan: SUN_CONE_TAN,
    sunCookie: null as ArrayLike<number> | null,
    readerViews: null as ArrayLike<number> | null,
    cookieAtlas: null as unknown,
    preExposure: 1,
    sky: null as unknown,
    skyIntensity: 1,
    skyRgbd: false,
    skyMip: 0,
    readCounters: false,
    commands: undefined as FrameCommands | undefined,
  };
  /** The cameras' side planes, four a camera, and the views told this frame (a view onto them). */
  private readonly readerPlanes = new Float32Array(GI_READER_VIEWS * 16);
  private readonly readerViews: Float32Array[] = Array.from({ length: GI_READER_VIEWS + 1 }, (_, n) => this.readerPlanes.subarray(0, n * 16));
  private readonly frustum = Array.from({ length: 6 }, () => new Plane(0, 0, 0, 0));
  private skySource: unknown = null;
  private skyView: unknown = null;
  private cookieSource: unknown = null;
  private cookieView: unknown = null;

  /** The rules whose kernels didn't compile on this device: not made again. */
  private refused: GiRules | null = null;

  constructor(private readonly scene: Scene) {}

  /** The frame's wants: the rules (null: no GI) and the field it traces. */
  prepare(rules: GiRules | null, field: DistanceField | null, readCounters: boolean): void {
    const wanted = rules?.world && field && rules !== this.refused ? rules : null;
    if (wanted !== this.rules || field !== this.field || (this.gi?.lost ?? false)) this.rebuild(wanted, field);
    this.readCounters = readCounters;
  }

  /** The frame's update, centred on `camera`: once a frame, after the field's. */
  encode(camera: Camera | null): void {
    const gi = this.gi, feed = sceneDistanceFieldFeed(this.scene);
    if (!gi || !camera || !feed || !this.materials) return;
    const e = this.scene.getEngine() as unknown as Internals;
    if (this.encodedFrame === e.frameId) return;
    this.encodedFrame = e.frameId;
    this.materials.update(feed);
    const p = camera.globalPosition;
    this.eye[0] = p.x;
    this.eye[1] = p.y;
    this.eye[2] = p.z;
    const f = this.frame;
    const o = this.origin;
    f.originShift = o.follow(sceneOrigin(this.scene)) && !this.cut ? this.originShift : null;
    this.originShift[0] = o.dx;
    this.originShift[1] = o.dy;
    this.originShift[2] = o.dz;
    f.cut = this.cut;
    this.cut = false;
    f.sunDirection = this.sun.on ? this.sun.direction : null;
    f.sunIrradiance = this.sun.on ? this.sun.irradiance : null;
    f.sunCookie = this.sun.on && this.sun.cookieOn ? this.sun.cookie! : null;
    this.readCookies();
    f.readerViews = this.readReaderViews();
    f.readCounters = this.readCounters;
    if (this.readCounters && e._device) f.commands ??= frameCommands(this.scene.getEngine(), e._device);
    this.readSky();
    gi.encodeFrame(e._uploadEncoder, f);
  }

  dispose(): void {
    this.rebuild(null, null);
  }

  /** Every camera's four side planes (Babylon's frustum planes 2–5, pointing in); null past `GI_READER_VIEWS` (all seen). */
  private readReaderViews(): Float32Array | null {
    const cameras = this.scene.cameras;
    if (cameras.length > GI_READER_VIEWS) return null;
    const out = this.readerPlanes, planes = this.frustum;
    for (let c = 0; c < cameras.length; c++) {
      Frustum.GetPlanesToRef(cameras[c]!.getTransformationMatrix(), planes);
      for (let j = 0; j < 4; j++) {
        const p = planes[2 + j]!, at = c * 16 + j * 4;
        out[at] = p.normal.x;
        out[at + 1] = p.normal.y;
        out[at + 2] = p.normal.z;
        out[at + 3] = p.d;
      }
    }
    return this.readerViews[cameras.length]!;
  }

  /** The cookie atlas the lights' and the sun's cookie rows point into (ADR 0785 §2.4, T23): its GPU view, or null. */
  private readCookies(): void {
    const internal = cookieTable(this.scene).atlas?.getInternalTexture() as unknown as { _hardwareTexture?: { underlyingResource?: { createView(d?: unknown): unknown } } | null } | null | undefined;
    const gpu = internal?._hardwareTexture?.underlyingResource ?? null;
    if (gpu !== this.cookieSource) {
      this.cookieSource = gpu;
      this.cookieView = gpu ? gpu.createView() : null;
    }
    this.frame.cookieAtlas = this.cookieView;
  }

  /** The scene's environment as the probes' sky: its cube's GPU view, RGBD or not, its intensity, a blurred mip. */
  private readSky(): void {
    const f = this.frame;
    const env = this.scene.environmentTexture;
    const internal = env?.getInternalTexture() as unknown as { _hardwareTexture?: { underlyingResource?: { createView(d: unknown): unknown } } | null; width: number; isCube: boolean } | null | undefined;
    const gpu = internal?.isCube ? internal._hardwareTexture?.underlyingResource : null;
    if (gpu !== this.skySource) {
      this.skySource = gpu ?? null;
      this.skyView = gpu ? gpu.createView({ dimension: "cube" }) : null;
    }
    f.sky = this.skyView;
    f.skyIntensity = this.scene.environmentIntensity;
    f.skyRgbd = env?.isRGBD ?? false;
    // A mip about 8 texels wide: each probe direction covers about 0.2 sr.
    f.skyMip = internal ? Math.max(0, Math.log2(Math.max(1, internal.width)) - 3) : 0;
  }

  private rebuild(rules: GiRules | null, field: DistanceField | null): void {
    this.gi?.dispose();
    this.gi = null;
    this.materials?.dispose();
    this.materials = null;
    for (const t of this.volumes) t.dispose();
    this.volumes.length = 0;
    this.rules = rules;
    this.field = field;
    this.cut = true;
    const engine = this.scene.getEngine() as unknown as Internals;
    const device = engine._device;
    if (!rules || !field || !device) {
      setLightmapsInactive(this.scene, false);
      setProbeVolumeSource(this.scene, null);
      setGiLights(this.scene, null, null);
      return;
    }
    this.gi = createGlobalIllumination(device, { rules, field, remergeField: () => this.remergeField(), volumeTexture: (k, w, h, d) => this.volumeTexture(k, w, h, d), viewTexture: (w, h, label) => this.viewTexture(w, h, label) });
    if (!this.gi) return;
    this.inUse.gi = this.gi;
    this.inUse.rules = rules;
    const gi = this.gi;
    void gi.compiled.then((errors) => {
      if (!errors.length) return;
      // Its kernels don't compile on this device: GI is off for these rules from the next frame (the bake is back, as
      // on a tier without GI), said once. Other rules (another tier) ask again.
      console.warn(`[myco] global illumination is off: ${errors.join("; ")}`);
      if (this.gi === gi) this.refused = rules;
    });
    this.materials = new GiMaterialFeed();
    this.gi.setMaterials(this.materials.table);
    this.lights = new GiLightTable(64, 4096);
    this.gi.setLights(this.lights);
    setGiLights(this.scene, this.lights, this.sun);
    setLightmapsInactive(this.scene, rules.bakedLightingInactive);
    // Without the probe-volume textures (a device that can't make them) the baked volumes stay.
    setProbeVolumeSource(this.scene, this.gi.probeVolumes.volumes.length ? (this.gi.probeVolumes as ProbeVolumeSource<BaseTexture>) : null);
  }

  /**
   * Every brick of the field merged again (`GlobalIlluminationOptions.remergeField`): an instance that merges nothing,
   * with a box over all the clipmaps, put in the field's table and taken out dirties them all, as any instance that
   * comes or goes does its own. The table is read later in the same frame.
   */
  private remergeField(): void {
    const table = sceneDistanceFieldFeed(this.scene)?.table;
    if (table) table.remove(table.add(IDENTITY, EVERYWHERE));
  }

  /** A world-probe clipmap's probe-volume texture: `rgba16float` 3D, written by GI's publish, sampled by the readers. */
  private volumeTexture(k: number, width: number, height: number, depth: number): { gpu: unknown; handle: unknown } | null {
    let t: RawTexture3D;
    try {
      t = this.make3D(width, height, depth);
    } catch {
      return null;
    }
    t.name = `gi:worldProbes${k}`;
    t.wrapU = t.wrapV = t.wrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    this.volumes.push(t);
    const gpu = (t.getInternalTexture() as unknown as { _hardwareTexture?: { underlyingResource?: unknown } | null } | null)?._hardwareTexture?.underlyingResource ?? null;
    return gpu ? { gpu, handle: t } : null;
  }

  /** A view's texture: `rgba16float`, written by GI's kernels (storage), sampled by the materials and the debug draw. */
  private viewTexture(width: number, height: number, label: string): GiViewTexture {
    const t = new RawTexture(null, width, height, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_CREATIONFLAG_STORAGE);
    t.name = label;
    const gpu = (t.getInternalTexture() as unknown as { _hardwareTexture?: { underlyingResource?: { createView(): unknown } } | null } | null)?._hardwareTexture?.underlyingResource;
    if (!gpu) throw new Error("global illumination: Babylon made no GPU texture");
    return { view: gpu.createView(), handle: t, gpu, destroy: () => t.dispose() };
  }

  private make3D(width: number, height: number, depth: number): RawTexture3D {
    return new RawTexture3D(null, width, height, depth, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_CREATIONFLAG_STORAGE);
  }
}

const scenes = new WeakMap<Scene, SceneGi>();

/**
 * The renderer's call once a frame, after the field's (`distanceFieldFrame`): GI runs (made, remade or disposed to
 * match) when the tier wants it on WebGPU and the scene's field runs; `readCounters` while something shows its counters.
 */
export function giWorldFrame(scene: Scene, world: World, readCounters: boolean): void {
  const engine = scene.getEngine() as unknown as Internals;
  const webgpu = engine.isWebGPU === true && !!engine._device;
  const rules = sceneGiRules(Graphics.tier, webgpu, worldIndirectLighting(world));
  let s = scenes.get(scene);
  if (!s) {
    if (!rules.world) return;
    scenes.set(scene, (s = new SceneGi(scene)));
    scene.onDisposeObservable.addOnce(() => {
      scenes.get(scene)?.dispose();
      scenes.delete(scene);
    });
  }
  s.prepare(rules, sceneDistanceField(scene), readCounters);
}

/** The scene's GI for its readers (the gather, the debug views), or null while none runs. */
export function sceneGlobalIllumination(scene: Scene): GlobalIllumination | null {
  return scenes.get(scene)?.gi ?? null;
}

/** The scene's GI and the rules it runs (one kept object), or null while none runs (`giTask.ts`). */
export function sceneGiInUse(scene: Scene): { readonly gi: GlobalIllumination; readonly rules: GiRules } | null {
  const s = scenes.get(scene);
  return s?.gi && !s.gi.lost ? s.inUse : null;
}

/** GI's frame graph task: the world lighting's update, recorded after the field's and before the frame's passes. */
class FrameGraphGiWorldTask extends FrameGraphTask {
  constructor(
    name: string,
    graph: FrameGraph,
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    super(name, graph);
  }

  getClassName(): string {
    return "FrameGraphGiWorldTask";
  }

  record(): void {
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => scenes.get(this.scene)?.encode(this.camera));
    const disabled = this._frameGraph.addPass(this.name + "_disabled", true);
    disabled.setExecuteFunc(() => {});
  }
}

/** Adds GI's task to `graph` (right after the field's), centred on `camera`. */
export function addGiWorldTask(graph: FrameGraph, scene: Scene, camera: Camera): void {
  graph.addTask(new FrameGraphGiWorldTask("giWorld", graph, scene, camera));
}
