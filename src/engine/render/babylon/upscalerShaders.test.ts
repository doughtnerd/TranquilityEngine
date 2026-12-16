// @vitest-environment node
/**
 * The upscaler's shaders (ADR 0780 §1.3) run as JavaScript (KSL, ADR 0250), checked against values computed here from
 * FSR 2.2's formulas: the Lanczos weights, RCAS, the depth-clip separation, the thin-feature lock test, the lock and
 * reactive updates, and whole prepare and accumulate passes on small scenes.
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { describe, expect, it } from "vitest";
import type { KslValue } from "../shaderSource/kslJs";
import { depthClipFovFactor, rcasSharpness, UPSCALER_ACCUMULATE, UPSCALER_GUIDES, UPSCALER_PREPARE, UPSCALER_SHARPEN } from "./upscalerShaders";

type V = number[];
type Tex = (uv: number[]) => number[];

const pure = UPSCALER_ACCUMULATE.source.js({ textures: {} });
const call = (name: string, ...args: KslValue[]) => pure.fn(name)(...args);
const close = (a: V, b: V, digits = 5) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], digits));

// FSR 2.2's formulas, written out here.
const lanczosApproxSq = (x2: number) => {
  const c = Math.min(x2, 4);
  return ((25 / 16) * (0.4 * c - 1) ** 2 - (25 / 16 - 1)) * (0.25 * c - 1) ** 2;
};
const lanczos = (x: number) => {
  const a = Math.min(Math.abs(x), 2);
  if (a < 1e-3) return 1;
  return (Math.sin(Math.PI * a) / (Math.PI * a)) * (Math.sin(0.5 * Math.PI * a) / (0.5 * Math.PI * a));
};
/** FsrRcasF with FSR_RCAS_DENOISE, one channel at a time (ffx_fsr1.h:687-770). */
const rcas = (b: V, d: V, e: V, f: V, h: V, con: number) => {
  const l2 = (c: V) => c[2] * 0.5 + (c[0] * 0.5 + c[1]);
  const [bL, dL, eL, fL, hL] = [b, d, e, f, h].map(l2);
  let nz = 0.25 * (bL + dL + fL + hL) - eL;
  nz = Math.min(Math.max(Math.abs(nz) / (Math.max(bL, dL, eL, fL, hL) - Math.min(bL, dL, eL, fL, hL)), 0), 1);
  nz = -0.5 * nz + 1;
  const lobes = [0, 1, 2].map((i) => {
    const mn = Math.min(b[i], d[i], f[i], h[i]);
    const mx = Math.max(b[i], d[i], f[i], h[i]);
    return Math.max(-(mn / (4 * mx)), (1 - mx) / (4 * mn - 4));
  });
  const lobe = Math.max(-(0.25 - 1 / 16), Math.min(Math.max(...lobes), 0)) * con * nz;
  return [0, 1, 2].map((i) => (lobe * (b[i] + d[i] + f[i] + h[i]) + e[i]) / (4 * lobe + 1));
};

describe("upscaler maths (FSR 2.2)", () => {
  it("Lanczos 2: the approximation is FSR 1's polynomial, 1 at 0, 0 at 1 and from 2, and near the reference", () => {
    for (let x = 0; x <= 2.5; x += 0.05) {
      expect(call("mycoUpLanczos2ApproxSq", x * x) as number).toBeCloseTo(lanczosApproxSq(x * x), 6);
      expect(call("mycoUpLanczos2", x) as number).toBeCloseTo(lanczos(x), 6);
      expect(Math.abs((call("mycoUpLanczos2ApproxSq", x * x) as number) - lanczos(x))).toBeLessThan(0.05);
    }
    expect(call("mycoUpLanczos2ApproxSq", 0)).toBeCloseTo(1, 6);
    expect(call("mycoUpLanczos2ApproxSq", 1)).toBeCloseTo(0, 6);
    expect(call("mycoUpLanczos2ApproxSq", 9)).toBeCloseTo(0, 6);
    expect(call("mycoUpLanczos2", 0.5)).toBeCloseTo((2 / Math.PI) * (Math.sin(Math.PI / 4) / (Math.PI / 4)), 6);
  });

  it("YCoCg round-trips, and the tonemap inverts", () => {
    const c = [0.8, 0.3, 0.05];
    close(call("mycoUpFromYCoCg", call("mycoUpToYCoCg", c)) as V, c);
    close(call("mycoUpInverseTonemap", call("mycoUpTonemap", [4, 2, 1])) as V, [4, 2, 1], 4);
    close(call("mycoUpPrepareRgb", [1e9, -1, 0.5], 2) as V, [65504, 0, 1]);
  });

  it("RCAS: FSR 1's lobe with the denoise, limited to 3/16, flat input unchanged; the strength remap", () => {
    const ring = [0.5, 0.5, 0.5];
    const centre = [0.9, 0.8, 0.7];
    for (const con of [0.25, rcasSharpness(0.25), 1]) {
      close(call("mycoUpRcas", ring, ring, centre, ring, ring, con) as V, rcas(ring, ring, centre, ring, ring, con));
    }
    const mixed: V[] = [
      [0.2, 0.3, 0.1],
      [0.6, 0.5, 0.4],
      [0.4, 0.45, 0.3],
      [0.3, 0.35, 0.2],
      [0.5, 0.2, 0.6],
    ];
    close(call("mycoUpRcas", ...mixed, 1) as V, rcas(mixed[0], mixed[1], mixed[2], mixed[3], mixed[4], 1));
    // Sharper than the input: a bright centre on a dark ring gets brighter.
    expect((call("mycoUpRcas", ring, ring, centre, ring, ring, 1) as V)[0]).toBeGreaterThan(centre[0]);
    close(call("mycoUpRcas", ring, ring, ring, ring, ring, 1) as V, ring);
    expect(rcasSharpness(1)).toBeCloseTo(1, 9);
    expect(rcasSharpness(0)).toBeCloseTo(0.25, 9);
    expect(rcasSharpness(0.25)).toBeCloseTo(2 ** -1.5, 9);
  });

  it("depth clip: Akeley's required separation over the depth difference, to a power by resolution", () => {
    const kfov = depthClipFovFactor(Math.PI / 3, 16 / 9);
    const ty = Math.tan(Math.PI / 6);
    expect(kfov).toBeCloseTo(Math.sqrt(1 + ty * ty + (ty * 16) / 9 * ((ty * 16) / 9)), 9);
    for (const [size, cur, prev] of [
      [[1920, 1080], 10, 9],
      [[1920, 1080], 10, 9.9],
      [[960, 540], 50, 20],
    ] as const) {
      const len = Math.hypot(size[0], size[1]);
      const required = 1.37e-5 * kfov * len * Math.max(cur, prev);
      const power = 1 + 2 * Math.min(len / Math.hypot(1920, 1080), 1);
      const expected = Math.min(required / (cur - prev), 1) ** power;
      expect(call("mycoUpDepthClipTerm", cur, prev, kfov, [...size]) as number).toBeCloseTo(expected, 6);
    }
  });

  it("thin-feature locks: a one- or two-pixel line locks; flat areas, edges and wide corners don't", () => {
    const lock = (l: V) => call("mycoUpThinFeature", l) as boolean;
    expect(lock([0.2, 1, 0.2, 0.2, 1, 0.2, 0.2, 1, 0.2])).toBe(true); // vertical line
    expect(lock([0.2, 0.2, 0.2, 1, 1, 1, 0.2, 0.2, 0.2])).toBe(true); // horizontal line
    expect(lock([1, 0.2, 0.2, 1, 1, 0.2, 1, 0.2, 0.2])).toBe(true); // two pixels wide (no 2×2 corner all similar)
    expect(lock([0.2, 0.2, 0.2, 0.2, 1, 0.2, 0.2, 0.2, 0.2])).toBe(true); // an isolated dot
    expect(lock([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])).toBe(false); // flat
    expect(lock([0.2, 0.2, 0.2, 0.2, 1, 1, 0.2, 1, 1])).toBe(false); // a 2×2 corner: wide
    expect(lock([0.2, 0.5, 1, 0.2, 0.5, 1, 0.2, 0.5, 1])).toBe(false); // a ramp: no ridge
  });

  it("the lock status: new locks start at 1 (2 if still locked), shading change kills old ones, motion masks clear them", () => {
    const update = (status: V, shading: number, newLock: boolean, reactive = 0, mask = 0, clip = 0) => call("mycoUpUpdateLock", status, shading, newLock, reactive, mask, clip) as V;
    expect(update([0, 0], 0.5, true)).toEqual([1, 0.5, 0, 0]);
    expect(update([0.5, 0.4], 0.4, true)[0]).toBeCloseTo(2, 9);
    // A shading change past 10 % is reactive: it clears even a new lock (FSR 2.2 does the same).
    expect(update([0.5, 0.4], 0.5, true)[0]).toBeCloseTo(0, 9);
    // An old lock (lifetime over 1) whose shading changed by more than 10 % dies.
    expect(update([1.8, 0.5], 0.3, false)[0]).toBe(0);
    const kept = update([1.8, 0.5], 0.49, false);
    expect(kept[0]).toBeCloseTo(1.8, 9);
    expect(kept[2]).toBeCloseTo(Math.min(Math.min(0.8 * 4, 1) * (0.49 / 0.5), 1), 9);
    // A young lock's temporal luma follows halfway.
    expect(update([0.5, 0.4], 0.6, false)[1]).toBeCloseTo(0.5, 9);
    expect(update([1.8, 0.5], 0.5, false, 0.5)[0]).toBeCloseTo(0.9, 9);
    expect(update([1.8, 0.5], 0.5, false, 0, 1)[0]).toBe(0);
    expect(update([1.8, 0.5], 0.5, false, 0, 0, 0.2)[0]).toBe(0);
  });

  it("luma instability: a flicker against a wide box is unstable; steady luma, a narrow box or short history aren't", () => {
    const inst = (luma: number, h: V, box = 0.2, mask = 0, reactive = 0) => call("mycoUpLumaInstability", luma, h, box, mask, reactive) as number;
    // Flickering: N-2 and N-4 near this frame on the same side, N-1 and N-3 far.
    const flicker = [0.3, 0.58, 0.3, 0.58];
    expect(inst(0.6, flicker)).toBe(1);
    expect(inst(0.6, [0.6, 0.6, 0.6, 0.6])).toBe(0);
    expect(inst(0.6, [0.3, 0.3, 0.3, 0.3])).toBe(0); // a change, not a flicker
    expect(inst(0.6, flicker, 0.03)).toBe(0); // (0.3)^6 < 1/255
    expect(inst(0.6, [0.3, 0.58, 0, 0])).toBe(0);
    expect(inst(0.6, flicker, 0.2, 0, 1)).toBe(0);
    expect(inst(0.6, flicker, 0.2, 1)).toBe(0);
  });

  it("the temporal reactive factor and the base accumulation", () => {
    const tr = (f: number, v: number, clip = 0, r = 0, isNew = false) => call("mycoUpTemporalReactive", f, v, clip, r, isNew) as number;
    expect(tr(0.5, 0)).toBeCloseTo(0.25, 9);
    expect(tr(0.5, 0, 0, 0.6)).toBeCloseTo(0.6, 9);
    expect(tr(0, 0, 0, 0, true)).toBe(1);
    expect(tr(0.2, 0.05)).toBeCloseTo((0.2 + (0.4 - 0.2) * 0.05) ** 2, 9);
    expect(tr(0.5, 0.2)).toBeCloseTo(-0.25, 9); // moving (0.1 output pixels a frame or more): negative
    const base = (existing: boolean, r: number, clip: number, inMotion: boolean, w: number, v: number) => call("mycoUpBaseAccumulation", existing, r, clip, inMotion, w, v) as number;
    expect(base(true, 0, 0, false, 0.1, 0)).toBe(1);
    expect(base(false, 0, 0, false, 0.1, 0)).toBe(0);
    expect(base(true, 0.5, 0.5, false, 0.1, 0)).toBeCloseTo(0.25, 9);
    expect(base(true, 0, 0, true, 0.05, 0)).toBeCloseTo(0.5, 9);
  });
});

/** A 960×540 internal view upscaled to 1920×1080, full viewport. */
const RENDER = [960, 540, 1 / 960, 1 / 540];
const DISPLAY = [1920, 1080, 1 / 1920, 1 / 1080];
const uniforms = (jitter: V = [0.25, -0.3, 0, 8]): Record<string, KslValue> => ({
  upRender: RENDER,
  upDisplay: DISPLAY,
  upJitter: jitter,
  upExposure: [1, 0, 0, 0],
  upDepthInfo: [1000, depthClipFovFactor(Math.PI / 3, 16 / 9), 0, 0],
  mycoViewport: [1, 1, 1, 1],
  mycoViewportTexel: [1 / 960, 1 / 540, 960, 540],
});
const constant =
  (v: V): Tex =>
  () =>
    v;
const pixelOf = (uv: number[]) => [Math.floor(uv[0] * 960), Math.floor(uv[1] * 540)];
const outputUv = (x: number, y: number) => [(x + 0.5) / 1920, (y + 0.5) / 1080];

describe("prepare", () => {
  const prepare = (textures: Record<string, Tex>) => UPSCALER_PREPARE.source.js({ uniforms: uniforms(), textures: { upExposureSampler: constant([0, 0, 0, 0]), ...textures } });
  const uv = [(100.5 + 0) / 960, 50.5 / 540];

  it("dilates: the nearest depth of the 3×3 and the velocity at it", () => {
    const p = prepare({
      upDepth: (t) => (pixelOf(t)[0] === 101 && pixelOf(t)[1] === 51 ? [5, 0, 0, 1] : [10, 0, 0, 1]),
      upVelocity: (t) => [pixelOf(t)[0] * 1e-4, pixelOf(t)[1] * 1e-4, 0, 0],
    });
    close(p.fn("mycoUpNearest")(uv) as V, [5, 101e-4, 51e-4, 0]);
  });

  it("masks: no disocclusion where last frame's depth matches; full where something nearer stood there", () => {
    const textures = (prevDepth: number): Record<string, Tex> => ({
      upDepth: constant([10, 0, 0, 1]),
      upVelocity: constant([0, 0, 0, 0]),
      upPrevVelocity: constant([0, 0, 0, 0]),
      upColor: constant([0.5, 0.5, 0.5, 1]),
      upReactive: constant([0, 0, 0, 0]),
      upPrevDepth: constant([prevDepth, 0, 0, 1]),
    });
    const masks = (prevDepth: number) => {
      const p = prepare(textures(prevDepth));
      return p.fn("mycoUpMasks")(uv, p.fn("mycoUpNearest")(uv)) as V;
    };
    close(masks(10), [0, 0, 0, 1]);
    close(masks(12), [0, 0, 0, 1]); // behind: never a disocclusion
    expect(masks(2)[1]).toBeCloseTo(1, 2);
    // Within the required separation, the same surface.
    expect(masks(9.99)[1]).toBeLessThan(0.01);
  });

  it("masks: the reactive mask dilates over similar colours only", () => {
    const p = prepare({
      upDepth: constant([10, 0, 0, 1]),
      upVelocity: constant([0, 0, 0, 0]),
      upPrevVelocity: constant([0, 0, 0, 0]),
      upPrevDepth: constant([10, 0, 0, 1]),
      upColor: (t) => (pixelOf(t)[0] === 99 ? [0.5, 0.5, 0.5, 1] : pixelOf(t)[0] === 101 ? [0.5, 0, 0, 1] : [0.5, 0.5, 0.5, 1]),
      upReactive: (t) => (pixelOf(t)[0] === 99 ? [0.8, 0, 0, 0] : pixelOf(t)[0] === 101 ? [0, 0.9, 0, 0] : [0, 0, 0, 0]),
    });
    const m = p.fn("mycoUpMasks")(uv, p.fn("mycoUpNearest")(uv)) as V;
    expect(m[0]).toBeCloseTo(0.8, 6); // same colour: power 1
    const sim = 0.25 / 0.75;
    expect(m[2]).toBeCloseTo(0.9 ** (1 + 6 - sim * 6), 6); // dissimilar colour: a higher power
  });

  it("the lock luma: perceived luminance of the tonemapped colour, to the 1/6", () => {
    const p = prepare({ upColor: constant([0.5, 0.5, 0.5, 1]) });
    const t = 0.5 / 1.5;
    const perceived = (Math.cbrt(t) * 116 - 16) * 0.01;
    expect(p.fn("mycoUpLockLuma")(uv) as number).toBeCloseTo(perceived ** (1 / 6), 6);
  });
});

describe("accumulate", () => {
  const colour = [0.5, 0.25, 0.125, 1];
  const base: Record<string, Tex> = {
    upExposureSampler: constant([0, 0, 0, 0]),
    upColor: constant(colour),
    upDilatedVelocity: constant([0, 0, 0, 0]),
    upLockLuma: constant([0.5, 0, 0, 0]),
    upMasks: constant([0, 0, 0, 1]),
    upHistory: constant([...colour.slice(0, 3), 0.25]),
    upLockStatus: constant([0, 0, 0, 0]),
    upLumaHistory: constant([0, 0, 0, 0]),
  };
  const run = (uv: V, textures: Record<string, Tex> = {}, jitter?: V, defines?: string[]) => {
    const p = UPSCALER_ACCUMULATE.source.js({ uniforms: uniforms(jitter), textures: { ...base, ...textures }, defines });
    return { out: p.fn("mycoUpAccumulate")(uv) as V, lock: p.global("mycoUpOutLock") as V, luma: p.global("mycoUpOutLuma") as V };
  };

  it("a still, flat scene stays put; a cut restarts from the frame (reactive 1)", () => {
    const still = run(outputUv(300, 200));
    close(still.out.slice(0, 3), colour.slice(0, 3), 4);
    expect(still.out[3]).toBeGreaterThanOrEqual(0);
    const cut = run(outputUv(300, 200), {}, [0.25, -0.3, 1, 8]);
    close(cut.out, [...colour.slice(0, 3), 1], 4);
  });

  it("rectifies: a history that disagrees with a flat neighbourhood is clamped to it", () => {
    const r = run(outputUv(300, 200), { upHistory: constant([1, 0, 0, 0.1]) });
    close(r.out.slice(0, 3), colour.slice(0, 3), 4);
  });

  it("off-screen history is new; fast motion stores a negative reactive factor", () => {
    const off = run(outputUv(5, 5), { upDilatedVelocity: constant([-0.5, 0, 0, 0]) });
    close(off.out, [...colour.slice(0, 3), -1], 4);
  });

  it("locks are created at the output pixel holding the jittered sample of a thin line's pixel, as FSR 2 scatters them", () => {
    const line: Tex = (t) => [pixelOf(t)[0] === 100 ? 1 : 0.2, 0, 0, 0];
    // No jitter, 2×: internal pixel (100, 100)'s sample lands in output pixel (201, 201), not 200 in either axis.
    const fresh = { upLockLuma: line, upHistory: constant([...colour.slice(0, 3), 0]) };
    const at = (x: number, y = 201) => run(outputUv(x, y), fresh, [0, 0, 0, 8]).lock;
    // The lock status target: lifetime, temporal luma (RG16F).
    expect(at(201)[0]).toBeGreaterThan(0.5);
    expect(at(201)[1]).toBeGreaterThan(0);
    expect(at(200)[0]).toBe(0);
    expect(at(201, 200)[0]).toBe(0);
    // Jittered by +0.5 pixel in x the sample sits at 100.0 internal, output 200.
    expect(run(outputUv(200, 201), fresh, [0.5, 0, 0, 8]).lock[0]).toBeGreaterThan(0.5);
    expect(run(outputUv(201, 201), fresh, [0.5, 0, 0, 8]).lock[0]).toBe(0);
    // Last frame's lock is read from the same channels it was written to.
    const kept = run(outputUv(300, 200), { upLockStatus: constant([1, 0.5, 0, 1]) }, [0, 0, 0, 8]).lock;
    expect(kept[0]).toBeGreaterThan(0);
    expect(kept[1]).toBe(0.5);
  });

  it("the luma history shifts by one frame", () => {
    const r = run(outputUv(300, 200), { upLumaHistory: constant([0.1, 0.2, 0.3, 0.4]) });
    const y = 0.25 * 0.5 + 0.5 * 0.25 + 0.25 * 0.125;
    close(r.luma, [Math.round((y / (1 + y)) * 255) / 255, 0.1, 0.2, 0.3]);
  });

});

describe("guides (ADR 0780 §1.6)", () => {
  /** Babylon's object motion blur (motionBlur.fragment, OBJECT_BASED): the velocity it decodes from a texel. */
  const blurVelocity = (t: V) => [0, 1].map((i) => Math.sign(t[i] * 2 - 1) * Math.abs(t[i] * 2 - 1) ** 3 * t[3]);

  it("writes the nearest internal texel's encoded velocity whole, its coverage in alpha, and its dilated depth", () => {
    const encoded = (uv: number[]): number[] => {
      const [x, y] = pixelOf(uv);
      return x === 150 && y === 100 ? [0.8, 0.3, 0, 0.5] : [0.5, 0.5, 0, 1];
    };
    const p = UPSCALER_GUIDES.source.js({ uniforms: uniforms(), textures: { upBlurVelocity: encoded, upDilatedDepth: (uv) => [pixelOf(uv)[0] === 150 ? 7 : 3, 0, 0, 1] } });
    // Output pixel (300, 200) at 2×: internal (150, 100).
    const guide = p.fn("mycoUpGuides")(outputUv(300, 200)) as V;
    expect(guide).toEqual([0.8, 0.3, 0, 0.5]);
    expect(p.global("mycoUpOutDepth")).toBe(7);
    // What motion blur reads from it is what it would read from the internal velocity there: coverage included.
    close(blurVelocity(guide), blurVelocity([0.8, 0.3, 0, 0.5]));
    expect(p.fn("mycoUpGuides")(outputUv(301, 201))).toEqual([0.8, 0.3, 0, 0.5]);
    expect(p.fn("mycoUpGuides")(outputUv(302, 200))).toEqual([0.5, 0.5, 0, 1]);
  });

  it("reads through the internal viewport: a smaller sub-rectangle of the max-size target", () => {
    // Dynamic resolution at half the max: 480×270 drawn in the 960×540 target.
    const sub = { ...uniforms(), upRender: [480, 270, 1 / 480, 1 / 270], mycoViewport: [0.5, 0.5, 0.5, 0.5] };
    const p = UPSCALER_GUIDES.source.js({ uniforms: sub, textures: { upBlurVelocity: (uv) => [...pixelOf(uv), 0, 1], upDilatedDepth: () => [1, 0, 0, 1] } });
    // Output pixel (1900, 1000) is internal (475, 250) of the 480×270 view: that texel of the target.
    expect((p.fn("mycoUpGuides")(outputUv(1900, 1000)) as V).slice(0, 2)).toEqual([475, 250]);
  });
});

describe("sharpen", () => {
  it("is RCAS on the exposed history", () => {
    const p = UPSCALER_SHARPEN.source.js({
      uniforms: { ...uniforms(), upSharpen: [1, 0, 0, 0], upExposure: [2, 0, 0, 0] },
      textures: { upExposureSampler: constant([0, 0, 0, 0]), upSharpenInput: (t) => (Math.abs(t[0] - 0.5) < 1e-4 && Math.abs(t[1] - 0.5) < 1e-4 ? [0.45, 0.4, 0.35, 1] : [0.25, 0.25, 0.25, 1]) },
    });
    const ring = [0.5, 0.5, 0.5];
    const expected = rcas(ring, ring, [0.9, 0.8, 0.7], ring, ring, 1).map((c) => c / 2);
    close((p.fn("mycoUpSharpen")([0.5, 0.5]) as V).slice(0, 3), expected);
  });
});

describe("registration", () => {
  it("registers prepare, accumulate, the guides and sharpen in both languages, with MRT outputs (at most four: WebGL2's guarantee)", () => {
    for (const s of [UPSCALER_PREPARE, UPSCALER_ACCUMULATE, UPSCALER_GUIDES, UPSCALER_SHARPEN]) {
      const glsl = ShaderStore.ShadersStore[`${s.name}PixelShader`]!;
      const wgsl = ShaderStore.ShadersStoreWGSL[`${s.name}PixelShader`]!;
      expect(glsl).toContain("void main(void)");
      expect(wgsl).toContain("@fragment");
      expect(glsl).not.toContain("layout(location = 4)");
      expect(wgsl).not.toContain("fragData4");
    }
    expect(ShaderStore.ShadersStore[`${UPSCALER_PREPARE.name}PixelShader`]).toContain("layout(location = 3) out vec4 mycoOut3;");
    expect(ShaderStore.ShadersStoreWGSL[`${UPSCALER_PREPARE.name}PixelShader`]).toContain("fragmentOutputs.fragData3 = mycoUpMasks(uv, nearest);");
    expect(ShaderStore.ShadersStoreWGSL[`${UPSCALER_ACCUMULATE.name}PixelShader`]).toContain("fragmentOutputs.fragData2 = mycoUpOutLuma;");
    expect(ShaderStore.ShadersStoreWGSL[`${UPSCALER_ACCUMULATE.name}PixelShader`]).not.toContain("fragData3");
    expect(ShaderStore.ShadersStore[`${UPSCALER_GUIDES.name}PixelShader`]).toContain("mycoOut0 = mycoUpGuides(uv);");
    expect(ShaderStore.ShadersStoreWGSL[`${UPSCALER_GUIDES.name}PixelShader`]).toContain("fragmentOutputs.fragData1 = vec4f(mycoUpOutDepth, 0.0, 0.0, 1.0);");
  });
});
