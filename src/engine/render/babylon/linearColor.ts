/**
 * The Babylon backend's sRGB-to-linear rule for colours it hands Babylon as vertex or instance data (2D quads, lines and
 * ribbons, decals): Babylon's own `Color3.toLinearSpace` (its `ToLinearSpace` gamma, 2.2), the conversion the
 * backend's material colours go through (albedo, a batched sprite's instance tint, fog, lights), so a colour drawn per
 * vertex or per instance lands where the same colour as a material's or sprite's does. Alpha stays as it is.
 * Built-in materials and their overrides take their colours through `linearColor3` and `setLinearColor3` (ADR 0694).
 * Internal: game code never sees anything here.
 */
import { ToLinearSpace } from "@babylonjs/core/Maths/math.constants.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";

/**
 * The first `count` RGBA colours of `rgba` (sRGB, 0–1) as linear RGB with their alpha, written into `out` from its
 * start. Returns `out`; without one, a new array the size of `rgba` (and every colour in it).
 */
export function linearRgba(rgba: ArrayLike<number>, out: Float32Array = new Float32Array(rgba.length), count = rgba.length >> 2): Float32Array {
  for (let i = 0; i < count * 4; i += 4) {
    out[i] = Math.pow(rgba[i]!, ToLinearSpace);
    out[i + 1] = Math.pow(rgba[i + 1]!, ToLinearSpace);
    out[i + 2] = Math.pow(rgba[i + 2]!, ToLinearSpace);
    out[i + 3] = rgba[i + 3]!;
  }
  return out;
}

/** An sRGB engine colour as a new linear Babylon colour (material colours are linear); alpha is dropped. */
export function linearColor3(c: { readonly r: number; readonly g: number; readonly b: number }): Color3 {
  return new Color3(c.r, c.g, c.b).toLinearSpace();
}

/** `into` set to the sRGB engine colour `c` in linear space, without allocating. Returns `into`. */
export function setLinearColor3(into: Color3, c: { readonly r: number; readonly g: number; readonly b: number }): Color3 {
  return into.set(c.r, c.g, c.b).toLinearSpaceToRef(into);
}
