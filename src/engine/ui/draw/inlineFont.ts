/**
 * Inline text's font metrics as the UI core lays runs out and a backend draws them (ADR 0429, ADR 0505). Pure.
 */
import type { UIInlineRun } from "./contract";

/** The character an inline object (an image, an atomic inline box) stands for in the joined text (one UTF-16 unit). */
export const INLINE_OBJECT = "￼";
/** A run's ascent and descent as shares of its font size: the box glyphs are drawn and backgrounds painted in (1.2 em, as a line). */
export const INLINE_ASCENT = 0.95;
export const INLINE_DESCENT = 0.25;

/** A run's CSS font (`italic 700 16px Inter, system-ui`), as a 2D canvas takes it. */
export function inlineFont(run: Pick<UIInlineRun, "fontStyle" | "fontWeight" | "fontSize" | "fontFamily">): string {
  return `${run.fontStyle === "italic" ? "italic " : ""}${run.fontWeight} ${run.fontSize}px ${run.fontFamily}`;
}
