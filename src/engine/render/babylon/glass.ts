/**
 * Thin glass (ADR 0764): how a PBR material with the physical shader's `transmission` shows what is behind it. Babylon's
 * sub-surface refraction, with no refraction texture, refracts the scene's environment (`scene.environmentTexture`), so
 * a window showed a flat probe colour instead of the street. Glass here is a transparent surface instead, as Unity's
 * and Unreal's thin translucent glass is: alpha-blended, the transmission (less what the volume absorbs over its
 * thickness) the share of the background that shows through, with Babylon's radiance and specular over alpha keeping
 * reflections and highlights (Fresnel included) visible over the see-through (added over it in nits, not by raising
 * the alpha: ADR 0778, `babylonShaderFixes.ts`). Babylon's own refraction stays off.
 *
 * ADR 0779 §2 step 8: glass is transmissive. It draws in the transmissive queue, after the camera's scene colour copy,
 * and refracts that copy by its IOR and thickness, blurred by its roughness (`refraction.ts`); with a thickness near 0
 * (thin glass) it looks as it blended before.
 *
 * The material's own opacity and blend (its colour's alpha and alpha mode) are kept beside it, so a renderer's copy
 * can start again from them (`unglazed`), and a material can stop being glass.
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Surface } from "../renderQueue";
import { resolveSurface, surfaceOf, type SurfaceRule } from "../surfaceRules";
import { stampSurface } from "./queues";
import { attachRefraction } from "./refraction";
import { surfaceRuleOf } from "./surfaceState";

/** A glass material's transmission and the opacity and blend it has without the glass (one record per material, set in place). */
interface Glass {
  transmission: number;
  alpha: number;
  transparencyMode: number | null;
}

const glasses = new WeakMap<PBRMaterial, Glass>();

/** What `unglazed` answers for a material that isn't glass, set in place. */
const bare = { alpha: 0.5, transparencyMode: null as number | null };

/**
 * The opacity and blend a material has without its glass: what `setGlass` kept, or its own when it isn't glass. Read it
 * at once: the answer for a material that isn't glass is one record, set again on the next call (a copy whose overrides
 * are applied every frame then allocates nothing).
 */
export function unglazed(m: PBRMaterial): { readonly alpha: number; readonly transparencyMode: number | null } {
  const kept = glasses.get(m);
  if (kept) return kept;
  bare.alpha = m.alpha;
  bare.transparencyMode = m.transparencyMode;
  return bare;
}

/** The transmission a material draws with as glass, 0 when it isn't glass. */
export const glassTransmission = (m: PBRMaterial): number => glasses.get(m)?.transmission ?? 0;

/**
 * The share of light that passes through the glass's volume: the attenuation colour (linear) at its distance, raised
 * to the thickness over that distance per channel (glTF's KHR_materials_volume, Beer-Lambert), as a luminance.
 */
function volumeTransmittance(m: PBRMaterial): number {
  const s = m.subSurface;
  const distance = s.tintColorAtDistance;
  if (!(distance > 0) || !Number.isFinite(distance)) return 1;
  const d = Math.max(s.maximumThickness, 0) / distance;
  const c = s.tintColor;
  const channel = (v: number): number => Math.pow(Math.min(Math.max(v, 0), 1), d);
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/**
 * Makes `m` thin glass with `transmission` (above 0), or stops it being glass (0). `alpha` and `transparencyMode` are the
 * material's own opacity and blend (default: `m`'s now, so set them first, from `unglazed` of the material a copy is made
 * from); `m` gets them, or the glass's over them, once: a copy whose overrides are applied again every frame then changes
 * no state, and no submesh drawn with it goes dirty. The thickness and attenuation are read from Babylon's sub-surface
 * fields, where the physical layers keep them (`setPhysicalLayers`, `setPhysicalExtras`), so set those first too. Glass
 * blends: it sorts with the transparent surfaces, writes no depth and casts no shadow (Babylon's shadow maps leave
 * blended surfaces out).
 */
export function setGlass(m: PBRMaterial, transmission: number, alpha = m.alpha, transparencyMode: number | null = m.transparencyMode): void {
  m.subSurface.isRefractionEnabled = false;
  if (!(transmission > 0)) {
    glasses.delete(m);
    m.alpha = alpha;
    m.transparencyMode = transparencyMode;
    return;
  }
  let own = glasses.get(m);
  if (own) {
    own.transmission = transmission;
    own.alpha = alpha;
    own.transparencyMode = transparencyMode;
  } else glasses.set(m, (own = { transmission, alpha, transparencyMode }));
  const through = Math.min(transmission, 1) * volumeTransmittance(m);
  m.alpha = alpha * (1 - through);
  m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  m.alphaMode = Constants.ALPHA_COMBINE;
  m.useRadianceOverAlpha = true;
  m.useSpecularOverAlpha = true;
  // ADR 0779 §2 step 8, §3: glass is a transmissive surface with the material's priority: it draws in the transmissive
  // queue, over the scene colour copy, which it refracts (`refraction.ts`).
  stampSurface(m, glassSurface(surfaceRuleOf(m)));
  attachRefraction(m, true);
}

/** The surface of glass made from a material authored with `rule` (none: priority 0). */
const glassSurface = (rule: SurfaceRule | undefined): Surface =>
  rule ? resolveSurface(rule, { alpha: 1, glass: true }) : surfaceOf("transparent", "alpha", false, 0, true);
