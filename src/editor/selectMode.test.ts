// The one selection rule (ADR 0468): how a gesture's modifier keys combine a box or press with the selection.
import { describe, expect, it } from "vitest";
import { clickSelection, combineSelection, pressSelection, selectModeFor } from "./selectMode";

describe("combining a gesture with the selection", () => {
  it("replaces, adds (Shift) or toggles (Ctrl/Cmd)", () => {
    expect(combineSelection(["a", "b"], ["c"], "replace")).toEqual(["c"]);
    expect(combineSelection(["a", "b"], ["b", "c"], "add")).toEqual(["a", "b", "c"]);
    expect(combineSelection(["a", "b"], ["b", "c"], "toggle")).toEqual(["a", "c"]);
  });

  it("reads the mode from modifier keys, Ctrl/Cmd over Shift", () => {
    expect(selectModeFor({ shiftKey: false, ctrlKey: false, metaKey: false })).toBe("replace");
    expect(selectModeFor({ shiftKey: true, ctrlKey: false, metaKey: false })).toBe("add");
    expect(selectModeFor({ shiftKey: true, ctrlKey: true, metaKey: false })).toBe("toggle");
    expect(selectModeFor({ shiftKey: false, ctrlKey: false, metaKey: true })).toBe("toggle");
  });
});

describe("pressing an item", () => {
  it("a plain press selects just it, or keeps the selection when it is already selected (a drag moves them all)", () => {
    expect(pressSelection(["a", "b"], "c", "replace")).toEqual(["c"]);
    const sel = ["a", "b"];
    expect(pressSelection(sel, "b", "replace")).toBe(sel);
  });

  it("Shift adds and never deselects; Ctrl/Cmd toggles", () => {
    const sel = ["a", "b"];
    expect(pressSelection(sel, "c", "add")).toEqual(["a", "b", "c"]);
    expect(pressSelection(sel, "a", "add")).toBe(sel);
    expect(pressSelection(sel, "a", "toggle")).toEqual(["b"]);
    expect(pressSelection(sel, "c", "toggle")).toEqual(["a", "b", "c"]);
  });
});

describe("clicking in a list with a Shift anchor", () => {
  const items = ["a/", "b/", "x.png", "y.png", "z.png"];
  const none = { shift: false, toggle: false };

  it("a click selects one, Ctrl/Cmd toggles, Shift takes the range from the anchor (Ctrl+Shift adds it)", () => {
    expect(clickSelection(items, ["x.png"], "x.png", "y.png", none)).toEqual({ selected: ["y.png"], anchor: "y.png" });
    expect(clickSelection(items, ["x.png"], "x.png", "z.png", { shift: false, toggle: true }).selected).toEqual(["x.png", "z.png"]);
    expect(clickSelection(items, ["x.png", "z.png"], "z.png", "x.png", { shift: false, toggle: true }).selected).toEqual(["z.png"]);
    expect(clickSelection(items, ["b/"], "b/", "y.png", { shift: true, toggle: false })).toEqual({ selected: ["b/", "x.png", "y.png"], anchor: "b/" });
    expect(clickSelection(items, ["z.png"], "b/", "a/", { shift: true, toggle: true }).selected).toEqual(["z.png", "a/", "b/"]);
  });

  it("a Shift+click with no anchor showing makes the clicked item the anchor, so the next Shift+click takes a range", () => {
    const first = clickSelection(items, ["gone"], "gone", "b/", { shift: true, toggle: false });
    expect(first).toEqual({ selected: ["b/"], anchor: "b/" });
    expect(clickSelection(items, first.selected, first.anchor, "y.png", { shift: true, toggle: false }).selected).toEqual(["b/", "x.png", "y.png"]);
    expect(clickSelection(items, [], null, "x.png", { shift: true, toggle: false })).toEqual({ selected: ["x.png"], anchor: "x.png" });
  });
});
