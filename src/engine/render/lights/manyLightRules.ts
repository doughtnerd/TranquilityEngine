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
  /** Whether a ray is shared with neighbours (below one ray per pixel, the talk's p. 31). */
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
  /** Index-pool entries per grid cell (average over the view), so the pool is `cells × poolPerCell` (D37). */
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
