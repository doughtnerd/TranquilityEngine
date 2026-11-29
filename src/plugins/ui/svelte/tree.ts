/**
 * Where a Svelte renderer node sits (ADR 0423, 0429, 0432): its kind as the tree sees it (text element, run, leaf,
 * media), the hosted element its children attach to and the hosted sibling it goes before, and taking it out of its
 * parent.
 */
import type { UIHostElement } from "../../../engine/ui/host/UIHost";
import { LEAF_TAGS } from "./htmlRules";
import { UIRenderElement, UIRenderText, type UINode, type UIParent } from "./nodes";

/** A text element (`<p>`, `<span>`…), or a run inside one. */
const isTextKind = (n: unknown): n is UIRenderElement => n instanceof UIRenderElement && n._uiTag === "Text";

/** An element whose UI element has no children (`LEAF_TAGS`). */
export const isLeafKind = (n: UIRenderElement) => LEAF_TAGS.has(n._uiTag);
/** A `<video>` or `<audio>`. */
export const isMediaNode = (n: unknown): n is UIRenderElement & { readonly _uiTag: "Video" | "Audio" } => n instanceof UIRenderElement && (n._uiTag === "Video" || n._uiTag === "Audio");

/**
 * ADR 0429: an inline run: a node whose parent is a text element or a text run (below the mount). ADR 0432: inside an
 * atomic inline box (a button, a control, a panel in a text) a node is that box's content again, not a run.
 */
export function isRun(node: UINode): boolean {
  const p = node._parent;
  return isTextKind(p) && !p._tree;
}

/** ADR 0429: an element whose content is text and runs: a text element or a text run. */
export function holdsText(n: UINode | UIParent | null): n is UIRenderElement {
  return isTextKind(n) && !n._tree;
}

/** The hosted element `parent`'s children attach to (null: the canvas, for the mount container); undefined: children aren't built there. */
export function hostedParent(parent: UIParent): UIHostElement | null | undefined {
  if (!(parent instanceof UIRenderElement)) return undefined;
  if (parent._tree) return null;
  return parent._hosted ?? undefined;
}

/** The next hosted sibling after `node`: what its element goes before (null: last). */
export function hostedBefore(node: UINode): UIHostElement | null {
  const siblings = node._parent!._children;
  for (let i = siblings.indexOf(node) + 1; i < siblings.length; i++) {
    const s = siblings[i];
    if ((s instanceof UIRenderElement || s instanceof UIRenderText) && s._hosted) return s._hosted;
  }
  return null;
}

/** Take `node` out of its parent's children (its hosted element stays: the caller drops or moves it). */
export function detach(node: UINode): void {
  const p = node._parent;
  if (!p) return;
  const i = p._children.indexOf(node);
  if (i >= 0) p._children.splice(i, 1);
  node._parent = null;
}
