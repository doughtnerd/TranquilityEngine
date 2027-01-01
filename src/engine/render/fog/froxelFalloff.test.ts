// K130: a light's inverse square as a froxel has it (`froxelFalloff.ts`), against what it stands for: the exact mean of
// 1 / d² over the froxel. Froxels of the fixture `manylights3d` (medium fog over 20 m): the many lights' sampling froxel
// and the fog's own at 5 m, and one close to the camera, long and thin. A froxel is lit at a place a frame; the numbers
// are over every froxel about a lamp, wherever in its froxel the lamp stands.
import { describe, expect, it } from "vitest";
import { FROXEL_FALLOFF, FROXEL_SPOT, FROXEL_SPREAD } from "./froxelFalloff";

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
  it("keeps the light at the spread the lamps are given, and is steadier for it", () => {
    const wide: Square = (p, from, to) => falloff([-p[0], -p[1], -p[2]], [0, 0, 1], [p[2] - from, to - p[2], FROXELS.sampling[0] * FROXEL_SPREAD]);
    const is = about(wide, FROXELS.sampling), half = about(froxel(FROXELS.sampling[0]), FROXELS.sampling);
    expect(is.light).toBeGreaterThan(0.97);
    expect(is.light).toBeLessThan(1.01);
    expect(is.noise).toBeLessThan(0.75 * half.noise);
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

describe("a spot's light as a froxel has it (K134)", { timeout: 60_000 }, () => {
  const spot = FROXEL_SPOT.js().fn("mycoFroxelSpot") as (offset: V, ray: V, slice: V, direction: V, cone: [number, number]) => number[];
  const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  /** The scale and the bias of a cone of `outer` degrees to each side, whole within `inner`. */
  const cone = (inner: number, outer: number): [number, number] => {
    const edge = Math.cos((outer * Math.PI) / 180), scale = 1 / (Math.cos((inner * Math.PI) / 180) - edge);
    return [scale, -edge * scale];
  };
  /** The true cone's light at `from`, the way from the lamp. */
  const true_ = (from: V, direction: V, [scale, bias]: [number, number]) => {
    const d = Math.hypot(...from);
    return Math.min(Math.max((dot(from, direction) / d) * scale + bias, 0), 1) ** 2 / (d * d);
  };
  // (a fixed walk over the unit sphere)
  const turned = (i: number): V => {
    const z = 1 - 2 * ((0.5 + i * 0.754877666) % 1), a = 2 * Math.PI * ((i * 0.569840291) % 1), r = Math.sqrt(1 - z * z);
    return [r * Math.cos(a), r * Math.sin(a), z];
  };

  it("is the slice's mean of the true cone where the froxel is small beside the beam, whichever way the two lie", () => {
    let met = 0;
    for (let i = 0; i < 1500; i++) {
      const ray = turned(i), direction = turned(7 * i + 3), out = turned(3 * i + 1), far = 3 + 3 * ((i * 0.438579021) % 1);
      const offset = out.map((v) => v * far) as V, before = 0.4 * ((i * 0.31) % 1) + 0.01, after = 0.4 * ((i * 0.77) % 1) + 0.01;
      const shape = cone(10, 20 + ((i * 13) % 55)), STEPS = 400;
      let mean = 0;
      for (let s = 0; s < STEPS; s++) {
        const t = -before + ((before + after) * (s + 0.5)) / STEPS;
        mean += true_(ray.map((v, k) => v * t - offset[k]!) as V, direction, shape) / STEPS;
      }
      const is = spot(offset, ray, [before, after, 0.01], direction, shape)[3]!;
      expect(Math.abs(is - mean) * far * far).toBeLessThan(0.02);
      if (mean * far * far > 0.05) met++;
    }
    expect(met).toBeGreaterThan(100);
  });

  it("has at each height under the lamp all the light of the true cone there, however much wider the froxel is", () => {
    const down: V = [0, -1, 0], shape = cone(6, 12), thin = 5e-4;
    for (const height of [0.5, 1, 4]) for (const width of [0.05, 0.4]) {
      const END = height * 0.3 + width * 12, N = 20000;
      let sum = 0, should = 0;
      for (let i = 0; i < N; i++) {
        const r = ((i + 0.5) / N) * END;
        sum += spot([-r, height, 0], [0, 0, 1], [thin, thin, width], down, shape)[3]! * r;
        should += true_([r, -height, 0], down, shape) * r;
      }
      expect(sum / should).toBeCloseTo(1, 2);
    }
  });

  it("is steady under the lamp, where the cone is thinner than the froxel, as the froxel is lit at another place", () => {
    const shape = cone(6, 12), width = 0.25, thick = 0.5;
    const halton = (index: number, base: number) => {
      let value = 0;
      for (let part = 1 / base; index > 0; index = Math.floor(index / base), part /= base) value += (index % base) * part;
      return value;
    };
    for (const lamp of [[0.5, 0.5], [0.1, 0.3], [0, 0.5]] as const) for (const under of [0.15, 0.4, 0.9]) {
      const lit: number[] = [], alone: number[] = [];
      for (let frame = 1; frame <= 8; frame++) {
        const at = [halton(frame, 2), halton(frame, 3) - 0.5, halton(frame, 5)] as V;
        const offset: V = [(lamp[0] - at[0]) * width, under - at[1] * width, (lamp[1] - at[2]) * thick];
        lit.push(spot(offset, [0, 0, 1], [at[2] * thick, (1 - at[2]) * thick, width * FROXEL_SPREAD], [0, -1, 0], shape)[3]!);
        alone.push(true_(offset.map((v) => -v) as V, [0, -1, 0], shape));
      }
      // as the fog keeps them: nine tenths of what it was, the eight places over and over
      const noise = (of: number[]) => {
        let kept = of.reduce((x, y) => x + y) / of.length;
        const seen: number[] = [];
        for (let frame = 0; frame < 80; frame++) {
          kept += (of[frame % 8]! - kept) * 0.1;
          if (frame >= 72) seen.push(kept);
        }
        const mean = seen.reduce((x, y) => x + y) / 8;
        return (Math.max(...seen) - Math.min(...seen)) / mean;
      };
      expect(noise(lit)).toBeLessThan(0.16);
      // (the place alone is beside the cone in every frame, or in most)
      if (alone.some((v) => v > 0)) expect(noise(alone)).toBeGreaterThan(2 * noise(lit));
    }
  });

  it("is asked about at a place inside the true cone, and is dark above the lamp", () => {
    for (let i = 0; i < 2000; i++) {
      const ray = turned(i), direction = turned(7 * i + 3), out = turned(3 * i + 1), far = 2 * ((i * 0.438579021) % 1);
      const shape = cone(5, 10 + ((i * 13) % 60)), width = 0.02 + 0.5 * ((i * 0.17) % 1);
      const [x, y, z, light] = spot(out.map((v) => v * far) as V, ray, [0.2, 0.3, width], direction, shape) as [number, number, number, number];
      expect(Number.isFinite(light) && light >= 0).toBe(true);
      if (light > 0) expect(true_([x, y, z], direction, shape)).toBeGreaterThan(0);
    }
    expect(spot([0, -1, 0], [0, 0, 1], [0.2, 0.3, 0.1], [0, -1, 0], cone(6, 12))[3]).toBe(0);
  });

  it("is a point light's for a light with no cone", () => {
    const offset: V = [0.1, 0.4, -0.2], slice: V = [0.2, 0.3, 0.1];
    expect(spot(offset, [0, 0, 1], slice, [0, 1, 0], [0, 1])).toEqual([-0.1, -0.4, 0.2, falloff(offset, [0, 0, 1], slice)]);
  });
});
