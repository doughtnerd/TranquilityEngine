import { describe, expect, it } from "vitest";
import { defaultLensFlareElement, type LensFlareElement } from "../scene/lensFlare";
import { LENS_FLARE_COPY_FLOATS, LENS_FLARE_MAX_COUNT, layoutFlareElement, lensFlareFade, lensFlareLightScale } from "./lensFlare";

const el = (patch: Partial<LensFlareElement>): LensFlareElement => ({ ...defaultLensFlareElement(), ...patch });
const layout = (e: LensFlareElement, lx = 0.5, ly = -0.25, g = 1): number[] => {
  const out = new Float32Array(LENS_FLARE_MAX_COUNT * LENS_FLARE_COPY_FLOATS);
  const n = layoutFlareElement(e, lx, ly, g, out, 0);
  return Array.from(out.subarray(0, n * LENS_FLARE_COPY_FLOATS));
};

describe("lens flare layout and brightness (ADR 0785 §4.2)", () => {
  it("layoutFlareElement: position 0 at the light, 1 at the centre, 2 mirrored; one copy writes LENS_FLARE_COPY_FLOATS floats", () => {
    const out = new Float32Array(10).fill(-9);
    expect(layoutFlareElement(el({ position: 0, scale: 0.3 }), 0.5, -0.25, 2, out, 3)).toBe(1);
    expect(out[3]).toBeCloseTo(0.5, 6);
    expect(out[4]).toBeCloseTo(-0.25, 6);
    expect(out[5]).toBeCloseTo(0.6, 6); // scale × globalScale
    expect(out[6]).toBe(0);
    expect([out[0], out[1], out[2], out[7], out[8], out[9]]).toEqual([-9, -9, -9, -9, -9, -9]); // nothing else written
    const centre = layout(el({ position: 1 }));
    expect(centre).toHaveLength(LENS_FLARE_COPY_FLOATS);
    expect(centre[0]).toBeCloseTo(0, 6);
    expect(centre[1]).toBeCloseTo(0, 6);
    const mirrored = layout(el({ position: 2 }));
    expect(mirrored[0]).toBeCloseTo(-0.5, 6);
    expect(mirrored[1]).toBeCloseTo(0.25, 6);
  });

  it("layoutFlareElement: uniform copies spread evenly over `spread`", () => {
    const c = layout(el({ count: 5, spread: 1, position: 0 }), 1, 0);
    expect(c).toHaveLength(5 * LENS_FLARE_COPY_FLOATS);
    for (let i = 0; i < 5; i++) expect(c[i * 4]).toBeCloseTo(1 - i / 4, 6);
    expect(layout(el({ count: 3, spread: 0.5, position: 1 }), 1, 0).filter((_, i) => i % 4 === 0).map((x) => +x.toFixed(6))).toEqual([0, -0.25, -0.5]);
  });

  it("layoutFlareElement: random ones are the same every call for a seed and differ by seed, inside the spread", () => {
    const e = el({ distribution: "random", count: 8, spread: 1, position: 0, seed: 7 });
    const a = layout(e, 1, 0);
    expect(layout(e, 1, 0)).toEqual(a);
    const b = layout(el({ ...e, seed: 8 }), 1, 0);
    expect(b).not.toEqual(a);
    for (let i = 0; i < 8; i++) {
      expect(a[i * 4]).toBeGreaterThan(-1e-6);
      expect(a[i * 4]).toBeLessThanOrEqual(1);
    }
    expect(new Set(a.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(4);
    // a different light changes nothing about where along the axis the copies sit
    const c = layout(e, 0.5, 0);
    for (let i = 0; i < 8; i++) expect(c[i * 4]).toBeCloseTo(a[i * 4] * 0.5, 6);
  });

  it("layoutFlareElement: curve follows positionCurve and scaleCurve", () => {
    const c = layout(el({ distribution: "curve", count: 3, spread: 2, position: 0, positionCurve: [0.25, 0.75], scaleCurve: [2, 0], scale: 0.1 }), 1, 0);
    // offsets 2 × (0.25, 0.5, 0.75) = 0.5, 1, 1.5 along the axis
    expect([c[0], c[4], c[8]].map((x) => +x.toFixed(6))).toEqual([0.5, 0, -0.5]);
    expect([c[2], c[6], c[10]].map((x) => +x.toFixed(6))).toEqual([0.2, 0.1, 0]);
    // one copy is the curve's start
    const one = layout(el({ distribution: "curve", count: 1, spread: 2, position: 0, positionCurve: [0.5, 1], scaleCurve: [3, 1], scale: 0.1 }), 1, 0);
    expect(one[0]).toBeCloseTo(0, 6);
    expect(one[2]).toBeCloseTo(0.3, 6);
  });

  it("layoutFlareElement: count is held to LENS_FLARE_MAX_COUNT; autoRotate adds the axis's angle to rotation", () => {
    expect(layout(el({ count: 500, spread: 1 }))).toHaveLength(LENS_FLARE_MAX_COUNT * LENS_FLARE_COPY_FLOATS);
    expect(layout(el({ count: 0 }))).toEqual([]);
    const plain = layout(el({ rotation: 90 }), 0, 1);
    expect(plain[3]).toBeCloseTo(Math.PI / 2, 6);
    const auto = layout(el({ rotation: 90, autoRotate: true }), 0, 1);
    expect(auto[3]).toBeCloseTo(Math.PI, 6);
    expect(layout(el({ autoRotate: true }), 1, 0)[3]).toBeCloseTo(0, 6);
    // a short array takes what fits
    const out = new Float32Array(10);
    expect(layoutFlareElement(el({ count: 5 }), 1, 0, 1, out, 2)).toBe(2);
  });

  it("lensFlareFade: the distance fade from start to end; none when start ≥ end; the screen-edge fade reaches 0 at the edge", () => {
    const f = (d: [number, number], edge = 0) => ({ distanceFade: d, screenEdgeFade: edge });
    expect(lensFlareFade(f([10, 20]), 5, 0, 0)).toBe(1);
    expect(lensFlareFade(f([10, 20]), 10, 0, 0)).toBe(1);
    expect(lensFlareFade(f([10, 20]), 15, 0, 0)).toBeCloseTo(0.5, 6);
    expect(lensFlareFade(f([10, 20]), 20, 0, 0)).toBe(0);
    expect(lensFlareFade(f([10, 20]), 99, 0, 0)).toBe(0);
    expect(lensFlareFade(f([20, 20]), 99, 0, 0)).toBe(1);
    expect(lensFlareFade(f([30, 10]), 20, 0, 0)).toBe(1);
    // edge fade 0.2 of the half-size: full inside 0.8, 0 at 1, either axis
    expect(lensFlareFade(f([0, 0], 0.2), 0, 0.5, 0.5)).toBe(1);
    expect(lensFlareFade(f([0, 0], 0.2), 0, 0.9, 0)).toBeCloseTo(0.5, 6);
    expect(lensFlareFade(f([0, 0], 0.2), 0, 0, -0.9)).toBeCloseTo(0.5, 6);
    expect(lensFlareFade(f([0, 0], 0.2), 0, 1, 0)).toBe(0);
    expect(lensFlareFade(f([0, 0], 0.2), 0, -3, 0)).toBe(0);
    expect(lensFlareFade(f([0, 0], 0), 0, 1, 0)).toBe(1);
    // the two fades multiply
    expect(lensFlareFade(f([10, 20], 0.2), 15, 0.9, 0)).toBeCloseTo(0.25, 6);
  });

  it("lensFlareLightScale: min(1, luminance), 0 for negative and NaN", () => {
    expect(lensFlareLightScale(0.25)).toBe(0.25);
    expect(lensFlareLightScale(1)).toBe(1);
    expect(lensFlareLightScale(4000)).toBe(1);
    expect(lensFlareLightScale(Infinity)).toBe(1);
    expect(lensFlareLightScale(0)).toBe(0);
    expect(lensFlareLightScale(-2)).toBe(0);
    expect(lensFlareLightScale(NaN)).toBe(0);
  });

  it("allocates nothing: layout writes into the caller's array, and leaves the element alone", () => {
    const e = el({ count: 4, distribution: "random", spread: 1, seed: 3 });
    const before = JSON.stringify(e);
    const out = new Float32Array(16);
    layoutFlareElement(e, 0.3, 0.3, 1, out, 0);
    const first = Array.from(out);
    layoutFlareElement(e, 0.3, 0.3, 1, out, 0);
    expect(Array.from(out)).toEqual(first);
    expect(JSON.stringify(e)).toBe(before);
  });
});
