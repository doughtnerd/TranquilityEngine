/**
 * A height that follows the pixels a view draws only when they leave a band around it (ADR 0821 gap 35). Detail that
 * switches without a morph (the terrain's patches) measured in the drawn height would flip its levels at each small
 * step of dynamic resolution on a still picture; held, it changes once per real move.
 */

/** Share either side of the held height inside which the drawn height changes nothing. */
export const HELD_HEIGHT_BAND = 0.12;

/** The height to measure in: `held` while `drawn` is within the band around it, else `drawn` (and `held` is 0 or less at first). */
export function heldHeight(held: number, drawn: number, band = HELD_HEIGHT_BAND): number {
  if (!(held > 0)) return drawn;
  return Math.abs(drawn - held) <= held * band ? held : drawn;
}
