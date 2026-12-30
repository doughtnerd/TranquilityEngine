/**
 * Volumetric fog on the Babylon backend (ADR 0675): a lit froxel grid per camera, built only from full-screen fragment
 * passes over 2D textures, so the same passes run on WebGPU and WebGL2.
 *
 * Each camera whose pass plan has the `volumetric` pass (`render/passPlan.ts`) gets, before its render pass:
 * 1. **Media + lighting**: each froxel's extinction from height fog (ADR 0110's density), fog volumes (ADR 0672's),
 *    and fog particle spheres (the `VolumetricMediaSource` port, below), and the light it scatters toward the camera:
 *    albedo × extinction × (sun × Henyey-Greenstein phase × cascaded shadow (on WebGPU with virtual shadow maps, their
 *    coarse level, ADR 0782 §5) × the clouds' shadow map + up to 8 point
 *    and spot lights × phase × attenuation + ambient, from the light probe volumes holding the froxel or the scene's
 *    ambient outside them, ADR 0728). Output: scattering (rgb) and extinction (a), the mean of four points through the
 *    slice.
 * 2. **Temporal blend** (the Fog's `temporal`): each froxel reprojected into the previous frame's grid, `0.9 × history +
 *    0.1 × current`, history outside it rejected; the history is a frame-graph history texture (ping-pong).
 * 3. **Integration** as a parallel prefix scan along the slices: ⌈log₂ Z⌉ passes, the first forming each froxel's
 *    segment with the energy-conserving integral `(S − S·e^(−σd)) / σ`, each composing `(S₁,T₁)∘(S₂,T₂) = (S₁ + T₁·S₂, T₁·T₂)`.
 * and after it:
 * 4. **Apply to opaque**: from the geometry pass's view depth, the integrated atlas at the pixel's froxel composited as
 *    `colour × T + S`; beyond the grid the far slice's value composed with the analytic fog from the grid's end to the
 *    pixel (`mycoAnalyticFog`); the sky takes the far slice.
 * ADR 0771: the grid follows the camera's render size (a froxel column per the tier's `pixels` × `pixels`, as Unreal's
 * `GridPixelSize`, `volumetricLayout`), its slices lie in Unreal's depth distribution (`sliceDepth`), and with the temporal
 * blend each froxel's sample moves within its column every frame (`cellJitter`), so the blend averages the column.
 * Transparent surfaces read the same atlas through the height-fog hook (`heightFog.ts`, `MYCO_VOLUMETRIC_FOG`), and
 * opaque ones skip their own fog meanwhile (pass 4 applies it once).
 *
 * The grid's maths (slices, atlas layout, binning) is `render/volumetricGrid.ts`; the shader maths is KSL
 * (ADR 0250), with the lookup shared with the hook in `fog/froxelLookup.ts` and the fog densities with the analytic fog in
 * `fog/analyticFog.ts`. The frame graph only adds a camera's tasks (`BabylonVolumetricView`) and calls `prepare` each frame;
 * the fog feature (`fog.ts`) sets the World's settings (`setVolumetricFog`); the renderer hands the lighting rig's sun to
 * the frame graph.
 *
 * ## The particle port (`VolumetricMediaSource`)
 *
 * Fog particles (ADR 0675's Volumetric Fog particle output) reach the grid through `addVolumetricMediaSource(scene,
 * source)`, which returns a function that removes the source. With no source registered the grid has no particles.
 * Each frame, for each camera with a grid, every source is asked for:
 * - `spheres(out, camera)`: the live particles of JavaScript-executor systems, pushed into a `SphereList` as world-space
 *   spheres (centre, radius = half the particle's size (its diameter), linear colour, density = the output's density × colour alpha, falloff:
 *   the density is `density · (1 − (r/R)²)^falloff`). The module bins them into the grid's 8 × 8-froxel screen tiles (the
 *   `FRAME_SPHERES` nearest, ≤ `TILE_SPHERES` a tile; `binSpheres`) and uploads them; pass 1 loops over its tile's list.
 * - `gpuSystems(out, camera)` (optional): GPU-executor systems, at most `VOLUMETRIC_GPU_SYSTEMS` per frame (the first
 *   ones pushed), each a *sphere texture* the source keeps up to date: RGBA float, `width` texels wide (≥ `slots`), three
 *   rows; slot s is texel column s: row 0 (x, y, z, radius) world space, row 1 (r, g, b, density) linear, row 2
 *   (falloff, 0, 0, 0); a dead slot has radius 0. At most `VOLUMETRIC_GPU_SLOTS` (256) slots are read; `center` and
 *   `radius` bound the system, and froxels outside skip it. (The kernel's own state layout is ADR 0670's to change, so
 *   the port fixes this small layout instead; a source fills it with a copy pass from its state.)
 * Particle density, like the fog's, is extinction per metre; colour tints the Fog's albedo.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.computeShader.js";
import { ComputeShader } from "@babylonjs/core/Compute/computeShader.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { FrameGraphCopyToTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/copyToTextureTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { RawTexture3D } from "@babylonjs/core/Materials/Textures/rawTexture3D.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { VolumetricLayout } from "../passPlan";
import type { VsmFroxels } from "../vsm/index";
import {
  DEPTH_DISTRIBUTION_SCALE,
  SphereList,
  TILE_FROXELS,
  TILE_TEXELS,
  binSpheres,
  cellJitter,
  froxelAtlas,
  froxelGridFor,
  froxelViewGrid,
  matrixRows,
  projectionTerms,
  scanPasses,
  sliceRange,
  slicePoints,
  sphereBins,
  tileCounts,
  SPHERE_TEXTURE,
  type FroxelAtlas,
  type FroxelGrid,
  type FroxelCamera,
  type FroxelQuality,
  type SphereBins,
} from "../volumetricGrid";
import { cloudShadowOf } from "./cloudShadowMaterial";
import { COOKIE_ROW_FLOATS } from "./cookieLights";
import { ambientRadiance } from "./fogLight";
import { sceneProbeVolumes } from "./probeVolumePlugin";
import { PROBE_VOLUME_VEC4S, PROBE_VOLUMES_PER_VIEW } from "../probeVolume/selection";
import { FROXEL_ATLAS } from "../fog/froxelLookup";
import { ViewportScale } from "./viewportScale";
import { FOG_GRAPH_VOLUME_VEC4S, VOLUMETRIC_COOKIE_ATLAS, VOLUMETRIC_COOKIES, VOLUMETRIC_LIGHT_MAX, VOLUMETRIC_LIGHT_VEC4S, VOLUMETRIC_PROBE_SAMPLERS } from "../fog/froxelMedia";
import { MEDIA_DEFINES } from "../fog/analyticFog";
import { VOLUMETRIC_GPU_SAMPLERS, VOLUMETRIC_INTEGRATE_WGSL } from "../fog/froxelShaders";
import { VOLUMETRIC_GPU_SLOTS, VOLUMETRIC_GPU_SYSTEMS, gpuCellsSize } from "../volumetricGrid";
import { VOLUMETRIC_PASSES, mediaPass, type PassShader } from "./froxelPasses";
import type { FogMedia } from "./fogMedia";
import type { VolumetricSampling } from "../components";
import { FOG_VOLUME_MAX } from "../fogVolumes";
import { VOLUMETRIC_VIEW_FLOATS } from "../fog/froxelLookup";
import { bindFogMedia, setVolumetricFogOn, setVolumetricView } from "./heightFog";
import { VSM_RECEIVER_BINDINGS } from "../vsm/receiver";
import { virtualShadowMaterialState } from "./virtualShadowMaterial";
import type { ManyLightsVolume, ManyLightsVolumeGrid } from "../manyLights/index";
import { setManyLightsFroxels } from "./manyLightsMaterial";
import { encodeManyLightsVolume, manyLightsSamplesVolume } from "./manyLightsTask";
import { OriginFollower } from "../renderOrigin";
import { sceneOrigin } from "./sceneRenderSpace";

// --- settings and the particle port ------------------------------------------------------------------------------

/** @internal The World's volumetric fog this frame (the fog feature sets it; colours linear). */
export interface VolumetricFogSettings {
  /** The tier's froxels (ADR 0771): each camera's grid is as many as its render size makes (`froxelGridFor`). */
  froxels: FroxelQuality;
  /** How far the grid reaches, metres of view depth. */
  distance: number;
  albedo: [number, number, number];
  /** Henyey-Greenstein g, −0.9 to 0.9. */
  anisotropy: number;
  /** Share of the ambient light scattered, 0 to 1. */
  ambient: number;
  temporal: boolean;
  /** How froxels read the media within their slice (the Fog's `volumetricSampling`, ADR 0677). */
  sampling: VolumetricSampling;
  /** The sun's `volumetricIntensity`. */
  sunScale: number;
  /** Point and spot lights packed (`VOLUMETRIC_LIGHT_VEC4S` vec4s each; a point light has cos outer −2), and how many. */
  lights: Float32Array;
  lightCount: number;
  /**
   * ADR 0785 §2.4: each of `lights`' cookie, in the same order, `COOKIE_ROW_VEC4S` vec4s a light (`writeCookieRow`, kind 0
   * without one), and the atlas they index. Absent: no cookies.
   */
  cookies?: Float32Array;
  cookieAtlas?: BaseTexture | null;
  /** The fog graphs making the medium (ADR 0676) and their property values. */
  media: FogMedia;
  /** Seconds the fog graphs read as Time. */
  time: number;
  /** The Fog's graph values `s0`…`s3` (16 floats; ADR 0676's layout). */
  fog: Float32Array;
  /** Fog volumes for the graphs, `FOG_GRAPH_VOLUME_VEC4S` vec4s each (`fog/froxelMedia.ts`), and how many. */
  volumes: Float32Array;
  volumeCount: number;
}

/** A settings object's fog-graph fields at rest (no Fog values, no volumes), for the fog feature to fill. */
export function emptyFogGraphValues(): { time: number; fog: Float32Array; volumes: Float32Array; volumeCount: number } {
  return { time: 0, fog: new Float32Array(16), volumes: new Float32Array(FOG_VOLUME_MAX * FOG_GRAPH_VOLUME_VEC4S * 4), volumeCount: 0 };
}

/** A GPU-executor system's spheres for pass 1 (see the module's port notes). */
export interface VolumetricGpuSystem {
  /** RGBA float, `width` texels wide, three rows: (x, y, z, radius), (r, g, b, density), (falloff, 0, 0, 0) per slot. */
  texture: ThinTexture;
  width: number;
  /** Slots to read (at most `VOLUMETRIC_GPU_SLOTS`). */
  slots: number;
  /** A sphere bounding every particle (world space). */
  center: ArrayLike<number>;
  radius: number;
}

/** The port fog particles feed the grid through (see the module's notes). */
export interface VolumetricMediaSource {
  /** Push this frame's CPU spheres (JavaScript-executor systems) for `camera`. */
  spheres(out: SphereList, camera: TargetCamera): void;
  /** Push this frame's GPU-executor systems for `camera` (the first `VOLUMETRIC_GPU_SYSTEMS` are read). */
  gpuSystems?(out: VolumetricGpuSystem[], camera: TargetCamera): void;
}

const settingsByScene = new WeakMap<Scene, VolumetricFogSettings>();
const sourcesByScene = new WeakMap<Scene, Set<VolumetricMediaSource>>();

/**
 * @internal Set the scene's volumetric fog for this frame, or null when it's off (no volumetric Fog, the tier's
 * `volumetricFog` off, or no frame graph to run it). Turning it on or off recompiles lit materials once (`heightFog.ts`).
 */
export function setVolumetricFog(scene: Scene, settings: VolumetricFogSettings | null): void {
  if (settings) settingsByScene.set(scene, settings);
  else settingsByScene.delete(scene);
  setVolumetricFogOn(scene, !!settings);
}

/** The scene's volumetric fog this frame, or null. */
export function volumetricFogSettings(scene: Scene): VolumetricFogSettings | null {
  return settingsByScene.get(scene) ?? null;
}

/**
 * Feed fog particles to the scene's volumetric fog (the particle port). Returns a function that removes the source.
 * Sources are asked each frame per camera with a grid; none registered, the grid has no particles.
 */
export function addVolumetricMediaSource(scene: Scene, source: VolumetricMediaSource): () => void {
  let set = sourcesByScene.get(scene);
  if (!set) sourcesByScene.set(scene, (set = new Set()));
  set.add(source);
  return () => void sourcesByScene.get(scene)?.delete(source);
}

/**
 * @internal The lighting rig's sun as volumetric fog reads it: toward the sun (unit), linear colour × intensity (without
 * the clouds' shadow: the media pass reads their shadow map per froxel, ADR 0728), its Babylon light.
 */
export interface VolumetricSun {
  readonly direction: readonly number[];
  readonly color: readonly number[];
  readonly light: unknown;
}

/**
 * @internal The volumetric layout a camera `size` render pixels big gets this frame (null: none): its grid (ADR 0771: the
 * tier's froxels over that size, its textures within `maxTexture` texels a side), temporal, and how the sun's shadow is
 * read (its shadow request among `shadows`: cascades, a plain map; else its virtual shadow maps' coarse level when the
 * scene's virtual shadows are this sun's (ADR 0782 §5, WebGPU); or none). A new size is a new grid, so a new layout:
 * the frame graph rebuilds and the history starts again. `size` is the largest the camera draws at (its allocated
 * internal size): the grid the textures are sized for. A frame drawn smaller (dynamic resolution) has a smaller grid
 * within it, with no rebuild (`BabylonVolumetricView.prepare`, ADR 0821 gap 34).
 */
export function volumetricLayout(scene: Scene, shadows: readonly { light: unknown; cascaded: boolean }[], sun: VolumetricSun | null, size: { width: number; height: number }, maxTexture?: number): VolumetricLayout | null {
  const s = settingsByScene.get(scene);
  if (!s) return null;
  const request = sun?.light ? shadows.find((r) => r.light === sun.light) : undefined;
  const virtual = !request && !!sun?.light && virtualShadowMaterialState(scene)?.sun === sun.light;
  return { grid: froxelGridFor(size, s.froxels, maxTexture), temporal: s.temporal, shadow: request ? (request.cascaded ? "cascades" : "map") : virtual ? "virtual" : "none", media: s.media.key };
}

/** Put a pass's shader in Babylon's shader store, in both languages (once per name). */
function registerPass(pass: PassShader): void {
  if (ShaderStore.ShadersStore[`${pass.name}PixelShader`] && ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`]) return;
  ShaderStore.ShadersStore[`${pass.name}PixelShader`] = `varying vec2 vUV;\n${pass.glsl ?? ""}${pass.source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${pass.entry}(vUV);\n}\n`;
  ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`] = `varying vUV: vec2f;\n${pass.wgsl ?? ""}${pass.source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${pass.entry}(input.vUV);\n}\n`;
}
for (const pass of Object.values(VOLUMETRIC_PASSES)) registerPass(pass);

/** The many-lights froxel volume's sampler in the media pass (ADR 0783 T28, under `VOL_MANY_LIGHTS`). */
const MANY_LIGHTS_VOLUME = "mycoVolManyLightsVolume";

function passEffect(scene: Scene, pass: PassShader, defines = ""): EffectWrapper {
  const engine = scene.getEngine();
  return new EffectWrapper({
    engine,
    name: pass.name,
    fragmentShader: pass.name,
    useShaderStore: true,
    useAsPostProcess: true,
    allowEmptySourceTexture: true,
    shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    uniforms: [...pass.uniforms],
    samplers: [
      ...pass.samplers,
      ...(defines.includes("VOL_SUN_CSM") || defines.includes("VOL_SUN_MAP") ? ["volShadow"] : []),
      ...(defines.includes("VOL_SUN_VSM") ? [VSM_RECEIVER_BINDINGS.staticPool, VSM_RECEIVER_BINDINGS.compositePool] : []),
      ...(defines.includes("VOL_MANY_LIGHTS") ? [MANY_LIGHTS_VOLUME] : pass.uniforms.includes(VOLUMETRIC_COOKIES) ? [VOLUMETRIC_COOKIE_ATLAS] : []),
    ],
    defines: defines + (pass.defines ?? ""),
  });
}

// --- a camera's tasks ---------------------------------------------------------------------------------------------

const scratchInverse = new Matrix();

/** What each pass reads this frame: the camera, the previous camera, the media, the lights (packed by `prepare`). */
interface FrameValues {
  lookup: Float32Array;
  prev: Float32Array;
  prevValid: boolean;
  inverse: Float32Array;
  albedo: Float32Array;
  /** The scene's ambient radiance × the Fog's `ambient` (rgb) and that share (w). */
  ambient: Float32Array;
  /** The light probe volumes the ambient reads (ADR 0728): how many (x), their vec4s, their textures. */
  probeInfo: Float32Array;
  probes: Float32Array;
  probeTextures: (BaseTexture | null)[];
  /** The clouds' shadow map on the sun (ADR 0728): centre x, z, 1 / extent, at the camera; sun.x / sun.y, sun.z / sun.y, on. */
  cloudMap: Float32Array;
  cloudSun: Float32Array;
  cloudTexture: BaseTexture | null;
  sun: Float32Array;
  sunDir: Float32Array;
  cascades: Float32Array;
  shadowInfo: Float32Array;
  lightInfo: Float32Array;
  lights: Float32Array;
  gpuInfo: Float32Array;
  gpu: (ThinTexture | null)[];
  skyDepth: number;
  /** Where froxels read the media in their slice this frame (`slicePoints`, ADR 0677). */
  sampling: Float32Array;
  /** Where froxels read the media in their column this frame (`cellJitter`, ADR 0771). */
  jitter: Float32Array;
}

/**
 * @internal One camera's volumetric fog in one frame graph (ADR 0675): its atlases, the task running passes 1–3 before
 * the render pass, the apply task after it, and each frame's values. Made by the frame graph for each camera whose plan
 * has the `volumetric` pass; freed with the graph.
 */
export class BabylonVolumetricView {
  /** The atlas of `layout.grid`: the size the atlas textures are allocated at. */
  readonly atlas: FroxelAtlas;
  /**
   * ADR 0821 gap 34: this frame's grid (`prepare`), within `layout.grid` (the one the textures are sized for, as
   * Unreal's view grid within its resource grid): the froxels the size the camera draws at this frame makes, so every
   * pass costs what that size asks. Its froxels are laid out from each texture's first texel.
   */
  private readonly viewGrid: [number, number, number];
  /** The GPU cell texture's allocated size (`layout.grid`'s). */
  private readonly cellsSize: { width: number; height: number };
  /** The share of the atlases this frame's grid covers, from their first texel: the sub-rectangle the passes draw. */
  readonly atlasRegion: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };
  /** The same of the GPU cell texture. */
  readonly cellsRegion: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };
  /** The integrated atlas the render pass's transparent materials and the apply pass read. */
  readonly integrated: FrameGraphTextureHandle;
  /** ADR 0792: the storage texture behind `integrated` on WebGPU (the compute integration writes it); null with the scan. */
  private readonly integratedTexture: RawTexture | null = null;
  readonly task: FrameGraphTask;
  private readonly values: FrameValues;
  private readonly spheres = new SphereList();
  private readonly bins: SphereBins;
  private readonly sphereTexture: RawTexture;
  private readonly tileTexture: RawTexture;
  private readonly placeholder: RawTexture;
  /** What an empty probe volume slot binds: the pass declares every slot's 3D texture always (made at the first draw). */
  private placeholder3D: RawTexture3D | null = null;
  private readonly gpuSystems: VolumetricGpuSystem[] = [];
  private uploadedSpheres = -1;
  private wrapped: ThinTexture | null = null;
  private frames = 0;
  private disposed = false;
  private readonly froxelCamera: { view: Float32Array; proj: Float32Array; proj2: Float32Array; start: number; end: number };

  constructor(
    private readonly graph: FrameGraph,
    private readonly scene: Scene,
    readonly camera: TargetCamera,
    readonly index: number,
    readonly layout: VolumetricLayout,
    /** The sun's shadow task (cascaded or plain), when `layout.shadow` isn't "none". */
    private readonly shadowTask: (FrameGraphTask & { outputTexture: FrameGraphTextureHandle }) | null,
  ) {
    this.atlas = froxelAtlas(layout.grid);
    this.viewGrid = [layout.grid[0], layout.grid[1], layout.grid[2]];
    this.cellsSize = gpuCellsSize(layout.grid);
    const [tilesX, tilesY] = tileCounts(layout.grid);
    this.values = {
      lookup: new Float32Array(VOLUMETRIC_VIEW_FLOATS),
      prev: new Float32Array(VOLUMETRIC_VIEW_FLOATS),
      prevValid: false,
      inverse: new Float32Array(12),
      albedo: new Float32Array(4),
      ambient: new Float32Array(4),
      probeInfo: new Float32Array(4),
      probes: new Float32Array(PROBE_VOLUMES_PER_VIEW * PROBE_VOLUME_VEC4S * 4),
      probeTextures: Array.from({ length: PROBE_VOLUMES_PER_VIEW }, () => null),
      cloudMap: new Float32Array(4),
      cloudSun: new Float32Array(4),
      cloudTexture: null,
      sun: new Float32Array(4),
      sunDir: new Float32Array(4),
      cascades: new Float32Array(64),
      shadowInfo: new Float32Array(4),
      lightInfo: new Float32Array([0, tilesX, tilesX * tilesY, 0]),
      lights: new Float32Array(VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S * 4),
      gpuInfo: new Float32Array(VOLUMETRIC_GPU_SYSTEMS * 8),
      gpu: [],
      skyDepth: 1e30,
      sampling: new Float32Array(4),
      jitter: new Float32Array(2),
    };
    this.froxelCamera = { view: this.values.lookup.subarray(8, 20), proj: this.values.lookup.subarray(20, 24), proj2: this.values.lookup.subarray(24, 28), start: 0.1, end: 1 };
    this.bins = sphereBins(layout.grid);
    const float = (data: Float32Array, w: number, h: number, name: string) => {
      const t = RawTexture.CreateRGBATexture(data, w, h, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      t.name = name;
      t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
      return t;
    };
    this.sphereTexture = float(this.bins.spheres, SPHERE_TEXTURE.width, SPHERE_TEXTURE.height, `myco.volumetricSpheres${index}`);
    this.tileTexture = float(this.bins.tiles, TILE_TEXELS, tilesX * tilesY, `myco.volumetricTiles${index}`);
    this.placeholder = float(new Float32Array(4), 1, 1, `myco.volumetricNone${index}`);

    const tm = graph.textureManager;
    const atlas = (name: string, history = false): FrameGraphTextureHandle =>
      tm.createRenderTargetTexture(`${name}${index}`, {
        size: { width: this.atlas.width, height: this.atlas.height },
        sizeIsPercentage: false,
        isHistoryTexture: history,
        options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`${name}${index}`] },
      });
    const cells = tm.createRenderTargetTexture(`volumetricCells${index}`, {
      size: this.cellsSize,
      sizeIsPercentage: false,
      options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`volumetricCells${index}`] },
    });
    const lit = atlas("volumetricLit");
    const temporal = layout.temporal ? atlas("volumetricHistory", true) : null;
    // ADR 0792: on WebGPU one compute dispatch integrates each column into a storage atlas the view owns; else the scan.
    const engine = scene.getEngine();
    if (engine.isWebGPU && engine.getCaps().supportComputeShaders) {
      const t = new RawTexture(null, this.atlas.width, this.atlas.height, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_CREATIONFLAG_STORAGE);
      t.name = `myco.volumetricIntegrated${index}`;
      t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
      this.integratedTexture = t;
      this.integrated = tm.importTexture(`volumetricIntegrated${index}`, t.getInternalTexture()!);
      this.task = new VolumetricFogTask(`volumetric${index}`, graph, this, { cells, lit, temporal, scan: [], passes: 0, integrate: t });
      return;
    }
    const scan = [atlas("volumetricScanA"), atlas("volumetricScanB")];
    const passes = scanPasses(layout.grid[2]);
    this.integrated = scan[(passes - 1) % 2]!;
    this.task = new VolumetricFogTask(`volumetric${index}`, graph, this, { cells, lit, temporal, scan, passes, integrate: null });
  }

  /** This frame's grid (ADR 0821 gap 34): `layout.grid`, or the smaller one of a frame drawn below its largest size. */
  get grid(): FroxelGrid {
    return this.viewGrid;
  }

  /** The values passes read this frame (the tasks bind them). */
  get frame(): Readonly<FrameValues> {
    return this.values;
  }

  /** The sun's shadow task, when the layout reads one. */
  get sunShadow(): (FrameGraphTask & { outputTexture: FrameGraphTextureHandle }) | null {
    return this.shadowTask;
  }

  /** The textures pass 1 reads for particles. */
  get particleTextures(): { spheres: RawTexture; tiles: RawTexture; none: RawTexture } {
    return { spheres: this.sphereTexture, tiles: this.tileTexture, none: this.placeholder };
  }

  /** What an empty probe volume slot binds (ADR 0728), made when a pass first draws. */
  get noProbeVolume(): RawTexture3D {
    if (!this.placeholder3D) {
      this.placeholder3D = new RawTexture3D(new Uint8Array(4), 1, 1, 1, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
      this.placeholder3D.name = `myco.volumetricNoProbes${this.index}`;
    }
    return this.placeholder3D;
  }

  /**
   * Add the apply-to-opaque pass (pass 4) between the camera's opaque and transparent draws: `color` (the opaque scene,
   * `size` texels, the camera's) is copied, then drawn back fogged from `depth` (the geometry pass's view depth), so what
   * draws after it into `color` (transparent surfaces and particles, which fog themselves) isn't fogged twice.
   *
   * ADR 0762: given `source`, a texture of its own holding the opaque scene as later passes left it (lit by screen-space
   * GI and reflections), that is what is fogged into `color`, with no copy. The pass draws only in frames `complete`
   * says every pass before it drew: one skipped while its pipeline compiled (ADR 0698 §5) left its target as it was, and
   * written back into `color` that showed an old frame under the new transparent surfaces.
   *
   * ADR 0780 §2.2: with `viewport` (the camera's internal viewport, `size` then its allocated size) the pass draws and
   * reads the sub-rectangle it covers each frame; without it, the whole of `color`.
   */
  addApply(color: FrameGraphTextureHandle, depth: FrameGraphTextureHandle, size: { width: number; height: number }, source: FrameGraphTextureHandle = color, complete: () => boolean = () => true, viewport?: ViewportScale): void {
    const view = viewport ?? new ViewportScale();
    if (!viewport) view.configure(size.width, size.height, 1);
    if (source !== color) {
      this.graph.addTask(new VolumetricApplyTask(`volumetricApply${this.index}`, this.graph, this, source, depth, color, complete, view));
      return;
    }
    const copy = new FrameGraphCopyToTextureTask(`volumetricOpaque${this.index}`, this.graph);
    copy.sourceTexture = color;
    copy.targetTexture = this.graph.textureManager.createRenderTargetTexture(`volumetricOpaque${this.index}`, {
      size,
      sizeIsPercentage: false,
      options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`volumetricOpaque${this.index}`] },
    });
    this.graph.addTask(copy);
    this.graph.addTask(new VolumetricApplyTask(`volumetricApply${this.index}`, this.graph, this, copy.outputTexture, depth, color, complete, view));
  }

  /**
   * Each frame before the graph runs: pack the camera (and keep last frame's for the reprojection), the
   * World's settings, the ambient light and the sun; gather, bin and upload the particles; and publish the camera's
   * lookup for transparent materials.
   */
  /** The grid as the many-lights froxel volume takes it (ADR 0783 T28; one object, filled in place by `prepare`). */
  /** The render origin last frame's view rows are in (ADR 0786 §3.2). */
  private readonly origin = new OriginFollower();
  readonly manyLightsGrid: { -readonly [K in keyof ManyLightsVolumeGrid]: ManyLightsVolumeGrid[K] } = { columns: 0, rows: 0, slices: 0, start: 0, end: 0, anisotropy: 0, frame: 0 };
  /** ADR 0812: the grid as the virtual shadow maps' froxel marking takes it (one object, filled in place by `prepare`). */
  private readonly froxelMarking: { -readonly [K in keyof VsmFroxels]: VsmFroxels[K] } = { columns: 0, rows: 0, slices: 0, start: 0, end: 0, distribution: DEPTH_DISTRIBUTION_SCALE };

  /**
   * ADR 0812: the grid whose froxels mark the sun's virtual shadow pages, when the media pass reads the sun's shadow
   * there (`layout.shadow` "virtual", and a sun the fog scatters: without one, or with `sunScale` 0 or a black sun, the
   * media pass reads no shadow, and marking would have pages allocated and drawn for nothing), else null. The view's
   * virtual-shadow task reads it as it marks (it runs before this view's passes, after `prepare`; the grid changes with
   * the layout and with the size the frame draws at, and its range with the camera's).
   */
  get vsmFroxels(): VsmFroxels | null {
    return this.layout.shadow === "virtual" && this.sunLit && !this.disposed ? this.froxelMarking : null;
  }
  /** Whether the sun `prepare` last took lights the fog (its colour times `sunScale` isn't black). */
  private sunLit = false;

  /**
   * This frame's values. `cut` (ADR 0821: another camera draws the view, `CameraView.cut`) leaves the temporal blend
   * out for the frame, as on the first one: the history is another shot's fog. `size` is what the camera draws at this
   * frame (its internal viewport, ADR 0780 §2.3); the grid follows it (ADR 0821 gap 34), and without one is the
   * layout's. The history is read where last frame's grid laid it, so a change of size keeps it.
   */
  prepare(sun: VolumetricSun | null, cut = false, size?: { readonly width: number; readonly height: number }): void {
    const settings = settingsByScene.get(this.scene);
    if (!settings || this.disposed) return;
    const v = this.values;
    const cam = this.camera;
    const resource = this.layout.grid;
    if (size) froxelViewGrid(resource, size, settings.froxels, this.viewGrid);
    else {
      this.viewGrid[0] = resource[0];
      this.viewGrid[1] = resource[1];
    }
    const gx = this.viewGrid[0], gy = this.viewGrid[1], gz = this.viewGrid[2];
    // The sub-rectangles this frame's grid covers: of the atlases (their tiles are the grid's size), and of the cell
    // texture and the sphere tile list (a row of tiles is as long as the grid has tiles across).
    const tilesX = Math.ceil(gx / TILE_FROXELS), tilesY = Math.ceil(gy / TILE_FROXELS);
    const allX = Math.ceil(resource[0] / TILE_FROXELS), allY = Math.ceil(resource[1] / TILE_FROXELS);
    this.atlasRegion.width = regionShare(gx * this.atlas.tilesX, this.atlas.width);
    this.atlasRegion.height = regionShare(gy * this.atlas.tilesY, this.atlas.height);
    this.cellsRegion.width = regionShare((this.cellsSize.width / allX) * tilesX, this.cellsSize.width);
    this.cellsRegion.height = regionShare((this.cellsSize.height / allY) * tilesY, this.cellsSize.height);
    v.lightInfo[1] = tilesX;
    v.prev.set(v.lookup);
    v.prevValid = this.layout.temporal && this.frames > 0 && !cut;
    // ADR 0786 §3.2: on a rebase, last frame's view rows take this frame's render space (view × translate(move)).
    const o = this.origin;
    if (o.follow(sceneOrigin(this.scene))) {
      const P = v.prev;
      for (let r = 0; r < 3; r++) P[8 + r * 4 + 3] = P[8 + r * 4 + 3]! + P[8 + r * 4]! * o.dx + P[8 + r * 4 + 1]! * o.dy + P[8 + r * 4 + 2]! * o.dz;
    }
    const view = cam.getViewMatrix();
    const proj = cam.getProjectionMatrix();
    const { start, end } = sliceRange(cam.minZ, cam.maxZ, settings.distance);
    const L = v.lookup;
    L[0] = 1;
    L[1] = gz;
    L[2] = start;
    L[3] = end;
    L[4] = gx;
    L[5] = gy;
    L[6] = this.atlas.tilesX;
    L[7] = this.atlas.tilesY;
    L[28] = this.atlas.width;
    L[29] = this.atlas.height;
    L[30] = this.cellsSize.width;
    L[31] = this.cellsSize.height;
    matrixRows(view.m, L, 8);
    projectionTerms(proj.m, L, L, 20, 24);
    view.invertToRef(scratchInverse);
    matrixRows(scratchInverse.m, v.inverse, 0);
    this.froxelCamera.start = start;
    this.froxelCamera.end = end;
    const fm = this.froxelMarking;
    fm.columns = gx;
    fm.rows = gy;
    fm.slices = gz;
    if (fm.start !== start) fm.start = start; // fractions stored only when changed (W1-A)
    if (fm.end !== end) fm.end = end;
    slicePoints(settings.sampling, this.layout.temporal, this.frames, v.sampling);
    cellJitter(this.frames, this.layout.temporal, v.jitter);
    v.skyDepth = cam.maxZ > 0 ? cam.maxZ * 0.999 : 1e30;
    v.albedo.set([settings.albedo[0], settings.albedo[1], settings.albedo[2], Math.min(0.9, Math.max(-0.9, settings.anisotropy))]);
    // ADR 0783 T28: the grid as the many-lights froxel volume takes it (fractions stored only when changed, W1-A).
    const g = this.manyLightsGrid;
    g.columns = gx;
    g.rows = gy;
    g.slices = gz;
    if (g.start !== start) g.start = start;
    if (g.end !== end) g.end = end;
    if (g.anisotropy !== v.albedo[3]) g.anisotropy = v.albedo[3]!;
    g.frame = this.frames;
    ambientRadiance(this.scene, v.ambient);
    const k = Math.min(1, Math.max(0, settings.ambient));
    v.ambient[0]! *= k;
    v.ambient[1]! *= k;
    v.ambient[2]! *= k;
    v.ambient[3] = k;
    this.prepareProbes();
    const scale = Math.max(0, settings.sunScale);
    if (sun && scale > 0) {
      v.sun.set([sun.color[0]! * scale, sun.color[1]! * scale, sun.color[2]! * scale, 0]);
      v.sunDir.set([sun.direction[0]!, sun.direction[1]!, sun.direction[2]!, 0]);
    } else v.sun.fill(0);
    this.sunLit = v.sun[0]! > 0 || v.sun[1]! > 0 || v.sun[2]! > 0;
    this.prepareCloudShadow(sun);
    v.lights.set(settings.lights.subarray(0, v.lights.length));
    v.lightInfo[0] = Math.min(VOLUMETRIC_LIGHT_MAX, settings.lightCount);
    this.gatherParticles();
    // The lookup for transparent materials: the integrated atlas, wrapped again whenever the graph allocates it anew (a
    // tier switch or a resize rebuilds the graph's textures, and a wrapper of the old one binds a disposed texture).
    const internal = this.graph.textureManager.getTextureFromHandle(this.integrated);
    if (internal && this.wrapped?.getInternalTexture() !== internal) {
      this.wrapped = new ThinTexture(internal);
      this.wrapped.wrapU = this.wrapped.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    }
    if (internal && this.wrapped) setVolumetricView(this.scene, cam, { texture: this.wrapped, data: L });
    else setVolumetricView(this.scene, cam, null);
    this.frames++;
  }

  /**
   * The scene's light probe volumes, as its PBR materials sample them this frame (ADR 0728): the leading ones whose
   * textures are ready (an unready texture binds nothing, so the count stops before it).
   */
  private prepareProbes(): void {
    const v = this.values;
    const pv = sceneProbeVolumes(this.scene);
    let n = 0;
    if (pv) {
      while (n < pv.count && pv.textures[n]?.isReady()) n++;
      v.probes.set(pv.data.subarray(0, v.probes.length));
    }
    for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) v.probeTextures[i] = i < n ? pv!.textures[i]! : null;
    v.probeInfo[0] = n;
  }

  /** The clouds' shadow map on the sun, read per froxel (ADR 0728): none when the fog's sun isn't the cloud-shadowed one. */
  private prepareCloudShadow(sun: VolumetricSun | null): void {
    const v = this.values;
    const cloud = sun ? cloudShadowOf(this.scene, sun.light) : null;
    if (!cloud) {
      v.cloudSun.fill(0);
      v.cloudTexture = null;
      return;
    }
    const { map, sun: toward } = cloud;
    const sy = Math.max(toward[1]!, 0.02); // as the materials' plugin
    v.cloudMap.set([map.x, map.z, 1 / map.extent, map.atCamera]);
    v.cloudSun.set([toward[0]! / sy, toward[2]! / sy, 1, 0]);
    v.cloudTexture = map.texture;
  }

  /** Ask the particle sources for this frame's spheres and GPU systems; bin and upload the spheres when they changed. */
  private gatherParticles(): void {
    const list = this.spheres;
    list.clear();
    const systems = this.gpuSystems;
    systems.length = 0;
    for (const source of sourcesByScene.get(this.scene) ?? []) {
      source.spheres(list, this.camera);
      source.gpuSystems?.(systems, this.camera);
    }
    const kept = binSpheres(list, this.froxelCamera as FroxelCamera, this.viewGrid, this.bins);
    if (kept > 0 || this.uploadedSpheres !== 0) {
      this.sphereTexture.update(this.bins.spheres);
      this.tileTexture.update(this.bins.tiles);
      this.uploadedSpheres = kept;
    }
    const v = this.values;
    v.gpu.length = 0;
    v.gpuInfo.fill(0);
    for (const sys of systems) {
      if (v.gpu.length >= VOLUMETRIC_GPU_SYSTEMS) break;
      if (!(sys.slots > 0) || !(sys.width > 0)) continue;
      const o = v.gpu.length * 8;
      v.gpuInfo.set([sys.center[0]!, sys.center[1]!, sys.center[2]!, Math.max(0, sys.radius), Math.min(VOLUMETRIC_GPU_SLOTS, sys.slots), sys.width, 0, 0], o);
      v.gpu.push(sys.texture);
    }
    v.lightInfo[3] = v.gpu.length;
  }

  /** Free what it made, and take the camera's lookup back (transparent materials fall back to analytic fog). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sphereTexture.dispose();
    this.tileTexture.dispose();
    this.placeholder.dispose();
    this.placeholder3D?.dispose();
    this.integratedTexture?.dispose();
    setVolumetricView(this.scene, this.camera, null);
  }
}

/**
 * ADR 0785 §2.4: the fog lights' cookies, where the media pass's shader declares the table and the atlas (the froxel read
 * itself is `fog/froxelMedia.ts`'s, T22: it reads light i's row at `VOLUMETRIC_COOKIES[i × COOKIE_ROW_VEC4S + k]` with
 * `COOKIE_LOOKUP`, kind 0 none). A shader without them is left alone.
 */
function bindCookies(effect: Effect, fs: VolumetricFogSettings | undefined, none: BaseTexture): void {
  if (!effect.getUniformNames().includes(VOLUMETRIC_COOKIES)) return;
  const cookies = fs?.cookies;
  if (cookies) effect.setFloatArray4(VOLUMETRIC_COOKIES, cookies);
  else effect.setFloatArray4(VOLUMETRIC_COOKIES, NO_COOKIES);
  if (effect.getSamplers().includes(VOLUMETRIC_COOKIE_ATLAS)) effect.setTexture(VOLUMETRIC_COOKIE_ATLAS, fs?.cookieAtlas ?? none);
}

/** Every fog light without a cookie (kind 0). */
const NO_COOKIES = new Float32Array(VOLUMETRIC_LIGHT_MAX * COOKIE_ROW_FLOATS);

/**
 * The share of a texture `allocated` texels long that its first `texels` are, as a relative viewport: half a texel over
 * when it's a part, since Babylon floors a viewport's pixels and the share times the size may fall just below a whole.
 */
function regionShare(texels: number, allocated: number): number {
  return texels >= allocated ? 1 : (texels + 0.5) / allocated;
}

/** Bind the camera and grid uniforms every pass reads. */
function bindCamera(effect: Effect, v: Readonly<FrameValues>): void {
  const L = v.lookup;
  effect.setFloat4("mycoVolInfo", L[0]!, L[1]!, L[2]!, L[3]!);
  effect.setFloat4("mycoVolGrid", L[4]!, L[5]!, L[6]!, L[7]!);
  effect.setFloatArray4("mycoVolView", L.subarray(8, 20));
  effect.setFloat4("mycoVolProj", L[20]!, L[21]!, L[22]!, L[23]!);
  effect.setFloat4("mycoVolProj2", L[24]!, L[25]!, L[26]!, L[27]!);
  effect.setFloat4("mycoVolAtlas", L[28]!, L[29]!, L[30]!, L[31]!);
  effect.setFloatArray4("mycoVolInvView", v.inverse);
}

/**
 * Draw a full-screen pass into `target`, reading `inputs`, binding with `bind`, in the frames `wanted` says; with
 * `viewport`, into the sub-rectangle of `target` it covers this frame (ADR 0780 §2.2), its helpers' uniforms bound;
 * with `region` (a relative viewport its owner updates each frame), into that sub-rectangle and nothing else of it.
 */
function fullScreenPass(graph: FrameGraph, name: string, target: FrameGraphTextureHandle, inputs: FrameGraphTextureHandle[], wrapper: EffectWrapper, bind: (context: FrameGraphRenderContext, effect: Effect) => void, wanted: () => boolean = () => true, viewport: ViewportScale | null = null, region: IViewportLike | null = null): void {
  const pass = graph.addRenderPass(name);
  pass.setRenderTarget(target);
  if (inputs.length) pass.addDependencies(inputs);
  const rect: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };
  pass.setExecuteFunc((context) => {
    const effect = wrapper.drawWrapper.effect;
    if (!effect || !wanted()) return;
    if (viewport) {
      rect.width = viewport.viewportWidth;
      rect.height = viewport.viewportHeight;
      context.setViewport(rect);
    } else if (region) context.setViewport(region);
    context.applyFullScreenEffect(
      wrapper.drawWrapper,
      () => {
        bind(context, effect);
        if (viewport) viewport.bind(effect);
        wrapper.bind();
      },
      undefined,
      false,
      false,
      false,
      !!viewport || !!region, // the viewport set above
    );
  });
}

/** The media pass's define for each way the sun's shadow is read (`VOL_SUN_VSM` only ever on WebGPU: ADR 0782). */
const SHADOW_DEFINES: Readonly<Record<VolumetricLayout["shadow"], string>> = {
  cascades: "#define VOL_SUN_CSM\n",
  map: "#define VOL_SUN_MAP\n",
  virtual: "#define VOL_SUN_VSM\n",
  none: "",
};

/** An engine that binds a storage buffer on the current draw (`WebGPUEngine`). */
interface StorageBinding {
  setStorageBuffer(name: string, buffer: { getBuffer(): unknown } | null): void;
}

/** Passes 1–3 of one camera (ADR 0675): media and lighting, the temporal blend, the prefix scan. */
class VolumetricFogTask extends FrameGraphTask {
  private readonly cells: EffectWrapper;
  private readonly media: EffectWrapper;
  /** The fog graphs the media pass was built for (their property values change in place each frame). */
  private readonly mediaValues: FogMedia;
  private readonly temporal: EffectWrapper | null;
  private readonly scan: EffectWrapper | null;
  /** ADR 0792: the column integration and its uniforms (WebGPU), in place of the scan. */
  private readonly integrate: { shader: ComputeShader; params: UniformBuffer; target: RawTexture } | null;
  /** ADR 0783 T28: the camera's many-lights pass samples a froxel volume, which the media pass reads (`VOL_MANY_LIGHTS`). */
  private readonly manyLights: boolean;
  /** This frame's volume (null until the module is ready, and on frames the pass didn't run). */
  private manyLightsVolume: ManyLightsVolume | null = null;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly view: BabylonVolumetricView,
    /** `temporal`: the history texture the temporal blend draws into (its read side holds last frame's blend). */
    private readonly textures: { cells: FrameGraphTextureHandle; lit: FrameGraphTextureHandle; temporal: FrameGraphTextureHandle | null; scan: FrameGraphTextureHandle[]; passes: number; integrate: RawTexture | null },
  ) {
    super(name, graph);
    const scene = graph.scene;
    const shadow = SHADOW_DEFINES[view.layout.shadow];
    // The media pass for the scene's fog graphs now (ADR 0676); another set of graphs is another layout, so a new task.
    const media = settingsByScene.get(scene)?.media;
    if (!media) throw new Error("volumetric fog: no settings for the scene's fog graphs");
    const pass = mediaPass(media);
    registerPass(pass);
    this.mediaValues = media;
    this.cells = passEffect(scene, VOLUMETRIC_PASSES.cells);
    this.manyLights = manyLightsSamplesVolume(view.camera, graph);
    this.media = passEffect(scene, pass, MEDIA_DEFINES + shadow + (this.manyLights ? "#define VOL_MANY_LIGHTS\n" : ""));
    this.temporal = textures.temporal ? passEffect(scene, VOLUMETRIC_PASSES.temporal) : null;
    if (textures.integrate) {
      const engine = scene.getEngine();
      const shader = new ComputeShader(`${name}_integrate`, engine, { computeSource: VOLUMETRIC_INTEGRATE_WGSL }, {
        bindingsMapping: { scanIn: { group: 0, binding: 0 }, integrated: { group: 0, binding: 1 }, params: { group: 0, binding: 2 } },
      });
      const params = new UniformBuffer(engine, undefined, true, `${name}_integrateParams`);
      for (const u of ["info", "grid", "proj", "proj2"]) params.addUniform(u, 4);
      params.create();
      shader.setUniformBuffer("params", params);
      shader.setStorageTexture("integrated", textures.integrate);
      this.integrate = { shader, params, target: textures.integrate };
      this.scan = null;
    } else {
      this.integrate = null;
      this.scan = passEffect(scene, VOLUMETRIC_PASSES.scan);
    }
  }

  override getClassName(): string {
    return "MycoVolumetricFogTask";
  }

  override isReady(): boolean {
    return this.cells.isReady() && this.media.isReady() && (this.temporal?.isReady() ?? true) && (this.scan?.isReady() ?? true) && (this.integrate?.shader.isReady() ?? true);
  }

  record(): void {
    const g = this._frameGraph;
    const { cells, lit, temporal, scan, passes } = this.textures;
    const view = this.view;
    const shadowTask = view.sunShadow;
    const bindSystems = (effect: Effect): void => {
      const { gpu, gpuInfo } = view.frame;
      effect.setFloatArray4("mycoVolGpuInfo", gpuInfo);
      VOLUMETRIC_GPU_SAMPLERS.forEach((name, k) => effect.setTexture(name, gpu[k] ?? view.particleTextures.none));
    };
    // Which GPU particles reach each cell of the grid (ADR 0750); pass 1 reads it only while there are some.
    fullScreenPass(g, `${this.name}_cells`, cells, [], this.cells, (_context, effect) => {
      bindCamera(effect, view.frame);
      bindSystems(effect);
    }, () => view.frame.gpu.length > 0, null, view.cellsRegion);
    // ADR 0783 T28: the many-lights froxel volume, recorded before the media pass reads it (outside any render pass).
    if (this.manyLights) {
      const pass = g.addPass(`${this.name}_manyLights`);
      pass.setExecuteFunc(() => {
        const m = encodeManyLightsVolume(view.camera, view.manyLightsGrid);
        // T29: blended draws read the same volume for the container's shadowing (`manyLightsMaterial.ts`).
        if (m && m !== this.manyLightsVolume) setManyLightsFroxels(view.camera.getScene(), view.camera, { texture: m.texture as BaseTexture, volume: m, lookup: view.frame.lookup });
        this.manyLightsVolume = m;
      });
    }
    // Pass 1: media and lighting.
    fullScreenPass(g, `${this.name}_media`, lit, shadowTask ? [cells, shadowTask.outputTexture] : [cells], this.media, (context, effect) => {
      const v = view.frame;
      bindCamera(effect, v);
      // The fog graphs' inputs (ADR 0676): time, the Fog's values, the volumes, the graphs' properties.
      const fs = settingsByScene.get(g.scene);
      if (fs) {
        // The time, and the render origin the graphs add to read world positions (ADR 0786 §3.2).
        const o = sceneOrigin(g.scene);
        effect.setFloat4("mycoVolTime", fs.time, o.x, o.y, o.z);
        effect.setFloatArray4("mycoVolFog", fs.fog);
        effect.setFloat4("mycoVolVolumeInfo", fs.volumeCount, 0, 0, 0);
        effect.setFloatArray4("mycoVolVolumes", fs.volumes);
      }
      for (const u of this.mediaValues.values) {
        const x = u.value;
        if (u.size === 1) effect.setFloat(u.name, x[0]!);
        else if (u.size === 2) effect.setFloat2(u.name, x[0]!, x[1]!);
        else if (u.size === 3) effect.setFloat3(u.name, x[0]!, x[1]!, x[2]!);
        else effect.setFloat4(u.name, x[0]!, x[1]!, x[2]!, x[3]!);
      }
      effect.setFloat4("mycoVolSampling", v.sampling[0]!, v.sampling[1]!, v.sampling[2]!, v.sampling[3]!);
      effect.setFloat4("mycoVolJitter", v.jitter[0]!, v.jitter[1]!, 0, 0);
      effect.setFloat4("mycoVolAlbedo", v.albedo[0]!, v.albedo[1]!, v.albedo[2]!, v.albedo[3]!);
      effect.setFloat4("mycoVolAmbient", v.ambient[0]!, v.ambient[1]!, v.ambient[2]!, v.ambient[3]!);
      effect.setFloat4("mycoVolProbeInfo", v.probeInfo[0]!, 0, 0, 0);
      effect.setFloatArray4("mycoVolProbes", v.probes);
      effect.setFloat4("mycoVolCloudMap", v.cloudMap[0]!, v.cloudMap[1]!, v.cloudMap[2]!, v.cloudMap[3]!);
      effect.setFloat4("mycoVolCloudSun", v.cloudSun[0]!, v.cloudSun[1]!, v.cloudSun[2]!, 0);
      const shadowed = this.bindShadow(effect);
      effect.setFloat4("mycoVolSun", v.sun[0]!, v.sun[1]!, v.sun[2]!, 0);
      effect.setFloat4("mycoVolSunDir", v.sunDir[0]!, v.sunDir[1]!, v.sunDir[2]!, shadowed);
      effect.setFloatArray4("mycoVolCascades", v.cascades);
      effect.setFloat4("mycoVolShadowInfo", v.shadowInfo[0]!, v.shadowInfo[1]!, v.shadowInfo[2]!, v.shadowInfo[3]!);
      effect.setFloat4("mycoVolLightInfo", v.lightInfo[0]!, v.lightInfo[1]!, v.lightInfo[2]!, v.lightInfo[3]!);
      effect.setFloatArray4("mycoVolLights", v.lights);
      this.bindManyLights(effect);
      bindCookies(effect, fs, view.particleTextures.none);
      bindSystems(effect);
      context.bindTextureHandle(effect, "mycoVolGpuCells", cells);
      const t = view.particleTextures;
      effect.setTexture("mycoVolSpheres", t.spheres);
      effect.setTexture("mycoVolTiles", t.tiles);
      VOLUMETRIC_PROBE_SAMPLERS.forEach((name, i) => effect.setTexture(name, v.probeTextures[i] ?? view.noProbeVolume));
      effect.setTexture("mycoVolCloud", v.cloudTexture ?? t.none);
    }, undefined, null, view.atlasRegion);
    // Pass 2: the temporal blend, drawn straight into the history texture. Babylon binds a history texture's read side
    // (last frame's) only to a pass rendering into it; any other pass gets this frame's write side. Blending into a
    // separate texture and copying it into the history read the write side, two frames old: even frames blended with
    // even ones and odd with odd, and the slice jitter of the time put the two in opposite halves of each slice, so two
    // histories settled apart and dense fog flickered between them every frame. The scan then reads this frame's blend.
    let input = lit;
    if (temporal && this.temporal) {
      fullScreenPass(g, `${this.name}_temporal`, temporal, [lit], this.temporal, (context, effect) => {
        const v = view.frame;
        bindCamera(effect, v);
        const P = v.prev;
        effect.setFloat4("mycoVolPrevInfo", v.prevValid ? 1 : 0, P[1]!, P[2]!, P[3]!);
        effect.setFloat4("mycoVolPrevGrid", P[4]!, P[5]!, P[6]!, P[7]!); // the history lies as last frame's grid laid it
        effect.setFloatArray4("mycoVolPrevView", P.subarray(8, 20));
        effect.setFloat4("mycoVolPrevProj", P[20]!, P[21]!, P[22]!, P[23]!);
        effect.setFloat4("mycoVolPrevProj2", P[24]!, P[25]!, P[26]!, P[27]!);
        context.setTextureSamplingMode(temporal, Constants.TEXTURE_BILINEAR_SAMPLINGMODE); // the read side
        context.bindTextureHandle(effect, "mycoVolCurrent", lit);
        context.bindTextureHandle(effect, "mycoVolHistory", temporal);
      }, undefined, null, view.atlasRegion);
      input = temporal;
    }
    // Pass 3 (ADR 0792, WebGPU): one compute invocation per column, front to back. Its input lives to the task's end
    // (a plain pass declares no textures, so the task names it for the graph's allocation).
    const integrate = this.integrate;
    if (integrate) {
      this.dependencies = new Set([input]);
      const tm = g.textureManager;
      const pass = g.addPass(`${this.name}_integrate`);
      pass.setExecuteFunc(() => {
        const source = tm.getTextureFromHandle(input, true); // a history texture's write side: this frame's blend
        if (!source) return;
        const L = view.frame.lookup;
        const p = integrate.params;
        p.updateFloat4("info", L[0]!, L[1]!, L[2]!, L[3]!);
        p.updateFloat4("grid", L[4]!, L[5]!, L[6]!, L[7]!);
        p.updateFloat4("proj", L[20]!, L[21]!, L[22]!, L[23]!);
        p.updateFloat4("proj2", L[24]!, L[25]!, L[26]!, L[27]!);
        p.update();
        integrate.shader.setInternalTexture("scanIn", source);
        const [x, y] = view.grid; // this frame's columns (ADR 0821 gap 34)
        integrate.shader.dispatch(Math.ceil(x / 8), Math.ceil(y / 8), 1);
      });
      return;
    }
    // Pass 3: the prefix scan, ping-ponging between the two scan atlases; the last one written is `integrated`.
    const scanEffect = this.scan!;
    for (let s = 0; s < passes; s++) {
      const source = s === 0 ? input : scan[(s - 1) % 2]!;
      const target = scan[s % 2]!;
      const offset = 2 ** s;
      const last = s === passes - 1;
      fullScreenPass(g, `${this.name}_scan${s}`, target, [source], scanEffect, (context, effect) => {
        bindCamera(effect, view.frame);
        effect.setFloat4("mycoVolScan", offset, s === 0 ? 1 : 0, 0, 0);
        context.bindTextureHandle(effect, "mycoVolScanIn", source);
        if (last) context.setTextureSamplingMode(target, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      }, undefined, null, view.atlasRegion);
    }
  }

  /**
   * ADR 0783 T28: the many-lights froxel volume and its layout (`fog/froxelMedia.ts`'s `mycoVolManyLights`), on while there
   * is one this frame; else off (the nearest lights' loop) with a placeholder bound in its place.
   */
  private bindManyLights(effect: Effect): void {
    const m = this.manyLights ? this.manyLightsVolume : null;
    if (!m) {
      effect.setFloat4("mycoVolManyLights", 0, 1, 1, 1);
      if (this.manyLights) effect.setTexture(MANY_LIGHTS_VOLUME, this.view.particleTextures.none);
      return;
    }
    effect.setFloat4("mycoVolManyLights", 1, m.columns, m.rows, m.slices);
    effect.setFloat4("mycoVolManyLightsAtlas", m.tilesAcross, m.width, m.height, this.view.layout.grid[2]);
    effect.setTexture(MANY_LIGHTS_VOLUME, m.texture as BaseTexture);
  }

  /**
   * Bind the sun's shadow map and its light matrices (read now, after this frame's shadow task has drawn the map with
   * them); returns how many cascades (1 for a plain map; 0: unshadowed). With the sun on virtual shadow maps, the
   * coarse level's lookup instead (`bindVirtualShadow`).
   */
  private bindShadow(effect: Effect): number {
    if (this.view.layout.shadow === "virtual") return this.bindVirtualShadow(effect);
    const task = this.view.sunShadow;
    if (!task) return 0;
    const generator = (task as unknown as { _shadowGenerator?: ShadowGenerator | CascadedShadowGenerator })._shadowGenerator;
    const map = generator?.getShadowMap();
    if (!generator || !map) return 0;
    const v = this.view.frame;
    let n = 1;
    if (this.view.layout.shadow === "cascades") {
      const csm = generator as CascadedShadowGenerator;
      n = Math.min(4, csm.numCascades);
      for (let c = 0; c < n; c++) matrixRows(csm.getCascadeTransformMatrix(c)!.m, v.cascades, c * 16, 4);
    } else matrixRows((generator as ShadowGenerator).getTransformMatrix().m, v.cascades, 0, 4);
    const size = map.getSize().width || 1;
    v.shadowInfo[0] = size;
    v.shadowInfo[1] = 1 / size;
    v.shadowInfo[2] = generator.getDarkness();
    v.shadowInfo[3] = this._frameGraph.engine.isNDCHalfZRange ? 1 : 0;
    effect.setDepthStencilTexture("volShadow", map);
    return n;
  }

  /**
   * ADR 0782 §5 (wave 3, T17): the virtual shadow maps' page table, maps, compose list and pools (`vsm/receiver.ts`'s
   * resources, the ones the lit materials bind), and the lookup's level: ADR 0812, the froxel's width (the shader's)
   * with the sun's level bias, as the view's froxels marked their pages (`vsmFroxels`), no bias along a normal. A page
   * not marked reads the level above, then the coarse level's (always resident within `shadowDistance`), given with it. The virtual-shadow task
   * ran before this pass (`frameGraph.ts` adds it first), so its state is this frame's. Returns 1 (shadowed) with the
   * state, else 0.
   */
  private bindVirtualShadow(effect: Effect): number {
    const s = virtualShadowMaterialState(this._frameGraph.scene);
    if (!s) {
      effect.setFloat4("mycoVolVsmPools", 0, 0, 1, 1); // no levels: lit
      return 0;
    }
    effect.setFloat4("mycoVolVsm", 1, 0, s.sunBias, s.coarseLevel);
    effect.setFloat4("mycoVolVsmPools", 0, s.levels, s.staticColumns, s.compositeColumns);
    effect.setTexture(VSM_RECEIVER_BINDINGS.staticPool, s.staticPool);
    effect.setTexture(VSM_RECEIVER_BINDINGS.compositePool, s.compositePool);
    const engine = this._frameGraph.engine;
    if ("setStorageBuffer" in engine) {
      const b = engine as unknown as StorageBinding;
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.pageTable, s.pageTable);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.maps, s.maps);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.lists, s.lists);
      b.setStorageBuffer(VSM_RECEIVER_BINDINGS.items, s.items);
    }
    return 1;
  }

  override dispose(): void {
    if (this.manyLightsVolume) setManyLightsFroxels(this.view.camera.getScene(), this.view.camera, null);
    this.cells.dispose();
    this.media.dispose();
    this.temporal?.dispose();
    this.scan?.dispose();
    this.integrate?.params.dispose();
    this.view.dispose();
    super.dispose();
  }
}

/** Pass 4 of one camera: the opaque scene (a copy of it) fogged from its view depth, drawn back into its colour. */
class VolumetricApplyTask extends FrameGraphTask {
  private readonly apply: EffectWrapper;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly view: BabylonVolumetricView,
    private readonly source: FrameGraphTextureHandle,
    private readonly depth: FrameGraphTextureHandle,
    readonly outputTexture: FrameGraphTextureHandle,
    /** Whether this frame's source is complete (every pass that made it drew). */
    private readonly complete: () => boolean,
    /** The camera's internal viewport (ADR 0780 §2.2). */
    private readonly viewport: ViewportScale,
  ) {
    super(name, graph);
    this.apply = passEffect(graph.scene, VOLUMETRIC_PASSES.apply, MEDIA_DEFINES);
  }

  override getClassName(): string {
    return "MycoVolumetricApplyTask";
  }

  override isReady(): boolean {
    return this.apply.isReady();
  }

  record(): void {
    const g = this._frameGraph;
    const view = this.view;
    fullScreenPass(g, this.name, this.outputTexture, [this.source, this.depth, view.integrated], this.apply, (context, effect) => {
      const v = view.frame;
      bindCamera(effect, v);
      bindFogMedia(effect, g.scene);
      effect.setFloat4("mycoVolApply", v.skyDepth, 0, 0, 0);
      context.bindTextureHandle(effect, "mycoVolColor", this.source);
      context.bindTextureHandle(effect, "mycoVolDepth", this.depth);
      context.bindTextureHandle(effect, FROXEL_ATLAS, view.integrated);
    }, this.complete, this.viewport);
  }

  override dispose(): void {
    this.apply.dispose();
    super.dispose();
  }
}
