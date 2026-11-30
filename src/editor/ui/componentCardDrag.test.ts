// Reordering an Inspector component card by dragging its grip (componentCardDrag.ts), headless: the press's window is
// an EventTarget and the cards are boxes. A release drops; a cancelled pointer, Escape or a lost focus never moves.
import { afterEach, describe, expect, it } from "vitest";
import { componentDrop, dragComponentCard, type CardBox, type CardDrop } from "./componentCardDrag";

const win = Object.assign(new EventTarget(), { document: {} });
const pointer = (type: string, y: number) => Object.assign(new Event(type), { clientX: 0, clientY: y, button: 0, view: win }) as unknown as PointerEvent;
const key = (k: string) => Object.assign(new Event("keydown", { cancelable: true }), { key: k });

/** Three cards, 100px tall, stacked from y = 0. */
const CARDS: CardBox[] = [
  { type: "game.A", index: 0, top: 0, bottom: 100 },
  { type: "game.B", index: 0, top: 100, bottom: 200 },
  { type: "game.B", index: 1, top: 200, bottom: 300 },
];

/** Press A's grip at y = 50 and record the drops. */
function pressA() {
  const drops: CardDrop[] = [];
  dragComponentCard(pointer("pointerdown", 50), { type: "game.A", index: 0 }, () => CARDS, (at) => drops.push(at));
  return drops;
}

afterEach(() => {
  componentDrop.value = null;
});

describe("dragging a component card", () => {
  it("shows the landing place while dragging and drops there on release", () => {
    const drops = pressA();
    win.dispatchEvent(pointer("pointermove", 260)); // B#1's lower half
    expect(componentDrop.value).toEqual({ type: "game.B", index: 1, after: true });
    win.dispatchEvent(pointer("pointermove", 120)); // B#0's upper half
    expect(componentDrop.value).toEqual({ type: "game.B", index: 0, after: false });
    win.dispatchEvent(pointer("pointerup", 120));
    expect(drops).toEqual([{ type: "game.B", index: 0, after: false }]);
    expect(componentDrop.value).toBeNull();
  });

  it("over its own card, or past the ends, lands nowhere or at the nearest card", () => {
    const drops = pressA();
    win.dispatchEvent(pointer("pointermove", 400)); // below every card: after the last
    expect(componentDrop.value).toEqual({ type: "game.B", index: 1, after: true });
    win.dispatchEvent(pointer("pointermove", 30)); // back over itself
    expect(componentDrop.value).toBeNull();
    win.dispatchEvent(pointer("pointerup", 30));
    expect(drops).toEqual([]);
  });

  it("a cancelled pointer puts the card back: no move", () => {
    // The grip once treated pointercancel as a release and moved the component to wherever the line was.
    const drops = pressA();
    win.dispatchEvent(pointer("pointermove", 260));
    win.dispatchEvent(pointer("pointercancel", 260));
    expect(drops).toEqual([]);
    expect(componentDrop.value).toBeNull();
  });

  it("Escape and the window losing focus cancel too", () => {
    for (const end of [() => win.dispatchEvent(key("Escape")), () => win.dispatchEvent(new Event("blur"))]) {
      const drops = pressA();
      win.dispatchEvent(pointer("pointermove", 260));
      end();
      expect(componentDrop.value).toBeNull();
      win.dispatchEvent(pointer("pointerup", 260)); // no longer followed
      expect(drops).toEqual([]);
    }
  });
});
