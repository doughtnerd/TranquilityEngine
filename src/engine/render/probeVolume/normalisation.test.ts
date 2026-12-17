// ADR 0784 §7 (T47): reflection-probe normalisation's rule (the JS model the WGSL and GLSL spell; the WGSL is
// naga-validated): the world probes' luminance over the cube's, clamped, 1 for a black cube.
import { describe, expect, it } from "vitest";
import { NORMALISE_MAX, PROBE_NORMALISE_GLSL, PROBE_NORMALISE_WGSL, probeNormalisation } from "./normalisation";

describe("reflection-probe normalisation (ADR 0784 T47)", () => {
  it("scales a cube by the world probes' luminance over its own", () => {
    expect(probeNormalisation([1, 1, 1], [1, 1, 1])).toBeCloseTo(1, 6);
    expect(probeNormalisation([0.25, 0.25, 0.25], [1, 1, 1])).toBeCloseTo(0.25, 6);
    // Luminance, not per channel: a green world over a grey cube of the same luminance keeps it.
    expect(probeNormalisation([0, 1 / 0.7152, 0], [1, 1, 1])).toBeCloseTo(1, 6);
  });

  it("darkens to nothing when the lights go out, brightens no more than the clamp, and leaves a black cube alone", () => {
    expect(probeNormalisation([0, 0, 0], [2, 2, 2])).toBe(0);
    expect(probeNormalisation([100, 100, 100], [1, 1, 1])).toBe(NORMALISE_MAX);
    expect(probeNormalisation([1, 1, 1], [0, 0, 0])).toBe(1);
    expect(probeNormalisation([1, 1, 1], [NaN, 0, 0])).toBe(1);
  });

  it("is spelt the same in WGSL and GLSL, from the same constants", () => {
    for (const code of [PROBE_NORMALISE_WGSL, PROBE_NORMALISE_GLSL]) {
      expect(code).toContain("0.2126, 0.7152, 0.0722");
      expect(code).toContain("if (!(c > 0.0001)) { return 1.0; }");
      expect(code).toContain(`clamp(dot(world, w) / c, 0.0, ${NORMALISE_MAX}.0)`);
    }
  });
});
