/**
 * What only audio adds to the engine's lenient reader (`core/lenientRead.ts`, ADR 0469, 0486): the core's curve-key
 * limit, and `audioCurve`, which every audio format reads its curves with so none can exceed it.
 *
 * Pure; no plugin, no DOM.
 */
import type { Curve } from "../core/curve";
import type { LenientReader } from "../core/lenientRead";

/**
 * At most this many keys in one audio curve (ADR 0343 "keys per curve ≤ 64", ADR 0346): the core's curve table
 * (`automation.rs` `CURVE_KEYS`). Declared once, here: every audio format's curve read caps at it (ADR 0469) and the
 * core command writer sends at most this many keys.
 */
export const CURVE_KEY_LIMIT = 64;

/** `r.curve` capped at `CURVE_KEY_LIMIT` keys (more are dropped with a problem). */
export const audioCurve = (r: LenientReader, raw: unknown, where: string, opts: { minKeys?: number } = {}): Curve | null =>
  r.curve(raw, where, { ...opts, maxKeys: CURVE_KEY_LIMIT });

/**
 * A finite number clamped to `min..max` without a problem line; anything else is `fallback`, also silently. The rule of
 * the audio settings section's oldest keys (bus volumes and effects, snapshots, ducking amounts, ADR 0097), which
 * predate the one number rule and whose problem output callers rely on; every newer key reads through `LenientReader`.
 */
export const clampQuietly = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** A curve as JSON: the engine curve's own writer (one writer for every key form, Bézier included). */
export { curveToJson } from "../core/curve";
