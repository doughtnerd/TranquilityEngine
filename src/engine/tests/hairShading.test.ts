// ADR 0691 §3: the hair lobes, run as JavaScript from the very KSL the hair plugin compiles, against an independent
// transcription of Karis's 2016 model and against properties any hair model must have.
import { describe, expect, it } from "vitest";
import { HAIR_F0, HAIR_SHADING, HAIR_TRT_AZIMUTHAL } from "../render/hairShading";

const program = HAIR_SHADING.js();
type V3 = [number, number, number];
const specular = program.fn("mycoHairSpecular") as unknown as (T: V3, V: V3, L: V3, albedo: V3, shifts: number[], roughness: number[], transmission: number, rim: V3) => V3;
const backlit = program.fn("mycoHairBacklit") as unknown as (N: V3, L: V3) => number;
const diffuse = program.fn("mycoHairDiffuse") as (T: V3, V: V3, L: V3) => number;
const lobeNormal = program.fn("mycoHairLobeNormal") as unknown as (T: V3, V: V3, shift: number) => V3;
const iblR = program.fn("mycoHairIblR") as (T: V3, V: V3) => number;
const iblTRT = program.fn("mycoHairIblTRT") as unknown as (T: V3, V: V3, albedo: V3) => V3;
const hashed = program.fn("mycoHairHashedThreshold") as (p: V3, maxDeriv: number, salt: number) => number;
const gauss = program.fn("mycoHairGauss") as (b: number, x: number) => number;

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const sub = (a: V3, b: V3, s = 1): V3 => [a[0] - b[0] * s, a[1] - b[1] * s, a[2] - b[2] * s];
/** A direction at longitudinal angle `theta` (from the normal plane, towards +T) and azimuth `phi` around the strand T = +x. */
const dir = (theta: number, phi: number): V3 => [Math.sin(theta), Math.cos(theta) * Math.cos(phi), Math.cos(theta) * Math.sin(phi)];
const T: V3 = [1, 0, 0];

/** Karis 2016's hair BSDF (UE4 HairShading.ush), transcribed independently; Alpha = (shifts.x, −shifts.x/2, shifts.y), B = (r₁², r₁²/2, r₂²). */
function karis(t: V3, v: V3, l: V3, albedo: V3, shifts: [number, number], rough: [number, number], transmission: number, rim: V3): V3 {
  const F = (c: number) => HAIR_F0 + (1 - HAIR_F0) * (1 - Math.min(1, Math.max(0, c))) ** 5;
  const g = (b: number, x: number) => Math.exp((-0.5 * x * x) / (b * b)) / (Math.sqrt(2 * Math.PI) * b);
  const sinL = dot(t, l), sinV = dot(t, v);
  const cosThetaD = Math.cos(0.5 * Math.abs(Math.asin(sinV) - Math.asin(sinL)));
  const lp = sub(l, t, sinL), vp = sub(v, t, sinV);
  const cosPhi = dot(lp, vp) / Math.sqrt(dot(lp, lp) * dot(vp, vp) + 1e-4);
  const cosHalfPhi = Math.sqrt(Math.max(0, 0.5 + 0.5 * cosPhi));
  const n = 1.55;
  const [b0, b2] = [rough[0] ** 2, rough[1] ** 2];
  const out: V3 = [0, 0, 0];
  // R
  const sa = Math.sin(shifts[0]), ca = Math.cos(shifts[0]);
  const shiftR = 2 * sa * (ca * cosHalfPhi * Math.sqrt(1 - sinV * sinV) + sa * sinV);
  const r = g(b0 * Math.SQRT2 * cosHalfPhi, sinL + sinV - shiftR) * 0.25 * cosHalfPhi * F(Math.sqrt(Math.max(0, 0.5 + 0.5 * dot(v, l))));
  // TT
  const mTT = g(b0 / 2, sinL + sinV + shifts[0] / 2);
  const a = 1 / n;
  const h = cosHalfPhi * (1 + a * (0.6 - 0.8 * cosPhi));
  const fTT = F(cosThetaD * Math.sqrt(Math.max(0, 1 - h * h)));
  const nTT = Math.exp(-3.65 * cosPhi - 3.98);
  // TRT
  const mTRT = g(b2, sinL + sinV - shifts[1]);
  const f = F(cosThetaD * 0.5);
  const nTRT = Math.exp(17 * cosPhi - 16.78);
  for (let i = 0; i < 3; i++) {
    const tt = albedo[i] ** ((0.5 * Math.sqrt(Math.max(0, 1 - (h * a) ** 2))) / cosThetaD) * rim[i] * mTT * nTT * (1 - fTT) ** 2 * transmission;
    const trt = albedo[i] ** (0.8 / cosThetaD) * mTRT * nTRT * (1 - f) ** 2 * f;
    out[i] = r + tt + trt;
  }
  return out;
}

const BROWN: V3 = [0.35, 0.2, 0.1];
const WHITE: V3 = [1, 1, 1];

describe("hair lobes (ADR 0691 §3)", () => {
  it("uses keratin's reflectance and normalised Gaussians", () => {
    expect(HAIR_F0).toBeCloseTo(0.04652, 5);
    expect(gauss(0.3, 0)).toBeCloseTo(1 / (Math.sqrt(2 * Math.PI) * 0.3), 5);
    // The longitudinal Gaussian integrates to 1.
    let s = 0;
    for (let x = -3; x < 3; x += 0.001) s += gauss(0.2, x + 0.0005) * 0.001;
    expect(s).toBeCloseTo(1, 3);
  });

  it("integrates TRT's azimuthal term to the constant the image-based light weighs it by", () => {
    let s = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) s += Math.exp(17 * Math.cos(-Math.PI + ((i + 0.5) * 2 * Math.PI) / N) - 16.78);
    expect(HAIR_TRT_AZIMUTHAL).toBeCloseTo((s * 2 * Math.PI) / N, 3);
  });

  it("matches Karis's model over a sweep of light and view directions", () => {
    const cases: [number, number, number, number][] = [];
    for (const tl of [-1.2, -0.4, 0, 0.3, 1.0]) for (const tv of [-0.8, 0, 0.5]) for (const pl of [0, 1.1, 2.6, Math.PI]) cases.push([tl, 0.3, tv, pl]);
    for (const [thetaL, phiV, thetaV, phiL] of cases) {
      const L = dir(thetaL, phiL), V = dir(thetaV, phiV);
      const got = specular(T, V, L, BROWN, [-0.1, 0.1], [0.3, 0.5], 0.5, [1, 0.9, 0.8]);
      const want = karis(T, V, L, BROWN, [-0.1, 0.1], [0.3, 0.5], 0.5, [1, 0.9, 0.8]);
      for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(want[i], 4);
    }
  });

  it("puts R's highlight at the primary shift and TRT's at the secondary, the other way along the strand", () => {
    // Scan the light's longitudinal angle with the view fixed in the normal plane, light and view mirrored in azimuth.
    const V = dir(0, 0.4);
    const peak = (albedo: V3, rough: [number, number]) => {
      let best = -Infinity, at = 0;
      for (let t = -1.5; t <= 1.5; t += 0.002) {
        const v = specular(T, V, dir(t, -0.4), albedo, [-0.1, 0.1], rough, 0, [1, 1, 1])[0];
        if (v > best) [best, at] = [v, t];
      }
      return at;
    };
    // Black hair has only R (TRT is absorbed); R peaks where sinθL + sinθV ≈ the R shift: below the normal plane.
    expect(peak([0, 0, 0], [0.3, 0.5])).toBeLessThan(-0.05);
    // With R made very wide and TRT narrow on white hair, TRT's peak shows: above the normal plane.
    expect(peak(WHITE, [1, 0.15])).toBeGreaterThan(0.05);
  });

  it("keeps R untinted, tints TRT and TT by the colour, and scales TT by transmission and the rim tint", () => {
    const L = dir(0.1, 0.2), V = dir(0.0, 0.5);
    const black = specular(T, V, L, [0, 0, 0], [-0.1, 0.1], [0.3, 0.5], 0.5, WHITE);
    expect(black[0]).toBeCloseTo(black[1], 8); // R alone, the same in every channel
    const coloured = specular(T, V, L, BROWN, [-0.1, 0.1], [0.3, 0.5], 0.5, WHITE);
    expect(coloured[0]).toBeGreaterThan(coloured[2]); // brown: red passes more than blue
    // Backlit (light behind, across the strand), TT dominates and scales with transmission.
    const Lb = dir(0.05, Math.PI), Vb = dir(0.0, 0);
    const none = specular(T, Vb, Lb, BROWN, [-0.1, 0.1], [0.3, 0.5], 0, WHITE);
    const half = specular(T, Vb, Lb, BROWN, [-0.1, 0.1], [0.3, 0.5], 0.5, WHITE);
    const full = specular(T, Vb, Lb, BROWN, [-0.1, 0.1], [0.3, 0.5], 1, WHITE);
    expect(full[0] - none[0]).toBeGreaterThan(10 * none[0]);
    expect(full[0] - none[0]).toBeCloseTo(2 * (half[0] - none[0]), 6);
    const tinted = specular(T, Vb, Lb, BROWN, [-0.1, 0.1], [0.3, 0.5], 1, [1, 0, 0]);
    expect(tinted[1] - none[1]).toBeCloseTo(0, 8);
  });

  it("keeps TT for a light grazing or facing the hair surface and drops it for one well behind it (ADR 0713)", () => {
    const N: V3 = [0, 0, 1];
    expect(backlit(N, [0, 0, 1])).toBe(1);
    expect(backlit(N, [1, 0, 0])).toBe(1); // grazing: the rim glow stays
    expect(backlit(N, norm([1, 0, -0.3]))).toBeGreaterThan(0.2);
    expect(backlit(N, norm([1, 0, -0.3]))).toBeLessThan(1);
    expect(backlit(N, norm([1, 0, -1]))).toBe(0); // through the head
    expect(backlit(N, [0, 0, -1])).toBe(0);
  });

  it("has a soft wrap diffuse: brightest facing the light, never negative, Kajiya's 1 − |T·L| a third of it", () => {
    const V = dir(0, 0);
    const lit = diffuse(T, V, dir(0, 0)), side = diffuse(T, V, dir(0, Math.PI / 2)), back = diffuse(T, V, dir(0, Math.PI)), along = diffuse(T, V, [1, 0, 0]);
    expect(lit).toBeCloseTo(0.67 * 0.5 + 0.33, 6);
    expect(side).toBeCloseTo(0.67 * 0.25 + 0.33, 6);
    expect(back).toBeCloseTo(0.33, 6);
    expect(along).toBeCloseTo(0.67 * 0.25, 6);
    for (const d of [lit, side, back, along]) expect(d).toBeGreaterThanOrEqual(0);
  });

  it("tilts the image-based light's normal by half the shift along the strand, and weighs R by Fresnel and TRT by the colour", () => {
    const V = norm([0.2, 1, 0.3]);
    const n0 = lobeNormal(T, V, 0);
    expect(dot(n0, T)).toBeCloseTo(0, 8);
    expect(dot(n0, V)).toBeGreaterThan(0);
    expect(Math.asin(dot(lobeNormal(T, V, -0.2), T))).toBeCloseTo(-0.1, 6);
    expect(iblR(T, dir(0, 0))).toBeCloseTo(HAIR_F0, 6); // facing the strand head on
    expect(iblR(T, dir(1.4, 0))).toBeGreaterThan(0.3); // grazing
    const trt = iblTRT(T, dir(0, 0), BROWN);
    const f = HAIR_F0 + (1 - HAIR_F0) * 0.5 ** 5;
    expect(trt[0]).toBeCloseTo(0.35 ** 0.8 * (1 - f) ** 2 * f * HAIR_TRT_AZIMUTHAL, 6);
  });

  it("hashes alpha thresholds evenly over (0, 1], so hashed coverage matches alpha on average", () => {
    const n = 20000;
    let sum = 0, under = 0;
    for (let i = 0; i < n; i++) {
      const p: V3 = [(i % 137) * 0.0131 + 0.3, Math.floor(i / 137) * 0.0177 - 2, 0.71];
      const t = hashed(p, 0.0123, 0);
      expect(t).toBeGreaterThan(0);
      expect(t).toBeLessThanOrEqual(1);
      sum += t;
      if (t < 0.3) under++;
    }
    expect(sum / n).toBeCloseTo(0.5, 1);
    expect(under / n).toBeCloseTo(0.3, 1);
    // A different frame's salt gives a different pattern.
    let differ = 0;
    for (let i = 0; i < 100; i++) if (hashed([i * 0.05, 0.2, 0.4], 0.01, 0) !== hashed([i * 0.05, 0.2, 0.4], 0.01, 1)) differ++;
    expect(differ).toBeGreaterThan(90);
  });
});
