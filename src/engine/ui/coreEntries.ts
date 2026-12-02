/**
 * ADR 0515: what the UI core keeps per laid-out element (an `Entry`) and the walks over that tree its parts share:
 * up the event path, along clips, through scroll chains. Pure: no layout engine calls, no World. Not public API.
 */
import type { LayoutNode } from "./taffy/layoutTree";
import { isFocusableUI, type UICanvas, type UIComponentType, type UISelect } from "./components";
import { isInteractiveKind } from "./elementKinds";
import { inRect, intersectRect, type UIRect } from "./layout";
import type { UIInlineAtomSize, UIKind, UIPart, UIScrollInfo, UITextRun } from "./uiCoreTypes";
import { canMove, type UIScrollable } from "./scrolling";
import { applyAffine, boundsOf, multiply, transformRect, type UIAffine } from "./transform2d";
import type { UIFilterStep } from "./filters";
import type { UIInlineLayout } from "./text/inlineLayout";

/** Where an element sits among `overflow: hidden` clips and in the draw order (ADR 0422), from the last layout. */
export interface Placement {
  /** The overlap of its `overflow: hidden` ancestors' padding boxes; null when unclipped. */
  clip: UIRect | null;
  /** Its nearest `overflow: hidden` ancestor. */
  clipper: Entry | null;
  /** With `overflow: hidden`: its own padding box. */
  childClip: UIRect | null;
  /** Its place in its canvas's draw order. */
  order: number;
  /**
   * ADR 0422 wave 3: the clips a point must fall in to reach it, as each clipper's padding box in layout space with the
   * inverse of that clipper's transform (null: untransformed). Clips in one frame are merged into one rectangle.
   */
  clips: readonly ClipStep[];
  /** Its whole transform (its ancestors' and its own; null: none) and that inverted (null: none, or a scale of 0 flattens it). */
  transform: UIAffine | null;
  inverse: UIAffine | null;
  /** The axis-aligned bounds of what's drawn of it, in canvas UI pixels: transformed, then clipped. */
  bounds: UIRect;
  /** ADR 0427: the clips that don't scroll (navigation reaches elements scrolled out of view), and `bounds` cut by those only. */
  reachClips: readonly ClipStep[];
  reach: UIRect;
  /** ADR 0427: a clipping element's scroll state; null otherwise. */
  scroll: UIScrollInfo | null;
  /** ADR 0430: the filter drawn over it: its own steps, then its ancestors' (lengths in canvas UI pixels); null: none. */
  filter: readonly UIFilterStep[] | null;
  /** ADR 0432: its `backdrop-filter` (its own steps only, lengths through its transform); null: none. */
  backdrop?: readonly UIFilterStep[] | null;
}

/** One clip (ADR 0422): a rectangle in layout space, tested after mapping the point through `inverse`. `empty`: hides everything (a clipper scaled to 0). */
export interface ClipStep {
  readonly rect: UIRect;
  readonly transform: UIAffine | null;
  readonly inverse: UIAffine | null;
  readonly empty: boolean;
}

/** A measured text's size and its first baseline down from its content box's top (none for an empty text). */
export type MeasuredText = { width: number; height: number; baseline?: number };

export interface Entry {
  readonly comp: UIComponentType;
  readonly kind: UIKind;
  readonly node: LayoutNode;
  /** Its layout parent (null for a canvas root, or while it has none). */
  parent: Entry | null;
  /** Layout children as last attached, in order. */
  children: Entry[];
  /** Its canvas (itself for a canvas); null while it has none (not laid out). */
  canvas: CanvasEntry | null;
  /** Text and input field elements: the text run last measured (its dirty signature, with `measuredEpoch`). */
  run: UITextRun | null;
  /** The font epoch `run` was measured in (a font arriving changes every text's size). */
  measuredEpoch: number;
  /** The values last given to its layout node, by `applyProperties` slot, so unchanged ones aren't set again. */
  applied: unknown[];
  /** Last laid-out result, in its canvas's UI pixels. */
  box: { x: number; y: number; width: number; height: number; visible: boolean; opacity: number };
  /** Clip and draw order from the last layout (ADR 0422). */
  place: Placement;
  /**
   * ADR 0428: a select's list: a layout root of its own that its options lay out in (the select's node is measured, for
   * its label, and has no children), placed below the select when it's read.
   */
  popup?: LayoutNode;
  /** ADR 0428: a form element's parts at the last layout, and their key (`formParts.ts`). */
  parts?: UIPart[] | null;
  partsKey?: string;
  /** ADR 0428: what else a measured element's size depends on (a select's option labels, a text area's rows). */
  measureKey?: string;
  /**
   * ADR 0434: its text's sizes by wrap width since it was last marked dirty: the layout engine asks a text for several sizes
   * (min-content, max-content, its room), and the same width shouldn't reach the host's text measuring twice.
   */
  measured?: Map<number, MeasuredText>;
  /**
   * ADR 0429: an inline run (a text's inline child): the element it's inside (its text, or an inline element), which events
   * travel up through. It has no layout node in the tree; its box is its fragments' bounds, from its text's layout.
   */
  inlineIn?: Entry | null;
  /** ADR 0429: a text with runs: its inline layout at its content width (null otherwise), and what it was laid out for. */
  inline?: UIInlineLayout | null;
  inlineFor?: { run: UITextRun; width: number; inset: string };
  /** ADR 0429: its runs' fragments in canvas UI pixels (layout space): what hit-testing resolves a point on the text to. */
  inlineHits?: { x: number; y: number; width: number; height: number; owner: Entry | null }[];
  /** ADR 0432: an atomic inline box: the text whose lines it's on (null otherwise), and its margin box's size and baseline at its last layout. */
  atomOf?: Entry | null;
  atomSize?: UIInlineAtomSize | null;
  /** ADR 0432: a text's atomic inline boxes (inside its runs too), from the last sync. */
  atoms?: Entry[];
  /** ADR 0429: a text's inline runs (every inline descendant), from the last sync. */
  inlineRuns?: Entry[];
  /**
   * ADR 0667: where the last read of the layout placed it (its border box's corner, canvas UI pixels) and what it inherited
   * there, so a change that only moves or fades it places its subtree again from here. `readAt` tells reads apart.
   */
  readFrom?: { readonly x: number; readonly y: number; readonly inherited: readonly [visible: boolean, opacity: number, clip: UIRect | null, clipper: Entry | null, clips: readonly ClipStep[], reachClips: readonly ClipStep[], parentTransform: UIAffine | null, parentFilter: readonly UIFilterStep[] | null] };
  readAt?: number;
  /** ADR 0667: whether its component was active and enabled at the last check (activation is no field change). */
  active?: boolean;
}

export interface CanvasEntry extends Entry {
  readonly comp: UICanvas;
  scale: number;
  width: number;
  height: number;
  /** Elements in tree order (parents first), from the last sync. */
  elements: Entry[];
  /** The same elements in draw order (ADR 0422: `zIndex`, then document order): picking walks it from the end. */
  painted: Entry[];
  /** ADR 0427: `painted` with each scroller's scrollbars after its last descendant, as they're drawn: hit-testing walks it from the end. */
  hitOrder: HitItem[];
}

/** An element, or one of a scroller's scrollbars (ADR 0427), in hit-testing order. */
export type HitItem = Entry | { readonly bar: "x" | "y"; readonly scroller: Entry };

export const NO_PLACE: Placement = { clip: null, clipper: null, childClip: null, order: 0, clips: [], transform: null, inverse: null, bounds: { x: 0, y: 0, width: 0, height: 0 }, reachClips: [], reach: { x: 0, y: 0, width: 0, height: 0 }, scroll: null, filter: null };

/** ADR 0429: the element events go up to from `e`: an inline run's text or inline element, else its layout parent. */
export function up(e: Entry): Entry | null {
  return e.inlineIn ?? e.parent;
}

/** The layout node an entry's children are in: its own, or (ADR 0428) a select's list. */
export function holder(e: Entry): LayoutNode {
  return e.popup ?? e.node;
}

/** ADR 0428: the open select whose list `e` is in (at or below one of its options), or null. */
export function openSelectAbove(e: Entry): Entry | null {
  for (let at = e.parent; at && at.kind !== "canvas"; at = at.parent) if (at.kind === "select") return (at.comp as UISelect).open ? at : null;
  return null;
}

/** ADR 0426: an element and its ancestors below its canvas, the element first. */
export function pathOf(e: Entry): Entry[] {
  const out: Entry[] = [];
  for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) out.push(at);
  return out;
}

/** ADR 0432: the text elements and inline runs at or above `e` (what `:hover` and `:active` apply to). */
export function textsOn(e: Entry | null): ReadonlySet<UIComponentType> | undefined {
  let out: Set<UIComponentType> | undefined;
  for (let at = e; at && at.kind !== "canvas"; at = up(at)) if (at.kind === "text") (out ??= new Set()).add(at.comp);
  return out;
}

/** ADR 0426: the nearest element both are in (themselves included), below their canvas; null when they share none. */
export function commonAncestor(a: Entry, b: Entry): Entry | null {
  const path = pathOf(a);
  for (let at: Entry | null = b; at && at.kind !== "canvas"; at = up(at)) if (path.includes(at)) return at;
  return null;
}

/** HTML's `inert`: the element or one it's in is inert (the pointer passes through it). */
function inertEntry(e: Entry): boolean {
  for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) if ((at.comp as { inert?: boolean }).inert) return true;
  return false;
}

/** True when the pointer can reach `e`: active, shown, laid out in a canvas and not inert. */
export function hittable(e: Entry): boolean {
  return e.comp.isActiveAndEnabled && e.box.visible && e.canvas !== null && !inertEntry(e);
}

/** ADR 0426: a press in a button (ADR 0428: any control) that isn't interactable doesn't click (the DOM's disabled controls). */
export function disabledPath(e: Entry): boolean {
  for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) if (isFocusableUI(at.comp) && !at.comp.interactable) return true;
  return false;
}

/** ADR 0427: the elements at or above `e` the player scrolls (`overflow` `auto` or `scroll`), innermost first. */
export function scrollChain(e: Entry): Entry[] {
  const out: Entry[] = [];
  for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) {
    const s = at.place.scroll;
    if (s && (s.userX || s.userY) && at.box.visible) out.push(at);
  }
  return out;
}

/**
 * ADR 0427: the scroller in `chain` (innermost first) that takes a scroll of `dx`, `dy`: the first that scrolls that
 * way and can still move, chaining outward, unless a scroller that can't move has `overscroll-behavior` `contain` or
 * `none`, which ends the chain there.
 */
export function pickScroller(chain: readonly Entry[], dx: number, dy: number): Entry | null {
  if (dx === 0 && dy === 0) return null;
  for (const e of chain) {
    const s = e.place.scroll!;
    const okX = dx === 0 || (s.userX && canMove(s.x, s.minX, s.maxX, dx));
    const okY = dy === 0 || (s.userY && canMove(s.y, s.minY, s.maxY, dy));
    if (okX && okY) return e;
    if ((e.comp as UIScrollable).overscrollBehavior !== "auto") return null;
  }
  return null;
}

/** The interactive element a pointer on `e` goes to: `e` itself or its nearest interactive ancestor, below its canvas. */
export function handlerOf(e: Entry): Entry | null {
  for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) if (isInteractiveKind(at.kind)) return at;
  return null;
}

/**
 * ADR 0432: an element's direction: its own `direction`, else its nearest ancestor's, else `ltr` (the canvas's).
 * ADR 0515: an atomic inline box inherits it from the text it's on (through `up`), as CSS's `direction` inherits.
 */
export function directionOf(e: Entry | null): "ltr" | "rtl" {
  for (let at = e; at && at.kind !== "canvas"; at = up(at)) {
    const d = (at.comp as UIScrollable).direction;
    if (d === "ltr" || d === "rtl") return d;
  }
  return "ltr";
}

/** A canvas point in `e`'s own layout frame (through the inverse of its whole transform). */
export function toLocal(e: Entry, x: number, y: number): [number, number] {
  return e.place.inverse ? applyAffine(e.place.inverse, x, y) : [x, y];
}

/** True when a canvas point lies in every clip. */
export function inClips(x: number, y: number, clips: readonly ClipStep[]): boolean {
  for (const c of clips) {
    if (c.empty) return false;
    const [lx, ly] = c.inverse ? applyAffine(c.inverse, x, y) : [x, y];
    if (!inRect(lx, ly, c.rect)) return false;
  }
  return true;
}

/** True when a canvas point lies on the element's box as drawn (its transform inverted), and in its clips. */
export function onDrawnBox(e: Entry, x: number, y: number): boolean {
  const p = e.place;
  if (p.transform && !p.inverse) return false; // flattened to nothing
  const [lx, ly] = toLocal(e, x, y);
  const b = e.box;
  return lx >= b.x && lx <= b.x + b.width && ly >= b.y && ly <= b.y + b.height && inClips(x, y, p.clips);
}

/** A clipper's clip added to the chain (ADR 0422): merged into the last one when both are in the same (untransformed) frame. */
export function withClip(clips: readonly ClipStep[], rect: UIRect, transform: UIAffine | null, inverse: UIAffine | null): readonly ClipStep[] {
  const last = clips[clips.length - 1];
  if (!transform && last && !last.transform && !last.empty) return [...clips.slice(0, -1), { ...last, rect: intersectRect(rect, last.rect) }];
  return [...clips, { rect, transform, inverse, empty: !!transform && !inverse }];
}

/** The axis-aligned bounds of a box as drawn: its transformed corners, cut down by each clip's transformed bounds. */
export function drawnBounds(box: UIRect, transform: UIAffine | null, clips: readonly ClipStep[]): UIRect {
  let r = transform ? boundsOf(transformRect(transform, box)) : box;
  for (const c of clips) r = c.empty ? { x: r.x, y: r.y, width: 0, height: 0 } : intersectRect(r, c.transform ? boundsOf(transformRect(c.transform, c.rect)) : c.rect);
  return r;
}

/**
 * The part of an element's box its clips leave, in its own layout frame (the editor's outline of a clipped element). A
 * clip turned against the element (a rotated clipper with an unrotated child, or the reverse) isn't a rectangle in its
 * frame and is left out, so the outline is the box there.
 */
export function localClip(box: UIRect, p: Placement): UIRect | null {
  let r: UIRect = box;
  let any = false;
  for (const c of p.clips) {
    if (c.empty) return { x: box.x, y: box.y, width: 0, height: 0 };
    // The clipper's frame to the element's: inverse(element) · clipper.
    const rel = p.inverse ? (c.transform ? multiply(p.inverse, c.transform) : p.inverse) : c.transform;
    if (rel && (Math.abs(rel[1]) > 1e-9 || Math.abs(rel[2]) > 1e-9 || rel[0] <= 0 || rel[3] <= 0)) continue;
    r = intersectRect(r, rel ? boundsOf(transformRect(rel, c.rect)) : c.rect);
    any = true;
  }
  return any ? r : null;
}
