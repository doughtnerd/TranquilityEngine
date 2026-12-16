import { describe, expect, it } from "vitest";
import { OPAQUE_SURFACE } from "./renderQueue";
import { backThenFrontCleared, fixedRule, keepsBackThenFront, resolveSurface, surfaceOf, surfaceRule } from "./surfaceRules";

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

  it("a rule carries it to the surface it resolves to, for every mode, as part of the shared rule", () => {
    for (const mode of ["auto", "opaque", "cutout", "blend"] as const) {
      const rule = surfaceRule(mode, "additive", true, 5, true, 0.6);
      expect(rule.reactive).toBe(0.6);
      expect(surfaceRule(mode, "additive", true, 5, true, 0.6)).toBe(rule);
      expect(surfaceRule(mode, "additive", true, 5, true, 0.2)).not.toBe(rule);
      expect(surfaceRule(mode, "additive", true, 5, true)).not.toBe(rule);
      expect(resolveSurface(rule, { alpha: 0.5 }).reactive).toBe(0.6);
      expect(resolveSurface(rule, { alpha: 1, glass: true })).toMatchObject({ transmissive: true, reactive: 0.6 });
    }
    expect(fixedRule("transparent", "alpha", false, 0, false, 1).reactive).toBe(1);
    expect(surfaceRule("opaque", "alpha", false, 0, false, 7).reactive).toBe(1);
    expect(surfaceRule("opaque", "alpha", false, 0, false, Number.NaN)).toBe(surfaceRule("opaque"));
  });

  it("is held to 0–1 in 1/255 steps (NaN reads 0)", () => {
    expect(surfaceOf("opaque", "alpha", false, 0, false, -1).reactive).toBe(0);
    expect(surfaceOf("opaque", "alpha", false, 0, false, Number.NaN)).toBe(surfaceOf("opaque"));
    expect(surfaceOf("opaque", "alpha", false, 0, false, 7).reactive).toBe(1);
    expect(surfaceOf("opaque", "alpha", false, 0, false, 0.5001)).toBe(surfaceOf("opaque", "alpha", false, 0, false, 0.5));
  });
});

// ADR 0785 §7: HDRP's back-then-front pass for double-sided transparent surfaces.
describe("surfaceOf's backThenFront", () => {
  it("defaults to false, on every kind and on OPAQUE_SURFACE", () => {
    expect(OPAQUE_SURFACE.backThenFront).toBe(false);
    for (const kind of ["opaque", "cutout", "transparent"] as const) expect(surfaceOf(kind).backThenFront).toBe(false);
  });

  it("is kept on a transparent surface, transmissive or not, and is its own shared surface", () => {
    for (const transmissive of [false, true]) {
      const s = surfaceOf("transparent", "alpha", false, 0, transmissive, 0, true);
      expect([s.backThenFront, s.transmissive]).toEqual([true, transmissive]);
      expect(surfaceOf("transparent", "alpha", false, 0, transmissive, 0, true)).toBe(s);
      expect(surfaceOf("transparent", "alpha", false, 0, transmissive)).not.toBe(s);
    }
  });

  it("doesn't collide with the other fields' bits (every blend, priority and reactive value)", () => {
    for (const blend of ["alpha", "premultiplied", "additive", "multiply"] as const)
      for (const priority of [-128, 0, 127])
        for (const reactive of [0, 1]) {
          const s = surfaceOf("transparent", blend, false, priority, true, reactive, true);
          expect([s.blend, s.priority, s.reactive, s.transmissive, s.depthPrepass, s.backThenFront]).toEqual([blend, priority, reactive, true, false, true]);
        }
  });

  it("is dropped on opaque and cutout surfaces, which have no back-to-front draw", () => {
    expect(surfaceOf("opaque", "alpha", false, 0, false, 0, true)).toBe(surfaceOf("opaque"));
    expect(surfaceOf("cutout", "alpha", false, 0, false, 0, true)).toBe(surfaceOf("cutout"));
    expect(keepsBackThenFront("opaque", false)).toBe(false);
    expect(keepsBackThenFront("cutout", false)).toBe(false);
    expect(backThenFrontCleared("opaque", false, true)).toBe(false);
  });

  it("is cleared with depthPrepass, which would hide the back faces, and that is reported", () => {
    const s = surfaceOf("transparent", "alpha", true, 0, false, 0, true);
    expect([s.depthPrepass, s.backThenFront]).toEqual([true, false]);
    expect(s).toBe(surfaceOf("transparent", "alpha", true));
    expect(keepsBackThenFront("transparent", true)).toBe(false);
    expect(keepsBackThenFront("transparent", false)).toBe(true);
    expect(backThenFrontCleared("transparent", true, true)).toBe(true);
    expect(backThenFrontCleared("transparent", true, false)).toBe(false);
    expect(backThenFrontCleared("transparent", false, true)).toBe(false);
  });

  it("goes through authored rules: blend and auto keep it while transparent, and runtime alpha decides for auto", () => {
    expect(resolveSurface(surfaceRule("blend", "alpha", false, 0, true), { alpha: 1 }).backThenFront).toBe(true);
    expect(resolveSurface(fixedRule("transparent", "additive", false, 0, true), { alpha: 1 }).backThenFront).toBe(true);
    const auto = surfaceRule("auto", "alpha", false, 0, true);
    expect(resolveSurface(auto, { alpha: 0.5 }).backThenFront).toBe(true);
    expect(resolveSurface(auto, { alpha: 1 }).backThenFront).toBe(false);
    expect(resolveSurface(surfaceRule("blend", "alpha", true, 0, true), { alpha: 1 }).backThenFront).toBe(false);
    expect(surfaceRule("blend", "alpha", false, 0, true)).not.toBe(surfaceRule("blend"));
    expect(surfaceRule("blend", "alpha", false, 0, true).backThenFront).toBe(true);
  });
});
