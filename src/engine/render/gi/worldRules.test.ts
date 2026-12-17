// ADR 0784 §4–§5 (T25–T27): the world lighting's rules, run as JavaScript: the radiance word's round trip, a light's
// falloff and cone, the light grid's overlap test, toroidal slots, faces, the reservoir and the relight phases. The
// same text compiles to WGSL (naga-validated with the kernels) and GLSL.
import { describe, expect, it } from "vitest";
import { GI_RADIANCE_LOW, GI_WORLD_RULES } from "./worldRules";

const rules = GI_WORLD_RULES.js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const pack = f<(c: number[]) => number>("giPackRadiance");
const unpack = f<(w: number) => number[]>("giUnpackRadiance");
const falloff = f<(d: number, range: number) => number>("giLightFalloff");
const cone = f<(c: number, o: number, i: number) => number>("giSpotCone");
const touches = f<(c: number[], r: number, lo: number[], hi: number[]) => boolean>("giSphereTouchesBox");
const wrap = f<(v: number, n: number) => number>("giWrap");
const faceNormal = f<(face: number) => number[]>("giFaceNormal");
const facing = f<(d: number[], axis: number) => number>("giFaceFacing");
const hash = f<(x: number) => number>("giHash");
const take = f<(sum: number, w: number, u: number) => boolean>("giReservoirTake");
const inPhase = f<(i: number, period: number, phase: number) => boolean>("giInPhase");

describe("GI's world lighting rules (ADR 0784 §4–§5)", () => {
  it("packs radiance into one word within 1.1 % (red, green) and 2.2 % (blue), black below the floor", () => {
    for (const v of [1e-4, 0.003, 0.18, 1, 7.5, 1000, 30000]) {
      const [r, g, b] = unpack(pack([v, v * 0.5, v * 2]));
      expect(Math.abs(r! / v - 1)).toBeLessThan(0.011);
      expect(Math.abs(g! / (v * 0.5) - 1)).toBeLessThan(0.011);
      expect(Math.abs(b! / (v * 2) - 1)).toBeLessThan(0.022);
    }
    expect(unpack(pack([0, 2 ** (GI_RADIANCE_LOW - 1), 0]))).toEqual([0, 0, 0]);
    expect(pack([0, 0, 0])).toBe(0);
    expect(pack([1e30, 1e30, 1e30]) >>> 0).toBe(0xffffffff); // saturates at the top code
  });

  it("falls off as 1 / d², windowed to nothing at the range, and fills a spot's cone smoothly", () => {
    expect(falloff(2, 0)).toBeCloseTo(0.25);
    expect(falloff(1, 100)).toBeCloseTo(1, 3);
    expect(falloff(10, 10)).toBe(0);
    expect(falloff(5, 10)).toBeLessThan(1 / 25);
    expect(falloff(0, 0)).toBe(10000); // 1 cm at least
    expect(cone(1, 0.8, 0.9)).toBe(1);
    expect(cone(0.7, 0.8, 0.9)).toBe(0);
    expect(cone(0.85, 0.8, 0.9)).toBeCloseTo(0.5);
  });

  it("puts a light in the cells its range reaches", () => {
    expect(touches([0, 0, 0], 1, [0.5, -1, -1], [2, 1, 1])).toBe(true);
    expect(touches([0, 0, 0], 1, [0.8, 0.8, 0.8], [2, 2, 2])).toBe(false); // the box's corner is √1.92 away
    expect(touches([5, 5, 5], 0.1, [4, 4, 4], [6, 6, 6])).toBe(true); // inside
  });

  it("wraps whole coordinates either side of zero, and names faces as the layout's slabs", () => {
    expect([-5, -1, 0, 3, 16, 21].map((v) => wrap(v, 16))).toEqual([11, 15, 0, 3, 0, 5]);
    expect([0, 1, 2, 3, 4, 5].map(faceNormal)).toEqual([
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]);
    // A ray going +x sees the voxel's -x face; going -y, its +y face.
    expect(facing([1, 0, 0], 0)).toBe(1);
    expect(facing([0, -1, 0], 1)).toBe(2);
  });

  it("samples a reservoir in proportion to the weights", () => {
    const weights = [1, 3, 0, 4];
    const picks = [0, 0, 0, 0];
    for (let s = 0; s < 8000; s++) {
      let sum = 0;
      let pick = -1;
      weights.forEach((w, i) => {
        sum += w;
        if (take(sum, w, hash(s * 4 + i))) pick = i;
      });
      picks[pick]!++;
    }
    expect(picks[2]).toBe(0);
    weights.forEach((w, i) => expect(picks[i]! / 8000).toBeCloseTo(w / 8, 1));
  });

  it("relights a 1 / period share of the faces a frame, every face once over period frames", () => {
    const seen = new Array(24).fill(0);
    for (let phase = 0; phase < 4; phase++) for (let i = 0; i < 24; i++) if (inPhase(i, 4, phase)) seen[i]++;
    expect(seen.every((n) => n === 1)).toBe(true);
  });

  it("compiles to WGSL and GLSL", () => {
    const code = (t: string) => t.replace(/\/\/.*$/gm, "");
    const wgsl = code(GI_WORLD_RULES.text("wgsl"));
    const glsl = code(GI_WORLD_RULES.text("glsl"));
    expect(wgsl).toContain("fn giPackRadiance(");
    expect(glsl).toContain("uint giPackRadiance(");
    expect(glsl).not.toMatch(/\b(half|sample|filter|input|output)\b/);
    expect(wgsl).not.toMatch(/\b(target|type|set|from)\b/);
  });
});
