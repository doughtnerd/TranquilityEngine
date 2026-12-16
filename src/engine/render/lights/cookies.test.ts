import { describe, expect, it } from "vitest";
import { COOKIE_KSL, COOKIE_PROJECTIONS, cookieAtlasUv, cookieKind, cookieRectUniform, cookieValue, directionalCookieUv, pointCookieDirection, pointCookieUv, spotCookieUv, type CookieRect } from "./cookies";

type V3 = [number, number, number];
const fract = (x: number): number => x - Math.floor(x);

describe("which lights take a cookie (ADR 0785 §2.1)", () => {
  it("spot and directional a 2D texture, point a cube, area rectangles a 2D texture, ambient none", () => {
    expect([cookieKind("spot"), cookieKind("directional"), cookieKind("point"), cookieKind("area"), cookieKind("ambient")]).toEqual(["2d", "2d", "cube", "2d", "none"]);
  });

  it("discs and tubes take none: only the rectangle emits a texture", () => {
    expect([cookieKind("area", "rectangle"), cookieKind("area", "disc"), cookieKind("area", "tube")]).toEqual(["2d", "none", "none"]);
  });
});

describe("cookie projections (ADR 0785 §2.3)", () => {
  it("spot: the cone's edge is the cookie's edge for every spotAngle; the axis is (0.5, 0.5); false behind the light and off the cookie", () => {
    const out = [0, 0];
    for (const angle of [10, 45, 90, 120, 170]) {
      const half = (angle * Math.PI) / 360;
      expect(spotCookieUv([0, 0, 3], angle, out)).toBe(true);
      expect(out[0]).toBeCloseTo(0.5, 12);
      expect(out[1]).toBeCloseTo(0.5, 12);
      // On the cone's edge along X and along Y: the cookie's edges.
      expect(spotCookieUv([Math.sin(half) * 2, 0, Math.cos(half) * 2], angle, out)).toBe(true);
      expect(out[0]).toBeCloseTo(1, 9);
      spotCookieUv([0, -Math.sin(half), Math.cos(half)], angle, out);
      expect(out[1]).toBeCloseTo(0, 9);
      // Just past the edge: off the cookie.
      const past = half * 1.05;
      expect(spotCookieUv([-Math.sin(past), 0, Math.cos(past)], angle, out)).toBe(false);
    }
    expect(spotCookieUv([0, 0, -1], 60, out)).toBe(false);
    expect(spotCookieUv([0.1, 0, 0], 60, out)).toBe(false);
  });

  it("spot: +X in light space is +u, +Y is +v", () => {
    const out = [0, 0];
    spotCookieUv([0.2, 0, 1], 90, out);
    expect(out[0]).toBeGreaterThan(0.5);
    expect(out[1]).toBeCloseTo(0.5, 12);
    spotCookieUv([0, 0.2, 1], 90, out);
    expect(out[0]).toBeCloseTo(0.5, 12);
    expect(out[1]).toBeGreaterThan(0.5);
  });

  it("point: pointCookieDirection inverts pointCookieUv over the sphere (octahedral, 0–1)", () => {
    const uv = [0, 0], dir = [0, 0, 0];
    for (let i = 0; i < 400; i++) {
      // A spiral over the sphere.
      const z = 1 - (2 * (i + 0.5)) / 400;
      const r = Math.sqrt(1 - z * z), phi = i * 2.399963;
      const d: V3 = [r * Math.cos(phi), r * Math.sin(phi), z];
      pointCookieUv([d[0] * 3, d[1] * 3, d[2] * 3], uv);
      expect(uv[0]).toBeGreaterThanOrEqual(0);
      expect(uv[0]).toBeLessThanOrEqual(1);
      expect(uv[1]).toBeGreaterThanOrEqual(0);
      expect(uv[1]).toBeLessThanOrEqual(1);
      pointCookieDirection(uv[0], uv[1], dir);
      for (let k = 0; k < 3; k++) expect(dir[k]).toBeCloseTo(d[k], 9);
    }
    // +Z is the square's centre; −Z its corners.
    pointCookieUv([0, 0, 1], uv);
    expect(uv).toEqual([0.5, 0.5]);
    pointCookieDirection(0, 0, dir);
    expect(dir[2]).toBeCloseTo(-1, 12);
  });

  it("directional: one cookieSize along right/up advances u/v by exactly 1; cookieOffset shifts it; the result wraps to 0–1 for negative positions too", () => {
    const out = [0, 0];
    const right: V3 = [1, 0, 0], up: V3 = [0, 0, 1];
    directionalCookieUv([1, 5, 2], right, up, [4, 8], [0, 0], out);
    expect(out[0]).toBeCloseTo(0.25, 12);
    expect(out[1]).toBeCloseTo(0.25, 12);
    // One size further along each: the same place in the tile.
    directionalCookieUv([5, -3, 10], right, up, [4, 8], [0, 0], out);
    expect(out[0]).toBeCloseTo(0.25, 12);
    expect(out[1]).toBeCloseTo(0.25, 12);
    directionalCookieUv([1, 5, 2], right, up, [4, 8], [0.5, 0.125], out);
    expect(out[0]).toBeCloseTo(0.75, 12);
    expect(out[1]).toBeCloseTo(0.375, 12);
    directionalCookieUv([-1, 0, -2], right, up, [4, 8], [0, 0], out);
    expect(out[0]).toBeCloseTo(0.75, 12);
    expect(out[1]).toBeCloseTo(0.75, 12);
  });

  it("atlas UV: 0 and 1 land on the rectangle's inner edges (not its border); UVs outside 0–1 wrap inside the rectangle", () => {
    const rect: CookieRect = { x: 520, y: 4, width: 256, height: 128, mips: 6 };
    const out = [0, 0];
    cookieAtlasUv([0, 0], rect, 2048, out);
    expect(out).toEqual([520 / 2048, 4 / 2048]);
    cookieAtlasUv([0.5, 0.5], rect, 2048, out);
    expect(out[0]).toBeCloseTo((520 + 128) / 2048, 12);
    expect(out[1]).toBeCloseTo((4 + 64) / 2048, 12);
    cookieAtlasUv([0.999999, 0.999999], rect, 2048, out);
    expect(out[0]).toBeCloseTo((520 + 256) / 2048, 6);
    expect(out[1]).toBeCloseTo((4 + 128) / 2048, 6);
    cookieAtlasUv([1.25, -0.25], rect, 2048, out);
    expect(out[0]).toBeCloseTo((520 + 64) / 2048, 12);
    expect(out[1]).toBeCloseTo((4 + 96) / 2048, 12);
  });

  it("cookieRectUniform divides by the atlas size, at the given offset", () => {
    const out = new Float32Array(8);
    cookieRectUniform({ x: 4, y: 524, width: 512, height: 256, mips: 7 }, 1024, out, 4);
    expect(Array.from(out)).toEqual([0, 0, 0, 0, 4 / 1024, 524 / 1024, 0.5, 0.25]);
  });

  it("cookieValue is rgb × a", () => {
    const out = [0, 0, 0];
    cookieValue(1, 0.5, 0.25, 0.5, out);
    expect(out).toEqual([0.5, 0.25, 0.125]);
  });

  it("the KSL twins (COOKIE_KSL) match these mirrors through shaderSource's JS evaluation", () => {
    const js = COOKIE_PROJECTIONS.js();
    const spot = js.fn(COOKIE_KSL.spot) as (l: number[], t: number) => number[];
    const point = js.fn(COOKIE_KSL.point) as (l: number[]) => number[];
    const directional = js.fn(COOKIE_KSL.directional) as (...a: number[][]) => number[];
    const atlas = js.fn(COOKIE_KSL.atlas) as (uv: number[], rect: number[]) => number[];
    const value = js.fn(COOKIE_KSL.value) as (t: number[]) => number[];
    const out = [0, 0], out3 = [0, 0, 0];
    for (const local of [[0.3, -0.2, 1], [-0.5, 0.4, 2], [0, 0, 1], [2, 1, 0.5]] as V3[]) {
      for (const angle of [30, 90, 150]) {
        const inside = spotCookieUv(local, angle, out);
        const k = spot(local, Math.tan((angle * Math.PI) / 360));
        expect(k[0]).toBeCloseTo(out[0], 9);
        expect(k[1]).toBeCloseTo(out[1], 9);
        expect(k[0] >= 0 && k[0] <= 1 && k[1] >= 0 && k[1] <= 1).toBe(inside);
      }
    }
    // Behind a spot the KSL lands off the cookie.
    const behind = spot([0, 0, -1], 1);
    expect(behind[0] < 0 || behind[0] > 1).toBe(true);
    for (const local of [[1, 2, 3], [-1, 0.5, -2], [0.2, -3, -0.1], [0, 0, -1], [0, 0, 1], [-0.7, -0.7, 0]] as V3[]) {
      pointCookieUv(local, out);
      const k = point(local);
      expect(k[0]).toBeCloseTo(out[0], 9);
      expect(k[1]).toBeCloseTo(out[1], 9);
    }
    // Directional: the KSL is unwrapped (so mips follow its gradient); the mirror is its wrap. The atlas read wraps.
    const rect: CookieRect = { x: 12, y: 268, width: 256, height: 64, mips: 5 };
    const r4 = [0, 0, 0, 0];
    cookieRectUniform(rect, 1024, r4);
    for (const world of [[3, 1, -7], [-13, 2, 4.5], [0.5, 0, 0.25]] as V3[]) {
      const right: V3 = [0.6, 0, 0.8], up: V3 = [-0.8, 0, 0.6];
      directionalCookieUv(world, right, up, [5, 3], [0.3, 0.1], out);
      const k = directional(world, right, up, [5, 3], [0.3, 0.1]);
      expect(fract(k[0])).toBeCloseTo(out[0], 9);
      expect(fract(k[1])).toBeCloseTo(out[1], 9);
      const mirror = [0, 0];
      cookieAtlasUv([k[0], k[1]], rect, 1024, mirror);
      const a = atlas(k, r4);
      expect(a[0]).toBeCloseTo(mirror[0], 9);
      expect(a[1]).toBeCloseTo(mirror[1], 9);
    }
    cookieValue(0.8, 0.6, 0.4, 0.25, out3);
    const v = value([0.8, 0.6, 0.4, 0.25]);
    for (let i = 0; i < 3; i++) expect(v[i]).toBeCloseTo(out3[i], 12);
  });
});
