/**
 * Diffusion profile assets (ADR 0785 §5.1, HDRP's Diffusion Profile): `*.diffusion.json` files (format
 * `myco.diffusion@1`, asset kind `diffusion`) saying how far light travels under a surface, per colour channel, and how
 * it is transmitted. Skin, eye and `subsurface` materials reference one (`diffusionProfile`); a skin material without one
 * keeps its inline `scatteringColor` and `scatteringRadius` as an anonymous profile. Renderer-neutral: the format (types,
 * defaults, the built-in profiles, parse, write). The frame's profile table is `render/subsurface.ts`'s. Nothing here
 * throws once built: a bad value is reported and replaced by its default.
 *
 * **File layout** (the skin defaults):
 * ```json
 * { "format": "myco.diffusion@1", "scatteringColor": "#d1593a", "multiplier": 3, "worldScale": 1, "ior": 1.4,
 *   "texturingMode": "postScatter", "diffuseShadingPower": 1, "borderColor": "#000000", "transmission": "thick",
 *   "transmissionTint": "#ffffff", "thicknessRange": [0.2, 5] }
 * ```
 * Colours are written as hex (sRGB), as materials write them. A field left out reads its default.
 */
import type { Color } from "../core/color";

export const DIFFUSION_PROFILE_FORMAT = "myco.diffusion@1";

/**
 * Where the albedo goes (HDRP's Texturing Mode): `postScatter` multiplies it after the blur only (a sharp texture);
 * `prePostScatter` applies √albedo before and after (softer).
 */
export type DiffusionTexturingMode = "postScatter" | "prePostScatter";
export const DIFFUSION_TEXTURING_MODES: readonly DiffusionTexturingMode[] = ["postScatter", "prePostScatter"];

/**
 * How light passes through (HDRP's Transmission Mode): `thick` takes thickness from the shadow map where there is one,
 * else the thickness map; `thin` the thickness map only (leaves, ears); `none` transmits nothing.
 */
export type DiffusionTransmission = "thick" | "thin" | "none";
export const DIFFUSION_TRANSMISSIONS: readonly DiffusionTransmission[] = ["thick", "thin", "none"];

/** A diffusion profile asset (ADR 0785 §5.1). */
export interface DiffusionProfileAsset {
  /** Per-channel shape: each channel's scattering distance is `multiplier` × this colour's channel (linear). */
  scatteringColor: Color;
  /** Millimetres: the scattering distance of a channel whose colour is 1. */
  multiplier: number;
  /** Metres per world unit, for this profile only (HDRP's World Scale). Above 0. */
  worldScale: number;
  /** Index of refraction: sets the dielectric F0 of materials using it, unless the material sets `specularIntensity`. */
  ior: number;
  texturingMode: DiffusionTexturingMode;
  /** The exponent on N·L, for strongly scattering surfaces (1: none). */
  diffuseShadingPower: number;
  /** What a blur sample landing on another profile's pixel contributes (HDRP's border attenuation colour; black occludes). */
  borderColor: Color;
  transmission: DiffusionTransmission;
  /** Tints transmitted light. */
  transmissionTint: Color;
  /** Millimetres the thickness map's 0 and 1 stand for (HDRP's Thickness Remap). */
  thicknessRange: [number, number];
}

/** The built-in profiles' references (ADR 0785 §5.1): skin (ADR 0691's defaults), foliage (thin, short and green), wax. */
export const SKIN_DIFFUSION_PROFILE = "builtin:diffusion/skin";
export const FOLIAGE_DIFFUSION_PROFILE = "builtin:diffusion/foliage";
export const WAX_DIFFUSION_PROFILE = "builtin:diffusion/wax";
export const BUILTIN_DIFFUSION_PROFILES: readonly string[] = [SKIN_DIFFUSION_PROFILE, FOLIAGE_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE];

/** What a new profile asset holds: the skin defaults (the table in ADR 0785 §5.1). */
export function defaultDiffusionProfile(): DiffusionProfileAsset {
  throw new Error("defaultDiffusionProfile: not built (ADR 0785 T8)");
}

/** A built-in profile (a copy), or null when `ref` names none. */
export function builtinDiffusionProfile(ref: string): DiffusionProfileAsset | null {
  throw new Error("builtinDiffusionProfile: not built (ADR 0785 T8)");
}

/**
 * Read a diffusion profile document. Bad values are reported in `problems` and read as their defaults; a file whose
 * header isn't `DIFFUSION_PROFILE_FORMAT` (`checkFormat`) is the default profile with that error and `ok` false.
 */
export function parseDiffusionProfile(raw: unknown, where = "diffusion profile"): { profile: DiffusionProfileAsset; problems: string[]; ok: boolean } {
  throw new Error("parseDiffusionProfile: not built (ADR 0785 T8)");
}

/** The profile as its file's JSON object (format first; every field written, colours as hex). */
export function diffusionProfileJSON(profile: DiffusionProfileAsset): Record<string, unknown> {
  throw new Error("diffusionProfileJSON: not built (ADR 0785 T8)");
}

/** The profile as file text (`formatJson`). */
export function formatDiffusionProfile(profile: DiffusionProfileAsset): string {
  throw new Error("formatDiffusionProfile: not built (ADR 0785 T8)");
}
