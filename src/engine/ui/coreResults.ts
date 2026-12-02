/**
 * ADR 0515: what the UI core publishes for drawing (ADR 0505's `canvases()` and `elements()`) from its laid-out entries,
 * with `version` bumped only when something a drawing layer reads changed. Not public API.
 */
import { Mat4 } from "../core/math";
import { wholeOrder } from "../core/wholeOrder";
import type { World } from "../core/World";
import { formPartsOf, partsKey } from "./formParts";
import type { UIRect } from "./layout";
import type { UIAffine } from "./transform2d";
import type { UIFilterStep } from "./filters";
import type { UIInlineEditing, UIKind, UILaidOutCanvas, UILaidOutElement, UIScrollbar, UIScrollInfo, UIScrollSnap } from "./uiCoreTypes";
import type { CanvasEntry, Entry } from "./coreEntries";

type ElementKind = Exclude<UIKind, "canvas">;

export class UILaidOut {
  /** Increases whenever a publish changed any box, visibility, text run or the element set. */
  version = 0;
  canvases: UILaidOutCanvas[] = [];
  elements: UILaidOutElement[] = [];
  /** The visible screen canvases, ascending `sortOrder` (what the pointer meets first is last). */
  screens: CanvasEntry[] = [];

  /** Publish the results of a layout of `canvases` (ascending `sortOrder`); `editingOf` is what an editable text being edited shows. */
  publish(world: World, canvases: readonly CanvasEntry[], editingOf: (e: Entry) => UIInlineEditing | null): void {
    const canvasList: UILaidOutCanvas[] = [];
    const elementList: UILaidOutElement[] = [];
    for (const canvas of canvases) {
      const c = canvas.comp;
      // ADR 0666: each element's layer, from its parent's (entries come parents first).
      const layers = new Map<Entry, UILaidOutElement["comp"] | null>();
      let worldMatrix: Float32Array | null = null;
      if (c.mode === "world") {
        const e = c.owner.entity;
        worldMatrix = new Float32Array(16);
        Mat4.copy(worldMatrix, 0, world.worldMatrix(e), e * 16);
      }
      canvasList.push({ comp: c, mode: c.mode, sortOrder: wholeOrder(c.sortOrder), width: canvas.width, height: canvas.height, scale: canvas.scale, pixelSize: c.mode === "world" ? c.pixelSize : 1, worldMatrix, visible: c.isActiveAndEnabled });
      for (const e of canvas.elements) {
        const b = e.box, p = e.place;
        // ADR 0428: a form element's parts, the same array while they don't change (the drawing layer compares by identity).
        const parts = b.visible ? formPartsOf(e.comp, b.width, b.height, world.time.realtimeSinceStartup) : null;
        const key = partsKey(parts);
        if (key !== e.partsKey) {
          e.partsKey = key;
          e.parts = parts;
        }
        const layer = e.kind === "drawing" || promotes(e.comp) ? e.comp : e.parent ? (layers.get(e.parent) ?? null) : null;
        layers.set(e, layer);
        elementList.push({ layer, comp: e.comp, kind: e.kind as ElementKind, canvas: c, x: b.x, y: b.y, width: b.width, height: b.height, order: p.order, visible: b.visible, opacity: b.opacity, text: e.run, clip: p.clip, clipper: p.clipper?.comp ?? null, childClip: p.childClip, transform: p.transform, bounds: p.bounds, reach: p.reach, scroll: p.scroll, parts: e.parts ?? null, filter: p.filter, backdrop: p.backdrop ?? null, inline: e.kind === "text" ? (e.inline ?? null) : null, editing: editingOf(e) });
      }
    }
    const changed = !sameCanvases(this.canvases, canvasList) || !sameElements(this.elements, elementList);
    this.screens = canvases.filter((c) => c.comp.mode === "screen" && c.comp.isActiveAndEnabled);
    if (!changed) return;
    this.canvases = canvasList;
    this.elements = elementList;
    this.version++;
  }

  clear(): void {
    this.canvases = [];
    this.elements = [];
    this.screens = [];
  }
}

/** ADR 0666: whether an element's `will-change` gives it its own layer (anything but `auto`, empty or absent). */
function promotes(comp: unknown): boolean {
  const v = (comp as { willChange?: unknown }).willChange;
  if (typeof v !== "string") return false;
  const s = v.trim().toLowerCase();
  return s !== "" && s !== "auto";
}

function sameCanvases(a: readonly UILaidOutCanvas[], b: readonly UILaidOutCanvas[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (x.comp !== y.comp || x.mode !== y.mode || x.sortOrder !== y.sortOrder || x.width !== y.width || x.height !== y.height || x.scale !== y.scale || x.pixelSize !== y.pixelSize || x.visible !== y.visible) return false;
    if (!x.worldMatrix || !y.worldMatrix) return x.worldMatrix === y.worldMatrix;
    return x.worldMatrix.every((v, k) => v === y.worldMatrix![k]);
  });
}

function sameElements(a: readonly UILaidOutElement[], b: readonly UILaidOutElement[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    return x.comp === y.comp && x.canvas === y.canvas && (x.layer ?? null) === (y.layer ?? null) && x.x === y.x && x.y === y.y && x.width === y.width && x.height === y.height && x.order === y.order && x.visible === y.visible && x.opacity === y.opacity && x.text === y.text && x.clipper === y.clipper && sameRect(x.clip, y.clip) && sameRect(x.childClip, y.childClip) && sameAffine(x.transform, y.transform) && sameRect(x.bounds, y.bounds) && sameRect(x.reach, y.reach) && sameScroll(x.scroll, y.scroll) && sameFilter(x.filter, y.filter) && sameFilter(x.backdrop, y.backdrop) && x.parts === y.parts && (x.inline ?? null) === (y.inline ?? null) && (x.editing ?? null) === (y.editing ?? null);
  });
}

function sameScroll(a: UIScrollInfo | null, b: UIScrollInfo | null): boolean {
  if (!a || !b) return a === b;
  const bar = (p: UIScrollbar | null, q: UIScrollbar | null) => (!p || !q ? p === q : sameRect(p.track, q.track) && sameRect(p.thumb, q.thumb));
  return a.x === b.x && a.y === b.y && a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY && a.userX === b.userX && a.userY === b.userY && sameRect(a.client, b.client) && bar(a.barX, b.barX) && bar(a.barY, b.barY) && sameSnap(a.snap, b.snap);
}

/** ADR 0432: true when two scrollers' snapping is the same. */
function sameSnap(a: UIScrollSnap | null, b: UIScrollSnap | null): boolean {
  if (!a || !b) return a === b;
  if (a.x !== b.x || a.y !== b.y || a.mandatory !== b.mandatory || !sameRect(a.port, b.port) || a.areas.length !== b.areas.length) return false;
  return a.areas.every((p, i) => {
    const q = b.areas[i];
    return p.comp === q.comp && p.x === q.x && p.y === q.y && p.stop === q.stop && sameRect(p.area, q.area);
  });
}

/** ADR 0515: true when two filter chains (ADR 0430, 0432) are the same, step by step (null and absent: none). */
function sameFilter(a: readonly UIFilterStep[] | null | undefined, b: readonly UIFilterStep[] | null | undefined): boolean {
  if (!a || !b) return (a ?? null) === (b ?? null);
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i] as Record<string, unknown>;
    return Object.entries(p).every(([k, v]) => {
      const w = q[k];
      if (k !== "color") return v === w;
      const c = v as { r: number; g: number; b: number; a: number }, d = w as typeof c;
      return c.r === d.r && c.g === d.g && c.b === d.b && c.a === d.a;
    });
  });
}

function sameAffine(a: UIAffine | null, b: UIAffine | null): boolean {
  if (!a || !b) return a === b;
  return a.every((v, i) => v === b[i]);
}

function sameRect(a: UIRect | null, b: UIRect | null): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
