// ADR 0722: bloom's kernels run as the JavaScript of the KSL the GPU compiles (ADR 0250), and its sizes and settings.
import { describe, expect, it } from "vitest";
import { BLOOM_COMPOSITE, BLOOM_KERNELS, BLOOM_LEVELS, bloomLevelSizes, bloomScatter, bloomWeight } from "./bloomShaders";
import type { KslValue } from "./shaderSource/shaderSource";

type Rgb = [number, number, number];
type Sampler = (uv: number[]) => number[];

/** A w × h image of colours, sampled bilinearly with clamped edges, as the GPU samples a render target. */
class Image {
  readonly px: Rgb[];
  constructor(readonly w: number, readonly h: number, fill: (x: number, y: number) => Rgb = () => [0, 0, 0]) {
    this.px = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) this.px.push(fill(x, y));
  }
  at(x: number, y: number): Rgb {
    return this.px[Math.min(this.h - 1, Math.max(0, y)) * this.w + Math.min(this.w - 1, Math.max(0, x))]!;
  }
  readonly sample: Sampler = ([u, v]) => {
    const x = u! * this.w - 0.5, y = v! * this.h - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const out = [0, 0, 0, 1];
    for (const [dx, dy, k] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]] as const) {
      const c = this.at(x0 + dx, y0 + dy);
      for (let i = 0; i < 3; i++) out[i]! += c[i]! * k;
    }
    return out;
  };
  /** The total light (each channel's sum over the pixels, times the pixel's area in the screen). */
  energy(): Rgb {
    const e: Rgb = [0, 0, 0];
    for (const c of this.px) for (let i = 0; i < 3; i++) e[i]! += c[i]! / (this.w * this.h);
    return e;
  }
}

/** Runs a kernel over every pixel of a `w` × `h` target. */
function render(kernel: keyof typeof BLOOM_KERNELS, w: number, h: number, uniforms: Record<string, number[]>, textures: Record<string, Sampler>): Image {
  const fn = BLOOM_KERNELS[kernel].source.js({ uniforms, textures }).fn(BLOOM_KERNELS[kernel].entry) as (uv: KslValue) => number[];
  return new Image(w, h, (x, y) => fn([(x + 0.5) / w, (y + 0.5) / h]).slice(0, 3) as Rgb);
}

/** The prefilter's output at one pixel for a flat image of colour `c`, with threshold `t`, exposure `e`, automatic exposure's EV `ev` (or none). */
function prefilterFlat(c: Rgb, t: number, e: number, ev: number | null = null): number[] {
  const fn = BLOOM_KERNELS.prefilter.source
    .js({ uniforms: { bloomStep: [1 / 64, 1 / 64, 0.5, 0], bloomShape: [t, e, ev === null ? 0 : 1, 0] }, textures: { textureSampler: () => [...c, 1], exposureSampler: () => [ev ?? 0, 0, 0, 1] } })
    .fn("bloomPrefilterKernel") as (uv: KslValue) => number[];
  return fn([0.5, 0.5]);
}

describe("bloom's threshold (ADR 0722)", () => {
  it("compares the exposed colour, not raw nits: a 5000-nit wall exposed to 0.25 doesn't bloom", () => {
    expect(prefilterFlat([5000, 5000, 5000], 0.9, 1 / 20000)[0]).toBe(0);
    // The same wall exposed to 4 (four times white) blooms most of its light.
    expect(prefilterFlat([5000, 5000, 5000], 0.9, 1 / 1250)[0]).toBeGreaterThan(5000 * 0.7);
  });

  it("reads automatic exposure's adapted EV: 1 / (1.2 · 2^EV) times the compensation", () => {
    const ev = Math.log2(5000 / 1.2); // exposes 5000 nits to 1
    const atEv = prefilterFlat([5000, 5000, 5000], 0.9, 1, ev)[0]!;
    expect(atEv).toBeCloseTo(prefilterFlat([5000, 5000, 5000], 0.9, 1 / (1.2 * 2 ** ev))[0]!, 0);
    expect(atEv).toBeGreaterThan(0);
    expect(prefilterFlat([5000, 5000, 5000], 0.9, 1 / 8, ev)[0]).toBe(0); // three stops of compensation down: under it
  });

  it("is soft: a colour a little under the threshold blooms a little, one far over it almost entirely", () => {
    const share = (exposed: number) => prefilterFlat([exposed, exposed, exposed], 1, 1)[0]! / exposed;
    expect(share(0.4)).toBe(0); // below the knee (threshold - knee = 0.5)
    expect(share(0.9)).toBeGreaterThan(0);
    expect(share(0.9)).toBeLessThan(0.1);
    expect(share(50)).toBeGreaterThan(0.95);
  });

  it("keeps all the light at threshold 0 (threshold-less, as HDRP and Unreal)", () => {
    expect(prefilterFlat([0.01, 0.02, 0.03], 0, 1)).toEqual([expect.closeTo(0.01, 6), expect.closeTo(0.02, 6), expect.closeTo(0.03, 6), 1]);
  });
});

describe("bloom's composite (ADR 0722)", () => {
  const composite = BLOOM_COMPOSITE.js().fn("bloomComposite") as (c: number[], bloom: number[], exposure: number, threshold: number, weight: number) => number[];

  it("is the identity where the glow equals the pixel's own light above the threshold", () => {
    expect(composite([2, 3, 4], [2, 3, 4], 1, 0, 0.3)).toEqual([expect.closeTo(2), expect.closeTo(3), expect.closeTo(4)]);
  });

  it("adds the glow to a pixel under the threshold, and is HDRP's lerp with threshold 0", () => {
    expect(composite([0.1, 0.1, 0.1], [1, 1, 1], 1, 0.9, 0.3)).toEqual([expect.closeTo(0.4), expect.closeTo(0.4), expect.closeTo(0.4)]);
    expect(composite([0.1, 0.2, 0.3], [1, 1, 1], 1, 0, 0.25)).toEqual([expect.closeTo(0.325), expect.closeTo(0.4), expect.closeTo(0.475)]);
  });

  it("never goes negative", () => {
    for (const v of composite([100, 0, 0], [0, 0, 0], 1, 0, 1)) expect(v).toBeGreaterThanOrEqual(0);
  });
});

describe("bloom's mip chain (ADR 0722)", () => {
  it("halves from half the camera's size, at most six levels, never under a pixel", () => {
    expect(bloomLevelSizes(1920, 1080)).toEqual([{ width: 960, height: 540 }, { width: 480, height: 270 }, { width: 240, height: 135 }, { width: 120, height: 67 }, { width: 60, height: 33 }, { width: 30, height: 16 }]);
    expect(bloomLevelSizes(3840, 2160)).toHaveLength(BLOOM_LEVELS); // screen-relative: the same share of a bigger screen
    expect(bloomLevelSizes(8, 8)).toEqual([{ width: 4, height: 4 }, { width: 2, height: 2 }]);
    expect(bloomLevelSizes(1, 1)).toEqual([{ width: 1, height: 1 }]);
  });

  it("maps radius onto HDRP's scatter range and intensity onto the share scattered", () => {
    expect(bloomScatter(0)).toBeCloseTo(0.05);
    expect(bloomScatter(1)).toBeCloseTo(0.95);
    expect(bloomScatter(NaN)).toBeCloseTo(bloomScatter(0.85));
    expect(bloomWeight(1)).toBeCloseTo(0.3);
    expect(bloomWeight(10)).toBe(1);
    expect(bloomWeight(-1)).toBe(0);
  });

  it("keeps a flat image flat through a downsample", () => {
    const src = new Image(16, 16, () => [2, 3, 4]);
    const out = render("downsample", 8, 8, { bloomStep: [1 / 16, 1 / 16, 0, 0], bloomShape: [0, 1, 0, 0] }, { textureSampler: src.sample });
    for (const c of out.px) expect(c).toEqual([expect.closeTo(2), expect.closeTo(3), expect.closeTo(4)]);
  });

  it("mixes the level below into this level by the scatter", () => {
    const fn = BLOOM_KERNELS.upsample.source
      .js({ uniforms: { bloomStep: [1 / 4, 1 / 4, 0.75, 0], bloomShape: [0, 1, 0, 0] }, textures: { textureSampler: () => [4, 4, 4, 1], bloomHigh: () => [0, 0, 0, 1] } })
      .fn("bloomUpsampleKernel") as (uv: KslValue) => number[];
    expect(fn([0.5, 0.5])[0]).toBeCloseTo(3);
  });

  it("conserves energy: the chain spreads a bright spot's light without adding or losing any", () => {
    // Big enough that the smallest level (4×4) keeps the glow off the edges, where clamped sampling isn't exact.
    const size = 256;
    const scene = new Image(size, size, (x, y) => (Math.abs(x - 127.5) < 2 && Math.abs(y - 127.5) < 2 ? [100, 50, 25] : [0, 0, 0]));
    const shape = [0, 1, 0, 0]; // threshold-less, exposure 1
    const sizes = bloomLevelSizes(size, size);
    const exposure: Sampler = () => [0, 0, 0, 1];
    const down = [render("prefilter", sizes[0]!.width, sizes[0]!.height, { bloomStep: [1 / size, 1 / size, 0, 0], bloomShape: shape }, { textureSampler: scene.sample, exposureSampler: exposure })];
    for (let k = 1; k < sizes.length; k++) {
      down.push(render("downsample", sizes[k]!.width, sizes[k]!.height, { bloomStep: [1 / sizes[k - 1]!.width, 1 / sizes[k - 1]!.height, 0, 0], bloomShape: shape }, { textureSampler: down[k - 1]!.sample }));
    }
    let up = down.at(-1)!;
    for (let k = sizes.length - 2; k >= 0; k--) {
      up = render("upsample", sizes[k]!.width, sizes[k]!.height, { bloomStep: [1 / sizes[k + 1]!.width, 1 / sizes[k + 1]!.height, bloomScatter(0.85), 0], bloomShape: shape }, { textureSampler: up.sample, bloomHigh: down[k]!.sample });
    }
    const before = scene.energy(), after = up.energy();
    expect(sizes).toHaveLength(BLOOM_LEVELS);
    for (let i = 0; i < 3; i++) expect(after[i]! / before[i]!).toBeCloseTo(1, 1);
    // And it spread: the centre holds less than the spot did, a pixel well outside it now glows.
    expect(up.at(64, 64)[0]).toBeLessThan(100);
    expect(up.at(40, 64)[0]).toBeGreaterThan(0);
  });
});
