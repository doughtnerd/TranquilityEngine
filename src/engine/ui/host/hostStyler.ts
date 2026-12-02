/**
 * A hosted tree's restyling (ADR 0422, 0432, 0519): which elements changed since the last restyle (and which of them
 * `:has()` or structural selectors make others restyle with), resolving their style through the cascade, writing it
 * to their components (transitions and keyframe animations through the animator), generating `::before`/`::after`,
 * and passing a parent's animated inherited values down frame by frame.
 */
import type { Color } from "../../core/math";
import { UIButton, UIPanel, UIText } from "../components";
import type { ResolvedValue, UIPseudo, UITag } from "../document/types";
import type { UIAnimationSpec, UITransitionSpec } from "../document/animationValues";
import type { UIContentPiece } from "../document/contentValue";
import { uiAnimatedField, uiAnimating, uiAnimator, type UIResolvedAnimation, type UIResolvedTransition, type UIStyleWrite } from "../animation/UIAnimator";
import { uiTypeOfTag } from "../elementKinds";
import { loadedCascade, requireCascade, type Cascade } from "./hostCascade";
import { depthOf, pseudoTarget, targetOf, UIHostElement, walkAll } from "./hostElement";
import { contentAttributesOf } from "./hostMarkup";
import { applyPseudoElementStyles, generatesContent } from "./hostPseudoElements";
import { noteHostChange, registerElement } from "./hostRegistry";
import { lastSheets } from "./hostStyles";
import { sameValue } from "../document/valueIdentity";
import { animatedFieldsOf, defaultOf, passesOnSame, type ComponentClass } from "./hostValues";
import { warn } from "./hostWarnings";
import type { UIHostTree } from "./hostTree";

export class UIHostStyler {
  private readonly dirty = new Set<UIHostElement>();
  /**
   * ADR 0432: elements whose `:has()` may match differently since the last restyle (something inside or after them
   * changed): each restyles alone, and its subtree only when what it passes on changed.
   */
  private readonly hasDirty = new Set<UIHostElement>();
  /**
   * ADR 0667: elements whose inline style alone changed while no selector can see it (no `[style]`, no `:has()`): each
   * restyles alone with the rules it matched last time (WebKit's matched-properties reuse), and its subtree only when
   * what it passes on changed.
   */
  private readonly styleDirty = new Set<UIHostElement>();
  /**
   * Elements made since styles were last resolved (a late sync, or `layoutNow` reading layout) when the sheets use
   * structural selectors: restyling them for the siblings made after them starts no transitions (they're new). Once
   * styles are resolved they're settled, as an element's are in the DOM once its style has been read.
   */
  private readonly fresh = new Set<UIHostElement>();
  /** The restyle in progress is for the canvas's first known size: nothing transitions (ADR 0422 wave 5). */
  firstMedia = false;

  constructor(
    /** The tree it styles: the animator's owner of its elements, and the maker of generated ones. */
    private readonly tree: UIHostTree,
    /** Generated elements were made or removed. */
    private readonly shapeChanged: () => void,
  ) {}

  /** Restyle `el` (and its subtree) in the next `resolveDirty`. */
  restyleLater(el: UIHostElement): void {
    this.dirty.add(el);
  }

  /**
   * ADR 0667: only `el`'s inline style changed, and no selector of the sheets reads `style` or uses `:has()`
   * (`styleOnlyRestyles`): restyle it alone in the next `resolveDirty`, without matching selectors again.
   */
  restyleStyleOnly(el: UIHostElement): void {
    this.styleDirty.add(el);
  }

  /** ADR 0667: whether an inline style change can be restyled with `restyleStyleOnly` under the current sheets. */
  styleOnlyRestyles(): boolean {
    const sheets = lastSheets();
    return !sheets.styleAttribute && !sheets.has;
  }

  /**
   * Something sibling selectors can see about `el` changed (its attributes, classes or pseudo-class state): restyle it,
   * and with sibling combinators or structural selectors its parent's subtree (`.a:hover + .b`, `:nth-child(of .on)`).
   */
  restyleWithSiblings(el: UIHostElement): void {
    this.dirty.add(lastSheets().structure && el._parent ? el._parent : el);
  }

  /** `el` was just made. */
  created(el: UIHostElement): void {
    const sheets = lastSheets();
    if (sheets.structure || sheets.has) this.fresh.add(el);
  }

  /** `el` was removed: it restyles no more. */
  forget(el: UIHostElement): void {
    this.dirty.delete(el);
    this.hasDirty.delete(el);
    this.styleDirty.delete(el);
    this.fresh.delete(el);
  }

  /** The tree went away. */
  clear(): void {
    this.dirty.clear();
    this.hasDirty.clear();
    this.styleDirty.clear();
    this.fresh.clear();
  }

  /** `parent`'s children were added, removed or reordered: with structural selectors, it restyles with them (ADR 0422 wave 5). */
  childrenChanged(parent: UIHostElement): void {
    parent._childTargetList = null;
    if (lastSheets().structure && parent._alive) this.dirty.add(parent);
  }

  /**
   * ADR 0432: something about `el` changed (it was made, moved or removed, or its attributes, text or state changed):
   * the elements whose `:has()` may now match differently restyle (`hasDirty`, or with their parent's subtree when a
   * `:has()` isn't its selector's subject). They're its ancestors from `parent` up (its old parent for a move or removal)
   * that could be an anchor, and with `+`/`~` relative selectors, the earlier siblings of it and of each ancestor.
   */
  hasChanged(el: UIHostElement, parent: UIHostElement | null = el._parent): void {
    const use = lastSheets().has;
    if (!use) return;
    const P = requireCascade();
    const mark = (a: UIHostElement) => {
      if (!a._alive || a.synthetic || !P.couldAnchorHas(use, a.tag, a._target.id, a._target.classes)) return;
      if (use.deep) this.dirty.add(a._parent ?? a);
      else this.hasDirty.add(a);
    };
    for (let a = parent; a; a = a._parent) mark(a);
    if (!use.siblings) return;
    for (let n: UIHostElement | null = el, p = parent; n && p; n = p, p = p._parent) {
      for (const sib of p._children) {
        if (sib === n) break;
        mark(sib);
      }
    }
  }

  /** Restyle the elements changed since the last restyle (a subtree once, from its top); new elements are settled after. */
  resolveDirty(): void {
    if (!this.dirty.size && !this.hasDirty.size && !this.styleDirty.size) {
      this.fresh.clear();
      return;
    }
    const dirty = [...this.dirty].filter((e) => e._alive);
    this.dirty.clear();
    const set = new Set(dirty);
    for (const el of dirty) {
      let covered = false;
      for (let p = el._parent; p && !covered; p = p._parent) covered = set.has(p);
      if (!covered) this.resolve(el);
    }
    const alone = (marked: Set<UIHostElement>): UIHostElement[] => {
      const out = [...marked].filter((e) => {
        if (!e._alive) return false;
        for (let p: UIHostElement | null = e; p; p = p._parent) if (set.has(p)) return false;
        return true;
      });
      marked.clear();
      return out.sort((a, b) => depthOf(a) - depthOf(b));
    };
    // ADR 0432: `:has()` anchors not restyled with a subtree above: alone, top first (each passes its changes down).
    if (this.hasDirty.size) for (const el of alone(this.hasDirty)) this.resolve(el, false);
    // ADR 0667: inline style changes not restyled with a subtree above: alone, top first, with the rules matched last time.
    if (this.styleDirty.size) for (const el of alone(this.styleDirty)) this.resolve(el, false, true);
    this.fresh.clear();
    noteHostChange();
  }

  /**
   * Restyle an element and (`deep`, or when what it passes on changed, ADR 0432) its subtree. `reuse` (ADR 0667): only
   * its inline style changed since it was last resolved, so the rules it matched then still match (its subtree, restyled
   * for what it passes on, matches again).
   */
  resolve(el: UIHostElement, deep = true, reuse = false): void {
    if (el._pseudo) {
      // ADR 0432: a generated `::before`/`::after` restyles with its originating element.
      if (el._parent?._alive) this.resolve(el._parent, false);
      return;
    }
    const P = requireCascade();
    const type = el._comp.constructor as ComponentClass;
    const sheets = lastSheets();
    const root = el === this.tree.root;
    const parentResolved = el._parent?._resolved ?? null;
    let resolved: Map<string, ResolvedValue>;
    if (root) resolved = new Map();
    else {
      // ADR 0667: the rules it matches, kept for a later restyle of its inline style alone.
      el._matched = P.matchRules(el._target, sheets.sheets, reuse ? el._matched : null);
      resolved = P.resolveStyle(el._target, el._markup, type, sheets.sheets, parentResolved, warn, el._matched);
    }
    if (root) {
      // The canvas takes no style (its fields are its owner's), but `:root` variables start here for its children.
      // ADR 0432: and what it inherits from `:root` rules (text properties, the font size `rem` is relative to).
      for (const [k, v] of P.resolveStyle(el._target, el._markup, type, sheets.sheets, null, () => {})) if (k.startsWith("--") || k === P.UNITS_KEY || P.INHERITED_FIELDS.has(k)) resolved.set(k, v);
    } else if (sheets.pseudoElements.size || el._parts) applyPseudoElementStyles(el, resolved, P, sheets);
    const passOn = this.apply(el, resolved, P) || deep;
    if (!root && !el.synthetic && (el._before || el._after || sheets.pseudoElements.has("before") || sheets.pseudoElements.has("after"))) this.generate(el, P);
    if (passOn) for (const child of el._children) this.resolve(child);
  }

  /**
   * ADR 0432 (the animator's owner hook, through the tree): an animation wrote `value` to `field` of `element`. When the
   * field inherits, the element's children that inherit it show that value this frame, as computed values pass through
   * children while a parent's property transitions; a child animating the field itself keeps its own.
   */
  animatedWrite(element: UIHostElement, field: string, value: unknown): void {
    const P = loadedCascade();
    if (!P || !P.INHERITED_FIELDS.has(field)) return;
    if (!element._alive) return;
    this.passToInheritors(element, field, value, P);
  }

  /** `el`'s children and its generated `::before`/`::after` (which inherit from it as its children do) get `value`. */
  private passToInheritors(el: UIHostElement, field: string, value: unknown, P: Cascade): void {
    if (el._before) this.passInherited(el._before, field, value, P);
    for (const c of el._children) this.passInherited(c, field, value, P);
    if (el._after) this.passInherited(el._after, field, value, P);
  }

  private passInherited(el: UIHostElement, field: string, value: unknown, P: Cascade): void {
    if (!el._alive) return;
    const rv = el._resolved.get(field);
    if (!rv || rv.source.kind !== "inherited") return; // set here: its children inherit its own value
    if (uiAnimatedField(this.tree.world, el._comp, field)) return;
    if (el._applied.has(field)) {
      const comp = el._comp as unknown as Record<string, unknown>;
      if (!sameValue(comp[field], value)) comp[field] = P.cloneValue(value);
    }
    this.passToInheritors(el, field, value, P);
  }

  /**
   * Write a resolved style to an element's component (transitions and keyframe animations through the animator); returns
   * whether what it passes on to children changed (ADR 0432).
   */
  private apply(el: UIHostElement, resolved: Map<string, ResolvedValue>, P: Cascade): boolean {
    const world = this.tree.world;
    const type = el._comp.constructor as ComponentClass;
    const sheets = lastSheets();
    const parentResolved = el._parent?._resolved ?? null;
    const comp = el._comp as unknown as Record<string, unknown>;
    const fields = P.fieldsOf(type);
    const content = contentAttributesOf(el.uiTag);
    const next = new Set<string>();
    const writes: UIStyleWrite[] = [];
    const write = (name: string, value: unknown) => {
      writes.push({ field: name, before: comp[name], after: value });
      comp[name] = value;
    };
    for (const [name, rv] of resolved) {
      if (name.startsWith("--") || content.includes(name) || !fields.has(name)) continue;
      next.add(name);
      const prev = el._resolved.get(name);
      if (prev && el._applied.has(name) && prev.source === rv.source && sameValue(prev.value, rv.value)) continue;
      write(name, P.cloneValue(rv.value));
    }
    for (const name of el._applied) if (!next.has(name)) write(name, defaultOf(type, name));
    // Transitions and keyframe animations (ADR 0422 wave 4): the animator takes what changed from here.
    const transitions = resolved.get(P.TRANSITION_KEY)?.value as readonly UITransitionSpec[] | undefined;
    const animations = resolved.get(P.ANIMATION_KEY)?.value as readonly UIAnimationSpec[] | undefined;
    const first = !el._styled || this.fresh.has(el) || this.firstMedia;
    el._styled = true;
    if (transitions?.length || animations?.length || uiAnimating(world, el._comp)) {
      // ADR 0432: inherited fields it only passes on (a panel's `color`) animate too, for its children.
      const passed = P.passedOnFields(fields);
      const animated = passed.size ? animatedFieldsOf(type, fields, passed) : null;
      for (const [f, info] of passed) {
        const now = resolved.get(f), was = el._resolved.get(f);
        if (!now || !was) continue;
        const after = P.passedOnValue(now.value, info, el._markup.file), before = P.passedOnValue(was.value, info, el._markup.file);
        if (after !== undefined && before !== undefined && !sameValue(after, before)) writes.push({ field: f, before, after });
      }
      const all = animated?.fields ?? fields;
      uiAnimator(world).styled(
        { owner: this.tree, element: el, comp: el._comp, fields: all, animate: !world.inEditMode(el._node.entity), virtual: animated?.virtual },
        writes,
        first,
        transitions?.map((spec): UIResolvedTransition => ({ spec, fields: P.transitionFields(spec.property, all) })) ?? null,
        animations?.map((spec): UIResolvedAnimation => ({ spec, tracks: () => P.keyframeTracks(sheets.sheets, spec.name, type, resolved, el._markup.file, warn, passed) })) ?? null,
      );
    }
    // A button's hover and pressed colours come from `:hover` / `:pressed` backgrounds, so the drawing shows them.
    if (sheets.pseudo && el._comp instanceof UIButton) {
      // The target itself, in another state for a moment: its siblings know it by identity (structural selectors).
      const at = (state: Partial<Record<UIPseudo, boolean>>) => {
        const saved = el._target.state;
        el._target.state = { ...saved, hover: false, pressed: false, ...state };
        try {
          return P.resolveStyle(el._target, el._markup, type, sheets.sheets, parentResolved, () => {}).get("backgroundColor");
        } finally {
          el._target.state = saved;
        }
      };
      const base = at({});
      const hover = at({ hover: true });
      const pressed = at({ hover: true, pressed: true });
      if (hover && hover.source !== base?.source && hover.value) el._comp.hoverColor = P.cloneValue(hover.value) as Color;
      if (pressed && pressed.source !== base?.source && pressed.value) el._comp.pressedColor = P.cloneValue(pressed.value) as Color;
    }
    const changed = !passesOnSame(el._resolved, resolved, P);
    el._resolved = resolved;
    el._applied = next;
    return changed;
  }

  // --- Generated content (ADR 0432) -------------------------------------------------------------

  /** Make, restyle or remove an element's `::before` and `::after` by their `content`. */
  private generate(el: UIHostElement, P: Cascade): void {
    const inText = el._comp instanceof UIText;
    const sheets = lastSheets();
    for (const which of ["before", "after"] as const) {
      let g = which === "before" ? el._before : el._after;
      let resolved: Map<string, ResolvedValue> | null = null;
      let text: string | null = null;
      if (sheets.pseudoElements.has(which) && generatesContent(el.uiTag)) {
        // Inside a text element it's an inline run (a text); elsewhere a box (a panel) holding its text as a label.
        resolved = P.resolveStyle(g?._target ?? pseudoTarget(el, which), { tag: inText ? "Text" : "Panel", attributes: [], file: el._markup.file }, inText ? UIText : UIPanel, sheets.sheets, el._resolved, warn);
        const pieces = resolved.get(P.CONTENT_KEY)?.value as readonly UIContentPiece[] | null | undefined;
        if (pieces) text = P.contentText(pieces, (name) => el._attribute(name));
      }
      if (text === null || !resolved) {
        if (g) this.removeGenerated(el, which);
        continue;
      }
      g ??= this.makeGenerated(el, which, inText ? "Text" : "Panel");
      if (g._comp instanceof UIText) g._comp.text = text;
      this.apply(g, resolved, P);
      if (!inText) this.generatedLabel(g, text, P);
    }
  }

  private makeGenerated(el: UIHostElement, which: "before" | "after", uiTag: UITag): UIHostElement {
    const world = this.tree.world;
    const g = new UIHostElement(this.tree, `::${which}`, uiTag, null, true);
    g._pseudo = which;
    g._node = world._createNode(`::${which}`, el._node.entity);
    g._comp = world._addComponent(g._node.entity, uiTypeOfTag(uiTag));
    if (g._comp instanceof UIText) g._comp._pseudo = which;
    g._parent = el;
    g._target = pseudoTarget(el, which);
    g._markup = { tag: uiTag, attributes: [], file: el._markup.file };
    registerElement(g);
    world._setSiblingIndex(g._node.entity, which === "before" ? 0 : Number.MAX_SAFE_INTEGER);
    if (which === "before") el._before = g;
    else el._after = g;
    this.shapeChanged();
    return g;
  }

  /** A generated box's text, as a label it holds (none for `""`), which inherits its text properties. */
  private generatedLabel(g: UIHostElement, text: string, P: Cascade): void {
    let label: UIHostElement | null = g._children[0] ?? null;
    if (text === "") {
      if (label) {
        g._children = [];
        this.destroyGenerated(label);
      }
      return;
    }
    if (!label) {
      const world = this.tree.world;
      label = new UIHostElement(this.tree, P.TEXT_PIECE_TAG, "Text", null, true);
      label._node = world._createNode(P.TEXT_PIECE_TAG, g._node.entity);
      label._comp = world._addComponent(label._node.entity, UIText);
      label._parent = g;
      label._target = targetOf(label, P.TEXT_PIECE_TAG, g._target);
      label._markup = { tag: "Text", attributes: [], file: g._markup.file };
      registerElement(label);
      g._children = [label];
      this.shapeChanged();
    }
    (label._comp as UIText).text = text;
    this.resolve(label);
  }

  private removeGenerated(el: UIHostElement, which: "before" | "after"): void {
    const g = which === "before" ? el._before : el._after;
    if (!g) return;
    if (which === "before") el._before = null;
    else el._after = null;
    this.destroyGenerated(g);
  }

  private destroyGenerated(g: UIHostElement): void {
    walkAll(g, (e) => {
      e._alive = false;
      this.dirty.delete(e);
    });
    const world = this.tree.world;
    if (g._node.isValid) {
      g._node.setActive(false);
      world._destroyNode(g._node.entity);
      world.applyDestroys();
    }
    this.shapeChanged();
  }
}
