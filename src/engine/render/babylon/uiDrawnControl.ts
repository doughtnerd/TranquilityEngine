// Internal (ADR 0430, 0432, 0561): the Babylon GUI control mixin for what Babylon GUI can't express on its own: a full
// matrix, a CSS filter (the context's own, or drawn offscreen and filtered by `filterPixels`) and a backdrop filter; and
// the appliers that set a control's filter and backdrop from the core's steps. Babylon types stay inside this folder
// (ADR 0010).
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import { Image } from "@babylonjs/gui/2D/controls/image.js";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import type { Measure } from "@babylonjs/gui/2D/measure.js";
import { Matrix2D } from "@babylonjs/gui/2D/math2D.js";
import type { ICanvas, ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas.js";
import type { Nullable } from "@babylonjs/core/types.js";
import type { UIAffine, UICornerRadii, UIFilterStep } from "../../ui/draw/contract";
import { filterReach, filterShrink, filterText, transformFilterSteps } from "../../ui/draw/filterSteps";
import { filterPixels } from "../filterPixels";
import { readableCanvas } from "./uiTextureUpload";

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

/** What a `Drawn` control adds to its base for its callers: what `applyFilter` and `applyBackdrop` set, and its matrix. */
export interface DrawnMembers {
  /** Its full matrix from its parent control's frame, or null for Babylon's own left/top, rotation and scales. */
  affine: UIAffine | null;
  /** Its CSS filter as the context's `filter` text, lengths in texture pixels ("" for none). */
  filter: string;
  /** The filter's steps, lengths in texture pixels: the offscreen fallback's. */
  filterSteps: readonly UIFilterStep[];
  /** How far the filter draws outside its box, in texture pixels. */
  filterReach: number;
  /** ADR 0432: its backdrop filter, or null. */
  backdrop: Backdrop | null;
}

/**
 * The class `Drawn` adds to its base, as a mixin constructor type (one rest parameter of `any[]`), so `Drawn(Base)` is
 * typed `typeof Base & DrawnClass`: a class extending it gets `Base`'s members, protected ones included, and these. Naming
 * it keeps the class's own private state out of the type, which a declaration file can't express for a class made inside
 * a function (TS4094).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DrawnClass = new (...args: any[]) => DrawnMembers;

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
 *   own last drawing. A blurred backdrop is copied shrunk (`Backdrop.shrink`, up to 4×), filtered with its lengths shrunk
 *   too and drawn back scaled up (ADR 0700 §3, as Unreal's Slate blur): a full-screen `blur(10px) saturate(1.3)` took 6.2 ms at
 *   1280×800 on Edge's CPU canvas, and 2.6 ms shrunk by 4 (most of it the scaling back up).
 */
export function Drawn<T extends ControlClass>(Base: T): T & DrawnClass {
  class DrawnControl extends Base implements DrawnMembers {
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
      // Copied, filtered and kept at 1/shrink of the size, scaled back up when drawn.
      const k = b.shrink, sw = Math.ceil(w / k), sh = Math.ceil(h / k);
      let c = this.backdropCanvases;
      if (!c || c.width < sw || c.height < sh) {
        const cw = Math.max(sw, c?.width ?? 0), ch = Math.max(sh, c?.height ?? 0);
        // On the CPU, as the texture's own canvas is on WebGPU (`readableCanvas`): drawing a GPU canvas back into it read
        // the pixels back from the GPU process, which waited behind every pipeline compiling there (up to 11 s of one
        // frame while the tech demo's warm-up compiled, ADR 0697 §6).
        const scratch = () => readableCanvas(engine, () => engine.createCanvas(cw, ch));
        c = this.backdropCanvases = { copy: scratch(), filtered: scratch(), width: cw, height: ch };
      }
      const copy = c.copy.getContext("2d") as unknown as ICanvasRenderingContext;
      copy.setTransform(1, 0, 0, 1, 0, 0);
      copy.clearRect(0, 0, c.width, c.height);
      // Shrunk with the browser's averaging filter, not bilinear's four samples, so thin text doesn't sparkle as it moves.
      if (k > 1) (copy as unknown as { imageSmoothingQuality?: string }).imageSmoothingQuality = "medium";
      copy.drawImage(source, x0, y0, w, h, 0, 0, sw, sh);
      let out: ICanvas = c.copy;
      const filtered = c.filtered.getContext("2d") as unknown as ICanvasRenderingContext;
      if (drawsFilters(filtered)) {
        filtered.setTransform(1, 0, 0, 1, 0, 0);
        filtered.clearRect(0, 0, c.width, c.height);
        filtered.filter = b.text;
        filtered.drawImage(c.copy, 0, 0, sw, sh, 0, 0, sw, sh);
        filtered.filter = "none";
        out = c.filtered;
      } else {
        const image = copy.getImageData(0, 0, sw, sh);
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
      context.drawImage(out, 0, 0, sw, sh, x0, y0, w, h);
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
        const ow = Math.max(w, off?.width ?? 0), oh = Math.max(h, off?.height ?? 0);
        off = this.offscreen = { canvas: readableCanvas(engine, () => engine.createCanvas(ow, oh)), width: ow, height: oh }; // read back below: on the CPU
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
export interface Backdrop {
  /** The filter as drawn on the shrunk copy: CSS text and steps, lengths in texture pixels divided by `shrink`. */
  readonly text: string;
  readonly steps: readonly UIFilterStep[];
  /** How many times smaller its copy is drawn and filtered (`filterShrink`): 1 without a blur. */
  readonly shrink: number;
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
    const shrink = filterShrink(scaled);
    const shrunk = shrink === 1 ? scaled : transformFilterSteps(scaled, null, 1 / shrink);
    const radii: [number, number, number, number] = [corners[0], corners[1], corners[2], corners[3]];
    next = { text: filterText(shrunk), steps: shrunk, shrink, reach: filterReach(scaled), radii };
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
