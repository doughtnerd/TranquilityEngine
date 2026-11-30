// The editor's one press-and-drag gesture (ADR 0278, 0455): node rows, UI element rows and live rows in the
// Hierarchy, asset tiles, the Assets panel's selection box, dock panel tabs, Inspector component cards and sortable
// lists (ADR 0613) all drag with it. A press only becomes
// a drag past a few pixels, so a click still clicks. While it drags, every pointer move reports where the pointer is,
// in the window the press was in (a detached panel window's own, ADR 0174: dragging between windows isn't supported).
// Releasing drops (or clicks, when it never moved that far); Escape while dragging, a cancelled pointer or the window
// losing focus cancels (the listeners are `pointerGesture.ts`'s, ADR 0603).
// The graph canvas keeps its own pan-and-zoom drag (ADR 0259).
import { followPointer } from "./pointerGesture";
import { eventWindow } from "./windows/dom";

/** How far (in CSS pixels) a press moves before it's a drag. */
const DRAG_THRESHOLD = 5;

/** How a press ended: released after dragging, released without dragging, or cancelled (Escape, a cancelled pointer, the window losing focus). */
export type PointerDragEnd = "drop" | "click" | "cancel";

export interface PointerDragHandlers {
  /** The press just became a drag, before its first `move`. `doc`: the window's document the drag is in. */
  begin?(e: PointerEvent, doc: Document): void;
  /** The pointer moved, once the press is a drag (and at the release point). `doc`: the window's document the drag is in. */
  move(e: PointerEvent, doc: Document): void;
  /** The gesture ended; every window listener is already gone. */
  end(how: PointerDragEnd): void;
}

/** A point in client pixels. */
export interface ClientPoint {
  clientX: number;
  clientY: number;
}

/** Whether the pointer travelled from `a` to `b` far enough to be a drag: a click that ends there isn't a click. */
export function isDragDistance(a: ClientPoint, b: ClientPoint): boolean {
  return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) >= DRAG_THRESHOLD;
}

/** Follow a primary-button press as a possible drag. Returns at once; the handlers run as the pointer moves. */
export function startPointerDrag(e: PointerEvent, handlers: PointerDragHandlers): void {
  if (e.button !== 0) return;
  const start: ClientPoint = { clientX: e.clientX, clientY: e.clientY };
  let active = false;
  const win = eventWindow(e);
  followPointer(win, e.pointerId, {
    move: (m) => {
      if (!active) {
        if (!isDragDistance(start, m)) return;
        active = true;
        handlers.begin?.(m, win.document);
      }
      handlers.move(m, win.document);
    },
    end: (how, m) => {
      if (how === "release" && active) handlers.move(m!, win.document);
      handlers.end(how === "release" ? (active ? "drop" : "click") : "cancel");
    },
    // Before the press is a drag, Escape is left to the page.
    escapes: () => active,
  });
}
