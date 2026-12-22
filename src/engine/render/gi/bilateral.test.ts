// ADR 0784 §7 (T45), ADR 0821 gap 14: the bilateral pass's rules, run as JavaScript (the same KSL compiles into the
// view kernels, naga-validated, and to GLSL): how much of the filter a pixel takes (a traced reflection's, by how new or
// noisy; the gather's diffuse, by how new alone), and a neighbour's weight.
import { describe, expect, it } from "vitest";
import { BILATERAL_RULES, GI_BILATERAL_DEVIATION, GI_BILATERAL_FRAMES } from "./bilateral";

const rules = BILATERAL_RULES.js();
const fresh = rules.fn("giFreshAmount") as unknown as (frames: number) => number;
const amount = rules.fn("giBilateralAmount") as unknown as (frames: number, deviation: number) => number;
const weight = rules.fn("giBilateralWeight") as unknown as (distance2: number, depthGap: number, normalCos: number, lumaGap: number) => number;

describe("the bilateral pass's rules (ADR 0784 T45, ADR 0821 gap 14)", () => {
  it("filters a new history whole, fading out by GI_BILATERAL_FRAMES frames, unless the neighbourhood is noisy", () => {
    expect(amount(1, 0)).toBe(1);
    expect(amount(2, 0)).toBeCloseTo(2 / 3, 6);
    expect(amount(GI_BILATERAL_FRAMES, 0)).toBe(0);
    expect(amount(16, 0)).toBe(0);
    // An old history in a noisy neighbourhood: none at the threshold, all of it at twice.
    expect(amount(16, GI_BILATERAL_DEVIATION)).toBe(0);
    expect(amount(16, GI_BILATERAL_DEVIATION * 1.5)).toBeCloseTo(0.5, 6);
    expect(amount(16, GI_BILATERAL_DEVIATION * 2)).toBe(1);
    expect(amount(2, GI_BILATERAL_DEVIATION * 2)).toBe(1);
  });

  it("gives the gather's diffuse the newness alone: whole on a history's first frame, a third less each frame, none from GI_BILATERAL_FRAMES on", () => {
    expect(fresh(1)).toBe(1);
    expect(fresh(2)).toBeCloseTo(2 / 3, 6);
    expect(fresh(3)).toBeCloseTo(1 / 3, 6);
    expect(fresh(GI_BILATERAL_FRAMES)).toBe(0);
    expect(fresh(16)).toBe(0);
    expect(fresh(256)).toBe(0); // reference mode's cap
    // A history read between two pixels holds a part frame; a pixel without one (0) is as new as can be.
    expect(fresh(1.5)).toBeCloseTo(5 / 6, 6);
    expect(fresh(0)).toBe(1);
    // The reflections' amount is this where the neighbourhood is quiet.
    for (let frames = 1; frames <= 16; frames++) expect(amount(frames, 0)).toBe(fresh(frames));
    // Whole frames with any of the filter: 1 to GI_BILATERAL_FRAMES - 1, which is how long a view runs the diffuse's
    // pass after a reset (`viewPass.ts`; `create.test.ts` counts them).
    const filtered = Array.from({ length: 32 }, (_, k) => k + 1).filter((frames) => fresh(frames) > 0);
    expect(filtered).toEqual(Array.from({ length: GI_BILATERAL_FRAMES - 1 }, (_, k) => k + 1));
  });

  it("weighs a neighbour by distance, and drops it across a depth or normal edge, less across a luminance gap", () => {
    const near = weight(1, 0, 1, 0), far = weight(8, 0, 1, 0);
    expect(near).toBeCloseTo(Math.exp(-1 / 4.5), 6);
    expect(far).toBeLessThan(near);
    expect(weight(1, 0.05, 1, 0)).toBe(0);
    expect(weight(1, 0, 0.9, 0)).toBe(0);
    expect(weight(1, 0.025, 1, 0)).toBeCloseTo(near / 2, 6);
    expect(weight(1, 0, 1, 1)).toBeCloseTo(near / 5, 6);
  });

  it("translates to GLSL and WGSL", () => {
    expect(BILATERAL_RULES.text("glsl").length).toBeGreaterThan(0);
    expect(BILATERAL_RULES.text("wgsl").length).toBeGreaterThan(0);
  });
});
