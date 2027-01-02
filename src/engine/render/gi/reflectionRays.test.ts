// ADR 0784 §7 (T43, T45): traced reflections' rules, run as JavaScript (the same KSL compiles into the view kernels,
// naga-validated, and to GLSL): which pixels trace, the GGX visible-normal sample against its pdf, the tangent frame,
// and the spatial reuse's weight.
import { describe, expect, it } from "vitest";
import { shaderSource } from "../shaderSource/shaderSource";
import { REFLECTION_DENOISE_RULES } from "./reflectionDenoise";
import { REFLECTION_RAY_RULES } from "./reflectionRays";

const rules = shaderSource(REFLECTION_RAY_RULES, REFLECTION_DENOISE_RULES).js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const traces = f<(roughness: number, max: number, sky: boolean, planar: boolean) => boolean>("giReflectionTraces");
const quarter = f<(x: number, y: number, frame: number) => boolean>("giQuarterTraces");
const sample = f<(ve: number[], alpha: number, u1: number, u2: number) => number[]>("giSampleVndf");
const lobePdf = f<(alpha: number, nv: number, nh: number) => number>("giLobePdf");
const lobeSide = f<(alpha: number, nv: number) => number>("giLobeSide");
const ggxHalf = f<(n: number[], both: number[], alpha2: number) => number>("giGgxHalf");
const ggxD = f<(alpha: number, nh: number) => number>("giGgxD");
const basis = f<(n: number[]) => number[] | number[][]>("giBasis");
const likeness = f<(depthGap: number, normalCos: number) => number>("giLikeness");
const share = f<(ownPdf: number, likeness: number, allPdfs: number) => number>("giReuseShare");

const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const norm = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
/** The reflected direction of v about h. */
const reflect = (v: number[], h: number[]) => {
  const d = 2 * dot(v, h);
  return [d * h[0]! - v[0]!, d * h[1]! - v[1]!, d * h[2]! - v[2]!];
};

describe("traced reflections' rules (ADR 0784 §7)", () => {
  it("traces pixels at or below the roughness limit, not the sky; at quarter rate each pixel of a 2 × 2 once in four frames (T43)", () => {
    expect(traces(0.1, 0.4, false, false)).toBe(true);
    expect(traces(0.4, 0.4, false, false)).toBe(true);
    expect(traces(0.41, 0.4, false, false)).toBe(false);
    expect(traces(0.1, 0.4, true, false)).toBe(false);
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 2; x++) {
        let n = 0;
        for (let frame = 0; frame < 4; frame++) if (quarter(x + 6, y + 10, frame)) n++;
        expect(n).toBe(1);
      }
    for (let frame = 0; frame < 4; frame++) {
      let n = 0;
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) if (quarter(x, y, frame)) n++;
      expect(n).toBe(1);
    }
  });

  it("traces no ray at a planar probe's receiver, however smooth (ADR 0785 §1.4, T24)", () => {
    expect(traces(0, 0.4, false, true)).toBe(false);
    expect(traces(0.2, 0.4, false, true)).toBe(false);
  });

  it("samples visible normals that face the eye and reflect into the upper hemisphere, at the rate its pdf says (T43)", () => {
    const ve = [Math.sin(0.7), 0, Math.cos(0.7)];
    const alpha = 0.3 * 0.3 * 4; // roughness 0.6: a wide lobe, to see its shape
    // A histogram of the reflected direction's cos θ against the pdf integrated over the same bins (midpoint rule in
    // the solid angle, H from L by the half vector).
    const bins = 8;
    const counts = new Array(bins).fill(0);
    const n = 64;
    let total = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const h = sample(ve, alpha, (i + 0.5) / n, (j + 0.5) / n);
        expect(norm(h)).toBeCloseTo(1, 5);
        expect(dot(h, ve)).toBeGreaterThan(-1e-6);
        const l = reflect(ve, h);
        total++;
        if (l[2]! > 0) counts[Math.min(bins - 1, Math.floor(l[2]! * bins))]++;
      }
    const expected = new Array(bins).fill(0);
    const steps = 400;
    for (let a = 0; a < steps; a++)
      for (let b = 0; b < steps; b++) {
        const cosT = (a + 0.5) / steps, phi = ((b + 0.5) / steps) * 2 * Math.PI, sinT = Math.sqrt(1 - cosT * cosT);
        const l = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
        const hv = [l[0]! + ve[0]!, l[1]! + ve[1]!, l[2]! + ve[2]!];
        const h = hv.map((x) => x / norm(hv));
        const dOmega = (1 / steps) * ((2 * Math.PI) / steps);
        expected[Math.min(bins - 1, Math.floor(cosT * bins))] += lobePdf(alpha, ve[2]!, h[2]!) * dOmega;
      }
    for (let k = 2; k < bins; k++) expect(counts[k]! / total).toBeCloseTo(expected[k]!, 1);
  });

  it("collapses onto the mirror direction as roughness goes to 0 (T43)", () => {
    const ve = [0.3, 0.2, Math.sqrt(1 - 0.13)];
    for (const [u1, u2] of [[0.1, 0.9], [0.5, 0.5], [0.9, 0.1]] as const) {
      const h = sample(ve, 1e-4, u1, u2);
      expect(h[2]).toBeGreaterThan(0.9999);
    }
    expect(ggxD(0.5, 1)).toBeGreaterThan(ggxD(0.5, 0.8));
  });

  it("says the same pdf in two factors, the one of the pixel and the one of the two directions' sum", () => {
    const n = [0, 0, 1];
    for (const alpha of [0.002, 0.04, 0.3, 1])
      for (const eyeAt of [0.1, 0.8, 1.5])
        for (const lightAt of [-0.1, -0.805, -1.4, 0.4]) {
          const eye = [Math.sin(eyeAt), 0, Math.cos(eyeAt)];
          const light = [Math.sin(lightAt), 0, Math.cos(lightAt)];
          const both = eye.map((x, k) => x + light[k]!);
          const whole = lobePdf(alpha, eye[2]!, both[2]! / norm(both));
          expect(Math.abs((lobeSide(alpha, eye[2]!) * ggxHalf(n, both, alpha * alpha)) / whole - 1)).toBeLessThan(1e-6);
        }
    // a half vector behind the surface is as one along it
    expect(ggxHalf(n, [0.1, 0, -0.5], 0.04)).toBeCloseTo(ggxD(0.2, 0), 9);
  });

  it("builds an orthonormal tangent frame around any normal, the normal its last column (T43)", () => {
    for (const raw of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [0.6, 0, -0.8], [1, 2, 3]]) {
      const n = raw.map((x) => x / norm(raw));
      const m = basis(n);
      const cols = (Array.isArray(m[0]) ? m : [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)]) as number[][];
      for (let a = 0; a < 3; a++) {
        expect(norm(cols[a]!)).toBeCloseTo(1, 5);
        for (let b = a + 1; b < 3; b++) expect(dot(cols[a]!, cols[b]!)).toBeCloseTo(0, 5);
      }
      for (let a = 0; a < 3; a++) expect(cols[2]![a]).toBeCloseTo(n[a]!, 6);
    }
  });

  it("weighs a ray by this pixel's lobe over all the lobes that could have sent it, this pixel's among them at no more than one, and not at all across an edge (T45, K114)", () => {
    const alpha = 0.04;
    expect(likeness(0, 1)).toBeCloseTo(1, 9);
    expect(likeness(0.1, 1)).toBe(0); // 10 % deeper: another surface
    expect(likeness(0, 0.5)).toBe(0); // another facing
    // A ray from the tail of its own pixel's lobe into the middle of this one's: over its own pdf it would weigh
    // thousands of times one from the middle.
    const middle = lobePdf(alpha, 0.8, 1), tail = lobePdf(alpha, 0.8, 0.9);
    expect(middle / tail).toBeGreaterThan(1000);
    expect(share(middle, 1, middle + tail)).toBeGreaterThan(0.99);
    expect(share(middle, 1, middle + tail)).toBeLessThan(1 + 1e-9);
    expect(share(tail, 1, middle + tail)).toBeLessThan(0.001);
    expect(share(middle, 0, middle + tail)).toBe(0);
    expect(share(middle, 1, 9 * middle)).toBeCloseTo(1 / 9, 6); // nine alike share it
    expect(share(0, 1, 0)).toBe(0);
  });

  it("translates to GLSL and WGSL", () => {
    for (const r of [REFLECTION_RAY_RULES, REFLECTION_DENOISE_RULES]) {
      expect(r.text("glsl").length).toBeGreaterThan(0);
      expect(r.text("wgsl").length).toBeGreaterThan(0);
    }
  });
});
