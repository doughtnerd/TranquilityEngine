// ADR 0783 §5 (T16): the filters' maths through the JavaScript twin of their KSL (YCoCg and the history clamp, how
// far it reaches and the noise that says so, the history's length by confidence and by a change, what lights that went or
// came change of it, where a highlight was and how long its history stays sharp, which history taps agree, the octahedral normal, the environment BRDF that demodulates specular, when and how the spatial filter taps, its edge-stopping weights); the kernel at every quality
// (its taps), its outputs as storage textures, and its CPU side: histories swapped every frame, nothing made after.
import { describe, expect, it } from "vitest";
import { bindGroupLayoutEntries } from "../gpuKernels/webgpu";
import { MANY_LIGHTS_TIERS, type ManyLightsLevel } from "../lights/manyLightRules";
import { CHANGED_HISTORY, Denoise, denoiseKernel, DENOISE_MATH, GEOMETRY_BYTES, HISTORY_BYTES, MAX_HISTORY, MIN_HISTORY, type DenoiseInputs } from "./denoise";
import { fakeGpu } from "./fakeGpu.testSupport";

type F = (...a: (number | boolean | number[])[]) => unknown;
const js = DENOISE_MATH.js();
const toY = js.fn("mlToYCoCg") as F as (c: number[]) => number[];
const fromY = js.fn("mlFromYCoCg") as F as (c: number[]) => number[];
const clampExtent = js.fn("mlClampExtent") as F as (mean: number[], sigma: number[], gamma: number, noise: number, taps: number) => number[];
const clampHistory = js.fn("mlClampHistory") as F as (h: number[], mean: number[], extent: number[]) => number[];
const clampDistance = js.fn("mlClampDistance") as F as (h: number[], mean: number[], extent: number[]) => number;
const historyLength = js.fn("mlHistoryLength") as F as (p: number, c: number, valid: boolean, distance: number) => number;
const noiseStep = js.fn("mlNoiseStep") as F as (noise: number, sigma: number[], history: number[], current: number[], alpha: number) => number;
const unsureShare = js.fn("mlUnsureShare") as F as (missing: number[], unsure: number[], usual: number, noise: number) => number;
const relight = js.fn("mlRelight") as F as (history: number[], sure: number[], unsure: number[], share: number) => number[];
const relitNoise = js.fn("mlRelitNoise") as F as (noise: number, sigma: number[], before: number, after: number) => number;
const relitLength = js.fn("mlRelitLength") as F as (previous: number, noise: number, relit: number, sigma: number[], unsure: number[]) => number;
const imageShare = js.fn("mlImageShare") as F as (roughness: number) => number;
const highlightOffset = js.fn("mlHighlightOffset") as F as (apart: number[], moved: number[], ride: number, share: number) => number[];
const highlightRadius = js.fn("mlHighlightRadius") as F as (roughness: number, image: number, away: number, pixel: number) => number;
const readBlur = js.fn("mlReadBlur") as F as (at: number[]) => number;
const sharpFrames = js.fn("mlSharpFrames") as F as (blur: number, radius: number) => number;
const tapValid = js.fn("mlHistoryTapValid") as F as (e: number, s: number, n: number[], sn: number[]) => boolean;
const octEncode = js.fn("mlOctEncode") as F as (n: number[]) => number[];
const octDecode = js.fn("mlOctDecode") as F as (e: number[]) => number[];
const envBrdf = js.fn("mlEnvBrdf") as F as (f0: number[], f90: number, nv: number, r: number) => number[];
const spatialNeeded = js.fn("mlSpatialNeeded") as F as (len: number, rv: number) => boolean;
const tapOffset = js.fn("mlTapOffset") as F as (i: number, taps: number, angle: number, radius: number) => number[];
const spatialWeight = js.fn("mlSpatialWeight") as F as (d: number, od: number, n: number[], on: number[], l: number, ol: number, s: number) => number;

const close = (a: number[], b: number[], digits = 5) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));

describe("the temporal filter's maths", () => {
  it("round-trips YCoCg", () => {
    close(fromY(toY([0.2, 0.5, 0.9])), [0.2, 0.5, 0.9]);
    close(toY([1, 1, 1]), [1, 0, 0]);
  });
  it("keeps a history inside the neighbourhood's reach, draws one outside in toward its mean, and drops one at twice the reach", () => {
    const mean = toY([1, 1, 1]), extent = [0.2, 0.1, 0.1];
    close(clampHistory([1.05, 1, 0.98], mean, extent), [1.05, 1, 0.98]);
    close(clampHistory([1.2, 1.2, 1.2], mean, extent), [1.2, 1.2, 1.2]);
    close(clampHistory([1.3, 1.3, 1.3], mean, extent), [1.1, 1.1, 1.1]);
    for (const level of [1.4, 8]) close(clampHistory([level, level, level], mean, extent), [1, 1, 1]);
  });
  it("draws a history in along the line to the mean, so its hue fades with its strength", () => {
    const mean = [0, 0, 0], history = toY([0.3, 0.9, 0.2]), extent = [0.5, 0.25, 0.25];
    const kept = toY(clampHistory(fromY(history), mean, extent));
    expect(kept[0]).toBeGreaterThan(0);
    close([kept[1]! / kept[0]!, kept[2]! / kept[0]!], [history[1]! / history[0]!, history[2]! / history[0]!]);
  });
  it("reaches as far as the neighbours differ, and past that what the pixel's own noise explains of their mean", () => {
    close(clampExtent([1, 0, 0], [0.4, 0.1, 0.05], 2, 0, 13), [0.8, 0.2, 0.1], 2);
    // Neighbours that agree by chance (their samples all missed one light) say nothing of the noise.
    close(clampExtent([1, 0, 0], [0, 0, 0], 2, 0.4, 13), [0.6, 0.6, 0.6], 2);
    // Fewer neighbours (a thin surface), a less certain mean.
    expect(clampExtent([1, 0, 0], [0, 0, 0], 2, 0.4, 3)[0]! / clampExtent([1, 0, 0], [0, 0, 0], 2, 0.4, 12)[0]!).toBeCloseTo(2, 1);
  });
  it("keeps the running deviation of the samples from the history, the neighbours' own on a new history", () => {
    expect(noiseStep(9, [0.3, 0.4, 0], [1, 1, 1], [5, 5, 5], 1)).toBeCloseTo(0.5, 6);
    let noise = 0;
    for (let f = 0; f < 2000; f++) noise = noiseStep(noise, [0, 0, 0], [1, 1, 1], f % 2 ? [1.5, 1.5, 1.5] : [0.5, 0.5, 0.5], 1 / 32);
    expect(noise).toBeCloseTo(0.5, 1);
    // Two lights as bright as each other and of other colours are noise too.
    expect(noiseStep(0, [0, 0, 0], [0.5, 0.5, 0.5], [1, 0.5, 0], 1 / 32)).toBeGreaterThan(0.05);
  });
  it("grows the history to 32 frames where samples came off the list, 8 where none did, and resets it", () => {
    expect(historyLength(5, 1, true, 0)).toBe(6);
    expect(historyLength(MAX_HISTORY, 1, true, 0)).toBe(MAX_HISTORY);
    expect(historyLength(20, 0, true, 0)).toBe(MIN_HISTORY);
    expect(historyLength(20, 0.5, true, 0)).toBe((MIN_HISTORY + MAX_HISTORY) / 2);
    expect(historyLength(20, 1, false, 0)).toBe(1);
  });
  it("shortens the history by how far outside the clamp it lay", () => {
    const mean = toY([1, 1, 1]), extent = [0.2, 0.2, 0.2];
    const lengthOf = (level: number): number => {
      const h = [level, level, level];
      return historyLength(MAX_HISTORY, 1, true, clampDistance(h, mean, extent));
    };
    expect(lengthOf(1.19)).toBe(MAX_HISTORY);
    expect(lengthOf(1.3)).toBeCloseTo((MAX_HISTORY + CHANGED_HISTORY) / 2, 6);
    expect(lengthOf(5)).toBe(CHANGED_HISTORY);
  });
  it("takes what lights that went gave out of the history, and never below none", () => {
    close(relight([1, 0.8, 0.6], [-0.4, -0.2, 0], [-0.2, -0.2, -0.4], 0.5), [0.5, 0.5, 0.4]);
    close(relight([0.1, 0.1, 0.1], [-0.4, 0, 0], [0, 0, 0], 0), [0, 0.1, 0.1]);
  });
  it("finds the share a pixel had of a light something may stand before: what the picture misses, else the usual", () => {
    expect(unsureShare([-0.3, -0.15, 0], [-0.6, -0.3, 0], 0.9, 0)).toBeCloseTo(0.5, 6);
    expect(unsureShare([0.2, 0.1, 0], [-0.6, -0.3, 0], 0.9, 0)).toBe(0);
    // A light the noise hides, and none at all.
    expect(unsureShare([-0.3, -0.3, -0.3], [-0.001, 0, 0], 0.7, 1)).toBeCloseTo(0.7, 3);
    expect(unsureShare([0, 0, 0], [0, 0, 0], 0.7, 0)).toBeCloseTo(0.7, 6);
  });
  it("takes the noise of what went with it, and has the neighbours' share for what came", () => {
    expect(relitNoise(0.4, [0, 0, 0], 2, 1)).toBeCloseTo(0.2, 6);
    expect(relitNoise(0.4, [9, 9, 9], 2, 0)).toBe(0);
    expect(relitNoise(0.1, [0.6, 0.8, 0], 1, 2)).toBeCloseTo(0.5, 6);
    expect(relitNoise(0.7, [0.6, 0.8, 0], 1, 2)).toBeCloseTo(0.7, 6);
  });
  it("counts the history for the frames its error is worth after that: all where the lights are sure, few where a share is guessed", () => {
    expect(relitLength(32, 0.4, 0.4, [0, 0, 0], [0, 0, 0])).toBeCloseTo(32, 4);
    expect(relitLength(32, 0.4, 0.04, [0, 0, 0], [0, 0, 0])).toBe(1);
    const guessed = relitLength(32, 0.4, 0.4, [0, 0, 0], [0.4, 0, 0]);
    expect(guessed).toBeGreaterThan(5);
    expect(guessed).toBeLessThan(10);
  });
  it("has a smooth surface's highlight move as the lamp's image does, a rough one's as the surface", () => {
    expect(imageShare(0)).toBe(1);
    expect(imageShare(1)).toBe(0);
    expect(imageShare(0.1)).toBeGreaterThan(0.98);
    for (let r = 0; r < 1; r += 0.05) expect(imageShare(r + 0.05)).toBeLessThan(imageShare(r));
  });
  it("finds a highlight beside its surface's pixel by the camera's motion, and a moving surface's by how far its image goes with it", () => {
    close(highlightOffset([-3, 1], [0, 0], 0, 1), [-3, 1]);
    close(highlightOffset([-3, 1], [0, 0], 0, 0.5), [-1.5, 0.5]);
    // Before a still camera a flat mirror that slides leaves its image where it was; a small ball takes it along.
    close(highlightOffset([0, 0], [4, 0], 0, 1), [-4, 0]);
    close(highlightOffset([0, 0], [4, 0], 1, 1), [0, 0]);
    // What is only rounding is none.
    expect(highlightOffset([0.005, 0.005], [0, 0], 0, 1)).toEqual([0, 0]);
  });
  it("holds a history read between pixels for no more frames than blur it by half the highlight's radius", () => {
    expect(readBlur([7, 3])).toBe(0);
    expect(readBlur([7.5, 3.5])).toBeCloseTo(0.5, 6);
    expect(sharpFrames(readBlur([7, 3]), 0.5)).toBe(MAX_HISTORY);
    const radius = 1.5, blur = readBlur([0.5, 0.25]), frames = sharpFrames(blur, radius);
    // A running mean over n frames holds light n − 1 frames old on average, blurred that often.
    expect(Math.sqrt((frames - 1) * blur)).toBeCloseTo(radius / 2, 5);
    expect(sharpFrames(0.5, 20)).toBe(MAX_HISTORY);
    // Wider for a rougher surface and an image farther behind it.
    expect(highlightRadius(0.2, 1, 5, 0.0015)).toBeGreaterThan(highlightRadius(0.1, 1, 5, 0.0015));
    expect(highlightRadius(0.1, 4, 5, 0.0015)).toBeGreaterThan(highlightRadius(0.1, 1, 5, 0.0015));
  });
  it("keeps a history tap only on the same surface", () => {
    expect(tapValid(10, 10.2, [0, 1, 0], [0, 1, 0])).toBe(true);
    expect(tapValid(10, 10.6, [0, 1, 0], [0, 1, 0])).toBe(false);
    expect(tapValid(10, 10, [0, 1, 0], [1, 0, 0])).toBe(false);
    expect(tapValid(10, 0, [0, 1, 0], [0, 1, 0])).toBe(false);
  });
  it("round-trips normals through the octahedral encoding, on both hemispheres", () => {
    for (const n of [
      [0, 0, 1],
      [0, 0, -1],
      [0.6, 0, -0.8],
      [-0.48, 0.6, 0.64],
      [0.36, -0.48, -0.8],
    ]) {
      const e = octEncode(n);
      expect(Math.max(Math.abs(e[0]!), Math.abs(e[1]!))).toBeLessThanOrEqual(1 + 1e-9);
      close(octDecode(e), n, 6);
    }
  });
  it("demodulates specular by Karis' environment BRDF: F0 at normal incidence for smooth surfaces", () => {
    const smooth = envBrdf([0.04, 0.04, 0.04], 1, 1, 0);
    expect(smooth[0]).toBeGreaterThan(0.03);
    expect(smooth[0]).toBeLessThan(0.06);
    const metal = envBrdf([0.9, 0.6, 0.2], 1, 0.8, 0.3);
    expect(metal[0]).toBeGreaterThan(metal[1]!);
    expect(metal[1]).toBeGreaterThan(metal[2]!);
    // Never zero: it divides.
    expect(Math.min(...envBrdf([0, 0, 0], 0, 1, 1))).toBeGreaterThanOrEqual(0.001);
  });
});

describe("the spatial filter's maths", () => {
  it("runs where the history is young or noisy", () => {
    expect(spatialNeeded(2, 0)).toBe(true);
    expect(spatialNeeded(10, 0.5)).toBe(true);
    expect(spatialNeeded(10, 0.1)).toBe(false);
  });
  it("taps a Vogel disc within its radius, rotated by the angle", () => {
    for (let i = 0; i < 12; i++) expect(Math.hypot(...tapOffset(i, 12, 0.3, 4))).toBeLessThanOrEqual(4 + 1e-9);
    const a = tapOffset(3, 8, 0, 2);
    const b = tapOffset(3, 8, Math.PI, 2);
    close(b, [-a[0]!, -a[1]!]);
  });
  it("stops at depth steps, creases and luminance edges", () => {
    const n = [0, 1, 0];
    expect(spatialWeight(10, 10, n, n, 1, 1, 0.1)).toBeCloseTo(1, 6);
    expect(spatialWeight(10, 11, n, n, 1, 1, 0.1)).toBeLessThan(0.01);
    expect(spatialWeight(10, 10, n, [0.7071, 0.7071, 0], 1, 1, 0.1)).toBeLessThan(0.01);
    expect(spatialWeight(10, 10, n, n, 1, 5, 0.1)).toBeLessThan(0.01);
    expect(spatialWeight(10, 0, n, n, 1, 1, 0.1)).toBe(0);
  });
});

describe("the filters' kernel", () => {
  it("taps as each quality says", () => {
    for (const q of ["low", "medium", "high"] as ManyLightsLevel[]) expect(denoiseKernel(q).code).toContain(`const ML_TAPS = ${MANY_LIGHTS_TIERS[q].spatialTaps}u;`);
  });
  it("writes its outputs as rgba16float storage textures", () => {
    const k = denoiseKernel("medium");
    expect(k.code).toContain("@group(0) @binding(11) var diffuseOut: texture_storage_2d<rgba16float, write>;");
    expect(k.code).toContain("@group(0) @binding(12) var specularOut: texture_storage_2d<rgba16float, write>;");
    const layout = bindGroupLayoutEntries(k.bindings) as { binding: number; storageTexture?: unknown }[];
    expect(layout.filter((e) => e.storageTexture).map((e) => [e.binding, e.storageTexture])).toEqual([
      [11, { access: "write-only", format: "rgba16float" }],
      [12, { access: "write-only", format: "rgba16float" }],
    ]);
  });
  it("makes its histories for its largest viewport and swaps them every frame, making nothing after the first two", () => {
    const gpu = fakeGpu();
    const denoise = new Denoise(gpu.device, "high", 1920, 1080);
    const sizes = gpu.buffers.filter((b) => b.label.startsWith("many lights history")).map((b) => [b.label, b.size]);
    expect(sizes).toEqual([
      ["many lights history 0", 1920 * 1080 * HISTORY_BYTES],
      ["many lights history 1", 1920 * 1080 * HISTORY_BYTES],
      ["many lights history geometry 0", 1920 * 1080 * GEOMETRY_BYTES],
      ["many lights history geometry 1", 1920 * 1080 * GEOMETRY_BYTES],
    ]);
    const b = (label: string) => ({ label, destroy() {} });
    const inputs: DenoiseInputs = { params: b("p"), raw: b("r"), counters: b("c"), depth: {}, normals: {}, reflectivity: {}, velocity: {}, diffuse: {}, specular: {}, changes: b("changes"), version: 1 };
    denoise.encode(gpu.encoder(), inputs, 1707, 960);
    const groups = gpu.groups.slice(-2);
    const history = (g: (typeof groups)[number], binding: number) => (g.entries.find((e) => e.binding === binding)!.resource as { buffer: { label: string } }).buffer.label;
    expect([history(groups[0]!, 2), history(groups[0]!, 3)]).toEqual(["many lights history 0", "many lights history 1"]);
    expect([history(groups[1]!, 2), history(groups[1]!, 3)]).toEqual(["many lights history 1", "many lights history 0"]);
    const made = gpu.made.length;
    const groupsSet: unknown[] = [];
    for (let f = 0; f < 4; f++) {
      const enc = gpu.encoder();
      const pass = enc.beginComputePass;
      enc.beginComputePass = () => {
        const p = pass();
        const set = p.setBindGroup;
        p.setBindGroup = (_i: number, g: unknown) => {
          groupsSet.push(g);
          return set();
        };
        return p;
      };
      denoise.encode(enc, inputs, 1707, 960);
      expect(enc.log.filter((l) => l.startsWith("pipeline"))).toEqual(["pipeline temporal", "pipeline spatial"]);
    }
    expect(gpu.made.length).toBe(made);
    // Frame 1 binds the odd group, frame 2 the even one…
    expect(groupsSet[0]).toBe(groups[1]!);
    expect(groupsSet[2]).toBe(groups[0]!);
    expect(groupsSet[4]).toBe(groups[1]!);
  });
});
