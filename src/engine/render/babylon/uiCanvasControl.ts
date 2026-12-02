// Internal (ADR 0667): the Babylon GUI control a `<canvas>` UI element draws with. It replays the element's recorded
// 2D drawing (the draw contract's `UICanvasCommand`s) onto the GUI texture's context, scaled from the drawing's pixels to
// the element's box and clipped to it. The element always has its own layer (ADR 0666), so a new drawing redraws that
// layer's texture alone. Babylon types stay inside this folder (ADR 0010).
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas.js";
import type { UIAffine, UICanvasCommand } from "../../ui/draw/contract";
import { Drawn } from "./uiDrawnControl";

/** The Canvas2D members the replay uses beyond Babylon's `ICanvasRenderingContext` declarations. */
interface ReplayContext {
  transform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
  getTransform?(): { a: number; b: number; c: number; d: number; e: number; f: number };
  textAlign?: string;
  textBaseline?: string;
}

const IDENTITY: UIAffine = [1, 0, 0, 1, 0, 0];

function multiply(m: UIAffine, n: UIAffine): UIAffine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

function invert(m: UIAffine): UIAffine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det || !Number.isFinite(det)) return null;
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/** ADR 0667: a `<canvas>` element's drawing, replayed each time the control redraws. */
export class DrawingControl extends Drawn(Control) {
  /** The recorded calls (replaced, never changed in place, when the element draws again). */
  commands: readonly UICanvasCommand[] = [];
  /** The drawing's size in pixels, stretched to the box. */
  pixelWidth = 0;
  pixelHeight = 0;
  /** A project image's picture for `drawImage` (null while it loads; the control is redrawn once it has). */
  image: (ref: string) => CanvasImageSource | null = () => null;

  override _draw(context: ICanvasRenderingContext): void {
    const m = this._currentMeasure, w = this.pixelWidth, h = this.pixelHeight;
    if (!this.commands.length || w <= 0 || h <= 0 || m.width <= 0 || m.height <= 0) return;
    const ctx = context as ICanvasRenderingContext & ReplayContext;
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.left, m.top, m.width, m.height);
    ctx.clip();
    ctx.translate(m.left, m.top);
    ctx.scale(m.width / w, m.height / h);
    ctx.beginPath();
    replay(ctx, this.commands, ctx.globalAlpha, this.image);
    ctx.restore();
  }
}

/**
 * Replays `commands` on `ctx`, whose transform maps the drawing's pixels where they're drawn: a recorded transform is
 * applied relative to that (a `setTransform` too), `globalAlpha` multiplies the control's alpha, and saves left open
 * are closed.
 */
function replay(ctx: ICanvasRenderingContext & ReplayContext, commands: readonly UICanvasCommand[], alpha: number, image: (ref: string) => CanvasImageSource | null): void {
  // The drawing's own transform (what its `setTransform`s are relative to), saved and restored with the context's.
  let matrix = IDENTITY;
  const saved: UIAffine[] = [];
  const t0 = ctx.getTransform?.();
  const base: UIAffine | null = t0 ? [t0.a, t0.b, t0.c, t0.d, t0.e, t0.f] : null;
  const by = (n: UIAffine) => {
    ctx.transform?.(n[0], n[1], n[2], n[3], n[4], n[5]);
    matrix = multiply(matrix, n);
  };
  for (const c of commands) {
    switch (c.op) {
      case "fillStyle":
        ctx.fillStyle = c.value;
        break;
      case "strokeStyle":
        ctx.strokeStyle = c.value;
        break;
      case "font":
        ctx.font = c.value;
        break;
      case "textAlign":
        ctx.textAlign = c.value;
        break;
      case "textBaseline":
        ctx.textBaseline = c.value;
        break;
      case "lineWidth":
        ctx.lineWidth = c.value;
        break;
      case "globalAlpha":
        ctx.globalAlpha = alpha * c.value;
        break;
      case "save":
        ctx.save();
        saved.push(matrix);
        break;
      case "restore":
        if (!saved.length) break; // never past the control's own state
        ctx.restore();
        matrix = saved.pop()!;
        break;
      case "beginPath":
        ctx.beginPath();
        break;
      case "closePath":
        ctx.closePath();
        break;
      case "fill":
        ctx.fill();
        break;
      case "stroke":
        ctx.stroke();
        break;
      case "translate":
        by([1, 0, 0, 1, c.x, c.y]);
        break;
      case "scale":
        by([c.x, 0, 0, c.y, 0, 0]);
        break;
      case "rotate": {
        const cos = Math.cos(c.angle), sin = Math.sin(c.angle);
        by([cos, sin, -sin, cos, 0, 0]);
        break;
      }
      case "setTransform": {
        // The control's transform then the new one: set whole where the context reports its transform, else applied
        // from the drawing's current one (which a collapsed transform, scale 0, can't be undone from).
        if (base && ctx.setTransform) {
          const t = multiply(base, c.matrix);
          ctx.setTransform(t[0], t[1], t[2], t[3], t[4], t[5]);
          matrix = c.matrix;
        } else {
          const back = invert(matrix);
          if (back) by(multiply(back, c.matrix));
        }
        break;
      }
      case "moveTo":
        ctx.moveTo(c.x, c.y);
        break;
      case "lineTo":
        ctx.lineTo(c.x, c.y);
        break;
      case "rect":
        ctx.rect(c.x, c.y, c.width, c.height);
        break;
      case "arc":
        ctx.arc(c.x, c.y, c.radius, c.startAngle, c.endAngle, c.counterclockwise);
        break;
      case "clearRect":
        ctx.clearRect(c.x, c.y, c.width, c.height);
        break;
      case "fillRect":
        ctx.fillRect(c.x, c.y, c.width, c.height);
        break;
      case "strokeRect":
        ctx.strokeRect(c.x, c.y, c.width, c.height);
        break;
      case "fillText":
        if (c.maxWidth === null) ctx.fillText(c.text, c.x, c.y);
        else ctx.fillText(c.text, c.x, c.y, c.maxWidth);
        break;
      case "drawImage": {
        const picture = image(c.image) as (CanvasImageSource & { width?: number; height?: number }) | null;
        if (!picture) break;
        const pw = c.width ?? Number(picture.width ?? 0), ph = c.height ?? Number(picture.height ?? 0);
        if (pw > 0 && ph > 0) ctx.drawImage(picture, c.x, c.y, pw, ph);
        break;
      }
    }
  }
  for (let i = saved.length; i > 0; i--) ctx.restore();
}
