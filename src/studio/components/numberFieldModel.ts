// A number field's rules (`NumberField`, `SliderField`): how a value is written in the box, what typed text reads as
// (clamped to the range and snapped to its decimals; one reading for every Studio number box, `readNumberText`, built on
// the editor's ADR 0584 rule), and what an arrow step gives. Pure.
import { parseNumberText } from "../../editor/widgets/numberText";
import { scrubScale, textDecimals, type ScrubMods } from "./scrubModel";

export interface NumberRange {
  readonly min?: number;
  readonly max?: number;
  /** One step (default 1). */
  readonly step?: number;
  /** Decimals kept (default: the step's). */
  readonly digits?: number;
}

/** The decimals a range keeps: its `digits`, else its step's ("0.25" → 2). */
export const rangeDigits = (r: NumberRange): number => r.digits ?? Math.min(6, textDecimals(String(r.step ?? 1)));

/** `v` within the range. */
export function clampNumber(v: number, r: NumberRange): number {
  let c = v;
  if (r.min !== undefined) c = Math.max(r.min, c);
  if (r.max !== undefined) c = Math.min(r.max, c);
  return c;
}

/**
 * The box's text, trailing zeros dropped ("2.50" → "2.5"): `digits` decimals when the range names them, else the
 * step's plus one, so a fine (Alt) scrub or step shows what it did.
 */
export const numberText = (v: number, r: NumberRange): string => String(Number(v.toFixed(r.digits ?? Math.min(6, rangeDigits(r) + 1))));

/** A unit after the number: an optional "k" for thousands, then letters or symbols ("ms", "kHz", "%", "×"), or a ratio's ":1". */
const UNIT = /^\s*(k)?\s*(?::1|[a-z%×:/°]*)\s*$/i;

/**
 * The number typed `text` stands for, unclamped, or null when it isn't one: the editor's reading of number text
 * (`parseNumberText`, ADR 0584: arithmetic, `pi`, a typographic minus, a decimal comma when there's no point, leading
 * zeros as decimal), followed by an optional "k" for thousands ("2.4k") and a unit ("12 ms", "−6 dB", "4:1"). The
 * longest start of the text that reads as a number wins, so "1/2" is 0.5 and "4:1" is 4.
 */
export function readNumberText(text: string): number | null {
  const t = text.trim();
  for (let end = t.length; end > 0; end--) {
    const unit = UNIT.exec(t.slice(end));
    if (!unit) continue;
    const n = parseNumberText(t.slice(0, end));
    if (n === null) continue;
    const v = n * (unit[1] ? 1000 : 1);
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

/** What typed `text` reads as (`readNumberText`), clamped and rounded to the range's decimals; null when it isn't a number. */
export function parseNumber(text: string, r: NumberRange = {}): number | null {
  const n = readNumberText(text);
  return n === null ? null : Number(clampNumber(n, r).toFixed(rangeDigits(r)));
}

/** The value one arrow step up (`dir` 1) or down (-1) gives: the step, ×10 with Shift, ×0.1 with Alt, clamped. */
export function stepNumber(v: number, dir: 1 | -1, mods: ScrubMods, r: NumberRange): number {
  const scale = scrubScale(mods);
  const digits = Math.min(6, rangeDigits(r) + (scale < 1 ? 1 : 0));
  return Number(clampNumber(v + (r.step ?? 1) * scale * dir, r).toFixed(digits));
}
