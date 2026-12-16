// The diffusion profile asset editor's logic (ADR 0785 §5.1): the rows of the field table, and the one edit it makes
// (set a value), as pure functions over `DiffusionProfileAsset`. Each value is held to what the file format accepts
// (`parseDiffusionProfile`: a multiplier of 0 or more, a world scale above 0, an IOR of 1 or more, a shading power above 0,
// a thickness range with min at most max), so an edit never writes a file the reader would report and replace. The Inspector
// view (`DiffusionProfileInspector.tsx`) renders these rows.
import { Color } from "../../../engine/core/color";
import {
  DIFFUSION_TEXTURING_MODES,
  DIFFUSION_TRANSMISSIONS,
  defaultDiffusionProfile,
  formatDiffusionProfile,
  parseDiffusionProfile,
  type DiffusionProfileAsset,
  type DiffusionTexturingMode,
  type DiffusionTransmission,
} from "../../../engine/scene/diffusionProfile";
import type { AssetFormat } from "../../../editor/sdk";

/** The `diffusion` asset kind's format (ADR 0233): what the document, a new file and the Inspector are made from. */
export const diffusionProfileFormat: AssetFormat<DiffusionProfileAsset> = {
  parse(raw, path) {
    if (raw === undefined) return { value: defaultDiffusionProfile(), problems: [] };
    const { profile, problems } = parseDiffusionProfile(raw, path);
    return { value: profile, problems: problems.map((message) => ({ message })) };
  },
  format: formatDiffusionProfile,
  empty: defaultDiffusionProfile, // a new profile is the skin defaults
  writeDelay: 150,
};

/** The shortest world scale and shading power an edit writes: the fields are above 0, and 0 is no value. */
export const MIN_WORLD_SCALE = 0.001;
export const MIN_SHADING_POWER = 0.01;
/** The lowest index of refraction (vacuum). */
export const MIN_IOR = 1;

type ColorKey = "scatteringColor" | "borderColor" | "transmissionTint";
type NumberKey = "multiplier" | "worldScale" | "ior" | "diffuseShadingPower";

/** One row of the profile's editor: a field of §5.1's table. */
export type DiffusionRow =
  | { readonly control: "color"; readonly key: ColorKey; readonly label: string; readonly hint: string }
  | { readonly control: "number"; readonly key: NumberKey; readonly label: string; readonly hint: string; readonly step: number; readonly min: number }
  | { readonly control: "choice"; readonly key: "texturingMode" | "transmission"; readonly label: string; readonly hint: string; readonly options: readonly (readonly [string, string])[] }
  | { readonly control: "range"; readonly key: "thicknessRange"; readonly label: string; readonly hint: string; readonly step: number };

/** The texturing modes as their select shows them. */
export const TEXTURING_LABELS: Readonly<Record<DiffusionTexturingMode, string>> = { postScatter: "Post scatter (sharp texture)", prePostScatter: "Pre and post scatter (softer)" };
/** The transmission modes as their select shows them. */
export const TRANSMISSION_LABELS: Readonly<Record<DiffusionTransmission, string>> = { thick: "Thick (shadow map thickness)", thin: "Thin (thickness map only)", none: "None" };

/** Every field of the profile (ADR 0785 §5.1's table), in the table's order. */
export const DIFFUSION_ROWS: readonly DiffusionRow[] = [
  { control: "color", key: "scatteringColor", label: "Scattering Color", hint: "Per-channel shape: each channel's scattering distance is the multiplier times this colour's channel" },
  { control: "number", key: "multiplier", label: "Multiplier", hint: "Scattering distance scale, in millimetres", step: 0.1, min: 0 },
  { control: "number", key: "worldScale", label: "World Scale", hint: "Metres per world unit, for this profile only", step: 0.1, min: MIN_WORLD_SCALE },
  { control: "number", key: "ior", label: "IOR", hint: "Index of refraction: sets the dielectric F0 of materials using it, unless the material sets Specular Intensity", step: 0.01, min: MIN_IOR },
  { control: "choice", key: "texturingMode", label: "Texturing Mode", hint: "Where the albedo goes: after the blur only (a sharp texture), or its square root before and after (softer)", options: DIFFUSION_TEXTURING_MODES.map((m) => [m, TEXTURING_LABELS[m]] as const) },
  { control: "number", key: "diffuseShadingPower", label: "Diffuse Shading Power", hint: "The exponent on N·L, for strongly scattering surfaces (1 is none)", step: 0.05, min: MIN_SHADING_POWER },
  { control: "color", key: "borderColor", label: "Border Color", hint: "What a blur sample landing on another profile's pixel contributes (black occludes)" },
  { control: "choice", key: "transmission", label: "Transmission", hint: "How light passes through: thickness from the shadow map where there is one (thick), the thickness map only (thin, for leaves and ears), or nothing", options: DIFFUSION_TRANSMISSIONS.map((m) => [m, TRANSMISSION_LABELS[m]] as const) },
  { control: "color", key: "transmissionTint", label: "Transmission Tint", hint: "Tints transmitted light" },
  { control: "range", key: "thicknessRange", label: "Thickness Range", hint: "What the thickness map's 0 and 1 stand for, in millimetres (minimum, maximum)", step: 0.1 },
];

const finite = (n: number, fallback: number) => (Number.isFinite(n) ? n : fallback);

/** `patch` held to what the file accepts: colours and choices pass; a number below its floor is raised to it. */
function held(profile: DiffusionProfileAsset, patch: Partial<DiffusionProfileAsset>): Partial<DiffusionProfileAsset> {
  const out: Partial<DiffusionProfileAsset> = { ...patch };
  if (patch.multiplier !== undefined) out.multiplier = Math.max(0, finite(patch.multiplier, profile.multiplier));
  if (patch.worldScale !== undefined) out.worldScale = Math.max(MIN_WORLD_SCALE, finite(patch.worldScale, profile.worldScale));
  if (patch.ior !== undefined) out.ior = Math.max(MIN_IOR, finite(patch.ior, profile.ior));
  if (patch.diffuseShadingPower !== undefined) out.diffuseShadingPower = Math.max(MIN_SHADING_POWER, finite(patch.diffuseShadingPower, profile.diffuseShadingPower));
  if (patch.thicknessRange !== undefined) {
    const lo = Math.max(0, finite(patch.thicknessRange[0], profile.thicknessRange[0]));
    const hi = Math.max(0, finite(patch.thicknessRange[1], profile.thicknessRange[1]));
    out.thicknessRange = [lo, Math.max(lo, hi)]; // min above max is no range
  }
  return out;
}

/** The profile with `patch` applied, each value held to what the file accepts. The colours are copied, so a profile never shares one with the one before it. */
export function patchProfile(profile: DiffusionProfileAsset, patch: Partial<DiffusionProfileAsset>): DiffusionProfileAsset {
  const next = { ...profile, ...held(profile, patch) };
  next.scatteringColor = Color.from(next.scatteringColor);
  next.borderColor = Color.from(next.borderColor);
  next.transmissionTint = Color.from(next.transmissionTint);
  next.thicknessRange = [next.thicknessRange[0], next.thicknessRange[1]];
  return next;
}

/**
 * The profile with the thickness range's `end` (0 the minimum, 1 the maximum) set to `value`: the other end follows when
 * the pair would cross (min above max is no range), so typing a minimum past the maximum raises the maximum with it.
 */
export function setThickness(profile: DiffusionProfileAsset, end: 0 | 1, value: number): DiffusionProfileAsset {
  const v = Math.max(0, finite(value, profile.thicknessRange[end]));
  const [lo, hi] = profile.thicknessRange;
  const range: [number, number] = end === 0 ? [v, Math.max(v, hi)] : [Math.min(lo, v), v];
  return patchProfile(profile, { thicknessRange: range });
}

/** Whether two profiles write the same file (an edit that changes nothing makes no undo step). */
export const sameProfile = (a: DiffusionProfileAsset, b: DiffusionProfileAsset): boolean => formatDiffusionProfile(a) === formatDiffusionProfile(b);
