// ADR 0396, 0604, 0611: a card's curve field (the line width curve, the audio reverb send curve) keeps every key's shape.
import { describe, expect, it } from "vitest";
import { moveKey } from "./keyList";
import { storedCurve } from "../../sdk";

describe("a stored curve field as a card's graph reads it", () => {
  it("keeps non-linear keys, so an edit in the graph writes their shapes back", () => {
    const stored = [[0, 1, "smooth"], [0.5, 2, "bezier", { in: [-0.1, 0], out: [0.1, 0.5] }], [1, 0]];
    const keys = storedCurve(stored, [[0, 1], [1, 1]]);
    expect(keys).toEqual(stored);
    // What the graph hands back when the last key is dragged: the other keys' shapes are still there.
    expect(moveKey(keys, 2, 1, 0.25, [0, 1])).toEqual([stored[0], stored[1], [1, 0.25]]);
  });

  it("sorts keys and drops malformed ones, as the engine reads a curve", () => {
    expect(storedCurve([[1, 0], [0, 2, "smooth"], ["x", 1]], [[0, 1], [1, 0.5]])).toEqual([[0, 2, "smooth"], [1, 0]]);
  });

  it("reads a missing, malformed or empty curve as the card's default", () => {
    const flat: [number, number][] = [[0, 1], [1, 1]];
    expect(storedCurve(undefined, flat)).toEqual(flat);
    expect(storedCurve([], flat)).toEqual(flat);
    expect(storedCurve([["x", 1]], [[0, 1], [1, 0.5]])).toEqual([[0, 1], [1, 0.5]]);
  });
});
