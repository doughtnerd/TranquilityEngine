import { describe, expect, it } from "vitest";
import { sortIndicesDescending } from "./sortIndices";

describe("sortIndicesDescending", () => {
  it("orders indices by their keys, largest first, keeping equal keys in order, as a stable sort", () => {
    for (let n = 0; n < 70; n++) {
      const keys = Float64Array.from({ length: n }, (_, i) => ((i * 7919) % 13) / 4); // ties included
      const order = Int32Array.from({ length: n + 3 }, (_, i) => i); // longer than n: the rest is left alone
      const expected = [...order.subarray(0, n)].sort((a, b) => keys[b]! - keys[a]!);
      sortIndicesDescending(order, n, keys, new Int32Array(n));
      expect([...order.subarray(0, n)]).toEqual(expected);
      expect([...order.subarray(n)]).toEqual([n, n + 1, n + 2]);
    }
  });

  it("sorts the order it is given (not the identity), reading keys by index", () => {
    const order = new Int32Array([3, 0, 2, 1]);
    sortIndicesDescending(order, 4, new Float64Array([0.5, 2, 1, 2]), new Int32Array(4));
    expect([...order]).toEqual([3, 1, 2, 0]);
  });
});
