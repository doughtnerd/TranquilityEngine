import { describe, expect, it } from "vitest";
import { DynamicResolution } from "./dynamicResolution";

// ADR 0780 §2.3: the controller's bounds.
describe("DynamicResolution: bounds", () => {
  it("starts at the max, and holds inside new bounds", () => {
    const d = new DynamicResolution({ targetFrameRate: 60, min: 0.5, max: 2 / 3 });
    expect(d.scale).toBeCloseTo(2 / 3, 12);
    expect(d.atFloor).toBe(false);
    d.configure({ targetFrameRate: 60, min: 0.5, max: 0.5 });
    expect(d.scale).toBe(0.5);
    expect(d.atFloor).toBe(true);
    d.configure({ targetFrameRate: 60, min: 0.5, max: 1 });
    d.reset();
    expect(d.scale).toBe(1);
  });
});
