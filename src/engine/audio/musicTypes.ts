/**
 * Interactive music (ADR 0166, amended by 0167): the public value types of `api-and-models.md` §1.3 and §1.5 that no
 * component hook carries: calibration and latency. The event types (§1.1, §1.2) are the core's, in
 * `core/musicEvents.ts` (ADR 0509), so the core's lifecycle hooks can name them.
 *
 * Units: seconds unless a field says otherwise.
 */

/** `Calibration.fromTaps`'s result (§1.5). Seconds unless stated. */
export interface CalibrationResult {
  /** The median of the kept offsets. */
  offset: number;
  /** Their median absolute deviation. */
  spread: number;
  /** `clamp01(1 - spread / 0.040) x min(1, used / 16)`. */
  confidence: number;
  /** Offsets kept after the warm-up. */
  used: number;
  /** Offsets dropped (the warm-up, non-finite values). */
  discarded: number;
  /** `spread <= 0.040` and `used >= 8`. */
  steady: boolean;
}

/** The `Calibration` namespace (§1.5): `fromTaps` over raw `MusicPositionAt.offset` values in seconds. */
export interface CalibrationApi {
  fromTaps(offsets: readonly number[], options?: { warmup?: number }): CalibrationResult;
}

/** `Audio.latency` (§1.3): seconds, read-only. `reliable` is 0 < output < 0.5 and not exactly 0 (S13). */
export interface AudioLatency {
  base: number;
  output: number;
  limiter: number;
  total: number;
  reliable: boolean;
}
