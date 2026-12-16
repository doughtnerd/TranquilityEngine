/**
 * Film grain (ADR 0785 §4.5, HDRP's Film Grain), renderer-neutral: the presets, the response curve and the grain's
 * place in the finish pass, after tone mapping and before sRGB encoding:
 * `c += c × (grain − 0.5) × 2 × intensity × lerp(1, 1 − √luma, response)`. The built-in grain is procedural value noise
 * hashed per frame (no texture assets); `custom` tiles a greyscale texture at 1:1 with a random offset per frame. The
 * KSL twin (names in `FILM_GRAIN_KSL`) runs in `babylon/finishShader.ts`; these mirrors are the reference the tests pin.
 *
 * **Determinism:** the grain is seeded from the frame index, so captures taken under a frozen frame clock are stable.
 */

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
  /** `KV3 mycoFilmGrain(KV3 c, KF grain, KF intensity, KF response)`: the grain added to a tone-mapped colour. */
  apply: "mycoFilmGrain",
} as const);

/** A preset's grain size in pixels at an output `height` pixels tall: the 1080p size scaled by `height / 1080`. */
export function grainSize(type: "fine" | "medium" | "large", height: number): number {
  throw new Error("grainSize: not built (ADR 0785 T7)");
}

/** The response factor at `luma` (0–1, tone-mapped): `lerp(1, 1 − √luma, response)`, so bright areas get less grain. */
export function grainResponse(luma: number, response: number): number {
  throw new Error("grainResponse: not built (ADR 0785 T7)");
}

/** One tone-mapped channel `c` with grain `grain` (0–1) added (ADR 0785 §4.5); `luma` the pixel's. */
export function applyGrain(c: number, grain: number, intensity: number, luma: number, response: number): number {
  throw new Error("applyGrain: not built (ADR 0785 T7)");
}

/** The noise's seed for frame `frame` (a whole number, wrapped so float maths stays exact). */
export function grainSeed(frame: number): number {
  throw new Error("grainSeed: not built (ADR 0785 T7)");
}

/** `custom` grain's texture offset on frame `frame`, in texels of a `size`-texel tile. Writes `out[0..1]`. */
export function grainTextureOffset(frame: number, size: number, out: number[]): void {
  throw new Error("grainTextureOffset: not built (ADR 0785 T7)");
}

/** The value noise the KSL evaluates, mirrored: the grain at output pixel `x`, `y` for cells `size` pixels wide and `seed`, 0–1. */
export function grainNoise(x: number, y: number, size: number, seed: number): number {
  throw new Error("grainNoise: not built (ADR 0785 T7)");
}
