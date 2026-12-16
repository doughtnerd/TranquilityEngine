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
import { Color } from "../core/color";
import { parseHex } from "../core/colorSpace";
import { checkFormat } from "../core/formatHeader";
import { formatJson } from "../core/jsonText";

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

/** A profile from its file's values (hex colours). */
function profileOf(
  scatteringColor: string,
  multiplier: number,
  ior: number,
  texturingMode: DiffusionTexturingMode,
  transmission: DiffusionTransmission,
  transmissionTint: string,
  thicknessRange: [number, number],
): DiffusionProfileAsset {
  return {
    scatteringColor: Color.from(scatteringColor),
    multiplier,
    worldScale: 1,
    ior,
    texturingMode,
    diffuseShadingPower: 1,
    borderColor: Color.from("#000000"),
    transmission,
    transmissionTint: Color.from(transmissionTint),
    thicknessRange,
  };
}

const BUILTINS: Readonly<Record<string, () => DiffusionProfileAsset>> = {
  // ADR 0691's skin: red scatters furthest, 3 mm; thick transmission (ears, nostrils) through the shadow map.
  [SKIN_DIFFUSION_PROFILE]: () => profileOf("#d1593a", 3, 1.4, "postScatter", "thick", "#ffffff", [0.2, 5]),
  // Leaves: short scattering, green widest; light through the blade from the thickness map alone, tinted yellow-green.
  [FOLIAGE_DIFFUSION_PROFILE]: () => profileOf("#6fae3c", 0.6, 1.45, "postScatter", "thin", "#c8e67a", [0.05, 0.5]),
  // Paraffin: warm and long (centimetres of glow), soft texture (pre- and post-scatter), thick candles.
  [WAX_DIFFUSION_PROFILE]: () => profileOf("#f0c890", 8, 1.44, "prePostScatter", "thick", "#ffd8a0", [1, 20]),
};

/** What a new profile asset holds: the skin defaults (the table in ADR 0785 §5.1). */
export function defaultDiffusionProfile(): DiffusionProfileAsset {
  return BUILTINS[SKIN_DIFFUSION_PROFILE]!();
}

/** A built-in profile (a copy), or null when `ref` names none. */
export function builtinDiffusionProfile(ref: string): DiffusionProfileAsset | null {
  const make = BUILTINS[ref];
  return make ? make() : null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const KEYS: readonly (keyof DiffusionProfileAsset)[] = ["scatteringColor", "multiplier", "worldScale", "ior", "texturingMode", "diffuseShadingPower", "borderColor", "transmission", "transmissionTint", "thicknessRange"];

/**
 * Read a diffusion profile document. Bad values are reported in `problems` and read as their defaults; a file whose
 * header isn't `DIFFUSION_PROFILE_FORMAT` (`checkFormat`) is the default profile with that error and `ok` false.
 */
export function parseDiffusionProfile(raw: unknown, where = "diffusion profile"): { profile: DiffusionProfileAsset; problems: string[]; ok: boolean } {
  const profile = defaultDiffusionProfile();
  const header = checkFormat(raw, DIFFUSION_PROFILE_FORMAT, where);
  if (!header.ok) return { profile, problems: [header.message], ok: false };
  const o = header.fields;
  const problems: string[] = [];
  for (const key of Object.keys(o)) if (key !== "format" && !KEYS.includes(key as keyof DiffusionProfileAsset)) problems.push(`${where}: unknown field "${key}"; it's ignored.`);

  const color = (key: "scatteringColor" | "borderColor" | "transmissionTint"): void => {
    const v = o[key];
    if (v === undefined) return;
    const rgba = typeof v === "string" ? parseHex(v) : null;
    if (rgba) profile[key] = new Color(rgba[0], rgba[1], rgba[2], rgba[3]);
    else problems.push(`${where}: "${key}" should be a hex colour such as "#d1593a"; using ${profile[key].toHex()}.`);
  };
  const num = (key: "multiplier" | "worldScale" | "ior" | "diffuseShadingPower", ok: (n: number) => boolean, expected: string): void => {
    const v = o[key];
    if (v === undefined) return;
    if (typeof v === "number" && Number.isFinite(v) && ok(v)) profile[key] = v;
    else problems.push(`${where}: "${key}" should be ${expected}; using ${profile[key]}.`);
  };
  color("scatteringColor");
  num("multiplier", (n) => n >= 0, "a number of millimetres, 0 or more");
  num("worldScale", (n) => n > 0, "a number of metres per world unit, above 0");
  num("ior", (n) => n >= 1, "an index of refraction, 1 or more");
  if (o.texturingMode !== undefined) {
    if (DIFFUSION_TEXTURING_MODES.includes(o.texturingMode as DiffusionTexturingMode)) profile.texturingMode = o.texturingMode as DiffusionTexturingMode;
    else problems.push(`${where}: unknown texturingMode ${JSON.stringify(o.texturingMode)} (postScatter or prePostScatter); using "${profile.texturingMode}".`);
  }
  num("diffuseShadingPower", (n) => n > 0, "a number above 0");
  color("borderColor");
  if (o.transmission !== undefined) {
    if (DIFFUSION_TRANSMISSIONS.includes(o.transmission as DiffusionTransmission)) profile.transmission = o.transmission as DiffusionTransmission;
    else problems.push(`${where}: unknown transmission ${JSON.stringify(o.transmission)} (thick, thin or none); using "${profile.transmission}".`);
  }
  color("transmissionTint");
  const range = o.thicknessRange;
  if (range !== undefined) {
    const good = Array.isArray(range) && range.length === 2 && range.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) && (range[0] as number) <= (range[1] as number);
    if (good) profile.thicknessRange = [range[0] as number, range[1] as number];
    else problems.push(`${where}: "thicknessRange" should be two millimetre values [min, max], 0 ≤ min ≤ max; using [${profile.thicknessRange.join(", ")}].`);
  }
  return { profile, problems, ok: true };
}

/** The profile as its file's JSON object (format first; every field written, colours as hex). */
export function diffusionProfileJSON(profile: DiffusionProfileAsset): Record<string, unknown> {
  return {
    format: DIFFUSION_PROFILE_FORMAT,
    scatteringColor: profile.scatteringColor.toHex(),
    multiplier: profile.multiplier,
    worldScale: profile.worldScale,
    ior: profile.ior,
    texturingMode: profile.texturingMode,
    diffuseShadingPower: profile.diffuseShadingPower,
    borderColor: profile.borderColor.toHex(),
    transmission: profile.transmission,
    transmissionTint: profile.transmissionTint.toHex(),
    thicknessRange: [profile.thicknessRange[0], profile.thicknessRange[1]],
  };
}

/** The profile as file text (`formatJson`). */
export function formatDiffusionProfile(profile: DiffusionProfileAsset): string {
  return formatJson(diffusionProfileJSON(profile));
}
