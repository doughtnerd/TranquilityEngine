/**
 * Building and dropping a node's hosted UI elements (ADR 0423): a subtree connected to a mounted view is built in its
 * tree (and styled once, by the caller), with what was set on it before (values, states, media properties, listeners);
 * a removed one is dropped, keeping what the player changed for when it's built again. An `<input>` whose `type`
 * changes is built again as its new control.
 */
import { SVG_CONTENT_TAGS, uiTagOfHtml, uiTagOfInput } from "../../../engine/ui/host/htmlTags";
import type { UIHostElement, UIHostTree } from "../../../engine/ui/host/UIHost";
import type { UITag } from "../../../engine/ui/document/types";
import { relayListenedEvents } from "./eventRelay";
import { DEFAULTED_TAGS, pushDefaults } from "./formDefaults";
import { hostAttributes, rewriteHostAttributes, sourceOf, writtenAttributes } from "./hostAttributes";
import { attachMediaRelay, dropMediaRelays, mediaOf } from "./media";
import { svgRootOf, UIRenderComment, UIRenderElement, UIRenderText, type UINode } from "./nodes";
import { hostedNodes } from "./page";
import { refreshSvg, svgChanged } from "./svg";
import { refreshText } from "./text";
import { holdsText, hostedBefore, hostedParent, isLeafKind, isMediaNode } from "./tree";
import { warnOnce } from "./warn";

/** Build `node` (and its subtree) in `tree`. Returns the top element built, to restyle once. */
export function materialize(node: UINode, tree: UIHostTree): UIHostElement | null {
  const parent = node._parent!;
  if (node instanceof UIRenderComment) return null;
  // ADR 0430: inside an <svg>, nodes are its SVG document, not UI elements.
  const svg = svgRootOf(node);
  if (svg) {
    refreshSvg(svg);
    return null;
  }
  // A media element's <source> and <track> children say what it plays; they aren't shown.
  if (isMediaNode(parent)) {
    rewriteHostAttributes(parent);
    return null;
  }
  if (node instanceof UIRenderElement && SVG_CONTENT_TAGS.has(node.localName.toLowerCase()) && !uiTagOfHtml(node.localName)) {
    warnOnce(`<${node.localName}> outside an <svg> isn't drawn; it renders as a Panel (a <div>).`);
  }
  // ADR 0429: text in a text element (or a run) is its content: its text, or a text piece beside inline children.
  if (node instanceof UIRenderText && holdsText(parent)) {
    refreshText(parent);
    return null;
  }
  const hp = hostedParent(parent);
  if (hp === undefined) return null;
  // Text in a control isn't an element: a text area's is its default value (`textAreaContentChanged`), and the rest is
  // HTML's fallback content (`<progress>60%</progress>`), which a browser doesn't show either.
  if (node instanceof UIRenderText && parent instanceof UIRenderElement && isLeafKind(parent)) return null;
  if (node instanceof UIRenderText) {
    if (!node.data.trim()) return null;
    const label = tree.create("#text", "Text", hp, hostedBefore(node), new Map(), { synthetic: true });
    node._hosted = label;
    tree.setText(label, node.data); // ADR 0432: white space is the UI core's (by the text's `white-space`)
    return label;
  }
  if (parent instanceof UIRenderElement && isLeafKind(parent)) {
    warnOnce(`<${node.localName}> inside <${parent.localName}> isn't shown: a <${parent.localName}> has no children.`);
    return null;
  }
  // Its own kind, inside a text too (ADR 0429: a phrasing element there is an inline run of it; ADR 0432: any other
  // element, an atomic inline box laid out on the text's lines, as `display: inline-block`).
  const made = tree.create(node.localName, node._uiTag, hp, hostedBefore(node), hostAttributes(node), { source: sourceOf(node), written: writtenAttributes(node) });
  node._hosted = made;
  node._dispatchers = new Map();
  hostedNodes.set(made, node);
  relayListenedEvents(node);
  if (node._pendingValue !== null) {
    made.value = node._pendingValue;
    node._pendingValue = null;
  }
  if (node.localName === "input" && node._uiTag === "Button") inputButtonLabel(node);
  if (node._uiTag === "Svg") {
    refreshSvg(node);
    // Listeners on its shapes are heard through it (`svgShapeAt` retargets).
    const listen = (n: UINode) => {
      if (!(n instanceof UIRenderElement)) return;
      relayListenedEvents(n, node);
      n._children.forEach(listen);
    };
    node._children.forEach(listen);
    return made;
  }
  if (isMediaNode(node)) {
    const m = mediaOf(node);
    if (m) {
      for (const [k, v] of node._pendingMedia) {
        if (k === "paused") void (v ? m.pause() : m.play());
        else if (k === "currentTime") m.currentTime = Number(v);
        else (m as unknown as Record<string, unknown>)[k] = v;
      }
      node._pendingMedia.clear();
      for (const type of node._listeners.keys()) attachMediaRelay(node, type);
    }
    return made;
  }
  const text = holdsText(node);
  for (const c of node._children) if (!(text && c instanceof UIRenderText)) materialize(c, tree);
  if (text) refreshText(node);
  // ADR 0428: state a binding or script set before the element was made.
  const pending = node._pendingState;
  node._pendingState = {};
  for (const k of ["checked", "indeterminate", "selected"] as const) if (pending[k] !== undefined) node._writeState(k, pending[k]!);
  if (DEFAULTED_TAGS.has(node._uiTag)) pushDefaults(node);
  return made;
}

/** Forget the hosted elements of a subtree (its elements were removed with their parent's). */
export function forget(node: UINode): void {
  if (node instanceof UIRenderElement) {
    // What the player changed stays with the node, for when it's made again (ADR 0428: a control's value and state too).
    if (node._hosted && (node._uiTag === "InputField" || node._uiTag === "TextArea" || node._uiTag === "Slider" || node._uiTag === "Select")) node._pendingValue = node._hosted.value;
    if (node._hosted && (node._uiTag === "Toggle" || node._uiTag === "Radio")) node._pendingState = { checked: node.checked, indeterminate: node.indeterminate };
    if (node._mediaRelays.size) dropMediaRelays(node);
    node._hosted = null;
    node._dispatchers = new Map();
    node._children.forEach(forget);
  } else if (node instanceof UIRenderText) node._hosted = null;
}

export function dematerialize(node: UINode, tree: UIHostTree | null): void {
  if ((node instanceof UIRenderElement || node instanceof UIRenderText) && node._hosted && tree) tree.remove(node._hosted);
  forget(node);
}

/**
 * A removed `<video>` or `<audio>` keeps no listeners, as Svelte's DOM runtime removes them from media elements (which
 * can still fire after they're removed); other removed elements keep theirs, as on the web.
 */
export function dropMediaListeners(node: UINode): void {
  if (!(node instanceof UIRenderElement)) return;
  if (node.localName === "video" || node.localName === "audio") node._listeners.clear();
  node._children.forEach(dropMediaListeners);
}

/** ADR 0430: an attribute changed: an <svg>'s document, or a media element's <source>. */
export function attributeChanged(el: UIRenderElement): void {
  svgChanged(el);
  if (el.localName === "input" && el._uiTag === "Button") inputButtonLabel(el);
  const p = el._parent;
  if (isMediaNode(p) && el.localName.toLowerCase() === "source") rewriteHostAttributes(p);
}

/** HTML's label of an `<input type="submit|reset|button">`: its `value`, else "Submit" or "Reset" (a button input has none). */
export function inputButtonLabel(el: UIRenderElement): void {
  const made = el._hosted;
  if (!made) return;
  const type = String(el.getAttribute("type")).toLowerCase();
  const text = el.getAttribute("value") ?? (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
  let label = made.children.find((c) => c.synthetic) ?? null;
  if (!text) {
    if (label) made.tree.remove(label);
    return;
  }
  label ??= made.tree.create("#text", "Text", made, null, new Map(), { synthetic: true });
  made.tree.setText(label, text);
}

/** ADR 0428: an `<input>`'s `type` changed what it is (a checkbox made a text field…): it's made again as that, in place. */
export function retag(el: UIRenderElement): void {
  if (el.localName !== "input") return;
  const { tag, known } = uiTagOfInput(el.getAttribute("type"));
  if (!known) warnOnce(`<input type="${el.getAttribute("type")}"> isn't a control the UI has; it's a text field.`);
  if (tag === el._uiTag) return;
  // HTML keeps a field's value when its type changes between text-like types and range (a slider clamps it).
  const valued = (t: UITag) => t === "InputField" || t === "Slider";
  const keep = valued(el._uiTag) && valued(tag) ? el.value : null;
  el._uiTag = tag;
  const tree = el._hosted ? el._hosted.tree : null;
  if (!tree) return;
  dematerialize(el, tree);
  el._pendingValue = keep;
  el._pendingState = {};
  const made = materialize(el, tree);
  if (made) tree.restyle(made);
}
