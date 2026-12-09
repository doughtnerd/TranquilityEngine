import { describe, expect, it } from "vitest";
import { TAA_RESOLVE } from "../render/babylon/taaShaders";

type V = number[];
const TEXEL = 1 / 64;

type Exposure = { manual: number } | { compensation: number; ev: number };

function resolve(o: { color: (uv: V) => V; history: (uv: V) => V; velocity?: (uv: V) => V; share?: number; cut?: boolean; exposure?: Exposure }, uv: V = [0.5, 0.5]): V {
  const e = o.exposure ?? { manual: 1 };
  const auto = "ev" in e;
  const p = TAA_RESOLVE.source.js({
    uniforms: { taaInfo: [TEXEL, TEXEL, o.share ?? 0.1, o.cut ? 1 : 0], taaExposure: [auto ? e.compensation : e.manual, auto ? 1 : 0, 0, 0] },
    textures: { taaColor: o.color, taaHistory: o.history, taaVelocity: o.velocity ?? (() => [0, 0, 0, 0]), taaExposureSampler: () => [auto ? e.ev : 0, 0, 0, 0] },
  });
  return p.fn("mycoTaaResolve")(uv) as V;
}

const close = (a: V, b: V, digits = 3) => a.slice(0, 3).forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));

describe("the TAA resolve (ADR 0685)", () => {
  it("compiles to both shading languages", () => {
    expect(TAA_RESOLVE.source.text("glsl")).toContain("mycoTaaResolve");
    expect(TAA_RESOLVE.source.text("wgsl")).toContain("mycoTaaResolve");
  });

  it("keeps a highlight past half-float range finite: an infinite sample or history doesn't turn into NaN", () => {
    // An unclamped sun glint is +Inf in a half-float target; the tonemap made it NaN, which the neighbourhood spread.
    const glint = (uv: V) => (Math.abs(uv[0]! - 0.5 - TEXEL) < TEXEL / 2 && Math.abs(uv[1]! - 0.5) < TEXEL / 2 ? [Infinity, Infinity, Infinity, 1] : [0.4, 0.6, 0.2, 1]);
    for (const out of [resolve({ color: glint, history: glint }), resolve({ color: glint, history: () => [Infinity, 1, 1, 1] }), resolve({ color: glint, history: glint }, [0.5 + TEXEL, 0.5])]) {
      for (const x of out.slice(0, 3)) {
        expect(Number.isFinite(x)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(65000);
      }
    }
  });

  it("resolves a scene in nits like one in display units: it works on pre-exposed colour (ADR 0707)", () => {
    // A sunlit scene: sky about 20,000 nits, exposed at EV 14.5 (1 / (1.2 × 2^14.5) ≈ 3.6e-5).
    const sky = () => [30000, 20000, 12000, 1];
    close(resolve({ color: sky, history: sky, exposure: { compensation: 1, ev: 14.5 } }).map((x) => x / 1000), [30, 20, 12]);
    // Before, the resolve's tonemap saw every colour at 0.999 and the untonemap capped it near 10⁴.
    close(resolve({ color: sky, history: sky, exposure: { manual: 1 / 20000 } }).map((x) => x / 1000), [30, 20, 12]);
    // The blend scales with the scene: the same picture in nits and in display units resolves alike.
    const checker = (uv: V) => ((Math.floor(uv[0]! / TEXEL) + Math.floor(uv[1]! / TEXEL)) % 2 ? [0.9, 0.8, 0.7, 1] : [0.1, 0.2, 0.3, 1]);
    const display = resolve({ color: checker, history: () => [0.5, 0.5, 0.5, 1] });
    const nits = resolve({ color: (uv) => checker(uv).map((x, i) => (i < 3 ? x * 5000 : x)), history: () => [2500, 2500, 2500, 1], exposure: { manual: 1 / 5000 } });
    close(nits.map((x) => x / 5000), display);
  });

  it("keeps a steady picture: a history that matches the frame stays", () => {
    const c = () => [0.4, 0.6, 0.2, 1];
    close(resolve({ color: c, history: c }), [0.4, 0.6, 0.2]);
  });

  it("clips a ghost: a history the neighbourhood no longer shows doesn't trail", () => {
    const blue = () => [0.1, 0.2, 0.9, 1];
    const out = resolve({ color: blue, history: () => [0.9, 0.1, 0.1, 1] });
    close(out, [0.1, 0.2, 0.9], 2);
  });

  it("blends a history inside the neighbourhood's spread, weighted toward it", () => {
    // A checkerboard frame (the jittered edge) and a history at its mean: the history is inside the box and mostly kept.
    const checker = (uv: V) => ((Math.floor(uv[0]! / TEXEL) + Math.floor(uv[1]! / TEXEL)) % 2 === 0 ? [1, 1, 1, 1] : [0, 0, 0, 1]);
    const out = resolve({ color: checker, history: () => [0.33, 0.33, 0.33, 1] });
    expect(out[0]!).toBeGreaterThan(0.3);
    expect(out[0]!).toBeLessThan(0.45);
  });

  it("takes the frame alone after a cut and where the history is off screen", () => {
    const c = () => [0.2, 0.3, 0.4, 1];
    const h = () => [0.8, 0.8, 0.8, 1];
    close(resolve({ color: c, history: h, cut: true }), [0.2, 0.3, 0.4]);
    close(resolve({ color: c, history: h, velocity: () => [0.9, 0, 0, 0] }), [0.2, 0.3, 0.4]);
  });

  it("filters the history without bias: a flat history reads back flat wherever it is sampled", () => {
    const c = () => [0.5, 0.5, 0.5, 1];
    close(resolve({ color: c, history: c, velocity: () => [0.3 * TEXEL, 0.7 * TEXEL, 0, 0] }), [0.5, 0.5, 0.5]);
  });

  it("follows the longest motion vector of the neighbourhood", () => {
    // Only the pixel to the right moves; the history is bright only where that motion points.
    const moving = (uv: V) => (Math.abs(uv[0]! - (0.5 + TEXEL)) < TEXEL / 2 && Math.abs(uv[1]! - 0.5) < TEXEL / 2 ? [10 * TEXEL, 0, 0, 0] : [0, 0, 0, 0]);
    const grey = () => [0.5, 0.5, 0.5, 1];
    const seen: V[] = [];
    resolve({ color: grey, history: (uv) => (seen.push(uv), [0.5, 0.5, 0.5, 1]), velocity: moving });
    expect(seen.every((uv) => uv[0]! > 0.5 + 8 * TEXEL)).toBe(true);
  });
});
