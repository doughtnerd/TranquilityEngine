// ADR 0783 §3, §5 (K107): many lights over a still picture, without a GPU. The passes a frame runs (sampling over the
// visible lists, the upsample, the temporal filter) are written out here in JavaScript round the KSL functions the
// kernels compile, in the kernels' order (`patch.testSupport.ts`), on a patch of wall between eight coloured lights with
// thin posts of another surface in front of it. What the filter keeps must be the sum of the lights: at every pixel, within the noise its
// samples explain, with no pattern left that comes back in another run; and it must still follow a change.
// (The WGSL round the temporal filter's functions is run by `native/render/crates/render-shader/tests/many_lights.rs`.)
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS, type ManyLightsTier } from "../lights/manyLightRules";
import { luminance, PIXELS, playPatch, THRESHOLD, WIDTH as W } from "./patch.testSupport";

/** Lights 0.4 m from the wall in two rows, as the fixture `gi3d` has them: position on the wall (metres) and colour. */
const LIGHTS = [
  [0, 0, 5, 4.5, 3.6], [1.3, 0, 5, 3, 1.6], [2.6, 0, 3, 4, 5], [3.9, 0, 5, 4.5, 3.6],
  [0, 1, 5, 3, 1.6], [1.3, 1, 3, 4, 5], [2.6, 1, 5, 4.5, 3.6], [3.9, 1, 5, 3, 1.6],
] as const;
const EVERY = LIGHTS.map((_, i) => i);
/** The posts: columns 11, 20 and 21, half a metre nearer; the thin one is turned from the lights, nearly dark. */
const post = (x: number): boolean => x === 11 || x === 20 || x === 21;

/** Each pixel's light from each light (rgb), the lights' importance there, and the sum over the lights. */
const light = Array.from({ length: PIXELS }, (_, i) => LIGHTS.map(([lx, ly, ...color]) => {
  const x = i % W, near = post(x), dx = 0.9 + x * 0.08 - lx, dy = 0.2 + Math.floor(i / W) * 0.04 - ly, dz = near ? -0.1 : 0.4;
  const d2 = dx * dx + dy * dy + dz * dz, fall = Math.max(0, 1 - (d2 / 2.25) ** 2) ** 2 / d2;
  // the posts face across the wall
  const cosine = Math.max(0, near ? ((-dx * 0.8 + 0.1 * 0.6) * (x === 11 ? 0.03 : 1)) / Math.sqrt(d2) : dz / Math.sqrt(d2));
  const lit = (fall * cosine) / Math.PI;
  return lit * luminance(color) < THRESHOLD ? [0, 0, 0] : color.map((c) => c * lit);
}));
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
  const out: Picture = { raw: new Float64Array(PIXELS), kept: new Float64Array(PIXELS), variance: new Float64Array(PIXELS), light: [] };
  playPatch({ light, post }, tier, first, warm + frames, (f) => (f < off ? EVERY : []), ({ frame, sampled, kept }) => {
    let sum = 0;
    for (let i = 0; i < PIXELS; i++) {
      const held = luminance(kept[i]!.color), now = sampled[i]!.confidence < 0 ? held : luminance(sampled[i]!.color);
      sum += held;
      if (frame < warm) continue;
      out.kept[i]! += held / frames;
      out.raw[i]! += now / frames;
      out.variance[i]! += (now - exact[i]!) ** 2 / frames;
    }
    out.light.push(sum);
  });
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
