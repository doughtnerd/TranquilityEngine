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
 *
 * Guards (`engine/tests/babylonImports.test.ts`): nothing here imports Babylon; this folder may import
 * `render/distanceField/` (never the reverse).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import type { ProbeVolumeSource } from "../probeVolume/selection";
import type { DistanceField } from "../distanceField/index";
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

/** What `createGlobalIllumination` (wave 3) takes. */
export interface GlobalIlluminationOptions {
  readonly rules: GiRules;
  /** The field it traces. */
  readonly field: DistanceField;
}

/** One frame of the world's lighting (§4, §5). */
export interface GiFrame {
  /** Where the field is centred (`DistanceFieldFrame.eye`). */
  readonly eye: ArrayLike<number>;
  /** A cut: probe and lighting histories reset. */
  readonly cut: boolean;
  /** The sun's direction toward the light (unit, world) and irradiance (RGB, the frame's units), or null without a sun. */
  readonly sunDirection: ArrayLike<number> | null;
  readonly sunIrradiance: ArrayLike<number> | null;
  /** The sun's angular radius' tangent (the field shadow ray's cone). */
  readonly sunConeTan: number;
  /** The exposure the frame's lighting is pre-multiplied by (0707). */
  readonly preExposure: number;
  /** The environment the sky reads: a cube texture view with mips (the device's own object), or null for black. */
  readonly sky: unknown;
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
  /** Last frame's finished opaque colour with mips (`babylon/sceneColorHistory.ts`, wave 4). */
  readonly sceneColorHistory: unknown;
  /** History is void (a cut, a resize). */
  readonly reset: boolean;
}

/** A view's lighting textures (§6): what opaque materials read at the `irradiance` and `probeReflection` points. */
export interface GiOutputs {
  /** Irradiance, pre-exposed, no albedo (`rg11b10ufloat` where renderable, else `rgba16float`). */
  readonly diffuse: unknown;
  /** Incoming radiance for the pixel's lobe, no BRDF. */
  readonly specular: unknown;
  /** Bumped when either texture is replaced. */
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
}

/**
 * One device's dynamic GI: the port the frame graph's tasks call. Once a frame, after the field's `encodeFrame`:
 * `encodeFrame` (voxel lighting, world probes). Per camera with the pass, before its render pass: `encodeView` (the
 * gather, then reflections), whose results `outputs` names.
 */
export interface GlobalIllumination {
  readonly compiled: Promise<string[]>;
  readonly lost: boolean;

  /** The material table GI reads each frame (set once; the feed writes into it). */
  setMaterials(table: GiMaterialSource): void;
  /** Records the world's lighting update. */
  encodeFrame(encoder: GpuEncoder, frame: GiFrame): void;
  /** Records `view`'s gather and reflections. */
  encodeView(encoder: GpuEncoder, view: GiView): void;
  /** `view`'s lighting textures (null before its first `encodeView`, or at `low`, which has none). */
  outputs(view: number): GiOutputs | null;
  /** The world-probe clipmaps as probe volumes (§5), for the probe-volume readers. */
  readonly probeVolumes: ProbeVolumeSource;
  readonly counters: GiCounters;

  dispose(): void;
}
