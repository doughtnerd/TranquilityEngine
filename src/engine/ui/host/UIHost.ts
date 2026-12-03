/**
 * The UI core's external tree host (ADR 0423): ordinary UI elements that another library (the UI
 * plugin's Svelte renderer) creates, changes, moves and removes, styled by the cascade. Internal to the UI
 * plugin, not game API. Since ADR 0423 wave D retired UI documents, it's the only maker of UI elements.
 *
 * - A `UIHostTree` owns a canvas node under a parent node (a `UIView`'s), and every element made in it
 *   is a node with one UI component under that canvas: the node tree is the UI tree, so the UI core lays it
 *   out, draws it and routes the pointer to it.
 * - Elements are HTML-like: a tag as written (`div`, `button`), attributes (component fields in
 *   kebab-case, ADR 0077), `id`, classes and an inline `style`, matched by the stylesheets every hosted
 *   tree in the process shares (`setUIHostStyles`: Svelte's scoped rules match only their component's
 *   elements through its hash class, and `:global` rules reach every view, as global CSS reaches a page).
 * - A new subtree is styled when it's made (`restyle`); attribute, class and pseudo-class changes are
 *   restyled in the late sync of the frame they happen in, after the flush hooks (`onFlush`) ran, so a
 *   change a click handler queued in a microtask shows in the frame of the click.
 * - Events come from the UI core's interaction log (ADR 0309) with DOM names (`click`, `input`,
 *   `change`, `submit`, `focus`, `blur`, `pointerenter`, `pointerleave`…), dispatched once a frame
 *   (`engine.UIEventDispatch`): right after UI input routing, before behaviors' `update`. ADR 0426: they travel
 *   through the element's ancestors in capture, target and bubble phases; one that bubbles out of the tree's canvas
 *   unstopped goes on to the renderer (`onUIHostBubbleOut`: Svelte's body, document and window).
 * - The editor finds the hosted element of a picked component with `uiHostElementOf`, with the template
 *   location it was made from (`source`), and follows changes with `onUIHostChanged`.
 * - Geometry and played keyframes (ADR 0423, for Svelte's transitions and `animate:`): reading an element's box
 *   (`layoutNow`, then `bounds`) lays the UI out first when something changed, as reading layout does in the DOM;
 *   `computedStyle` gives its values as CSS text; `animate` plays keyframes on the UI animator (ADR 0422 wave 4).
 *
 * - Node references written by element id (`nav-up="play"`, `first-selected`, ADR 0340) are resolved in the tree.
 *
 * UI components are made only here (ADR 0421, amended by 0423).
 *
 * ADR 0519: this module is the host's interface and its frame wiring; the parts beside it each own one job —
 * `hostCascade` (loading the cascade, selector lists), `hostStyles` (the shared stylesheets), `hostEvents` (events,
 * propagation, renderer hooks), `hostRegistry` (live trees, elements by component, change listeners, layout reads),
 * `hostElement` (the element), `hostTree` (the tree's operations and late sync), `hostStyler` (restyling and generated
 * content), `hostReferences` (id references), `hostMarkup` (attributes as content and markup), `hostPseudoElements`,
 * `hostComputedStyle`, `hostValues`, `hostWarnings` and `hostUpdateRate` (ADR 0667: a tree's frame work capped to a rate,
 * `capUIHostUpdates`; input to one of its elements updates it at once).
 */
import { defineBuiltinSystem, SimulationSystemGroup, UISystemGroup } from "../../core/systems";
import { addUIEventFrontEnd, dispatchUIEvents } from "../events";
import { dispatchHostRecord, eventElementOf, hasFrameHooks, runFrameHooks } from "./hostEvents";
import { treesOf, uiHostElementOf } from "./hostRegistry";
import { beginUIHostUpdate, requestUIHostUpdate, uiHostUpdating } from "./hostUpdateRate";

export { loadUIHostSupport, matchesUISelector } from "./hostCascade";
export { setUIHostStyles } from "./hostStyles";
export { UIHostEvent, onUIHostBubbleOut, onUIHostEdit, onUIHostFrame, type UIHostEventType, type UIHostListener } from "./hostEvents";
export { UIHostElement, type UIHostSource } from "./hostElement";
export { uiHostElementOf, onUIHostChanged, uiHostViewport, uiHostCanvas, uiHostFocused } from "./hostRegistry";
export { UIHostTree } from "./hostTree";
export { capUIHostUpdates } from "./hostUpdateRate";

// ADR 0426: the frame's event records on hosted elements go to their tree.
addUIEventFrontEnd((r) => {
  const own = r.target ? uiHostElementOf(r.target) : null;
  if (!own) return false;
  requestUIHostUpdate(own.tree); // ADR 0667: input updates a capped tree at once
  // A label the renderer made for a text node isn't an element of the component: its events are its parent's (as a text node's are).
  if (own.synthetic && (r.type === "pointerenter" || r.type === "pointerleave")) return true; // its parent has its own
  const el = eventElementOf(own)!;
  const related = eventElementOf(r.data.related ? uiHostElementOf(r.data.related) : null);
  if ((r.type === "pointerover" || r.type === "pointerout") && related === el) return true; // between a label and its parent
  if (el.tree._inPlay()) dispatchHostRecord(el.tree.world, r, el, related);
  return true;
});

// Right after UI input routing (which runs as the frame begins) and before behaviors' update: every UI event record of
// the frame, in order (ADR 0309, 0426), each to the front end that owns its target (a hosted element's tree).
defineBuiltinSystem({ name: "engine.UIEventDispatch", group: SimulationSystemGroup, after: ["engine.Lobby", "engine.PredictionSmooth"], before: ["engine.InputFrame", "engine.UpdateScripts"], onUpdate: ({ world: w }) => dispatchUIEvents(w) });
// Then the trees' own events (transition and animation events), before behaviors' update.
defineBuiltinSystem({ name: "engine.UIHostEvents", group: SimulationSystemGroup, after: ["engine.Lobby", "engine.PredictionSmooth", "engine.UIEventDispatch"], before: ["engine.UpdateScripts"], onUpdate: ({ world: w }) => treesOf(w).forEach((t) => t._collectEvents()) });
// Then the renderers' per-frame hooks (global events), before behaviors' update.
defineBuiltinSystem({
  name: "engine.UIHostFrame",
  group: SimulationSystemGroup,
  after: ["engine.UIHostEvents"],
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world: w }) => {
    if (!hasFrameHooks() || !treesOf(w).some((t) => !w.inEditMode(t.root._node.entity))) return;
    runFrameHooks(w);
  },
});
// After behaviors' lateUpdate and before the UI sync: renderers flush the updates their handlers queued (Svelte's microtasks).
// ADR 0667: a tree capped to an update rate does this and its late sync only on its update frames.
defineBuiltinSystem({ name: "engine.UIHostFlush", group: UISystemGroup, onUpdate: ({ world: w }) => treesOf(w).forEach((t) => beginUIHostUpdate(t) && t._flush()) });
// Then restyles, so the flushed changes show this frame.
defineBuiltinSystem({ name: "engine.UIHostSync", group: UISystemGroup, after: ["engine.UIHostFlush"], onUpdate: ({ world: w }) => treesOf(w).forEach((t) => uiHostUpdating(t) && t._lateSync()) });
