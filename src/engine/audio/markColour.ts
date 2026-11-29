/**
 * Internal (ADR 0362 item 4, ADR 0496): the audio formats' stored colours and the CSS they draw with, both ways.
 *
 * - A mark colour (the `colour` that sequence markers, a sample's reserved ranges (Trim, Pickup, Tail) and the Studio's
 *   folders carry, with a `note` of plain text): a theme token name (`"warning"`, `"series-6"`: drawn as
 *   `var(--warning)`, so it follows the editor's theme) or `#rrggbb`.
 * - A series colour (the `color` of a sequence's tracks and a sample's note markers): a theme series index 1–8 (drawn
 *   as `var(--series-<n>)`) or `#rrggbb`.
 *
 * Pure; no plugin, no DOM.
 */

/** At most this many characters in a note. */
export const MARK_NOTE_MAX = 2000;

const HEX = /^#[0-9a-f]{6}$/i;
const TOKEN = /^[a-z][a-z0-9-]{0,31}$/;

/** Whether `v` is a colour this format keeps: a theme token name or `#rrggbb`. */
export const isMarkColour = (v: unknown): v is string => typeof v === "string" && (HEX.test(v) || TOKEN.test(v));

/** The CSS a colour draws with: `var(--<token>)` for a token name, the hex itself otherwise. */
export function markColourCss(colour: string): string {
  return HEX.test(colour) ? colour.toLowerCase() : `var(--${colour})`;
}

/** The colour a CSS value stores as: `var(--warning)` → `"warning"`, `#RRGGBB` → `"#rrggbb"`; anything else null. */
export function markColourOf(css: string): string | null {
  const t = css.trim();
  const v = /^var\(--([a-z][a-z0-9-]{0,31})\)$/.exec(t);
  if (v) return v[1]!;
  return HEX.test(t) ? t.toLowerCase() : null;
}

/** A series colour as stored: a theme series index 1–8 or `#rrggbb`. */
export type SeriesColour = number | string;

/** How many theme series colours there are (`--series-1`…`--series-8`). */
export const SERIES_COUNT = 8;

/** Whether `v` is a series colour a file keeps: a whole number 1–8 or `#rrggbb`. */
export const isSeriesColour = (v: unknown): v is SeriesColour =>
  (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= SERIES_COUNT) || (typeof v === "string" && HEX.test(v));

/** The CSS a series colour draws with: `var(--series-<n>)` for an index, the hex itself (lower case) otherwise. */
export function seriesColourCss(colour: SeriesColour): string {
  return typeof colour === "number" ? `var(--series-${colour})` : colour.toLowerCase();
}

/**
 * The series colour a CSS value (a colour picker's choice) stores as: `var(--series-3)` → 3, `#RRGGBB` → `"#rrggbb"`;
 * anything else (`var(--series-9)`, `var(--danger)`, a name) null, so it is never stored.
 */
export function seriesColourOf(css: string): SeriesColour | null {
  const t = css.trim();
  const v = /^var\(--series-(\d+)\)$/.exec(t);
  if (v) {
    const n = Number(v[1]);
    return isSeriesColour(n) ? n : null;
  }
  return HEX.test(t) ? t.toLowerCase() : null;
}

/**
 * A `colour` and `note` read leniently from `raw` into `out` (each only when valid and non-empty); a bad value is dropped
 * with a problem under `where`.
 */
export function readColourNote(raw: Record<string, unknown>, where: string, out: { colour?: string; note?: string }, problems: string[]): void {
  if (raw.colour !== undefined) {
    if (isMarkColour(raw.colour)) out.colour = raw.colour.toLowerCase();
    else problems.push(`${where}.colour: must be a theme colour name or #rrggbb; dropped.`);
  }
  if (raw.note !== undefined) {
    if (typeof raw.note !== "string") problems.push(`${where}.note: must be text; dropped.`);
    else if (raw.note.trim() !== "") {
      if (raw.note.length > MARK_NOTE_MAX) problems.push(`${where}.note: at most ${MARK_NOTE_MAX} characters; cut.`);
      out.note = raw.note.slice(0, MARK_NOTE_MAX);
    }
  }
}

/** `{ colour, note }` for a file, each only when set. */
export function colourNoteJson(v: { colour?: string; note?: string }): Record<string, string> {
  return { ...(v.colour ? { colour: v.colour } : {}), ...(v.note ? { note: v.note } : {}) };
}
