import { describe, expect, it } from "vitest";
import { clearCenter, frameView, type FrameRect } from "./frameView";

const pane = { width: 800, height: 400 };
/** A node's rectangle on the pane under a view. */
const onPane = (n: FrameRect, v: { x: number; y: number; zoom: number }) => ({ left: n.x * v.zoom + v.x, top: n.y * v.zoom + v.y, right: (n.x + n.width) * v.zoom + v.x, bottom: (n.y + n.height) * v.zoom + v.y });

describe("where a new node goes", () => {
  it("is the middle of the pane with nothing over it", () => {
    expect(clearCenter(pane)).toEqual({ x: 400, y: 200 });
  });

  it("is the middle of the largest part clear of the cards", () => {
    // A preview docked bottom-right of a small pane: the strip left of it, not the pane's middle under its corner.
    const card = { x: 220, y: 90, width: 262, height: 227 };
    expect(clearCenter({ width: 490, height: 325 }, [card])).toEqual({ x: 110, y: 162.5 });
    // On a large pane the part above the card is larger than the part beside it.
    expect(clearCenter({ width: 800, height: 900 }, [{ x: 530, y: 665, width: 262, height: 227 }])).toEqual({ x: 400, y: 332.5 });
  });

  it("is the pane's middle when the cards leave no part wide enough", () => {
    expect(clearCenter(pane, [{ x: 100, y: 100, width: 650, height: 250 }])).toEqual({ x: 400, y: 200 });
  });
});

describe("framing a graph", () => {
  it("centres the nodes, and never enlarges them past 1:1", () => {
    expect(frameView([{ x: 1000, y: 500, width: 100, height: 100 }], pane)).toEqual({ zoom: 1, x: 400 - 1050, y: 200 - 550 });
  });

  it("has no view without nodes or before the pane has a size", () => {
    expect(frameView([], pane)).toBeNull();
    expect(frameView([{ x: 0, y: 0, width: 10, height: 10 }], { width: 0, height: 0 })).toBeNull();
  });

  it("fits them clear of the cards over the pane", () => {
    const node = { x: 0, y: 0, width: 1000, height: 300 };
    const card = { x: 500, y: 150, width: 290, height: 240 }, map = { x: 610, y: 10, width: 180, height: 120 };
    const r = onPane(node, frameView([node], pane, [card, map])!);
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(card.x);
  });

  it("uses the whole pane when the cards leave no room that fits them", () => {
    const node = { x: 0, y: 0, width: 1500, height: 300 };
    const r = onPane(node, frameView([node], pane, [{ x: 200, y: 10, width: 590, height: 380 }])!);
    expect((r.left + r.right) / 2).toBeCloseTo(400);
  });
});
