/**
 * ADR 0515: what is under a canvas CSS point in the UI core's last layout: the pointer's target (ADR 0385, 0427, 0429),
 * the editor's picks and outlines (ADR 0077, 0117), and where a ray meets a world canvas. Not public API.
 */
import { Mat4, Vector2 } from "../core/math";
import type { UICanvas, UIComponentType } from "./components";
import { isRaycastTarget } from "./elementKinds";
import { inRect } from "./layout";
import { transformRect } from "./transform2d";
import type { UICoreHost, UICorners, UILaidOutCanvas, UIPickRay } from "./uiCoreTypes";
import { handlerOf, hittable, inClips, localClip, onDrawnBox, toLocal, up, type CanvasEntry, type Entry } from "./coreEntries";
import type { UILaidOut } from "./coreResults";

/** What the pointer meets: the topmost raycast target, and the button or input field that takes it (null: it only blocks). */
export interface Hit {
  readonly target: Entry;
  readonly handler: Entry | null;
  /** Where, in the target canvas's UI pixels. */
  readonly ux: number;
  readonly uy: number;
  /** ADR 0427: the press is on the target's scrollbar (the target is the scroller). */
  readonly bar: "x" | "y" | null;
}

/** True when a point lies within `edge` pixels inside the border of the `width` x `height` frame at the origin. */
function onFrameEdge(x: number, y: number, width: number, height: number, edge: number): boolean {
  if (x < 0 || y < 0 || x > width || y > height) return false;
  return x < edge || y < edge || x > width - edge || y > height - edge;
}

const scratchInv = new Float32Array(16);

/** Where a ray meets a world canvas, in its UI pixels, with the ray parameter (a world distance); null if it misses the plane. */
function onWorldCanvas(laid: UILaidOutCanvas, ray: UIPickRay): { ux: number; uy: number; t: number } | null {
  if (!laid.visible || !laid.worldMatrix) return null;
  // The ray in the canvas's local space (an affine map keeps the ray parameter, so t is a world distance).
  if (!Mat4.invert(scratchInv, 0, laid.worldMatrix, 0)) return null; // scaled to nothing (else the scratch holds another plane's inverse)
  const m = scratchInv;
  const [oX, oY, oZ] = ray.origin, [dX, dY, dZ] = ray.direction;
  const ox = m[0] * oX + m[4] * oY + m[8] * oZ + m[12], oy = m[1] * oX + m[5] * oY + m[9] * oZ + m[13], oz = m[2] * oX + m[6] * oY + m[10] * oZ + m[14];
  const dx = m[0] * dX + m[4] * dY + m[8] * dZ, dy = m[1] * dX + m[5] * dY + m[9] * dZ, dz = m[2] * dX + m[6] * dY + m[10] * dZ;
  if (Math.abs(dz) < 1e-9) return null;
  const t = -oz / dz;
  if (t < 0) return null;
  return { ux: (ox + dx * t) / laid.pixelSize + laid.width / 2, uy: laid.height / 2 - (oy + dy * t) / laid.pixelSize, t };
}

/** ADR 0429: the inline run (its element) under a canvas point on a text with runs, or null (between runs, or plain text). */
function runAt(e: Entry, ux: number, uy: number, live: (c: UIComponentType) => boolean): Entry | null {
  const hits = e.inlineHits;
  if (!hits?.length) return null;
  const [lx, ly] = toLocal(e, ux, uy);
  for (const h of hits) if (h.owner && lx >= h.x && lx <= h.x + h.width && ly >= h.y && ly <= h.y + h.height) return live(h.owner.comp) ? h.owner : null;
  return null;
}

/** The topmost raycast target (or scrollbar) of a canvas at a point in its UI pixels. */
function hitIn(canvas: CanvasEntry, ux: number, uy: number, live: (c: UIComponentType) => boolean): Hit | null {
  const order = canvas.hitOrder;
  for (let i = order.length - 1; i >= 0; i--) {
    const item = order[i];
    if ("bar" in item) {
      const e = item.scroller;
      const s = e.place.scroll;
      const bar = item.bar === "x" ? s?.barX : s?.barY;
      if (!bar || !hittable(e) || (e.place.transform && !e.place.inverse)) continue;
      const [lx, ly] = toLocal(e, ux, uy);
      if (inRect(lx, ly, bar.track) && inClips(ux, uy, e.place.clips)) return { target: e, handler: handlerOf(e), ux, uy, bar: item.bar };
      continue;
    }
    if (!hittable(item) || !isRaycastTarget(item.comp)) continue;
    if (onDrawnBox(item, ux, uy)) {
      // ADR 0429: on a text with runs, the run under the point (its element) is the target.
      const run = runAt(item, ux, uy, live);
      const target = run && hittable(run) && isRaycastTarget(run.comp) ? run : item;
      return { target, handler: handlerOf(target), ux, uy, bar: null };
    }
  }
  return null;
}

/** What hit-testing reads from the core. */
export interface HitTestParts {
  readonly laidOut: UILaidOut;
  readonly canvases: ReadonlyMap<UICanvas, CanvasEntry>;
  /** True while a component is laid out (an inline run released since the last layout isn't hit). */
  readonly live: (c: UIComponentType) => boolean;
  readonly host: UICoreHost;
}

export class UIHitTester {
  constructor(private readonly parts: HitTestParts) {}

  /**
   * What the pointer meets at a canvas point (ADR 0385): the topmost raycast target (`target`, an element whose
   * `raycastTarget` is on and that is a graphic), screen canvases from the highest `sortOrder`, then the nearest in
   * world canvases; and the button or input field that takes it (`handler`: the target or its nearest such ancestor,
   * as Unity's events bubble to their handler), null when the target only blocks. Null when no target is there.
   * ADR 0427: a scroller's scrollbars, drawn over its content, are met before it (the target is the scroller, `bar` the axis).
   */
  hit(x: number, y: number): Hit | null {
    const { laidOut, live } = this.parts;
    for (let k = laidOut.screens.length - 1; k >= 0; k--) {
      const canvas = laidOut.screens[k];
      const found = hitIn(canvas, x / canvas.scale, y / canvas.scale, live);
      if (found) return found;
    }
    const ray = this.viewRay(x, y);
    if (!ray) return null;
    let best: Hit | null = null, bestDistance = Infinity;
    for (const laid of laidOut.canvases) {
      const canvas = laid.mode === "world" ? this.parts.canvases.get(laid.comp) : undefined;
      const at = canvas ? onWorldCanvas(laid, ray) : null;
      if (!canvas || !at) continue;
      const found = hitIn(canvas, at.ux, at.uy, live); // the topmost of this canvas
      if (found && at.t < bestDistance) [best, bestDistance] = [found, at.t];
    }
    return best;
  }

  /** A canvas CSS point in `e`'s canvas's UI pixels (a world canvas through the view's ray); null when it misses the canvas. */
  canvasPoint(e: Entry, x: number, y: number): { x: number; y: number } | null {
    const canvas = e.canvas;
    if (!canvas) return null;
    if (canvas.comp.mode === "screen") return { x: x / canvas.scale, y: y / canvas.scale };
    const laid = this.parts.laidOut.canvases.find((l) => l.comp === canvas.comp);
    const ray = this.viewRay(x, y);
    const at = laid && ray ? onWorldCanvas(laid, ray) : null;
    return at ? { x: at.ux, y: at.uy } : null;
  }

  /** Editor (ADR 0077 wave B): every drawn element under a canvas CSS point, topmost first (`UICore.pickAll`). */
  pickAll(x: number, y: number, ray?: UIPickRay | null): UIComponentType[] {
    const { laidOut, live } = this.parts;
    const out: UIComponentType[] = [];
    for (let k = laidOut.screens.length - 1; k >= 0; k--) {
      const canvas = laidOut.screens[k];
      const px = x / canvas.scale, py = y / canvas.scale;
      for (let i = canvas.painted.length - 1; i >= 0; i--) {
        const e = canvas.painted[i];
        if (!hittable(e)) continue;
        if (!onDrawnBox(e, px, py)) continue;
        const run = runAt(e, px, py, live); // ADR 0429: the run under the point first, then its text
        if (run) out.push(run.comp);
        out.push(e.comp);
      }
    }
    const r = ray ?? this.viewRay(x, y);
    if (!r) return out;
    const hits: { comps: UIComponentType[]; t: number }[] = [];
    for (const laid of laidOut.canvases) {
      const canvas = laid.mode === "world" ? this.parts.canvases.get(laid.comp) : undefined;
      const at = canvas ? onWorldCanvas(laid, r) : null;
      if (!canvas || !at) continue;
      const comps: UIComponentType[] = [];
      for (let i = canvas.painted.length - 1; i >= 0; i--) {
        const e = canvas.painted[i];
        if (!hittable(e)) continue;
        if (!onDrawnBox(e, at.ux, at.uy)) continue;
        const run = runAt(e, at.ux, at.uy, live);
        if (run) comps.push(run.comp);
        comps.push(e.comp);
      }
      if (comps.length) hits.push({ comps, t: at.t });
    }
    hits.sort((a, b) => a.t - b.t);
    for (const h of hits) out.push(...h.comps);
    return out;
  }

  /** Editor (ADR 0117): the canvases a click selects, topmost first (`UICore.pickCanvases`). */
  pickCanvases(x: number, y: number, ray: UIPickRay | null | undefined, edge: number): UICanvas[] {
    const { laidOut } = this.parts;
    const out: UICanvas[] = [];
    for (let k = laidOut.screens.length - 1; k >= 0; k--) {
      const c = laidOut.screens[k];
      if (c.comp.node.activeInHierarchy && onFrameEdge(x, y, c.width * c.scale, c.height * c.scale, edge)) out.push(c.comp);
    }
    const r = ray ?? this.viewRay(x, y);
    if (!r) return out;
    const hits: { comp: UICanvas; t: number }[] = [];
    for (const laid of laidOut.canvases) {
      if (laid.mode !== "world") continue;
      const at = onWorldCanvas(laid, r);
      if (at && at.ux >= 0 && at.ux <= laid.width && at.uy >= 0 && at.uy <= laid.height) hits.push({ comp: laid.comp, t: at.t });
    }
    hits.sort((a, b) => a.t - b.t);
    for (const h of hits) out.push(h.comp);
    return out;
  }

  /** Editor (ADR 0077 wave B): a laid-out element's box corners from the last layout (`UICore.cornersOf`). */
  cornersOf(entry: Entry): UICorners | null {
    const canvas = entry.canvas;
    if (!canvas) return null;
    const b = entry.box;
    const p = entry.place;
    // ADR 0422 wave 3: the corners as drawn (its transform), and as laid out in its parent's frame (its ancestors' only).
    // ADR 0515: an inline run's or atomic inline box's parent frame is the text it's on (`up`).
    const clipRect = p.clips.length ? localClip(b, p) : null;
    const drawn = transformRect(p.transform, b);
    const parent = up(entry);
    const laid = transformRect(parent?.place.transform ?? null, b);
    const clipped = clipRect ? transformRect(p.transform, clipRect) : null;
    const size: [number, number] = [b.width, b.height];
    if (canvas.comp.mode !== "world") {
      const toCanvas = (pts: [number, number][]) => pts.map(([x, y]) => [x * canvas.scale, y * canvas.scale]);
      return { space: "screen", points: toCanvas(drawn), size, clip: clipped ? toCanvas(clipped) : null, layoutPoints: toCanvas(laid) };
    }
    const plane = this.parts.laidOut.canvases.find((l) => l.comp === canvas.comp);
    if (!plane?.worldMatrix) return null;
    const m = plane.worldMatrix;
    const toWorld = (pts: [number, number][]) =>
      pts.map(([x, y]) => {
        const lx = (x - plane.width / 2) * plane.pixelSize, ly = (plane.height / 2 - y) * plane.pixelSize;
        return [m[0] * lx + m[4] * ly + m[12], m[1] * lx + m[5] * ly + m[13], m[2] * lx + m[6] * ly + m[14]];
      });
    return { space: "world", points: toWorld(drawn), size, clip: clipped ? toWorld(clipped) : null, layoutPoints: toWorld(laid) };
  }

  private viewRay(x: number, y: number): UIPickRay | null {
    const camera = this.parts.host.viewCamera?.();
    if (!camera) return null;
    const ray = camera.screenPointToRay(new Vector2(x, y));
    return { origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.direction.x, ray.direction.y, ray.direction.z] };
  }
}
