// The graph canvas's group and note drags (`startPointerDrag`; the selection box is in selection.test.ts) follow their press to its end the
// editor's way (ADR 0603, 0645), headless: the press's window is an EventTarget.
import { describe, expect, it } from "vitest";
import { startPointerDrag } from "./canvas";

const pointer = (type: string, x: number, y: number, view?: EventTarget, extra: Record<string, unknown> = {}) =>
  Object.assign(new Event(type), { clientX: x, clientY: y, pointerId: 1, view, button: 0, shiftKey: false, ctrlKey: false, metaKey: false, ...extra }) as unknown as PointerEvent;
const escape = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });

function drag() {
  const win = new EventTarget();
  const moves: [number, number][] = [];
  const ends: [number, number][] = [];
  startPointerDrag(pointer("pointerdown", 10, 10, win), { zoom: () => 2, onMove: (dx, dy) => moves.push([dx, dy]), onEnd: (dx, dy) => ends.push([dx, dy]) });
  return { win, moves, ends };
}

describe("startPointerDrag (group and note drags)", () => {
  it("reports offsets in graph units and ends where it was released", () => {
    const { win, moves, ends } = drag();
    win.dispatchEvent(pointer("pointermove", 30, 50));
    win.dispatchEvent(pointer("pointerup", 50, 10));
    win.dispatchEvent(pointer("pointermove", 90, 90)); // over: no longer followed
    expect(moves).toEqual([[10, 20]]);
    expect(ends).toEqual([[20, 0]]);
  });

  it("ends where it was moved to when the pointer is cancelled or the window loses focus, instead of staying open", () => {
    const cancelled = drag();
    cancelled.win.dispatchEvent(pointer("pointermove", 30, 30));
    cancelled.win.dispatchEvent(pointer("pointercancel", 0, 0));
    expect(cancelled.ends).toEqual([[10, 10]]);

    const blurred = drag();
    blurred.win.dispatchEvent(pointer("pointermove", 14, 10));
    blurred.win.dispatchEvent(new Event("blur"));
    blurred.win.dispatchEvent(pointer("pointerup", 90, 90));
    expect(blurred.ends).toEqual([[2, 0]]);
  });

  it("ends where it started on Escape, claiming the key", () => {
    const { win, ends } = drag();
    win.dispatchEvent(pointer("pointermove", 30, 30));
    const key = escape();
    win.dispatchEvent(key);
    expect(ends).toEqual([[0, 0]]);
    expect(key.defaultPrevented).toBe(true);
  });
});
