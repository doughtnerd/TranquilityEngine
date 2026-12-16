/**
 * Film grain (ADR 0785 §4.5, HDRP's Film Grain), renderer-neutral: the presets, the response curve and the grain's
 * place in the finish pass, after tone mapping and before sRGB encoding:
 * `c += c × (grain − 0.5) × 2 × intensity × lerp(1, 1 − √luma, response)`. The built-in grain is procedural value noise
 * hashed per frame (no texture assets); `custom` tiles a greyscale texture at 1:1 with a random offset per frame. The
 * KSL twin (names in `FILM_GRAIN_KSL`) runs in `babylon/finishShader.ts`; these mirrors are the reference the tests pin.
 *
 * **Determinism:** the grain is seeded from the frame index, so captures taken under a frozen frame clock are stable.
 * Nothing here reads `Math.random` or the clock.
 *
 * The noise hashes integer cell corners with PCG (O'Neill, "PCG: A Family of Simple Fast Space-Efficient Statistically
 * Good Algorithms for Random Number Generation", 2014; Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT
 * 9(3), 2020, the `pcg` of their survey), which wraps identically in JavaScript, WGSL and GLSL, and blends the four
 * corners with a smoothstep.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** `PostProcessing.filmGrain`. */
export type FilmGrainType = "off" | "fine" | "medium" | "large" | "custom";
export const FILM_GRAIN_TYPES: readonly FilmGrainType[] = ["off", "fine", "medium", "large", "custom"];

/** The built-in presets' grain size, in output pixels at 1080p (ADR 0785 §4.5); scaled with the output's height. */
export const FILM_GRAIN_PRESETS: Readonly<Record<"fine" | "medium" | "large", number>> = Object.freeze({ fine: 1, medium: 1.5, large: 2.5 });

/** `PostProcessing.filmGrainIntensity`'s default. */
export const FILM_GRAIN_DEFAULT_INTENSITY = 0.3;

/** `PostProcessing.filmGrainResponse`'s default. */
export const FILM_GRAIN_DEFAULT_RESPONSE = 0.8;

/** The output height the presets' sizes are given at. */
export const FILM_GRAIN_REFERENCE_HEIGHT = 1080;

/** The KSL functions of the grain (ADR 0785 §4.5). */
export const FILM_GRAIN_KSL = Object.freeze({
  /** `KF mycoGrainNoise(KV2 pixel, KF size, KF seed)`: value noise in 0–1 with cells `size` pixels wide. */
  noise: "mycoGrainNoise",
  /** `KV3 mycoFilmGrain(KV3 c, KF grain, KF intensity, KF response)`: the grain added to a tone-mapped colour (`grainLuma` for the response). */
  apply: "mycoFilmGrain",
} as const);

/** The finish pass's grain, in KSL (ADR 0785 §4.5). `pixel` is the output pixel's integer coordinates; `seed` a whole number (`grainSeed`). */
export const FILM_GRAIN_SOURCE: ShaderSource = shaderSource(/* KSL */ `
FN(KU, mycoGrainPcg, KU v) {
  VAR(KU, s) = v * 747796405u + 2891336453u;
  VAR(KU, w) = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

// A cell corner's hash as 0-1, from its column and its row's hash (pcg(y + pcg(seed))).
FN(KF, mycoGrainCorner, KU x, KU row) {
  return KF(mycoGrainPcg(x + row) >> 8u) / 16777216.0;
}

// Value noise: the seed's and the two rows' hashes once each, then one per corner (7 PCG steps a pixel, not 12; the
// same values as hashing each corner in full, as grainNoise does).
FN(KF, mycoGrainNoise, KV2 pixel, KF size, KF seed) {
  VAR(KV2, p) = pixel * (1.0 / size);
  VAR(KV2, i) = floor(p);
  VAR(KV2, f) = p - i;
  VAR(KV2, u) = f * f * (KV2(3.0, 3.0) - f * 2.0);
  VAR(KU, ix) = KU(i.x);
  VAR(KU, iy) = KU(i.y);
  VAR(KU, sd) = mycoGrainPcg(KU(seed));
  VAR(KU, row0) = mycoGrainPcg(iy + sd);
  VAR(KU, row1) = mycoGrainPcg(iy + 1u + sd);
  VAR(KF, a) = mycoGrainCorner(ix, row0);
  VAR(KF, b) = mycoGrainCorner(ix + 1u, row0);
  VAR(KF, c) = mycoGrainCorner(ix, row1);
  VAR(KF, d) = mycoGrainCorner(ix + 1u, row1);
  VAR(KF, top) = a + (b - a) * u.x;
  VAR(KF, bottom) = c + (d - c) * u.x;
  return top + (bottom - top) * u.y;
}

FN(KV3, mycoFilmGrain, KV3 c, KF grain, KF intensity, KF response) {
  VAR(KF, luma) = clamp(dot(c, KV3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  VAR(KF, r) = 1.0 - sqrt(luma) * response;
  return c + c * ((grain - 0.5) * 2.0 * intensity * r);
}
`);

/** The luma the response reads: Rec. 709 weights on the tone-mapped (display-linear) colour, held to 0–1. */
export function grainLuma(r: number, g: number, b: number): number {
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l < 0 ? 0 : l > 1 ? 1 : l;
}

/** PCG's output hash of one 32-bit value (the KSL's `mycoGrainPcg`). */
function pcg(v: number): number {
  const s = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((s >>> ((s >>> 28) + 4)) ^ s, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}

/** `grainSeed` wraps the frame index at this, so the seed stays exact in f32. */
const GRAIN_SEED_PERIOD = 65536;

/** A preset's grain size in pixels at an output `height` pixels tall: the 1080p size scaled by `height / 1080`. */
export function grainSize(type: "fine" | "medium" | "large", height: number): number {
  return (FILM_GRAIN_PRESETS[type] * height) / FILM_GRAIN_REFERENCE_HEIGHT;
}

/** The response factor at `luma` (0–1, tone-mapped): `lerp(1, 1 − √luma, response)`, so bright areas get less grain. */
export function grainResponse(luma: number, response: number): number {
  const l = luma < 0 ? 0 : luma > 1 ? 1 : luma;
  return 1 - Math.sqrt(l) * response; // lerp(1, 1 − √luma, response)
}

/** One tone-mapped channel `c` with grain `grain` (0–1) added (ADR 0785 §4.5); `luma` the pixel's. */
export function applyGrain(c: number, grain: number, intensity: number, luma: number, response: number): number {
  return c + c * ((grain - 0.5) * 2 * intensity * grainResponse(luma, response));
}

/** The noise's seed for frame `frame` (a whole number, wrapped so float maths stays exact). */
export function grainSeed(frame: number): number {
  const f = Math.floor(frame);
  if (!Number.isFinite(f)) return 0;
  return ((f % GRAIN_SEED_PERIOD) + GRAIN_SEED_PERIOD) % GRAIN_SEED_PERIOD;
}

/** `custom` grain's texture offset on frame `frame`, in texels of a `size`-texel tile. Writes `out[0..1]`. */
export function grainTextureOffset(frame: number, size: number, out: number[]): void {
  const seed = grainSeed(frame);
  out[0] = Math.floor((pcg(pcg(seed) + 1) / 4294967296) * size);
  out[1] = Math.floor((pcg(pcg(seed) + 2) / 4294967296) * size);
}

/** The value noise the KSL evaluates, mirrored: the grain at output pixel `x`, `y` for cells `size` pixels wide and `seed`, 0–1. */
export function grainNoise(x: number, y: number, size: number, seed: number): number {
  const px = x * (1 / size);
  const py = y * (1 / size);
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - fx * 2);
  const uy = fy * fy * (3 - fy * 2);
  const sd = seed >>> 0;
  const cx = ix >>> 0;
  const cy = iy >>> 0;
  const a = corner(cx, cy, sd);
  const b = corner(cx + 1, cy, sd);
  const c = corner(cx, cy + 1, sd);
  const d = corner(cx + 1, cy + 1, sd);
  const top = a + (b - a) * ux;
  const bottom = c + (d - c) * ux;
  return top + (bottom - top) * uy;
}

/** One cell corner's hash as 0–1 (24 bits, exact in f32). */
function corner(x: number, y: number, seed: number): number {
  return (pcg(((x >>> 0) + pcg(((y >>> 0) + pcg(seed)) >>> 0)) >>> 0) >>> 8) / 16777216;
}
