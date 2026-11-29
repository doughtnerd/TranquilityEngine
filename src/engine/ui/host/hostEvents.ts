/**
 * Hosted elements' events (ADR 0423, 0426, 0519): the DOM-named event a handler gets, its propagation through an
 * element's ancestors, the frame's interaction records as the DOM events they are, and the hooks a renderer listens
 * with (events that bubble out of a tree, a player's text edit, each frame).
 */
import type { World } from "../../core/World";
import { UIInputField, UIText } from "../components";
import { uiInteractions } from "../interactions";
import type { UIAnimationEvent } from "../animation/UIAnimator";
import { propagate, runUIListeners, uiEventBubbles, uiEventCancelable, UIEventBase, type UIEventRecord } from "../events";
import type { UIHostElement } from "./hostElement";
import type { UIHostTree } from "./hostTree";

export type UIHostEventType =
  | "click" | "input" | "change" | "submit" | "focus" | "blur" | "pointerenter" | "pointerleave"
  | "transitionend" | "animationstart" | "animationiteration" | "animationend"
  // ADR 0426: the DOM's pointer, keyboard, focus and drag events; ADR 0427: scrolling.
  | "dblclick" | "contextmenu" | "pointerdown" | "pointerup" | "pointermove" | "pointerover" | "pointerout" | "pointercancel"
  | "wheel" | "keydown" | "keyup" | "focusin" | "focusout" | "scroll" | "scrollend"
  | "dragstart" | "drag" | "dragenter" | "dragover" | "dragleave" | "drop" | "dragend"
  // ADR 0428: a form's reset.
  | "reset";

/**
 * A UI event on a hosted element (ADR 0423): what an `onclick`, `oninput`… handler gets. ADR 0426: the DOM's
 * propagation and cancellation members and pointer, wheel and keyboard fields (`UIEventBase`).
 */
export class UIHostEvent extends UIEventBase {
  declare readonly type: UIHostEventType;
  /** What the handler is listening on; a renderer sets it to its own node (as the DOM's `currentTarget`). */
  currentTarget: unknown;
  /** The element the event happened on; a renderer sets it to its own node (as the DOM's `target`). */
  target: unknown;
  /** The other element of pointer over/out/enter/leave, focus changes and drag enter/leave: a hosted element (a renderer sets its node), or null. */
  relatedTarget: unknown;
  /** `transitionend` (ADR 0422 wave 4): the property whose transition finished (kebab-case); "" otherwise. */
  readonly propertyName: string;
  /** Animation events: the animation's name; "" otherwise. */
  readonly animationName: string;
  /** Transition and animation events: seconds it had run, its delay not counted; 0 otherwise. */
  readonly elapsedTime: number;

  constructor(
    type: UIHostEventType,
    /** The hosted element the event happened on. */
    readonly element: UIHostElement,
    /** A transition or animation event's details. */
    detail?: Pick<UIAnimationEvent, "propertyName" | "animationName" | "elapsedTime">,
    /** ADR 0426: the record it comes from (pointer and key data; `preventDefault` cancels its default action). */
    record: UIEventRecord | null = null,
    /** The hosted element of `relatedTarget`. */
    related: UIHostElement | null = null,
  ) {
    super(type, record, { bubbles: uiEventBubbles(type), cancelable: uiEventCancelable(type), on: element._comp });
    this.currentTarget = element;
    this.target = element;
    this.relatedTarget = related;
    this.propertyName = detail?.propertyName ?? "";
    this.animationName = detail?.animationName ?? "";
    this.elapsedTime = detail?.elapsedTime ?? 0;
  }

  /** An input field's text (null for other elements). */
  get value(): string | null {
    return this.element.value;
  }
}

export type UIHostListener = (event: UIHostEvent) => void;

// --- Renderer hooks -------------------------------------------------------------------------------

const bubbleOutHooks = new Set<(event: UIHostEvent, tree: UIHostTree) => void>();
const editHooks = new Set<(el: UIHostElement) => void>();
const frameHooks = new Set<(world: World) => void>();

/**
 * ADR 0426: call `hook` after every event dispatched in a hosted tree, with the tree. A renderer carries on the ones that
 * bubble and weren't stopped past its view's root (Svelte's `<svelte:body>`, `<svelte:document>`, `<svelte:window>`),
 * and notes the types its UI dispatched. Returns a function that stops it.
 */
export function onUIHostBubbleOut(hook: (event: UIHostEvent, tree: UIHostTree) => void): () => void {
  bubbleOutHooks.add(hook);
  return () => bubbleOutHooks.delete(hook);
}

/**
 * ADR 0429: call `hook` with an editable text element the player edited (the UI core wrote the edit into its runs'
 * components), right before its `input` event is dispatched: a renderer brings its own nodes up to date there, so the
 * event's listeners (`bind:textContent`) read the edited text. Returns a function that stops it.
 */
export function onUIHostEdit(hook: (el: UIHostElement) => void): () => void {
  editHooks.add(hook);
  return () => editHooks.delete(hook);
}

/**
 * Run `hook(world)` each frame in every World that has a hosted tree in play (not in the editor's edit mode), right
 * after the frame's UI events: a renderer delivers its global events there (`<svelte:window>` keys, `resize`).
 * Returns a function that stops it.
 */
export function onUIHostFrame(hook: (world: World) => void): () => void {
  frameHooks.add(hook);
  return () => frameHooks.delete(hook);
}

/** Whether a renderer listens each frame (`onUIHostFrame`). */
export function hasFrameHooks(): boolean {
  return frameHooks.size > 0;
}

/** Run the renderers' frame hooks in `world`. */
export function runFrameHooks(world: World): void {
  for (const hook of [...frameHooks]) {
    try {
      hook(world);
    } catch (err) {
      console.error("[myco] a UI host frame hook threw:", err);
    }
  }
}

// --- Dispatch -------------------------------------------------------------------------------------

/**
 * Dispatch `event` now through `el`'s ancestors in its tree, in capture, target and bubble phases (ADR 0426); then the
 * bubble-out hooks hear it (they carry on one that bubbled out of the canvas unstopped).
 */
export function propagateHostEvent(event: UIHostEvent, el: UIHostElement): void {
  const path: UIHostElement[] = [];
  for (let at: UIHostElement | null = el; at; at = at._parent) path.push(at);
  propagate(event, path, (at, phase) => {
    const list = at._listeners.get(event.type);
    if (!list?.length) return;
    runUIListeners(list, phase, event, (fn) => {
      try {
        fn(event);
      } catch (err) {
        console.error(`[myco] a UI "${event.type}" handler on <${at.tag}> threw:`, err);
      }
    });
  });
  for (const hook of [...bubbleOutHooks]) hook(event, el.tree);
}

/** A label the renderer made (a text node's) stands for the element it's in: events are that element's. */
export function eventElementOf(el: UIHostElement | null): UIHostElement | null {
  while (el?.synthetic && el._parent) el = el._parent;
  return el;
}

/**
 * ADR 0426: one of the frame's records on `el` (an element of a tree in play), as the DOM events it is: a field's
 * change is `input` (and `change` once committed, by Enter or focus leaving), focus `focus` then `focusin`, a blur
 * `blur` then `focusout`; the rest under their own names. A button's `hover` is left to `pointerenter`. `related` is the
 * hosted element of the record's related component.
 */
export function dispatchHostRecord(world: World, r: UIEventRecord, el: UIHostElement, related: UIHostElement | null): void {
  const types: UIHostEventType[] = [];
  const field = el._comp instanceof UIInputField ? el._comp : null;
  switch (r.type) {
    case "hover":
    case "cancel":
      return;
    case "change":
      // A field's typing is `input`, and `change` once committed; another control's change (ADR 0428) is itself.
      if (!field) {
        types.push("change");
        break;
      }
      el._edited = true;
      types.push("input");
      break;
    case "submit":
      if (!field) {
        types.push("submit"); // ADR 0428: a form's
        break;
      }
      if (!uiInteractions(world).happened(field, "submit")) return; // its Enter was prevented
      // As on the web, `change` fires when an edit is committed: Enter, or focus leaving the field.
      if (el._edited) types.push("change");
      el._edited = false;
      types.push("submit");
      break;
    case "blur":
      if (field && el._edited) types.push("change");
      el._edited = false;
      types.push("blur", "focusout");
      break;
    case "focus":
      types.push("focus", "focusin");
      break;
    default:
      types.push(r.type as UIHostEventType);
  }
  // ADR 0429: an editable text's edit: the renderer brings its nodes up to date before anyone hears `input`.
  if (r.type === "input" && el._comp instanceof UIText) for (const hook of [...editHooks]) hook(el);
  for (const type of types) {
    if (!el._alive) return;
    propagateHostEvent(new UIHostEvent(type, el, undefined, type === r.type ? r : null, related), el);
  }
}
