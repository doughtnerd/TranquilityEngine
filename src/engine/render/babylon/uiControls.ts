// Internal (ADR 0076, 0505, 0561): the Babylon GUI box and media controls the UI drawing layer (`ui.ts`, `uiPainter.ts`)
// mirrors elements into — a panel's rectangle with its gradient and shadow, an inline SVG's or a video's picture — and
// the per-control helpers: placing a control at its pixel box, quieting a texture's own input, and the per-control value
// cache (`put`). The other controls are `uiDrawnControl.ts` (matrix, filters, backdrop) and `uiTextBlock.ts` (text);
// WebGPU's partial texture uploads are `uiTextureUpload.ts`. Babylon types stay inside this folder (ADR 0010).
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import type { BaseGradient } from "@babylonjs/gui/2D/controls/gradient/BaseGradient.js";
import { LinearGradient } from "@babylonjs/gui/2D/controls/gradient/LinearGradient.js";
import { RadialGradient } from "@babylonjs/gui/2D/controls/gradient/RadialGradient.js";
import type { Measure } from "@babylonjs/gui/2D/measure.js";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas.js";
import { Color } from "../../core/math";
import type { UIAffine, UIBackgroundImage, PaintBox } from "../../ui/draw/contract";
import { linearGradientLine, radialGradientCircle } from "../../ui/draw/gradients";
import { Drawn } from "./uiDrawnControl";

/** Last values given to a control, so unchanged properties cost one comparison per frame. */
export type Last = Record<string, unknown>;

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
    const m = this._currentMeasure;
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
