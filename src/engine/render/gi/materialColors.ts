/**
 * A material's two colours for indirect light (ADR 0784 §4, T23): the albedo a surface reflects bounced light with and
 * the radiance it emits, linear RGB. One rule for the lightmap baker (`plugins/lightmaps/editor/sceneInputs.ts`, whose
 * constant colours this was) and for dynamic GI's material rows (`gi/materials.ts`, fed by `babylon/giMaterialFeed.ts`).
 * Pure; renderer-neutral, no Babylon. Internal: not public API.
 *
 * - **Constant colours** (`materialColors`, the baker's rule moved here): a material asset's colour and emission,
 *   sRGB-decoded, emission times `emissionIntensity`. A model's own material (`surfaceColors`) is linear already.
 * - **Textures** (dynamic GI only; the baker reads its textures per texel): a texture's mean colour (`textureMean`),
 *   computed once per texture from its pixels, multiplies the constant colour, as the material multiplies them per
 *   texel. A texture whose mean isn't known yet (still loading) counts as white.
 * - **Unlit** materials emit their colour and reflect nothing (Babylon draws them so: the colour is the pixel).
 * - **Several materials on one instance** (§4): their area-weighted mean (`GiColorMix`). Opacity is 1 for opaque
 *   materials and the mean coverage (colour alpha × texture alpha) for cutout and blended ones.
 *
 * Reference: Lumen (Wright, Narkowicz, Kelly, SIGGRAPH 2022) p. 80 (voxel lighting averages a mesh's surface into its
 * voxels: one colour per face); Unreal's documentation, "Lumen Technical Details" (hit lighting reads the surface's
 * albedo and emissive only).
 */
import { srgbToLinear } from "../../core/colorSpace";
import type { MaterialSettings } from "../../scene/material";
import type { SurfaceInfo } from "../../scene/models";

/** A material's constant colours: albedo (linear RGB, and alpha) and emission (linear RGB radiance). */
export interface MaterialColors {
  readonly albedo: [number, number, number, number];
  readonly emission: [number, number, number];
}

/** A material asset's albedo and emission in linear RGB, as the bake reads them (its constant colours). */
export function materialColors(m: MaterialSettings): MaterialColors {
  const k = m.emissionIntensity;
  return {
    albedo: [srgbToLinear(m.color.r), srgbToLinear(m.color.g), srgbToLinear(m.color.b), m.color.a],
    emission: [srgbToLinear(m.emission.r) * k, srgbToLinear(m.emission.g) * k, srgbToLinear(m.emission.b) * k],
  };
}

/** A model's own material's constant colours (already linear; emissive already times its strength). */
export function surfaceColors(s: SurfaceInfo): MaterialColors {
  const e = s.emissive ?? [0, 0, 0];
  return { albedo: [s.color[0], s.color[1], s.color[2], s.opacity], emission: [e[0], e[1], e[2]] };
}

/**
 * The mean of an image's RGBA8 pixels (`width × height × 4` bytes, or fewer: the bytes given) into `out` as linear RGB
 * and alpha: each texel's colour decoded first when `srgb` (a colour texture), so the mean is the light it reflects on
 * average. Returns `out`; an empty image is white.
 */
export function textureMean(pixels: ArrayLike<number>, srgb: boolean, out: [number, number, number, number]): [number, number, number, number] {
  const n = Math.floor(pixels.length / 4);
  if (n === 0) {
    out[0] = out[1] = out[2] = out[3] = 1;
    return out;
  }
  let r = 0, g = 0, b = 0, a = 0;
  for (let i = 0; i < n; i++) {
    const at = i * 4;
    const cr = pixels[at]! / 255, cg = pixels[at + 1]! / 255, cb = pixels[at + 2]! / 255;
    r += srgb ? srgbToLinear(cr) : cr;
    g += srgb ? srgbToLinear(cg) : cg;
    b += srgb ? srgbToLinear(cb) : cb;
    a += pixels[at + 3]! / 255;
  }
  out[0] = r / n;
  out[1] = g / n;
  out[2] = b / n;
  out[3] = a / n;
  return out;
}

/** How a material's alpha is used, for GI's opacity: opaque materials are 1. */
export type GiAlphaUse = "opaque" | "coverage";

/**
 * The area-weighted mean of an instance's materials (§4): `begin`, one `add` per material with its area, then read
 * `albedo`, `opacity` and `emission`. Reused: a frame's mixes allocate nothing.
 */
export class GiColorMix {
  readonly albedo: [number, number, number] = [0, 0, 0];
  opacity = 1;
  readonly emission: [number, number, number] = [0, 0, 0];
  private readonly sum = new Float64Array(8);

  begin(): void {
    this.sum.fill(0);
  }

  /**
   * One material over `area` (any unit, the same for every `add`): its constant colours, the means of its albedo and
   * emission textures (null: none, or not known yet), whether it is unlit (it emits its colour) and how its alpha is used.
   */
  add(colors: MaterialColors, albedoMean: ArrayLike<number> | null, emissionMean: ArrayLike<number> | null, unlit: boolean, alpha: GiAlphaUse, area: number): void {
    const w = Math.max(0, area);
    if (w === 0) return;
    const s = this.sum;
    const a = colors.albedo, e = colors.emission;
    const ta = albedoMean, te = emissionMean;
    for (let c = 0; c < 3; c++) {
      const base = a[c]! * (ta ? ta[c]! : 1);
      s[c] += w * (unlit ? 0 : base);
      s[4 + c] += w * (unlit ? base : e[c]! * (te ? te[c]! : 1));
    }
    s[3] += w * (alpha === "opaque" ? 1 : Math.min(1, Math.max(0, a[3]! * (ta && ta.length > 3 ? ta[3]! : 1))));
    s[7] += w;
  }

  /** The mean of what was added (white and opaque, emitting nothing, when nothing had area). Returns this. */
  end(): this {
    const s = this.sum, w = s[7]!;
    for (let c = 0; c < 3; c++) {
      this.albedo[c] = w > 0 ? s[c]! / w : 1;
      this.emission[c] = w > 0 ? s[4 + c]! / w : 0;
    }
    this.opacity = w > 0 ? s[3]! / w : 1;
    return this;
  }
}
