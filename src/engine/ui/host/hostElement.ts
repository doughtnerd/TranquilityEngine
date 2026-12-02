/**
 * A hosted UI element (ADR 0423, 0519): a node with one UI component, styled by the cascade, with the DOM-like members
 * a renderer and the editor use (queries, value, click, focus, geometry, computed style, keyframes, listeners,
 * scrolling). Its tree makes, changes and styles it; the `_` members are that tree's bookkeeping.
 */
import type { GameObject } from "../../core/GameObject";
import { Locale } from "../../localisation/Locale";
import { UICanvas, UICanvasElement, UIText, isFocusableUI, type UIComponentType } from "../components";
import type { UICanvasContext2D } from "../canvasContext";
import { clickUI, setUIValue, uiValueOf } from "../formControls";
import type { UIPartStyle } from "../formParts";
import { uiInteractions } from "../interactions";
import { boundsOf, transformRect } from "../transform2d";
import type { MarkupElement, ResolvedValue, StyleTarget, UIMatchedRules, UIMediaEnvironment, UIPseudoElement, UIPseudoState, UITag } from "../document/types";
import { cssPropertyName } from "../document/inlineStyle";
import { uiAnimator, type UIAnimationStop, type UIPlayback, type UIPlayHooks } from "../animation/UIAnimator";
import { addUIListener, dispatchUIEventNow, removeUIListener, uiEventRecord, uiListenerOptions, type UIListener } from "../events";
import { uiLaidOut, uiScrollIntoViewArg, uiScrollSizes, uiScrollToArgs, isScrollable, type UIScrollIntoViewOptions, type UIScrollToArgs } from "../scrolling";
import { requireCascade } from "./hostCascade";
import { computedStyleOf } from "./hostComputedStyle";
import { propagateHostEvent, type UIHostEvent, type UIHostEventType, type UIHostListener } from "./hostEvents";
import { laidOutCanvas } from "./hostRegistry";
import type { ComponentClass } from "./hostValues";
import { warnOnce } from "./hostWarnings";
import type { UIHostTree } from "./hostTree";

/** Where an element was written (Svelte's dev-mode template location; line 1-based, column 0-based). */
export interface UIHostSource {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** An element's style target, which its tree updates as the element changes. */
export interface MutableTarget extends StyleTarget {
  id: string | null;
  classes: string[];
  state: UIPseudoState;
  parent: MutableTarget | null;
  lang: string;
  media: UIMediaEnvironment | null;
  viewport: UIMediaEnvironment | null;
}

/**
 * An element's style target. Its attributes (as the renderer wrote them), child elements and text are read when a
 * selector asks (ADR 0422 wave 5), so they're always the element's current ones.
 */
export function targetOf(el: UIHostElement, tag: string, parent: MutableTarget | null): MutableTarget {
  return {
    tag,
    id: null,
    classes: [],
    state: { hover: false, pressed: false, focus: false, disabled: false },
    parent,
    lang: Locale.language,
    media: null,
    viewport: null,
    get attributes() {
      return el._written;
    },
    get children() {
      return el._childTargets();
    },
    get content() {
      return el._hasContent();
    },
  };
}

/** ADR 0432: a pseudo-element's style target: matched through its originating element (`parent`). */
export function pseudoTarget(el: UIHostElement, which: UIPseudoElement): MutableTarget {
  return {
    tag: `::${which}`,
    id: null,
    classes: [],
    state: { hover: false, pressed: false, focus: false, disabled: false },
    parent: el._target,
    lang: el._target.lang,
    media: null,
    viewport: null,
    pseudoElement: which,
    children: [],
  } as MutableTarget;
}

/** A hosted UI element: a node with one UI component, styled by the cascade. */
export class UIHostElement {
  /** @internal */ _node!: GameObject;
  /** @internal */ _comp!: UIComponentType;
  /** @internal */ _target!: MutableTarget;
  /** @internal */ _markup!: MarkupElement;
  /** @internal */ _attributes: ReadonlyMap<string, string> = new Map();
  /** @internal */ _parent: UIHostElement | null = null;
  /** @internal */ _children: UIHostElement[] = [];
  /** @internal */ _resolved: Map<string, ResolvedValue> = new Map();
  /** @internal */ _applied = new Set<string>();
  /** @internal ADR 0667: the rules it matched when last resolved, reused when only its inline style changed since (null: none kept). */ _matched: UIMatchedRules | null = null;
  /** @internal */ _alive = true;
  /** @internal */ _listeners = new Map<UIHostEventType, UIListener<UIHostListener>[]>();
  /** @internal The field's value changed since the last `change` event. */ _edited = false;
  /** @internal Content attributes last written (`writeContentAttributes`). */ _content = new Map<string, string>();
  /** @internal Styled at least once (a first style starts no transitions, ADR 0422 wave 4). */ _styled = false;
  /** @internal The attributes as written, which attribute selectors match (ADR 0422 wave 5). */ _written: ReadonlyMap<string, string> = new Map();
  /** @internal Its child elements' targets, until its children change. */ _childTargetList: MutableTarget[] | null = null;
  /** @internal ADR 0432: the pseudo-element this generated element is (`::before`/`::after`, made by the host), or null. */ _pseudo: "before" | "after" | null = null;
  /**
   * @internal ADR 0432: its generated `::before` and `::after` elements: nodes under its node (first and last), not in
   * `children`, so queries, structural selectors and the renderer never see them.
   */
  _before: UIHostElement | null = null;
  /** @internal */ _after: UIHostElement | null = null;
  /** @internal ADR 0432: the part styles its form part pseudo-elements gave it last (null: none). */ _parts: Partial<Record<UIPseudoElement, UIPartStyle>> | null = null;

  /** @internal Its child elements' style targets, in order (text labels aren't elements). */
  _childTargets(): MutableTarget[] {
    return (this._childTargetList ??= this._children.filter((c) => !c.synthetic && c._alive).map((c) => c._target));
  }

  /** @internal It has text: a text element's own, or text beside its children (a label made from it). */
  _hasContent(): boolean {
    if (this._comp instanceof UIText && this._comp.text !== "") return true;
    return this._children.some((c) => c.synthetic && c._alive);
  }

  /** @internal An attribute as written (`attr()` in `content`, ADR 0432), by name in any case. */
  _attribute(name: string): string | undefined {
    const v = this._written.get(name);
    if (v !== undefined) return v;
    for (const [k, w] of this._written) if (k.toLowerCase() === name) return w;
    return undefined;
  }

  /** @internal */
  constructor(
    readonly tree: UIHostTree,
    /** The tag as written (`div`, `button`), which selectors match. */
    readonly tag: string,
    /** The UI element it is. */
    readonly uiTag: UITag,
    /** Where it was written, when the renderer knows (dev builds). */
    readonly source: UIHostSource | null,
    /** Made by the renderer, not written: a button's label from its text. */
    readonly synthetic: boolean,
  ) {}

  get node(): GameObject {
    return this._node;
  }

  get component(): UIComponentType {
    return this._comp;
  }

  get parent(): UIHostElement | null {
    return this._parent;
  }

  get children(): readonly UIHostElement[] {
    return this._children;
  }

  get id(): string | null {
    return this._target.id;
  }

  get classes(): readonly string[] {
    return this._target.classes;
  }

  /** Its attributes as last set (inline `style` included). */
  get attributes(): ReadonlyMap<string, string> {
    return this._attributes;
  }

  get isValid(): boolean {
    return this._alive && this._node.isValid;
  }

  /** Its component as `type`; throws if it's another kind. */
  as<T extends UIComponentType>(type: abstract new (...args: never[]) => T): T {
    if (this._comp instanceof type) return this._comp;
    throw new Error(`<${this.tag}> is a ${this._comp.constructor.name}, not a ${type.name}.`);
  }

  /** The first element inside this one a selector matches, or null. */
  query(selector: string): UIHostElement | null {
    return this.tree._query(selector, this, true);
  }

  /** Every element inside this one a selector matches, in tree order. */
  queryAll(selector: string): UIHostElement[] {
    return this.tree._query(selector, this, false);
  }

  /** Input fields: their text (ADR 0428: any control's value as text, as the DOM's `value`); null for other elements. Setting it isn't a player change (no events). */
  get value(): string | null {
    return uiValueOf(this._comp);
  }

  set value(value: string) {
    setUIValue(this._comp, value);
  }

  /**
   * The DOM's `click()`: a bubbling `click` dispatched now with HTML's activation (a checkbox toggles before its
   * handlers and back if one prevents it, a submit button submits its form), whose `input`, `change` or `submit` follow
   * at once. Nothing on a control that isn't interactable.
   */
  click(): void {
    clickUI(this.tree.world, this._comp);
  }

  /**
   * Give it focus (buttons, input fields and ADR 0428's controls; an input field starts typing, as a click does). As the
   * DOM's `focus()`, the element that had focus gets `blur` and `focusout`, then this one `focus` and `focusin`, at once.
   */
  focus(): void {
    const c = this._comp;
    if (!isFocusableUI(c) || c.focused) return;
    const world = this.tree.world;
    const previous = uiInteractions(world).focused;
    c.focused = true;
    if (!c.focused) return; // it can't take focus (inert, inactive)
    if (previous && previous !== c) dispatchUIEventNow(world, uiEventRecord("blur", previous, { related: c }));
    dispatchUIEventNow(world, uiEventRecord("focus", c, { related: previous }));
  }

  /** Take its focus away (`blur` and `focusout` at once, as the DOM's `blur()`). */
  blur(): void {
    const c = this._comp;
    if (!isFocusableUI(c) || !c.focused) return;
    c.focused = false;
    dispatchUIEventNow(this.tree.world, uiEventRecord("blur", c, { related: null }));
  }

  /** ADR 0667: a `<canvas>`'s 2D context, as the DOM's `getContext("2d")`; null for other elements and other kinds. */
  getContext(type: "2d"): UICanvasContext2D | null {
    return this._comp instanceof UICanvasElement ? this._comp.getContext(type) : null;
  }

  /** Its box in its canvas's UI pixels from the UI core's last layout, or null when it isn't laid out (a headless World). */
  rect(): { x: number; y: number; width: number; height: number } | null {
    if (this._comp instanceof UICanvas) {
      const c = laidOutCanvas(this.tree.world, this._comp);
      return c ? { x: 0, y: 0, width: c.width, height: c.height } : null;
    }
    const e = uiLaidOut(this.tree.world, this._comp);
    return e ? { x: e.x, y: e.y, width: e.width, height: e.height } : null;
  }

  /**
   * Where it's drawn, in its canvas's UI pixels: its laid-out box through its own and its ancestors' transforms
   * (ADR 0422 wave 3), as the axis-aligned rectangle around it, not cut down by clips (as the DOM's
   * `getBoundingClientRect`). Its box when nothing transforms it; null when it isn't laid out.
   */
  bounds(): { x: number; y: number; width: number; height: number } | null {
    if (this._comp instanceof UICanvas) return this.rect();
    const e = uiLaidOut(this.tree.world, this._comp);
    if (!e) return null;
    return e.transform ? boundsOf(transformRect(e.transform, e)) : { x: e.x, y: e.y, width: e.width, height: e.height };
  }

  /**
   * Its values as CSS text by camel-case property, as the DOM's `getComputedStyle` gives them (ADR 0423: what Svelte's
   * transitions and `animate:` read through the renderer's `measure` hook): sizes, edges, transforms and origins in
   * px from the last layout (`layoutNow` first for an up-to-date one), the transform as `translate() rotate() scale()`
   * (`none` when it has none), colours as `rgba()`. Properties UI elements don't have read as their CSS initial value.
   */
  computedStyle(): Record<string, string> {
    return computedStyleOf(this._comp, this.rect());
  }

  /**
   * Play keyframes on it (ADR 0423: a Svelte transition's or `animate:`'s, through the renderer's `animate` hook) on the
   * UI animator (ADR 0422 wave 4: the tween backend, on unscaled time): each keyframe is CSS declarations by property
   * (camel or kebab case), evenly spaced over `duration` seconds, and the last one's values stay until `stop()`. Values
   * convert as a stylesheet's do (its variables included); a declaration it can't animate is warned about once and
   * left out. `hooks.onFrame` runs each frame it plays, `hooks.onEnd` once at its end.
   */
  animate(keyframes: readonly Readonly<Record<string, string>>[], duration: number, hooks: UIPlayHooks): UIPlayback {
    const P = requireCascade();
    const type = this._comp.constructor as ComponentClass;
    const fields = P.fieldsOf(type);
    const vars = new Map<string, string>();
    for (const [k, v] of this._resolved) if (k.startsWith("--")) vars.set(k, String(v.value));
    const units = P.unitsOf(this._resolved);
    const file = this.source?.file ?? this.tree.file;
    const tracks = new Map<string, UIAnimationStop[]>();
    const n = keyframes.length;
    keyframes.forEach((frame, i) => {
      const offset = n === 1 ? 1 : i / (n - 1);
      for (const [property, value] of Object.entries(frame)) {
        if (value === undefined || value === null || String(value).trim() === "") continue;
        const name = cssPropertyName(property);
        const field = P.propertyField(name);
        // ADR 0520, 0522: variables, relative lengths and math functions as the element's own declarations and keyframes take them.
        const prepared = P.prepareElementValue(String(value), field, vars, units);
        const values = prepared.ok ? P.keyframeValues(field, prepared.value, fields, file) : prepared.problem;
        if (typeof values === "string") {
          const later = /^stroke|^fill/.test(name) ? " SVG paint applies to shapes inside an <svg> (ADR 0430); the rest of the animation runs." : "";
          const problem = prepared.ok ? `"${prepared.value}" ${values}` : values;
          // Once per tag, property and reason (a transition's keyframes hold a new value each frame): the reason without the value it quotes.
          warnOnce(`<${this.tag}> can't animate ${name}: ${problem}${later}`, `animate|${this.tag}|${name}|${problem.slice(problem.lastIndexOf('" ') + 1)}`);
          continue;
        }
        for (const [f, v] of values) {
          let list = tracks.get(f);
          if (!list) tracks.set(f, (list = []));
          const stop = { offset, value: P.cloneValue(v), timing: null };
          if (list.length && list[list.length - 1].offset === offset) list[list.length - 1] = stop;
          else list.push(stop);
        }
      }
    });
    return uiAnimator(this.tree.world).play(
      { owner: this.tree, element: this, comp: this._comp, fields, animate: this._alive && !this.tree.world.inEditMode(this._node.entity) },
      "transition",
      tracks,
      duration,
      hooks,
    );
  }

  /**
   * Listen to a UI event (`click`, `input`, `change`, `submit`, `focus`, `blur`, `pointerenter`, `pointerleave`, and
   * ADR 0426's pointer, key, focus and drag events, ADR 0427's `scroll`/`scrollend`), or to stylesheet animation (ADR
   * 0422 wave 4: `transitionend`, `animationstart`, `animationiteration`, `animationend`, the frame after they
   * happened). `capture` hears it on the way down to its target; `once` removes the listener once it ran.
   */
  on(type: UIHostEventType, listener: UIHostListener, options?: { capture?: boolean; once?: boolean } | boolean): void {
    const o = uiListenerOptions(options);
    let list = this._listeners.get(type);
    if (!list) this._listeners.set(type, (list = []));
    addUIListener(list, listener, o.capture, o.once);
  }

  off(type: UIHostEventType, listener: UIHostListener, options?: { capture?: boolean } | boolean): void {
    removeUIListener(this._listeners.get(type), listener, uiListenerOptions(options).capture);
  }

  /**
   * Dispatch `event` (whose `element` is this element) now through this element's ancestors in the tree, in capture,
   * target and bubble phases (ADR 0426); one that bubbles out of the canvas unstopped goes on to `onUIHostBubbleOut`.
   */
  dispatch(event: UIHostEvent): void {
    propagateHostEvent(event, this);
  }

  // --- Scrolling (ADR 0427) ---------------------------------------------------------------------

  /** How far its content is scrolled down and right, in UI pixels (`scrollY`, `scrollX`); set them to scroll. */
  get scrollTop(): number {
    return isScrollable(this._comp) ? this._comp.scrollY : 0;
  }

  set scrollTop(value: number) {
    uiScrollToArgs(this.tree.world, this._comp, [{ top: value, behavior: "instant" }], false);
  }

  get scrollLeft(): number {
    return isScrollable(this._comp) ? this._comp.scrollX : 0;
  }

  set scrollLeft(value: number) {
    uiScrollToArgs(this.tree.world, this._comp, [{ left: value, behavior: "instant" }], false);
  }

  /** Its content's extent and its padding box, from the last layout (UI pixels). */
  get scrollWidth(): number {
    return uiScrollSizes(this.tree.world, this._comp).scrollWidth;
  }

  get scrollHeight(): number {
    return uiScrollSizes(this.tree.world, this._comp).scrollHeight;
  }

  get clientWidth(): number {
    return uiScrollSizes(this.tree.world, this._comp).clientWidth;
  }

  get clientHeight(): number {
    return uiScrollSizes(this.tree.world, this._comp).clientHeight;
  }

  /** Scroll its content to `x`, `y` (or `{ left, top, behavior }`). */
  scrollTo(...args: UIScrollToArgs): void {
    uiScrollToArgs(this.tree.world, this._comp, args, false);
  }

  /** Scroll its content by `dx`, `dy` (or `{ left, top, behavior }`). */
  scrollBy(...args: UIScrollToArgs): void {
    uiScrollToArgs(this.tree.world, this._comp, args, true);
  }

  /** Scroll its scrolling ancestors so it shows (`block`, `inline`: `start`, `center`, `end`, `nearest`). */
  scrollIntoView(options?: boolean | UIScrollIntoViewOptions): void {
    uiScrollIntoViewArg(this.tree.world, this._comp, options);
  }

  toString(): string {
    const t = this._target;
    return `<${this.tag}${t.id ? ` id="${t.id}"` : ""}${t.classes.length ? ` class="${t.classes.join(" ")}"` : ""}>`;
  }
}

// --- Walks ----------------------------------------------------------------------------------------

/** `el` and its elements, in tree order. */
export function walk(el: UIHostElement, fn: (el: UIHostElement) => void): void {
  fn(el);
  for (const c of el._children) walk(c, fn);
}

/** `walk`, with the generated `::before`/`::after` elements (ADR 0432) too. */
export function walkAll(el: UIHostElement, fn: (el: UIHostElement) => void): void {
  fn(el);
  if (el._before) walkAll(el._before, fn);
  for (const c of el._children) walkAll(c, fn);
  if (el._after) walkAll(el._after, fn);
}

/** How deep an element is in its tree (the canvas is 0). */
export function depthOf(el: UIHostElement): number {
  let d = 0;
  for (let p = el._parent; p; p = p._parent) d++;
  return d;
}
