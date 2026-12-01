/**
 * The Babylon backend's sRGB-to-linear rule for colours it hands Babylon as vertex or instance data (2D quads, lines and
 * ribbons, decals): Babylon's own `Color3.toLinearSpace` (its `ToLinearSpace` gamma, 2.2), the conversion the
 * backend's material colours go through (albedo, a batched sprite's instance tint, fog, lights), so a colour drawn per
 * vertex or per instance lands where the same colour as a material's or sprite's does. Alpha stays as it is.
 * Internal: game code never sees anything here.
 */
import { ToLinearSpace } from "@babylonjs/core/Maths/math.constants.js";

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
