/**
 * The page around the Svelte renderer's views (ADR 0423, 0426): `<svelte:window>`, `<svelte:document>` and
 * `<svelte:body>` (`globalTargets.ts`), the head node `<svelte:head>` content goes into, the trees views are mounted
 * on, and which node each hosted element is. UI events bubbling out of a view's canvas go on through the page.
 */
import { onUIHostBubbleOut, type UIHostElement, type UIHostTree } from "../../../engine/ui/host/UIHost";
import { DOM_TYPES_OF } from "./domEvents";
import { UIGlobals, UIGlobalTarget } from "./globalTargets";
import { UIRenderElement } from "./nodes";

/** Whether a node the runtime hands the renderer is a global target (`globalTarget`), not an element. */
export function isGlobal(node: unknown): node is UIGlobalTarget {
  return node instanceof UIGlobalTarget;
}

/** The renderer node of each hosted element (for `document.activeElement`). */
export const hostedNodes = new WeakMap<UIHostElement, UIRenderElement>();
/** What `<svelte:head>` content goes into: never shown (only `<title>` means something, through `document.title`). */
export const head = new UIRenderElement("head");
/** `<svelte:window>`, `<svelte:document>` and `<svelte:body>`. */
export const globals = new UIGlobals(head, (el) => hostedNodes.get(el) ?? null);

/** Trees a view is mounted on. */
export const mountedTrees = new WeakSet<UIHostTree>();

// ADR 0426: UI events that bubble out of a view's canvas go on through <svelte:body>, <svelte:document> and <svelte:window>
// (and the types the UI dispatched aren't fed to them again from the devices that frame).
onUIHostBubbleOut((e, tree) => {
  if (!mountedTrees.has(tree)) return;
  globals._continue(e, DOM_TYPES_OF.get(e.type) ?? [e.type]);
});
