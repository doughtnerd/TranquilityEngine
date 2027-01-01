/**
 * Many lights (ADR 0783): local lights sampled per pixel and their shadows traced, renderer-neutral, raw WebGPU, no
 * Babylon. Its port is `ManyLights`: the Babylon side (`babylon/manyLightsTask.ts`, `babylon/manyLightsFeed.ts`, wave 2)
 * hands it the frame's local lights (`setLights`), records a view's passes into its encoder (`encodeView`) and binds the
 * lighting textures it wrote (`outputs`) in the opaque materials; `counters` feeds the Profiler and `RenderStats`.
 * Internal: not public API.
 *
 * README — who owns which file (ADR 0783, Build plan; one writer each):
 *
 * | File | Owner | What |
 * |---|---|---|
 * | `index.ts` (this) | M5 lead | The port: `ManyLights` and the shapes it takes. Contract; changes go through the lead |
 * | `layout.ts`, test | M5 lead (T1) | Every GPU record's words and the WGSL generated from them. Contract |
 * | `visibility.ts`, test | M5 lead | The WGSL contract of the three tracers (§4, §8), stubs that answer unknown |
 * | `lightTable.ts`, test | T2 | Rows from light descriptions, change tracking, growth |
 * | `gridMath.ts`, `lightGrid.ts`, tests | T3 | The grid's cell maths (KSL) and its coarse and main passes |
 * | `depthChain.ts`, test | T4 | Nearest and farthest view depth, mip by mip |
 * | `samplingMath.ts`, test | T5 | Reservoirs, the unlisted clamp, warping, weights (KSL: WGSL and its JavaScript twin) |
 * | `lightEval.ts`, test | T6 | One light at one surface point, as Babylon's PBR lights it (KSL) |
 * | `noise.ts`, `noiseData.ts` | T7 | The spatio-temporal blue-noise mask (data from `tools/blue-noise/`) |
 * | `counters.ts`, test | T10 | Counter readback into `ManyLightsCounters` |
 * | `sampling.ts`, `guiding.ts` | T13 (wave 2) | Sampling and visible lists |
 * | `trace.ts` | T14 (wave 2) | The screen tracer and the ray dispatch |
 * | `shade.ts`, `denoise.ts` | T15, T16 (wave 2) | Shading and upsample; temporal and spatial filters |
 * | `create.ts` | T17 (wave 2) | `createManyLights`, composing the above behind this port |
 *
 * Elsewhere: `render/lights/manyLightRules.ts` (the tier table, which lights the table holds, `LightShadowMethod`),
 * `render/lights/iesAtlas.ts` (the IES atlas rows), `core/graphics.ts`'s `manyLights` tier field.
 *
 * Views are plain numbers the module hands out and reuses once released, so a frame allocates nothing. Every `set…`
 * copies what it's given; callers may reuse their arrays and state objects.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { CookieRect } from "../lights/cookies";
import type { ManyLightsLevel } from "../lights/manyLightRules";
import type { TraceDistanceField } from "./sdfSource";

export { MAX_LIGHTS } from "./layout";
export { REFERENCE_FRAMES } from "./reference";

/** What a light's type is in the table: an area light's shape rides with it (ADR 0785 §3). */
export type ManyLightType = "point" | "spot" | "area";

/**
 * One local light as the feed describes it each frame (the table copies it into a row, `layout.ts`'s `LIGHT`). Vectors
 * are world space. The feed keeps one object per light and rewrites it in place.
 */
export interface ManyLightDescription {
  readonly type: ManyLightType;
  /** World position (an area light's centre). */
  readonly position: ArrayLike<number>;
  /** Unit direction it shines along: a spot's and an area light's node +Z (a point light's too, read with a cookie). */
  readonly direction: ArrayLike<number>;
  /**
   * An area light's unit X and Y axes (its node's, normalised); a point or spot light's node X and Y, read only with a
   * cookie (its u and v, ADR 0785 §2.3).
   */
  readonly axisX: ArrayLike<number>;
  readonly axisY: ArrayLike<number>;
  /**
   * Its cookie's rectangle in the cookie atlas this frame (ADR 0785 §2.4, T20; a spot's 2D cookie, a point light's
   * octahedral square, a rectangle area light's prefiltered chain), or null/absent without one. The kernels bind the
   * atlas (`ManyLightsViewState.cookieAtlas`).
   */
  readonly cookie?: CookieRect | null;
  /** An area light's shape and size in metres (`Light.areaShape`, `width`, `height`). */
  readonly areaShape: "rectangle" | "disc" | "tube";
  readonly width: number;
  readonly height: number;
  /** Metres (0: no limit). */
  readonly range: number;
  /** Linear colour × intensity in the frame's light units (ADR 0686), 3 numbers. */
  readonly color: ArrayLike<number>;
  /** A spot's full cone angle and edge softness (`Light.spotAngle` in degrees, `spotSoftness` 0–1). */
  readonly spotAngle: number;
  readonly spotSoftness: number;
  /** Its IES atlas row (`lights/iesAtlas.ts`), or -1 without a profile (or while it loads). */
  readonly iesRow: number;
  /** Whether its samples trace a ray (`Light.castShadows`). */
  readonly castShadows: boolean;
  /** `Light.sourceRadius` and `Light.shadowSoftness`: samples pick points on a sphere of `radius × softness / 0.3`. */
  readonly sourceRadius: number;
  readonly shadowSoftness: number;
  /** How strongly it lights volumetric fog beside its colour (`Light.volumetricIntensity`); 1 when absent. */
  readonly fogShare?: number;
  /**
   * Its virtual shadow map's first row in 0782's map table this frame (a spot light's map, a point light's face 0;
   * `VirtualShadows.localMap`), or -1 without one. Read only while the view's `virtualMaps` are given (T20).
   */
  readonly virtualMap: number;
}

/** What `createManyLights` (T17) takes. */
export interface ManyLightsOptions {
  /** The tier's `manyLights` quality (the pass doesn't exist at `off`). */
  readonly quality: ManyLightsLevel;
  /** The largest internal size any view will have (the upscaler's `maxScale` × the output), for the textures. */
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** Views at once (the camera, a scene view). */
  readonly views: number;
  /**
   * The adapter has `rg11b10ufloat-renderable` (§5). Wave 2 writes both lighting textures as `rgba16float` whatever it
   * says (storage textures; `rg11b10ufloat` storage needs a further feature, and the ratio rides in diffuse's alpha).
   */
  readonly rg11b10: boolean;
  /**
   * Makes the lighting textures (wave 2): the renderer makes them so its materials can bind them. Without it the module
   * makes plain WebGPU textures and hands out their views.
   */
  readonly textures?: ManyLightsTextureFactory;
}

/** A lighting texture: written by the module as an `rgba16float` storage texture, read by the materials. */
export interface ManyLightsTexture {
  /** The view the module binds as `texture_storage_2d<rgba16float, write>`. */
  readonly storage: unknown;
  /** What `outputs` hands the materials (the renderer's texture). */
  readonly sampled: unknown;
  destroy(): void;
}

/** Makes a `width × height` lighting texture (`rgba16float`, storage and sampled). */
export type ManyLightsTextureFactory = (width: number, height: number, label: string) => ManyLightsTexture;

/** Volumetric fog's froxel grid for a view this frame (§7, T27; `render/volumetricGrid.ts`'s conventions). */
export interface ManyLightsVolumeGrid {
  /** Froxels across and down, and slices. */
  readonly columns: number;
  readonly rows: number;
  readonly slices: number;
  /** The slices' view-depth range, metres (Unreal's distribution, `sliceDepth`). */
  readonly start: number;
  readonly end: number;
  /** Henyey–Greenstein's `g` (the fog's anisotropy). */
  readonly anisotropy: number;
  /** The fog's frame counter (the sampling points' jitter). */
  readonly frame: number;
}

/**
 * A view's froxel volume (§7, T27): half the fog's grid on each axis, its slices tiled as the fog's atlas
 * (`tilesAcross` × `tilesDown` tiles of `columns × rows`, slice k at tile (k mod across, ⌊k / across⌋)), in an
 * `rgba16float` texture of `width × height` texels (the used part from its top left): rgb the local lights' shadowed
 * in-scatter (radiance per unit of scattering, the phase applied, not pre-exposed), a the froxel ratio.
 */
export interface ManyLightsVolume {
  /** The renderer's texture (`ManyLightsTextureFactory`'s `sampled`). */
  readonly texture: unknown;
  readonly columns: number;
  readonly rows: number;
  readonly slices: number;
  readonly tilesAcross: number;
  readonly tilesDown: number;
  readonly width: number;
  readonly height: number;
  /** Bumped when the texture is replaced. */
  readonly version: number;
}

/** A view registered with `addView`. */
export type ManyLightsViewId = number;

/**
 * A view's state, as `setView` copies it each frame. Matrices are column-major 4 × 4 (16 numbers); view space is
 * Babylon's left-handed one (+Z forward).
 */
export interface ManyLightsViewState {
  /** World to view, and back. */
  readonly view: ArrayLike<number>;
  readonly inverseView: ArrayLike<number>;
  /** Last frame's world to clip (this frame's on the first frame or after a cut). */
  readonly previousClip: ArrayLike<number>;
  /** The internal viewport in pixels this frame (at most the options' maximum). */
  readonly width: number;
  readonly height: number;
  /** The camera's near and far planes (the grid spans them, far clamped by the module). */
  readonly near: number;
  readonly far: number;
  /** `tan(fovX / 2)` and `tan(fovY / 2)`. */
  readonly projectX: number;
  readonly projectY: number;
  /** TAA's or the upscaler's sub-pixel jitter this frame, in pixels along the image's axes (rows up), 0 without them: the geometry pass drew with it. */
  readonly jitterX: number;
  readonly jitterY: number;
  /** The frame's pre-exposure (ADR 0707). */
  readonly exposure: number;
  /** The camera cut this frame (`render/temporalHistory.ts`): no history, lists and reprojection start over. */
  readonly cut: boolean;
}

/** The geometry pass's textures a view reads this frame (renderer texture views, as WebGPU `GPUTextureView`s). */
export interface ManyLightsViewInputs {
  /** View depth (`r32float`, linear, positive). */
  readonly depth: unknown;
  /** View normals. */
  readonly normals: unknown;
  /** Specular colour and roughness (ADR 0687's reflectivity target). */
  readonly reflectivity: unknown;
  /** Linear screen-space motion (ADR 0685). */
  readonly velocity: unknown;
  /** Bumped whenever any view above is a new texture, so the module rebuilds its bind groups. */
  readonly version: number;
  /**
   * The frame's virtual shadow maps for this view (ADR 0783 §4b, T20), or null/absent without them: samples of lights
   * with a map (`ManyLightDescription.virtualMap`) then request their pages and trace them.
   */
  readonly virtualMaps?: ManyLightsVirtualMaps | null;
  /**
   * The scene's global distance field (ADR 0784; `DistanceField.bindings`), or null/absent without one: rays the screen
   * and the maps don't answer trace it, and the screen trace is short where it covers the receiver (§4a, §4c, T31).
   */
  readonly distanceField?: ManyLightsDistanceField | null;
}

/** The field's resources the rays bind (`distanceField/index.ts`' `DistanceFieldBindings` fits it). */
export type ManyLightsDistanceField = TraceDistanceField;

/**
 * 0782's virtual shadow maps as the pass reads them (T20): the core's buffers (`vsm/index.ts`'s `VsmBuffers`) and pools,
 * this frame's settings, and the call that manages and draws the view's pages. `encodeView` records, in order: sampling,
 * the samples' page requests into `requests` (the core's request mask, after its `markView` for the view), then
 * `drawPages` (the core's `encodeView` and the raster, on the same encoder), then the trace, which reads the pages.
 */
export interface ManyLightsVirtualMaps {
  /** `array<VsmMap>`, `array<VsmPageEntry>`, `array<VsmList>`, `array<VsmItem>` (read) and the request mask (read-write). */
  readonly maps: GpuBuffer;
  readonly pageTable: GpuBuffer;
  readonly lists: GpuBuffer;
  readonly items: GpuBuffer;
  readonly requests: GpuBuffer;
  /** The static and composite pools' depth texture views (`depth32float`, `textureLoad`). */
  readonly staticPool: unknown;
  readonly compositePool: unknown;
  /** Pages each pool has a row. */
  readonly staticColumns: number;
  readonly compositeColumns: number;
  /** Local maps' mip bias this frame: the tier's `localLodBias` plus pool pressure (what marking uses). */
  readonly localBias: number;
  /** Bumped whenever a buffer or pool above is replaced. */
  readonly version: number;
  /** Records the core's page work and raster for the view on `encoder` (between the requests and the trace). */
  drawPages(encoder: GpuEncoder): void;
}

/**
 * The lighting a view's opaque materials read (§1), at internal resolution from the texture's row 0 (the viewport's
 * bottom), linear and not pre-exposed (wave 2: the scene's colour isn't, ADR 0707).
 */
export interface ManyLightsOutputs {
  /** Shadowed diffuse irradiance of the local lights, without albedo, in rgb; the shadow ratio in alpha (`rgba16float`). */
  readonly diffuse: unknown;
  /** Shadowed specular radiance (GGX with the pixel's roughness and specular colour), in rgb (`rgba16float`). */
  readonly specular: unknown;
  /** Shadowed over unshadowed luminance of the same samples, for lobes the pass can't shade: `diffuse`'s alpha (wave 2). */
  readonly ratio: unknown;
  /** Bumped whenever a texture above is replaced (a resize past the maximum, a lost device), so materials rebind. */
  readonly version: number;
}

/** A view's counters, read back a few frames late (zeros until they arrive; §10). */
export interface ManyLightsCounters {
  /** Rows in the light table (CPU side, this frame). */
  readonly lights: number;
  /** Grid indices written, cells cut at the per-cell cap (D37), cells cut by a full pool, cells skipped behind depth. */
  readonly gridIndices: number;
  readonly cappedCells: number;
  readonly poolOverflowCells: number;
  readonly skippedCells: number;
  /** Samples picked. */
  readonly samples: number;
  /** Rays by the source that answered (§4), and rays shared as duplicates. */
  readonly raysScreenBlocked: number;
  readonly raysScreenClear: number;
  readonly raysVirtualMap: number;
  readonly raysDistanceField: number;
  readonly raysUnknown: number;
  readonly raysDuplicate: number;
  /** Virtual-map pages the samples requested. */
  readonly pagesRequested: number;
  /** Mean visible-list length over tiles with a list. */
  readonly meanListLength: number;
  /** Pixels whose history was rejected. */
  readonly historyResets: number;
  /**
   * Frames reference mode has accumulated since the camera last moved (CPU side, this frame; up to `REFERENCE_FRAMES`),
   * 0 out of reference mode (§10, T24).
   */
  readonly referenceFrames: number;
  /**
   * The mean luminance (pre-exposed, Rec. 709) of the lighting the materials read, diffuse and specular, over the
   * internal viewport (§11's turn gate, `energy.ts`); 0 while not measured (`setEnergy`).
   */
  readonly energy: number;
  /** Frames between the frame the GPU counters above describe and the latest `encodeView` (the readback's lag). */
  readonly late: number;
}

/**
 * A view's debug image (§10, T24): what the pass did at each pixel, coloured (`debug.ts`'s modes, after Unreal's
 * MegaLights visualisations): lights in the pixel's grid cell, the light it picked, its tile's visible list, which source
 * answered its rays, the lighting before the filters, the history's length, the shadow ratio.
 */
export type ManyLightsDebugMode = "complexity" | "picked" | "listed" | "trace" | "noisy" | "history" | "ratio";

/**
 * One device's local lights and the per-view passes that sample, trace, shade and denoise them (ADR 0783 §1–§5). The
 * port the Babylon side calls. Each frame: `setLights` once, then per view `setView` and `encodeView` (before the view's
 * render pass, after its geometry pass), then the materials bind `outputs`.
 */
export interface ManyLights {
  /** The kernels' compile errors, once compiled (empty when they compiled). */
  readonly compiled: Promise<string[]>;
  /** The device was lost: every call does nothing and the owner builds a new module. */
  readonly lost: boolean;

  /**
   * This frame's local lights, the first `count` of `lights` (the feed's reused objects). Rows that changed are written
   * at the next `encodeView`; the table grows by doubling past its capacity.
   */
  setLights(lights: ArrayLike<ManyLightDescription>, count: number): void;

  /**
   * Babylon's area-light LTC tables (ADR 0688, T23), 64 × 64 RGBA texels each as floats, row by row: copied once (later
   * calls do nothing). Until then area lights shade their diffuse only.
   */
  setAreaTables(ltc1: ArrayLike<number>, ltc2: ArrayLike<number>): void;

  /**
   * The cookie atlas (ADR 0785 §2.2, T20): a filterable `texture_2d<f32>` view with its mips (`rgba8unorm-srgb`), which
   * the lights' `cookie` rectangles index, or null without one (lights' cookies are then not read). Bind groups follow
   * when the view changes.
   */
  setCookieAtlas(atlas: unknown): void;

  /** A view. Null when full. */
  addView(): ManyLightsViewId | null;
  /** Copies `state` for this frame. */
  setView(view: ManyLightsViewId, state: ManyLightsViewState): void;
  removeView(view: ManyLightsViewId): void;

  /**
   * Records `view`'s passes into `encoder` (outside a pass): table upload, depth chain, light grid, sampling, tracing,
   * visible lists, shading and denoising, reading `inputs` and writing `outputs(view)`.
   */
  encodeView(encoder: GpuEncoder, view: ManyLightsViewId, inputs: ManyLightsViewInputs): void;
  /**
   * Records `view`'s froxel volume for volumetric fog's grid `grid` (§7, T27; `volume.ts`), after its `encodeView` this
   * frame and on the same encoder (it reads the view's table, depth chain and maps). Null when the tier samples no
   * volume (`volumeSamples` 0) or the view wasn't encoded this frame. The object is the view's, updated in place.
   */
  encodeVolume(encoder: GpuEncoder, view: ManyLightsViewId, grid: ManyLightsVolumeGrid): ManyLightsVolume | null;
  /** The textures `view`'s materials read (the same object each call, updated in place). */
  outputs(view: ManyLightsViewId): ManyLightsOutputs;
  /** `view`'s latest counters (one object per view, updated in place). */
  counters(view: ManyLightsViewId): ManyLightsCounters;

  /**
   * `view`'s debug image from its next `encodeView` on (null: none). The image is made the first time one is asked for
   * and kept; `debugImage` hands it out.
   */
  setDebug(view: ManyLightsViewId, mode: ManyLightsDebugMode | null): void;
  /**
   * `view`'s debug image as the last `encodeView` wrote it: an `rgba16float` texture view at internal resolution from
   * row 0 (the viewport's bottom), premultiplied-free colour with alpha for blending over the scene; null without a mode.
   */
  debugImage(view: ManyLightsViewId): unknown;
  /**
   * Reference mode for `view` (§10, T24): from its next `encodeView` on, its lighting is the mean of up to
   * `REFERENCE_FRAMES` frames of shaded lighting with the filters off, started over whenever the camera moves or cuts.
   * Turning it off cuts the view's history.
   */
  setReference(view: ManyLightsViewId, on: boolean): void;
  /** Measure `view`'s lighting energy (`ManyLightsCounters.energy`) from its next `encodeView` on: one small pass. */
  setEnergy(view: ManyLightsViewId, on: boolean): void;

  dispose(): void;
}
