/**
 * Internal (ADR 0481): the one way a decibel figure reads as text, in the Studio, the editor's audio panels and the
 * profiler. Pure; no plugin, no DOM.
 *
 * - Signed, with a real minus sign: "+3.0 dB", "−6.5 dB"; a figure that rounds to zero is unsigned ("0.0 dB", never "−0").
 * - Silence reads "−∞" before the unit ("−∞ dB"): −∞, NaN, and anything at or below `floor`. The default floor is the
 *   decibel law's `SILENCE_DB` (ADR 0456), right for one authored level (a fader, a send, an entry's gain, a curve
 *   value), which plays silent there. A sum of levels (a gain breakdown's total), a measurement (a meter peak, LUFS) or
 *   a caller's own sentinel passes its own floor (`-Infinity`: only true silence).
 * - +∞ reads "+∞".
 */
import { SILENCE_DB } from "./decibels";

export interface DbTextOptions {
  /** Decimal places the figure is rounded to (default 1). */
  readonly decimals?: number;
  /** Drop trailing zeros: "−4 dB", "+2.5 dB" rather than "−4.0 dB" (default false). */
  readonly trim?: boolean;
  /** The unit after the figure (default "dB"); "" for the bare figure ("−6.0", "−∞"). */
  readonly unit?: string;
  /** A figure at or below this reads "−∞" (default `SILENCE_DB`); `-Infinity` for true silence only. */
  readonly floor?: number;
}

/**
 * The options for a figure that is not one authored level (a sum of levels, a product of gains, a meter peak, a
 * loudness): it reads "−∞" only for true silence, since −70 dB there is still heard.
 */
export const NO_FLOOR: DbTextOptions = { floor: -Infinity };

/** `db` as text by the one rule above: "+3.0 dB", "−6.5 dB", "0.0 dB", "−∞ dB". */
export function formatDb(db: number, options: DbTextOptions = {}): string {
  const { decimals = 1, trim = false, unit = "dB", floor = SILENCE_DB } = options;
  const tail = unit ? ` ${unit}` : "";
  if (db === Infinity) return `+∞${tail}`;
  if (!(db > floor) || db === -Infinity) return `−∞${tail}`;
  const scale = 10 ** decimals;
  // The magnitude is rounded, so halves round away from zero on both sides (−18.25 → −18.3, as +18.25 → +18.3).
  const abs = Math.round(Math.abs(db) * scale) / scale;
  return `${abs === 0 ? "" : db < 0 ? "−" : "+"}${trim ? String(abs) : abs.toFixed(decimals)}${tail}`;
}
