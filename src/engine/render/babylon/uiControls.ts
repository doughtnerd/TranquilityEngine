// Internal (ADR 0076, 0505): the Babylon GUI controls the UI drawing layer (`ui.ts`) mirrors elements into, and how
// they draw what Babylon GUI can't express on its own: a full matrix, CSS filters and backdrop filters, inline SVG and
// video frames, inline text runs, per-corner radii and gradients; with the per-control value cache (`put`) and WebGPU's
// partial texture uploads. Babylon types stay inside this folder (ADR 0010).
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import { Image } from "@babylonjs/gui/2D/controls/image.js";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock.js";
import type { BaseGradient } from "@babylonjs/gui/2D/controls/gradient/BaseGradient.js";
import { LinearGradient } from "@babylonjs/gui/2D/controls/gradient/LinearGradient.js";
import { RadialGradient } from "@babylonjs/gui/2D/controls/gradient/RadialGradient.js";
import type { Measure } from "@babylonjs/gui/2D/measure.js";
import { Matrix2D } from "@babylonjs/gui/2D/math2D.js";
import type { ICanvas } from "@babylonjs/core/Engines/ICanvas.js";
import type { Nullable } from "@babylonjs/core/types.js";
import { Color } from "../../core/math";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas.js";
import type {
  UIAffine,
  UIBackgroundImage,
  UICornerRadii,
  UIFilterStep,
  UIInlineBox,
  UIInlineEditing,
  UIInlineLayout,
  UIInlineRun,
  PaintBox,
} from "../../ui/draw/contract";
import { filterReach, filterText, transformFilterSteps } from "../../ui/draw/filterSteps";
import { linearGradientLine, radialGradientCircle } from "../../ui/draw/gradients";
import { INLINE_ASCENT, inlineFont } from "../../ui/draw/inlineFont";
import { wrapLine, type LineBreakMode } from "../../ui/draw/lineBreak";
import { flipRows, redrawnPixels, type PixelRect } from "../pixelRegions";
import { filterPixels } from "../filterPixels";

/** Last values given to a control, so unchanged properties cost one comparison per frame. */
export type Last = Record<string, unknown>;

/** What `Drawn` reaches of Babylon GUI's protected and private control state (checked when Babylon is upgraded, ADR 0430). */
interface ControlInternals {
  _currentMeasure: Measure;
  _evaluatedMeasure: Measure;
  _transformMatrix: Matrix2D;
  _invertTransformMatrix: Matrix2D;
  _host: AdvancedDynamicTexture;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ControlClass = new (...args: any[]) => Control;

/** True when a Canvas2D context draws `filter` itself (ADR 0430): `CanvasRenderingContext2D.filter` is a string there. */
function drawsFilters(ctx: ICanvasRenderingContext): boolean {
  return typeof (ctx as unknown as { filter?: unknown }).filter === "string";
}

/**
 * ADR 0430: a control drawn with what Babylon GUI's own state can't express.
 * - **A full matrix** (`affine`): the map from its parent control's frame (UI pixels, the parent's corner at 0, 0) to where
 *   it's drawn, replacing Babylon's left/top, rotation and scales: `_transform` sets it on the context and in its
 *   `_transformMatrix` (which redraw regions, clipping checks and its children use), so skew draws as the core hits it.
 * - **A CSS filter** (`filter`, the context's `filter` text, lengths in texture pixels): set on the context around its
 *   drawing where the browser supports `CanvasRenderingContext2D.filter`; otherwise it's drawn to an offscreen canvas and
 *   filtered there (`filterPixels.ts`). `filterReach` (texture pixels) grows its redraw region and clip for blur and
 *   drop shadows, as Babylon grows them for its own shadow.
 * - **A backdrop filter** (`backdrop`, ADR 0432): before it draws, what's already drawn under its box (grown by the
 *   filter's reach) is copied from the texture's canvas into an offscreen canvas, filtered there (the context's `filter`,
 *   or `filterPixels` reading it back), and drawn back clipped to its box and rounded corners, so its own background goes
 *   over it. A redraw that touches it redraws all of it and what it samples (`growForBackdrops`), so it never samples its
 *   own last drawing.
 */
function Drawn<T extends ControlClass>(Base: T) {
  class DrawnControl extends Base {
    affine: UIAffine | null = null;
    filter = "";
    /** The filter's steps, lengths in texture pixels: the offscreen fallback's. */
    filterSteps: readonly UIFilterStep[] = [];
    filterReach = 0;
    /** ADR 0432: its backdrop filter (CSS text and steps, lengths in texture pixels; reach in texture pixels; corner radii in UI pixels, top-left first), or null. */
    backdrop: Backdrop | null = null;
    private readonly local = Matrix2D.Identity();
    private offscreen: { canvas: ICanvas; width: number; height: number } | null = null;
    private backdropCanvases: { copy: ICanvas; filtered: ICanvas; width: number; height: number } | null = null;

    protected override _transform(context?: ICanvasRenderingContext): void {
      const m = this.affine;
      if (!m) return super._transform(context);
      const self = this as unknown as ControlInternals;
      // Its parent's corner in measure coordinates: where its own corner is, less where it was placed in the parent.
      const ox = self._currentMeasure.left - this.leftInPixels, oy = self._currentMeasure.top - this.topInPixels;
      const e = m[4] + ox - (m[0] * ox + m[2] * oy), f = m[5] + oy - (m[1] * ox + m[3] * oy);
      (context as unknown as { transform?(a: number, b: number, c: number, d: number, e: number, f: number): void } | undefined)?.transform?.(m[0], m[1], m[2], m[3], e, f);
      const l = this.local.m;
      if (l[0] !== m[0] || l[1] !== m[1] || l[2] !== m[2] || l[3] !== m[3] || l[4] !== e || l[5] !== f) {
        this.local.fromValues(m[0], m[1], m[2], m[3], e, f);
        this._flagDescendantsAsMatrixDirty();
      }
      if (this.parent) this.local.multiplyToRef(this.parent._transformMatrix, self._transformMatrix);
      else self._transformMatrix.fromValues(l[0], l[1], l[2], l[3], l[4], l[5]);
      self._transformMatrix.invertToRef(self._invertTransformMatrix);
      self._currentMeasure.transformToRef(self._transformMatrix, self._evaluatedMeasure);
    }

    protected override _applyStates(context: ICanvasRenderingContext): void {
      super._applyStates(context);
      if (this.filter && drawsFilters(context)) context.filter = this.filter;
    }

    protected override _computeAdditionalOffsetX(): number {
      return super._computeAdditionalOffsetX() + this.filterReach;
    }

    protected override _computeAdditionalOffsetY(): number {
      return super._computeAdditionalOffsetY() + this.filterReach;
    }

    override _intersectsRect(rect: Measure, context?: ICanvasRenderingContext): boolean {
      const r = this.filterReach;
      if (r <= 0) return super._intersectsRect(rect, context);
      const m = (this as unknown as ControlInternals)._evaluatedMeasure;
      return !(m.left - r >= rect.left + rect.width || m.top - r >= rect.top + rect.height || m.left + m.width + r <= rect.left || m.top + m.height + r <= rect.top);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(...args: any[]) {
      super(...args);
      // `_clip` is private in Babylon's declarations, so it's replaced on the instance (ADR 0430, checked on upgrades).
      const own = (Base.prototype as unknown as { _clip(c: ICanvasRenderingContext, r?: Nullable<Measure>): void })._clip;
      (this as unknown as { _clip(c: ICanvasRenderingContext, r?: Nullable<Measure>): void })._clip = (c, r) => (this.filterReach > 0 ? this.clipFiltered(c) : own.call(this, c, r));
    }

    private clipFiltered(context: ICanvasRenderingContext): void {
      // Grown by the filter's reach in its own frame (the reach is in texture pixels; its frame's are scaled by its matrix).
      const self = this as unknown as ControlInternals;
      const t = self._transformMatrix.m;
      const k = Math.sqrt(Math.abs(t[0] * t[3] - t[1] * t[2])) || 1;
      const r = this.filterReach / k;
      const m = self._currentMeasure;
      context.beginPath();
      context.rect(m.left - r, m.top - r, m.width + 2 * r, m.height + 2 * r);
      context.clip();
    }

    override _render(context: ICanvasRenderingContext, invalidatedRectangle?: Nullable<Measure>): boolean {
      if (this.backdrop && this.isVisible && !this.notRenderable) this.drawBackdrop(context);
      if (!this.filter || drawsFilters(context) || !this.filterSteps.length) return super._render(context, invalidatedRectangle);
      return this.renderFiltered(context, invalidatedRectangle);
    }

    /** ADR 0432: what's drawn behind its box, filtered, drawn back under it (see `Drawn`). */
    private drawBackdrop(context: ICanvasRenderingContext): void {
      const b = this.backdrop!;
      const self = this as unknown as ControlInternals;
      const host = self._host;
      // Only on the texture's own context: the texture's canvas is what's behind it there.
      if (!host || context !== host.getContext()) return;
      const source = (context as unknown as { canvas?: unknown }).canvas;
      const engine = host.getScene()?.getEngine();
      if (!source || !engine) return;
      this._transform(); // its matrix and drawn bounds now
      const em = self._evaluatedMeasure;
      const size = host.getSize();
      const r = b.reach;
      const x0 = Math.max(0, Math.floor(em.left - r)), y0 = Math.max(0, Math.floor(em.top - r));
      const x1 = Math.min(size.width, Math.ceil(em.left + em.width + r)), y1 = Math.min(size.height, Math.ceil(em.top + em.height + r));
      const w = x1 - x0, h = y1 - y0;
      if (w <= 0 || h <= 0) return;
      let c = this.backdropCanvases;
      if (!c || c.width < w || c.height < h) {
        const cw = Math.max(w, c?.width ?? 0), ch = Math.max(h, c?.height ?? 0);
        c = this.backdropCanvases = { copy: engine.createCanvas(cw, ch), filtered: engine.createCanvas(cw, ch), width: cw, height: ch };
      }
      const copy = c.copy.getContext("2d") as unknown as ICanvasRenderingContext;
      copy.setTransform(1, 0, 0, 1, 0, 0);
      copy.clearRect(0, 0, c.width, c.height);
      copy.drawImage(source, x0, y0, w, h, 0, 0, w, h);
      let out: ICanvas = c.copy;
      const filtered = c.filtered.getContext("2d") as unknown as ICanvasRenderingContext;
      if (drawsFilters(filtered)) {
        filtered.setTransform(1, 0, 0, 1, 0, 0);
        filtered.clearRect(0, 0, c.width, c.height);
        filtered.filter = b.text;
        filtered.drawImage(c.copy, 0, 0, w, h, 0, 0, w, h);
        filtered.filter = "none";
        out = c.filtered;
      } else {
        const image = copy.getImageData(0, 0, w, h);
        filterPixels(image, b.steps);
        copy.putImageData(image, 0, 0);
      }
      // Clipped to its box and corners, through its whole matrix; at its opacity, unfiltered by its own filter.
      const m = self._transformMatrix.m, cm = self._currentMeasure;
      context.save();
      context.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      roundedBoxPath(context, cm.left, cm.top, cm.width, cm.height, b.radii);
      context.clip();
      context.setTransform(1, 0, 0, 1, 0, 0);
      if (drawsFilters(context)) context.filter = "none";
      context.globalAlpha = this.alpha;
      context.drawImage(out, 0, 0, w, h, x0, y0, w, h);
      context.restore();
    }

    /** The offscreen fallback: draw into a canvas the size of its drawn bounds (grown by the reach), filter it, and draw that. */
    private renderFiltered(context: ICanvasRenderingContext, invalidatedRectangle?: Nullable<Measure>): boolean {
      if (!this.isVisible || this.notRenderable) return super._render(context, invalidatedRectangle);
      const self = this as unknown as ControlInternals;
      this._transform(); // its matrix and drawn bounds now, as the draw below will make them
      const em = self._evaluatedMeasure;
      const size = self._host.getSize();
      const r = this.filterReach;
      const x0 = Math.max(0, Math.floor(em.left - r)), y0 = Math.max(0, Math.floor(em.top - r));
      const x1 = Math.min(size.width, Math.ceil(em.left + em.width + r)), y1 = Math.min(size.height, Math.ceil(em.top + em.height + r));
      const w = x1 - x0, h = y1 - y0;
      if (w <= 0 || h <= 0) return false;
      const getTransform = (context as unknown as { getTransform?(): { a: number; b: number; c: number; d: number; e: number; f: number } }).getTransform;
      const engine = self._host.getScene()?.getEngine();
      if (!getTransform || !engine) return super._render(context, invalidatedRectangle);
      let off = this.offscreen;
      if (!off || off.width < w || off.height < h) {
        off = this.offscreen = { canvas: engine.createCanvas(Math.max(w, off?.width ?? 0), Math.max(h, off?.height ?? 0)), width: Math.max(w, off?.width ?? 0), height: Math.max(h, off?.height ?? 0) };
      }
      const octx = off.canvas.getContext("2d") as unknown as ICanvasRenderingContext;
      const t = getTransform.call(context);
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.clearRect(0, 0, off.width, off.height);
      octx.setTransform(t.a, t.b, t.c, t.d, t.e - x0, t.f - y0);
      const drew = super._render(octx, null);
      octx.setTransform(1, 0, 0, 1, 0, 0);
      const image = octx.getImageData(0, 0, w, h);
      filterPixels(image, this.filterSteps);
      octx.putImageData(image, 0, 0);
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(off.canvas, 0, 0, w, h, x0, y0, w, h);
      context.restore();
      return drew;
    }
  }
  return DrawnControl;
}

export const DrawnRectangle = Drawn(Rectangle);
export const DrawnImage = Drawn(Image);

/** ADR 0432: a control's backdrop filter as `Drawn` draws it. */
interface Backdrop {
  readonly text: string;
  readonly steps: readonly UIFilterStep[];
  readonly reach: number;
  readonly radii: readonly [number, number, number, number];
}

/** A rounded rectangle's path (radii top-left, top-right, bottom-right, bottom-left, shrunk to fit as CSS does). */
function roundedBoxPath(ctx: ICanvasRenderingContext, x: number, y: number, w: number, h: number, radii: readonly [number, number, number, number]): void {
  let [tl, tr, br, bl] = radii.map((r) => Math.max(0, r));
  const f = Math.min(1, w / (tl + tr || 1), w / (bl + br || 1), h / (tl + bl || 1), h / (tr + br || 1));
  tl *= f;
  tr *= f;
  br *= f;
  bl *= f;
  const q = Math.PI / 2;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr) ctx.arc(x + w - tr, y + tr, tr, -q, 0);
  ctx.lineTo(x + w, y + h - br);
  if (br) ctx.arc(x + w - br, y + h - br, br, 0, q);
  ctx.lineTo(x + bl, y + h);
  if (bl) ctx.arc(x + bl, y + h - bl, bl, q, 2 * q);
  ctx.lineTo(x, y + tl);
  if (tl) ctx.arc(x + tl, y + tl, tl, 2 * q, 3 * q);
  ctx.closePath();
}

/** ADR 0432: the controls with a backdrop filter on each texture, whose redraws `growForBackdrops` widens. */
const backdropControls = new WeakMap<AdvancedDynamicTexture, Set<Control & { backdrop: Backdrop | null }>>();

/**
 * ADR 0432: after layout, before the texture clears what it redraws: a redraw region touching a backdrop element's box or
 * what it samples (its box grown by its filter's reach) grows to cover both, so the element is redrawn whole over freshly
 * drawn pixels. Repeated until no backdrop element is partly in it.
 */
function growForBackdrops(adt: AdvancedDynamicTexture, set: Set<Control & { backdrop: Backdrop | null }>): void {
  const internal = adt as unknown as { _invalidatedRectangle: { left: number; top: number; width: number; height: number } | null };
  for (let grown = true; grown; ) {
    grown = false;
    const r = internal._invalidatedRectangle;
    if (!r) return;
    for (const c of set) {
      if (!c.backdrop || !c.parent || c.host !== adt) {
        set.delete(c); // gone, or no longer filtering: `applyBackdrop` adds it again when it does
        continue;
      }
      if (!c.isVisible) continue;
      const m = (c as unknown as ControlInternals)._evaluatedMeasure;
      const k = c.backdrop.reach;
      const minX = Math.floor(m.left - k), minY = Math.floor(m.top - k), maxX = Math.ceil(m.left + m.width + k), maxY = Math.ceil(m.top + m.height + k);
      const rMaxX = r.left + r.width - 1, rMaxY = r.top + r.height - 1;
      if (minX > rMaxX || minY > rMaxY || maxX < r.left || maxY < r.top) continue; // apart
      if (minX >= r.left && minY >= r.top && maxX <= rMaxX && maxY <= rMaxY) continue; // inside already
      adt.invalidateRect(minX, minY, maxX, maxY);
      grown = true;
    }
  }
}

/** What `MediaImage` draws: an image element, a video element, a canvas. */
export type Drawable = { readonly width?: number; readonly height?: number };

/**
 * ADR 0430: an inline SVG's rasterised image or a video's current frame, drawn into the box by `fit` (`fill` stretches,
 * `contain` fits it whole, `cover` fills the box and crops). Babylon's `Image` waits for an image's `onload`, which a
 * video never fires, and drops its picture while a new source loads (an SVG re-rasterised each frame of a `draw`
 * transition would flicker), so this draws whatever it holds.
 */
export class MediaImage extends Drawn(Control) {
  source: Drawable | null = null;
  sourceWidth = 0;
  sourceHeight = 0;
  fit: "fill" | "contain" | "cover" = "fill";

  override _draw(context: ICanvasRenderingContext): void {
    const src = this.source, iw = this.sourceWidth, ih = this.sourceHeight;
    if (!src || iw <= 0 || ih <= 0) return;
    const m = (this as unknown as ControlInternals)._currentMeasure;
    let sx = 0, sy = 0, sw = iw, sh = ih, dx = m.left, dy = m.top, dw = m.width, dh = m.height;
    if (dw <= 0 || dh <= 0) return;
    const box = dw / dh, pic = iw / ih;
    if (this.fit === "contain") {
      if (pic > box) {
        dh = dw / pic;
        dy += (m.height - dh) / 2;
      } else {
        dw = dh * pic;
        dx += (m.width - dw) / 2;
      }
    } else if (this.fit === "cover") {
      if (pic > box) {
        sw = ih * box;
        sx = (iw - sw) / 2;
      } else {
        sh = iw / box;
        sy = (ih - sh) / 2;
      }
    }
    context.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
  }
}

/**
 * ADR 0430: an inline SVG's text made ready to rasterise at `w × h` pixels: the root's `width` and `height` set to that
 * (keeping its `viewBox`, or making one from the size it had, so it scales rather than crops), and `color` for
 * `currentColor`.
 */
export function svgForRaster(markup: string, color: string, w: number, h: number): string {
  const m = /<svg\b([^>]*?)(\/?)>/i.exec(markup);
  if (!m) return markup;
  let attrs = m[1];
  const get = (name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  const value = (name: string) => {
    const g = get(name);
    return g ? (g[2] ?? g[3] ?? "") : null;
  };
  const strip = (name: string) => {
    attrs = attrs.replace(new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*')`, "gi"), "");
  };
  const ow = parseFloat(value("width") ?? ""), oh = parseFloat(value("height") ?? "");
  if (value("viewBox") === null && Number.isFinite(ow) && Number.isFinite(oh) && ow > 0 && oh > 0) attrs += ` viewBox="0 0 ${ow} ${oh}"`;
  strip("width");
  strip("height");
  strip("color");
  if (!/\sxmlns\s*=/.test(attrs)) attrs += ` xmlns="http://www.w3.org/2000/svg"`;
  attrs += ` width="${Math.max(1, Math.round(w))}" height="${Math.max(1, Math.round(h))}" color="${color}"`;
  return markup.slice(0, m.index) + `<svg${attrs}${m[2]}>` + markup.slice(m.index + m[0].length);
}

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

/**
 * A panel's rectangle with the paint of ADR 0422 wave 2. A Babylon gradient is placed in the texture's pixels, not the
 * control's, so the rectangle rebuilds its gradient for the box it's drawn in, the moment it draws (assigned to the
 * protected field, as a setter would mark it dirty again mid-draw).
 */
export class PaintedRectangle extends Drawn(Rectangle) {
  /** The gradient `backgroundImage` names, or null. */
  paint: GradientPaint | null = null;
  /** Texture pixels the redrawn rectangle grows by on every side, for a shadow that moved or shrank (see `LocalisedTextBlock`). */
  overflow = 0;
  /** How far its shadow reaches past its box, in texture pixels. */
  shadowReach = 0;
  private paintedBox = "";

  override set backgroundGradient(value: BaseGradient | null) {
    this.paintedBox = "";
    super.backgroundGradient = value;
  }

  override get backgroundGradient(): BaseGradient | null {
    return super.backgroundGradient;
  }

  protected override _getRectangleFill(context: ICanvasRenderingContext): string | CanvasGradient {
    if (this.paint) {
      const m: Measure = this._currentMeasure;
      const key = `${m.left}|${m.top}|${m.width}|${m.height}`;
      if (key !== this.paintedBox) {
        this.paintedBox = key;
        this._backgroundGradient = babylonGradient(this.paint, m);
      }
    }
    return super._getRectangleFill(context);
  }

  protected override _computeAdditionalOffsetX(): number {
    return super._computeAdditionalOffsetX() + this.overflow;
  }

  protected override _computeAdditionalOffsetY(): number {
    return super._computeAdditionalOffsetY() + this.overflow;
  }
}

// --- helpers ---

type GradientPaint = Extract<UIBackgroundImage, { kind: "linear-gradient" | "radial-gradient" }>;

/** A Babylon GUI gradient filling `box` (in the pixels it's drawn in) as CSS draws the parsed one. */
export function babylonGradient(paint: GradientPaint, box: PaintBox): BaseGradient {
  let g: BaseGradient;
  if (paint.kind === "linear-gradient") {
    const l = linearGradientLine(paint.angle, box);
    g = new LinearGradient(l.x0, l.y0, l.x1, l.y1);
  } else {
    const c = radialGradientCircle(box);
    g = new RadialGradient(c.cx, c.cy, 0, c.cx, c.cy, c.r);
  }
  for (const s of paint.stops) g.addColorStop(s.offset, s.color.toCss());
  return g;
}

/** A transform's linear part as a key (its shadow's offset turns and scales with it), "" for none. */
export function linearKey(m: UIAffine | null): string {
  return m ? `${m[0]},${m[1]},${m[2]},${m[3]}` : "";
}

/**
 * A control's shadow (ADR 0422 wave 2) from UI-pixel values, in texture pixels (`scale` per UI pixel: Canvas2D draws
 * shadows untransformed). Returns how far it reaches past the box, in texture pixels. Null: none. `transform` (wave 3) is
 * the element's whole transform: as in CSS, the offset turns and scales with the element and the blur scales.
 */
export function applyShadow(ctl: Control, color: Color | null, offsetX: number, offsetY: number, blur: number, scale: number, transform: UIAffine | null = null): number {
  if (!color) {
    ctl.shadowOffsetX = ctl.shadowOffsetY = ctl.shadowBlur = 0;
    return 0;
  }
  if (transform) {
    const [a, b, c, d] = transform;
    [offsetX, offsetY] = [a * offsetX + c * offsetY, b * offsetX + d * offsetY];
    blur *= Math.sqrt(Math.abs(a * d - b * c));
  }
  ctl.shadowColor = color.toCss();
  ctl.shadowOffsetX = offsetX * scale;
  ctl.shadowOffsetY = offsetY * scale;
  ctl.shadowBlur = Math.max(0, blur) * scale;
  return Math.ceil((Math.max(Math.abs(offsetX), Math.abs(offsetY)) + 2 * Math.max(0, blur)) * scale) + 1;
}

/**
 * ADR 0430: a control's filter from the core's chain (lengths in UI pixels), in texture pixels (`scale` per UI pixel), as
 * the context's `filter` text and the steps the offscreen fallback draws. Marks it dirty when it changed.
 */
export function applyFilter(ctl: Control, steps: readonly UIFilterStep[] | null, scale: number): void {
  const d = ctl as Control & { filter?: string; filterSteps?: readonly UIFilterStep[]; filterReach?: number };
  if (d.filter === undefined) return;
  const scaled = steps?.length ? transformFilterSteps(steps, null, scale) : [];
  const text = scaled.length ? filterText(scaled) : "";
  if (d.filter === text) return;
  // Where the old filter reached is redrawn too (a blur shrinking or going leaves nothing behind).
  if (d.filterReach && ctl.host) ctl.invalidateRect();
  d.filter = text;
  d.filterSteps = scaled;
  d.filterReach = filterReach(scaled);
  ctl._markAsDirty();
}

/**
 * ADR 0432: a control's backdrop filter from the core's steps (UI pixels) in texture pixels, with the element's corner
 * radii; registers it with its texture so redraws touching it redraw it whole. Marks it dirty when it changed.
 */
export function applyBackdrop(ctl: Control, steps: readonly UIFilterStep[] | null, scale: number, corners: UICornerRadii): void {
  const d = ctl as Control & { backdrop?: Backdrop | null };
  if (d.backdrop === undefined) return;
  let next: Backdrop | null = null;
  if (steps?.length) {
    const scaled = transformFilterSteps(steps, null, scale);
    const radii: [number, number, number, number] = [corners[0], corners[1], corners[2], corners[3]];
    next = { text: filterText(scaled), steps: scaled, reach: filterReach(scaled), radii };
  }
  const adt = ctl.host;
  if (next && adt) {
    let set = backdropControls.get(adt);
    if (!set) {
      const made = new Set<Control & { backdrop: Backdrop | null }>();
      set = made;
      backdropControls.set(adt, made);
      adt.onEndLayoutObservable.add(() => growForBackdrops(adt, made));
    }
    set.add(d as Control & { backdrop: Backdrop | null });
  }
  const was = d.backdrop;
  if (was === next || (was && next && was.text === next.text && was.radii.join() === next.radii.join())) return;
  if (was && ctl.host) ctl.invalidateRect(); // where it drew before
  d.backdrop = next;
  ctl._markAsDirty();
}

/** Controls sit at absolute pixel boxes from the top-left; the core did the layout. */
export function placeBox(c: Control): void {
  c.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
  c.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
  // Turned and scaled about the top-left corner: canvas roots by their scale, elements by their transform (ADR 0422 wave 3).
  c.transformCenterX = 0;
  c.transformCenterY = 0;
}

/** The engine owns the pointer and the keyboard: Babylon's handling is off. */
export function quiet(adt: AdvancedDynamicTexture): void {
  adt.disablePicking = true;
  adt.disableTabNavigation = true; // Tab would otherwise be swallowed by the GUI's focus walk
}

export const lasts = new WeakMap<object, Last>();

/** Store a control's last-given value; true when it changed. (Entries keep their own `last` for components; this is for bare controls.) */
export function put(control: object, key: string, value: unknown): boolean {
  let last = lasts.get(control);
  if (!last) lasts.set(control, (last = {}));
  if (last[key] === value) return false;
  last[key] = value;
  return true;
}

/** A number that changes when a colour does (premultiplied rounding like `toCss`). */
export function colorKey(c: Color): number {
  const q = (v: number) => Math.round(Math.min(Math.max(v, 0), 1) * 255);
  return (((q(c.r) * 256 + q(c.g)) * 256 + q(c.b)) * 256 + q(c.a));
}

// --- uploading only what was redrawn ---

/**
 * On WebGPU, a GUI texture's update writes only the part its redraw touched (ADR 0075 notes). Babylon
 * GUI redraws only its invalidated rectangle, but its update copied the whole canvas with
 * `copyExternalImageToTexture`, which cost about 5–15 ms of GPU queue time per copy whatever its
 * size, and the pirates HUD's moving ship markers redraw it every other frame. Reading the redrawn
 * pixels back and writing them with `writeTexture` costs in proportion to their area. Anything the
 * shortcut can't do exactly (the first upload, a resize, a full redraw, mipmaps, premultiplied alpha,
 * WebGL2) goes through Babylon's own update.
 */
/** The bit of WebGPU's queue this uses (the project builds without WebGPU's type declarations). */
interface GPUQueueLike {
  writeTexture(destination: { texture: unknown; origin: { x: number; y: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number }): void;
}

/**
 * Make `create`'s GUI texture on a canvas whose 2D context reads back cheaply
 * (`willReadFrequently`) on WebGPU, where `uploadRedrawnPart` reads the redrawn pixels each redraw.
 * Chrome draws a canvas on the GPU until a few readbacks, then moves it to the CPU: that move took
 * about 440 ms of one frame when a pirates match's HUD first drew (ADR 0120). Created on the CPU,
 * readbacks are a copy from the start. Babylon makes the canvas in `DynamicTexture` with
 * `engine.createCanvas` and takes its context with a plain `getContext("2d")`, which returns the
 * context already made with this setting.
 */
export function readableCanvas<T>(engine: AbstractEngine, create: () => T): T {
  if (!engine.isWebGPU) return create();
  const original = engine.createCanvas;
  engine.createCanvas = ((width: number, height: number) => {
    const canvas = original.call(engine, width, height);
    try {
      (canvas as HTMLCanvasElement).getContext("2d", { willReadFrequently: true });
    } catch {
      /* a canvas without 2D (none in browsers): Babylon gets its own context */
    }
    return canvas;
  }) as AbstractEngine["createCanvas"];
  try {
    return create();
  } finally {
    engine.createCanvas = original;
  }
}

export function uploadRedrawnPart(adt: AdvancedDynamicTexture): void {
  const engine = adt.getScene()?.getEngine() as (AbstractEngine & { _device?: { queue: GPUQueueLike } }) | undefined;
  if (!engine?.isWebGPU || !engine._device) return;
  const device = engine._device;
  let pending: PixelRect | null = null;
  let flipped = new Uint8Array(0);
  // Called after layout, as the redraw starts: the invalidated rectangle is final then.
  adt.onBeginRenderObservable.add(() => {
    const r = (adt as unknown as { _invalidatedRectangle: { left: number; top: number; width: number; height: number } | null })._invalidatedRectangle;
    const size = adt.getSize();
    pending = r ? redrawnPixels(r, size.width, size.height) : null;
  });
  const full = adt.update.bind(adt);
  adt.update = (invertY?: boolean, premulAlpha?: boolean, allowGPUOptimization?: boolean) => {
    const rect = pending;
    pending = null;
    const internal = adt.getInternalTexture();
    const gpu = (internal as unknown as { _hardwareTexture?: { underlyingResource?: unknown } } | null)?._hardwareTexture?.underlyingResource;
    const size = adt.getSize();
    if (!rect || !internal || !gpu || !internal.isReady || internal.generateMipMaps || premulAlpha || internal.width !== size.width || internal.height !== size.height) {
      full(invertY, premulAlpha, allowGPUOptimization);
      return;
    }
    const rowBytes = rect.width * 4;
    let pixels: Uint8ClampedArray | Uint8Array = adt.getContext().getImageData(rect.x, rect.y, rect.width, rect.height).data;
    let y = rect.y;
    if (invertY) {
      pixels = flipped = flipRows(pixels, rowBytes, rect.height, flipped);
      y = size.height - rect.y - rect.height;
    }
    device.queue.writeTexture({ texture: gpu, origin: { x: rect.x, y } }, pixels, { bytesPerRow: rowBytes, rowsPerImage: rect.height }, { width: rect.width, height: rect.height });
  };
}
