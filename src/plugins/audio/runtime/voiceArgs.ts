// The argument rules of a voice's `fade` and `stop` (api-and-models §1 `AudioHandle` "Semantics": no method throws; each
// clamps and warns once), shared by both backends behind the seam (ADR 0508): the core's handle (`core/handle.ts`) and the
// Babylon fallback's voice (`babylonVoice.ts`) read their arguments through these, so a value means the same on both.

/** §1: `fade`'s `to` is linear, 0..4. */
export const MAX_FADE_GAIN = 4;

/** How a rule warns (once per key for the audio session: `core/handle.ts` `warnOnce`). */
export type WarnOnceFn = (key: string, message: string) => void;

/** A value for a warning message, without calling any method on it (so nothing a caller passes can throw). */
function show(value: unknown): string {
  return typeof value === "number" ? String(value) : typeof value;
}

/** A duration rule: a non-finite or negative value becomes 0, with a one-time warning under `key`. */
function seconds0(value: number, key: string, what: string, warn: WarnOnceFn): number {
  if (Number.isFinite(value) && value >= 0) return value;
  warn(key, `${what} ${show(value)} is not a finite number >= 0; using 0.`);
  return 0;
}

/** §1 `stop(fadeSeconds)`: a non-finite or negative fade becomes 0, with a one-time warning. */
export function stopFadeSeconds(fadeSeconds: number, warn: WarnOnceFn): number {
  return seconds0(fadeSeconds, "handle.stop.fadeSeconds", "AudioHandle.stop: fadeSeconds", warn);
}

/**
 * §1 `fade(to, …)`: null for a non-finite `to` (the call is ignored, with a one-time warning); otherwise `to` clamped to
 * 0..`MAX_FADE_GAIN`, warned once when out of range. Read before `fadeDuration` (the warnings come in that order).
 */
export function fadeGain(to: number, warn: WarnOnceFn): number | null {
  if (!Number.isFinite(to)) {
    warn("handle.fade.to", `AudioHandle.fade: to ${show(to)} is not a finite gain; ignored.`);
    return null;
  }
  if (to >= 0 && to <= MAX_FADE_GAIN) return to;
  warn("handle.fade.range", `AudioHandle.fade: to ${String(to)} is outside 0..${MAX_FADE_GAIN}; clamped.`);
  return to < 0 ? 0 : MAX_FADE_GAIN;
}

/** §1 `fade(…, seconds)`: a non-finite or negative duration becomes 0, with a one-time warning. */
export function fadeDuration(seconds: number, warn: WarnOnceFn): number {
  return seconds0(seconds, "handle.fade.seconds", "AudioHandle.fade: seconds", warn);
}
