/**
 * A material's `diffusionProfile` reference resolved (ADR 0785 §5.2), renderer-neutral: "" for none (a skin or eye
 * material then keeps its inline scattering as an anonymous profile), a built-in profile (`builtin:diffusion/skin`,
 * `…/foliage`, `…/wax`: `scene/diffusionProfile.ts`), or a project file (`*.diffusion.json`) read through the caller's
 * reader. A reference that can't be used resolves to null with a problem to show; the material then draws as it would
 * without one. Material builds call this once per build, and stamp the file (`file`) so an edit rebuilds them.
 */
import { normalizeAssetPath } from "../scene/assetPath";
import { builtinDiffusionProfile, parseDiffusionProfile, type DiffusionProfileAsset } from "../scene/diffusionProfile";
import { diffusionProfileOf, type DiffusionProfile } from "./subsurface";

/** A profile reference resolved: the asset (with its `ior`) and its frame-table form (linear colours). */
export interface ResolvedDiffusionProfile {
  readonly asset: DiffusionProfileAsset;
  readonly profile: DiffusionProfile;
}

/** The project file a `diffusionProfile` reference names (no `asset:`), or null for none or a built-in profile. */
export function diffusionProfileFile(ref: string): string | null {
  if (!ref || ref.startsWith("builtin:")) return null;
  return normalizeAssetPath(ref) || null;
}

/**
 * Resolve `ref` (a material's `diffusionProfile`), reading a project file with `read` (undefined when missing).
 * `where` names the material in the problem. Never throws.
 */
export function resolveDiffusionProfile(ref: string, read: (path: string) => unknown, where = "material"): { resolved: ResolvedDiffusionProfile | null; problems: string[] } {
  if (!ref) return { resolved: null, problems: [] };
  if (ref.startsWith("builtin:")) {
    const asset = builtinDiffusionProfile(ref);
    if (!asset) return { resolved: null, problems: [`${where}: there is no built-in diffusion profile "${ref}"; it draws without one.`] };
    return { resolved: { asset, profile: diffusionProfileOf(asset) }, problems: [] };
  }
  const file = diffusionProfileFile(ref)!;
  const raw = read(file);
  if (raw === undefined) return { resolved: null, problems: [`${where}: diffusion profile "${file}" isn't in the project; it draws without one.`] };
  const parsed = parseDiffusionProfile(raw, file);
  if (!parsed.ok) return { resolved: null, problems: [...parsed.problems.map((p) => `${where}: ${p}`)] };
  return { resolved: { asset: parsed.profile, profile: diffusionProfileOf(parsed.profile) }, problems: parsed.problems };
}
