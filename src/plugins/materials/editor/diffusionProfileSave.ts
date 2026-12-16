// "Save as profile" in the material inspector (ADR 0785 §5.2): a material's diffusion profile as a new
// `*.diffusion.json` file beside the material, which the material then names. The profile saved is the one the
// material draws with: the one it names (a built-in or a file, copied), else its inline scattering colour and radius over
// the default profile's other values (the `subsurface` shader names none: the built-in Skin profile).
import { resolveDiffusionProfile } from "../../../engine/render/diffusionProfiles";
import { builtinDiffusionProfile, defaultDiffusionProfile, formatDiffusionProfile, SKIN_DIFFUSION_PROFILE, type DiffusionProfileAsset } from "../../../engine/scene/diffusionProfile";
import type { MaterialSettings } from "../../../engine/scene/material";

/** The file name ending a profile asset takes. */
export const DIFFUSION_PROFILE_SUFFIX = ".diffusion.json";

/** The profile `settings` draws with, as a profile asset to save; `read` reads a project file (undefined when missing). */
export function profileToSave(settings: MaterialSettings, read: (path: string) => unknown): DiffusionProfileAsset {
  const named = resolveDiffusionProfile(settings.diffusionProfile, read).resolved;
  if (named) return named.asset;
  if (settings.shader === "subsurface") return builtinDiffusionProfile(SKIN_DIFFUSION_PROFILE)!;
  return { ...defaultDiffusionProfile(), scatteringColor: settings.scatteringColor, multiplier: Math.max(0, settings.scatteringRadius) };
}

/** The new profile file's name for the material at `materialPath`: the material's name with the profile ending. */
export function profileFileName(materialPath: string): string {
  const name = materialPath.slice(materialPath.lastIndexOf("/") + 1).replace(/\.material\.json$/i, "");
  return `${name}${DIFFUSION_PROFILE_SUFFIX}`;
}

/** The new profile file's text. */
export const profileText = (settings: MaterialSettings, read: (path: string) => unknown): string => formatDiffusionProfile(profileToSave(settings, read));
