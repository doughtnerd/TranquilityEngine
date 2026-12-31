/**
 * Dynamic global illumination (ADR 0784 §4–§7): voxel lighting of the field's surfaces, world probes, the screen-probe
 * final gather and traced reflections, over the global distance field (`render/distanceField/`). Raw WebGPU,
 * renderer-neutral, no Babylon. Internal: not public API.
 *
 * README — who owns which file (ADR 0784, Build plan; one writer each):
 *
 * | File | Owner | What |
 * |---|---|---|
 * | `index.ts` (this) | M6 lead | The port: `GlobalIllumination` and the shapes it takes. Contract |
 * | `layout.ts`, `layout.test.ts` | M6 lead (T1) | Every GPU record's words and the WGSL generated from them. Contract |
 * | `giRules.ts` | M6 lead (types), T12 | The tier table and when the settings read as off |
 * | `octahedral.ts` | T10 | Probe octahedral maps and SH projection, WGSL with a JavaScript mirror |
 * | `counters.ts` | T13 | Counter readback |
 * | `materials.ts`, `voxelSurface.ts`, `voxelLighting.ts`, `hitLighting.ts`, `worldLightGrid.ts`, `worldProbes.ts` | wave 3 | The world's lighting |
 * | `screenProbes.ts`, `probeRays.ts`, `probeTrace.ts`, `probeFilter.ts`, `gather.ts`, `gatherHistory.ts` | wave 4 | The gather |
 * | `reflectionRays.ts`, `reflections.ts`, `reflectionDenoise.ts` | wave 5 | Reflections |
 * | `bilateral.ts` | ADR 0821 gap 14 | The screen-space filter of a new history: reflections', and the gather's diffuse after a reset |
 *
 * Guards (`engine/tests/babylonImports.test.ts`): nothing here imports Babylon; this folder may import
 * `render/distanceField/` (never the reverse).
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { ProbeVolumeSource } from "../probeVolume/selection";
import type { DistanceField } from "../distanceField/index";
import type { GiDebugMode } from "./debugKernel";
import type { GiRules } from "./giRules";

/**
 * What GI reads from the material table each frame (wave 3's `materials.ts` implements it): rows in `layout.ts`'s
 * `GI_MATERIAL` layout, one per field instance (the instance row's `MATERIAL`), and what changed.
 */
export interface GiMaterialSource {
  readonly capacity: number;
  readonly f32: Float32Array;
  readonly u32: Uint32Array;
  /** Rows written since the last `takeChanges`, each once. */
  readonly changed: Uint32Array;
  readonly changedCount: number;
  takeChanges(): void;
}

/** What GI reads from the light table each frame (`lights.ts`' `GiLightTable` implements it): `GI_LIGHT` rows. */
export interface GiLightSource {
  readonly count: number;
  readonly f32: Float32Array;
  readonly u32: Uint32Array;
  /** Moves when any row changed. */
  readonly version: number;
}

/** What `createGlobalIllumination` (wave 3) takes. */
export interface GlobalIlluminationOptions {
  readonly rules: GiRules;
  /** The field it traces. */
  readonly field: DistanceField;
  /**
   * Has the field merge every brick again, nearest clipmap first, over its next frames (its distances stay valid
   * meanwhile). GI keeps a surface a voxel face and finds it only as its brick merges, so it calls this when the field
   * merged bricks GI didn't see: when it is made over a field that has run (a setting that remakes GI and keeps the
   * field, pipelines ready later than the field's), or after frames it didn't record. Without it, rays that hit those
   * bricks read black until something moves there.
   */
  readonly remergeField: () => void;
  /**
   * Makes clipmap k's probe-volume texture (`rgba16float` 3D, `width × height × depth`, storage and sampled): `gpu` the
   * device's texture the publish kernel writes, `handle` what the probe-volume readers sample (the renderer's own
   * object). Without it the world probes aren't published.
   */
  readonly volumeTexture?: (k: number, width: number, height: number, depth: number) => { readonly gpu: unknown; readonly handle: unknown } | null;
  /**
   * Makes a view's 2D texture (`rgba16float`, `width × height`, storage and sampled, linear filtering): `view` the
   * device's texture view the kernels bind, `handle` what materials and the debug view read (the renderer's own
   * object). Without it no view is gathered (`encodeView` records nothing).
   */
  readonly viewTexture?: (width: number, height: number, label: string) => GiViewTexture;
}

/** A view texture GI made through `viewTexture`. */
export interface GiViewTexture {
  readonly view: unknown;
  readonly handle: unknown;
  /** The GPU texture itself, where the maker has one: copied into for outputs that keep one texture across frames. */
  readonly gpu?: unknown;
  destroy(): void;
}

/** One frame of the world's lighting (§4, §5). */
export interface GiFrame {
  /** Where the field is centred (`DistanceFieldFrame.eye`). */
  readonly eye: ArrayLike<number>;
  /** A cut: probe and lighting histories reset. */
  readonly cut: boolean;
  /**
   * The render origin's move since the last frame, metres (new − old; ADR 0786 §3.2), when it rebased: `eye` is in the
   * new render space. The probe clipmaps move with it, keeping their probes where their grid allows.
   */
  readonly originShift?: ArrayLike<number> | null;
  /** The sun's direction toward the light (unit, world) and irradiance (RGB, the frame's units), or null without a sun. */
  readonly sunDirection: ArrayLike<number> | null;
  readonly sunIrradiance: ArrayLike<number> | null;
  /** The sun's angular radius' tangent (the field shadow ray's cone). */
  readonly sunConeTan: number;
  /**
   * The sun's cookie row (`lights/cookieRows.ts`, 20 floats; ADR 0785 §2.4, T23), or null without one, and the cookie
   * atlas its rows and the lights' point into (a 2D texture view with mips, the device's own object; null: none).
   */
  readonly sunCookie?: ArrayLike<number> | null;
  /**
   * The views that read the probe volumes this frame (fog, blended draws, planar views, probe captures; ADR 0805): each
   * view's four side planes as (nx, ny, nz, d), unit normals pointing in, render space, `layout.ts`' `GI_READER_VIEWS`
   * views at most. A probe they may read counts as in use. Null or absent, or more views: every probe counts.
   */
  readonly readerViews?: ArrayLike<number> | null;
  readonly cookieAtlas?: unknown;
  /** The exposure the frame's lighting is pre-multiplied by (0707). */
  readonly preExposure: number;
  /** The environment the sky reads: a cube texture view with mips (the device's own object), or null for black. */
  readonly sky: unknown;
  /** The sky's intensity (the environment's), whether it is RGBD-encoded (Babylon's prefiltered environments), and the
   * mip its probes read (a blurred one: the probes' 64 directions are about 0.2 sr each). */
  readonly skyIntensity?: number;
  readonly skyRgbd?: boolean;
  readonly skyMip?: number;
  /** Read the GPU counters back (only while something shows them), on the frame's commands. */
  readonly readCounters?: boolean;
  readonly commands?: GpuCommands;
}

/** A camera's view this frame (§6–§7), at internal resolution. Textures are the device's own views, opaque here. */
export interface GiView {
  /** The caller's number for the camera (stable across frames; histories are kept per view). */
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** World to clip this frame and last (column-major, 16), and the eye. */
  readonly clip: ArrayLike<number>;
  readonly previousClip: ArrayLike<number>;
  readonly eye: ArrayLike<number>;
  /** The geometry pass's depth, normals, velocity and reflectivity (`babylon/geometryPasses.ts`). */
  readonly depth: unknown;
  readonly normals: unknown;
  readonly velocity: unknown;
  readonly reflectivity: unknown;
  /** Last frame's finished opaque colour with mips (`babylon/sceneColorHistory.ts`), at this view's size, row 0 at
   * the bottom; null before the first (the screen trace then finds no hits). */
  readonly sceneColorHistory: unknown;
  /** Its mips beyond level 0, and the exposure it was pre-multiplied by (last frame's; 0707). */
  readonly sceneColorMips: number;
  readonly sceneColorExposure: number;
  /** History is void (a cut, a resize). */
  readonly reset: boolean;
  /** World to view and view to world (column-major, 16; view space +z forward, the geometry pass's). */
  readonly view: ArrayLike<number>;
  readonly inverseView: ArrayLike<number>;
  /** Near and far planes; `1 / |projection[0]|`, `1 / |projection[5]|`; the frame's jitter in pixels. */
  readonly near: number;
  readonly far: number;
  readonly projectX: number;
  readonly projectY: number;
  readonly jitterX: number;
  readonly jitterY: number;
  /** A debug view's image to draw this frame (§11), or null. */
  readonly debug: GiDebugMode | null;
  /** Reference mode (§11): every direction, filters off, history without end while the camera is still. */
  readonly reference: boolean;
}

/**
 * A view's lighting textures (§6): what opaque materials read at the `irradiance` and `probeReflection` points (the
 * `viewTexture` handles). `rgba16float`: they are written by compute, and `rg11b10ufloat` is no storage format.
 */
export interface GiOutputs {
  /** Irradiance over π (the environment irradiance's quantity), no albedo, linear and not pre-exposed (0707: the scene
   * colour isn't either); alpha the view depth. On the frames after a reset, filtered in screen space (`bilateral.ts`). */
  readonly diffuse: unknown;
  /** Incoming radiance for the pixel's lobe, no BRDF. */
  readonly specular: unknown;
  /** Bumped when either texture is replaced (every frame: the outputs are next frame's history, ping-ponged). */
  readonly version: number;
}

/** GI's counters (§11), read back a few frames late; one object, updated in place. */
export interface GiCounters {
  readonly facesLit: number;
  readonly probesTraced: number;
  readonly probesMoved: number;
  readonly probesInvalid: number;
  /** Gather rays by the source that answered. */
  readonly raysScreen: number;
  readonly raysField: number;
  readonly raysWorldProbe: number;
  readonly raysSky: number;
  readonly reflectionRays: number;
  readonly historyResets: number;
  readonly screenProbes: number;
  readonly adaptiveProbes: number;
  /** Voxel faces and world probes whose turn came but no one had read them lately (ADR 0804). */
  readonly facesSkipped: number;
  readonly probesSkipped: number;
}

/**
 * One device's dynamic GI: the port the frame graph's tasks call. Once a frame, after the field's `encodeFrame`:
 * `encodeFrame` (voxel lighting, world probes). Per camera with the pass, before its render pass: `encodeView` (the
 * gather, then reflections), whose results `outputs` names.
 */
export interface GlobalIllumination {
  /**
   * What stopped its kernels compiling (none: `[]`): the modules' own errors, and on a device with error scopes what
   * making its pipelines reported (a backend's compiler can refuse a kernel the WGSL checks pass).
   */
  readonly compiled: Promise<string[]>;
  readonly lost: boolean;
  /**
   * A pipeline failed to compile (known some frames after it was made): it records nothing from then on, and hands out
   * no outputs. Its owner turns GI off (`giWorldTask.ts`).
   */
  readonly failed: boolean;

  /** The material table GI reads each frame (set once; the feed writes into it). */
  setMaterials(table: GiMaterialSource): void;
  /** The light table GI reads each frame (set once; the renderer refills it every frame). */
  setLights(table: GiLightSource): void;
  /** Records the world's lighting update. */
  encodeFrame(encoder: GpuEncoder, frame: GiFrame): void;
  /** Records `view`'s gather and reflections. */
  encodeView(encoder: GpuEncoder, view: GiView): void;
  /** `view`'s lighting textures (null before its first `encodeView`, or at `low`, which has none). */
  outputs(view: number): GiOutputs | null;
  /** `view`'s debug image this frame (a `viewTexture`'s, `rgba16float`, row 0 at the bottom), or null: none asked. */
  debugImage(view: number): GiViewTexture | null;
  /** Forgets `view` and frees its textures (its camera left the frame). */
  removeView(view: number): void;
  /** The world-probe clipmaps as probe volumes (§5), for the probe-volume readers. */
  readonly probeVolumes: ProbeVolumeSource;
  readonly counters: GiCounters;

  dispose(): void;
}
