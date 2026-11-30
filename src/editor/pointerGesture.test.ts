// Following one pointer to the end of its gesture (pointerGesture.ts, ADR 0603), headless: the window is an
// EventTarget and the gesture runs on dispatched events.
import { describe, expect, it } from "vitest";
import { followPointer, type PointerGestureEnd, type PointerGestureHandlers } from "./pointerGesture";

const pointer = (type: string, x: number, pointerId = 1) => Object.assign(new Event(type), { clientX: x, pointerId }) as unknown as PointerEvent;
const key = (k: string) => Object.assign(new Event("keydown", { cancelable: true }), { key: k });

function follow(over: Partial<PointerGestureHandlers> = {}) {
  const win = new EventTarget();
  const moves: number[] = [];
  const ends: [PointerGestureEnd, number | undefined][] = [];
  const stop = followPointer(win, 1, { move: (e) => moves.push(e.clientX), end: (how, e) => ends.push([how, e?.clientX]), ...over });
  return { win, moves, ends, stop };
}

describe("followPointer", () => {
  it("reports its pointer's moves and ends on its release, with the release event", () => {
    const { win, moves, ends } = follow();
    win.dispatchEvent(pointer("pointermove", 3));
    win.dispatchEvent(pointer("pointermove", 9, 2)); // another pointer
    win.dispatchEvent(pointer("pointerup", 9, 2));
    win.dispatchEvent(pointer("pointerup", 7));
    win.dispatchEvent(pointer("pointermove", 8));
    expect(moves).toEqual([3]);
    expect(ends).toEqual([["release", 7]]);
  });

  it("ends once on Escape, a cancelled pointer or the window losing focus, and hears nothing after", () => {
    const cases: [PointerGestureEnd, (win: EventTarget) => void][] = [
      ["escape", (w) => w.dispatchEvent(key("Escape"))],
      ["pointercancel", (w) => w.dispatchEvent(pointer("pointercancel", 0))],
      ["blur", (w) => w.dispatchEvent(new Event("blur"))],
    ];
    for (const [how, end] of cases) {
      const { win, moves, ends } = follow();
      end(win);
      end(win);
      win.dispatchEvent(pointer("pointermove", 5));
      win.dispatchEvent(pointer("pointerup", 5));
      expect(ends, how).toEqual([[how, undefined]]);
      expect(moves, how).toEqual([]);
    }
  });

  it("swallows the Escape that ends it, and leaves Escape alone while `escapes` says no", () => {
    let escapes = false;
    const { win, ends } = follow({ escapes: () => escapes });
    const early = key("Escape");
    win.dispatchEvent(early);
    expect(early.defaultPrevented).toBe(false);
    expect(ends).toEqual([]);
    escapes = true;
    const late = key("Escape");
    win.dispatchEvent(late);
    expect(late.defaultPrevented).toBe(true);
    expect(ends).toEqual([["escape", undefined]]);
  });

  it("stopping from outside removes every listener without ending", () => {
    const { win, moves, ends, stop } = follow();
    stop();
    win.dispatchEvent(pointer("pointermove", 5));
    win.dispatchEvent(pointer("pointerup", 5));
    win.dispatchEvent(new Event("blur"));
    expect(moves).toEqual([]);
    expect(ends).toEqual([]);
  });
});
