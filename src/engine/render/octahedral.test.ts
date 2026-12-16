import { describe, expect, it } from "vitest";
import { octDecode, octEncode } from "./octahedral";

describe("octahedral mapping (ADR 0785 §2.2, §6.4)", () => {
  const enc = [0, 0];
  const dec = [0, 0, 0];

  it("round-trips directions over the whole sphere, both hemispheres and the axes", () => {
    const dirs: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (let i = 0; i < 200; i++) {
      // A spiral over the sphere (Fibonacci points).
      const z = 1 - (2 * (i + 0.5)) / 200;
      const r = Math.sqrt(1 - z * z);
      const a = i * Math.PI * (3 - Math.sqrt(5));
      dirs.push([r * Math.cos(a), r * Math.sin(a), z]);
    }
    for (const [x, y, z] of dirs) {
      octEncode(x, y, z, enc);
      expect(Math.abs(enc[0]!)).toBeLessThanOrEqual(1);
      expect(Math.abs(enc[1]!)).toBeLessThanOrEqual(1);
      octDecode(enc[0]!, enc[1]!, dec);
      expect(dec[0]).toBeCloseTo(x, 6);
      expect(dec[1]).toBeCloseTo(y, 6);
      expect(dec[2]).toBeCloseTo(z, 6);
    }
  });

  it("puts +Z at the centre and -Z at the corners", () => {
    octEncode(0, 0, 1, enc);
    expect(enc).toEqual([0, 0]);
    octEncode(0, 0, -1, enc);
    expect(Math.abs(enc[0]!)).toBe(1);
    expect(Math.abs(enc[1]!)).toBe(1);
  });

  it("normalises a vector that isn't unit, and maps zero to the centre", () => {
    octEncode(0, 3, 4, enc);
    octDecode(enc[0]!, enc[1]!, dec);
    expect(dec[1]).toBeCloseTo(0.6, 6);
    expect(dec[2]).toBeCloseTo(0.8, 6);
    octEncode(0, 0, 0, enc);
    expect(enc).toEqual([0, 0]);
  });
});
