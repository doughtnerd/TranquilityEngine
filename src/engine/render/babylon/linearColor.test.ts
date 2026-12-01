import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { describe, expect, it } from "vitest";
import { linearRgba } from "./linearColor";

describe("linearRgba", () => {
  it("converts as Babylon's material colours do, keeping alpha", () => {
    const rgba = [0.5, 0.25, 1, 0.3, 0, 0.8, 0.1, 1];
    const out = linearRgba(rgba);
    for (let i = 0; i < 2; i++) {
      const c = new Color3(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]).toLinearSpace();
      expect(out[i * 4]).toBeCloseTo(c.r, 6);
      expect(out[i * 4 + 1]).toBeCloseTo(c.g, 6);
      expect(out[i * 4 + 2]).toBeCloseTo(c.b, 6);
      expect(out[i * 4 + 3]).toBeCloseTo(rgba[i * 4 + 3], 6);
    }
  });

  it("writes only the first `count` colours into a given array", () => {
    const out = new Float32Array(12).fill(9);
    expect(linearRgba(new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]), out, 1)).toBe(out);
    expect([...out.subarray(0, 4)]).toEqual([1, 1, 1, 1]);
    expect([...out.subarray(4)]).toEqual(new Array(8).fill(9));
  });
});
