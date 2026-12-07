/**
 * RGBD, the 8-bit HDR encoding lightmaps are stored in (ADR 0690 §6): Babylon's own (`toRGBD` / `fromRGBD` in its
 * `helperFunctions` shader include, which its `.env` files and `isRGBD` textures decode), computed here on the CPU for
 * the bake's float texels, byte for byte what Babylon's GPU encoder writes:
 *
 *     D   = clamp(floor(max(255 / max(maxRGB, 1e-7), 1)) / 255, 0, 1)
 *     rgb = saturate((color · D) ^ (1 / 2.2))         (Babylon's approximate gamma; the engine never turns on
 *                                                      `useExactSrgbConversions`)
 *     decode: rgb^2.2 / D
 *
 * Bytes round to nearest (as a GPU writes a unorm8 target); D's byte is exact (`floor(…)`). The largest value it holds
 * is 255; precision is about 1 / 255 of the texel's own brightest channel. Pure.
 */

const GAMMA = 1 / 2.2;
const LINEAR = 2.2;
const EPSILON = 0.0000001;
/** Babylon's `rgbdMaxRange`. */
export const RGBD_MAX_RANGE = 255;

/**
 * `rgb` (3 floats per texel, linear) as RGBD bytes, 4 per texel, into `out` (made when not given or too short).
 * Negative and non-finite channels read as 0.
 */
export function encodeRGBD(rgb: ArrayLike<number>, out?: Uint8Array): Uint8Array {
  const n = Math.floor(rgb.length / 3);
  const bytes = out && out.length >= n * 4 ? out : new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    let r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!;
    r = r > 0 && r < Infinity ? r : 0;
    g = g > 0 && g < Infinity ? g : 0;
    b = b > 0 && b < Infinity ? b : 0;
    const max = Math.max(r, g, b, EPSILON);
    const dByte = Math.min(255, Math.floor(Math.max(RGBD_MAX_RANGE / max, 1)));
    const d = dByte / 255;
    const o = i * 4;
    bytes[o] = toByte((r * d) ** GAMMA);
    bytes[o + 1] = toByte((g * d) ** GAMMA);
    bytes[o + 2] = toByte((b * d) ** GAMMA);
    bytes[o + 3] = dByte;
  }
  return bytes;
}

/** Texel `i` of RGBD bytes, decoded to linear RGB in `out` (as the GPU decodes it: `rgb^2.2 / D`). */
export function decodeRGBD(bytes: ArrayLike<number>, i: number, out: Float32Array | number[]): void {
  const o = i * 4;
  const d = Math.max(bytes[o + 3]!, 1) / 255;
  out[0] = (bytes[o]! / 255) ** LINEAR / d;
  out[1] = (bytes[o + 1]! / 255) ** LINEAR / d;
  out[2] = (bytes[o + 2]! / 255) ** LINEAR / d;
}

function toByte(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
}
