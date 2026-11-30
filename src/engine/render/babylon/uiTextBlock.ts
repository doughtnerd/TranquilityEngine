// Internal (ADR 0356, 0429, 0432, 0561): the Babylon GUI text block the UI drawing layer draws text with: lines wrapped
// by the engine's line breaking in the language's direction, and the core's inline runs (boxes, selection, glyphs,
// decorations, caret) painted as it laid them out. Babylon types stay inside this folder (ADR 0010).
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock.js";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas.js";
import type { UIInlineBox, UIInlineEditing, UIInlineLayout, UIInlineRun } from "../../ui/draw/contract";
import { INLINE_ASCENT, inlineFont } from "../../ui/draw/inlineFont";
import { wrapLine, type LineBreakMode } from "../../ui/draw/lineBreak";
import { Drawn } from "./uiDrawnControl";

/**
 * A text block in the language's direction, wrapping lines by the engine's line breaking (ADR 0356 §5): the context's
 * base direction is the language's, and lines break where `lineBreak.ts` allows (spaces, between CJK characters with
 * the kinsoku rules, Thai words), measured as `textSize` measures them for layout.
 */
export class LocalisedTextBlock extends Drawn(TextBlock) {
  /** The base direction (ADR 0356 §5): the canvas context's `direction`, so the browser orders mixed runs within a line. */
  direction: "ltr" | "rtl" = "ltr";
  /** Where lines may break: `ui/draw/lineBreak.ts`'s rules, the same ones `textSize` measured with. */
  breakMode: LineBreakMode = "normal";
  /**
   * Texture pixels the redrawn rectangle grows by on every side (Babylon's own hook; Rectangle widens it for its border
   * the same way). A text block doesn't clip (descenders and outlines reach past its box), but when it changes Babylon
   * GUI clears and redraws only its old and new boxes, grown by one padding to the left and top: an outline reaching
   * past the box was left on the texture when the text was cleared or shortened (the flappy sample's start message
   * left the outlined "p"s of "Space" and "flap" on screen). On WebGPU, `uploadRedrawnPart` uploads that same rectangle.
   */
  overflow = 0;
  /** How far its shadow reaches past its box now, and the most of that and the last one (see `PaintedRectangle`). */
  shadowReach = 0;
  shadowOverflow = 0;

  protected override _applyStates(context: ICanvasRenderingContext): void {
    super._applyStates(context);
    const c = context as unknown as { direction?: string; textAlign?: string };
    c.direction = this.direction;
    c.textAlign = "left"; // the block places each line itself, from its left edge
  }

  protected override _parseLineWordWrap(line: string | undefined, width: number, context: ICanvasRenderingContext): object[] {
    const metrics = this as unknown as { _getTextMetricsWidth(m: unknown): number };
    return wrapLine(line ?? "", width, (s) => metrics._getTextMetricsWidth(context.measureText(s)), this.breakMode);
  }

  protected override _computeAdditionalOffsetX(): number {
    return super._computeAdditionalOffsetX() + this.overflow;
  }

  protected override _computeAdditionalOffsetY(): number {
    return super._computeAdditionalOffsetY() + this.overflow;
  }

  /** ADR 0429: the element's own `background-color`, painted over its box under the text (CSS text); null: none. */
  boxBackground: string | null = null;
  /**
   * ADR 0429: inline runs to draw instead of the block's own text: the core's layout (lines and fragments, from the content
   * box's corner `inset`), the runs, and an editable text's caret and selection. Null: plain text, drawn by Babylon.
   */
  inline: { layout: UIInlineLayout; runs: readonly UIInlineRun[]; boxes: readonly UIInlineBox[]; editing: UIInlineEditing | null } | null = null;
  /** ADR 0429: an inline image's picture by texture path (null while it loads). */
  inlineImage: (src: string) => CanvasImageSource | null = () => null;
  /** ADR 0432: the element's own border (widths top, right, bottom, left in UI pixels), its colour and corner radius; null: none. */
  boxBorder: { readonly widths: readonly [number, number, number, number]; readonly color: string } | null = null;
  boxRadius = 0;
  /** ADR 0432 (`::selection`): the selection's highlight (CSS colour) and its glyphs' colour (null: their own). */
  selectionFill = SELECTION_COLOR;
  selectionText: string | null = null;
  /**
   * ADR 0432: an input field's selected text (its plain text, not runs), as rectangles from the block's corner (UI pixels):
   * highlighted under the glyphs, and with `selectionText` the glyphs drawn again in that colour inside them. Null: none.
   */
  fieldSelection: readonly { readonly x: number; readonly y: number; readonly width: number; readonly height: number }[] | null = null;

  override _draw(context: ICanvasRenderingContext): void {
    if (this.boxBackground || this.boxBorder) {
      const m = this._currentMeasure;
      context.save();
      paintInlineBox(context, m.left, m.top, m.width, m.height, this.boxBackground, this.boxBorder?.widths ?? NO_BORDER, this.boxBorder?.color ?? "", this.boxRadius, true, true);
      context.restore();
    }
    if (!this.inline && this.fieldSelection?.length) return this.drawFieldSelection(context, this.fieldSelection);
    if (!this.inline) return super._draw(context);
    context.save();
    this._applyStates(context);
    this.drawRuns(context, this.inline);
    context.restore();
  }

  /** ADR 0432: an input field's text with its selection: highlight, glyphs, then the selected glyphs again in `selectionText`. */
  private drawFieldSelection(context: ICanvasRenderingContext, rects: NonNullable<LocalisedTextBlock["fieldSelection"]>): void {
    const m = this._currentMeasure;
    context.save();
    context.fillStyle = this.selectionFill;
    for (const r of rects) context.fillRect(m.left + r.x, m.top + r.y, r.width, r.height);
    context.restore();
    super._draw(context);
    if (!this.selectionText) return;
    context.save();
    context.beginPath();
    for (const r of rects) context.rect(m.left + r.x, m.top + r.y, r.width, r.height);
    context.clip();
    const self = this as unknown as { _color: string };
    const own = self._color;
    self._color = this.selectionText;
    try {
      super._draw(context);
    } finally {
      self._color = own;
      context.restore();
    }
  }

  /**
   * ADR 0429: the runs as the core laid them out: selection, backgrounds, then each fragment's glyphs (outline under the
   * fill, the block's shadow under both) or image, and its decorations; the caret last. In UI pixels (the canvas's scale
   * is the context's transform), from the content box's corner.
   */
  private drawRuns(context: ICanvasRenderingContext, inline: NonNullable<LocalisedTextBlock["inline"]>): void {
    const m = this._currentMeasure;
    const { layout, runs, editing } = inline;
    const ox = m.left + (layout.inset?.x ?? 0), oy = m.top + (layout.inset?.y ?? 0);
    // ADR 0432: inline boxes (outer ones first), each line's part with its sides where the box starts and ends.
    for (const line of layout.lines) {
      for (const part of line.boxes ?? []) {
        const b = inline.boxes[part.box];
        if (b) paintInlineBox(context, ox + part.x, oy + part.top, part.width, part.height, b.background, b.border, b.borderColor, b.radius, part.left, part.right);
      }
    }
    for (const r of editing?.selection ?? []) {
      context.fillStyle = this.selectionFill;
      context.fillRect(ox + r.x, oy + r.y, r.width, r.height);
    }
    for (const line of layout.lines) {
      for (const f of line.fragments) {
        const bg = runs[f.run].background;
        if (!bg) continue;
        context.fillStyle = bg;
        context.fillRect(ox + f.x, oy + f.top, f.width, f.height);
      }
    }
    const ctx = context as unknown as CanvasRenderingContext2D;
    if (this.shadowBlur || this.shadowOffsetX || this.shadowOffsetY) {
      const ratio = this.host.idealRatio;
      ctx.shadowColor = this.shadowColor;
      ctx.shadowBlur = this.shadowBlur;
      ctx.shadowOffsetX = this.shadowOffsetX * ratio;
      ctx.shadowOffsetY = this.shadowOffsetY * ratio;
    }
    this.drawFragments(context, layout, runs, ox, oy, null);
    // ADR 0432 (`::selection`'s `color`): the selected glyphs again in that colour, inside the selection.
    const selected = editing?.selection ?? [];
    if (this.selectionText && selected.length) {
      context.save();
      ctx.shadowColor = "transparent";
      context.beginPath();
      for (const r of selected) context.rect(ox + r.x, oy + r.y, r.width, r.height);
      context.clip();
      this.drawFragments(context, layout, runs, ox, oy, this.selectionText);
      context.restore();
    }
    const caret = editing?.caret;
    if (caret) {
      ctx.shadowColor = "transparent";
      const at = runs.find((r) => !r.image) ?? null;
      context.fillStyle = at?.color ?? "white";
      context.fillRect(ox + caret.x - 0.5, oy + caret.top, 1, caret.height);
    }
  }

  /** Each fragment's glyphs (outline under the fill) or image, and its decorations; `color` overrides the runs' colours. */
  private drawFragments(context: ICanvasRenderingContext, layout: UIInlineLayout, runs: readonly UIInlineRun[], ox: number, oy: number, color: string | null): void {
    for (const line of layout.lines) {
      for (const f of line.fragments) {
        const r = runs[f.run];
        const x = ox + f.x;
        if (r.image) {
          if (color) continue;
          const picture = this.inlineImage(r.image.src);
          if (picture) context.drawImage(picture, x, oy + f.top, f.width, f.height);
          continue;
        }
        if (r.atom) continue; // ADR 0432: an atomic inline box is an element of its own, drawn as itself
        context.font = inlineFont(r);
        context.fillStyle = color ?? r.color;
        if (this.outlineWidth && !color) context.strokeText(f.text, x, oy + f.baseline);
        context.fillText(f.text, x, oy + f.baseline);
        if (r.decoration) {
          const thick = Math.max(1, r.fontSize * 0.07);
          const at = (dy: number) => context.fillRect(x, oy + f.baseline + dy - thick / 2, f.width, thick);
          if (r.decoration.includes("underline")) at(r.fontSize * 0.12);
          if (r.decoration.includes("line-through")) at(-r.fontSize * 0.3);
          if (r.decoration.includes("overline")) at(-r.fontSize * INLINE_ASCENT);
        }
      }
    }
  }
}

/** ADR 0429: an editable text's selection, painted under its glyphs. */
export const SELECTION_COLOR = "rgba(80, 140, 255, 0.45)";

const NO_BORDER = [0, 0, 0, 0] as const;
export const NO_BOXES: readonly UIInlineBox[] = [];

/** A rectangle's outline with each corner's radius (clockwise from the top left), as a path. */
function roundedPath(context: ICanvasRenderingContext, x: number, y: number, w: number, h: number, r: readonly [number, number, number, number]): void {
  const ctx = context as unknown as CanvasRenderingContext2D;
  const max = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = r.map((v) => Math.max(0, Math.min(v, max)));
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr) ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  if (br) ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  if (bl) ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  if (tl) ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

/**
 * ADR 0432: a box's background and border in its border box: a text's own, or one line's part of an inline box, whose
 * left and right sides (and their corners) are drawn only where `left`/`right` say (a box broken across lines is sliced).
 * Borders are filled per side; with rounded corners and one width all round, the border is stroked along the curve.
 */
function paintInlineBox(ctx: ICanvasRenderingContext, x: number, y: number, w: number, h: number, background: string | null, border: readonly [number, number, number, number], color: string, radius: number, left: boolean, right: boolean): void {
  const [bt, br, bb, bl] = [border[0], right ? border[1] : 0, border[2], left ? border[3] : 0];
  const corners: [number, number, number, number] = [left ? radius : 0, right ? radius : 0, right ? radius : 0, left ? radius : 0];
  const rounded = radius > 0;
  if (background) {
    ctx.fillStyle = background;
    if (rounded) {
      roundedPath(ctx, x, y, w, h, corners);
      ctx.fill();
    } else ctx.fillRect(x, y, w, h);
  }
  if (!(bt || br || bb || bl) || !color) return;
  const widths = [bt, br, bb, bl].filter((v) => v > 0);
  if (rounded && widths.length === 4 && widths.every((v) => v === widths[0])) {
    const half = widths[0] / 2;
    ctx.strokeStyle = color;
    ctx.lineWidth = widths[0];
    roundedPath(ctx, x + half, y + half, w - 2 * half, h - 2 * half, corners.map((c) => Math.max(0, c - half)) as [number, number, number, number]);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = color;
  if (bt) ctx.fillRect(x, y, w, bt);
  if (bb) ctx.fillRect(x, y + h - bb, w, bb);
  if (bl) ctx.fillRect(x, y + bt, bl, h - bt - bb);
  if (br) ctx.fillRect(x + w - br, y + bt, br, h - bt - bb);
}
