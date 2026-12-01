/**
 * Internal (ADR 0654): the one way a cutoff or other audio frequency reads as text in the Studio's Spatial and Take
 * screens, as `dbText.ts` is for decibels. Pure; no plugin, no DOM.
 *
 * - Under 1 kHz, whole hertz: "800 Hz".
 * - From 1 kHz, kilohertz to one decimal ("1.2 kHz"), whole from 10 kHz ("16 kHz").
 * - The unit follows the rounded figure, so 999.6 Hz reads "1.0 kHz" (never "1000 Hz") and 9,960 Hz "10 kHz".
 */
export function formatHz(hz: number): string {
  if (Math.abs(Math.round(hz)) < 1000) return `${Math.round(hz) + 0} Hz`;
  const k = hz / 1000;
  const tenths = Math.round(k * 10) / 10;
  return Math.abs(tenths) >= 10 ? `${Math.round(k)} kHz` : `${tenths.toFixed(1)} kHz`;
}
