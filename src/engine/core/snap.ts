/**
 * Snapping a number to a step (ADR 0476): every "round to the nearest multiple of `step`, without float noise" in the
 * engine, its plugins, the editor and the Studio. The step says the precision: a multiple of 0.25 has at most two
 * decimals, of 1e-7 at most seven, so the result is rounded to the step's own decimal places. Generic and pure.
 * Internal: not public API.
 */

/**
 * @internal The decimal places `step` is written with: 0.25 → 2, 0.1 → 1, 1e-7 → 7, 2.5e-8 → 9, 5 and 10 → 0. The sign
 * is ignored; not finite → 0.
 */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step)) return 0;
  const [mantissa, exponent] = String(Math.abs(step)).split("e");
  const fraction = (mantissa!.split(".")[1] ?? "").length;
  return Math.max(0, fraction - Number(exponent ?? 0));
}

/**
 * @internal `value` rounded to the nearest multiple of `step`, with the float noise of that multiplication removed by
 * the step's decimal places (`snapTo(0.1 + 0.2, 0.1)` is 0.3, `snapTo(1.23456789, 1e-7)` is 1.2345679) and no -0. A step
 * that is not a positive finite number, or a value that is not finite, leaves `value` unchanged.
 */
export function snapTo(value: number, step: number): number {
  if (!(step > 0) || !Number.isFinite(step) || !Number.isFinite(value)) return value;
  const multiple = Math.round(value / step) * step;
  return Number(multiple.toFixed(Math.min(100, stepDecimals(step)))) + 0;
}
