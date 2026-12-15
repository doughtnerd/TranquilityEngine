/**
 * Coverage-preserving mipmaps for alpha-tested ("cutout") textures (ADR 0760 §1), renderer-neutral.
 *
 * Mipmaps average alpha, so a cutout's share of texels at or above its cutoff shrinks with each level and the surface
 * thins out with distance. This builds every level itself:
 * - each level is a 2×2 box filter of the one above (floor halving, at least 1, as the GPU sizes its levels; a source
 *   row or column with no partner, at an odd size, is dropped as `generateMipmap` drops it), colour averaged in linear
 *   light (decoded from sRGB and encoded again through lookup tables) and weighted by alpha, alpha linear (ADR 0766 §1:
 *   a texel's colour counts as much as it shows, so a nearly transparent texel's colour doesn't bleed into the level;
 *   where all four are transparent, the plain average);
 * - then, given a cutoff, each level's alpha is scaled by the factor that gives it the same share of texels at or above the cutoff as
 *   level 0 (Castaño 2010, as Unity's "Mip Maps Preserve Coverage"). The factor comes straight from a 256-bin histogram
 *   of the level's alpha: the alpha `t` above which the target share lies is read off the histogram, and the scale maps
 *   `t` onto the cutoff. A level that already keeps its coverage keeps its alpha (an opaque image is unchanged).
 *
 * Levels are filtered from the unscaled level above, in floating point, so rounding and scaling don't compound.
 * Level 0 is the input as it is: give transparent texels their neighbours' colour first (`dilate.ts`, ADR 0766), as
 * `coverageBuilder.ts` does. Without a cutoff (a blended surface's colour, ADR 0766) the levels are only filtered.
 * Not public API (ADR 0010).
 */

/** One mip level: RGBA8, rows top to bottom as given. */
export interface CoverageLevel {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** sRGB byte to linear light. */
const DECODE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  DECODE[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear light (0..1, in `ENCODE_STEPS` steps) to the nearest sRGB byte; fine enough that every byte decodes and encodes back to itself. */
const ENCODE_STEPS = 16383;
const ENCODE = new Uint8Array(ENCODE_STEPS + 1);
for (let i = 0; i <= ENCODE_STEPS; i++) {
  const l = i / ENCODE_STEPS;
  const c = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  ENCODE[i] = Math.round(Math.min(1, Math.max(0, c)) * 255);
}

const encode = (l: number): number => ENCODE[Math.round(l * ENCODE_STEPS)];

/** A level in floating point: linear RGB and alpha 0..1, four floats a texel. */
interface FloatLevel {
  width: number;
  height: number;
  data: Float32Array;
}

function toFloat(width: number, height: number, data: Uint8Array): FloatLevel {
  const out = new Float32Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = DECODE[data[i]];
    out[i + 1] = DECODE[data[i + 1]];
    out[i + 2] = DECODE[data[i + 2]];
    out[i + 3] = data[i + 3] / 255;
  }
  return { width, height, data: out };
}

/**
 * The next level down: a 2×2 box filter, floor halving, colour weighted by alpha. A source of size 1 along an axis
 * repeats its one row or column.
 */
function halve(src: FloatLevel): FloatLevel {
  const width = Math.max(1, src.width >> 1);
  const height = Math.max(1, src.height >> 1);
  const out = new Float32Array(width * height * 4);
  const s = src.data;
  const sw = src.width;
  for (let y = 0; y < height; y++) {
    const y0 = Math.min(src.height - 1, y * 2);
    const y1 = Math.min(src.height - 1, y * 2 + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.min(sw - 1, x * 2);
      const x1 = Math.min(sw - 1, x * 2 + 1);
      const a = (y0 * sw + x0) * 4;
      const b = (y0 * sw + x1) * 4;
      const c = (y1 * sw + x0) * 4;
      const d = (y1 * sw + x1) * 4;
      const o = (y * width + x) * 4;
      const wa = s[a + 3], wb = s[b + 3], wc = s[c + 3], wd = s[d + 3];
      const sum = wa + wb + wc + wd;
      if (sum > 0) {
        const inv = 1 / sum;
        for (let k = 0; k < 3; k++) out[o + k] = (s[a + k] * wa + s[b + k] * wb + s[c + k] * wc + s[d + k] * wd) * inv;
      } else for (let k = 0; k < 3; k++) out[o + k] = 0.25 * (s[a + k] + s[b + k] + s[c + k] + s[d + k]);
      out[o + 3] = 0.25 * sum;
    }
  }
  return { width, height, data: out };
}

/** The smallest alpha byte that passes the test at `cutoff` (byte / 255 ≥ cutoff). */
const passByte = (cutoff: number): number => Math.min(255, Math.max(0, Math.ceil(cutoff * 255 - 1e-6)));

/**
 * The scale for a level's alpha bytes (`hist`, their histogram; `count` texels) that leaves `target` of them passing
 * at byte `pass`, as near as the histogram allows: 1 when the level passes that many already.
 */
function coverageScale(hist: Uint32Array, count: number, target: number, pass: number): number {
  if (pass <= 0) return 1; // a cutoff of 0 passes everything, at any scale
  const want = Math.round(target * count);
  // `b`: the alpha byte at and above which `want` texels lie (the nearer of the two bins around it).
  let b = 256;
  let above = 0; // texels with alpha >= b
  if (want > 0) {
    for (b = 255; b >= 1; b--) {
      const next = above + hist[b];
      if (next >= want) {
        if (want - above < next - want) b++; // `above` (bins over b) is nearer the target than taking bin b too
        else above = next;
        break;
      }
      above = next;
    }
    if (b < 1) b = 1; // every non-zero texel and still short: zero alpha can't be scaled up
  }
  // Already right: no texel between the cutoff's byte and `b`.
  let between = 0;
  for (let i = Math.min(b, pass); i < Math.max(b, pass) && i < 256; i++) between += hist[i];
  if (between === 0) return 1;
  // round(x·s) ≥ pass exactly when x ≥ b: put the rounding boundary (pass − ½) at b − ½.
  return (pass - 0.5) / (b - 0.5);
}

/**
 * Every mip level of an RGBA8 image (`data`, `width` × `height`, sRGB colour, straight alpha) down to 1×1, each keeping
 * level 0's share of texels with alpha at or above `cutoff` (0..1; null keeps no share, only filtering). Level 0 is
 * `data` itself.
 */
export function coverageMips(width: number, height: number, data: Uint8Array, cutoff: number | null): CoverageLevel[] {
  if (data.length < width * height * 4) throw new Error(`coverageMips: ${width}×${height} needs ${width * height * 4} bytes, got ${data.length}`);
  const pass = cutoff === null ? 0 : passByte(Math.min(1, Math.max(0, cutoff)));
  const count0 = width * height;
  let passing = 0;
  for (let i = 3; i < count0 * 4; i += 4) if (data[i] >= pass) passing++;
  const target = count0 ? passing / count0 : 0;

  const levels: CoverageLevel[] = [{ width, height, data }];
  let level = toFloat(width, height, data);
  const hist = new Uint32Array(256);
  while (level.width > 1 || level.height > 1) {
    level = halve(level);
    const f = level.data;
    const n = level.width * level.height;
    const out = new Uint8Array(n * 4);
    hist.fill(0);
    for (let i = 0; i < n * 4; i += 4) {
      out[i] = encode(f[i]);
      out[i + 1] = encode(f[i + 1]);
      out[i + 2] = encode(f[i + 2]);
      const a = Math.round(f[i + 3] * 255);
      out[i + 3] = a;
      hist[a]++;
    }
    const scale = coverageScale(hist, n, target, pass);
    if (scale !== 1) for (let i = 3; i < n * 4; i += 4) out[i] = Math.min(255, Math.round(out[i] * scale));
    levels.push({ width: level.width, height: level.height, data: out });
  }
  return levels;
}
