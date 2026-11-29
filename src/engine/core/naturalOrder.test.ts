import { describe, expect, it } from "vitest";
import { naturalOrder } from "./naturalOrder";

describe("naturalOrder", () => {
  it("orders numbers by value", () => {
    expect(["Take 10", "Take 9", "Take 1"].sort(naturalOrder)).toEqual(["Take 1", "Take 9", "Take 10"]);
  });

  it("ignores letter case", () => {
    expect(naturalOrder("brake", "Brake")).toBe(0);
    expect(["b", "A", "c"].sort(naturalOrder)).toEqual(["A", "b", "c"]);
  });
});
