// ADR 0687 §2-3: screen-space reflections' steps and screen-space GI's samples and passes. The SSGI passes' maths is
// checked by running their own shader source (KSL, whose WGSL and GLSL outputs the frame graph compiles, ADR 0250) as
// JavaScript with the textures as functions of UV.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { describe, expect, it } from "vitest";
import { SSGI_PASSES, SSGI_COMMON } from "../render/babylon/ssgiShaders";
import { SSGI_MAX_GATHERED, SSGI_SETTINGS, ssgiSamples } from "../render/ssgi";
import { SSR_SETTINGS, ssrStepPixels } from "../render/ssr";

type V = number[];
const dot = (a: V, b: V) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const close = (a: V, b: V, digits = 5) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));
/** The passes' viewport at full scale (ADR 0780 §2.2): the whole of every target, this frame and last. */
const FULL = { mycoViewport: [1, 1, 1, 1], mycoViewportTexel: [1e-6, 1e-6, 1e6, 1e6], ssgiTexel: [1e-6, 1e-6, 0, 0] };

describe("screen-space reflections' settings (ADR 0687 §2)", () => {
  it("trace low and medium at half resolution, high at full, with 32, 64 and 128 steps", () => {
    expect([SSR_SETTINGS.low, SSR_SETTINGS.medium, SSR_SETTINGS.high]).toEqual([{ ratio: 0.5, steps: 32 }, { ratio: 0.5, steps: 64 }, { ratio: 1, steps: 128 }]);
  });

  it("stride so the steps cross half the image's longest side, at least a pixel a step", () => {
    expect(ssrStepPixels(1920, 1080, 128)).toBe(8); // 960 / 128 = 7.5
    expect(ssrStepPixels(1080, 1920, 32)).toBe(30);
    expect(ssrStepPixels(64, 64, 128)).toBe(1);
    expect(ssrStepPixels(0, 0, 0)).toBe(1);
  });
});

describe("screen-space GI's settings and samples (ADR 0687 §3)", () => {
  it("trace low at quarter resolution with one ray, medium at half with one, high at half with two", () => {
    expect([SSGI_SETTINGS.low, SSGI_SETTINGS.medium, SSGI_SETTINGS.high]).toEqual([{ ratio: 0.25, rays: 1 }, { ratio: 0.5, rays: 1 }, { ratio: 0.5, rays: 2 }]);
  });

  it("give each ray of each frame a new pair in [0, 1), the same for the same frame", () => {
    const a = new Float32Array(4), b = new Float32Array(4), c = new Float32Array(4);
    ssgiSamples(7, 2, a);
    ssgiSamples(7, 2, b);
    ssgiSamples(8, 2, c);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    expect([a[0], a[1]]).not.toEqual([a[2], a[3]]);
    for (const x of [...a, ...c]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it("fill the square evenly over frames (a low-discrepancy sequence)", () => {
    const cells = new Set<number>();
    const out = [0, 0];
    let sum0 = 0, sum1 = 0;
    for (let f = 0; f < 64; f++) {
      ssgiSamples(f, 1, out);
      cells.add(Math.floor(out[0]! * 4) * 4 + Math.floor(out[1]! * 4));
      sum0 += out[0]!;
      sum1 += out[1]!;
    }
    expect(cells.size).toBe(16); // every cell of a 4 × 4 grid within 64 frames
    expect(sum0 / 64).toBeCloseTo(0.5, 1);
    expect(sum1 / 64).toBeCloseTo(0.5, 1);
  });
});

describe("screen-space GI's shared shader maths (ADR 0687 §3)", () => {
  const p = SSGI_COMMON.js();
  const viewPos = p.fn("mycoSsgiViewPos");
  const screenUv = p.fn("mycoSsgiScreenUv");
  const cosineDir = p.fn("mycoSsgiCosineDir");
  const edge = p.fn("mycoSsgiEdgeFade");

  it("projects a view position back to the UV it came from, perspective and orthographic, off-centre too", () => {
    const perspective = [1.2, 2.1, 0.1, -0.05];
    for (const [uv, d] of [[[0.3, 0.7], 4], [[0.9, 0.1], 25]] as [V, number][]) {
      const q = viewPos(uv, d, perspective, 0) as V;
      expect(q[2]).toBe(d);
      close(screenUv(q, perspective, 0) as V, uv);
    }
    const ortho = [0.1, 0.2, 0, 0];
    const q = viewPos([0.75, 0.5], 8, ortho, 1) as V;
    close(q, [5, 0, 8]); // (0.5 × 2 − 1 … ) / 0.1: half a width of 20 m
    close(screenUv([5, 0, 30], ortho, 1) as V, [0.75, 0.5]); // depth doesn't move an orthographic projection
  });

  it("turns samples into unit directions around the normal, cosine-weighted (mean cos θ = 2/3)", () => {
    for (const n of [[0, 0, -1], [0, 1, 0], [0.6, 0, 0.8]]) {
      let sum = 0, count = 0;
      for (let i = 0; i < 32; i++) {
        for (let j = 0; j < 32; j++) {
          const d = cosineDir(n, (i + 0.5) / 32, (j + 0.5) / 32) as V;
          expect(Math.hypot(d[0]!, d[1]!, d[2]!)).toBeCloseTo(1, 5);
          const c = dot(d, n);
          expect(c).toBeGreaterThanOrEqual(0);
          sum += c;
          count++;
        }
      }
      expect(sum / count).toBeCloseTo(2 / 3, 2);
    }
  });

  it("fades gathered light over the screen's edge and to nothing off it", () => {
    expect(edge([0.5, 0.5])).toBe(1);
    expect(edge([0.05, 0.5])).toBeCloseTo(0.5, 5);
    expect(edge([0.5, 1])).toBe(0);
    expect(edge([-0.2, 0.5])).toBe(0);
  });
});

describe("screen-space GI's passes (ADR 0687 §3)", () => {
  const proj = [1, 1, 0, 0];
  /**
   * The trace's uniforms: perspective, radius 5 m, far plane 1000 m, `thickness`; a 64 × 64 trace, near 0.1 m, gathering
   * (`gather` 1: last frame's colour is this view's); manual exposure `exposure`.
   */
  const traceUniforms = (thickness: number, gather = 1, exposure = 1) => ({ ...FULL, ssgiProj: proj, ssgiInfo: [0, 5, 1000, thickness], ssgiFrame: [64, 64, 0.1, gather], ssgiSamples: [0.3, 0.6, 0.7, 0.2], ssgiExposure: [exposure, 0, 0, 0] });
  const noEv = () => [0, 0, 0, 0];
  const facing = () => [0, 0, -1, 1]; // view-space normal towards the camera
  const lit = () => [1, 0.5, 0.25, 1];
  const still = () => [0, 0, 0, 0];

  it("gathers last frame's lit colour where rays pass behind nearer geometry, for each ray count", () => {
    // A pixel at the bottom of a hole: 10 m away, everything around it 5 m away. Rays towards the camera pass behind it.
    const depth = (uv: V) => [Math.abs(uv[0]! - 0.5) < 1e-6 && Math.abs(uv[1]! - 0.5) < 1e-6 ? 10 : 5, 0, 0, 1];
    for (const pass of [SSGI_PASSES.trace1, SSGI_PASSES.trace2]) {
      const trace = pass.source.js({ uniforms: traceUniforms(100), textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: lit, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
      close(trace([0.5, 0.5]) as V, [1, 0.5, 0.25, 10], 4);
    }
  });

  it("gathers nothing from a wall facing the camera (rays never pass behind it), nor from the sky", () => {
    const wall = () => [5, 0, 0, 1];
    const trace = SSGI_PASSES.trace2.source.js({ uniforms: traceUniforms(0.5), textures: { ssgiDepth: wall, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: lit, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    close(trace([0.5, 0.5]) as V, [0, 0, 0, 5]);
    const sky = () => [1000, 0, 0, 1];
    const skyTrace = SSGI_PASSES.trace1.source.js({ uniforms: traceUniforms(0.5), textures: { ssgiDepth: sky, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: lit, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    close(skyTrace([0.5, 0.5]) as V, [0, 0, 0, 1000]);
  });

  it("gathers nothing where last frame's colour is off the screen", () => {
    const depth = (uv: V) => [Math.abs(uv[0]! - 0.5) < 1e-6 && Math.abs(uv[1]! - 0.5) < 1e-6 ? 10 : 5, 0, 0, 1];
    const away = () => [0.7, 0, 0, 0]; // everything moved: last frame it was 0.7 of the screen to the right
    const trace = SSGI_PASSES.trace1.source.js({ uniforms: traceUniforms(100), textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: away, ssgiLit: lit, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    close(trace([0.5, 0.5]) as V, [0, 0, 0, 10]);
  });

  it("accumulates over frames through the motion vectors, starting again off screen, on disocclusion and on a cut", () => {
    const current = () => [1, 1, 1, 10];
    const run = (weight: number, velocity: V, historyDepth = 10) =>
      SSGI_PASSES.accumulate.source.js({ uniforms: { ...FULL, ssgiTemporal: [weight, 0.1, 0, 0] }, textures: { ssgiCurrent: current, ssgiHistory: () => [0, 0, 0, historyDepth], ssgiVelocity: () => velocity } }).fn("mycoSsgiAccumulate")([0.5, 0.5]) as V;
    close(run(0.9, [0.1, 0, 0, 0]), [0.1, 0.1, 0.1, 10]);
    close(run(0.9, [0.6, 0, 0, 0]), [1, 1, 1, 10]); // reprojected off screen
    close(run(0.9, [0, 0, 0, 0], 20), [1, 1, 1, 10]); // the history saw something else there
    close(run(0, [0, 0, 0, 0]), [1, 1, 1, 10]); // a cut
  });

  it("blurs across neighbours at the same depth and facing, not across a depth edge", () => {
    const blur = (input: (uv: V) => V) => SSGI_PASSES.blur.source.js({ uniforms: { ...FULL, ssgiBlur: [0.01, 0, 0, 0] }, textures: { ssgiInput: input, ssgiNormal: facing } }).fn("mycoSsgiBlur")([0.5, 0.5]) as V;
    close(blur(() => [0.4, 0.4, 0.4, 7]), [0.4, 0.4, 0.4, 7]);
    // Right of the pixel is another surface twice as far, much brighter: it doesn't bleed in.
    close(blur((uv) => (uv[0]! > 0.5 + 1e-6 ? [9, 9, 9, 14] : [0.4, 0.4, 0.4, 7])), [0.4, 0.4, 0.4, 7]);
  });

  it("adds the bounced light times albedo times intensity to the colour, keeping its alpha", () => {
    const composite = SSGI_PASSES.composite.source.js({ uniforms: { ...FULL, ssgiComposite: [2, 0, 0, 0] }, textures: { ssgiColor: () => [0.1, 0.2, 0.3, 0.5], ssgiResult: () => [1, 0.5, 0.25, 7], ssgiAlbedo: () => [0.5, 0.5, 1, 1] } }).fn("mycoSsgiComposite");
    close(composite([0.3, 0.3]) as V, [1.1, 0.7, 0.8, 0.5]);
  });

  it("holds what it gathers, keeps and writes in half-float range: a +Inf glint in last frame's colour doesn't spread", () => {
    const depth = (uv: V) => [Math.abs(uv[0]! - 0.5) < 1e-6 && Math.abs(uv[1]! - 0.5) < 1e-6 ? 10 : 5, 0, 0, 1];
    const glint = () => [Infinity, 2, 1, 1];
    // Held finite, then to the gathered light's limit (below), its hue kept.
    const trace = SSGI_PASSES.trace1.source.js({ uniforms: traceUniforms(100), textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: glint, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    const held = trace([0.5, 0.5]) as V;
    expect(held[0]! / held[1]!).toBeCloseTo(65000 / 2, 0);
    expect(0.2126 * held[0]! + 0.7152 * held[1]! + 0.0722 * held[2]!).toBeCloseTo(SSGI_MAX_GATHERED, 3);
    const accumulate = SSGI_PASSES.accumulate.source.js({ uniforms: { ...FULL, ssgiTemporal: [0.9, 0.1, 0, 0] }, textures: { ssgiCurrent: () => [1, 1, 1, 10], ssgiHistory: () => [Infinity, 0, 0, 10], ssgiVelocity: still } }).fn("mycoSsgiAccumulate");
    close(accumulate([0.5, 0.5]) as V, [58500.1, 0.1, 0.1, 10], 1);
    const composite = SSGI_PASSES.composite.source.js({ uniforms: { ...FULL, ssgiComposite: [1, 0, 0, 0] }, textures: { ssgiColor: () => [64000, 0.2, 0.3, 1], ssgiResult: () => [Infinity, 0.5, 0.25, 7], ssgiAlbedo: () => [0.5, 0.5, 1, 1] } }).fn("mycoSsgiComposite");
    close(composite([0.3, 0.3]) as V, [65000, 0.45, 0.55, 1]);
  });

  it("holds what a ray gathers to a few times paper white after the exposure, keeping its hue (ADR 0762)", () => {
    const depth = (uv: V) => [Math.abs(uv[0]! - 0.5) < 1e-6 && Math.abs(uv[1]! - 0.5) < 1e-6 ? 10 : 5, 0, 0, 1];
    const luminance = (c: V) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    const gathered = (lit: V, exposure: number, ev: number | null = null) => {
      const uniforms = { ...traceUniforms(100, 1, exposure), ssgiExposure: [exposure, ev === null ? 0 : 1, 0, 0] };
      const trace = SSGI_PASSES.trace2.source.js({ uniforms, textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: () => [...lit, 1], ssgiExposureSampler: () => [ev ?? 0, 0, 0, 1] } }).fn("mycoSsgiTrace");
      return (trace([0.5, 0.5]) as V).slice(0, 3);
    };
    // Light under the limit is gathered as it is.
    close(gathered([1, 0.5, 0.25], 1), [1, 0.5, 0.25], 4);
    // The sun's glint on the water: held to the limit, the same hue.
    const glint = gathered([3000, 2000, 1000], 1);
    expect(luminance(glint)).toBeCloseTo(SSGI_MAX_GATHERED, 3);
    close([glint[1]! / glint[0]!, glint[2]! / glint[0]!], [2 / 3, 1 / 3], 4);
    // The limit is after the exposure: a scene exposed down 100 times may gather 100 times as much light.
    expect(luminance(gathered([3000, 2000, 1000], 0.01))).toBeCloseTo(100 * SSGI_MAX_GATHERED, 0);
    close(gathered([100, 100, 100], 0.01), [100, 100, 100], 3);
    // With automatic exposure, the adapted EV's exposure (1 / (1.2 × 2^EV)) times the compensation, as the finish pass.
    expect(luminance(gathered([30000, 20000, 10000], 2, 10))).toBeCloseTo((SSGI_MAX_GATHERED * 1.2 * 2 ** 10) / 2, -1);
  });

  it("gathers nothing in a frame whose last colour isn't this view's (a cut, a new graph's first frame)", () => {
    const depth = (uv: V) => [Math.abs(uv[0]! - 0.5) < 1e-6 && Math.abs(uv[1]! - 0.5) < 1e-6 ? 10 : 5, 0, 0, 1];
    const trace = SSGI_PASSES.trace1.source.js({ uniforms: traceUniforms(100, 0), textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: lit, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    close(trace([0.5, 0.5]) as V, [0, 0, 0, 10]);
  });

  it("registers every pass in WGSL and GLSL, declaring its uniforms and textures", () => {
    for (const pass of Object.values(SSGI_PASSES)) {
      const wgsl = ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`]!;
      const glsl = ShaderStore.ShadersStore[`${pass.name}PixelShader`]!;
      expect(wgsl).toContain(`fragmentOutputs.color = ${pass.entry}(input.vUV);`);
      expect(glsl).toContain(`gl_FragColor = ${pass.entry}(vUV);`);
      for (const u of pass.uniforms) {
        expect(wgsl).toContain(`uniform ${u}: vec4f;`);
        expect(glsl).toContain(`uniform vec4 ${u};`);
      }
      for (const s of pass.samplers) {
        expect(wgsl).toContain(`var ${s}: texture_2d<f32>;`);
        expect(glsl).toContain(`uniform sampler2D ${s};`);
      }
    }
  });
});

// ADR 0780 §2.2: below the max scale the passes draw into a sub-rectangle of their targets and read through it, clamped
// half a texel inside, and the histories in last frame's. Targets: 200 × 100 (full), 100 × 50 (the trace's, ratio 0.5);
// this frame's scale covers half of each axis, last frame's three quarters.
describe("screen-space GI's passes below the max scale (ADR 0780 §2.2)", () => {
  const VIEW = { mycoViewport: [0.5, 0.5, 0.75, 0.75], mycoViewportTexel: [1 / 200, 1 / 100, 200, 100], ssgiTexel: [1 / 100, 1 / 50, 0, 0] };
  /** A texture that keeps the UVs it was read at. */
  const recording = (value: V) => {
    const at: V[] = [];
    return { at, fn: (uv: V) => (at.push([uv[0]!, uv[1]!]), value) };
  };
  const facing = () => [0, 0, -1, 1];
  const still = () => [0, 0, 0, 0];
  const noEv = () => [0, 0, 0, 0];
  const traceUniforms = { ...VIEW, ssgiProj: [1, 1, 0, 0], ssgiInfo: [0, 5, 1000, 100], ssgiFrame: [50, 25, 0.1, 1], ssgiSamples: [0.3, 0.6, 0.7, 0.2], ssgiExposure: [1, 0, 0, 0] };

  it("trace the same picture in the sub-rectangle, gathering last frame's colour from last frame's", () => {
    // The hole of the full-scale test, at the view's centre: in this frame's sub-rectangle, at (0.25, 0.25).
    const depthAt: V[] = [];
    const depth = (uv: V) => (depthAt.push(uv), [Math.abs(uv[0]! - 0.25) < 1e-6 && Math.abs(uv[1]! - 0.25) < 1e-6 ? 10 : 5, 0, 0, 1]);
    const lit = recording([1, 0.5, 0.25, 1]);
    const trace = SSGI_PASSES.trace1.source.js({ uniforms: traceUniforms, textures: { ssgiDepth: depth, ssgiNormal: facing, ssgiVelocity: still, ssgiLit: lit.fn, ssgiExposureSampler: noEv } }).fn("mycoSsgiTrace");
    close(trace([0.5, 0.5]) as V, [1, 0.5, 0.25, 10], 4);
    for (const [x, y] of depthAt) {
      expect(x).toBeLessThanOrEqual(0.5 - 0.5 / 200 + 1e-9);
      expect(y).toBeLessThanOrEqual(0.5 - 0.5 / 100 + 1e-9);
    }
    expect(lit.at.length).toBeGreaterThan(0);
    // Where the ray hit (a whole-view UV near the centre), mapped into last frame's three quarters of the trace's target.
    for (const [x, y] of lit.at) {
      expect(x).toBeGreaterThan(0.5 * 0.75 - 0.2);
      expect(x).toBeLessThanOrEqual(0.75 - 0.5 / 100 + 1e-9);
      expect(y).toBeLessThanOrEqual(0.75 - 0.5 / 50 + 1e-9);
    }
  });

  it("accumulate this frame's trace from this frame's sub-rectangle and the history from last frame's", () => {
    const current = recording([1, 1, 1, 10]);
    const history = recording([0, 0, 0, 10]);
    const velocity = recording([0.1, 0, 0, 0]);
    const out = SSGI_PASSES.accumulate.source.js({ uniforms: { ...VIEW, ssgiTemporal: [0.9, 0.1, 0, 0] }, textures: { ssgiCurrent: current.fn, ssgiHistory: history.fn, ssgiVelocity: velocity.fn } }).fn("mycoSsgiAccumulate")([0.5, 0.5]) as V;
    close(out, [0.1, 0.1, 0.1, 10]);
    close(current.at[0]!, [0.25, 0.25]);
    close(velocity.at[0]!, [0.25, 0.25]);
    close(history.at[0]!, [0.6 * 0.75, 0.5 * 0.75]); // last frame's place (uv + velocity), last frame's scale
  });

  it("blur with a step of one texel drawn, never reading past the sub-rectangle", () => {
    const input = recording([0.4, 0.4, 0.4, 7]);
    const normal = recording([0, 0, -1, 1]);
    const blur = SSGI_PASSES.blur.source.js({ uniforms: { ...VIEW, ssgiBlur: [1 / 50, 0, 0, 0] }, textures: { ssgiInput: input.fn, ssgiNormal: normal.fn } }).fn("mycoSsgiBlur");
    close(blur([0.99, 0.5]) as V, [0.4, 0.4, 0.4, 7]);
    for (const [x] of input.at) expect(x).toBeLessThanOrEqual(0.5 - 0.5 / 100 + 1e-9);
    for (const [x] of normal.at) expect(x).toBeLessThanOrEqual(0.5 - 0.5 / 200 + 1e-9);
    expect(Math.max(...input.at.map((uv) => uv[0]!))).toBeCloseTo(0.5 - 0.5 / 100, 9); // the far taps, clamped
  });

  it("composite from this frame's sub-rectangle of the colour, the albedo and the blurred result", () => {
    const color = recording([0.1, 0.2, 0.3, 0.5]);
    const result = recording([1, 0.5, 0.25, 7]);
    const albedo = recording([0.5, 0.5, 1, 1]);
    const composite = SSGI_PASSES.composite.source.js({ uniforms: { ...VIEW, ssgiComposite: [2, 0, 0, 0] }, textures: { ssgiColor: color.fn, ssgiResult: result.fn, ssgiAlbedo: albedo.fn } }).fn("mycoSsgiComposite");
    close(composite([0.3, 0.3]) as V, [1.1, 0.7, 0.8, 0.5]);
    close(color.at[0]!, [0.15, 0.15]);
    close(albedo.at[0]!, [0.15, 0.15]);
    close(result.at[0]!, [0.15, 0.15]);
    composite([1, 1]);
    close(color.at[1]!, [0.5 - 0.5 / 200, 0.5 - 0.5 / 100]);
    close(result.at[1]!, [0.5 - 0.5 / 100, 0.5 - 0.5 / 50]);
  });
});
