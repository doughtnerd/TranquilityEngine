/**
 * IEEE 754 binary16 ("half float") conversion: what the light probe volume file (`.lpv`) stores and what its RGBA16F
 * textures hold (ADR 0687). A generic library module, so the file format and the texture packing share one rounding.
 */

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const HALF_MAX = 65504;

/** `v` as a binary16 bit pattern, rounded to nearest even; clamped to the finite range, NaN as 0. */
export function toHalf(v: number): number {
  f32[0] = Number.isNaN(v) ? 0 : Math.min(Math.max(v, -HALF_MAX), HALF_MAX);
  const x = u32[0]!;
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 127 + 15;
  let m = x & 0x7fffff;
  if (e <= 0) {
    if (e < -10) return sign;
    m |= 0x800000;
    const shift = 14 - e;
    let h = m >>> shift;
    const rem = m & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && h & 1)) h++;
    return sign | h;
  }
  let h = (e << 10) | (m >>> 13);
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && h & 1)) h++;
  return sign | h;
}

/** The number a binary16 bit pattern holds. */
export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** Half floats as numbers, into `out` (made when left out). */
export function halvesToFloats(halves: ArrayLike<number>, out: Float32Array = new Float32Array(halves.length)): Float32Array {
  for (let i = 0; i < halves.length; i++) out[i] = fromHalf(halves[i]!);
  return out;
}
