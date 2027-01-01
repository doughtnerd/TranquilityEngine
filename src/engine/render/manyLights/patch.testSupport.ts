// The passes a frame of many lights runs (ADR 0783 §3, §5: sampling over the visible lists, the upsample, the temporal
// filter) written out in JavaScript round the KSL functions the kernels compile, in the kernels' order, on a patch of a
// picture that stands still, whose lights may go and come. No GPU. (The WGSL round the temporal filter's functions is run
// by `native/render/crates/render-shader/tests/many_lights.rs`.)
import type { ManyLightsTier } from "../lights/manyLightRules";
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
const shadowRatio = upsample.fn("mlShadowRatio") as F as Num;
const pickCell = upsample.fn("mlUpsamplePick") as F as Num;
const toY = filter.fn("mlToYCoCg") as F as Vec;
const fromY = filter.fn("mlFromYCoCg") as F as Vec;
const clampExtent = filter.fn("mlClampExtent") as F as Vec;
const clampHistory = filter.fn("mlClampHistory") as F as Vec;
const clampDistance = filter.fn("mlClampDistance") as F as Num;
const historyLength = filter.fn("mlHistoryLength") as F as Num;
const unsureShare = filter.fn("mlUnsureShare") as F as Num;
const relight = filter.fn("mlRelight") as F as Vec;
const relitNoise = filter.fn("mlRelitNoise") as F as Num;
const relitLength = filter.fn("mlRelitLength") as F as Num;
const noiseStep = filter.fn("mlNoiseStep") as F as Num;

/** The patch's pixels across and down: whole list tiles. */
export const WIDTH = 24;
export const HEIGHT = 16;
export const PIXELS = WIDTH * HEIGHT;
const W = WIDTH, H = HEIGHT;
/** A light whose luminance at a pixel is under this does not reach it (`create.ts`' `LIGHT_THRESHOLD`). */
export const THRESHOLD = 0.001;

export const luminance = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

/** A pixel's neighbourhood in the frame's own light, as the filter has it: mean and deviation (YCoCg) of its `taps` pixels. */
export interface Around {
  readonly middle: number[];
  readonly sigma: number[];
  readonly taps: number;
}

/** What the filter keeps of a pixel's light, and how many frames and how much noise it holds. */
export interface Kept {
  color: number[];
  length: number;
  noise: number;
}

/** The neighbourhood of pixel (x, y): `colorAt` gives a pixel's light, null for one that is another surface's or has none. */
export function around(x: number, y: number, colorAt: (x: number, y: number) => readonly number[] | null): Around {
  const mean = [0, 0, 0], square = [0, 0, 0];
  let taps = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = (dy & 1) - 2; dx <= 2; dx += 2) {
    const color = colorAt(x + dx, y + dy);
    if (!color) continue;
    toY(color as number[]).forEach((v, j) => ((mean[j]! += v), (square[j]! += v * v)));
    taps++;
  }
  const middle = mean.map((v) => v / Math.max(taps, 1));
  return { middle, sigma: square.map((v, j) => Math.sqrt(Math.max(v / Math.max(taps, 1) - middle[j]! ** 2, 0))), taps };
}

/** A pixel's history `h` (null: none) brought within reach of its neighbourhood and blended with the frame's `now`. */
export function blend(h: Readonly<Kept> | null, now: readonly number[], confidence: number, { middle, sigma, taps }: Around, unseen = 0, most = Infinity): Kept {
  const was = h ?? { color: [0, 0, 0], length: 0, noise: 0 };
  const extent = clampExtent(middle, sigma, 1 + confidence, was.noise + unseen, taps), clamped = clampHistory(was.color as number[], middle, extent);
  const length = Math.min(historyLength(was.length, confidence, h !== null, clampDistance(was.color as number[], middle, extent)), most);
  return { color: clamped.map((v, j) => v + (now[j]! - v) / length), length, noise: noiseStep(was.noise, sigma, clamped, now as number[], 1 / length) };
}

/** What stands still in the picture: the light each pixel has of each light (rgb, white albedo), what of it is not shadowed. */
export interface Patch {
  readonly light: readonly (readonly (readonly number[])[])[];
  /** Whether column `x` shows the surface in front of the other. */
  readonly post: (x: number) => boolean;
  /** The share of light `light` that reaches pixel `pixel` in frame `frame`; without, no light casts a shadow. */
  readonly visible?: (pixel: number, light: number, frame: number) => number;
}

/** A frame's picture: each pixel's light as its samples give it (confidence under 0: none), and as the filter keeps it. */
export interface PatchFrame {
  readonly frame: number;
  readonly sampled: readonly { readonly color: readonly number[]; readonly confidence: number }[];
  readonly kept: readonly { readonly color: readonly number[]; readonly length: number; readonly noise: number }[];
}

/**
 * Runs the passes for `frames` frames from frame number `first` with the lights `on(f)` names (ascending) in frame `f`,
 * and shows `see` each frame. The table holds the lights that are on, one after the other, so a light's row moves when one
 * before it goes, as the hosts' do.
 */
export function playPatch(patch: Patch, tier: ManyLightsTier, first: number, frames: number, on: (f: number) => readonly number[], see: (seen: PatchFrame) => void): void {
  const sw = W / 2, sh = H / 2, n = tier.samples, ranks = blueNoiseRanks();
  const picks = new Int32Array(sw * sh * n).fill(-1), weight = new Float64Array(sw * sh * n), listed = new Uint8Array(sw * sh * n);
  const weights = patch.light.map((at) => at.map((c) => importance(luminance(c), THRESHOLD)));
  const history = Array.from({ length: PIXELS }, () => ({ color: [0, 0, 0], length: 0, noise: 0, ratio: 1 }));
  const same = (a: number, b: number): boolean => patch.post(a) === patch.post(b);
  for (let f = 0; f < frames; f++) {
    const frame = first + f, rows = on(f);
    // The visible lists: the rows last frame's samples of each 8 × 8 tile held (`lightGrid.ts`, `lists`).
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
      const [x, y] = origin(cell % sw, Math.floor(cell / sw), frame, 2) as [number, number], w = weights[y * W + x]!;
      const list = lists[listTile([x, y], hash(x, y, 7, frame), W / 8, H / 8)]!;
      const number = noiseNumber(ranks[noiseIndex(x, y)]!, frame);
      for (let k = 0; k < n; k++) {
        let l = start(sampleNumber(number, k, n)), u = start(sampleNumber(hash(x, y, k, frame), k, n));
        rows.forEach((light, row) => {
          if (list.includes(row)) l = step(l, row, w[light]!);
        });
        rows.forEach((light, row) => {
          if (!list.includes(row)) u = step(u, row, w[light]!);
        });
        const scale = unlistedScale(l[0]!, u[0]!, f === 0 ? 1 : 0), total = l[0]! + scale * u[0]!, at = k * sw * sh + cell;
        const fromList = total > 0 && pickListed(l[0]!, scale * u[0]!, l[1]!);
        picks[at] = total > 0 ? (fromList ? l[2]! : u[2]!) : -1;
        weight[at] = total > 0 ? sampleWeight(probability(fromList ? l[3]! : u[3]!, fromList ? 1 : 0, scale, total), n) : 0;
        listed[at] = fromList ? 1 : 0;
      }
    }
    // What the host says of the lights that went, and of those that came since the frame before (`lightChanges.ts`).
    const before = f > 0 ? on(f - 1) : rows, gone = before.filter((l) => !rows.includes(l)), came = rows.filter((l) => !before.includes(l));
    // The upsample and the lights' terms at the pixel (`shade.ts`).
    const sampled = history.map((_, i) => {
      const x = i % W, [bx, by, fx, fy] = cellsOf([x, Math.floor(i / W)]) as [number, number, number, number];
      const origins: number[] = [];
      const agree = [0, 1, 2, 3].map((c) => {
        const cx = bx + (c & 1), cy = by + (c >> 1);
        if (cx < 0 || cy < 0 || cx >= sw || cy >= sh) return 0;
        const [ox, oy] = origin(cx, cy, frame, 2) as [number, number];
        origins[c] = oy * W + ox;
        return same(ox, x) ? (c & 1 ? fx : 1 - fx) * (c >> 1 ? fy : 1 - fy) : 0;
      });
      const c = pickCell(agree, hash(x, Math.floor(i / W), 9, frame));
      if (c < 0) return { color: [0, 0, 0], confidence: -1, ratio: 1 };
      const color = [0, 0, 0];
      let picked = 0, sure = 0, lit = 0, all = 0;
      for (let k = 0; k < n; k++) {
        const at = (k * sh + by + (c >> 1)) * sw + bx + (c & 1);
        if (picks[at]! < 0) continue;
        picked++;
        sure += listed[at]!;
        const light = rows[picks[at]!]!, seen = patch.visible ? patch.visible(origins[c]!, light, f) : 1;
        const lum = luminance(patch.light[i]![light]!) * weight[at]!;
        all += lum;
        lit += lum * seen;
        for (let j = 0; j < 3; j++) color[j]! += patch.light[i]![light]![j]! * weight[at]! * seen;
      }
      return { color, confidence: picked > 0 ? sure / picked : 1, ratio: shadowRatio(lit, all) };
    });
    // The temporal filter (`denoise.ts`, `temporal`): the picture stands still, so a pixel's history is its own.
    history.forEach((h, i) => {
      const now = sampled[i]!, x = i % W, y = Math.floor(i / W);
      const near = around(x, y, (qx, qy) => {
        const q = qx < 0 || qy < 0 || qx >= W || qy >= H || !same(qx, x) ? null : sampled[qy * W + qx]!;
        return q && q.confidence >= 0 ? q.color : null;
      });
      const { middle, sigma, taps } = near;
      let unseen = 0;
      if (f > 0 && gone.length + came.length > 0) {
        const sure = [0, 0, 0], unsure = [0, 0, 0];
        for (const [lights, way] of [[gone, -1], [came, 1]] as const) for (const l of lights) {
          const into = patch.visible ? unsure : sure;
          patch.light[i]![l]!.forEach((v, j) => (into[j]! += v * way));
        }
        const expected = fromY(middle);
        const share = taps === 0 ? h.ratio : unsureShare(expected.map((v, j) => v - h.color[j]! - sure[j]!), unsure, h.ratio, Math.max(h.noise, Math.hypot(...sigma)));
        const relit = relight(h.color, sure, unsure, share), noise = relitNoise(h.noise, sigma, luminance(h.color), luminance(relit));
        h.length = relitLength(h.length, h.noise, noise, sigma, unsure);
        h.noise = noise;
        unseen = Math.max(luminance(relit) - luminance(h.color), 0);
        h.color = relit;
      }
      if (now.confidence < 0) return;
      Object.assign(h, blend(f > 0 ? h : null, now.color, now.confidence, near, unseen));
      h.ratio += (now.ratio - h.ratio) / h.length;
    });
    see({ frame: f, sampled, kept: history });
  }
}
