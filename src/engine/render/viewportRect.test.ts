import { describe, expect, it } from "vitest";
import { viewportRect } from "./viewportRect";

describe("viewportRect (ADR 0056, 0556)", () => {
  it("keeps a rectangle inside the canvas as it is", () => {
    expect(viewportRect({ x: 0.5, y: 0.25 }, { x: 0.5, y: 0.5 })).toEqual({ x: 0.5, y: 0.25, width: 0.5, height: 0.5 });
  });

  it("clamps the corner into the canvas and the size to what's left, at least 0.001", () => {
    expect(viewportRect({ x: -1, y: 2 }, { x: 3, y: 1 })).toEqual({ x: 0, y: 1, width: 1, height: 0.001 });
    expect(viewportRect({ x: 0.75, y: 0 }, { x: 0.5, y: -1 })).toEqual({ x: 0.75, y: 0, width: 0.25, height: 0.001 });
  });

  it("reads NaN fields as 0, so the rectangle stays finite", () => {
    expect(viewportRect({ x: NaN, y: 0.5 }, { x: 0.5, y: NaN })).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.001 });
  });
});
