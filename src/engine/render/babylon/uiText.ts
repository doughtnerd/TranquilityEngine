// Internal (ADR 0076, 0356 §5, 0429): measuring UI text on a 2D canvas, for the core's layout (`UICoreHost`) and the
// drawing layer's carets and selections; lines wrap through `ui/draw/lineBreak.ts` as the text blocks draw them.
import type { TextMeasureRequest, UITextWrap } from "../../ui/draw/contract";
import { wrapText } from "../../ui/draw/lineBreak";

// --- text measuring ---

interface MeasureContext {
  font: string;
  measureText(text: string): { width: number };
}

let measureContext: MeasureContext | null | undefined;

function context(): MeasureContext | null {
  if (measureContext !== undefined) return measureContext;
  try {
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : typeof document !== "undefined" ? document.createElement("canvas") : null;
    measureContext = (canvas?.getContext("2d") as MeasureContext | null | undefined) ?? null;
  } catch {
    measureContext = null;
  }
  return measureContext;
}

/**
 * Text's lines (wrapped to `maxWidth` by `lineBreak.ts`: at spaces and between CJK characters, or at any character for
 * `wrap: "anywhere"`, as the drawing's text blocks wrap) and the widest one.
 */
export function textSize(text: string, fontSize: number, weight: string, family: string, lineHeight: number, maxWidth = Infinity, wrap: UITextWrap = "word"): { width: number; height: number; lines: number } {
  const ctx = context();
  const width = (s: string) => {
    if (!ctx) return s.length * fontSize * 0.55; // no canvas (Node): a per-character estimate
    return ctx.measureText(s).width;
  };
  if (ctx) ctx.font = `${weight} ${fontSize}px ${family}`;
  const wrapped = wrapText(text, maxWidth, width, wrap === "anywhere" ? "anywhere" : "normal");
  const lines = Math.max(1, wrapped.length);
  const widest = wrapped.reduce((w, l) => Math.max(w, l.width), 0);
  return { width: widest, height: lines * lineHeight * fontSize, lines };
}

/**
 * Measure a text run in UI pixels for the core's layout (`UICoreHost.measureText`): a 2D canvas's
 * `measureText` with the font string the GUI text blocks use, wrapped to `maxWidth` as the run's `wrap`
 * says. Empty text is one line tall and zero wide (the UI core sizes a plain empty text 0 × 0 itself, as CSS does;
 * inputs keep the line). Without a canvas (Node) it estimates.
 */
export function measureText(req: TextMeasureRequest): { width: number; height: number } {
  // The GUI measures text at the size it's drawn: a canvas's scale × the pixel ratio. Font hinting doesn't
  // scale linearly, so at small drawn sizes text comes out a little wider than measured here at full size,
  // and the GUI wrapped a one-line title onto a second, clipped line. So wrap against a narrower width
  // (never fewer lines than the GUI draws) and report a slightly wider box.
  const maxWidth = req.wrap === "none" ? Infinity : req.maxWidth;
  const { width, height } = textSize(req.text, req.fontSize, req.fontWeight, req.fontFamily, req.lineHeight, maxWidth / TEXT_SLACK, req.wrap);
  if (width <= 0) return { width: 0, height };
  const roomy = width * TEXT_SLACK + 1;
  return { width: width <= maxWidth ? Math.min(maxWidth, roomy) : roomy, height }; // a word wider than maxWidth overflows, as before
}

/**
 * ADR 0429: one line of text's width in UI pixels in a CSS font (`UICoreHost.measureRunWidth`), the 2D canvas's exact
 * measure the inline runs' layout positions with; drawn with the same font, so fragments sit where they were laid out.
 * Without a canvas (Node) it estimates per character.
 */
export function measureRunWidth(text: string, font: string): number {
  const ctx = context();
  if (!ctx) {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
    return [...text].length * size * 0.55;
  }
  ctx.font = font;
  return ctx.measureText(text).width;
}

/** Room measured text gets over its full-size measurement (see `measureText`). */
const TEXT_SLACK = 1.05;
