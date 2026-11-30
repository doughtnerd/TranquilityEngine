/**
 * Grapheme counting for localisation (ADR 0356 §1, 0357 §3): user-perceived characters through `Intl.Segmenter`, so
 * `é` written as `e` + combining accent and a family emoji count as one; code points where the platform has no
 * segmenter. One rule for `maxLength` (`exchange/length.ts`) and subtitle reading times and paging (`subtitles.ts`).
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

/** How many graphemes `text` has. */
export function graphemeLength(text: string): number {
  const s = graphemeSegmenter();
  if (!s) return [...text].length;
  let n = 0;
  for (const _ of s.segment(text)) n++;
  return n;
}
