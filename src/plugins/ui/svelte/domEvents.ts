/**
 * DOM events on the Svelte renderer's nodes (ADR 0309, 0426): which DOM event types are which UI event, the types an
 * `<svg>` retargets to its shapes, and running a node's listeners for one propagation phase.
 */
import type { UIHostEventType } from "../../../engine/ui/host/UIHost";
import { runUIListeners } from "../../../engine/ui/events";
import type { UIRenderElement } from "./nodes";
import { warnOnce } from "./warn";

/** The UI event each DOM event type is (`mouseenter` is `pointerenter`). */
const EVENTS: Readonly<Record<string, UIHostEventType>> = {
  click: "click",
  input: "input",
  change: "change",
  submit: "submit",
  focus: "focus",
  blur: "blur",
  pointerenter: "pointerenter",
  pointerleave: "pointerleave",
  mouseenter: "pointerenter",
  mouseleave: "pointerleave",
  // ADR 0426: the pointer (with the mouse names browsers also fire), keys, focus moving, drags; ADR 0427: scrolling.
  pointerdown: "pointerdown",
  pointerup: "pointerup",
  pointermove: "pointermove",
  pointerover: "pointerover",
  pointerout: "pointerout",
  pointercancel: "pointercancel",
  mousedown: "pointerdown",
  mouseup: "pointerup",
  mousemove: "pointermove",
  mouseover: "pointerover",
  mouseout: "pointerout",
  dblclick: "dblclick",
  contextmenu: "contextmenu",
  wheel: "wheel",
  keydown: "keydown",
  keyup: "keyup",
  focusin: "focusin",
  focusout: "focusout",
  scroll: "scroll",
  scrollend: "scrollend",
  dragstart: "dragstart",
  drag: "drag",
  dragenter: "dragenter",
  dragover: "dragover",
  dragleave: "dragleave",
  drop: "drop",
  dragend: "dragend",
  // ADR 0428: a form's reset.
  reset: "reset",
  // ADR 0422 wave 4: stylesheet animation events, the frame after they happen.
  transitionend: "transitionend",
  animationstart: "animationstart",
  animationiteration: "animationiteration",
  animationend: "animationend",
};

/**
 * The UI event a DOM event type is, or undefined for a type no UI element has (a custom event an action dispatches).
 * Only the table's own names: `constructor` or `toString` is a custom type like any other.
 */
export function uiEventOf(type: string): UIHostEventType | undefined {
  return Object.hasOwn(EVENTS, type) ? EVENTS[type] : undefined;
}

/** A listener, called with the node as `this`. */
export type Handler = (this: unknown, e: unknown) => void;

/** What propagation reads of an event (a `UIHostEvent`, or an event object a script made). */
export type Propagating = { type: string; bubbles?: boolean; eventPhase?: number; _stopped?: boolean; _stoppedNow?: boolean; _passive?: boolean; target?: unknown; currentTarget?: unknown };

/**
 * Set an event's propagation field (`target`, `currentTarget`, `eventPhase`) as dispatch does: assigned on a plain or
 * engine event, defined on the instance for a DOM `Event` a script made (`new Event("blur")`), whose are read-only.
 */
export function setEventField(event: object, key: "target" | "currentTarget" | "eventPhase", value: unknown): void {
  const e = event as Record<string, unknown>;
  try {
    e[key] = value;
  } catch {
    // read-only: defined below
  }
  if (e[key] === value) return;
  try {
    Object.defineProperty(event, key, { configurable: true, enumerable: true, get: () => value });
  } catch {
    // a frozen event keeps its own
  }
}

/**
 * ADR 0426: run `type`'s listeners on `el` for a phase (1 capture, 2 target, 3 bubble), `this` being the node. A
 * listener added with `once` is removed first; `stopImmediatePropagation` ends the run.
 */
export function runListeners(el: UIRenderElement, type: string, event: Propagating, phase: 1 | 2 | 3): void {
  const list = el._listeners.get(type);
  if (!list?.length) return;
  setEventField(event, "currentTarget", el);
  runUIListeners(list, phase, event, (h) => h.call(el, event));
}

/** UI events with a pointer position (the ones an <svg> retargets to its shapes). */
export const POSITIONED: ReadonlySet<string> = new Set(["click", "dblclick", "contextmenu", "pointerdown", "pointerup", "pointermove", "pointerover", "pointerout", "pointercancel", "wheel", "dragstart", "drag", "dragenter", "dragover", "dragleave", "drop", "dragend"]);

/** The DOM event types each UI event is delivered as (`pointerenter` also as `mouseenter`). */
export const DOM_TYPES_OF = new Map<UIHostEventType, string[]>();
for (const [dom, ui] of Object.entries(EVENTS)) DOM_TYPES_OF.set(ui, [...(DOM_TYPES_OF.get(ui) ?? []), dom]);

/** DOM events UI elements don't have (ADR 0426's set covers the pointer as pointer and mouse events, not touch events). */
const NOT_YET = new Set(["keypress", "touchstart", "touchmove", "touchend", "touchcancel", "auxclick", "beforeinput", "compositionstart", "compositionend"]);
/** Warn (once per type) about a DOM event no UI element has; other types are custom events an action dispatches. */
export function warnIfNotYet(type: string): void {
  if (NOT_YET.has(type)) warnOnce(`on${type} doesn't happen on UI elements; touches arrive as pointer events (onpointerdown, onpointermove, onpointerup), and keys as onkeydown and onkeyup.`);
}
