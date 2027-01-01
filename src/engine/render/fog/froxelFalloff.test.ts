// K130: a light's inverse square as a froxel has it (`froxelFalloff.ts`), against what it stands for: the exact mean of
// 1 / d² over the froxel. Froxels of the fixture `manylights3d` (medium fog over 20 m): the many lights' sampling froxel
// and the fog's own at 5 m, and one close to the camera, long and thin. A froxel is lit at a place a frame; the numbers
// are over every froxel about a lamp, wherever in its froxel the lamp stands.
import { describe, expect, it } from "vitest";
import { FROXEL_BEAM, FROXEL_FALLOFF } from "./froxelFalloff";

type V = [number, number, number];
const falloff = FROXEL_FALLOFF.js().fn("mycoFroxelFalloff") as (offset: V, ray: V, slice: V) => number;
/** 1 / d² at a place `p` from the lamp of a froxel whose slice runs from `from` to `to` along z. */
type Square = (p: V, from: number, to: number) => number;
const point: Square = (p) => 1 / Math.max(p[0] ** 2 + p[1] ** 2 + p[2] ** 2, 1e-7);
const biased = (bias: number): Square => (p) => 1 / (p[0] ** 2 + p[1] ** 2 + p[2] ** 2 + bias * bias);
const froxel = (width: number): Square => (p, from, to) => falloff([-p[0], -p[1], -p[2]], [0, 0, 1], [p[2] - from, to - p[2], width / 2]);
/** The mean of 1 / d² along the slice at `p`, in closed form: the mean of it over the places across is the froxel's. */
const exact: Square = (p, from, to) => {
  const h = Math.hypot(p[0], p[1], 1e-5);
  return (Math.atan(to / h) - Math.atan(from / h)) / (h * (to - from));
};

interface About {
  /** The light of all the froxels about the lamp, as a share of what it is. */
  light: number;
  /** The same of the column of froxels that holds the lamp. */
  column: number;
  /** A frame's deviation from the mean, over the same froxels, as a share of their light. */
  noise: number;
  /** The brightest a froxel is in a frame, over what it is. */
  most: number;
}

const PLACES = 240, LAMPS = 24, ACROSS = 3;
function about(f: Square, [width, thick]: readonly [number, number]): About {
  const along = Math.max(3, Math.ceil(1.2 / thick));
  let light = 0, true_ = 0, column = 0, trueColumn = 0, square = 0, trueSquare = 0, most = 0;
  for (let l = 0; l < LAMPS; l++) {
    const lamp = [0.5 + l * 0.754877666, 0.5 + l * 0.569840291, 0.5 + l * 0.438579021].map((v) => v % 1);
    for (let x = -ACROSS; x <= ACROSS; x++) for (let y = -ACROSS; y <= ACROSS; y++) for (let z = -along; z <= along; z++) {
      const from = (z - lamp[2]!) * thick, to = from + thick;
      let sum = 0, squares = 0, is = 0, peak = 0;
      for (let i = 0; i < PLACES; i++) {
        const p: V = [(x + (i + 0.5) / PLACES - lamp[0]!) * width, (y + ((i * 0.754877666) % 1) - lamp[1]!) * width, from + ((i * 0.569840291) % 1) * thick];
        const v = f(p, from, to);
        sum += v / PLACES;
        squares += (v * v) / PLACES;
        is += exact(p, from, to) / PLACES;
        peak = Math.max(peak, v);
      }
      light += sum;
      true_ += is;
      square += Math.max(squares - sum * sum, 0);
      trueSquare += is * is;
      most = Math.max(most, peak / is);
      if (x === 0 && y === 0) {
        column += sum;
        trueColumn += is;
      }
    }
  }
  return { light: light / true_, column: column / trueColumn, noise: Math.sqrt(square / trueSquare), most };
}

const FROXELS = { sampling: [0.25, 0.5], fogs: [0.13, 0.25], near: [0.05, 0.3] } as const;

describe("a light's inverse square as a froxel has it (K130)", { timeout: 60_000 }, () => {
  it("at the place alone has no bound: a frame is many times the froxel's light", () => {
    const at = about(point, FROXELS.sampling);
    expect(at.light).toBeCloseTo(1, 1);
    expect(at.noise).toBeGreaterThan(2);
    expect(at.most).toBeGreaterThan(50);
  });
  it.each(Object.entries(FROXELS))("is steady from frame to frame and keeps the light about a lamp (%s)", (_, size) => {
    const is = about(froxel(size[0]), size);
    expect(is.light).toBeGreaterThan(0.99);
    expect(is.light).toBeLessThan(1.01);
    expect(is.column).toBeGreaterThan(0.7);
    expect(is.noise).toBeLessThan(0.4);
    expect(is.most).toBeLessThan(4.5);
  });
  it("keeps the light Unreal's distance bias takes, which a froxel's size squared added to d² is", () => {
    for (const size of [FROXELS.sampling, FROXELS.fogs]) {
      const [width, thick] = size, bias = about(biased(Math.hypot(width, width, thick)), size);
      expect(bias.light).toBeLessThan(0.6);
      expect(bias.column).toBeLessThan(0.2);
    }
  });
  it("is 1 / d² from far away, before the lamp and behind it, and for a light beside the ray", () => {
    for (const [offset, d2] of [[[0, 0, 9], 81], [[0, 0, -9], 81], [[6, 0, 0], 36], [[2, 3, 6], 49]] as [V, number][]) {
      expect(falloff(offset, [0, 0, 1], [0.02, 0.03, 0.02]) * d2).toBeCloseTo(1, 2);
    }
  });
  it("gives back just the light its bound takes, however wide the froxel", () => {
    for (const half of [0.05, 0.3]) {
      // (a slice so thin that it is a place: the mean over a sphere of 1 / d² times its area, along a way off the ray)
      const END = 60, N = 60000, a = Math.SQRT1_2;
      let sum = 0;
      for (let i = 0; i < N; i++) {
        const d = ((i + 0.5) / N) * END;
        sum += (falloff([d * a, 0, d * a], [0, 0, 1], [5e-4, 5e-4, half]) * d * d) / N;
      }
      expect(sum).toBeCloseTo(1, 2);
    }
  });
});

describe("the part of a froxel's slice in a spot's cone (K134)", () => {
  const beam = FROXEL_BEAM.js().fn("mycoFroxelBeam") as (offset: V, ray: V, slice: V, direction: V, outer: number) => number[];
  const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // (a fixed walk over the unit sphere and the sizes)
  const turned = (i: number): V => {
    const z = 1 - 2 * ((0.5 + i * 0.754877666) % 1), a = 2 * Math.PI * ((i * 0.569840291) % 1), r = Math.sqrt(1 - z * z);
    return [r * Math.cos(a), r * Math.sin(a), z];
  };

  it("is where the places of the slice are in the cone, whichever way the two lie", () => {
    const met = { none: 0, part: 0, all: 0 };
    for (let i = 0; i < 4000; i++) {
      const ray = turned(i), direction = turned(7 * i + 3), out = turned(3 * i + 1), far = 0.05 + 3 * ((i * 0.438579021) % 1);
      const offset = out.map((v) => v * far) as V, before = 0.9 * ((i * 0.31) % 1) + 0.01, after = 0.9 * ((i * 0.77) % 1) + 0.01;
      const outer = Math.cos(((3 + ((i * 13) % 80)) * Math.PI) / 180);
      // the slice in steps: the lamp is at `offset` from the lit place, t on along the ray
      const STEPS = 400;
      let inside = 0, first = Infinity, last = -Infinity;
      for (let s = 0; s < STEPS; s++) {
        const t = -before + ((before + after) * (s + 0.5)) / STEPS;
        const from = ray.map((v, k) => v * t - offset[k]!) as V;
        if (dot(from, direction) >= outer * Math.hypot(...from)) {
          inside++;
          first = Math.min(first, t);
          last = Math.max(last, t);
        }
      }
      const [on, begins, ends] = beam(offset, ray, [before, after, 0.05], direction, outer) as V, step = (before + after) / STEPS;
      expect(Math.abs(begins + ends - inside * step)).toBeLessThan(1.5 * step);
      met[inside === 0 ? "none" : inside === STEPS ? "all" : "part"]++;
      if (inside === 0) continue;
      expect(Math.abs(on - begins - first)).toBeLessThan(1.5 * step);
      expect(Math.abs(on + ends - last)).toBeLessThan(1.5 * step);
      expect(begins / (begins + ends)).toBeCloseTo(before / (before + after), 6);
    }
    expect(Math.min(met.none, met.part, met.all)).toBeGreaterThan(50);
  });

  it("is the whole slice for a light with no cone", () => {
    expect(beam([0, 1, 0], [0, 0, 1], [0.2, 0.3, 0.1], [0, 1, 0], 0)).toEqual([0, 0.2, 0.3]);
  });
});
