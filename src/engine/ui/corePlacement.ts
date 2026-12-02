/**
 * ADR 0515: reading a computed layout into the UI core's entries: each element's box in canvas UI pixels, visibility,
 * opacity, clips, transform, filters and scroll state (ADR 0422, 0427, 0430), inline runs' and atomic inline boxes'
 * places on their texts' lines (ADR 0429, 0432), and each canvas's draw and hit-testing order. Not public API.
 */
import type { LayoutBox, LayoutEdge, LayoutTree } from "./taffy/layoutTree";
import type { UICanvas, UIComponentType, UISelect, UIText } from "./components";
import { clipsChildren, isUserScroller } from "./elementKinds";
import { intersectRect, type UIRect } from "./layout";
import type { UIScrollInfo } from "./uiCoreTypes";
import { compose, invert, localTransform, type UIAffine, type UITransformFields } from "./transform2d";
import { backdropFilterStepsOf, filterStepsOf, transformFilterSteps, type UIFilterFields, type UIFilterStep } from "./filters";
import { INLINE_ASCENT, INLINE_DESCENT } from "./text/inlineLayout";
import { drawnBounds, openSelectAbove, up, withClip, type CanvasEntry, type ClipStep, type Entry, type HitItem } from "./coreEntries";
import { scrollOf, type ScrollSettle } from "./coreScroll";
import type { UITextMeasure } from "./coreText";

/** What reading a layout needs from the core. */
export interface LayoutReaderParts {
  readonly text: UITextMeasure;
  /** The entry of a laid-out component (an inline run's owner), if it has one. */
  readonly entryOf: (c: UIComponentType) => Entry | undefined;
  /** Where a scroller's offsets settle (null: a passive core leaves them). */
  readonly settle: ScrollSettle | null;
}

/** What an element inherits from where its parent placed it: visibility, opacity, clips, its parent's transform and filter. */
type Inherited = Entry["readFrom"] extends infer R ? (R extends { inherited: infer I } ? I : never) : never;

/** One read of a canvas's layout: `collect` lists its elements (a whole read), `at` tells this read's visits apart. */
interface Read {
  readonly canvas: CanvasEntry;
  readonly tree: LayoutTree;
  readonly collect: boolean;
  readonly at: number;
}

/** A finite number, else 0. */
function fin(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

/** A laid-out box's padding plus border on one side: how far its content box is inset from its border box. */
function insetOf(b: LayoutBox, side: LayoutEdge): number {
  return fin(b.padding[side]) + fin(b.border[side]);
}

/** The smallest rectangle holding both. */
function unionRect(a: UIRect, b: UIRect): UIRect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function zOf(e: Entry): number {
  const z = (e.comp as { zIndex?: number }).zIndex;
  return typeof z === "number" && Number.isFinite(z) ? z : 0;
}

/** True for an element that draws its descendants together, ordered among themselves (ADR 0422): a non-zero `zIndex` or an `overflow` that clips. */
function stacks(e: Entry): boolean {
  if (e.kind === "canvas") return true;
  return zOf(e) !== 0 || clipsChildren(e.comp);
}

/**
 * A canvas's elements in draw order, as CSS paints stacking contexts (ADR 0422): within each group (the canvas, or an
 * element that `stacks`), its members are its descendants down to (and including) nested groups, stably sorted by
 * `zIndex`, so equal ones keep document order and parents stay before their children; each nested group is followed
 * by its own members.
 */
function paintOrder(root: Entry): Entry[] {
  const out: Entry[] = [];
  const group = (g: Entry) => {
    const members: Entry[] = [];
    const gather = (p: Entry) => {
      for (const c of p.atoms?.length ? [...p.children, ...p.atoms] : p.children) {
        members.push(c);
        if (!stacks(c)) gather(c);
      }
    };
    gather(g);
    const sorted = members.some((m) => zOf(m) !== 0) ? members.map((m, i) => ({ m, i, z: zOf(m) })).sort((a, b) => a.z - b.z || a.i - b.i).map((x) => x.m) : members;
    for (const m of sorted) {
      out.push(m);
      if (stacks(m)) group(m);
    }
  };
  group(root);
  return out;
}

/**
 * ADR 0427: hit-testing order: the draw order with each scroller's scrollbars right after its last descendant (they're
 * drawn over its content, under whatever is drawn after it). A scroller's descendants follow it in `painted`.
 */
function hitOrderOf(painted: readonly Entry[]): HitItem[] {
  const index = new Map<Entry, number>();
  painted.forEach((e, i) => index.set(e, i));
  const lastOf = (e: Entry): number => {
    let last = index.get(e) ?? -1;
    for (const c of e.children) last = Math.max(last, lastOf(c));
    return last;
  };
  const after = new Map<number, HitItem[]>();
  for (let i = painted.length - 1; i >= 0; i--) {
    const e = painted[i];
    const s = e.place.scroll;
    if (!s || (!s.barX && !s.barY)) continue;
    const at = lastOf(e);
    const list = after.get(at) ?? [];
    // An outer scroller's bars go after an inner one's ending at the same place (visited later, pushed last).
    if (s.barX) list.push({ bar: "x", scroller: e });
    if (s.barY) list.push({ bar: "y", scroller: e });
    after.set(at, list);
  }
  if (!after.size) return painted as HitItem[];
  const out: HitItem[] = [];
  painted.forEach((e, i) => {
    out.push(e);
    const bars = after.get(i);
    if (bars) out.push(...bars);
  });
  return out;
}

export class UILayoutReader {
  constructor(private readonly parts: LayoutReaderParts) {}

  /**
   * ADR 0432: lay every atomic inline box out as a layout root of its own at its content's size (CSS's shrink-to-fit with room to
   * spare), innermost first, each text holding atoms taking their sizes into its runs before the box it's in is laid out.
   */
  layoutAtoms(tree: LayoutTree, entries: Iterable<Entry>): void {
    const items: { e: Entry; depth: number }[] = [];
    const depthOf = (e: Entry) => {
      let d = 0;
      for (let at: Entry | null = e; at && at.kind !== "canvas"; at = up(at)) d++;
      return d;
    };
    for (const e of entries) {
      if (!e.canvas) continue;
      if (e.atomOf) items.push({ e, depth: depthOf(e) });
      else if (e.kind === "text" && e.atoms?.length && e.run) items.push({ e, depth: depthOf(e) });
    }
    if (!items.length) return;
    items.sort((a, b) => b.depth - a.depth);
    for (const { e } of items) {
      if (!e.atomOf) {
        this.parts.text.updateRun(e);
        continue;
      }
      const n = e.node;
      tree.compute(n);
      const b = n.layout();
      const ml = fin(b.margin.left), mr = fin(b.margin.right), mt = fin(b.margin.top), mb = fin(b.margin.bottom);
      const w = b.width, h = b.height;
      const shown = e.comp.isActiveAndEnabled && (e.comp as { display?: string }).display !== "none";
      const size = shown ? { width: w + ml + mr, height: h + mt + mb, baseline: mt + this.atomBaseline(e, h, mb) } : { width: 0, height: 0, baseline: 0 };
      const was = e.atomSize;
      if (!was || was.width !== size.width || was.height !== size.height || was.baseline !== size.baseline) e.atomSize = size;
    }
  }

  /**
   * ADR 0432: an atomic inline box's baseline, down from its border box's top: its last line of text's (a text, a
   * button's label, a field's value: the last such element in it), or its bottom margin edge when it has none or doesn't
   * show its overflow (as CSS's inline blocks; an image, an SVG, a video, a checkbox).
   */
  private atomBaseline(atom: Entry, height: number, marginBottom: number): number {
    const bottom = height + marginBottom;
    if (clipsChildren(atom.comp)) return bottom;
    const find = (e: Entry, oy: number): number | null => {
      for (let i = e.children.length - 1; i >= 0; i--) {
        const ch = e.children[i];
        if (!ch.comp.isActiveAndEnabled || (ch.comp as { display?: string }).display === "none") continue;
        const found = find(ch, oy + ch.node.layout().y);
        if (found !== null) return found;
      }
      const run = e.run;
      if (!run) return null;
      const b = e.node.layout();
      const fs = run.fontSize, lh = fs * run.lineHeight;
      const contentBottom = b.height - insetOf(b, "bottom");
      return oy + contentBottom - (lh - (INLINE_ASCENT + INLINE_DESCENT) * fs) / 2 - INLINE_DESCENT * fs;
    };
    return find(atom, 0) ?? bottom;
  }

  /**
   * Read the layout's boxes into the entries' absolute (canvas UI pixel) boxes, visibility and opacity, in tree order; then
   * their clips (`overflow: hidden` ancestors' padding boxes) and draw order (ADR 0422).
   */
  readLayout(canvas: CanvasEntry, tree: LayoutTree): void {
    canvas.elements = [];
    const cv = canvas.comp.isActiveAndEnabled;
    canvas.box = { x: 0, y: 0, width: canvas.width, height: canvas.height, visible: cv, opacity: 1 };
    const read: Read = { canvas, tree, collect: true, at: ++this.reads };
    this.walk(read, canvas, 0, 0, [cv, 1, null, null, [], [], null, null]);
    canvas.painted = paintOrder(canvas);
    // ADR 0428: open selects' lists draw (and take the pointer) above everything else in their canvas.
    const lists = canvas.painted.filter((e) => openSelectAbove(e));
    if (lists.length) canvas.painted = [...canvas.painted.filter((e) => !lists.includes(e)), ...lists];
    canvas.painted.forEach((e, i) => (e.place.order = i));
    canvas.hitOrder = hitOrderOf(canvas.painted);
  }

  /**
   * ADR 0667: place again the subtrees of `changed` elements (of `canvas`, its elements in tree order) whose boxes the
   * layout didn't move: only what places them changed (their transform, opacity, visibility, scroll, filters). Each is
   * visited from where its parent put it at the last read, with what it inherited then; nested ones once, from the top.
   * The draw order stays (it follows `zIndex` and clipping, layout's); the hit-testing order is made again (scrollbars).
   */
  replace(canvas: CanvasEntry, tree: LayoutTree, changed: (e: Entry) => boolean): boolean {
    const read: Read = { canvas, tree, collect: false, at: ++this.reads };
    let any = false;
    for (const e of canvas.elements) {
      if (e.readAt === read.at || !changed(e) || !e.readFrom) continue;
      const from = e.readFrom;
      this.visit(read, e, from.x, from.y, e.node.layout(), from.inherited);
      any = true;
    }
    if (!any) return false;
    canvas.painted.forEach((e, i) => (e.place.order = i));
    canvas.hitOrder = hitOrderOf(canvas.painted);
    return true;
  }

  private reads = 0;

  private walk(read: Read, parent: Entry, ox: number, oy: number, inherited: Inherited): void {
    for (const e of parent.children) {
      const b = e.node.layout();
      this.visit(read, e, ox + b.x, oy + b.y, b, inherited);
    }
  }

  /** One element, its border box at `x`, `y` (canvas UI pixels, layout space), then its children. */
  private visit(read: Read, e: Entry, x: number, y: number, laid: LayoutBox, inherited: Inherited): void {
    const [visible, opacity, clip, clipper, clips, reachClips, parentTransform, parentFilter] = inherited;
    const { canvas, tree } = read;
    e.readFrom = { x, y, inherited };
    e.readAt = read.at;
    const c = e.comp as Exclude<UIComponentType, UICanvas>;
    const v = visible && c.isActiveAndEnabled && c.visible && c.display !== "none";
    const o = opacity * c.opacity;
    const { width, height } = laid;
    e.box = { x, y, width, height, visible: v, opacity: o };
    let childClip: UIRect | null = null;
    let scroll: UIScrollInfo | null = null;
    if (clipsChildren(c)) {
      const { left: bl, top: bt, right: br, bottom: bb } = laid.border;
      childClip = { x: x + bl, y: y + bt, width: Math.max(0, width - bl - br), height: Math.max(0, height - bt - bb) };
      scroll = scrollOf(e, childClip, bl, bt, this.parts.text, this.parts.settle);
    }
    // ADR 0422 wave 3: its transform composes its parent's with its own; layout above ignored both.
    const transform = compose(parentTransform, localTransform(c as unknown as UITransformFields, e.box));
    const inverse = transform ? invert(transform) : null;
    // ADR 0430: its own filter (lengths through its transform) applies to it and its descendants, before its ancestors'.
    const own = filterStepsOf(c as unknown as UIFilterFields);
    const filter = own.length ? [...transformFilterSteps(own, transform), ...(parentFilter ?? [])] : parentFilter;
    // ADR 0432: its backdrop filter, its own only (what's behind it, not its subtree).
    const backdropOwn = backdropFilterStepsOf(c);
    const backdrop = backdropOwn.length ? transformFilterSteps(backdropOwn, transform) : null;
    const order = read.collect ? 0 : e.place.order;
    e.place = { clip, clipper, childClip, order, clips, transform, inverse, bounds: drawnBounds(e.box, transform, clips), reachClips, reach: drawnBounds(e.box, transform, reachClips), scroll, filter, backdrop };
    if (read.collect) canvas.elements.push(e);
    // ADR 0429: a text with inline runs is laid out at its content width; its runs get their fragments' bounds.
    if (e.kind === "text") this.placeInline(e);
    if (e.popup) {
      // ADR 0428: a select's list lays out at least as wide as the select, below it (above it where it wouldn't fit),
      // outside every clip; shown only while the select is open.
      const list = e.popup;
      list.setMinWidth(width);
      tree.compute(list);
      const lb = list.layout();
      const lh = lb.height;
      const below = y + height;
      const top = below + lh > canvas.height && y - lh >= 0 ? y - lh : below;
      this.walk(read, e, x - lb.x, top - lb.y, [v && (c as UISelect).open, o, null, null, [], [], transform, filter]);
      return;
    }
    // ADR 0427: its children are drawn moved by its scroll; only a clip that doesn't scroll keeps navigation out.
    const sx = scroll?.x ?? 0, sy = scroll?.y ?? 0;
    const nextClips = childClip ? withClip(clips, childClip, transform, inverse) : clips;
    const nextReach = childClip && !isUserScroller(c) ? withClip(reachClips, childClip, transform, inverse) : reachClips;
    const inner: Inherited = [v, o, childClip ? intersectRect(childClip, clip) : clip, childClip ? e : clipper, nextClips, nextReach, transform, filter];
    // ADR 0432: a text's atomic inline boxes, where its lines put them (each its own laid-out subtree), as its children.
    for (const atom of e.kind === "text" ? (e.atoms ?? []) : []) {
      const at = this.atomPlace(e, atom);
      if (at) this.visit(read, atom, at.x, at.y, atom.node.layout(), inner);
    }
    this.walk(read, e, x - sx, y - sy, inner);
  }

  /** ADR 0432: where an atomic inline box's border box goes on its text's lines (canvas UI pixels), or null when it's on none. */
  private atomPlace(text: Entry, atom: Entry): { x: number; y: number } | null {
    const laid = text.inline, runs = text.run?.runs;
    if (!laid || !runs) return null;
    const inset = laid.inset ?? { x: 0, y: 0 };
    for (const line of laid.lines) {
      for (const f of line.fragments) {
        if (runs[f.run].owner !== atom.comp || !runs[f.run].atom) continue;
        const m = atom.node.layout().margin;
        return { x: text.box.x + inset.x + f.x + fin(m.left), y: text.box.y + inset.y + f.top + fin(m.top) };
      }
    }
    return null;
  }

  /**
   * ADR 0429: lay a text's runs out at its content width (again only when its run, width or insets changed), and give each
   * of its inline runs a box (its fragments' bounds; at the text's content corner with no size when it has none) and the
   * text's placement, so events, `getBoundingClientRect` and hit-testing reach the run.
   */
  private placeInline(e: Entry): void {
    const run = e.run;
    if (!run?.runs) {
      e.inline = null;
      e.inlineFor = undefined;
      e.inlineHits = undefined;
      return;
    }
    const b = e.node.layout();
    const pl = insetOf(b, "left"), pt = insetOf(b, "top");
    const inner = Math.max(0, e.box.width - pl - insetOf(b, "right"));
    const insetKey = `${pl}|${pt}`;
    const f = e.inlineFor;
    let laid = e.inline;
    if (!laid || !f || f.run !== run || Math.abs(f.width - inner) > 1e-6 || f.inset !== insetKey) {
      laid = { ...this.parts.text.layoutRuns(run, inner + 1e-6, inner), inset: { x: pl, y: pt } };
      e.inline = laid;
      e.inlineFor = { run, width: inner, inset: insetKey };
    }
    const ox = e.box.x + pl, oy = e.box.y + pt;
    const hits: NonNullable<Entry["inlineHits"]> = [];
    const boxes = new Map<Entry, UIRect>();
    for (const line of laid.lines) {
      for (const fr of line.fragments) {
        const r = run.runs[fr.run];
        const owner = r.owner && r.owner !== e.comp ? (this.parts.entryOf(r.owner) ?? null) : null;
        const rect = { x: ox + fr.x, y: oy + line.top, width: fr.width, height: line.height };
        hits.push({ ...rect, owner });
        for (let at = owner; at && at !== e; at = at.inlineIn ?? null) {
          const b = boxes.get(at);
          boxes.set(at, b ? unionRect(b, rect) : rect);
        }
      }
    }
    // ADR 0432: an inline box's parts (its padding and border, past its glyphs) are its element's too, hit after the
    // fragments inside them (inner boxes before the boxes they're in).
    const boxHits: (typeof hits)[number][] = [];
    for (const line of laid.lines) {
      for (const part of line.boxes ?? []) {
        const owner = this.parts.entryOf(run.boxes![part.box].owner) ?? null;
        if (!owner) continue;
        const rect = { x: ox + part.x, y: oy + part.top, width: part.width, height: part.height };
        boxHits.push({ ...rect, owner });
        for (let at: Entry | null = owner; at && at !== e; at = at.inlineIn ?? null) {
          const b = boxes.get(at);
          boxes.set(at, b ? unionRect(b, rect) : rect);
        }
      }
    }
    for (let i = boxHits.length - 1; i >= 0; i--) hits.push(boxHits[i]);
    e.inlineHits = hits;
    for (const re of e.inlineRuns ?? []) {
      const rect = boxes.get(re) ?? { x: ox, y: oy, width: 0, height: 0 };
      re.box = { ...rect, visible: e.box.visible && re.comp.isActiveAndEnabled && (re.comp as UIText).visible !== false, opacity: e.box.opacity * ((re.comp as UIText).opacity ?? 1) };
      re.place = { ...e.place, childClip: null, scroll: null, bounds: drawnBounds(rect, e.place.transform, e.place.clips), reach: drawnBounds(rect, e.place.transform, e.place.reachClips) };
    }
  }
}
