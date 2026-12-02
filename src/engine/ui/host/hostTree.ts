/**
 * A tree of hosted UI elements under a canvas (ADR 0423, 0519): the DOM-like operations a renderer calls (create, set
 * attributes, set text, move, remove, restyle, query), and its frame steps (events, flush hooks, the late sync that
 * notes what changed around it before the styler restyles). Restyling is its `UIHostStyler`'s, node references its
 * `UIHostReferences`'.
 */
import type { World } from "../../core/World";
import type { GameObject } from "../../core/GameObject";
import { Locale } from "../../localisation/Locale";
import { uiPreferencesVersion } from "../preferences";
import { UICanvas, UIInputField, UIText, type UIComponentType } from "../components";
import { samePseudoState, uiPseudoState, uiTypeOfTag } from "../elementKinds";
import type { UIMediaEnvironment, UITag } from "../document/types";
import { takeUIAnimationEvents, uiAnimationOwnerGone } from "../animation/UIAnimator";
import { requireCascade, selectorList } from "./hostCascade";
import { targetOf, UIHostElement, walk, walkAll, type UIHostSource } from "./hostElement";
import { UIHostEvent } from "./hostEvents";
import { markupOf, writeContentAttributes } from "./hostMarkup";
import { UIHostReferences } from "./hostReferences";
import { laidOutCanvas, noteHostChange, notifyChanged, registerElement, relayoutOnce, trackTree, untrackTree } from "./hostRegistry";
import { UIHostStyler } from "./hostStyler";
import { hostSheets, lastSheets } from "./hostStyles";

/** ADR 0432: a canvas's reference resolution, what viewport lengths resolve against before its first layout. */
/** The same attributes with the same values, in the same order (the order an inline style's declarations cascade in). */
function sameAttributes(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  const bs = b.entries();
  for (const [k, v] of a) {
    const [l, w] = bs.next().value!;
    if (k !== l || v !== w) return false;
  }
  return true;
}

/** ADR 0667: the same attributes with the same values, in the same order, apart from `style` (which may differ, come or go). */
function sameApartFromStyle(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a === b) return true;
  const bs = b.entries();
  for (const [k, v] of a) {
    if (k === "style") continue;
    let next = bs.next();
    if (!next.done && next.value[0] === "style") next = bs.next();
    if (next.done || next.value[0] !== k || next.value[1] !== v) return false;
  }
  for (let next = bs.next(); !next.done; next = bs.next()) if (next.value[0] !== "style") return false;
  return true;
}

function referenceSize(canvas: UIComponentType): UIMediaEnvironment {
  const r = (canvas as UICanvas).referenceResolution;
  return { width: r.x, height: r.y };
}

/**
 * A tree of hosted UI elements under a canvas, the root, made under `parent` (a `UIView`'s node). The
 * element operations are what a DOM-like renderer needs: create (under a parent, before a sibling), set
 * attributes, set text, move, remove, listen. Await `loadUIHostSupport()` before making one.
 */
export class UIHostTree {
  /** The canvas every element is under. Its fields belong to the tree's owner (a `UIView` copies its own onto it). */
  readonly root: UIHostElement;
  private readonly flushHooks = new Set<() => void>();
  private styledVersion = -1;
  private localeEpoch = Locale.epoch;
  /** ADR 0431: the `UIPreferences` the styles last matched `@media` against. */
  private prefsVersion = uiPreferencesVersion();
  private shapeChanged = false;
  private disposed = false;
  /** ADR 0432: an element's attributes (an inline style) have a viewport length: a canvas resize restyles the tree. */
  private attrsUseViewport = false;
  private readonly styler: UIHostStyler;
  private readonly references = new UIHostReferences();

  constructor(
    readonly world: World,
    parent: GameObject,
    /** What relative asset paths in attributes resolve against when an element has no source file. */
    readonly file: string,
  ) {
    requireCascade();
    this.styler = new UIHostStyler(this, () => {
      this.shapeChanged = true;
      noteHostChange();
    });
    const root = new UIHostElement(this, "Canvas", "Canvas", null, false);
    root._node = world._createNode("Canvas", parent.entity);
    root._comp = world._addComponent(root._node.entity, UICanvas);
    root._target = targetOf(root, "Canvas", null);
    root._target.media = this.canvasSize(root._comp);
    root._target.viewport = root._target.media ?? referenceSize(root._comp);
    root._markup = markupOf("Canvas", new Map(), file);
    registerElement(root);
    this.root = root;
    this.styledVersion = hostSheets().version;
    this.styler.resolve(root); // `:root` variables, which its children inherit
    trackTree(this);
    notifyChanged(this);
  }

  /** False once disposed (its owner went away) or its canvas node was destroyed. */
  get isValid(): boolean {
    return !this.disposed && this.root._node.isValid;
  }

  /**
   * Make an element of `uiTag` written as `tag` under `parent` (null: the canvas), before `before` (null:
   * last). `attributes` are as written: fields in kebab-case, `id`, `class`, `style`. `written` is every attribute as
   * the author wrote it (HTML-only ones too, `data-*`, `type`), which attribute selectors match (ADR 0422 wave 5);
   * absent: `attributes`. Not styled yet: call `restyle` on the top of a subtree once it's made.
   */
  create(tag: string, uiTag: UITag, parent: UIHostElement | null, before: UIHostElement | null, attributes: ReadonlyMap<string, string>, options: { source?: UIHostSource | null; synthetic?: boolean; written?: ReadonlyMap<string, string> } = {}): UIHostElement {
    const p = parent ?? this.root;
    const el = new UIHostElement(this, tag, uiTag, options.source ?? null, options.synthetic ?? false);
    el._node = this.world._createNode(attributes.get("id") || tag, p._node.entity);
    // The host is the maker of UI components (ADR 0421 as amended by 0423): `addComponent` refuses them.
    el._comp = this.world._addComponent(el._node.entity, uiTypeOfTag(uiTag));
    // ADR 0429: text the renderer made between a text element's inline children: a run of it, not an element.
    if (el.synthetic && el._comp instanceof UIText && p._comp instanceof UIText) el._comp._textPiece = true;
    // ADR 0432: a `<br>` is a forced line break, whatever the white space rules (a text that is only a line break is not).
    if (el._comp instanceof UIText && tag.toLowerCase() === "br") el._comp._lineBreak = true;
    el._parent = p;
    el._target = targetOf(el, tag, p._target);
    this.applyAttributes(el, attributes, options.written);
    registerElement(el);
    this.place(el, p, before);
    this.styler.created(el);
    this.styler.childrenChanged(p);
    this.styler.hasChanged(el);
    this.shapeChanged = true;
    noteHostChange();
    return el;
  }

  /**
   * Replace an element's attributes (all of them, as the renderer now has them, and `written` as in `create`); restyled
   * in this frame's late sync, with its siblings when the styles have sibling or structural selectors. ADR 0522: the same
   * attributes again change nothing (renderers write an element's whole set when one style property or class is set,
   * often to the value it has), as setting an attribute to its value restyles nothing in the DOM. ADR 0667: a change of
   * the inline `style` alone, when no selector reads `style` or uses `:has()`, restyles the element alone with the rules
   * it matched last time (its siblings and `:has()` anchors can't match differently).
   */
  setAttributes(el: UIHostElement, attributes: ReadonlyMap<string, string>, written?: ReadonlyMap<string, string>): void {
    if (!el._alive) return;
    const nextWritten = written ?? attributes;
    if (sameAttributes(el._attributes, attributes) && sameAttributes(el._written, nextWritten)) return;
    const styleOnly = this.styler.styleOnlyRestyles() && sameApartFromStyle(el._attributes, attributes) && sameApartFromStyle(el._written, nextWritten);
    this.applyAttributes(el, attributes, written);
    if (styleOnly) this.styler.restyleStyleOnly(el);
    else {
      this.styler.restyleWithSiblings(el);
      this.styler.hasChanged(el);
    }
    noteHostChange();
  }

  /** Write a Text's text (or an input field's value): content, never style. */
  setText(el: UIHostElement, text: string): void {
    if (!el._alive) return;
    const c = el._comp;
    if (c instanceof UIText) {
      if ((c.text === "") !== (text === "")) {
        if (lastSheets().structure) this.styler.restyleLater(el); // `:empty`
        this.styler.hasChanged(el); // `:has(:empty)`
      }
      c.text = text;
    } else if (c instanceof UIInputField) c.value = text;
    noteHostChange();
  }

  /** Move an element to `parent` (null: the canvas), before `before` (null: last). */
  move(el: UIHostElement, parent: UIHostElement | null, before: UIHostElement | null): void {
    if (!el._alive) return;
    const p = parent ?? this.root;
    const from = el._parent!;
    const i = from._children.indexOf(el);
    if (i >= 0) from._children.splice(i, 1);
    if (from !== p) {
      this.world._setParent(el._node.entity, p._node.entity, false);
      el._parent = p;
      el._target.parent = p._target;
      this.styler.restyleLater(el); // descendant selectors may match differently
      this.styler.childrenChanged(from);
    }
    this.styler.hasChanged(el, from); // where it was
    this.place(el, p, before);
    this.styler.childrenChanged(p);
    this.styler.hasChanged(el);
    this.shapeChanged = true;
    noteHostChange();
  }

  /** Remove an element and its subtree: hidden now, destroyed at the end of the frame (at once outside a frame). */
  remove(el: UIHostElement): void {
    if (!el._alive || el === this.root) return;
    const parent = el._parent;
    if (parent) {
      const i = parent._children.indexOf(el);
      if (i >= 0) parent._children.splice(i, 1);
    }
    walkAll(el, (e) => {
      e._alive = false;
      e._listeners.clear();
      this.styler.forget(e);
      this.references.forget(e);
    });
    this.references.removed();
    if (parent) {
      this.styler.childrenChanged(parent);
      this.styler.hasChanged(el, parent);
    }
    if (el._node.isValid) {
      el._node.setActive(false);
      this.world._destroyNode(el._node.entity);
      this.world.applyDestroys(); // now outside a frame, at its end inside one
    }
    this.shapeChanged = true;
    noteHostChange();
  }

  /** Resolve an element's style (and its subtree's) now: a new subtree shows styled before the next frame. */
  restyle(el: UIHostElement): void {
    if (!el._alive) return;
    hostSheets();
    this.styler.resolve(el);
    this.references.resolve(this.root);
    noteHostChange();
  }

  /**
   * Lay the UI out now, as reading geometry does in the DOM (ADR 0423: `getBoundingClientRect` and the renderer's
   * `measure` hook, which Svelte's transitions and `animate:` read right after changing the tree): pending restyles run,
   * then the UI core that lays this World out (its pointer router) lays it out again. Nothing happens when no hosted
   * tree changed since the last time in this frame, or when nothing lays the World out (a headless World).
   */
  layoutNow(): void {
    if (!this.isValid) return;
    hostSheets();
    this.styler.resolveDirty();
    relayoutOnce(this.world);
  }

  /** Run `hook` each frame before the tree restyles (the renderer flushes its queued updates there). Returns a function that stops it. */
  onFlush(hook: () => void): () => void {
    this.flushHooks.add(hook);
    return () => this.flushHooks.delete(hook);
  }

  /** The first element a selector matches (the canvas excluded), or null. */
  query(selector: string): UIHostElement | null {
    return this._query(selector, this.root, true);
  }

  /** Every element a selector matches, in tree order. */
  queryAll(selector: string): UIHostElement[] {
    return this._query(selector, this.root, false);
  }

  /** Remove the whole tree (its canvas included). `flush` false while the World is flushing destroys. */
  dispose(flush = true): void {
    if (this.disposed) return;
    this.disposed = true;
    untrackTree(this);
    uiAnimationOwnerGone(this.world, this);
    this.flushHooks.clear();
    walkAll(this.root, (e) => {
      e._alive = false;
      e._listeners.clear();
    });
    this.styler.clear();
    const node = this.root._node;
    if (node.isValid) {
      this.world._destroyNode(node.entity);
      if (flush) this.world.applyDestroys();
    }
    notifyChanged(this);
  }

  // --- Frame ------------------------------------------------------------------------------------

  /** @internal Whether its events are delivered this frame: it's valid and in play (not in the editor's edit mode). */
  _inPlay(): boolean {
    return this.isValid && !this.world.inEditMode(this.root._node.entity);
  }

  /** @internal After UI input routing and the frame's event records, before behaviors' update: last frame's transition and animation events (ADR 0422 wave 4), on their targets. */
  _collectEvents(): void {
    if (!this._inPlay()) return;
    for (const { element, event } of takeUIAnimationEvents(this.world, this)) {
      const el = element as UIHostElement;
      if (el._alive && (el._listeners.get(event.type)?.length ?? 0) > 0) el.dispatch(new UIHostEvent(event.type, el, event));
    }
  }

  /** @internal Late update, before the restyle: the flush hooks (queued renderer updates). */
  _flush(): void {
    if (!this.isValid) return;
    for (const hook of [...this.flushHooks]) {
      try {
        hook();
      } catch (err) {
        console.error("[myco] a UI host flush hook threw:", err);
      }
    }
  }

  /** @internal After the flush: stylesheet, language, pseudo-class, attribute and class restyles. */
  _lateSync(): void {
    if (!this.isValid) return;
    const sheets = hostSheets();
    const styler = this.styler;
    if (this.styledVersion !== sheets.version) {
      this.styledVersion = sheets.version;
      styler.restyleLater(this.root);
    }
    if (this.localeEpoch !== Locale.epoch) {
      this.localeEpoch = Locale.epoch;
      const language = Locale.language;
      walk(this.root, (el) => {
        el._target.lang = language;
      });
      if (sheets.lang) styler.restyleLater(this.root);
    }
    // ADR 0431: and when the player's UI preferences (reduced motion, colour scheme) change.
    if (this.prefsVersion !== uiPreferencesVersion()) {
      this.prefsVersion = uiPreferencesVersion();
      if (sheets.media) styler.restyleLater(this.root);
    }
    // ADR 0422 wave 5: `@media` rules match again when the canvas (last frame's layout) changes size.
    const size = this.canvasSize();
    const was = this.root._target.media;
    if (size && (!was || was.width !== size.width || was.height !== size.height)) {
      this.root._target.media = size;
      if (sheets.media) {
        styler.restyleLater(this.root);
        if (!was) styler.firstMedia = true; // the view's first size isn't a change to animate
      }
    }
    // ADR 0432: viewport lengths follow the canvas (its reference resolution until the first layout).
    const viewport = size ?? referenceSize(this.root._comp);
    const vp = this.root._target.viewport;
    if (!vp || vp.width !== viewport.width || vp.height !== viewport.height) {
      this.root._target.viewport = viewport;
      if (sheets.viewport || this.attrsUseViewport) {
        styler.restyleLater(this.root);
        if (!was) styler.firstMedia = true; // nor is a size before or at the first layout
      }
    }
    walk(this.root, (el) => {
      const state = uiPseudoState(el._comp);
      const s = el._target.state;
      if (!samePseudoState(state, s)) {
        el._target.state = state;
        if (sheets.pseudo) styler.restyleWithSiblings(el);
        styler.hasChanged(el); // `:has(:hover)`
      }
    });
    styler.resolveDirty();
    this.references.resolve(this.root);
    styler.firstMedia = false;
    if (this.shapeChanged) {
      this.shapeChanged = false;
      notifyChanged(this);
    }
  }

  /** @internal */
  _query<F extends boolean>(selector: string, within: UIHostElement, first: F): F extends true ? UIHostElement | null : UIHostElement[];
  _query(selector: string, within: UIHostElement, first: boolean): UIHostElement | null | UIHostElement[] {
    const selectors = selectorList(selector);
    const P = requireCascade();
    const out: UIHostElement[] = [];
    const visit = (el: UIHostElement): boolean => {
      if (!el._alive) return false;
      if (selectors.some((s) => P.matchSelector(s, el._target))) {
        out.push(el);
        if (first) return true;
      }
      for (const c of el._children) if (visit(c)) return true;
      return false;
    };
    for (const c of within._children) if (visit(c)) break;
    return first ? (out[0] ?? null) : out;
  }

  /**
   * @internal ADR 0432 (the animator's owner hook): an animation wrote `value` to `field` of `element`; inherited values
   * pass on to the children that inherit them.
   */
  _animatedWrite(element: object, field: string, value: unknown): void {
    const el = element as UIHostElement;
    if (el.tree !== this) return;
    this.styler.animatedWrite(el, field, value);
  }

  // --- Inside -----------------------------------------------------------------------------------

  private place(el: UIHostElement, parent: UIHostElement, before: UIHostElement | null): void {
    const siblings = parent._children;
    let i = before ? siblings.indexOf(before) : -1;
    if (i < 0) i = siblings.length;
    siblings.splice(i, 0, el);
    // Node order is layout and draw order; a generated `::before` (ADR 0432) stays first, an `::after` last.
    this.world._setSiblingIndex(el._node.entity, i + (parent._before ? 1 : 0));
  }

  /** The canvas's size in UI pixels at the World's last layout, which `@media` matches (null before one). */
  private canvasSize(canvas: UIComponentType = this.root._comp): UIMediaEnvironment | null {
    const c = laidOutCanvas(this.world, canvas);
    return c ? { width: c.width, height: c.height } : null;
  }

  private applyAttributes(el: UIHostElement, attributes: ReadonlyMap<string, string>, written?: ReadonlyMap<string, string>): void {
    el._attributes = attributes;
    if (!this.attrsUseViewport) for (const v of attributes.values()) if (requireCascade().hasViewportUnits(v)) this.attrsUseViewport = true;
    el._written = written ?? attributes;
    this.references.attributesChanging(el, attributes);
    el._target.id = attributes.get("id") || null;
    el._target.classes = (attributes.get("class") ?? "").split(/\s+/).filter(Boolean);
    writeContentAttributes(el._comp, el.uiTag, attributes, el._content);
    el._markup = markupOf(el.uiTag, attributes, el.source?.file ?? this.file);
  }
}
