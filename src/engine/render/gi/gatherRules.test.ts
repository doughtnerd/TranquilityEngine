// ADR 0784 §6 (T33–T38): the screen gather's rules, run as JavaScript (the same KSL compiles into the view kernels,
// naga-validated, and to GLSL): probe placement's jitter and plane weight, the adaptive test, ray guiding's chances and
// stratified pick, the screen trace's depth test, the probe filter's angle weight, rough specular's blend and the
// temporal filter's history weight.
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { GATHER_RULES } from "./gather";
import { GATHER_HISTORY_RULES, GI_HISTORY_DEPTH_TOLERANCE, GI_WORLD_PROBE_SAMPLE } from "./gatherHistory";
import { PROBE_OCT_SIZE } from "./layout";
import { octBorderSource, octEncode, octTexelDirection, octTexelSolidAngle, projectOctToL1 } from "./octahedral";
import { GI_FILTER_ANGLE, PROBE_FILTER_RULES } from "./probeFilter";
import { PROBE_MEMORY_RULES } from "./probeMemory";
import { GI_RAY_TEXELS, PROBE_RAY_RULES } from "./probeRayMath";
import { PROBE_TRACE_RULES } from "./probeTrace";
import { GI_ADAPTIVE_THRESHOLD, GI_PLANE_TOLERANCE, SCREEN_PROBE_RULES } from "./screenProbes";
import { SCREEN_PROBE_IRRADIANCE_SIZE } from "./viewLayout";
import { GI_WORLD_RULES } from "./worldRules";

const ALL = shaderSource(GI_WORLD_RULES, SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_TRACE_RULES, PROBE_MEMORY_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES);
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
const fieldStartLift = f<(voxel: number, cosine: number, resume: number) => number>("giFieldStartLift");
const angleWeight = f<(cos: number) => number>("giFilterAngleWeight");
const irradianceLookup = f<(oct: number[], size: number) => number[]>("giIrradianceLookup");
const roughBlend = f<(roughness: number, max: number) => number>("giRoughSpecularBlend");
const gatherJitter = f<(pixel: number, frame: number, pixels: number) => number[]>("giGatherJitter");
const historyStands = f<(expected: number, kept: number) => boolean>("giHistoryStands");
const historyWeight = f<(frames: number, max: number, counts: number) => number>("giHistoryWeight");
const historyFrames = f<(frames: number, max: number, change: number) => number>("giHistoryFrames");
const texelMemory = f<(rays: number, change: number, borrowed: boolean) => number>("giTexelMemory");
const texelShare = f<(memory: number, rays: number) => number>("giTexelShare");
const guideLuminance = f<(own: number, around: number) => number>("giGuideLuminance");
const dither = f<(c: number[], u: number) => number[]>("giDitherRadiance");
const packRadiance = f<(c: number[]) => number>("giPackRadiance");
const unpackRadiance = f<(word: number) => number[]>("giUnpackRadiance");
const lightChange = f<(now: number, memory: number, squares: number[], probes: number, smoothed: boolean) => number>("giLightChange");
const lightDrift = f<(now: number, shown: number, squares: number[], probes: number, maxFrames: number) => number>("giLightDrift");
const pictureChange = f<(change: number, drift: number, maxFrames: number) => number>("giPictureChange");
const shownLight = f<(shown: number, light: number, change: number, maxFrames: number) => number>("giShownLight");
const adaptiveShare = f<(offset: number[], cell: number) => number>("giAdaptiveShare");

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

  it("reads a probe's irradiance map bilinearly, close to the integral of its 64 directions at every normal, where L1 SH spread a low sun round (T36–T37)", () => {
    // A golden-hour sky: a dim dome and a bright glow round a sun 6° above the horizon, no light from below.
    const sun = [-0.995, 0.1, 0];
    const radiance = (d: number[]) => (d[1]! <= 0 ? 0 : 0.2 + 40 * Math.max(0, d[0]! * sun[0]! + d[1]! * sun[1]! + d[2]! * sun[2]!) ** 32);
    const n = PROBE_OCT_SIZE, texels: { d: number[]; L: number; sa: number }[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const d = [...octTexelDirection(i, j, n, [0, 0, 0])];
      texels.push({ d, L: radiance(d), sa: octTexelSolidAngle(i, j, n) });
    }
    // The reference, and what the filter writes at each texel: the 64 directions against the normal, over π.
    const exact = (m: number[]) => texels.reduce((sum, t) => sum + t.L * Math.max(0, t.d[0]! * m[0]! + t.d[1]! * m[1]! + t.d[2]! * m[2]!) * t.sa, 0) / Math.PI;
    const size = SCREEN_PROBE_IRRADIANCE_SIZE, row = size + 2;
    const map = Array.from({ length: row * row }, (_, t) => {
      const [i, j] = octBorderSource(t % row, Math.floor(t / row), size, [0, 0]);
      return exact([...octTexelDirection(i - 1, j - 1, size, [0, 0, 0])]);
    });
    const read = (m: number[]) => {
      const [x, y, fx, fy] = irradianceLookup([...octEncode(m[0]!, m[1]!, m[2]!, [0, 0])], size) as [number, number, number, number];
      const at = x + y * row;
      const lerp = (a: number, b: number, w: number) => a + (b - a) * w;
      return lerp(lerp(map[at]!, map[at + 1]!, fx), lerp(map[at + row]!, map[at + row + 1]!, fx), fy);
    };
    const shOf = new Float32Array(12);
    projectOctToL1(new Float32Array(texels.flatMap((t) => [t.L, t.L, t.L])), n, shOf);
    const l1 = (m: number[]) => Math.max(0, shOf[0]! + shOf[1]! * m[0]! + shOf[2]! * m[1]! + shOf[3]! * m[2]!);
    const peak = exact([-1, 0, 0]);
    const r = Math.SQRT1_2;
    // Facing the sun, turned away, the side walls (twice: the octahedron's seam lies under the horizon), roofs, the ground.
    for (const m of [[-1, 0, 0], [1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [-r, r, 0], [r, r, 0], [0, r, -r], [0, -1, 0], [r, 0, -r], [-r, -0.2, r]]) {
      const len = Math.hypot(m[0]!, m[1]!, m[2]!), u = m.map((v) => v / len);
      expect(Math.abs(read(u) - exact(u)), `normal ${u}`).toBeLessThan(0.07 * peak);
    }
    // L1 lit the side walls with three times their light (the golden-hour village's flat, bright shaded fronts) and
    // gave the ground light from below; the map's error is a fraction of that, on the terminator's kink.
    const wall = [0, 0, 1];
    expect(l1(wall)).toBeGreaterThan(2.5 * exact(wall));
    expect(Math.abs(read(wall) - exact(wall))).toBeLessThan(0.4 * Math.abs(l1(wall) - exact(wall)));
    expect(read([0, -1, 0])).toBeLessThan(0.01 * peak);
  });

  it("blends rough specular from the texel lobe to the cosine lobe above the traced roughness, and jitters the lookup (T37)", () => {
    expect(roughBlend(0.2, 0.4)).toBe(0);
    expect(roughBlend(0.4, 0.4)).toBe(0);
    expect(roughBlend(0.7, 0.4)).toBeCloseTo(0.5);
    expect(roughBlend(1, 0.4)).toBe(1);
    for (let p = 0; p < 50; p++) for (const v of gatherJitter(p, 3, 16)) expect(Math.abs(v)).toBeLessThanOrEqual(4);
    expect(gatherJitter(10, 3, 16)).not.toEqual(gatherJitter(10, 4, 16));
  });

  it("keeps history as a running mean of the frames, where the surface's depth didn't move (T38)", () => {
    expect(historyWeight(0, 16, 1)).toBe(0); // no frames yet
    expect(historyWeight(1, 16, 1)).toBeCloseTo(0.5);
    expect(historyWeight(3, 16, 1)).toBeCloseTo(0.75);
    expect(historyWeight(100, 16, 1)).toBeCloseTo(15 / 16);
    expect(historyStands(10, 10)).toBe(true);
    expect(historyStands(10, 10 * (1 + GI_HISTORY_DEPTH_TOLERANCE * 0.9))).toBe(true);
    expect(historyStands(10, 10 * (1 + GI_HISTORY_DEPTH_TOLERANCE * 2))).toBe(false);
    expect(historyStands(10, 0)).toBe(false); // the sky held no history
  });

  it("lets the frames a screen probe stood for a pixel outweigh those it fell back to the world probes, and still follows a light those alone show (K105)", () => {
    /** The mean of frames of light `probed` (a screen probe) or `fallback`, one in `every` probed. */
    const settle = (frames: number, every: number, probed: number, fallback: number, start = 0) => {
      let value = start, n = start ? 16 : 0;
      for (let i = 0; i < frames; i++) {
        const isProbed = every > 0 && i % every === every - 1, counts = isProbed ? 1 : GI_WORLD_PROBE_SAMPLE;
        const w = historyWeight(n, 16, counts);
        value = value * w + (isProbed ? probed : fallback) * (1 - w);
        n = Math.min(n + counts, 16);
      }
      return value;
    };
    expect(settle(200, 1, 1, 0)).toBeCloseTo(1, 6);
    // A pixel beside an edge, missed by the jittered probes one frame in two (one in ten is the far wall's mean).
    expect(settle(400, 2, 1, 0)).toBeGreaterThan(0.85);
    // Its first frame a fallback, the next a probe's: that one takes over at once.
    expect(settle(2, 2, 1, 0)).toBeGreaterThan(0.9);
    // Never a probe: the light went out, and it follows within some seconds.
    expect(settle(400, 0, 1, 0, 1)).toBeLessThan(0.1);
  });

  it("keeps a texel as the mean of its rays, tries the directions around a lamp, and forgets with a change of the light (K114)", () => {
    // Rays one at a time: every one counts the same until the memory is full.
    let held = 0, mean = 0;
    for (let k = 1; k <= 12; k++) {
      mean += (k - mean) * texelShare(texelMemory(held, 0, false), 1);
      held++;
      expect(mean).toBeCloseTo((k + 1) / 2, 6);
    }
    expect(texelShare(texelMemory(16, 1, false), 1)).toBe(1); // the light changed: this frame's rays alone
    expect(texelMemory(16, 0, true)).toBeLessThan(texelMemory(16, 0, false)); // another probe's
    expect(guideLuminance(0, 12)).toBeGreaterThan(1); // all its rays missed the lamp beside it
    expect(guideLuminance(12, 1)).toBe(12);
    // A mean packed again each frame, moved by less than the packed word's step: dithered it follows, right on average.
    for (const value of [0.3, 0.3021, 0.3043]) {
      const words = Array.from({ length: 256 }, (_, k) => unpackRadiance(packRadiance(dither([value, value, value], (k + 0.5) / 256))));
      for (const channel of [0, 1, 2]) expect(Math.abs(words.reduce((a, c) => a + c[channel]!, 0) / 256 / value - 1)).toBeLessThan(0.002);
    }
  });

  it("finds a change of the light past the probes' own disagreement, and then drops the history (K114)", () => {
    /** What nine probes' sums, each [found now, remembered], say. */
    const say = <T>(probes: number[][], rule: (now: number, memory: number, squares: number[], probes: number) => T): T => {
      const mean = (of: (now: number, memory: number) => number) => probes.reduce((a, p) => a + of(p[0]!, p[1]!), 0) / probes.length;
      return rule(mean((n) => n), mean((_, m) => m), [mean((n, m) => (n - m) ** 2), mean((n, m) => (n - m) * m), mean((_, m) => m * m)], probes.length);
    };
    const change = (probes: number[][], smoothed = false) => say(probes, (a, b, c, d) => lightChange(a, b, c, d, smoothed)), drift = (probes: number[][]) => say(probes, (a, b, c, d) => lightDrift(a, b, c, d, 32));
    const noise = [0.7, 1.3, 1, 1.2, 0.8, 1.25, 0.75, 1.1, 0.9];
    expect(change(noise.map((n) => [n, 1]))).toBe(0); // no more than they disagree by
    expect(change(noise.map((n) => [n * 0.2, 1]))).toBe(1); // the lamp went out
    expect(change(noise.map((n) => [n * 3, 1]))).toBe(1); // and on
    // Out beside some of the probes, whose light it was most of: the gaps differ widely, the share lost does not.
    expect(change([5, 4, 3, 0.6, 0.5, 0.4, 0.4, 0.3, 0.3].map((m) => [m * 0.5, m]))).toBe(1);
    expect(change([[0.2, 1]])).toBeGreaterThan(0.5); // alone: past a lone probe's noise
    expect(change([[0.75, 1]])).toBe(0);
    // A tenth less light shows in the smoothed sums only, whose noise is small.
    const tenth = noise.map((n) => [1 + (n - 1) * 0.1 - 0.1, 1]);
    expect(change(tenth)).toBe(0);
    expect(change(tenth, true)).toBeGreaterThan(0.15);
    // A fifth less light is no change past a frame's noise, but one between the light the probes hold, whose noise is
    // small, and what the pixels show of it: the history is let go of but for ten frames (K143).
    const held = noise.map((n) => 1 + (n - 1) * 0.1), less = held.map((n) => [n - 0.2, 1]);
    expect(drift(less)).toBeCloseTo(1 - 10 / 32, 5);
    expect(drift(held.map((n) => [n, 1]))).toBe(0);
    expect(drift(held.map((n) => [n * 0.05, 1]))).toBeCloseTo(1 - 10 / 32, 5); // never fewer
    expect(drift(noise.map((n) => [n - 0.2, 1]))).toBe(0); // where the probes disagree as widely, a mean is needed
    expect(lightDrift(0, 0, [0, 0, 0], 1, 32)).toBe(0);
    // What was found is faded to over two frames at least, so that it has no edge beside what only drifts.
    expect([pictureChange(0, 0.5, 32), pictureChange(0.6, 0.5, 32), pictureChange(1, 0.5, 32), pictureChange(1, 0, 1)]).toEqual([0.5, 0.6, 30 / 32, 0]);
    // What a history of 32 frames shows of a light that went from 1 to 0, and of one found to have changed.
    expect([shownLight(-1, 1, 0, 32), shownLight(1, 0, 0, 32), shownLight(1, 0, 0.5, 32), shownLight(1, 0, 1, 32)]).toEqual([1, 31 / 32, 15 / 16, 0]);
    expect([0, 0.5, 1].map((c) => historyFrames(32, 32, c))).toEqual([32, 16, 0]);
  });

  it("hears the adaptive probes of the cells around a pixel's own, less with distance, none that those cells don't hold (K105)", () => {
    expect(adaptiveShare([0, 0], 8)).toBe(1);
    expect(adaptiveShare([4.5, 0], 8)).toBeCloseTo(0.5);
    expect(adaptiveShare([-4.5, 4.5], 8)).toBeCloseTo(0.25);
    // The kernel reads the 3 x 3 cells around the pixel's: a probe of any other has no share, so none cuts in or out.
    for (let pixel = 0; pixel < 8; pixel++) {
      for (let probe = -16; probe < 24; probe++) {
        const read = Math.abs(Math.floor(probe / 8)) <= 1;
        if (!read) expect(adaptiveShare([probe - pixel, 0], 8)).toBe(0);
        else if (Math.abs(probe - pixel) <= 8) expect(adaptiveShare([0, probe - pixel], 8)).toBeGreaterThan(0);
      }
    }
  });

  it("starts the field's march outside the sheet the ray leaves, less what the screen trace already took it away", () => {
    expect(fieldStartLift(0.2, 1, 0)).toBeCloseTo(0.1); // straight off the surface: out of the half voxel
    expect(fieldStartLift(0.2, 0.1, 0)).toBeCloseTo(0.1); // a grazing ray too: it would run inside the sheet
    expect(fieldStartLift(0.2, 1, 0.04)).toBeCloseTo(0.06);
    expect(fieldStartLift(0.2, 0.5, 1)).toBe(0); // the screen trace took it clear
    expect(fieldStartLift(0.8, -0.5, 1)).toBeCloseTo(0.4); // into the surface: the lift alone
  });

  it("translates to GLSL and WGSL", () => {
    for (const r of [SCREEN_PROBE_RULES, PROBE_RAY_RULES, PROBE_TRACE_RULES, PROBE_MEMORY_RULES, PROBE_FILTER_RULES, GATHER_RULES, GATHER_HISTORY_RULES]) {
      expect(r.text("glsl").length).toBeGreaterThan(0);
      expect(r.text("wgsl").length).toBeGreaterThan(0);
    }
  });
});
