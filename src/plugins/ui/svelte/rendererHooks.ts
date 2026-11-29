/**
 * The renderer itself (ADR 0423): `createRenderer`'s operations over the node tree (`nodes.ts`), keeping each
 * connected node's hosted UI element in step (`hostSync.ts`, `text.ts`, `svg.ts`, `formDefaults.ts`), and the patch's
 * hooks: `bind`, `globalTarget`, `addStyles`, `animate`, `measure`, `html` and Svelte's frames and clock.
 */
/// <reference path="./svelte-modules.d.ts" />
import { createRenderer } from "svelte/renderer";
import { createSubscriber } from "svelte/reactivity";
import { onLocaleEpoch } from "../../../engine/localisation/Locale";
import { setLocaleTracker } from "../../../engine/localisation/t";
import { onUIHostEdit, setUIHostStyles } from "../../../engine/ui/host/UIHost";
import { addUIListener, removeUIListener, uiListenerOptions } from "../../../engine/ui/events";
import { animateNode, animateSvgNode, measureNode } from "./animation";
import { bindContent, bindGroup, bindState, bindValue, listen } from "./bindings";
import { uiEventOf, warnIfNotYet, type Handler } from "./domEvents";
import { attachDispatcher } from "./eventRelay";
import { chooseBound, DEFAULT_KEYS, optionDefaultChanged, selectAround, selectOptionsChanged, setDefault, textAreaContentChanged } from "./formDefaults";
import type { GlobalKind } from "./globalTargets";
import { rewriteHostAttributes } from "./hostAttributes";
import { writeFieldState } from "./formFields";
import { attributeChanged, dematerialize, dropMediaListeners, forget, materialize, retag } from "./hostSync";
import { htmlFragment } from "./htmlContent";
import { BOOLEAN_KEYWORDS, isBooleanAttribute } from "./htmlRules";
import { attachMediaRelay, bindMedia, MEDIA_EVENT_SET, setMediaField } from "./media";
import { svgRootOf, treeOf, useNodeHost, UIRenderComment, UIRenderElement, UIRenderFragment, UIRenderText, type UINode } from "./nodes";
import { globals, head, hostedNodes, isGlobal } from "./page";
import { injectedStyles } from "./styles";
import { refreshSvg, svgChanged, svgComputedStyle } from "./svg";
import { reconcileEdit, refreshText, refreshTextOf, refreshTexts } from "./text";
import { frameNow, requestFrame } from "./timing";
import { detach, holdsText, hostedBefore, hostedParent, isMediaNode, isRun } from "./tree";
import { warnOnce } from "./warn";

const renderer = createRenderer<{ fragment: UIRenderFragment; element: UIRenderElement; text: UIRenderText; comment: UIRenderComment }>({
  createFragment: () => new UIRenderFragment(),
  // The namespace Svelte passes (our patch: HTML unless the template or `<svelte:element>` says SVG or MathML) is kept.
  createElement: (name: string, namespace?: string | null) => new UIRenderElement(name, namespace ?? null),
  createText: (data) => new UIRenderText(data),
  createComment: (data) => new UIRenderComment(data),
  getNodeType: (node) => (node instanceof UIRenderElement ? "element" : node instanceof UIRenderText ? "text" : node instanceof UIRenderComment ? "comment" : "fragment"),
  getText: (node) => node.data,
  setText(node, text) {
    node.data = text;
    if (svgRootOf(node)) return svgChanged(node);
    if (node._parent instanceof UIRenderElement && node._parent._uiTag === "TextArea") return textAreaContentChanged(node._parent);
    // ADR 0429: text in a text element (or a run) is its content.
    const p = node._parent;
    if (holdsText(p)) return refreshText(p);
    const tree = treeOf(node);
    if (!tree || !node._parent) return;
    const blank = !text.trim();
    if (node._hosted && blank) dematerialize(node, tree);
    else if (node._hosted) tree.setText(node._hosted, text);
    else if (!blank) {
      const made = materialize(node, tree);
      if (made) tree.restyle(made);
    }
  },
  getAttribute: (el, name) => el.getAttribute(name),
  setAttribute(el, key, value) {
    // A select's `value={…}` (Svelte's `set_value`) chooses its options by that value, as the DOM's `select_option`
    // (none matching: none chosen); options added later are chosen by it too. It's a property, never an attribute.
    if (key === "value" && el._uiTag === "Select" && el._parent) {
      el._bound = { value };
      chooseBound(el, value);
      return;
    }
    // HTML's defaults are properties a renderer gets as attributes (`defaultValue={…}`, `set_default_value`; in any case,
    // as Svelte's DOM output reads `defaultvalue="b"` in a template).
    const asDefault = DEFAULT_KEYS.get(key.toLowerCase());
    if (asDefault) return setDefault(el, asDefault, value);
    // Enumerated attributes whose DOM property is a boolean (`translate={false}`): Svelte sets the property on a DOM element,
    // which writes the keyword; under a renderer it hands over the boolean, so the keyword is written here.
    if (typeof value === "boolean" && Object.hasOwn(BOOLEAN_KEYWORDS, key)) value = BOOLEAN_KEYWORDS[key][value ? 1 : 0];
    // Any other boolean is HTML's boolean attribute ("" or absent) where the DOM element has one (`disabled={x}`), else
    // the word, as `setAttribute` writes it (`data-open={true}`, an SVG's or a custom element's `readonly={false}`).
    else if (typeof value === "boolean" && !isBooleanAttribute(el, key)) value = String(value);
    // A media element's `srcObject` is a property, never an attribute (Svelte's DOM path sets the property).
    if (key === "srcObject") {
      el.srcObject = value ?? null;
      return;
    }
    // `<option value={undefined}>`: Svelte's DOM writes an empty value, so the option's value isn't its label.
    if ((value === undefined || value === null) && key === "value" && el.localName === "option") value = "";
    if (value === undefined || value === null || value === false) return renderer.removeAttribute(el, key);
    // A field's `value` or a checkbox's `checked` in its template (before it's in a parent) is its default too, as an HTML
    // attribute is; written later (`value={x}`, Svelte's `set_value`), it's the current value, as the DOM property is.
    if (key === "value" && (el._uiTag === "InputField" || el._uiTag === "TextArea" || el._uiTag === "Slider")) {
      if (!el._parent) {
        el._defaults.value ??= String(value);
        el._templateDefault.value = true;
      } else {
        el._dirty.value = true;
        if (!el._hosted) el._pendingValue = null; // the attribute is the value now, over one a default wrote
      }
    }
    if (key === "checked" && (el._uiTag === "Toggle" || el._uiTag === "Radio")) {
      if (!el._parent) {
        el._defaults.checked ??= true;
        el._templateDefault.checked = true;
      } else {
        el._dirty.checked = true;
        if (!el._hosted) delete el._pendingState.checked;
      }
    }
    const optionDefault = key === "selected" && el._uiTag === "Option" && !el._attrs.has("selected");
    // `muted={x}` on <audio>/<video>: Svelte's DOM output sets the property, which sends `volumechange` at once.
    if (key === "muted" && el._parent && isMediaNode(el)) setMediaField(el, "muted", true);
    el._attrs.set(key, value);
    if (key === "type") retag(el); // ADR 0428
    if (key === "contenteditable") refreshTexts(el); // ADR 0429: whitespace kept, or collapsed again
    rewriteHostAttributes(el);
    if (optionDefault) optionDefaultChanged(el);
    attributeChanged(el);
  },
  removeAttribute(el, name) {
    const asDefault = DEFAULT_KEYS.get(name.toLowerCase());
    if (asDefault) return setDefault(el, asDefault, null);
    if (name === "muted" && el._parent && isMediaNode(el)) setMediaField(el, "muted", false);
    if (name === "checked" && el._parent && (el._uiTag === "Toggle" || el._uiTag === "Radio")) {
      // Svelte's `checked={false}`: the current state, as the DOM property (whether or not the attribute was there).
      el._dirty.checked = true;
      if (el._hosted) writeFieldState(el, "checked", false);
      else el._pendingState.checked = false;
    }
    if (!el._attrs.delete(name)) return;
    if (name === "selected" && el._uiTag === "Option") optionDefaultChanged(el);
    if (name === "type") retag(el);
    if (name === "contenteditable") refreshTexts(el);
    rewriteHostAttributes(el);
    attributeChanged(el);
  },
  hasAttribute: (el, name) => el.hasAttribute(name),
  getFirstChild: (el) => el._children[0] ?? null,
  getLastChild: (el) => el._children[el._children.length - 1] ?? null,
  getNextSibling(node) {
    const p = node._parent;
    if (!p) return null;
    return p._children[p._children.indexOf(node) + 1] ?? null;
  },
  getParent: (node) => node._parent,
  insert(parent, node, anchor) {
    // Svelte inserts before an anchor through the anchor's parent (`insert_before`); a detached anchor has none, and
    // the DOM's `anchor.before(node)` does nothing then (a branch committed after its block left the tree).
    if (!parent) return;
    if (parent === head && node instanceof UIRenderElement) warnOnce(`<${node.localName}> in <svelte:head> is ignored: in a game, only <title> means something (the window's title).`);
    if (node instanceof UIRenderFragment) {
      for (const c of [...node._children]) renderer.insert(parent, c, anchor);
      return;
    }
    const oldParent = node._parent;
    const oldTree = treeOf(node);
    const oldSvg = svgRootOf(node);
    // ADR 0429: a text node leaving a text element takes its text piece with it; an element that stops (or starts) being
    // an inline run is made again, as the UI element it is now.
    if (node instanceof UIRenderText && node._hosted && holdsText(oldParent)) dematerialize(node, oldTree);
    const wasRun = isRun(node);
    detach(node);
    if (oldParent !== parent) refreshTextOf(oldParent);
    const at = anchor ? parent._children.indexOf(anchor as UINode) : -1;
    if (at < 0) parent._children.push(node);
    else parent._children.splice(at, 0, node);
    node._parent = parent;
    const tree = treeOf(node);
    if (node instanceof UIRenderText && holdsText(parent)) return refreshText(parent);
    const hosted = node instanceof UIRenderElement || node instanceof UIRenderText ? node._hosted : null;
    const hp = hostedParent(parent);
    if (hosted && tree && tree === oldTree && hp !== undefined && isRun(node) === wasRun) {
      tree.move(hosted, hp, hostedBefore(node)); // a keyed {#each} reorder: the same GameObject
      return;
    }
    if (hosted) dematerialize(node, oldTree);
    else if (oldParent && !oldTree) forget(node);
    if (tree) {
      const made = materialize(node, tree);
      if (made) tree.restyle(made);
    }
    // ADR 0429: the text element may have inline children now (its text becomes text pieces beside them).
    refreshTextOf(parent);
    if (oldSvg && oldSvg !== svgRootOf(node)) refreshSvg(oldSvg);
    if (node instanceof UIRenderElement && (node._uiTag === "Option" || node.localName.toLowerCase() === "optgroup")) selectOptionsChanged(selectAround(node));
    else if (parent instanceof UIRenderElement && parent._uiTag === "TextArea") textAreaContentChanged(parent);
  },
  remove(node) {
    const parent = node._parent;
    const optionsOf = node instanceof UIRenderElement && (node._uiTag === "Option" || node.localName.toLowerCase() === "optgroup") ? selectAround(node) : null;
    const tree = treeOf(node);
    const svg = svgRootOf(node);
    detach(node);
    if (svg) return refreshSvg(svg);
    if (isMediaNode(parent)) rewriteHostAttributes(parent);
    dropMediaListeners(node);
    dematerialize(node, tree);
    refreshTextOf(parent);
    selectOptionsChanged(optionsOf);
  },
  addEventListener(el, type, handler, options) {
    // `<svelte:window>`, `<svelte:document>` and `<svelte:body>` (the patch's `globalTarget`)
    if (isGlobal(el)) return el.addEventListener(type, handler as Handler, options as { once?: boolean });
    const ui = uiEventOf(type);
    // Any type is kept, for `dispatchEvent` (an action's custom event); only the UI's events happen by themselves.
    if (!ui && !el._listeners.has(type) && !(isMediaNode(el) && MEDIA_EVENT_SET.has(type))) warnIfNotYet(type);
    let list = el._listeners.get(type);
    if (!list) el._listeners.set(type, (list = []));
    const o = uiListenerOptions(options); // ADR 0426: capture, once and passive
    addUIListener(list, handler as Handler, o.capture, o.once, o.passive);
    if (ui) {
      // ADR 0430: a shape's listeners are heard through its <svg>.
      const svg = svgRootOf(el);
      attachDispatcher(svg ?? el, ui);
    }
    if (isMediaNode(el)) attachMediaRelay(el, type);
  },
  removeEventListener(el, type, handler, options?: unknown) {
    if (isGlobal(el)) return el.removeEventListener(type, handler as Handler);
    removeUIListener(el._listeners.get(type), handler as Handler, uiListenerOptions(options).capture);
  },
  // The patch's hooks (patches/svelte+5.59.2.patch): element bindings under a custom renderer, and bindings on the global targets.
  bind(node, name, get, set, ownChange?: () => boolean) {
    if (isGlobal(node)) {
      const stop = node._bind(name, set);
      if (!stop) warnOnce(`bind:${name} on <svelte:${node.kind}> isn't something a game has.`);
      return stop;
    }
    const tag = node._uiTag;
    if (name === "value" && (tag === "InputField" || tag === "TextArea" || tag === "Slider" || tag === "Select")) return bindValue(node, get, set, ownChange);
    // ADR 0428: checkboxes and radios.
    if ((name === "checked" && (tag === "Toggle" || tag === "Radio")) || (name === "indeterminate" && tag === "Toggle")) return bindState(node, name, get, set);
    if (name === "group" && (tag === "Toggle" || tag === "Radio")) return bindGroup(node, get, set);
    // `<details bind:open>` (and `<dialog>`): the `open` attribute, and its `toggle` events.
    if (name === "open" && (node.localName === "details" || node.localName === "dialog")) {
      node.open = !!get();
      return listen(node, "toggle", () => set(node.open));
    }
    // ADR 0429: an editable text's content.
    if ((name === "textContent" || name === "innerText" || name === "innerHTML") && tag === "Text") return bindContent(node, name, get, set);
    // ADR 0430: <video> and <audio>'s media bindings.
    if (isMediaNode(node)) {
      const stop = bindMedia(node, name, get, set);
      if (stop) return stop;
    }
    warnOnce(`bind:${name} on <${node.localName}> isn't supported yet; UI elements bind value (inputs, text areas, selects), checked, indeterminate and group, media properties on <video> and <audio>, and textContent, innerText and innerHTML on editable text elements.`);
  },
  // What <svelte:window>, <svelte:document> and <svelte:body> stand for, and what <svelte:head> content goes into.
  globalTarget(kind) {
    return kind === "head" ? head : globals.target(kind as GlobalKind);
  },
  // `css: 'injected'`: the rule data parsed when the component compiled (`injectStyles`), keyed by its scoping hash.
  addStyles(hash) {
    const data = injectedStyles(hash);
    if (data) setUIHostStyles(`svelte-injected:${hash}`, data);
    else warnOnce(`A component's injected CSS (${hash}) wasn't parsed when it compiled, and games have no CSS parser: compile it with the engine's compileSvelteUI, or use css: 'external'.`);
  },
  // `transition:`, `in:`, `out:` and `animate:` (`animation.ts`): keyframes on the UI animator, and geometry.
  // ADR 0430: inside an <svg>, a shape's keyframes (`draw`'s stroke dashes) are written into its SVG document each frame.
  animate: (node, keyframes, options) => {
    const svg = svgRootOf(node);
    if (!svg) return animateNode(node, keyframes, options);
    return animateSvgNode(svg._hosted, keyframes, options, (style) => {
      node._svgAnim = style;
      refreshSvg(svg);
    });
  },
  measure: (node) => measureNode(node, svgRootOf(node) ? svgComputedStyle(node) : undefined),
  // ADR 0429: `{@html}`: the string as new nodes (inline HTML parsed into runs inside a text element, block elements as panels).
  html: (_anchor, value) => htmlFragment(value),
  // Svelte's frames and clock (`timing.ts`): `svelte/motion`, `tick` transitions and Svelte's loop on engine frames.
  requestAnimationFrame: requestFrame,
  now: frameNow,
});

export default renderer;

// The nodes' Element methods go through Svelte's operations, as Svelte's own changes do.
useNodeHost({
  insert: (parent, node, anchor) => renderer.insert(parent, node, anchor),
  remove: (node) => renderer.remove(node),
  setAttribute: (el, name, value) => renderer.setAttribute(el, name, value),
  removeAttribute: (el, name) => renderer.removeAttribute(el, name),
  addEventListener: (el, type, handler, options) => renderer.addEventListener(el, type, handler, options),
  removeEventListener: (el, type, handler, options) => renderer.removeEventListener(el, type, handler, options as never),
  htmlFragment,
  setDefault,
  get document() {
    return globals.document;
  },
  bubbleOut: (event, types) => globals._continue(event, types),
});

// ADR 0429: the player edited an editable text: its nodes take the edit before its `input` listeners run.
onUIHostEdit((el) => {
  const node = hostedNodes.get(el);
  if (node) reconcileEdit(node);
});

// `t()` from "myco" follows the language inside components: a reactive read of Locale.epoch.
setLocaleTracker(createSubscriber((update) => onLocaleEpoch(update)));
