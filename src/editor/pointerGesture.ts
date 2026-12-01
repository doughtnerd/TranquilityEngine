// Following one pointer from a press to its end (ADR 0603): the window listeners every editor drag needs, and the
// one list of ways a drag ends. A drag ends when its pointer is released, when Escape is pressed (where the caller
// lets it), when the browser cancels the pointer, or when the window loses focus (a release outside a window that
// lost focus may never arrive, so without this a drag would stay open, following a pointer whose button is up).
// What each ending does is the caller's: ADR 0231's rule for gestures that are one undo step is that only Escape
// reverts; a release, a cancelled pointer and a lost focus keep what was done.
//
// Used by the editor's press-and-drag (`pointerDrag.ts`, ADR 0455), the scene view's UI handles (`uiHandles.ts`) and
// its selection box (`viewportSelection.ts`), and the graph canvas's group, note and box drags (`graph/canvas.tsx`,
// ADR 0645). Plugins reach it through the editor SDK as `followPress` (ADR 0636): the
// tile shape editor's drags, the blend-space editor's points, the particle graph's block drags and gestures.
import { eventWindow } from "./windows/dom";

/** How a followed pointer's gesture ended. */
export type PointerGestureEnd = "release" | "escape" | "pointercancel" | "blur";

export interface PointerGestureHandlers {
  /** The followed pointer moved. */
  move(e: PointerEvent): void;
  /** The gesture ended (every listener is already gone); `e` is the release for `"release"`. */
  end(how: PointerGestureEnd, e?: PointerEvent): void;
  /** Whether Escape ends the gesture now (absent: always). When it does, the key goes no further. */
  escapes?(): boolean;
}

export interface PointerGestureOptions {
  /** Listen for the pointer's events in the capture phase, before the page's own listeners (default false). */
  readonly capture?: boolean;
}

/** Escape is always caught before the panels see it. An options object, not `true`: Node's EventTarget (headless tests) doesn't remove a listener by a bare boolean. */
const CAPTURE: EventListenerOptions = { capture: true };
const BUBBLE: EventListenerOptions = { capture: false };

/**
 * Follow pointer `pointerId` (events of other pointers are ignored) on `win`, the window the press was in, until its
 * gesture ends. Returns a function that stops following without calling `end` (a drag torn down from outside).
 */
export function followPointer(win: EventTarget, pointerId: number | undefined, handlers: PointerGestureHandlers, options: PointerGestureOptions = {}): () => void {
  const phase = options.capture ? CAPTURE : BUBBLE;
  const ours = (e: Event) => (e as PointerEvent).pointerId === pointerId;
  let following = true;
  const stop = () => {
    if (!following) return false;
    following = false;
    win.removeEventListener("pointermove", move, phase);
    win.removeEventListener("pointerup", up, phase);
    win.removeEventListener("pointercancel", cancel, phase);
    win.removeEventListener("keydown", escape, CAPTURE);
    win.removeEventListener("blur", blur, BUBBLE);
    return true;
  };
  const finish = (how: PointerGestureEnd, e?: PointerEvent) => {
    if (stop()) handlers.end(how, e);
  };
  const move = (e: Event) => {
    if (ours(e)) handlers.move(e as PointerEvent);
  };
  const up = (e: Event) => {
    if (ours(e)) finish("release", e as PointerEvent);
  };
  const cancel = (e: Event) => {
    if (ours(e)) finish("pointercancel");
  };
  const escape = (event: Event) => {
    const k = event as KeyboardEvent;
    if (k.key !== "Escape" || (handlers.escapes && !handlers.escapes())) return;
    k.preventDefault();
    k.stopPropagation();
    finish("escape");
  };
  // Not in the capture phase: there an element inside the window losing focus would be heard too (blur doesn't bubble).
  const blur = (e: Event) => {
    if (e.target === win) finish("blur");
  };
  win.addEventListener("pointermove", move, phase);
  win.addEventListener("pointerup", up, phase);
  win.addEventListener("pointercancel", cancel, phase);
  win.addEventListener("keydown", escape, CAPTURE);
  win.addEventListener("blur", blur, BUBBLE);
  return () => void stop();
}

/**
 * Follow the pointer that made `press` (a `pointerdown`) in the window the press was in (a detached panel window's own,
 * ADR 0174) until its gesture ends: `followPointer` for a press. The editor SDK's way for a plugin's drag to end the way
 * the editor's do (ADR 0636). Returns a function that stops following without calling `end`.
 */
export function followPress(press: PointerEvent, handlers: PointerGestureHandlers, options?: PointerGestureOptions): () => void {
  return followPointer(eventWindow(press), press.pointerId, handlers, options);
}
