/**
 * The index of a temporally animated dither (a hashed alpha threshold, a coverage mask), by Unreal's rule for
 * `DitherTemporalAA`: the pattern moves each frame only while a temporal resolve accumulates the frames (TAA, or the
 * temporal upscaler in its place, ADR 0780); without one it holds still, since a pattern that moves with nothing to
 * blend it is visible noise, and a still picture must stay still. Not public API (ADR 0010).
 */
import { Graphics } from "../Graphics";

/**
 * Whether a temporal resolve accumulates the views' frames: the tier's anti-aliasing is TAA (the upscaler only takes
 * TAA's place, `passPlan.ts`). The predicate the cut-out and hair edges hash under (`cutout.ts`, `hairMaterial.ts`).
 */
export const temporalResolveActive = (): boolean => Graphics.tier.antialias === "taa";

/**
 * The dither's index this frame: `frameId` modulo `period` while `temporal` (a temporal resolve is active), else 0, one
 * fixed pattern.
 */
export function temporalDitherIndex(frameId: number, temporal: boolean, period: number): number {
  return temporal ? frameId % period : 0;
}
