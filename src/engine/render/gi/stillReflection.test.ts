// K114: a glossy ball in a still room, simulated with the kernels' own rules (the KSL run as JavaScript): a patch of it
// that reflects a small bright lamp, traced, resolved from the rays around each pixel and blended over frames as
// `reflections.ts`, `reflectionDenoise.ts` and `gatherHistory.ts` do. No ray may show as a bright square, the lamp's
// reflection must keep its light, and a lamp that goes out must go out in the ball. (The kernels' texts themselves run in
// `native/render/crates/render-shader/tests/kernels_gi.rs`.)
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { GATHER_HISTORY_RULES, GI_HISTORY_FRAMES } from "./gatherHistory";
import { REFLECTION_DENOISE_RULES } from "./reflectionDenoise";
import { REFLECTION_RAY_RULES } from "./reflectionRays";
import { GI_WORLD_RULES } from "./worldRules";

const rules = shaderSource(GI_WORLD_RULES, REFLECTION_RAY_RULES, REFLECTION_DENOISE_RULES, GATHER_HISTORY_RULES).js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const hash = f<(x: number) => number>("giHash");
const quarterTraces = f<(x: number, y: number, frame: number) => boolean>("giQuarterTraces");
const alphaOf = f<(roughness: number) => number>("giReflectionAlpha");
const sample = f<(ve: number[], alpha: number, u1: number, u2: number) => number[]>("giSampleVndf");
const lobePdf = f<(alpha: number, nv: number, nh: number) => number>("giLobePdf");
const likeness = f<(depthGap: number, normalCos: number) => number>("giLikeness");
const reuseShare = f<(ownPdf: number, likeness: number, allPdfs: number) => number>("giReuseShare");
const hitCode = f<(distance: number, coverage: number, u: number) => number>("giHitCode");
const codeCoverage = f<(code: number) => number>("giHitCodeCoverage");
const codeDistance = f<(code: number) => number>("giHitCodeDistance");
const historyFrames = f<(frames: number, max: number, change: number) => number>("giHistoryFrames");
const toY = f<(c: number[]) => number[]>("giToYCoCg");
const reach = f<(mean: number[], sigma: number[], noise: number) => number[]>("giReflectionReach");
const clampTo = f<(history: number[], mean: number[], reach: number[], coverage: number) => number[]>("giReflectionClamp");
const clampDistance = f<(history: number[], clamped: number[], reach: number[]) => number>("giClampDistance");
const reflectionFrames = f<(frames: number, max: number, coverage: number, distance: number) => number>("giReflectionFrames");
const noiseStep = f<(noise: number, mean: number[], history: number[], share: number) => number>("giNoiseStep");

type V = number[];
const dot = (a: V, b: V) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unit = (a: V): V => {
  const l = Math.sqrt(dot(a, a));
  return [a[0]! / l, a[1]! / l, a[2]! / l];
};

const W = 24, H = 18;
/** gi3d's ball is 50 pixels in radius: a normal turns by a fiftieth a pixel. The eye is far away along z. */
const NORMALS = Array.from({ length: W * H }, (_, i) => unit([(i % W) / 50 - 0.04, Math.floor(i / W) / 50 + 0.09, 1]));
const EYE: V = [0, 0, 1];
/** The lamp: 7° about a direction the patch's middle reflects (six pixels across in it), 60 times the room's light. */
const LAMP = { toward: unit([0.36, 0.48, 0.8]), cos: Math.cos(0.12), light: 12 };
const ROOM = 0.2;
const light = (l: V, lamp: number) => (dot(l, LAMP.toward) > LAMP.cos ? LAMP.light * lamp : ROOM);

/** A pixel's ray: a visible normal of its lobe about n, the eye mirrored in it. */
function ray(n: V, alpha: number, u1: number, u2: number): V {
  const t = unit([n[2]!, 0, -n[0]!]), b = [n[1]! * t[2]! - n[2]! * t[1]!, n[2]! * t[0]! - n[0]! * t[2]!, n[0]! * t[1]! - n[1]! * t[0]!];
  const m = sample([dot(EYE, t), dot(EYE, b), dot(EYE, n)], alpha, u1, u2);
  const h = [0, 1, 2].map((a) => t[a]! * m[0]! + b[a]! * m[1]! + n[a]! * m[2]!);
  const d = 2 * dot(EYE, h);
  return h.map((v, a) => v * d - EYE[a]!);
}

class Ball {
  readonly pixels = Array.from({ length: W * H }, () => ({ light: 0, frames: 0, noise: 0, shown: 0 }));
  readonly alpha: number;
  lamp = 1;
  /** What the gather's probes say of the light's change this frame. */
  change = 0;
  frame = 0;

  constructor(roughness: number, private readonly full: boolean) {
    this.alpha = alphaOf(roughness);
  }

  step(): void {
    const frame = this.frame++, { alpha } = this;
    const rays = NORMALS.map((n, i) => {
      const x = i % W, y = Math.floor(i / W), seed = (x + y * 1280) * 9781 + frame * 6271;
      if (!this.full && !quarterTraces(x, y, frame)) return null;
      const l = ray(n, alpha, hash(seed), hash(seed + 1));
      return { l, light: light(l, this.lamp), n };
    });
    const radius = this.full ? 1 : 2;
    const resolved = NORMALS.map((n, i) => {
      const x = i % W, y = Math.floor(i / W), near: { l: V; light: number; n: V; like: number }[] = [];
      for (let j = Math.max(0, y - radius); j <= Math.min(H - 1, y + radius); j++) for (let k = Math.max(0, x - radius); k <= Math.min(W - 1, x + radius); k++) {
        const r = rays[k + j * W];
        if (r) near.push({ ...r, like: likeness(0, dot(r.n, n)) });
      }
      let sum = 0, coverage = 0;
      for (const a of near) {
        const h = unit([a.l[0]! + EYE[0]!, a.l[1]! + EYE[1]!, a.l[2]! + EYE[2]!]);
        const all = near.reduce((s, b) => s + lobePdf(alpha, dot(b.n, EYE), dot(b.n, h)) * b.like, 0);
        const share = reuseShare(lobePdf(alpha, dot(n, EYE), dot(n, h)), a.like, all);
        (sum += a.light * share), (coverage += share);
      }
      const code = hitCode(2, coverage, hash((x + y * 1280) * 9781 + frame * 6271 + 3));
      return { light: coverage > 0 ? sum / coverage : ROOM, coverage: codeCoverage(code) };
    });
    this.pixels.forEach((s, i) => {
      const x = i % W, y = Math.floor(i / W), now = resolved[i]!;
      const first = [0, 0, 0], second = [0, 0, 0];
      let weight = 0;
      for (let j = -2; j <= 2; j++) for (let k = Math.abs(j % 2) - 2; k <= 2; k += 2) {
        if (x + k < 0 || x + k >= W || y + j < 0 || y + j >= H) continue;
        const r = resolved[x + k + (y + j) * W]!, w = r.coverage + 1e-4, c = toY([r.light, r.light, r.light]);
        for (let a = 0; a < 3; a++) (first[a]! += c[a]! * w), (second[a]! += c[a]! * c[a]! * w);
        weight += w;
      }
      const mean = first.map((v) => v / weight), sigma = second.map((v, a) => Math.sqrt(Math.max(v / weight - mean[a]! ** 2, 0)));
      const before = historyFrames(s.frames, GI_HISTORY_FRAMES, this.change);
      if (before <= 0) {
        s.light = now.light;
        s.frames = Math.max(now.coverage, 1e-3);
        s.noise = Math.hypot(...sigma);
      } else {
        const history = [s.light, s.light, s.light], most = reach(mean, sigma, s.noise);
        const kept = clampTo(history, mean, most, now.coverage);
        s.frames = reflectionFrames(before, GI_HISTORY_FRAMES, now.coverage, clampDistance(history, kept, most));
        const share = Math.min(now.coverage / s.frames, 1);
        s.noise = noiseStep(s.noise, mean, kept, share);
        s.light = kept[0]! * (1 - share) + now.light * share;
      }
      s.shown = frame ? s.shown * 0.9 + s.light * 0.1 : s.light;
    });
  }

  run(frames: number, each: () => void = () => {}): void {
    for (let k = 0; k < frames; k++) this.step(), each();
  }

  get mean(): number {
    return this.pixels.reduce((a, s) => a + s.light, 0) / this.pixels.length;
  }
}

/** Each pixel's true reflection. */
const truth = (roughness: number) => NORMALS.map((n) => {
  let sum = 0;
  for (let k = 0; k < 1024; k++) sum += light(ray(n, alphaOf(roughness), ((k % 32) + 0.5) / 32, (Math.floor(k / 32) + 0.5) / 32), 1);
  return sum / 1024;
});
const average = (a: readonly number[]) => a.reduce((x, y) => x + y, 0) / a.length;
/** Light as a level of 255 on screen, off the ball's metal (0.9). */
const level = (x: number) => {
  const c = Math.min(x * 0.9, 1);
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
};

describe("a glossy ball in a still room (K114)", () => {
  it("shows no ray as a spark, and keeps the lamp's light", () => {
    // Roughness; whether every pixel traces; the most pixels in a hundred that may stand 10 levels over their mean, levels
    // off the true picture and share of the light lost or gained. On the kernels before K114: 39, 9.6 and 0.08; 38, 8.7
    // and 0.01; 11, 31 and 0.06; 85, 29 and 0.33.
    for (const [roughness, full, sparks, off, moved] of [
      [0.1, false, 15, 9, 0.03],
      [0.1, true, 10, 5, 0.03],
      [0.02, false, 8, 16, 0.06],
      [0.3, false, 65, 16, 0.1],
    ] as const) {
      const ball = new Ball(roughness, full), exact = truth(roughness);
      ball.run(60);
      const shown = ball.pixels.map(() => [] as number[]), sums = ball.pixels.map(() => 0);
      ball.run(100, () => ball.pixels.forEach((s, i) => (shown[i]!.push(level(s.shown)), (sums[i]! += s.light / 100))));
      const up = shown.map((l) => Math.max(...l) - average(l));
      const sparked = (100 * up.filter((v) => v > 10).length) / up.length;
      const error = Math.sqrt(average(shown.map((l, i) => (average(l) - level(exact[i]!)) ** 2)));
      expect(sparked, `sparks at roughness ${roughness}`).toBeLessThan(sparks);
      expect(error).toBeLessThan(off);
      expect(Math.abs(average(sums) / average(exact) - 1)).toBeLessThan(moved);
    }
  }, 180_000); // (half a minute alone; the limit is for a busy machine)

  it("lets a lamp that goes out go out, at once where the probes see it go and soon where they do not", () => {
    for (const [seen, full, checks] of [[true, false, [[1, 0.01]]], [false, false, [[8, 0.2], [32, 0.11]]], [false, true, [[8, 0.13], [32, 0.07]]]] as const) {
      const ball = new Ball(0.1, full);
      ball.run(60);
      const before = ball.mean - ROOM;
      ball.lamp = ROOM / LAMP.light;
      ball.change = seen ? 1 : 0;
      let frames = 0;
      for (const [at, most] of checks) {
        ball.run(at - frames, () => (ball.change = 0));
        frames = at;
        const left = (ball.mean - ROOM) / before;
        expect(left).toBeLessThan(most);
      }
    }
  }, 180_000); // (half a minute alone; the limit is for a busy machine)

  it("codes a hit's distance within a hundredth and its coverage right on average", () => {
    for (const distance of [0.002, 0.05, 1, 7.3, 400]) expect(Math.abs(codeDistance(hitCode(distance, 0.5, 0.5)) / distance - 1)).toBeLessThan(0.01);
    expect(codeDistance(hitCode(0, 1, 0))).toBe(0);
    for (const coverage of [0, 0.03, 0.4, 1, 1.7]) {
      const codes = Array.from({ length: 200 }, (_, k) => hitCode(3, coverage, (k + 0.5) / 200));
      expect(Math.max(...codes)).toBeLessThan(30720);
      expect(average(codes.map(codeCoverage))).toBeCloseTo(Math.min(coverage, 1), 2);
    }
  });
});
