// ADR 0785 §2.4, T20 and T22: cookies in the many-lights pass. The light table packs a cookie's atlas rectangle into one
// word and a point or spot light's cookie axes into its unused half-axes; the kernels' KSL (`LIGHT_COOKIES`, run here as
// its JavaScript twin) rebuilds the forward path's cookie row from them, so a pixel lit by the pass reads the same atlas
// texel, at the same level, as the forward light loop (`writeCookieRow` + `mycoCookieLookup`). Also the footprint a
// compute kernel uses in place of a fragment's screen derivatives (`mlSurfaceStep`).
import { describe, expect, it } from "vitest";
import { COOKIE_LOOKUP, writeCookieRow, type CookieLightPose } from "../lights/cookieRows";
import type { CookieRect } from "../lights/cookies";
import { cookieMipCount } from "../lights/cookieAtlas";
import { fakeGpu } from "./fakeGpu.testSupport";
import type { ManyLightDescription } from "./index";
import { LIGHT, NONE } from "./layout";
import { LIGHT_COOKIES } from "./lightEval";
import { LightTable } from "./lightTable";
import { COOKIE_WGSL, SAMPLING_KERNEL } from "./sampling";
import { SHADE_KERNEL } from "./shade";
import { volumeKernel } from "./volume";

type V2 = [number, number];
type V3 = [number, number, number];
const js = LIGHT_COOKIES.js();
const rectOf = js.fn("mlCookieRect") as unknown as (word: number, size: V2) => number[];
const levelsOf = js.fn("mlCookieLevels") as unknown as (word: number) => number[];
const tanHalf = js.fn("mlSpotTanHalf") as unknown as (scale: number, offset: number) => number;
const lookupAt = js.fn("mlCookieLookupAt") as unknown as (word: number, size: V2, kind: number, o: V3, r: V3, u: V3, f: V3, t: number, p: V3, dx: V3, dy: V3) => number[];
const coarse = js.fn("mlCookieCoarse") as unknown as (l: number[], word: number) => number[];
const whole = js.fn("mlCookieWhole") as unknown as (l: number[], word: number, size: V2) => number[];
const step = js.fn("mlSurfaceStep") as unknown as (p: V3, n: V3, ray: V3) => number[];
const forward = COOKIE_LOOKUP.js().fn("mycoCookieLookup") as unknown as (r0: number[], r1: number[], r2: number[], r3: number[], r4: number[], p: V3, dx: V3, dy: V3) => number[];

const rand = (() => {
  let s = 12345;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
})();
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function light(over: Partial<ManyLightDescription> = {}): ManyLightDescription {
  return {
    type: "spot",
    position: [1, 2, 3],
    direction: [0, 0, 1],
    axisX: [1, 0, 0],
    axisY: [0, 1, 0],
    areaShape: "rectangle",
    width: 1,
    height: 1,
    range: 10,
    color: [1, 1, 1],
    spotAngle: 60,
    spotSoftness: 0.3,
    iesRow: -1,
    castShadows: false,
    sourceRadius: 0,
    shadowSoftness: 0.3,
    virtualMap: -1,
    ...over,
  };
}

/** The table's row for `l`, as floats and words. */
function row(l: ManyLightDescription): { f: Float32Array; u: Uint32Array } {
  const gpu = fakeGpu();
  new LightTable(gpu.device, gpu.commands).set([l], 1);
  const u = new Uint32Array(gpu.commands.writes.at(-1)!.words);
  return { f: new Float32Array(u.buffer), u };
}

const rect = (x: number, y: number, width: number, height: number): CookieRect => ({ x, y, width, height, mips: cookieMipCount(width, height) });

describe("the light table's cookie word (T20)", () => {
  it("holds the rectangle whole: the KSL decodes the forward row's r0, r2.w and r3.w from it", () => {
    for (const atlas of [1024, 2048, 4096]) {
      for (let i = 0; i < 40; i++) {
        const w = 2 ** (2 + Math.floor(rand() * 8)), h = 2 ** (2 + Math.floor(rand() * 8));
        const r = rect(Math.floor(rand() * (atlas - w - 4)) + 4, Math.floor(rand() * (atlas - h - 4)) + 4, w, h);
        const { u } = row(light({ cookie: r }));
        const expected = new Float32Array(20);
        writeCookieRow(expected, 0, { kind: "spot", origin: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], spotAngle: 60, size: [1, 1], offset: [0, 0] }, r, atlas);
        const got = rectOf(u[LIGHT.COOKIE]!, [atlas, atlas]);
        for (let k = 0; k < 4; k++) expect(got[k]).toBeCloseTo(expected[k]!, 7);
        expect(levelsOf(u[LIGHT.COOKIE]!)).toEqual([expected[11], expected[15]]);
      }
    }
  });

  it("is NONE without a cookie, and only a cookie puts a point or spot light's axes in its half-axes", () => {
    const plain = row(light({ axisX: [0, 1, 0], axisY: [0, 0, 1] }));
    expect(plain.u[LIGHT.COOKIE]).toBe(NONE);
    expect([plain.f[LIGHT.AXIS_X], plain.f[LIGHT.AXIS_X + 1], plain.f[LIGHT.AXIS_Y + 2]]).toEqual([0, 0, 0]);
    for (const type of ["spot", "point"] as const) {
      const c = row(light({ type, axisX: [0, 1, 0], axisY: [0, 0, 1], cookie: rect(4, 4, 64, 64) }));
      expect([c.f[LIGHT.AXIS_X], c.f[LIGHT.AXIS_X + 1], c.f[LIGHT.AXIS_X + 2]]).toEqual([0, 1, 0]);
      expect([c.f[LIGHT.AXIS_Y], c.f[LIGHT.AXIS_Y + 1], c.f[LIGHT.AXIS_Y + 2]]).toEqual([0, 0, 1]);
    }
    // An area light's half-axes stay its size.
    const a = row(light({ type: "area", width: 4, height: 2, cookie: rect(4, 4, 64, 64) }));
    expect([a.f[LIGHT.AXIS_X], a.f[LIGHT.AXIS_Y + 1]]).toEqual([2, 1]);
  });
});

describe("the kernels' cookie read matches the forward light loop's (T20)", () => {
  it("spot and point lights: the same atlas UV, level and inside test from the table as from the forward row", () => {
    const atlas = 2048;
    for (const kind of ["spot", "point"] as const) {
      for (let i = 0; i < 200; i++) {
        const fwd = norm([rand() - 0.5, rand() - 0.5, rand() - 0.5]);
        const right = norm(cross(fwd, Math.abs(fwd[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
        const up = cross(fwd, right);
        const origin: V3 = [rand() * 10, rand() * 10, rand() * 10];
        const angle = 10 + rand() * 160;
        const r = rect(4 + Math.floor(rand() * 1000), 4 + Math.floor(rand() * 1000), 2 ** (2 + Math.floor(rand() * 8)), 2 ** (2 + Math.floor(rand() * 8)));
        const l = light({ type: kind, position: origin, direction: fwd, axisX: right, axisY: up, spotAngle: angle, cookie: r });
        const { f, u } = row(l);
        // The forward path's row for the same light (`lighting.ts`' pose of the node's axes).
        const pose: CookieLightPose = { kind, origin, right, up, forward: fwd, spotAngle: angle, size: [1, 1], offset: [0, 0] };
        const fr = new Float32Array(20);
        writeCookieRow(fr, 0, pose, r, atlas);
        const v = (k: number) => [fr[k * 4]!, fr[k * 4 + 1]!, fr[k * 4 + 2]!, fr[k * 4 + 3]!];
        // A point in front of the light, and a small footprint.
        const p: V3 = [origin[0] + fwd[0] * 3 + (rand() - 0.5), origin[1] + fwd[1] * 3 + (rand() - 0.5), origin[2] + fwd[2] * 3 + (rand() - 0.5)];
        const dx: V3 = [rand() * 0.01, rand() * 0.01, 0], dy: V3 = [0, rand() * 0.01, rand() * 0.01];
        const expected = forward(v(0), v(1), v(2), v(3), v(4), p, dx, dy);
        const th = kind === "spot" ? tanHalf(f[LIGHT.CONE_SCALE]!, f[LIGHT.CONE_OFFSET]!) : 1;
        const pos = (at: number): V3 => [f[at]!, f[at + 1]!, f[at + 2]!];
        const got = lookupAt(u[LIGHT.COOKIE]!, [atlas, atlas], kind === "spot" ? 1 : 2, pos(LIGHT.POSITION), pos(LIGHT.AXIS_X), pos(LIGHT.AXIS_Y), pos(LIGHT.DIRECTION), th, p, dx, dy);
        // float32 rounding of the table's floats, and the cone's tan rebuilt from its glTF cosine.
        expect(got[3]).toBe(expected[3]);
        if (expected[3]! > 0) {
          expect(Math.abs(got[0]! - expected[0]!)).toBeLessThan(2e-4);
          expect(Math.abs(got[1]! - expected[1]!)).toBeLessThan(2e-4);
          expect(Math.abs(got[2]! - expected[2]!)).toBeLessThan(0.02);
        }
      }
    }
  });

  it("the spot's tan of its half-angle comes back from the table's glTF cone for every angle and softness", () => {
    for (const angle of [1, 10, 60, 120, 179]) {
      for (const softness of [0, 0.5, 1]) {
        const { f } = row(light({ spotAngle: angle, spotSoftness: softness }));
        expect(tanHalf(f[LIGHT.CONE_SCALE]!, f[LIGHT.CONE_OFFSET]!)).toBeCloseTo(Math.tan((angle * Math.PI) / 360), 2);
      }
    }
  });

  it("an atlas that is not square (the render core's has rows of profiles under it) keeps each axis's own size", () => {
    const word = row(light({ cookie: rect(20, 36, 64, 16) })).u[LIGHT.COOKIE]!;
    expect(rectOf(word, [256, 512])).toEqual([20 / 256, 36 / 512, 64 / 256, 16 / 512]);
  });

  it("reads no texel its rectangle does not fill whole at the coarser level read", () => {
    const word = row(light({ cookie: rect(20, 36, 64, 16) })).u[LIGHT.COOKIE]!;
    const at = (x: number, y: number, level: number) => whole([x / 256, y / 512, level, 1], word, [256, 512]).map((v, i) => v * [256, 512][i]!);
    // At the finest level the border is whole, so the picture's own edge is read where it is.
    expect(at(20, 36, 0)).toEqual([20, 36]);
    expect(at(84, 52, 0)).toEqual([84, 52]);
    // Texels of 8: whole ones span 16 to 88 across and 32 to 56 down.
    expect(at(20, 36, 2.5)).toEqual([20, 36]);
    expect(at(0, 0, 2.5)).toEqual([20, 36]);
    expect(at(200, 200, 2.5)).toEqual([84, 52]);
    // A rectangle off the texels of its level: 21 - 4 = 17 begins inside one, so the first whole one is 24 to 32.
    const off = row(light({ cookie: rect(21, 36, 64, 16) })).u[LIGHT.COOKIE]!;
    expect(whole([21 / 256, 40 / 512, 3, 1], off, [256, 512])[0]! * 256).toBe(28);
  });

  it("sampling's weight reads the rectangle's last level (its shorter side 4 texels) at the same UV", () => {
    const word = row(light({ cookie: rect(100, 200, 256, 64) })).u[LIGHT.COOKIE]!;
    expect(coarse([0.25, 0.5, 1.5, 1], word)).toEqual([0.25, 0.5, cookieMipCount(256, 64) - 1, 1]);
  });
});

describe("a compute kernel's footprint (T20)", () => {
  it("is where the next pixel's ray meets the surface's tangent plane, clamped when edge-on", () => {
    // A floor 2 m below the eye, seen 10 m ahead: the next row's ray lands farther along it than the next column's.
    const p: V3 = [0, -2, 10];
    const n: V3 = [0, 1, 0];
    const across = step(p, n, [0.01, -0.2, 1]);
    const ahead = step(p, n, [0, -0.199, 1]);
    // The plane holds both steps.
    expect(Math.abs(across[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(ahead[1]!)).toBeLessThan(1e-9);
    expect(across[0]).toBeCloseTo(0.1, 6);
    expect(ahead[2]).toBeGreaterThan(0.04);
    // Facing the eye, the step is the ray's at the same depth.
    expect(step([0, 0, 5], [0, 0, -1], [0.002, 0, 1])).toEqual([0.01, 0, 0]);
    // Edge-on, at most 8 times that.
    const edge = step([0, 0, 5], [0, 1, 0], [0.002, 1e-9, 1]);
    expect(Math.hypot(...(edge as V3))).toBeLessThanOrEqual(Math.hypot(0.002 * 40, 0, 35) + 1e-9);
  });
});

describe("the kernels bind the atlas (T20, T22)", () => {
  it("sampling, shading and every volume variant declare it and read cookies", () => {
    for (const code of [SAMPLING_KERNEL.code, SHADE_KERNEL.code, volumeKernel(0).code, volumeKernel(3).code]) {
      expect(code).toContain("var cookieAtlas: texture_2d<f32>;");
      expect(code).toContain("var cookieSampler: sampler;");
      expect(code).toContain(COOKIE_WGSL.trim().slice(0, 40));
    }
    expect(SAMPLING_KERNEL.code).toContain("* cookieWeight(light, s)");
    expect(SHADE_KERNEL.code).toContain("mlAreaCookieAt(light.cookie");
    expect(volumeKernel(0).code).toContain("f * mlLightCookie(light, light.position, light.axisX, light.axisY, light.direction, p, froxelStep[0], froxelStep[1], false)");
  });
});
