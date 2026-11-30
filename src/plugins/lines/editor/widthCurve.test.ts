// ADR 0396, 0604: the width curve the line card's graph edits keeps every key's shape.
import { describe, expect, it } from "vitest";
import { moveKey } from "../../../editor/widgets/curves/keyList";
import { widthCurveKeys } from "./widthCurve";

describe("the line card's width curve", () => {
  it("keeps non-linear keys, so an edit in the graph writes their shapes back", () => {
    const stored = [[0, 1, "smooth"], [0.5, 2, "bezier", { in: [-0.1, 0], out: [0.1, 0.5] }], [1, 0]];
    const keys = widthCurveKeys(stored);
    expect(keys).toEqual(stored);
    // What the graph hands back when the last key is dragged: the other keys' shapes are still there.
    expect(moveKey(keys, 2, 1, 0.25, [0, 1])).toEqual([stored[0], stored[1], [1, 0.25]]);
  });

  it("reads a missing or empty curve as a flat 1", () => {
    expect(widthCurveKeys(undefined)).toEqual([[0, 1], [1, 1]]);
    expect(widthCurveKeys([])).toEqual([[0, 1], [1, 1]]);
  });
});
