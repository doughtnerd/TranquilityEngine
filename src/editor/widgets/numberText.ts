// What typed number text means in the editor's number boxes (ADR 0584): the Inspector's `NumberInput` and the settings
// panels' `NumberField` read text through this one rule. Pure.

/** π, as typed `pi` or `π` stands for (radians, ADR 0165). */
const PI = "(3.141592653589793)";

/**
 * The number `text` stands for, or null if it isn't a finite number. Accepts simple arithmetic (`2*3`, `-4/2`,
 * `pi/2`), a typographic minus (`−3`), a decimal comma when there's no point (`1,5` is 1.5), and leading zeros as
 * decimal (`010` is 10, never octal).
 */
export function parseNumberText(text: string): number | null {
  let t = text.trim().replace(/[−–]/g, "-");
  if (t === "") return null;
  if (!t.includes(".")) t = t.replace(/(\d),(?=\d)/g, "$1.");
  const expr = t.replace(/π|\bpi\b/gi, PI).replace(/(?<![\d.])0+(?=\d)/g, "");
  if (!/^[-+*/().\d\se]+$/i.test(expr)) return null;
  try {
    // Strict, so nothing left reads as a legacy octal literal.
    const n = Number(new Function(`"use strict"; return (${expr});`)());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
