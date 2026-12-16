import { describe, expect, it } from "vitest";
import { OPAQUE_SURFACE } from "./renderQueue";
import { resolveSurface, surfaceOf, surfaceRule } from "./surfaceRules";

// ADR 0780 §1.4: `Surface.reactive` is part of the shared surface's identity, kept to the mask's 8 bits.
describe("surfaceOf's reactive value", () => {
  it("defaults to 0, so an opaque surface without one is OPAQUE_SURFACE's value", () => {
    expect(surfaceOf("opaque")).toEqual(OPAQUE_SURFACE);
    expect(resolveSurface(surfaceRule("opaque"), { alpha: 1 }).reactive).toBe(0);
  });

  it("is kept on every kind, and a different value is a different shared surface", () => {
    for (const kind of ["opaque", "cutout", "transparent"] as const) {
      const a = surfaceOf(kind, "alpha", false, 0, false, 0.5);
      expect(a.reactive).toBeCloseTo(0.5, 2);
      expect(surfaceOf(kind, "alpha", false, 0, false, 0.5)).toBe(a);
      expect(surfaceOf(kind)).not.toBe(a);
      expect(surfaceOf(kind, "alpha", false, 0, false, 0.6)).not.toBe(a);
    }
  });

  it("doesn't collide with the other fields' bits (every priority, every blend)", () => {
    const seen = new Set<object>();
    for (const blend of ["alpha", "premultiplied", "additive", "multiply"] as const)
      for (const priority of [-128, -1, 0, 1, 127])
        for (const reactive of [0, 1 / 255, 0.5, 1]) {
          const s = surfaceOf("transparent", blend, true, priority, true, reactive);
          expect([s.blend, s.priority, s.depthPrepass, s.transmissive]).toEqual([blend, priority, true, true]);
          expect(Math.abs(s.reactive - reactive)).toBeLessThanOrEqual(0.5 / 255);
          seen.add(s);
        }
    expect(seen.size).toBe(4 * 5 * 4);
  });

  it("is held to 0–1 in 1/255 steps (NaN reads 0)", () => {
    expect(surfaceOf("opaque", "alpha", false, 0, false, -1).reactive).toBe(0);
    expect(surfaceOf("opaque", "alpha", false, 0, false, Number.NaN)).toBe(surfaceOf("opaque"));
    expect(surfaceOf("opaque", "alpha", false, 0, false, 7).reactive).toBe(1);
    expect(surfaceOf("opaque", "alpha", false, 0, false, 0.5001)).toBe(surfaceOf("opaque", "alpha", false, 0, false, 0.5));
  });
});
