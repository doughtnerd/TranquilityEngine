/**
 * Grapheme counting for localisation (ADR 0356 §1, 0357 §3): user-perceived characters through `Intl.Segmenter`, so
 * `é` written as `e` + combining accent and a family emoji count as one; code points where the platform has no
 * segmenter; bidirectional marks and isolates aren't counted. One rule for `maxLength` (`exchange/length.ts`) and
 * subtitle reading times and paging (`subtitles.ts`).
 *
 * Pure; no plugin, no DOM.
 */

let segmenter: Intl.Segmenter | null | undefined;

function graphemeSegmenter(): Intl.Segmenter | null {
  if (segmenter === undefined) {
    try {
      segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
    } catch {
      segmenter = null;
    }
  }
  return segmenter;
}

/** The graphemes of `text`. */
export function graphemes(text: string): string[] {
  const s = graphemeSegmenter();
  return s ? Array.from(s.segment(text), (g) => g.segment) : Array.from(text);
}

/**
 * The bidirectional formatting characters: ALM, LRM, RLM, the embeddings and overrides (LRE…RLO) and the isolates
 * (LRI…PDI). Invisible; each is a grapheme of its own.
 */
const BIDI_CONTROL = /^[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+$/u;

/**
 * How many characters `text` shows: its graphemes, less the bidirectional marks and isolates a translator or a game puts
 * round right-to-left text (no reader reads them, so they never count against `maxLength` or a reading time).
 */
export function graphemeLength(text: string): number {
  const s = graphemeSegmenter();
  let n = 0;
  if (s) for (const g of s.segment(text)) n += BIDI_CONTROL.test(g.segment) ? 0 : 1;
  else for (const c of text) n += BIDI_CONTROL.test(c) ? 0 : 1;
  return n;
}
