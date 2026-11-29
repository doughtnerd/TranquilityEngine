/**
 * The Svelte renderer's node tree (ADR 0423): the nodes Svelte creates (elements, text, comments, fragments), with the
 * Element subset actions, attachments and `bind:this` use (attributes, classes, style, dataset, events, selectors,
 * HTML, scrolling, focus, geometry, SVG lengths, media, form fields), and the tree queries the rest of the renderer
 * shares (the view a node is in, its `<svg>`, text runs, hosted siblings).
 *
 * A node changes through Svelte's renderer operations, as Svelte's own changes do: its Element methods go through the
 * `NodeHost` the renderer gives (`useNodeHost`), so this module doesn't depend on the renderer.
 */
import { stepDecimals } from "../../../engine/core/snap";
import { SVG_CONTENT_TAGS, uiTagOfHtml } from "../../../engine/ui/host/htmlTags";
import { UIForm, UIOption, UIRadio } from "../../../engine/ui/components";
import { checkRadio, chooseOption, selectOf } from "../../../engine/ui/formControls";
import { pathLength, pointAtLength, shapePath, SVG_GEOMETRY_TAGS } from "../../../engine/ui/svg/svgGeometry";
import { matchesUISelector, type UIHostElement, type UIHostEvent, type UIHostEventType, type UIHostTree } from "../../../engine/ui/host/UIHost";
import type { UIListener } from "../../../engine/ui/events";
import type { UIMediaEvent } from "../../../engine/ui/media";
import type { StyleTarget, UITag } from "../../../engine/ui/document/types";
import { datasetProxy, RenderClassList, RenderStyle, styleProxy } from "./attributeViews";
import { runListeners, setEventField, type Handler, type Propagating } from "./domEvents";
import { collapse, escapeAttr, escapeText, FOCUSABLE_TAGS, HEAD_TAGS, INPUT_TYPES, NAMESPACE_HTML, NAMESPACE_MATHML, NAMESPACE_SVG, VOID } from "./htmlRules";
import { mediaOf, setMediaField } from "./media";
import { warnOnce } from "./warn";

/** `addEventListener`'s options. */
type ListenerOptions = boolean | { once?: boolean; capture?: boolean; passive?: boolean };

/**
 * What the nodes' Element methods need from the renderer that builds them, given once by `rendererHooks.ts`: Svelte's
 * own operations (so a script's `setAttribute` or `textContent` changes the view as Svelte's would), and the page
 * around a view.
 */
export interface NodeHost {
  insert(parent: UIParent, node: UINode | UIRenderFragment, anchor: UINode | null): void;
  remove(node: UINode): void;
  setAttribute(el: UIRenderElement, name: string, value: unknown): void;
  removeAttribute(el: UIRenderElement, name: string): void;
  addEventListener(el: UIRenderElement, type: string, handler: Handler, options?: ListenerOptions): void;
  removeEventListener(el: UIRenderElement, type: string, handler: Handler, options?: boolean | { capture?: boolean }): void;
  /** `innerHTML`'s parse: an HTML string as detached nodes in a fragment (`htmlContent.ts`). */
  htmlFragment(html: string): UIRenderFragment;
  /** `defaultValue` and `defaultChecked` set: HTML's defaults and dirty flags (`formDefaults.ts`). */
  setDefault(el: UIRenderElement, key: "defaultValue" | "defaultChecked", value: unknown): void;
  /** `<svelte:document>`'s target (`ownerDocument`). */
  readonly document: unknown;
  /** An event bubbling out of a view's mount node goes on through `<svelte:body>`, `<svelte:document>` and `<svelte:window>`. */
  bubbleOut(event: Propagating, types: readonly string[]): void;
}

let host: NodeHost;

/** Give the nodes their renderer (`rendererHooks.ts`, once, when the renderer is made). */
export function useNodeHost(renderer: NodeHost): void {
  host = renderer;
}

abstract class UINodeBase {
  /** @internal */ _parent: UIRenderElement | UIRenderFragment | null = null;

  /** The parent element, as the DOM's `parentElement` (null at the top of a view, or detached). */
  get parentElement(): UIRenderElement | null {
    const p = this._parent;
    return p instanceof UIRenderElement && !p._tree ? p : null;
  }

  /** Its parent (the view's mount node at the top of a view). */
  get parentNode(): UIRenderElement | UIRenderFragment | null {
    return this._parent;
  }

  get nextSibling(): UINode | null {
    const p = this._parent;
    return p ? (p._children[p._children.indexOf(this as unknown as UINode) + 1] ?? null) : null;
  }

  get previousSibling(): UINode | null {
    const p = this._parent;
    return p ? (p._children[p._children.indexOf(this as unknown as UINode) - 1] ?? null) : null;
  }

  get nextElementSibling(): UIRenderElement | null {
    let n = this.nextSibling;
    while (n && !(n instanceof UIRenderElement)) n = n.nextSibling;
    return n;
  }

  get previousElementSibling(): UIRenderElement | null {
    let n = this.previousSibling;
    while (n && !(n instanceof UIRenderElement)) n = n.previousSibling;
    return n;
  }
}

/** A fragment: a container Svelte fills and then inserts as a whole. */
export class UIRenderFragment {
  /** @internal */ _parent: null = null;
  /** @internal */ _children: UINode[] = [];
}

/** A text node. */
export class UIRenderText extends UINodeBase {
  readonly nodeType = 3;
  /** @internal Its own Text element (outside a Text), when it has non-whitespace content. */ _hosted: UIHostElement | null = null;
  constructor(public data: string) {
    super();
  }

  get textContent(): string {
    return this.data;
  }
}

/** A comment: Svelte's anchors. Never built. */
export class UIRenderComment extends UINodeBase {
  readonly nodeType = 8;
  constructor(public data: string) {
    super();
  }
}


/** An element: what Svelte creates for a tag, and what `bind:this`, actions and attachments receive. */
export class UIRenderElement extends UINodeBase {
  /** @internal The UI element it makes (ADR 0428: an `<input>`'s follows its `type`). */ _uiTag: UITag;
  /** @internal */ readonly _attrs = new Map<string, unknown>();
  /** @internal */ _children: UINode[] = [];
  /** @internal Listeners by DOM event type (any type: a UI event's, or one an action dispatches). */ readonly _listeners = new Map<string, UIListener<Handler>[]>();
  /** @internal The host listeners (capture and bubble) relaying each UI event type to this node's listeners. */ _dispatchers = new Map<UIHostEventType, [(e: UIHostEvent) => void, (e: UIHostEvent) => void]>();
  /** @internal */ _hosted: UIHostElement | null = null;
  /** @internal Set on the container a view mounts into: the tree it hosts. */ _tree: UIHostTree | null = null;
  /** @internal An input's value set before its element was made (a binding, a script). */ _pendingValue: string | null = null;
  /** @internal ADR 0428: `checked`, `indeterminate` and `selected` set before its element was made. */ _pendingState: Partial<Record<"checked" | "indeterminate" | "selected", boolean>> = {};
  /**
   * @internal HTML's defaults, what a form reset puts back: a field's `defaultValue` (its template `value` or
   * `defaultValue`), a checkbox's `defaultChecked`. An option's is its `selected` attribute.
   */ _defaults: { value?: string; checked?: boolean } = {};
  /**
   * @internal The template gave it a `value` or `checked` attribute: Svelte then sets `defaultValue`/`defaultChecked`
   * with `set_default_value`/`set_default_checked`, which keep the current value (it compiles them so, the DOM can't tell).
   */ _templateDefault = { value: false, checked: false };
  /** @internal HTML's dirty flags: the value or checked state was set (by a script, a binding or the player), so a new default leaves it. */ _dirty = { value: false, checked: false, selected: false };
  /** @internal A select's `defaultValue` (Svelte's, not the DOM's): the options a reset restores, chosen at first unless a value is bound. */ _selectDefault: { value: unknown } | null = null;
  /** @internal A select's bound value (`bind:value`), which options added later are chosen by; absent: none bound. */ _bound: { value: unknown } | null = null;
  /** @internal ADR 0430: inside an <svg>, the CSS a Svelte transition is writing now (`draw`'s stroke dashes), by kebab-case property. */ _svgAnim: Readonly<Record<string, string>> | null = null;
  /** @internal ADR 0430: a media element's media-event relays from its hosted element, by type. */ _mediaRelays = new Map<string, (e: UIMediaEvent) => void>();
  /** @internal ADR 0430: media properties a script set before the element was made (`volume`, `muted`, `playbackRate`, `currentTime`). */ _pendingMedia = new Map<string, number | boolean>();
  readonly classList: RenderClassList = new RenderClassList(this);
  /** Its inline style, as the DOM's `CSSStyleDeclaration`: `style.color = "red"`, `style.setProperty("--x", "1")`. */
  readonly style: RenderStyle = styleProxy(new RenderStyle(this));
  /** Its `data-*` attributes by camel-case name, as the DOM's `dataset`. */
  readonly dataset: Record<string, string | undefined> = datasetProxy(this);

  constructor(
    readonly localName: string,
    /** @internal The namespace it was created in, when the renderer is told (Svelte's `createElement(name, namespace)`); else worked out from where it is. */ readonly _namespace: string | null = null,
  ) {
    super();
    const ui = uiTagOfHtml(localName);
    // Head content (`<svelte:head>`) is warned about where it's inserted.
    // ADR 0430: an <svg>'s shapes are kept as its SVG document (warned about where they're inserted outside one).
    if (!ui && !HEAD_TAGS.has(localName) && !SVG_CONTENT_TAGS.has(localName.toLowerCase())) warnOnce(`<${localName}> isn't an HTML tag the UI knows; it renders as a Panel (a <div>).`);
    this._uiTag = ui ?? "Panel";
    // A select iterates over its options (`const [first] = select`), as the DOM's does; other elements aren't iterable.
    if (this._uiTag === "Select") Object.defineProperty(this, Symbol.iterator, { value: () => this.options[Symbol.iterator]() });
  }

  get tagName(): string {
    return this.localName.toUpperCase();
  }

  get nodeName(): string {
    return this.tagName;
  }

  /** The hosted UI element, once the node is in a mounted view (null before, and after it's removed). */
  get element(): UIHostElement | null {
    return this._hosted;
  }

  get id(): string {
    return this.getAttribute("id") ?? "";
  }

  get className(): string {
    return this.getAttribute("class") ?? "";
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }

  set id(value: string) {
    this.setAttribute("id", value);
  }

  /**
   * Its namespace, as the DOM's: the one it was created in when the renderer was told (`createElement(name, namespace)`),
   * else an `xmlns` attribute's, else where it is: SVG inside an `<svg>` (HTML again inside a `<foreignObject>`), MathML
   * inside a `<math>`, HTML elsewhere.
   */
  get namespaceURI(): string {
    for (let n: UIRenderElement | null = this; n; n = n._parent instanceof UIRenderElement ? n._parent : null) {
      if (n._namespace) return n === this || n.localName.toLowerCase() !== "foreignobject" ? n._namespace : NAMESPACE_HTML;
      const xmlns = n.getAttribute("xmlns");
      if (xmlns) return xmlns;
      const tag = n.localName.toLowerCase();
      if (n !== this && tag === "foreignobject") return NAMESPACE_HTML;
      if (tag === "svg") return NAMESPACE_SVG;
      if (tag === "math") return NAMESPACE_MATHML;
    }
    return NAMESPACE_HTML;
  }

  // --- Reflected attributes, as the DOM's IDL attributes reflect them --------------------------------

  /** HTML's `hidden` (a boolean attribute). */
  get hidden(): boolean {
    return this.hasAttribute("hidden");
  }

  set hidden(on: boolean) {
    this.reflectFlag("hidden", on);
  }

  /** HTML's `inert` (a boolean attribute). */
  get inert(): boolean {
    return this.hasAttribute("inert");
  }

  set inert(on: boolean) {
    this.reflectFlag("inert", on);
  }

  /** HTML's `disabled` (a boolean attribute; a disabled control isn't interactable, ADR 0428). */
  get disabled(): boolean {
    return this.hasAttribute("disabled");
  }

  set disabled(on: boolean) {
    this.reflectFlag("disabled", on);
  }

  /** `<details>`' and `<dialog>`'s `open` (a boolean attribute). */
  get open(): boolean {
    return this.hasAttribute("open");
  }

  set open(on: boolean) {
    this.reflectFlag("open", on);
  }

  /** HTML's `draggable`: `true`/`false` as written, else images (and links with an `href`) are draggable by default. */
  get draggable(): boolean {
    const v = this.getAttribute("draggable")?.toLowerCase();
    if (v === "true") return true;
    if (v === "false") return false;
    const tag = this.localName.toLowerCase();
    return tag === "img" || (tag === "a" && this.hasAttribute("href"));
  }

  set draggable(on: boolean) {
    this.setAttribute("draggable", on ? "true" : "false");
  }

  /** HTML's `translate`: `yes` (or "") and `no` as written, else its parent's (true at the top). */
  get translate(): boolean {
    for (let n: UIRenderElement | null = this; n; n = n._parent instanceof UIRenderElement ? n._parent : null) {
      const v = n.getAttribute("translate")?.toLowerCase();
      if (v === "yes" || v === "") return true;
      if (v === "no") return false;
    }
    return true;
  }

  set translate(on: boolean) {
    this.setAttribute("translate", on ? "yes" : "no");
  }

  /** An `<input>`'s type as the DOM reads it (lower case, `text` for none or one it doesn't know), a `<button>`'s (`submit` by default); else the attribute. */
  get type(): string {
    const tag = this.localName.toLowerCase();
    const v = this.getAttribute("type");
    if (tag === "input") {
      const t = (v ?? "").toLowerCase();
      return INPUT_TYPES.has(t) ? t : "text";
    }
    if (tag === "button") {
      const t = (v ?? "").toLowerCase();
      return t === "reset" || t === "button" ? t : "submit";
    }
    return v ?? "";
  }

  set type(value: string) {
    this.setAttribute("type", value);
  }

  get name(): string {
    return this.getAttribute("name") ?? "";
  }

  set name(value: string) {
    this.setAttribute("name", value);
  }

  get title(): string {
    return this.getAttribute("title") ?? "";
  }

  set title(value: string) {
    this.setAttribute("title", value);
  }

  get lang(): string {
    return this.getAttribute("lang") ?? "";
  }

  set lang(value: string) {
    this.setAttribute("lang", value);
  }

  get dir(): string {
    const v = this.getAttribute("dir")?.toLowerCase() ?? "";
    return v === "ltr" || v === "rtl" || v === "auto" ? v : "";
  }

  set dir(value: string) {
    this.setAttribute("dir", value);
  }

  /** HTML's `tabIndex`: the attribute as a number, else 0 for a focusable control and -1 for anything else. */
  get tabIndex(): number {
    const n = parseInt(this.getAttribute("tabindex") ?? "", 10);
    return Number.isFinite(n) ? n : FOCUSABLE_TAGS.has(this._uiTag) ? 0 : -1;
  }

  set tabIndex(n: number) {
    this.setAttribute("tabindex", String(Math.trunc(Number(n) || 0)));
  }

  private reflectFlag(name: string, on: boolean): void {
    if (on) this.setAttribute(name, "");
    else this.removeAttribute(name);
  }

  readonly nodeType = 1;

  get children(): UIRenderElement[] {
    return this._children.filter((c): c is UIRenderElement => c instanceof UIRenderElement);
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get firstElementChild(): UIRenderElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): UIRenderElement | null {
    return this.children.at(-1) ?? null;
  }

  get firstChild(): UINode | null {
    return this._children[0] ?? null;
  }

  get lastChild(): UINode | null {
    return this._children.at(-1) ?? null;
  }

  /** In a mounted view. */
  get isConnected(): boolean {
    return treeOf(this) !== null;
  }

  /** The `document` global target (`<svelte:document>`'s). */
  get ownerDocument(): unknown {
    return host.document;
  }

  /** Every child node, text and comments included. */
  get childNodes(): readonly (UIRenderElement | UIRenderText | UIRenderComment)[] {
    return this._children;
  }

  get textContent(): string {
    return this._children.map((c) => (c instanceof UIRenderText || c instanceof UIRenderElement ? c.textContent : "")).join("");
  }

  /** Replace its children with one text node (an action or attachment writing text, as on the web). */
  set textContent(text: string) {
    for (const c of [...this._children]) host.remove(c);
    if (text !== "" && text !== null && text !== undefined) host.insert(this, new UIRenderText(String(text)), null);
  }

  /** Its content as HTML: the tree Svelte rendered, as a DOM's `innerHTML` would show it. */
  get innerHTML(): string {
    return this._children.map(serialize).join("");
  }

  /**
   * ADR 0429: replace its content with HTML, parsed by the inline HTML parser (phrasing elements inside a text element are
   * its runs; block elements are panels; scripts, styles and event attributes are dropped).
   */
  set innerHTML(html: string) {
    for (const c of [...this._children]) host.remove(c);
    if (html !== "" && html !== null && html !== undefined) host.insert(this, host.htmlFragment(String(html)), null);
  }

  /** ADR 0429: its text as shown: `textContent` with each `<br>` a line break. */
  get innerText(): string {
    return this._children.map((c) => (c instanceof UIRenderText ? c.data : c instanceof UIRenderElement ? (c.localName.toLowerCase() === "br" ? "\n" : c.innerText) : "")).join("");
  }

  set innerText(text: string) {
    this.textContent = text;
  }

  get outerHTML(): string {
    return serialize(this);
  }

  /** The first element inside this one a selector matches (the cascade's selector grammar, ADR 0422 wave 5). */
  querySelector(selector: string): UIRenderElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): UIRenderElement[] {
    const targetOf = selectorTargets();
    const out: UIRenderElement[] = [];
    const visit = (el: UIRenderElement) => {
      for (const c of el._children) {
        if (!(c instanceof UIRenderElement)) continue;
        if (matchesUISelector(selector, targetOf(c))) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  /** The elements inside this one with a tag (`*` for every one), in order. */
  getElementsByTagName(tag: string): UIRenderElement[] {
    return this.querySelectorAll(tag === "*" ? "*" : String(tag));
  }

  /** The elements inside this one with every class in `names` (space-separated), in order. */
  getElementsByClassName(names: string): UIRenderElement[] {
    const classes = String(names).split(/\s+/).filter(Boolean);
    return classes.length ? this.querySelectorAll(classes.map((c) => `.${c}`).join("")) : [];
  }

  /** Whether a selector matches it (the selectors `querySelector` takes). */
  matches(selector: string): boolean {
    return !this._tree && matchesUISelector(selector, selectorTargets()(this));
  }

  /** Itself or its nearest ancestor a selector matches (within its view), or null. */
  closest(selector: string): UIRenderElement | null {
    const targetOf = selectorTargets();
    for (let el: UIRenderElement | null = this; el && !el._tree; el = el._parent instanceof UIRenderElement ? el._parent : null) {
      if (matchesUISelector(selector, targetOf(el))) return el;
    }
    return null;
  }

  /** Whether `node` is this element or inside it. */
  contains(node: unknown): boolean {
    for (let n = node as UINode | UIRenderFragment | null; n; n = n._parent) if (n === this) return true;
    return false;
  }

  getAttributeNames(): string[] {
    return [...this._attrs.keys()].filter((k) => this.getAttribute(k) !== null);
  }

  /**
   * Dispatch `event` now (any type), as if it happened here (ADR 0426): through this node's ancestors in capture,
   * target and (when `event.bubbles`) bubble phases, then, out of a mounted view, `<svelte:body>`, `<svelte:document>`
   * and `<svelte:window>`. Returns false if a listener called `preventDefault`.
   */
  dispatchEvent(event: { type: string; defaultPrevented?: boolean; target?: unknown; currentTarget?: unknown; bubbles?: boolean }): boolean {
    const e = event as Propagating;
    if (e.target === undefined || e.target === null) setEventField(e, "target", this);
    const path: UIRenderElement[] = [];
    for (let n: UIRenderElement | UIRenderFragment | null = this; n instanceof UIRenderElement; n = n._parent) {
      path.push(n);
      if (n._tree) break; // the view's mount node: the canvas
    }
    const setPhase = (p: number) => {
      setEventField(e, "eventPhase", p);
    };
    for (let i = path.length - 1; i >= 1 && !e._stopped; i--) {
      setPhase(1);
      runListeners(path[i], e.type, e, 1);
    }
    if (!e._stopped) {
      setPhase(2);
      runListeners(path[0], e.type, e, 2);
    }
    if (e.bubbles) {
      for (let i = 1; i < path.length && !e._stopped; i++) {
        setPhase(3);
        runListeners(path[i], e.type, e, 3);
      }
      if (!e._stopped && path[path.length - 1]._tree) host.bubbleOut(e, [e.type]);
    }
    setPhase(0);
    // As the DOM's dispatch ends, its stop flags are cleared, so the event can be dispatched again (a script's own
    // event object; the engine's events keep theirs, read-only).
    for (const flag of ["_stopped", "_stoppedNow"] as const) if (Object.getOwnPropertyDescriptor(e, flag)?.writable) e[flag] = false;
    return !event.defaultPrevented;
  }

  /**
   * Click it, as a script can on the web: a bubbling `click` dispatched now with HTML's activation, by the UI core (a
   * checkbox toggles before the click's listeners and back if one prevents it, then `input` and `change`; a submit
   * button submits its form; a label clicks its control). Nothing on a disabled control. Before it's in a mounted view,
   * only the `click` is dispatched.
   */
  click(): void {
    // A disabled control's `click()` does nothing, as the attribute says now (its UI element hears of it when it restyles).
    if (this.disabled && FOCUSABLE_TAGS.has(this._uiTag)) return;
    if (this._hosted) this._hosted.click();
    else this.dispatchEvent({ type: "click", defaultPrevented: false, bubbles: true });
  }

  getAttribute(name: string): string | null {
    const v = this._attrs.get(name);
    return v === undefined || v === null || v === false ? null : v === true ? "" : String(v);
  }

  setAttribute(name: string, value: unknown): void {
    host.setAttribute(this, name, value);
  }

  removeAttribute(name: string): void {
    host.removeAttribute(this, name);
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  addEventListener(type: string, handler: Handler, options?: ListenerOptions): void {
    host.addEventListener(this, type, handler, options);
  }

  removeEventListener(type: string, handler: Handler, options?: boolean | { capture?: boolean }): void {
    host.removeEventListener(this, type, handler, options);
  }

  // --- Scrolling (ADR 0427): the hosted element's, once there is one ---------------------------------

  /** How far its content is scrolled down, in UI pixels; set it to scroll. */
  get scrollTop(): number {
    return this._hosted?.scrollTop ?? 0;
  }

  set scrollTop(value: number) {
    if (this._hosted) this._hosted.scrollTop = value;
  }

  /** How far its content is scrolled right. */
  get scrollLeft(): number {
    return this._hosted?.scrollLeft ?? 0;
  }

  set scrollLeft(value: number) {
    if (this._hosted) this._hosted.scrollLeft = value;
  }

  /** Its content's extent and its padding box from the last layout (UI pixels; 0 before). */
  get scrollWidth(): number {
    return this._hosted?.scrollWidth ?? 0;
  }

  get scrollHeight(): number {
    return this._hosted?.scrollHeight ?? 0;
  }

  get clientWidth(): number {
    return this._hosted?.clientWidth ?? 0;
  }

  get clientHeight(): number {
    return this._hosted?.clientHeight ?? 0;
  }

  /** Scroll its content to `x`, `y` (or `{ left, top, behavior }`). */
  scrollTo(x?: number | { left?: number; top?: number; behavior?: "auto" | "smooth" | "instant" }, y?: number): void {
    this._hosted?.scrollTo(x, y);
  }

  /** Scroll its content by `dx`, `dy` (or `{ left, top, behavior }`). */
  scrollBy(x?: number | { left?: number; top?: number; behavior?: "auto" | "smooth" | "instant" }, y?: number): void {
    this._hosted?.scrollBy(x, y);
  }

  /** Scroll its scrolling ancestors so it shows (`{ block, inline, behavior }`, or `true`/`false` for start/end). */
  scrollIntoView(options?: boolean | { block?: "start" | "center" | "end" | "nearest"; inline?: "start" | "center" | "end" | "nearest"; behavior?: "auto" | "smooth" | "instant" }): void {
    this._hosted?.scrollIntoView(options);
  }

  /** Give it the UI's focus (buttons and input fields; ADR 0340), as a script does: no focus event. */
  focus(): void {
    this._hosted?.focus();
  }

  blur(): void {
    this._hosted?.blur();
  }

  /**
   * Its box in its canvas's UI pixels from the last layout, through its transforms (ADR 0422 wave 3: the
   * axis-aligned rectangle around the transformed box, not cut by clips), laid out first when the view changed since
   * (as the DOM's is). Zero size when nothing lays the World out.
   */
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number; right: number; bottom: number } {
    // ADR 0430: a shape inside an <svg> reports its <svg>'s box.
    const at = this._hosted ?? svgRootOf(this)?._hosted ?? null;
    at?.tree.layoutNow(); // as reading layout does in the DOM: changes made since the last layout count
    const r = at?.bounds() ?? { x: 0, y: 0, width: 0, height: 0 };
    return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.y, left: r.x, right: r.x + r.width, bottom: r.y + r.height };
  }

  /**
   * ADR 0430: an SVG shape's length in its user units (`path`, `rect`, `circle`, `ellipse`, `line`, `polyline`,
   * `polygon`; the arc length of its path, `svgGeometry.ts`), as `svelte/transition`'s `draw` reads it. 0 for other tags.
   */
  getTotalLength(): number {
    const tag = this.localName.toLowerCase();
    if (!SVG_GEOMETRY_TAGS.has(tag)) {
      warnOnce(`<${this.localName}>.getTotalLength(): only SVG shapes (path, rect, circle, ellipse, line, polyline, polygon) have a length.`);
      return 0;
    }
    return pathLength(shapePath(tag, (n) => this.getAttribute(n)));
  }

  /** ADR 0430: the point `distance` along an SVG shape, in its user units (the origin for other tags). */
  getPointAtLength(distance: number): { x: number; y: number } {
    const tag = this.localName.toLowerCase();
    return SVG_GEOMETRY_TAGS.has(tag) ? pointAtLength(shapePath(tag, (n) => this.getAttribute(n)), Number(distance) || 0) : { x: 0, y: 0 };
  }

  // --- Media (ADR 0430): `<video>` and `<audio>`, through their hosted `UIVideo`/`UIAudio` --------------------

  /** Start playing (resolves at once; a browser that refuses to play warns). */
  play(): Promise<void> {
    const m = mediaOf(this);
    if (m) return m.play();
    this._pendingMedia.set("paused", false);
    return Promise.resolve();
  }

  pause(): void {
    const m = mediaOf(this);
    if (m) m.pause();
    else this._pendingMedia.set("paused", true);
  }

  get paused(): boolean {
    const m = mediaOf(this);
    return m ? m.paused : this._pendingMedia.get("paused") !== false;
  }

  get ended(): boolean {
    return mediaOf(this)?.ended ?? false;
  }

  /** Seconds played; set it to seek. */
  get currentTime(): number {
    return mediaOf(this)?.currentTime ?? Number(this._pendingMedia.get("currentTime") ?? 0);
  }

  set currentTime(seconds: number) {
    const m = mediaOf(this);
    if (m) m.currentTime = Number(seconds) || 0;
    else this._pendingMedia.set("currentTime", Number(seconds) || 0);
  }

  /** Seconds; NaN until known. */
  get duration(): number {
    return mediaOf(this)?.duration ?? NaN;
  }

  get volume(): number {
    return mediaOf(this)?.volume ?? Number(this._pendingMedia.get("volume") ?? 1);
  }

  set volume(v: number) {
    setMediaField(this, "volume", Math.min(1, Math.max(0, Number(v))));
  }

  get muted(): boolean {
    return mediaOf(this)?.muted ?? this._pendingMedia.get("muted") === true;
  }

  set muted(v: boolean) {
    setMediaField(this, "muted", !!v);
  }

  get playbackRate(): number {
    return mediaOf(this)?.playbackRate ?? Number(this._pendingMedia.get("playbackRate") ?? 1);
  }

  set playbackRate(v: number) {
    setMediaField(this, "playbackRate", Number(v) || 1);
  }

  get loop(): boolean {
    return mediaOf(this)?.loop ?? this.hasAttribute("loop");
  }

  set loop(v: boolean) {
    if (v) this.setAttribute("loop", "");
    else this.removeAttribute("loop");
  }

  get readyState(): number {
    return mediaOf(this)?.media?.readyState ?? 0;
  }

  get seeking(): boolean {
    return mediaOf(this)?.media?.seeking ?? false;
  }

  get videoWidth(): number {
    return mediaOf(this)?.media?.videoWidth ?? 0;
  }

  get videoHeight(): number {
    return mediaOf(this)?.media?.videoHeight ?? 0;
  }

  /**
   * Input fields: their text (what the player typed). ADR 0428: a select's chosen value, a slider's number, a checkbox's
   * or radio's `value` ("on" without one), an option's (its text without one). Setting it isn't a player change.
   */
  get value(): string {
    // An option's `value` attribute, else its text (HTML's); a select's chosen option's value ("" with none chosen).
    if (this._uiTag === "Option") return this.getAttribute("value") ?? collapse(this.textContent);
    if (this._uiTag === "Select") return this.options.find((o) => o.selected)?.value ?? "";
    if ((this._uiTag === "Toggle" || this._uiTag === "Radio") && !this._hosted) return this.getAttribute("value") ?? "on";
    return this._hosted?.value ?? this._pendingValue ?? this.getAttribute("value") ?? "";
  }

  set value(value: string) {
    this._dirty.value = true;
    this._writeValue(value);
  }

  /** @internal Write the current value without marking it dirty (a default reaching a field nobody changed). */
  _writeValue(value: unknown): void {
    const v = value === null || value === undefined ? "" : String(value);
    if (this._uiTag === "Select") {
      // The DOM's select: the first option with that value is chosen at once and every other one isn't (none: none is).
      const options = this.options;
      const match = options.find((o) => o.value === v);
      for (const o of options) if (o !== match && o.selected) o.selected = false;
      if (match) match.selected = true;
      return;
    }
    if (this._hosted) this._hosted.value = v;
    else this._pendingValue = v;
  }

  /** ADR 0428: a slider's or number field's value as a number (NaN when it isn't one). */
  get valueAsNumber(): number {
    const v = this.value;
    return v.trim() === "" ? NaN : Number(v);
  }

  set valueAsNumber(n: number) {
    this.value = String(n);
  }

  /** A number field's or slider's `stepUp(n)`: its value `n` steps up, on its step from `min` and within `min`..`max` (no events, as on the web). */
  stepUp(n = 1): void {
    this.stepBy(Number(n));
  }

  /** `stepDown(n)`: `n` steps down. */
  stepDown(n = 1): void {
    this.stepBy(-Number(n));
  }

  private stepBy(n: number): void {
    const type = this.type;
    const stepText = this.getAttribute("step");
    if ((type !== "number" && type !== "range") || stepText?.toLowerCase() === "any") throw new Error(`InvalidStateError: stepUp() and stepDown() apply to number and range inputs with a step (this is type="${type}"${stepText ? ` step="${stepText}"` : ""})`);
    const step = parseFloat(stepText ?? "") > 0 ? parseFloat(stepText!) : 1;
    const range = type === "range";
    const min = parseFloat(this.getAttribute("min") ?? "");
    const max = parseFloat(this.getAttribute("max") ?? "");
    const lo = Number.isFinite(min) ? min : range ? 0 : -Infinity;
    const hi = Number.isFinite(max) ? max : range ? 100 : Infinity;
    const base = Number.isFinite(min) ? min : 0;
    const current = Number.isFinite(this.valueAsNumber) ? this.valueAsNumber : 0;
    // HTML: a value off the step moves only to the nearest step that way; one on a step moves n steps.
    const k = (current - base) / step;
    const onStep = Math.abs(k - Math.round(k)) < 1e-9;
    let next = onStep ? current + n * step : base + (n > 0 ? Math.ceil(k) : Math.floor(k)) * step;
    if (next > hi) next = base + Math.floor((hi - base) / step) * step;
    if (next < lo) next = base + Math.ceil((lo - base) / step) * step;
    this.value = String(Number(next.toFixed(Math.min(100, Math.max(stepDecimals(step), stepDecimals(base))))));
  }

  /** ADR 0428: a checkbox's or radio's state (a radio checked unchecks its group). Setting it isn't a player change. */
  get checked(): boolean {
    return this.state("checked");
  }

  set checked(on: boolean) {
    this._dirty.checked = true;
    this.setState("checked", !!on);
  }

  /** HTML's `defaultValue`: a field's value its form's reset puts back (its template `value`); setting it moves the value while nobody has changed it. */
  get defaultValue(): string {
    return this._defaults.value ?? (this._parent ? "" : String(this.getAttribute("value") ?? ""));
  }

  set defaultValue(value: string) {
    host.setDefault(this, "defaultValue", value);
  }

  /** HTML's `defaultChecked`: a checkbox's or radio's checked state its form's reset puts back. */
  get defaultChecked(): boolean {
    return this._defaults.checked ?? false;
  }

  set defaultChecked(on: boolean) {
    host.setDefault(this, "defaultChecked", !!on);
  }

  /** HTML's `defaultSelected`: an option's `selected` attribute, chosen by its form's reset. */
  get defaultSelected(): boolean {
    return this.hasAttribute("selected");
  }

  set defaultSelected(on: boolean) {
    if (on) host.setAttribute(this, "selected", "");
    else host.removeAttribute(this, "selected");
  }

  /** ADR 0428: a checkbox shown as neither (a dash) until the player toggles it. */
  get indeterminate(): boolean {
    return this.state("indeterminate");
  }

  set indeterminate(on: boolean) {
    this.setState("indeterminate", !!on);
  }

  /** ADR 0428: an option chosen in its select. */
  get selected(): boolean {
    return this.state("selected");
  }

  set selected(on: boolean) {
    this._dirty.selected = true;
    this.setState("selected", !!on);
  }

  /** @internal Set the checked or selected state without marking it dirty (an attribute reaching a control nobody changed). */
  _writeState(name: "checked" | "indeterminate" | "selected", on: boolean): void {
    this.setState(name, on);
  }

  /** ADR 0428: a select's options (as nodes), and the index of its chosen one (-1: none). */
  get options(): UIRenderElement[] {
    const out: UIRenderElement[] = [];
    const walk = (el: UIRenderElement) => {
      for (const c of el.children) {
        if (c._uiTag === "Option") out.push(c);
        else if (c._uiTag !== "Select") walk(c);
      }
    };
    walk(this);
    return out;
  }

  /** A media element's `srcObject` (a `MediaStream` on the web), kept as given; the UI's media plays `src`. */
  srcObject: unknown = null;

  /** A select's chosen options. */
  get selectedOptions(): UIRenderElement[] {
    return this.options.filter((o) => o.selected);
  }

  get selectedIndex(): number {
    return this.options.findIndex((o) => o.selected);
  }

  set selectedIndex(i: number) {
    const options = this.options;
    if (options[i]) options[i].selected = true;
    else for (const o of options) if (o.selected) o.selected = false;
  }

  /** ADR 0428: the form a control is in (null outside forms). */
  get form(): UIRenderElement | null {
    for (let n = this._parent; n instanceof UIRenderElement && !n._tree; n = n._parent) if (n._uiTag === "Form") return n;
    return null;
  }

  /** ADR 0428, forms: send `submit` as a submit button does (`requestSubmit`; `submit` sends none, as on the web). */
  requestSubmit(): void {
    const c = this._hosted?.component;
    if (c instanceof UIForm) c.requestSubmit();
  }

  submit(): void {
    // The DOM's `submit()` sends no event and a game has no page to send the form to: nothing happens.
  }

  /** ADR 0428, forms: send `reset`, then (unless prevented) put the controls back as they were made. */
  reset(): void {
    const c = this._hosted?.component;
    if (c instanceof UIForm) c.reset();
  }

  /** The hosted control's `checked`, `indeterminate` or `selected`, else what was set before it was made, else the attribute. */
  private state(name: "checked" | "indeterminate" | "selected"): boolean {
    const c = this._hosted?.component as unknown as Record<string, unknown> | undefined;
    if (c && typeof c[name] === "boolean") return c[name] as boolean;
    return this._pendingState[name] ?? this.hasAttribute(name);
  }

  private setState(name: "checked" | "indeterminate" | "selected", on: boolean): void {
    const c = this._hosted?.component;
    if (!c) {
      this._pendingState[name] = on;
      return;
    }
    if (name === "checked" && c instanceof UIRadio && on) checkRadio(c);
    else if (name === "selected" && c instanceof UIOption && on) {
      const select = selectOf(c);
      if (select && !select.multiple) chooseOption(select, c);
      else c.selected = true;
    } else if (name in c) (c as unknown as Record<string, boolean>)[name] = on;
  }
}

export type UINode = UIRenderElement | UIRenderText | UIRenderComment;
export type UIParent = UIRenderElement | UIRenderFragment;

function serialize(node: UINode): string {
  if (node instanceof UIRenderText) return escapeText(node.data);
  if (node instanceof UIRenderComment) return `<!--${node.data}-->`;
  let attrs = "";
  for (const name of node._attrs.keys()) {
    const v = node.getAttribute(name);
    if (v !== null) attrs += ` ${name}${v === "" ? "" : `="${escapeAttr(v)}"`}`;
  }
  const open = `<${node.localName}${attrs}>`;
  return VOID.has(node.localName) ? open : `${open}${node.innerHTML}</${node.localName}>`;
}


/**
 * The selector target a node is for `querySelector`, `matches` and `closest`: the cascade's grammar (ADR 0422 wave 5:
 * structural pseudo-classes, `:not()`/`:is()`, attribute operators, sibling combinators), matched by the UI core's own
 * matcher (`matchesUISelector`). Its ancestors run up to the view's mount node (the page's content, as Svelte's
 * `target`); positions count element siblings only. Built per query: the nodes change between queries.
 */
function selectorTargets(): (el: UIRenderElement) => StyleTarget {
  const made = new Map<UIRenderElement, StyleTarget>();
  const targetOf = (el: UIRenderElement): StyleTarget => {
    let t = made.get(el);
    if (t) return t;
    const attributes = new Map<string, string>();
    for (const name of el.getAttributeNames()) attributes.set(name, el.getAttribute(name)!);
    const parentNode = !el._tree && el._parent instanceof UIRenderElement ? el._parent : null;
    let children: StyleTarget[] | undefined;
    let parent: StyleTarget | null | undefined;
    const hosted = el._hosted;
    const fields = el as unknown as { checked?: unknown; disabled?: unknown };
    t = {
      tag: el.localName,
      id: el.getAttribute("id"),
      classes: (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean),
      state: hosted?._target.state ?? { hover: false, pressed: false, focus: false, disabled: fields.disabled === true, checked: fields.checked === true },
      get parent() {
        return (parent ??= parentNode ? targetOf(parentNode) : null);
      },
      attributes,
      get children() {
        return (children ??= el._children.filter((c): c is UIRenderElement => c instanceof UIRenderElement).map(targetOf));
      },
      content: el._children.some((c) => c instanceof UIRenderText && c.data !== ""),
    } as StyleTarget;
    made.set(el, t);
    return t;
  };
  return targetOf;
}

/** The UI tree of the view `node` is in (null: not in a mounted view, or its tree is gone). */
export function treeOf(node: UINode | UIRenderFragment | null): UIHostTree | null {
  for (let n: UINode | UIRenderFragment | null = node; n; n = n._parent) if (n instanceof UIRenderElement && n._tree) return n._tree.isValid ? n._tree : null;
  return null;
}

/** The outermost `<svg>` above `node` (not itself): the hosted element its SVG document belongs to. Null outside one. */
export function svgRootOf(node: UINode): UIRenderElement | null {
  let root: UIRenderElement | null = null;
  for (let p = node._parent; p instanceof UIRenderElement && !p._tree; p = p._parent) if (p._uiTag === "Svg") root = p;
  return root;
}
