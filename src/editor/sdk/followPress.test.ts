// A plugin's drag through the editor SDK (ADR 0636): `followPress` follows the pressing pointer in the press's own
// window and ends the way the editor's drags do (ADR 0603), headless: the window is an EventTarget.
import { describe, expect, it } from "vitest";
import { followPress, type PointerGestureEnd } from "./index";

const pointer = (type: string, x: number, pointerId = 1, view?: EventTarget) => Object.assign(new Event(type), { clientX: x, pointerId, view }) as unknown as PointerEvent;

function press(over: { escapes?: () => boolean } = {}) {
  const win = new EventTarget();
  const moves: number[] = [];
  const ends: PointerGestureEnd[] = [];
  const stop = followPress(pointer("pointerdown", 0, 1, win), { move: (e) => moves.push(e.clientX), end: (how) => ends.push(how), ...over });
  return { win, moves, ends, stop };
}

describe("followPress (the editor SDK)", () => {
  it("follows the pressing pointer in the press's window until it is released", () => {
    const { win, moves, ends } = press();
    win.dispatchEvent(pointer("pointermove", 4));
    win.dispatchEvent(pointer("pointermove", 6, 2)); // another pointer
    win.dispatchEvent(pointer("pointerup", 5));
    win.dispatchEvent(pointer("pointermove", 8));
    expect(moves).toEqual([4]);
    expect(ends).toEqual(["release"]);
  });

  it("ends on Escape (claiming the key) and when the window loses focus", () => {
    const escaped = press();
    const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    escaped.win.dispatchEvent(key);
    expect(escaped.ends).toEqual(["escape"]);
    expect(key.defaultPrevented).toBe(true);

    const blurred = press();
    blurred.win.dispatchEvent(new Event("blur"));
    blurred.win.dispatchEvent(pointer("pointermove", 3));
    expect(blurred.ends).toEqual(["blur"]);
    expect(blurred.moves).toEqual([]);
  });

  it("leaves Escape to the page while `escapes` says no, and stops without ending when told", () => {
    const { win, ends, stop } = press({ escapes: () => false });
    const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    win.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
    stop();
    win.dispatchEvent(pointer("pointerup", 1));
    expect(ends).toEqual([]);
  });
});
