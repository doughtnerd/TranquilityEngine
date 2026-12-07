/**
 * Screen-space reflections' parameters (ADR 0687 §2): what each tier quality runs at, and how far each ray step goes.
 * Pure and renderer-neutral; the Babylon frame graph sets Babylon's SSR task from them.
 */
import type { ScreenEffectQuality } from "../core/graphics";

/** SSR quality once the tier allows it (the tier's "off" leaves `PostEffects.ssr` null). */
export type SSRQuality = Exclude<ScreenEffectQuality, "off">;

/**
 * Per quality: the share of the camera's resolution the reflections are traced at (a build-time choice) and the most
 * steps along each ray (a per-frame value). Low half-res 32 steps, medium half-res 64, high full-res 128.
 */
export const SSR_SETTINGS = {
  low: { ratio: 0.5, steps: 32 },
  medium: { ratio: 0.5, steps: 64 },
  high: { ratio: 1, steps: 128 },
} as const satisfies Record<SSRQuality, { ratio: number; steps: number }>;

/** The share of the image's longest side a ray may cross in its steps. */
const REACH = 0.5;

/**
 * The pixels a ray advances per step on a `width` × `height` image (the camera's: Babylon's SSR measures steps in the
 * source's pixels at any resolution) so that `steps` steps cross half its longest side; at least 1. Hits between steps
 * are refined, so a stride over 1 doesn't band.
 */
export function ssrStepPixels(width: number, height: number, steps: number): number {
  const longest = Math.max(1, width, height);
  return Math.max(1, Math.ceil((longest * REACH) / Math.max(1, steps)));
}
