/**
 * UI events reaching a node's listeners (ADR 0426, 0430): a node's hosted element relays each UI event type it's
 * listened for to the node's listeners in capture, target and bubble phases, `target` and `relatedTarget` as nodes; on
 * an `<svg>`, a pointer event goes on to the shape under it, through the shapes' groups.
 */
import { UIHostElement, type UIHostEvent, type UIHostEventType } from "../../../engine/ui/host/UIHost";
import { DOM_TYPES_OF, POSITIONED, runListeners, uiEventOf } from "./domEvents";
import type { UIRenderElement } from "./nodes";
import { hostedNodes } from "./page";
import { svgPathBetween, svgShapeAt } from "./svg";

/** ADR 0430: the shape an event on an <svg> is under (or null), found once per event. */
const svgTargets = new WeakMap<UIHostEvent, UIRenderElement | null>();

/**
 * ADR 0426: relay a UI event type from `el`'s hosted element to its listeners, each phase: a capture listener on the
 * host runs the node's capture listeners (while capturing, and first at the target), a bubble one its others. The
 * event's `target` and `relatedTarget` become nodes. Nothing before `el` is hosted (`materialize` relays then).
 */
export function attachDispatcher(el: UIRenderElement, type: UIHostEventType): void {
  if (!el._hosted || el._dispatchers.has(type)) return;
  const make = (phase: 1 | 3) => (e: UIHostEvent) => {
    e.currentTarget = el;
    if (e.relatedTarget instanceof UIHostElement) e.relatedTarget = hostedNodes.get(e.relatedTarget) ?? null;
    // ADR 0430: on an <svg>, a pointer event goes on to the shape under it, through the shapes' groups; its target is
    // that shape for every element it passes (Svelte's delegated handlers read the path from the target).
    const hostedTarget = hostedNodes.get(e.element) ?? el;
    if (!svgTargets.has(e)) svgTargets.set(e, hostedTarget._uiTag === "Svg" && POSITIONED.has(type) ? svgShapeAt(hostedTarget, e.offsetX, e.offsetY) : null);
    const found = svgTargets.get(e) ?? null;
    e.target = found ?? hostedTarget;
    const shape = el === hostedTarget ? found : null;
    const run = (n: UIRenderElement, p: 1 | 2 | 3) => {
      for (const dom of DOM_TYPES_OF.get(type) ?? []) {
        runListeners(n, dom, e, p);
        if (e._stoppedNow) break;
      }
    };
    if (!shape) return run(el, phase);
    const between = svgPathBetween(el, shape);
    if (phase === 1) {
      run(el, 1);
      for (const n of between) if (!e._stopped) run(n, 1);
    } else {
      if (!e._stopped) run(shape, 2);
      for (let i = between.length - 1; i >= 0 && !e._stopped; i--) if (e.bubbles) run(between[i], 3);
      if (!e._stopped && e.bubbles) run(el, 3);
    }
    e.currentTarget = el;
  };
  const pair: [(e: UIHostEvent) => void, (e: UIHostEvent) => void] = [make(1), make(3)];
  el._dispatchers.set(type, pair);
  el._hosted.on(type, pair[0], { capture: true });
  el._hosted.on(type, pair[1]);
}

/** Relay every UI event type `node` listens for, from `from`'s hosted element (itself, or the `<svg>` a shape is heard through). */
export function relayListenedEvents(node: UIRenderElement, from: UIRenderElement = node): void {
  for (const type of node._listeners.keys()) {
    const ui = uiEventOf(type);
    if (ui) attachDispatcher(from, ui);
  }
}
