// ADR 0770: the octahedral impostor maths, run as JavaScript from the KSL the impostor material compiles.
import { describe, expect, it } from "vitest";
import { IMPOSTOR_SHADING, impostorFrame } from "../render/impostorShading";

const program = IMPOSTOR_SHADING.js();
type V2 = [number, number];
type V3 = [number, number, number];
const encode = program.fn("mycoImpostorOctEncode") as unknown as (d: V3, hemi: number) => V2;
const decode = program.fn("mycoImpostorOctDecode") as unknown as (uv: V2, hemi: number) => V3;
const grid = program.fn("mycoImpostorGrid") as unknown as (d: V3, frames: number, hemi: number) => number[];
const frame = program.fn("mycoImpostorFrame") as unknown as (g: number[], k: number) => V3;
const local = program.fn("mycoImpostorLocal") as unknown as (d: V3, p: V3, r: number) => V2;
const rayPlane = program.fn("mycoImpostorRayPlane") as unknown as (c: V3, r: V3, d: V3) => V3;
const parallax = program.fn("mycoImpostorParallax") as unknown as (q: V3, r: V3, d: V3, depth: number, radius: number) => V3;
const atlasUv = program.fn("mycoImpostorAtlasUv") as unknown as (ij: V2, l: V2, frames: number, px: number) => V2;

const norm = (a: number[]): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const close = (a: number[], b: number[], digits = 5) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

/** Directions spread over the sphere. */
const dirs: V3[] = [];
for (let i = 0; i < 40; i++) {
  const y = 1 - (2 * (i + 0.5)) / 40;
  const a = i * 2.399963;
  const s = Math.sqrt(1 - y * y);
  dirs.push([s * Math.cos(a), y, s * Math.sin(a)]);
}

describe("octahedral impostors (ADR 0770)", () => {
  it("encodes and decodes every direction of the sphere and of the upper hemisphere", () => {
    for (const d of dirs) {
      const uv = encode(d, 0);
      expect(Math.max(Math.abs(uv[0]), Math.abs(uv[1]))).toBeLessThanOrEqual(1 + 1e-6);
      close(decode(uv, 0), d);
      if (d[1] >= 0) {
        const h = encode(d, 1);
        expect(Math.max(Math.abs(h[0]), Math.abs(h[1]))).toBeLessThanOrEqual(1 + 1e-6);
        close(decode(h, 1), d);
      }
    }
    // The hemisphere's centre is straight up, its corners the horizon; below it, the horizon above.
    close(decode([0, 0], 1), [0, 1, 0]);
    close(decode([1, 1], 1), [1, 0, 0]);
    close(decode(encode(norm([1, -0.5, 0]), 1), 1), [1, 0, 0]);
  });

  it("puts the grid's corner frames on the layout's corners", () => {
    close(impostorFrame(0, 0, 16, "hemisphere").dir, [-1, 0, 0]);
    close(impostorFrame(15, 15, 16, "hemisphere").dir, [1, 0, 0]);
    close(impostorFrame(0, 0, 16, "sphere").dir, [0, -1, 0]);
    // Frame axes are orthonormal and the right axis is level for a side view.
    for (const [i, j] of [[3, 7], [0, 15], [8, 8]]) {
      const f = impostorFrame(i, j, 16, "sphere");
      expect(dot(f.dir, f.right)).toBeCloseTo(0, 6);
      expect(dot(f.dir, f.up)).toBeCloseTo(0, 6);
      expect(dot(f.right, f.up)).toBeCloseTo(0, 6);
      expect(Math.hypot(...f.up)).toBeCloseTo(1, 6);
    }
    const side = impostorFrame(15, 15, 16, "hemisphere");
    expect(side.right[1]).toBeCloseTo(0, 6);
    expect(side.up[1]).toBeCloseTo(1, 6);
  });

  it("blends three frames whose weights sum to one and pick the frame a view lands on", () => {
    for (const hemi of [0, 1]) {
      for (const d of dirs) {
        if (hemi && d[1] < 0) continue;
        const g = grid(d, 12, hemi);
        const fs = [0, 1, 2].map((k) => frame(g, k));
        expect(fs.reduce((s, f) => s + f[2], 0)).toBeCloseTo(1, 6);
        for (const f of fs) {
          expect(f[2]).toBeGreaterThanOrEqual(-1e-6);
          expect(f[0]).toBeGreaterThanOrEqual(0);
          expect(f[0]).toBeLessThanOrEqual(11);
        }
      }
    }
    // Looking exactly along a frame's direction gives that frame all the weight.
    const f = impostorFrame(5, 9, 12, "sphere");
    const best = [0, 1, 2].map((k) => frame(grid(f.dir as V3, 12, 0), k)).sort((a, b) => b[2] - a[2])[0];
    close(best, [5, 9, 1], 4);
  });

  it("projects a point into a frame where the bake's orthographic view drew it", () => {
    const f = impostorFrame(4, 6, 10, "sphere");
    const p: V3 = [0.3 * f.right[0] - 0.2 * f.up[0], 0.3 * f.right[1] - 0.2 * f.up[1], 0.3 * f.right[2] - 0.2 * f.up[2]];
    close(local(f.dir as V3, p, 1), [0.65, 0.4]);
    // A ray through the plane meets it there, and depth moves the hit back towards the camera.
    const cam: V3 = [f.dir[0] * 5 + p[0], f.dir[1] * 5 + p[1], f.dir[2] * 5 + p[2]];
    const ray = norm([p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]]);
    close(rayPlane(cam, ray, f.dir as V3), p);
    const raised = parallax(p, ray, f.dir as V3, 0.75, 1);
    expect(dot(raised, f.dir)).toBeCloseTo(0.5, 5);
  });

  it("keeps an atlas lookup inside its frame", () => {
    close(atlasUv([2, 3], [0.5, 0.5], 8, 64), [2.5 / 8, 3.5 / 8]);
    const edge = atlasUv([2, 3], [1.2, -0.1], 8, 64);
    expect(edge[0]).toBeLessThan(3 / 8);
    expect(edge[1]).toBeGreaterThan(3 / 8);
  });
});
