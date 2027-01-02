// ADR 0784 §4–§5 (T25–T27): the world lighting's rules, run as JavaScript: the radiance word's round trip, a light's
// falloff and cone, the light grid's overlap test, toroidal slots, faces, the reservoir and the relight phases. The
// same text compiles to WGSL (naga-validated with the kernels) and GLSL.
import { describe, expect, it } from "vitest";
import { COOKIE_ROW_FLOATS, writeCookieRow, type CookieLightPose } from "../lights/cookieRows";
import { GI_COOKIE_RULES, GI_RADIANCE_LOW, GI_WORLD_RULES } from "./worldRules";
import { giWorldKernelWgsl } from "./worldKernels";

const rules = GI_WORLD_RULES.js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const pack = f<(c: number[]) => number>("giPackRadiance");
const unpack = f<(w: number) => number[]>("giUnpackRadiance");
const falloff = f<(d: number, range: number) => number>("giLightFalloff");
const cone = f<(c: number, o: number, i: number) => number>("giSpotCone");
const faceRadiance = f<(albedo: number[], direct: number[], bounced: number[]) => number[]>("giFaceRadiance");
const touches = f<(c: number[], r: number, lo: number[], hi: number[]) => boolean>("giSphereTouchesBox");
const wrap = f<(v: number, n: number) => number>("giWrap");
const faceNormal = f<(face: number) => number[]>("giFaceNormal");
const facing = f<(d: number[], axis: number) => number>("giFaceFacing");
const hash = f<(x: number) => number>("giHash");
const take = f<(sum: number, w: number, u: number) => boolean>("giReservoirTake");
const inPhase = f<(i: number, period: number, phase: number) => boolean>("giInPhase");
const recent = f<(frame: number, stamp: number, window: number) => boolean>("giStampRecent");
const seesPoint = f<(reach: number, dist: number, spacing: number) => boolean>("giProbeSeesPoint");
const sphereExit = f<(o: number[], dir: number[], r: number) => number>("giSphereExit");
const frontWeight = f<(height: number, spacing: number) => number>("giProbeFrontWeight");
const reachesSurface = f<(reach: number, dist: number, above: number, height: number, spacing: number) => number>("giProbeReachesSurface");
const surfaceWeight = f<(front: number, seen: number) => number>("giProbeSurfaceWeight");
const unreadTurn = f<(frame: number, period: number, block: number, every: number) => boolean>("giUnreadTurn");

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

  it("lights a face as Lambert: albedo × E / π from the lights, plus the probes' E / π as it is (ADR 0810)", () => {
    // The tech demo's floor under its 11° sun: 0.4423 × 53,708 lux × 0.191 / π = 1444 nits, what the materials draw.
    const sunlit = faceRadiance([0.4423, 0.4423, 0.4423], [53708 * 0.191, 0, 0], [0, 0, 0]);
    expect(sunlit[0]).toBeCloseTo((0.4423 * 53708 * 0.191) / Math.PI, 0);
    expect(sunlit[1]).toBe(0);
    // Bounced light already holds E / π (Babylon's environment irradiance): a white face under 1 of it gives 1.
    expect(faceRadiance([1, 1, 1], [0, 0, 0], [1, 1, 1])).toEqual([1, 1, 1]);
    expect(faceRadiance([0.5, 0.5, 0.5], [Math.PI, Math.PI, Math.PI], [1, 1, 1]).map((v) => +v.toFixed(6))).toEqual([1, 1, 1]);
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

  it("holds a read as recent for its window, and a never-read stamp as old (ADR 0804)", () => {
    expect(recent(1000, 1001, 64)).toBe(true);
    expect(recent(1000, 1001 - 63, 64)).toBe(true);
    expect(recent(1000, 1001 - 64, 64)).toBe(false);
    expect(recent(1000, 0, 64)).toBe(false);
  });

  it("relights an unread block on one turn in every, each block on its own turn (ADR 0804)", () => {
    const period = 4, every = 8;
    for (let block = 0; block < 16; block++) {
      let turns = 0;
      for (let frame = 0; frame < period * every; frame += period) if (unreadTurn(frame, period, block, every)) turns++;
      expect(turns).toBe(1);
    }
    expect([0, 1, 2, 3].map((block) => unreadTurn(0, period, block, every))).toEqual([true, false, false, false]);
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

describe("cookies in voxel lighting (ADR 0785 §2.4, T23)", () => {
  const voxelLookup = GI_COOKIE_RULES.js().fn("giCookieVoxelLookup") as unknown as (r0: number[], r1: number[], r2: number[], r3: number[], r4: number[], p: number[], voxel: number) => number[];
  const rowOf = (pose: CookieLightPose) => {
    const row = new Float32Array(COOKIE_ROW_FLOATS);
    writeCookieRow(row, 0, pose, { x: 256, y: 512, width: 128, height: 128, mips: 6 }, 2048);
    return [0, 1, 2, 3, 4].map((k) => Array.from(row.subarray(k * 4, k * 4 + 4)));
  };
  const spot = rowOf({ kind: "spot", origin: [0, 10, 0], right: [1, 0, 0], up: [0, 0, 1], forward: [0, -1, 0], spotAngle: 60, size: [1, 1], offset: [0, 0] });
  const sun = rowOf({ kind: "directional", origin: [0, 0, 0], right: [1, 0, 0], up: [0, 0, 1], forward: [0, -1, 0], spotAngle: 0, size: [8, 8], offset: [0, 0] });
  const look = (r: number[][], p: number[], voxel: number) => voxelLookup(r[0]!, r[1]!, r[2]!, r[3]!, r[4]!, p, voxel);

  it("reads a spot's cookie under its cone inside its rectangle, at a coarser mip the bigger the voxel", () => {
    const [u, v, , inside] = look(spot, [0, 0, 0], 0.8);
    expect(inside).toBe(1);
    expect(u).toBeCloseTo((256 + 64) / 2048, 5); // straight under the spot: the cookie's centre
    expect(v).toBeCloseTo((512 + 64) / 2048, 5);
    const levels = [0.05, 0.8, 1.6, 3.2, 6.4].map((voxel) => look(spot, [1, 0, 2], voxel)[2]!);
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThanOrEqual(levels[i - 1]!);
    expect(levels[1]! - levels[0]!).toBeGreaterThan(3); // 16 times the footprint: four levels up
    expect(levels[4]).toBeLessThanOrEqual(5); // never past the rectangle's last mip
    expect(look(spot, [100, 0, 0], 0.8)[3]).toBe(0); // off the cone: no cookie light
  });

  it("tiles a directional (sun) cookie over the world, a voxel's footprint on its plane picking the level", () => {
    const a = look(sun, [1, 0, 1], 0.8), b = look(sun, [9, 0, 9], 0.8);
    expect(a[0]).toBeCloseTo(b[0]!, 5); // one repeat (8 m) apart: the same texel
    expect(a[3]).toBe(1);
    expect(look(sun, [1, 0, 1], 0.8)[2]).toBeCloseTo(look(sun, [1, 0, 1], 0.2)[2]! + 2, 4); // four times the voxel: two levels
  });

  it("multiplies the sun and every sampled light by its cookie in the voxel-lighting kernel", () => {
    const wgsl = giWorldKernelWgsl();
    expect(wgsl).toContain("fn giCookieAt(c: array<vec4f, 5>, p: vec3f, voxel: f32) -> vec3f");
    expect(wgsl).toContain("return l.color * giCookieAt(l.cookie, p, voxel) *");
    expect(wgsl).toContain("params.sunColor * giCookieAt(params.sunCookie, p, clip.voxel)");
    expect(wgsl.match(/giLightOnFace\([^)]*, clip\.voxel\)/g)?.length).toBe(1); // once a light: the reservoirs' weights, kept for the picks (ADR 0792)
  });

  it("leaves out a probe behind a surface from the point a ray continues from, and reads probes by sphere parallax", () => {
    // A probe 0.8 m under a floor, a point 1 m above it: its rays up stop at the floor, 0.8 m, short of the 1.8 m.
    expect(seesPoint(0.8, 1.8, 1.6)).toBe(false);
    // A probe in the open, its rays toward the point going past it (or stopping within a fifth of a spacing).
    expect(seesPoint(10000, 1.8, 1.6)).toBe(true);
    expect(seesPoint(1.6, 1.8, 1.6)).toBe(true);
    // From 1 m beside a probe, along +x, the sphere of radius 3 around it is left 2 m on (a point on the far side).
    expect(sphereExit([1, 0, 0], [1, 0, 0], 3)).toBeCloseTo(2, 6);
    // From outside a sphere of radius 1, passing it: no exit; heading away from a sphere behind: none either.
    expect(sphereExit([0, 3, 0], [1, 0, 0], 1)).toBe(-1);
    expect(sphereExit([3, 0, 0], [1, 0, 0], 1)).toBe(-1);
  });

  it("weighs a world probe for a surface by how far in front of it it is and by its rays getting there (K105)", () => {
    const spacing = 1.6;
    expect(frontWeight(-0.5, spacing)).toBe(0); // behind the wall
    expect(frontWeight(0, spacing)).toBe(0); // edge on
    expect(frontWeight(0.4, spacing)).toBeCloseTo(0.5);
    expect(frontWeight(0.8, spacing)).toBe(1);
    expect(frontWeight(5, spacing)).toBe(1);

    // A probe 1.6 m off a wall sees a point of it 45 degrees aside, 2.26 m away. The ray of its texel goes 10 degrees
    // steeper and meets the wall after 1.95 m: less than the point's distance, and on the wall all the same.
    const skin = spacing / 16; // half a field voxel, where a ray stops off what it hits
    expect(reachesSurface(1.95 - skin, 2.26, skin, 1.6, spacing)).toBe(1);
    // A ray that went past the point sees it.
    expect(reachesSurface(10000, 2.26, -9000, 1.6, spacing)).toBe(1);
    // A block in the way, 0.8 m from the probe.
    expect(reachesSurface(0.8, 2.26, 1.03, 1.6, spacing)).toBe(0);
    // A probe 0.2 m over the ceiling's plane, past the wall that meets it: its ray stops on that wall 0.1 m under the
    // plane, which is a long way for a probe that near it.
    expect(reachesSurface(0.9, 1.7, 0.1, 0.2, spacing)).toBe(0);
    // No step between seen and not.
    let last = 1;
    for (let above = 0; above < 0.3; above += 0.005) {
      const now = reachesSurface(0.5, 2.26, above, 1.6, spacing);
      expect(last - now).toBeGreaterThanOrEqual(0);
      expect(last - now).toBeLessThan(0.1);
      last = now;
    }
    expect(last).toBe(0);

    expect(surfaceWeight(1, 1)).toBe(1);
    expect(surfaceWeight(1, 0.5)).toBeCloseTo(0.25);
    // Behind or blocked: never nothing (a crevice no probe sees keeps their mean), and nothing beside a good one.
    expect(surfaceWeight(0, 1)).toBeGreaterThan(0);
    expect(surfaceWeight(0, 1)).toBeLessThanOrEqual(0.001);
    expect(surfaceWeight(1, 0)).toBe(surfaceWeight(0, 0));
  });
});
