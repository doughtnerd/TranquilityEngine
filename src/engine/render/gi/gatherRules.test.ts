// ADR 0784 §6 (T33–T38): the screen gather's rules, run as JavaScript (the same KSL compiles into the view kernels,
// naga-validated, and to GLSL): probe placement's jitter and plane weight, the adaptive test, ray guiding's chances and
// stratified pick, the screen trace's depth test, the probe filter's angle weight, rough specular's blend and the
// temporal filter's history weight.
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { GATHER_RULES } from "./gather";
import { GATHER_HISTORY_RULES, GI_HISTORY_DEPTH_TOLERANCE } from "./gatherHistory";
import { GI_FILTER_ANGLE, PROBE_FILTER_RULES } from "./probeFilter";
import { GI_RAY_TEXELS, PROBE_RAY_RULES } from "./probeRayMath";
import { PROBE_TRACE_RULES } from "./probeTrace";
import { GI_ADAPTIVE_THRESHOLD, GI_PLANE_TOLERANCE, SCREEN_PROBE_RULES } from "./screenProbes";
import { GI_WORLD_RULES } from "./worldRules";

const ALL = shaderSource(GI_WORLD_RULES, SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_TRACE_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES);
const rules = ALL.js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const jitter = f<(cell: number, frame: number, pixels: number) => number[]>("giProbeJitter");
const plane = f<(p: number[], n: number[], q: number[], depth: number) => number>("giPlaneWeight");
const needsAdaptive = f<(sum: number) => boolean>("giNeedsAdaptive");
const pdf = f<(importance: number, sum: number, facing: boolean, count: number, guide: number) => number>("giRayPdf");
const importance = f<(cosine: number, luminance: number, solidAngle: number) => number>("giRayImportance");
const facing = f<(cosine: number) => boolean>("giRayFacing");
const stratum = f<(r: number, n: number, u: number) => number>("giRayStratum");
const pick = f<(cdf: number[], x: number) => number>("giRayPick");
const screenHit = f<(ray: number, scene: number, thickness: number) => number>("giScreenHit");
const thickness = f<(step: number, depth: number) => number>("giScreenThickness");
const angleWeight = f<(cos: number) => number>("giFilterAngleWeight");
const roughBlend = f<(roughness: number, max: number) => number>("giRoughSpecularBlend");
const gatherJitter = f<(pixel: number, frame: number, pixels: number) => number[]>("giGatherJitter");
const historyWeight = f<(expected: number, kept: number, frames: number, max: number, valid: boolean) => number>("giHistoryWeight");

describe("the screen gather's rules (ADR 0784 §6)", () => {
  it("places a grid probe on a pixel of its cell, a different one from frame to frame (T33)", () => {
    const seen = new Set<string>();
    for (let frame = 0; frame < 32; frame++) {
      const [x, y] = jitter(17, frame, 16);
      expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(16);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(16);
      seen.add(`${x},${y}`);
    }
    expect(seen.size).toBeGreaterThan(20);
    // Neighbouring cells don't move together.
    expect(jitter(17, 3, 16)).not.toEqual(jitter(18, 3, 16));
  });

  it("weighs a probe by its distance off the pixel's plane, gone at the tolerance; adaptive probes go where the sum is low (T33)", () => {
    const n = [0, 0, -1];
    expect(plane([0, 0, 10], n, [1, 1, 10], 10)).toBe(1); // on the plane, wherever along it
    expect(plane([0, 0, 10], n, [0, 0, 10 + 10 * GI_PLANE_TOLERANCE * 0.5], 10)).toBeCloseTo(0.5);
    expect(plane([0, 0, 10], n, [0, 0, 10 + 10 * GI_PLANE_TOLERANCE], 10)).toBe(0);
    expect(plane([0, 0, 10], n, [0, 0, 30], 10)).toBe(0); // a wall behind the pixel's surface
    expect(needsAdaptive(GI_ADAPTIVE_THRESHOLD * 0.9)).toBe(true);
    expect(needsAdaptive(1)).toBe(false);
  });

  it("gives every facing texel a chance, none below the horizon, and more to the bright ones once guided (T34)", () => {
    const cos = Array.from({ length: GI_RAY_TEXELS }, (_, i) => Math.cos((i / GI_RAY_TEXELS) * Math.PI));
    const lum = cos.map((_, i) => (i === 5 ? 100 : 1)); // a sign in texel 5
    const imp = cos.map((c, i) => importance(c, lum[i]!, 0.2));
    const sum = imp.reduce((a, b) => a + b, 0);
    const faces = cos.map((c) => facing(c));
    const count = faces.filter(Boolean).length;
    const chances = cos.map((_, i) => pdf(imp[i]!, sum, faces[i]!, count, 0.75));
    expect(chances.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    for (let i = 0; i < GI_RAY_TEXELS; i++) {
      if (faces[i]) expect(chances[i]).toBeGreaterThan(0);
      else expect(chances[i]).toBe(0);
    }
    expect(chances[5]).toBeGreaterThan(10 * chances[6]!);
    // Without history: uniform over the facing texels.
    const flat = cos.map((_, i) => pdf(0, 0, faces[i]!, count, 0.75));
    expect(new Set(flat.filter((c) => c > 0)).size).toBe(1);
    expect(importance(-0.5, 100, 0.2)).toBe(0);
  });

  it("picks texels in proportion to their chance through stratified points of the CDF, never one without a chance (T34)", () => {
    const chances = [0.5, 0, 0.25, 0.125, 0.125, ...Array(GI_RAY_TEXELS - 5).fill(0)];
    let run = 0;
    const cdf = chances.map((c) => (run += c));
    const counts = new Array(GI_RAY_TEXELS).fill(0);
    const n = 32;
    for (let r = 0; r < n; r++) counts[pick(cdf, stratum(r, n, 0.37))]++;
    expect(counts.slice(0, 5)).toEqual([16, 0, 8, 4, 4]);
    expect(stratum(0, 32, 0)).toBe(0);
    expect(stratum(31, 32, 0.999)).toBeLessThan(1);
  });

  it("calls a screen-trace step in front, a hit within the thickness, or occluded behind it (T35)", () => {
    expect(screenHit(9.9, 10, 0.2)).toBe(0);
    expect(screenHit(10.1, 10, 0.2)).toBe(1);
    expect(screenHit(10.5, 10, 0.2)).toBe(2);
    expect(thickness(0.1, 10)).toBeCloseTo(0.15);
    expect(thickness(0.01, 10)).toBeCloseTo(0.15); // 1.5 % of the depth at least
  });

  it("reuses a neighbour's texel when its hit is seen in the same direction, not past the filter's angle (T36)", () => {
    expect(angleWeight(1)).toBe(1);
    expect(angleWeight(Math.cos(GI_FILTER_ANGLE / 2))).toBeGreaterThan(0);
    expect(angleWeight(Math.cos(GI_FILTER_ANGLE))).toBeCloseTo(0, 6);
    expect(angleWeight(0)).toBe(0);
  });

  it("blends rough specular from the texel lobe to the cosine lobe above the traced roughness, and jitters the lookup (T37)", () => {
    expect(roughBlend(0.2, 0.4)).toBe(0);
    expect(roughBlend(0.4, 0.4)).toBe(0);
    expect(roughBlend(0.7, 0.4)).toBeCloseTo(0.5);
    expect(roughBlend(1, 0.4)).toBe(1);
    for (let p = 0; p < 50; p++) for (const v of gatherJitter(p, 3, 16)) expect(Math.abs(v)).toBeLessThanOrEqual(4);
    expect(gatherJitter(10, 3, 16)).not.toEqual(gatherJitter(10, 4, 16));
  });

  it("keeps history as a running mean, rejected off screen, on a reset and where the surface's depth moved (T38)", () => {
    expect(historyWeight(10, 10, 0, 16, true)).toBe(0); // no frames yet
    expect(historyWeight(10, 10, 1, 16, true)).toBeCloseTo(0.5);
    expect(historyWeight(10, 10, 3, 16, true)).toBeCloseTo(0.75);
    expect(historyWeight(10, 10, 100, 16, true)).toBeCloseTo(15 / 16);
    expect(historyWeight(10, 10, 3, 16, false)).toBe(0);
    expect(historyWeight(10, 10 * (1 + GI_HISTORY_DEPTH_TOLERANCE * 2), 3, 16, true)).toBe(0);
    expect(historyWeight(10, 0, 3, 16, true)).toBe(0); // the sky held no history
  });

  it("translates to GLSL and WGSL", () => {
    for (const r of [SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_TRACE_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES]) {
      expect(r.text("glsl").length).toBeGreaterThan(0);
      expect(r.text("wgsl").length).toBeGreaterThan(0);
    }
  });
});
