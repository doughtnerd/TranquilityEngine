// ADR 0691 §4: the eye shader's maths, run as JavaScript from the KSL the plugin compiles, against reference numbers:
// Snell's law at the cornea, the paraboloid chamber's depth, the iris offset in millimetres and in UV, the pupil's
// scale, the limbal ring, the caustic, and the per-pixel resolve on a flat patch of known size.
import { describe, expect, it } from "vitest";
import { CORNEA_IOR, EYE_CAUSTIC_STRENGTH, EYE_SHADING } from "../render/eyeShading";

type V2 = [number, number];
type V3 = [number, number, number];
const program = EYE_SHADING.js();
const refract = program.fn("mycoEyeRefract") as unknown as (I: V3, N: V3, eta: number) => V3;
const chamber = program.fn("mycoEyeChamberDepth") as (rho: number, depth: number) => number;
const irisOffset = program.fn("mycoEyeIrisOffset") as unknown as (V: V3, N: V3, ior: number, h: number) => V3;
const uvOffset = program.fn("mycoEyeUvOffset") as unknown as (off: V3, N: V3, dp1: V3, dp2: V3, duv1: V2, duv2: V2) => V2;
const uvDirection = program.fn("mycoEyeUvDirection") as unknown as (d: V2, dp1: V3, dp2: V3, duv1: V2, duv2: V2) => V3;
const irisUv = program.fn("mycoEyeIrisUv") as unknown as (uv: V2, radius: number, pupil: number) => V2;
const limbal = program.fn("mycoEyeLimbal") as (rho: number, width: number) => number;
const caustic = program.fn("mycoEyeCaustic") as unknown as (dir: V3, L: V3, N: V3) => number;
const resolve = program.fn("mycoEyeResolve") as unknown as (uv: V2, N: V3, V: V3, dp1: V3, dp2: V3, duv1: V2, duv2: V2, iris: number[], ring: number) => void;

const N: V3 = [0, 0, 1];
const deg = (a: number) => (a * Math.PI) / 180;
const view = (a: number): V3 => [Math.sin(deg(a)), 0, Math.cos(deg(a))];
/** A flat patch 24 mm across per UV unit (a real eye's size), u along +x and v along +y, one pixel 0.001 UV. */
const PATCH = { dp1: [0.024 * 0.001, 0, 0] as V3, dp2: [0, 0.024 * 0.001, 0] as V3, duv1: [0.001, 0] as V2, duv2: [0, 0.001] as V2 };

describe("the eye's refraction (ADR 0691 §4)", () => {
  it("bends the view ray by Snell's law at the cornea", () => {
    for (const a of [0, 20, 45, 70]) {
      const I = view(a).map((x) => -x) as V3;
      const t = refract(I, N, 1 / CORNEA_IOR);
      expect(Math.hypot(...t)).toBeCloseTo(1, 6);
      const sinT = Math.hypot(t[0], t[1]);
      expect(sinT * CORNEA_IOR).toBeCloseTo(Math.sin(deg(a)), 5);
      expect(t[2]).toBeLessThan(0); // into the eye
      expect(Math.sign(t[0])).toBe(Math.sign(I[0])); // on along the same side
    }
  });

  it("takes the chamber's depth as a paraboloid: full at the pupil, none at the limbus", () => {
    expect(chamber(0, 2.5)).toBeCloseTo(2.5, 6);
    expect(chamber(0.5, 2.5)).toBeCloseTo(1.875, 6);
    expect(chamber(1, 2.5)).toBeCloseTo(0, 6);
    expect(chamber(1.4, 2.5)).toBe(0);
  });

  it("lands the ray on the iris plane: 1.4976 mm away at 45° and 2.5 mm deep, nothing head-on", () => {
    expect(irisOffset(view(0), N, CORNEA_IOR, 2.5).map(Math.abs)).toEqual([0, 0, 0]);
    const off = irisOffset(view(45), N, CORNEA_IOR, 2.5);
    const tanT = Math.tan(Math.asin(Math.sin(deg(45)) / CORNEA_IOR));
    expect(tanT * 2.5).toBeCloseTo(1.4976, 4);
    expect(off[0]).toBeCloseTo(-tanT * 2.5, 5); // away from the viewer, who is on +x
    expect(off[1]).toBeCloseTo(0, 6);
    expect(off[2]).toBeCloseTo(0, 6); // along the surface
    // A higher index bends the ray more, so it lands nearer.
    expect(Math.abs(irisOffset(view(45), N, 1.6, 2.5)[0])).toBeLessThan(Math.abs(off[0]));
  });

  it("turns a surface offset into UV with the derivatives' gradients, and a UV direction back into the world", () => {
    const { dp1, dp2, duv1, duv2 } = PATCH;
    const d = uvOffset([-0.0014976, 0.0006, 0], N, dp1, dp2, duv1, duv2);
    expect(d[0]).toBeCloseTo(-0.0014976 / 0.024, 6);
    expect(d[1]).toBeCloseTo(0.0006 / 0.024, 6);
    // UV whose v runs down the world's y (a flipped layout): the gradient flips with it.
    expect(uvOffset([0, 0.0012, 0], N, dp1, [0, -0.024 * 0.001, 0], duv1, duv2)[1]).toBeCloseTo(-0.05, 6);
    expect(uvDirection([-0.1, 0], dp1, dp2, duv1, duv2).map((x) => +x.toFixed(6))).toEqual([-1, 0, 0]);
    expect(uvDirection([0, 0.1], dp1, [0, -0.024 * 0.001, 0], duv1, duv2).map((x) => +x.toFixed(6))).toEqual([0, -1, 0]);
  });
});

describe("the iris (ADR 0691 §4)", () => {
  it("maps the iris to its texture, the pupil scaled and the limbus kept", () => {
    expect(irisUv([0.5, 0.5], 0.15, 2)).toEqual([0.5, 0.5]);
    expect(irisUv([0.5 + 0.15, 0.5], 0.15, 1)[0]).toBeCloseTo(1, 6); // the limbus is the texture's edge
    expect(irisUv([0.5 + 0.03, 0.5], 0.15, 1)[0]).toBeCloseTo(0.6, 6); // unscaled: linear
    // Twice the pupil: 0.2 iris radii samples the texture at 0.2 / (2 − 0.2).
    expect(irisUv([0.5 + 0.03, 0.5], 0.15, 2)[0]).toBeCloseTo(0.5 + 0.5 * (0.2 / 1.8), 6);
    expect(irisUv([0.5 + 0.15, 0.5], 0.15, 2)[0]).toBeCloseTo(1, 6);
    expect(irisUv([0.5 + 0.03, 0.5], 0.15, 0.5)[0]).toBeGreaterThan(0.6); // a narrower pupil
  });

  it("darkens a band either side of the limbus as wide as the ring", () => {
    expect(limbal(1, 0.1)).toBe(1);
    expect(limbal(0.95, 0.1)).toBeCloseTo(0.5, 6);
    expect(limbal(0.85, 0.1)).toBe(0);
    expect(limbal(1.2, 0.1)).toBe(0);
  });

  it("brightens the far side of the iris from a grazing light, not the near side or under a light overhead", () => {
    const far: V3 = [-1, 0, 0]; // pupil to pixel, at the limbus, on the side away from a light on +x
    expect(caustic(far, [1, 0, 0], N)).toBeCloseTo(1 + EYE_CAUSTIC_STRENGTH, 6);
    expect(caustic([1, 0, 0], [1, 0, 0], N)).toBe(1);
    expect(caustic(far, [0, 0, 1], N)).toBe(1);
    const l = view(60);
    expect(caustic([-0.5, 0, 0], [l[0], 0, l[2]], N)).toBeCloseTo(1 + EYE_CAUSTIC_STRENGTH * 0.5 * Math.sin(deg(60)), 6);
  });

  it("resolves a pixel of the cornea: the refracted UV, the iris texture's UV, the mask, the ring and the caustic's direction", () => {
    const { dp1, dp2, duv1, duv2 } = PATCH;
    resolve([0.5, 0.5], N, view(45), dp1, dp2, duv1, duv2, [0.15, 2.5, 1, CORNEA_IOR], 0.1);
    const shift = -(Math.tan(Math.asin(Math.sin(deg(45)) / CORNEA_IOR)) * 2.5) / 24; // mm over mm per UV
    const uv = program.global("mycoEyeUv") as V2;
    expect(uv[0]).toBeCloseTo(0.5 + shift, 6);
    expect(uv[1]).toBeCloseTo(0.5, 6);
    expect(program.global("mycoEyeMask")).toBe(1);
    expect((program.global("mycoEyeIris") as V2)[0]).toBeCloseTo(0.5 + (0.5 * shift) / 0.15, 6);
    expect(program.global("mycoEyeRing")).toBe(0);
    expect((program.global("mycoEyeDir") as V3)[0]).toBeCloseTo(-Math.abs(shift) / 0.15, 5);
    // The sclera: no refraction, no iris.
    resolve([0.9, 0.5], N, view(45), dp1, dp2, duv1, duv2, [0.15, 2.5, 1, CORNEA_IOR], 0.1);
    expect(program.global("mycoEyeUv")).toEqual([0.9, 0.5]);
    expect(program.global("mycoEyeMask")).toBe(0);
    expect(program.global("mycoEyeDir")).toEqual([0, 0, 0]);
    // At the limbus the chamber is flat: the ring, unshifted.
    resolve([0.65, 0.5], N, view(45), dp1, dp2, duv1, duv2, [0.15, 2.5, 1, CORNEA_IOR], 0.1);
    expect((program.global("mycoEyeUv") as V2)[0]).toBeCloseTo(0.65, 6);
    expect(program.global("mycoEyeRing")).toBeCloseTo(1, 6);
  });

  it("compiles to WGSL and GLSL", () => {
    expect(EYE_SHADING.text("wgsl")).toContain("fn mycoEyeResolve(");
    expect(EYE_SHADING.text("glsl")).toContain("void mycoEyeResolve(");
  });
});
