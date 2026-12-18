/**
 * The many-lights rules (ADR 0783 §2, §4, §9): what each `manyLights` quality of a tier runs, which Lights the light
 * table holds, and `LightShadowMethod`. Pure and renderer-neutral: the Babylon feed (`babylon/manyLightsFeed.ts`) and
 * the module (`render/manyLights/`) read them; the tests check every quality.
 */
import type { ScreenEffectQuality } from "../../core/graphics";

/**
 * How a Light is shadowed when its camera samples local lights (ADR 0783 §4, Unreal's per-light Shadow Method):
 * `shadowMap` lights are first in line for a virtual shadow map's slot (0782), `traced` lights never take one (their
 * samples are traced through the screen and, with M6, the distance field), `auto` follows 0782's nearest-first rule.
 * No effect on WebGL2 or with the tier's `manyLights` off.
 */
export type LightShadowMethod = "auto" | "shadowMap" | "traced";
export const LIGHT_SHADOW_METHODS: readonly LightShadowMethod[] = ["auto", "shadowMap", "traced"];

/** A `manyLights` quality that runs the pass. */
export type ManyLightsLevel = Exclude<ScreenEffectQuality, "off">;

/** How volumetric fog is lit by local lights at a quality (§7): today's 8 nearest, unshadowed, or sampled per froxel. */
export type ManyLightsFog = "nearest" | "sampled";

/** What one `manyLights` quality runs (§9's table, corrected by the owner's GPU results D35 and D37). */
export interface ManyLightsTier {
  /** Sample pixels: 2 is one pixel of each 2 × 2 (rotating over 4 frames), 1 every pixel (§3). */
  readonly sampleStride: 1 | 2;
  /** Samples each sample pixel picks. */
  readonly samples: number;
  /** Whether pixels share their neighbours' rays (below one ray per pixel, the talk's p. 31). */
  readonly sharedRays: boolean;
  /** Hierarchical screen-trace steps before M6's distance field (the whole ray; D35). */
  readonly screenSteps: number;
  /** Hierarchical screen-trace steps once the distance field answers past its first voxels (short rays). */
  readonly screenStepsWithField: number;
  /** Lights a tile's visible list keeps (§3). */
  readonly listLights: number;
  /** Lights of the pixel's grid cell weighed besides the list (every N-th, §3). */
  readonly gridLights: number;
  /** Taps of the sparse spatial filter (§5). */
  readonly spatialTaps: number;
  /** How fog is lit (§7). */
  readonly fog: ManyLightsFog;
  /** Samples per sampling froxel when `fog` is `sampled`, else 0. */
  readonly volumeSamples: number;
  /** The light count the grid's index pool is sized for (D37). */
  readonly sizedForLights: number;
  /** The most lights one grid cell keeps (D37): past it a cell's list is cut and counted. */
  readonly cellLights: number;
  /** Index-pool entries per grid cell (average over the view): the pool is the view's cells × this (D37, `lightGrid.ts`). */
  readonly poolPerCell: number;
}

/** What `holdsLight` needs of a Light. */
export interface ManyLightCandidate {
  /** `Light.type`. */
  readonly type: string;
  /** The Light's component and node are enabled. */
  readonly enabled: boolean;
  /** `Light.cullingMask` (ADR 0696); -1 is every layer. */
  readonly cullingMask: number;
  /** `Light.bakeMode`. */
  readonly bakeMode: string;
  /** The scene's lightmaps are loaded (a `baked` light then lights nothing at runtime, `lighting.ts:581-583`). */
  readonly lightmapsActive: boolean;
}

/**
 * Whether the light table holds a Light (§2): every enabled point, spot and area Light whose culling mask is every layer
 * and that the rig lights at runtime. A light with a restricted mask stays a forward light (the pass can't tell a pixel's
 * layer); a `baked` light with lightmaps loaded lights nothing. `castShadows` only decides whether its samples trace.
 */
export function holdsLight(c: ManyLightCandidate): boolean {
  if (!c.enabled) return false;
  if (c.type !== "point" && c.type !== "spot" && c.type !== "area") return false;
  if ((c.cullingMask | 0) !== -1) return false;
  return !(c.bakeMode === "baked" && c.lightmapsActive);
}

/**
 * Each quality's settings (ADR 0783 §9 as corrected by the owner's GPU results, decisions D35 and D37):
 * - Screen traces are hierarchical (D35: 0.33 ms for 1.6 M rays at 16 steps against 1.18 ms linear, 12 % unresolved
 *   against 52 %). `medium` runs the measured 16 steps (the record's 24 and 32 were set before D35).
 * - The grid caps each cell's list (D37: at 4,000 lights 32k cells overflowed a 1 M pool and the grid took 1.06 ms).
 *   `medium` (High's default) is sized for 1,000 lights, `high` (Ultra's) for 2,000: the measured mean was 11 lights a
 *   cell at 520 lights and 16.4 at 1,000, so the pool holds about 1.5 × that per cell.
 * - Samples are taken on a 2 × 2 grid at every quality, 4 a sample pixel at `medium` and `high`: one ray per pixel, as
 *   Unreal's MegaLights at all its scalability levels (`r.MegaLights.DownsampleFactor` 2, `NumSamplesPerPixel` 4).
 *   `high` once sampled every pixel twice (2 rays a pixel): 4.7 of a 37 ms Ultra frame in the Night City bench, for
 *   twice Unreal's budget. `high` keeps its longer traces, larger lists and wider denoise.
 */
export const MANY_LIGHTS_TIERS: Readonly<Record<ManyLightsLevel, ManyLightsTier>> = Object.freeze({
  low: Object.freeze({ sampleStride: 2, samples: 2, sharedRays: true, screenSteps: 12, screenStepsWithField: 8, listLights: 8, gridLights: 8, spatialTaps: 8, fog: "nearest", volumeSamples: 0, sizedForLights: 500, cellLights: 32, poolPerCell: 16 }),
  medium: Object.freeze({ sampleStride: 2, samples: 4, sharedRays: false, screenSteps: 16, screenStepsWithField: 8, listLights: 16, gridLights: 16, spatialTaps: 8, fog: "sampled", volumeSamples: 1, sizedForLights: 1000, cellLights: 64, poolPerCell: 24 }),
  high: Object.freeze({ sampleStride: 2, samples: 4, sharedRays: false, screenSteps: 24, screenStepsWithField: 12, listLights: 16, gridLights: 32, spatialTaps: 12, fog: "sampled", volumeSamples: 2, sizedForLights: 2000, cellLights: 128, poolPerCell: 48 }),
} as const satisfies Record<ManyLightsLevel, ManyLightsTier>);

/** The settings of a tier's `manyLights` quality, or null at `off`. */
export function manyLightsTier(quality: ScreenEffectQuality): ManyLightsTier | null {
  return quality === "off" ? null : MANY_LIGHTS_TIERS[quality];
}

/** Rays per internal pixel a quality traces: samples ÷ the pixels each sample pixel serves (§9). */
export function raysPerPixel(t: ManyLightsTier): number {
  return t.samples / (t.sampleStride * t.sampleStride);
}

/** What decides whether a camera runs the pass (§1, §6). */
export interface ManyLightsContext {
  /** The tier's `manyLights`. */
  readonly quality: ScreenEffectQuality;
  /** The tier's `antialias`: the pass needs the upscaler's `taa` to finish its noise. */
  readonly antialias: string;
  /** The renderer is WebGPU, not in compatibility mode. */
  readonly webgpu: boolean;
  /** The camera is perspective, not multisampled, and renders at the camera's own size (not a probe or render texture). */
  readonly eligibleCamera: boolean;
}

/** The quality a camera runs the pass at, or null when it keeps the clustered loop (WebGL2, off, no TAA, other cameras). */
export function manyLightsLevel(c: ManyLightsContext): ManyLightsLevel | null {
  if (c.quality === "off" || !c.webgpu || c.antialias !== "taa" || !c.eligibleCamera) return null;
  return c.quality;
}
