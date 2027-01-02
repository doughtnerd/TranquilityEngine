// ADR 0783 §3 (T13): sampling. The sample pixels and surface terms through the JavaScript twin of their KSL; the
// kernel's pick (two reservoirs over the reprojected list and every N-th cell light, the listed ones skipped in the
// cell walk, merged and weighted) composed from the same KSL functions in the order the WGSL calls them, checked to pick
// each light as often as the weight it writes divides by; the WGSL's bindings against the kernel's layout; the CPU side.
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS } from "../lights/manyLightRules";
import { fakeGpu } from "./fakeGpu.testSupport";
import { MAX_SAMPLES, SAMPLE_PIXELS, sampleGrid, Sampling, SAMPLING_KERNEL, type SamplingInputs } from "./sampling";

type F = (...a: (number | boolean | number[])[]) => unknown;
const js = SAMPLE_PIXELS.js();
const origin = js.fn("mlSampleOrigin") as F as (cx: number, cy: number, frame: number, stride: number) => number[];
const roughness = js.fn("mlRoughness") as F as (g: number) => number;
const reflectance90 = js.fn("mlReflectance90") as F as (f0: number[]) => number;
const start = js.fn("mlReservoirStart") as F as (u: number) => number[];
const step = js.fn("mlReservoirStep") as F as (s: number[], i: number, w: number) => number[];
const candidateWeight = js.fn("mlCandidateWeight") as F as (w: number, stride: number) => number;
const unlistedScale = js.fn("mlUnlistedScale") as F as (l: number, u: number, cut: number) => number;
const pickListed = js.fn("mlPickListed") as F as (l: number, u: number, x: number) => boolean;
const probability = js.fn("mlProbability") as F as (w: number, listed: number, s: number, total: number) => number;
const sampleWeight = js.fn("mlSampleWeight") as F as (p: number, n: number) => number;
const gridStride = js.fn("mlGridStride") as F as (count: number, grid: number, cut: number) => number;

describe("sample pixels", () => {
  it("are every pixel at stride 1", () => {
    expect(origin(5, 7, 3, 1)).toEqual([5, 7]);
  });
  it("visit each pixel of a 2 × 2 cell once in 4 frames at stride 2", () => {
    for (const [cx, cy] of [
      [0, 0],
      [13, 4],
      [200, 101],
    ]) {
      const seen = new Set<string>();
      for (let f = 0; f < 4; f++) {
        const p = origin(cx!, cy!, f, 2);
        expect(Math.floor(p[0]! / 2)).toBe(cx);
        expect(Math.floor(p[1]! / 2)).toBe(cy);
        seen.add(p.join());
      }
      expect(seen.size).toBe(4);
    }
  });
  it("grid one sample pixel a 2 × 2 cell at every tier (Unreal's MegaLights downsampling)", () => {
    expect(sampleGrid(1707, 960, MANY_LIGHTS_TIERS.low)).toEqual({ width: 854, height: 480 });
    expect(sampleGrid(1707, 960, MANY_LIGHTS_TIERS.medium)).toEqual({ width: 854, height: 480 });
    expect(sampleGrid(1707, 960, MANY_LIGHTS_TIERS.high)).toEqual({ width: 854, height: 480 });
    for (const t of Object.values(MANY_LIGHTS_TIERS)) expect(t.samples).toBeLessThanOrEqual(MAX_SAMPLES);
  });
});

describe("surface terms from the geometry pass", () => {
  it("takes roughness as 1 − glossiness and Babylon's grazing reflectance", () => {
    expect(roughness(0.75)).toBeCloseTo(0.25, 6);
    expect(roughness(1.2)).toBe(0);
    expect(reflectance90([0.04, 0.04, 0.04])).toBeCloseTo(1, 6);
    expect(reflectance90([0.01, 0.02, 0.03])).toBeCloseTo(0.75, 6);
  });
});

/**
 * The kernel's pick for one sample (`main` in sampling.ts, in its order): the listed lights, then the cell walked from
 * `startU × stride` every `stride`-th light skipping listed ones, merged. Returns the light and the weight written.
 */
function pick(importance: readonly number[], list: readonly number[], cell: readonly number[], gridLights: number, cut: number, u: number[]): { light: number; weight: number; listed: boolean } | null {
  let listed = start(u[0]!);
  for (const i of list) listed = step(listed, i, importance[i]!);
  let unlisted = start(u[1]!);
  const stride = gridStride(cell.length, gridLights, cut);
  let m = 0;
  for (let j = Math.min(Math.floor(u[2]! * stride), stride - 1); j < cell.length; j += stride) {
    const index = cell[j]!;
    while (m < list.length && list[m]! < index) m++;
    if (m < list.length && list[m] === index) continue;
    unlisted = step(unlisted, index, candidateWeight(importance[index]!, stride));
  }
  const scale = unlistedScale(listed[0]!, unlisted[0]!, cut);
  const total = listed[0]! + scale * unlisted[0]!;
  if (total <= 0) return null;
  if (pickListed(listed[0]!, scale * unlisted[0]!, listed[1]!)) return { light: listed[2]!, weight: sampleWeight(probability(listed[3]!, 1, scale, total), 1), listed: true };
  return { light: unlisted[2]!, weight: sampleWeight(probability(unlisted[3]! / stride, 0, scale, total), 1), listed: false };
}

describe("the kernel's pick", () => {
  // 40 lights in the cell; the list holds 3 of them and one that isn't in the cell.
  const importance = Array.from({ length: 50 }, (_, i) => (i % 7 === 0 ? 0 : 1 + ((i * 13) % 5)));
  const cell = Array.from({ length: 40 }, (_, i) => i + 5);
  const list = [3, 8, 20, 31];

  it("is unbiased: the mean of weight × [light = i] is 1 for every light that adds anything", () => {
    for (const cut of [0, 1]) {
      const n = 60000;
      const sum = new Map<number, number>();
      for (let r = 0; r < n; r++) {
        const u = [(r + 0.5) / n, ((r * 0.6180339887) % 1 + 0.25) % 1, ((r * 0.7548776662) % 1 + 0.5) % 1];
        const p = pick(importance, list, cell, 8, cut, u);
        if (!p) continue;
        sum.set(p.light, (sum.get(p.light) ?? 0) + p.weight);
      }
      const lights = new Set([...cell, ...list].filter((i) => importance[i]! > 0));
      for (const i of lights) expect(Math.abs(sum.get(i)! / n - 1)).toBeLessThan(0.08);
      // A light that adds nothing is never picked.
      for (const i of [...cell, ...list].filter((i) => importance[i] === 0)) expect(sum.has(i)).toBe(false);
    }
  }, 30000); // 120,000 picks through the JS mirror: seconds on a loaded machine
  it("never weighs a listed light again in the cell walk", () => {
    // Only listed lights matter: with every unlisted light at 0, every pick is listed and the weight is Σ / importance.
    const only = importance.map((w, i) => (list.includes(i) ? w : 0));
    const p = pick(only, list, cell, 8, 0, [0.3, 0.5, 0.5])!;
    expect(p.listed).toBe(true);
    const total = list.reduce((s, i) => s + only[i]!, 0);
    expect(p.weight).toBeCloseTo(total / only[p.light]!, 6);
  });
});

describe("the sampling kernel", () => {
  it("declares the bindings its layout gives", () => {
    const code = SAMPLING_KERNEL.code;
    for (const b of SAMPLING_KERNEL.bindings) {
      const decl = new RegExp(`@binding\\(${b.binding}\\) var(<storage, read>|<storage, read_write>)? \\w+: (texture_2d<f32>|\\S+)`).exec(code)![0];
      if (b.kind === "texture" || b.kind === "filterTexture") expect(decl).toContain("texture_2d<f32>");
      else if (b.kind === "sampler") expect(decl).toContain("sampler");
      else expect(decl).toContain(b.kind === "read" ? "<storage, read>" : "<storage, read_write>");
    }
    expect(code).toContain(`var listed: array<vec4f, ${MAX_SAMPLES}>`);
    expect(code).toContain("mlListTile(previous.xy");
  });
  it("records one dispatch over the sample pixels, a bind group only for new inputs", () => {
    const gpu = fakeGpu();
    const sampling = new Sampling(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const inputs: SamplingInputs = { params: b("p"), lights: b("l"), cells: b("c"), pool: b("pool"), lists: b("lists"), noise: b("n"), samples: b("s"), counters: b("k"), depth: {}, normals: {}, reflectivity: {}, cookieAtlas: { atlas: 1 }, cookieSampler: {}, version: 1 };
    sampling.encode(gpu.encoder(), inputs, 854, 480);
    const made = gpu.made.length;
    const enc = gpu.encoder();
    sampling.encode(enc, inputs, 854, 480);
    expect(gpu.made.length).toBe(made);
    expect(enc.log).toEqual(["begin", "pipeline main", "group", `dispatch ${Math.ceil(854 / 8) * Math.ceil(480 / 8)} 1`, "end"]);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    sampling.encode(gpu.encoder(), { ...inputs, version: 2 }, 854, 480);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
  });
});
