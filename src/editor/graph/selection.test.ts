// A graph canvas's click and box selection (ADR 0468): `pressItem` (what `useGraphSelection` and the
// animation graphs do on an item's pointer-down) and `startBoxSelect` (a drag on the empty pane)
// follow the scene view's rule: Shift adds, Ctrl/Cmd toggles, no modifier replaces.
import { describe, expect, it } from "vitest";
import { startBoxSelect } from "./canvas";
import { pressItem } from "./selection";
import type { CanvasNode } from "./xyflow";

const keys = (mods: { shift?: boolean; ctrl?: boolean; meta?: boolean } = {}) => ({ shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta });

describe("pressing a graph item", () => {
  it("Shift on a selected item keeps it selected, as in the scene view", () => {
    expect([...pressItem(new Set(["a", "b"]), "a", keys({ shift: true }))]).toEqual(["a", "b"]);
    expect([...pressItem(new Set(["a"]), "b", keys({ shift: true }))]).toEqual(["a", "b"]);
  });

  it("Ctrl/Cmd toggles the item", () => {
    expect([...pressItem(new Set(["a", "b"]), "a", keys({ ctrl: true }))]).toEqual(["b"]);
    expect([...pressItem(new Set(["a"]), "b", keys({ meta: true }))]).toEqual(["a", "b"]);
  });

  it("a plain press selects just the item, but keeps the selection when the item is in it (a drag moves them all)", () => {
    expect([...pressItem(new Set(["a", "b"]), "c", keys())]).toEqual(["c"]);
    const sel = new Set(["a", "b"]);
    expect(pressItem(sel, "b", keys())).toBe(sel);
  });
});

/** A pointer event of pointer 1 in `win` (the press's window, which the box follows). */
const pointer = (type: string, x: number, y: number, win: EventTarget, extra: object = {}) =>
  Object.assign(new Event(type), { clientX: x, clientY: y, pointerId: 1, view: win, ...extra }) as unknown as PointerEvent;

/** Start a box drag at (-5, -5) over nodes 10×10 at x = 0, 20, 40 (ids a, b, c) on a pane at the origin, view unpanned and unzoomed. */
function startBox(selection: string[], mods: Parameters<typeof keys>[0]) {
  const win = new EventTarget();
  const pane = { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLElement;
  const nodes = ["a", "b", "c"].map((id, i) => ({ id, x: i * 20, y: 0, width: 10, height: 10 }) as CanvasNode);
  const seen: string[][] = [];
  const boxes: unknown[] = [];
  startBoxSelect(pointer("pointerdown", -5, -5, win, keys(mods)), {
    pane,
    view: () => ({ x: 0, y: 0, zoom: 1 }),
    nodes: () => nodes,
    selection: new Set(selection),
    onSelection: (ids) => seen.push([...ids]),
    onBox: (b) => boxes.push(b),
  });
  return { win, seen, boxes };
}

/** The selections a box drag to `to`, released there, reports. */
function boxDrag(selection: string[], mods: Parameters<typeof keys>[0], to: { x: number; y: number }): string[][] {
  const { win, seen } = startBox(selection, mods);
  win.dispatchEvent(pointer("pointermove", to.x, to.y, win));
  win.dispatchEvent(pointer("pointerup", to.x, to.y, win));
  return seen;
}

describe("box selecting on a graph canvas", () => {
  it("a plain box replaces the selection", () => {
    expect(boxDrag(["c"], {}, { x: 25, y: 15 }).at(-1)).toEqual(["a", "b"]);
  });

  it("Shift adds the boxed items", () => {
    expect(boxDrag(["b", "c"], { shift: true }, { x: 25, y: 15 }).at(-1)).toEqual(["b", "c", "a"]);
  });

  it("Ctrl/Cmd toggles each boxed item, as in the scene view", () => {
    expect(boxDrag(["b", "c"], { ctrl: true }, { x: 25, y: 15 }).at(-1)).toEqual(["c", "a"]);
    expect(boxDrag(["a"], { meta: true }, { x: 25, y: 15 }).at(-1)).toEqual(["b"]);
  });
});

describe("ending a box select (ADR 0603's endings, ADR 0645)", () => {
  it("Escape puts the selection back as it was and claims the key", () => {
    const { win, seen, boxes } = startBox(["c"], {});
    win.dispatchEvent(pointer("pointermove", 25, 15, win));
    const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    win.dispatchEvent(key);
    expect(seen.at(-1)).toEqual(["c"]);
    expect(boxes.at(-1)).toBeNull();
    expect(key.defaultPrevented).toBe(true);
  });

  it("a cancelled pointer or the window losing focus keeps the box's selection and stops following the pointer", () => {
    for (const end of ["pointercancel", "blur"]) {
      const { win, seen, boxes } = startBox([], {});
      win.dispatchEvent(pointer("pointermove", 25, 15, win));
      win.dispatchEvent(end === "blur" ? new Event("blur") : pointer(end, 0, 0, win));
      win.dispatchEvent(pointer("pointermove", 100, 100, win));
      expect(seen.at(-1)).toEqual(["a", "b"]);
      expect(boxes.at(-1)).toBeNull();
    }
  });
});
