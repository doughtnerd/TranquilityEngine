// K132: a lamp's highlight while the camera slides, or the surface does, without a GPU: the filter's own rules (the KSL
// run as JavaScript) in the kernel's order, on a small picture of a ball or a floor whose lamps' light is worked out for
// each pixel and frame by the kernels' own terms. The frame's light is exact, so what the filter keeps beside it is the
// history's doing. Read where the surface was, it trails; read between pixels for 32 frames, it is blurred. (The WGSL
// round these rules is run by `native/render/crates/render-shader/tests/many_lights.rs`.)
import { describe, expect, it } from "vitest";
import { MIRROR_IMAGE } from "../mirrorImage";
import { DENOISE_MATH, MAX_HISTORY } from "./denoise";
import { LIGHT_EVAL } from "./lightEval";
import { around, blend, type Kept } from "./patch.testSupport";

type F<R = number> = (...a: (number | number[])[]) => R;
const light = LIGHT_EVAL.js(), filter = DENOISE_MATH.js(), mirror = MIRROR_IMAGE.js();
const terms = light.fn("mlPunctualTerms") as unknown as F<number[]>;
const fresnel = light.fn("mlFresnel") as unknown as F;
const curvature = mirror.fn("mirrorCurvature") as unknown as F;
const imageDistance = mirror.fn("mirrorImageDistance") as unknown as F;
const envBrdf = filter.fn("mlEnvBrdf") as unknown as F<number[]>;
const imageShare = filter.fn("mlImageShare") as unknown as F;
const highlightOffset = filter.fn("mlHighlightOffset") as unknown as F<number[]>;
const highlightRadius = filter.fn("mlHighlightRadius") as unknown as F;
const readBlur = filter.fn("mlReadBlur") as unknown as F;
const sharpFrames = filter.fn("mlSharpFrames") as unknown as F;

type V = readonly number[];
const add = (a: V, b: V) => a.map((x, i) => x + b[i]!);
const sub = (a: V, b: V) => a.map((x, i) => x - b[i]!);
const mul = (a: V, s: number) => a.map((x) => x * s);
const dot = (a: V, b: V) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);
const unit = (a: V) => mul(a, 1 / Math.hypot(...a));

/** `gi3d`'s picture: 720 pixels high and 55° tall, the eye looks along +z. */
const FOCAL = 360 / Math.tan((55 * Math.PI) / 360);
const WIDTH = 56, HEIGHT = 12;
/** Where the highlight comes to in the picture: it came from the right, or the trail of a surface going right is there. */
const ENDS = [20, 6];

interface Surface {
  hit(eye: V, d: V): number[] | null;
  normal(p: V): number[];
  nearest(p: V): number[];
}
const ball = (centre: V, radius: number): Surface => ({
  hit(eye, d) {
    const o = sub(eye, centre), b = dot(o, d), q = b * b - dot(o, o) + radius * radius;
    return q < 0 ? null : add(eye, mul(d, -b - Math.sqrt(q)));
  },
  normal: (p) => unit(sub(p, centre)),
  nearest: (p) => add(centre, mul(unit(sub(p, centre)), radius)),
});
const FLOOR: Surface = { hit: (eye, d) => (d[1]! < 0 ? add(eye, mul(d, -eye[1]! / d[1]!)) : null), normal: () => [0, 1, 0], nearest: (p) => [p[0]!, 0, p[2]!] };

interface Scene {
  /** The surface in frame `f`, and the metres it goes a frame. */
  readonly surface: (f: number) => Surface;
  readonly goes?: V;
  readonly roughness: number;
  readonly reflects: number;
  /** The first is the one looked at. */
  readonly lamps: readonly V[];
  /** Where the eye is in frame 0, and the metres it goes a frame. */
  readonly eye: V;
  readonly slides: V;
}

interface Trail {
  /** The widest row of pixels over a hundredth of the highlight's brightest: in the highlight itself, and in what is kept. */
  readonly shown: number;
  readonly kept: number;
  /** How far what is kept is off, rms over the picture, as a share of the light's own. */
  readonly off: number;
}

/** What the filter keeps after `frames` frames; `image`: by the rules for a highlight, else where the surface was. */
function slide({ surface, goes = [0, 0, 0], roughness, reflects, lamps, eye, slides }: Scene, image: boolean, frames = 32): Trail {
  const eyeAt = (f: number) => add(eye, mul(slides, f)), last = eyeAt(frames), mirrorLast = surface(frames);
  // the window is round the highlight's place in the last frame (the shortest way from the lamp to the eye by the surface)
  let p = mirrorLast.nearest(add(last, [0, 0, 3]));
  for (let k = 0; k < 4000; k++) p = mirrorLast.nearest(add(p, mul(add(unit(sub(last, p)), unit(sub(lamps[0]!, p))), 0.05)));
  const project = (q: V, e: V) => [(FOCAL * (q[0]! - e[0]!)) / (q[2]! - e[2]!), (-FOCAL * (q[1]! - e[1]!)) / (q[2]! - e[2]!)];
  const corner = project(p, last).map((v, i) => Math.floor(v) - ENDS[i]!);
  const number = (q: V, e: V) => sub(sub(project(q, e), corner), [0.5, 0.5]);
  const ray = (x: number, y: number) => unit([(x + 0.5 + corner[0]!) / FOCAL, -(y + 0.5 + corner[1]!) / FOCAL, 1]);
  const view = (f: number) => (x: number, y: number) => {
    const d = ray(x, y), at = surface(f).hit(eyeAt(f), d);
    return at && { at, d, normal: surface(f).normal(at) };
  };
  /** A pixel's highlight in frame `f` (without the surface's specular colour), and how far off its lamps lie, times it. */
  const shade = (f: number, x: number, y: number) => {
    const s = view(f)(x, y);
    if (!s) return null;
    const v = mul(s.d, -1), cosine = dot(s.normal, v), env = envBrdf([reflects, reflects, reflects], 1, cosine, roughness)[0]!;
    let shine = 0, reach = 0;
    for (const lamp of lamps) {
      const t = terms(s.at, s.normal, v, roughness, lamp as number[], 1 / 2500, [0, -1, 0], 0, 1, -1);
      const part = (fresnel(t[2]!, reflects, 1) * t[1]!) / env;
      shine += part;
      reach += part * Math.hypot(...sub(lamp, s.at));
    }
    return { ...s, cosine, shine, reach };
  };
  /** A history that is right: a picture's that had stood still. */
  const settled = (s: { shine: number } | null): Kept | null => s && { color: [s.shine, s.shine, s.shine], length: MAX_HISTORY, noise: 0 };
  let history: (Kept | null)[] = [], shown: number[] = [];
  for (let f = 0; f <= frames; f++) {
    const seen = view(f), before = eyeAt(f - 1);
    const pixels = Array.from({ length: WIDTH * HEIGHT }, (_, i) => shade(f, i % WIDTH, Math.floor(i / WIDTH)));
    const pixel = (x: number, y: number) => (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT ? null : pixels[y * WIDTH + x]!);
    if (f === 0) history = pixels.map(settled);
    else history = pixels.map((s, i) => {
      if (!s) return null;
      const x = i % WIDTH, y = Math.floor(i / WIDTH), now = [s.shine, s.shine, s.shine];
      let shine = 0, reach = 0;
      const near = around(x, y, (qx, qy) => {
        const q = pixel(qx, qy);
        if (!q) return null;
        shine += q.shine;
        reach += q.reach;
        return [q.shine, q.shine, q.shine];
      });
      // Where the surface was, and where its highlight (`highlightBefore`).
      const own = number(s.at, before), was = number(sub(s.at, goes), before);
      let at = was, most = MAX_HISTORY;
      if (image) {
        const distance = reach / shine, way = sub(number(add(s.at, mul(s.d, distance)), before), was);
        const along = Math.hypot(...way) < 0.01 ? [2, 0] : unit(way).map((v) => Math.round(v * 2));
        const ends = [-1, 1].map((side) => seen(x + along[0]! * side, y + along[1]! * side) ?? s);
        const behind = imageDistance(distance, curvature(sub(ends[1]!.normal, ends[0]!.normal), sub(ends[1]!.at, ends[0]!.at)), s.cosine);
        const there = add(s.at, mul(s.d, behind)), ride = ((1 - behind / distance) * (s.at[2]! - before[2]!)) / (there[2]! - before[2]!);
        at = add(was, highlightOffset(sub(number(there, before), own), sub(was, own), ride, imageShare(roughness)));
        most = sharpFrames(readBlur(at), highlightRadius(roughness, behind, Math.hypot(...sub(s.at, eyeAt(f))), 1 / FOCAL));
      }
      const [bx, by] = at.map(Math.floor) as [number, number], [fx, fy] = [at[0]! - bx, at[1]! - by];
      const h: Kept = { color: [0, 0, 0], length: 0, noise: 0 };
      let total = 0;
      for (let t = 0; t < 4; t++) {
        const qx = bx + (t & 1), qy = by + (t >> 1), b = (t & 1 ? fx : 1 - fx) * (t >> 1 ? fy : 1 - fy);
        // (beside the window the picture goes on)
        const q = b === 0 ? null : qx < 0 || qy < 0 || qx >= WIDTH || qy >= HEIGHT ? settled(shade(f - 1, qx, qy)) : history[qy * WIDTH + qx];
        if (!q) continue;
        h.color = add(h.color, mul(q.color, b));
        h.length += q.length * b;
        h.noise += q.noise * b;
        total += b;
      }
      return blend(total > 0.01 ? { color: mul(h.color, 1 / total), length: h.length / total, noise: h.noise / total } : null, now, 1, near, 0, most);
    });
    shown = pixels.map((s) => s?.shine ?? 0);
  }
  const kept = history.map((h) => h?.color[0] ?? 0), least = Math.max(...shown) / 100;
  const widest = (of: readonly number[]) => Math.max(...Array.from({ length: HEIGHT }, (_, y) => of.slice(y * WIDTH, (y + 1) * WIDTH).filter((v) => v > least).length));
  return { shown: widest(shown), kept: widest(kept), off: Math.hypot(...sub(kept, shown)) / Math.hypot(...shown) };
}

/** 0.4 metres a second to the right. */
const SLIDES = [0.4 / 60, 0, 0];
const CENTRE: V = [1.3, 1.25, 1.2];
/** A lamp `off` metres from the ball's middle, up, to the right and before it. */
const lampBy = (off: number): V => add(CENTRE, mul(unit([0.5, 0.45, -0.75]), off + 0.55));
const onBall = (off: number): Scene => ({ surface: () => ball(CENTRE, 0.55), roughness: 0.1, reflects: 0.9, lamps: [lampBy(off)], eye: [0, 1.8, -4.4], slides: SLIDES });
const onFloor = (roughness: number, high: number): Scene => ({ surface: () => FLOOR, roughness, reflects: 0.04, lamps: [[0, high, 1]], eye: [0, 1.8, -4], slides: SLIDES });

describe("a lamp's highlight while the picture moves", () => {
  it.each([1, 2, 4])("is no wider on a polished ball, its lamp %i m off, where its history by the surface's motion is smeared", (off) => {
    const scene = onBall(off), surface = slide(scene, false), image = slide(scene, true);
    expect(surface.kept).toBeGreaterThanOrEqual(surface.shown + 3);
    expect(surface.off).toBeGreaterThan(0.5);
    expect(image.kept).toBeLessThanOrEqual(image.shown);
    expect(image.off).toBeLessThan(0.2);
  }, 30_000);

  it("leaves no trail on a smooth floor", () => {
    const scene = onFloor(0.1, 1), surface = slide(scene, false), image = slide(scene, true);
    expect(surface.kept).toBeGreaterThanOrEqual(surface.shown + 6);
    expect(image.kept).toBeLessThanOrEqual(image.shown + 2);
    expect(image.off).toBeLessThan(surface.off / 5);
  }, 30_000);

  it.each([0.5, 0.8])("is no worse on a floor of roughness %f", (roughness) => {
    const scene = onFloor(roughness, 1);
    expect(slide(scene, true).off).toBeLessThanOrEqual(slide(scene, false).off);
  }, 30_000);

  it("stays with the lamp when the ball or the floor slides and the camera stands still", () => {
    const still = { slides: [0, 0, 0], goes: SLIDES };
    for (const scene of [{ ...onBall(2), ...still, surface: (f: number) => ball(add(CENTRE, mul(SLIDES, f)), 0.55) }, { ...onFloor(0.1, 1), ...still }]) {
      const surface = slide(scene, false), image = slide(scene, true);
      expect(surface.off).toBeGreaterThan(0.5);
      expect(image.kept).toBeLessThanOrEqual(image.shown);
      expect(image.off).toBeLessThan(0.2);
    }
  }, 30_000);

  it("is kept as it was while nothing moves", () => {
    const scene = { ...onBall(2), slides: [0, 0, 0] };
    expect(slide(scene, true)).toEqual(slide(scene, false));
  }, 30_000);
});
