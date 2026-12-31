// ADR 0783 §3, §5 (K107): many lights over a still picture, without a GPU. The passes a frame runs (sampling over the
// visible lists, the upsample, the temporal filter) are written out here in JavaScript round the KSL functions the
// kernels compile, in the kernels' order, on a patch of wall between eight coloured lights with thin posts of another
// surface in front of it. What the filter keeps must be the sum of the lights: at every pixel, within the noise its
// samples explain, with no pattern left that comes back in another run; and it must still follow a change.
// (The WGSL round the temporal filter's functions is run by `native/render/crates/render-shader/tests/many_lights.rs`.)
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS, type ManyLightsTier } from "../lights/manyLightRules";
import { DENOISE_MATH } from "./denoise";
import { BLUE_NOISE, blueNoiseRanks } from "./noise";
import { SAMPLE_PIXELS } from "./sampling";
import { UPSAMPLE } from "./shade";

type F = (...a: (number | boolean | number[])[]) => unknown;
type Num = (...a: (number | boolean | number[])[]) => number;
type Vec = (...a: (number | boolean | number[])[]) => number[];
const sampling = SAMPLE_PIXELS.js(), upsample = UPSAMPLE.js(), filter = DENOISE_MATH.js(), noise = BLUE_NOISE.js();
const origin = sampling.fn("mlSampleOrigin") as F as Vec;
const hash = sampling.fn("mlHashNumber") as F as Num;
const listTile = sampling.fn("mlListTile") as F as Num;
const importance = sampling.fn("mlImportance") as F as Num;
const start = sampling.fn("mlReservoirStart") as F as Vec;
const step = sampling.fn("mlReservoirStep") as F as Vec;
const sampleNumber = sampling.fn("mlSampleNumber") as F as Num;
const unlistedScale = sampling.fn("mlUnlistedScale") as F as Num;
const pickListed = sampling.fn("mlPickListed") as F as (...a: number[]) => boolean;
const probability = sampling.fn("mlProbability") as F as Num;
const sampleWeight = sampling.fn("mlSampleWeight") as F as Num;
const noiseIndex = noise.fn("mlNoiseIndex") as F as Num;
const noiseNumber = noise.fn("mlNoiseNumber") as F as Num;
const cellsOf = upsample.fn("mlUpsampleCells") as F as Vec;
const pickCell = upsample.fn("mlUpsamplePick") as F as Num;
const toY = filter.fn("mlToYCoCg") as F as Vec;
const clampExtent = filter.fn("mlClampExtent") as F as Vec;
const clampHistory = filter.fn("mlClampHistory") as F as Vec;
const clampDistance = filter.fn("mlClampDistance") as F as Num;
const historyLength = filter.fn("mlHistoryLength") as F as Num;
const noiseStep = filter.fn("mlNoiseStep") as F as Num;

const W = 24, H = 16, PIXELS = W * H, THRESHOLD = 0.001;
/** Lights 0.4 m from the wall in two rows, as the fixture `gi3d` has them: position on the wall (metres) and colour. */
const LIGHTS = [
  [0, 0, 5, 4.5, 3.6], [1.3, 0, 5, 3, 1.6], [2.6, 0, 3, 4, 5], [3.9, 0, 5, 4.5, 3.6],
  [0, 1, 5, 3, 1.6], [1.3, 1, 3, 4, 5], [2.6, 1, 5, 4.5, 3.6], [3.9, 1, 5, 3, 1.6],
] as const;
const COUNT = LIGHTS.length;
/** The posts: columns 11, 20 and 21, half a metre nearer; the thin one is turned from the lights, nearly dark. */
const post = (x: number): boolean => x === 11 || x === 20 || x === 21;

/** Each pixel's light from each light (rgb), the lights' importance there, and the sum over the lights. */
const light = Array.from({ length: PIXELS }, (_, i) => LIGHTS.map(([lx, ly, ...color]) => {
  const x = i % W, near = post(x), dx = 0.9 + x * 0.08 - lx, dy = 0.2 + Math.floor(i / W) * 0.04 - ly, dz = near ? -0.1 : 0.4;
  const d2 = dx * dx + dy * dy + dz * dz, fall = Math.max(0, 1 - (d2 / 2.25) ** 2) ** 2 / d2;
  // the posts face across the wall
  const cosine = Math.max(0, near ? ((-dx * 0.8 + 0.1 * 0.6) * (x === 11 ? 0.03 : 1)) / Math.sqrt(d2) : dz / Math.sqrt(d2));
  const lit = (fall * cosine) / Math.PI;
  return lit * (0.2126 * color[0]! + 0.7152 * color[1]! + 0.0722 * color[2]!) < THRESHOLD ? [0, 0, 0] : color.map((c) => c * lit);
}));
const luminance = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const weights = light.map((at) => at.map((c) => importance(luminance(c), THRESHOLD)));
const exact = light.map((at) => at.reduce((a, c) => a + luminance(c), 0));

interface Picture {
  /** Each pixel's luminance, the mean over the frames kept: as the frame's samples give it, and as the filter keeps it. */
  raw: Float64Array;
  kept: Float64Array;
  /** Each pixel's variance of the frame's samples over the frames kept. */
  variance: Float64Array;
  /** The whole picture's kept light, each frame. */
  light: number[];
}

/** Runs the passes from frame `first`: `warm` frames, then `frames` it measures; the lights go out at frame `off`. */
function run(tier: ManyLightsTier, first: number, warm: number, frames: number, off = Infinity): Picture {
  const sw = W / 2, sh = H / 2, n = tier.samples, ranks = blueNoiseRanks();
  const picks = new Int32Array(sw * sh * n).fill(-1), weight = new Float64Array(sw * sh * n), listed = new Uint8Array(sw * sh * n);
  const history = Array.from({ length: PIXELS }, () => ({ color: [0, 0, 0], length: 0, noise: 0 }));
  const out: Picture = { raw: new Float64Array(PIXELS), kept: new Float64Array(PIXELS), variance: new Float64Array(PIXELS), light: [] };
  const dark = light.map((at) => at.map(() => [0, 0, 0])), darkWeights = weights.map((at) => at.map(() => 0));
  for (let f = 0; f < warm + frames; f++) {
    const frame = first + f, lit = f < off ? light : dark, weigh = f < off ? weights : darkWeights;
    // The visible lists: the lights last frame's samples of each 8 × 8 tile held (`lightGrid.ts`, `lists`).
    const lists = Array.from({ length: (W / 8) * (H / 8) }, (_, t) => {
      const seen = new Set<number>();
      for (let k = 0; k < n; k++) for (let q = 0; q < 16; q++) {
        const at = picks[(k * sh + Math.floor(t / (W / 8)) * 4 + (q >> 2)) * sw + (t % (W / 8)) * 4 + (q & 3)]!;
        if (at >= 0) seen.add(at);
      }
      return [...seen].sort((a, b) => a - b).slice(0, tier.listLights);
    });
    // Sampling (`sampling.ts`, `main`): the cell holds every light, so the walk's stride is 1.
    for (let cell = 0; cell < sw * sh; cell++) {
      const [x, y] = origin(cell % sw, Math.floor(cell / sw), frame, 2) as [number, number], w = weigh[y * W + x]!;
      const list = lists[listTile([x, y], hash(x, y, 7, frame), W / 8, H / 8)]!;
      const number = noiseNumber(ranks[noiseIndex(x, y)]!, frame);
      for (let k = 0; k < n; k++) {
        let l = start(sampleNumber(number, k, n)), u = start(sampleNumber(hash(x, y, k, frame), k, n));
        for (let i = 0; i < COUNT; i++) if (list.includes(i)) l = step(l, i, w[i]!);
        for (let i = 0; i < COUNT; i++) if (!list.includes(i)) u = step(u, i, w[i]!);
        const scale = unlistedScale(l[0]!, u[0]!, f === 0 ? 1 : 0), total = l[0]! + scale * u[0]!, at = k * sw * sh + cell;
        const fromList = total > 0 && pickListed(l[0]!, scale * u[0]!, l[1]!);
        picks[at] = total > 0 ? (fromList ? l[2]! : u[2]!) : -1;
        weight[at] = total > 0 ? sampleWeight(probability(fromList ? l[3]! : u[3]!, fromList ? 1 : 0, scale, total), n) : 0;
        listed[at] = fromList ? 1 : 0;
      }
    }
    // The upsample and the lights' terms at the pixel (`shade.ts`), the lights unshadowed.
    const raw = history.map((_, i) => {
      const x = i % W, [bx, by, fx, fy] = cellsOf([x, Math.floor(i / W)]) as [number, number, number, number];
      const agree = [0, 1, 2, 3].map((c) => {
        const cx = bx + (c & 1), cy = by + (c >> 1);
        if (cx < 0 || cy < 0 || cx >= sw || cy >= sh || post(origin(cx, cy, frame, 2)[0]!) !== post(x)) return 0;
        return (c & 1 ? fx : 1 - fx) * (c >> 1 ? fy : 1 - fy);
      });
      const c = pickCell(agree, hash(x, Math.floor(i / W), 9, frame));
      if (c < 0) return { color: [0, 0, 0], confidence: -1 };
      const color = [0, 0, 0];
      let picked = 0, sure = 0;
      for (let k = 0; k < n; k++) {
        const at = (k * sh + by + (c >> 1)) * sw + bx + (c & 1);
        if (picks[at]! < 0) continue;
        picked++;
        sure += listed[at]!;
        for (let j = 0; j < 3; j++) color[j]! += lit[i]![picks[at]!]![j]! * weight[at]!;
      }
      return { color, confidence: picked > 0 ? sure / picked : 1 };
    });
    // The temporal filter (`denoise.ts`, `temporal`): the picture stands still, so a pixel's history is its own.
    let sum = 0;
    history.forEach((h, i) => {
      const now = raw[i]!, x = i % W, y = Math.floor(i / W);
      if (now.confidence >= 0) {
        const mean = [0, 0, 0], square = [0, 0, 0];
        let taps = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = (dy & 1) - 2; dx <= 2; dx += 2) {
          const q = (y + dy) * W + x + dx;
          if (x + dx < 0 || y + dy < 0 || x + dx >= W || y + dy >= H || raw[q]!.confidence < 0 || post(x + dx) !== post(x)) continue;
          toY(raw[q]!.color).forEach((v, j) => ((mean[j]! += v), (square[j]! += v * v)));
          taps++;
        }
        const middle = mean.map((v) => v / taps), sigma = square.map((v, j) => Math.sqrt(Math.max(v / taps - middle[j]! ** 2, 0)));
        const extent = clampExtent(middle, sigma, 1 + now.confidence, h.noise, taps), clamped = clampHistory(h.color, middle, extent);
        h.length = historyLength(h.length, now.confidence, f > 0, clampDistance(h.color, clamped, extent));
        h.noise = noiseStep(h.noise, sigma, clamped, now.color, 1 / h.length);
        h.color = clamped.map((v, j) => v + (now.color[j]! - v) / h.length);
      }
      const kept = luminance(h.color), sampled = now.confidence < 0 ? kept : luminance(now.color);
      sum += kept;
      if (f < warm) return;
      out.kept[i]! += kept / frames;
      out.raw[i]! += sampled / frames;
      out.variance[i]! += (sampled - exact[i]!) ** 2 / frames;
    });
    out.light.push(sum);
  }
  return out;
}

/** Each pixel's error as a share of its light. */
const errors = (mean: Float64Array): number[] => [...mean].map((v, i) => v / exact[i]! - 1);
const rms = (e: readonly number[]): number => Math.sqrt(e.reduce((a, b) => a + b * b, 0) / e.length);
function correlation(a: readonly number[], b: readonly number[]): number {
  const [ma, mb] = [a, b].map((e) => e.reduce((x, y) => x + y, 0) / e.length) as [number, number];
  return a.reduce((s, v, i) => s + (v - ma) * (b[i]! - mb), 0) / Math.sqrt(a.reduce((s, v) => s + (v - ma) ** 2, 0) * b.reduce((s, v) => s + (v - mb) ** 2, 0));
}

describe("a still picture between equal lights", () => {
  const frames = 256;
  const a = run(MANY_LIGHTS_TIERS.medium, 0, 64, frames), b = run(MANY_LIGHTS_TIERS.medium, 5405, 64, frames);

  it("is sampled with little noise: a pixel's samples come to nearly its light whichever lights they are", () => {
    // 8 % of a pixel's light, for a frame of four samples (30 % with lights weighed by log2(luminance / threshold) + 1).
    expect(rms([...a.variance].map((v, i) => Math.sqrt(v) / exact[i]!))).toBeLessThan(0.12);
  });
  it("is sampled without bias: over the frames each pixel's samples come to the sum of its lights", () => {
    expect(rms(errors(a.raw))).toBeLessThan(0.01);
  });
  it("is kept as it was sampled, at every pixel, beside and on a thin surface too", () => {
    expect(rms(errors(a.kept))).toBeLessThan(1.2 * rms(errors(a.raw)));
    // (the worst is where the light changes by a fifth a pixel, in a corner of the picture beside a post)
    expect(Math.max(...errors(a.kept).map(Math.abs))).toBeLessThan(0.05);
  });
  it("leaves no pattern: what error is left is not the one another run leaves", () => {
    expect(correlation(errors(a.kept), errors(b.kept))).toBeLessThan(0.35);
  });
  it("still follows a change: little is left soon after the lights go out", () => {
    const off = 64, { light: kept } = run(MANY_LIGHTS_TIERS.medium, 0, 100, 1, off);
    expect(kept[off]! / kept[off - 1]!).toBeLessThan(0.2);
    expect(kept[off + 8]! / kept[off - 1]!).toBeLessThan(0.06);
    expect(kept[off + 32]! / kept[off - 1]!).toBeLessThan(0.02);
  });
});
