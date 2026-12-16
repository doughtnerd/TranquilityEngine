/**
 * The `subsurface` built-in shader (ADR 0785 §5.2) on Babylon's PBR material: `lit` plus a diffusion profile, a
 * subsurface mask (a 0–1 value times a map's red), the thickness map and a mode. For marble, wax, jade, leaves, ears
 * and candles. It runs the skin plugin (`skinMaterial.ts`) without the dual lobe:
 *
 * - **`scatter`:** the material joins the scene's subsurface materials and writes its diffuse light into the diffuse
 *   target with its profile id and mask (`subsurfaceOutput.ts`), so the subsurface pass blurs it by the profile; on the
 *   tier without the pass it is shaded pre-integrated (Penner) from the profile's distances, as skin. The profile's
 *   transmission goes through Babylon's translucency (light from behind only).
 * - **`transmission`:** HDRP's Translucent material: the profile's transmission alone. No blur and no pre-integration;
 *   the material stays out of the subsurface pass, so a forest of leaves costs the pass nothing.
 *
 * **Transmission** (the profile's `transmission`): `none` transmits nothing; `thin` reads the thickness map (green,
 * glTF's layout) remapped by the profile's `thicknessRange`; `thick` should add the thickness the sun's or a spot's
 * shadow map sees (ADR 0785 §5.3), but Babylon's per-light shadow code is reached only through the `lightShadow`
 * point, which the contact-shadow plugin owns, and WebGL2's PCF shadow maps can't be read as depth: `thick` reads the
 * thickness map as `thin` does, until that point carries the lookup.
 *
 * Not public API (ADR 0010).
 */
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { SubsurfaceMode } from "../../scene/material";
import type { DiffusionProfile } from "../subsurface";
import { DEFAULT_SKIN_PARAMS, setSkin, skinPlugin } from "./skinMaterial";

/** A `subsurface` material's values, as the plugin takes them. */
export interface SubsurfaceParams {
  /** The material's profile (resolved; the built-in Skin profile when it names none). */
  readonly profile: DiffusionProfile;
  /** How much of the blur applies, 0–1 (times the mask map's red). */
  readonly mask: number;
  readonly mode: SubsurfaceMode;
  /** A graph computes the mask per pixel (its Subsurface Mask connected). */
  readonly perPixel?: boolean;
}

/**
 * @internal Make `m` a `subsurface` material with `params` (the skin plugin with no dual lobe), or plain PBR again
 * (null). The profile's colour and multiplier stand in for the inline scattering (the plugin reads the profile).
 */
export function setSubsurface(m: PBRMaterial, params: SubsurfaceParams | null): void {
  if (!params) {
    setSkin(m, null);
    return;
  }
  const p = params.profile;
  setSkin(m, {
    ...DEFAULT_SKIN_PARAMS,
    scatteringColor: [p.color[0], p.color[1], p.color[2]],
    scatteringRadius: p.multiplier,
    translucency: 0,
    lobeMix: 0,
    profile: p,
    subsurface: { mask: params.mask, mode: params.mode, perPixel: params.perPixel },
  });
}

/** @internal A `subsurface` material's mask map (red), or none. */
export function setSubsurfaceMaskMap(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = skinPlugin(m);
  if (p) p.maskMap = tex;
}
