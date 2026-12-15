/**
 * Screen-space global illumination's parameters (ADR 0687 §3): what each tier quality runs at, and the frame's ray
 * samples. Pure and renderer-neutral; the Babylon passes (`render/babylon/ssgiPasses.ts`) read them, and their shaders
 * (`ssgiShaders.ts`) turn each sample into a cosine-weighted direction around the pixel's normal.
 */
import type { ScreenEffectQuality } from "../core/graphics";

/** SSGI quality once the tier allows it (the tier's "off" leaves `PostEffects.ssgi` null). */
export type SSGIQuality = Exclude<ScreenEffectQuality, "off">;

/**
 * Per quality: the share of the camera's resolution the trace, accumulation and blur run at, and the rays per pixel
 * (each a shader variant). Low traces at a quarter of the width and height, medium and high at half; high casts two rays.
 */
export const SSGI_SETTINGS = {
  low: { ratio: 0.25, rays: 1 },
  medium: { ratio: 0.5, rays: 1 },
  high: { ratio: 0.5, rays: 2 },
} as const satisfies Record<SSGIQuality, { ratio: number; rays: number }>;

/** The most rays per pixel any quality casts (the sample uniform holds this many). */
export const SSGI_MAX_RAYS = 2;

/** Steps along each ray, spaced quadratically (denser near the pixel) out to the radius. */
export const SSGI_STEPS = 8;

/** How much of last frame's accumulation each frame keeps (0.9: about ten frames' worth). */
export const SSGI_HISTORY_WEIGHT = 0.9;

/**
 * ADR 0762: the brightest light a ray gathers, as a luminance after the camera's exposure (1 is about paper white before
 * tone mapping). The trace gathers last frame's lit colour; a ray that lands on the sun's glint on the water or an
 * emissive window gathered thousands of times the light around it, and the surfaces near it turned white and pulsed as
 * rays found and lost it. Held to a few times paper white (as HDRP and Unreal clamp indirect radiance), a bright source
 * still lights what's near it, without blowing it out. The exposure makes the limit hold at every brightness of scene.
 */
export const SSGI_MAX_GATHERED = 4;

/** A ray hits where it passes behind the depth buffer by less than this share of the radius (the surfaces' assumed thickness). */
export const SSGI_THICKNESS_SHARE = 0.1;

/** The frames after which the sample sequence repeats (keeps its index small enough for exact float maths). */
const PERIOD = 4096;

/** The plastic number's reciprocals: the R2 sequence's steps (Roberts, "The Unreasonable Effectiveness of Quasirandom Sequences"). */
const G = 1.324717957244746;
const A1 = 1 / G;
const A2 = 1 / (G * G);

/**
 * This frame's ray samples: for each of `rays` rays, two numbers in [0, 1) written to `out` at `2 × ray`, from the R2
 * low-discrepancy sequence, so successive frames fill the hemisphere evenly as the accumulation averages them. The
 * shader offsets them per pixel by a noise value (a Cranley-Patterson rotation) before mapping them to a direction.
 * Allocates nothing.
 */
export function ssgiSamples(frame: number, rays: number, out: Float32Array | number[]): void {
  const base = ((Math.floor(frame) % PERIOD) + PERIOD) % PERIOD;
  for (let r = 0; r < rays; r++) {
    const n = base * rays + r + 1;
    out[2 * r] = fract(0.5 + A1 * n);
    out[2 * r + 1] = fract(0.5 + A2 * n);
  }
}

function fract(x: number): number {
  return x - Math.floor(x);
}
