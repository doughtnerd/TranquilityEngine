// ADR 0783 §1 ("a unit test shades one light through both"): the light evaluation the shade pass compiles, run as its
// JavaScript twin, against Babylon 9.32's PBR formulas written out here from Babylon's WGSL (cited per function) for
// every light type: point, spot (glTF cone), spot with an IES profile, and rectangle, disc and tube area lights. The
// area lights' diffuse is checked against numeric integration of the clamped cosine over the shape, their specular
// against `lights/areaShapes.ts`'s LTC mirror (itself tested against numeric GGX).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AREA_SHAPE_IDS, ltcIntegrate, sampleCell, samplePoint, type AreaShape } from "../lights/areaShapes";
import { IES_SPOT_SAMPLES, iesSpotRow, parseIes } from "../lights/ies";
import { BABYLON_EPSILON, BABYLON_MINIMUM_VARIANCE, LIGHT_EVAL } from "./lightEval";

const js = LIGHT_EVAL.js();
type V3 = [number, number, number];
const punctual = js.fn("mlPunctualTerms") as unknown as (s: V3, n: V3, v: V3, r: number, p: V3, inv: number, d: V3, cs: number, co: number, ies: number) => number[];
const iesTexels = js.fn("mlIesTexels") as unknown as (d: V3, l: V3, samples: number) => number[];
const iesLerp = js.fn("mlIesLerp") as unknown as (a: number, b: number, t: number) => number;
const fresnel = js.fn("mlFresnel") as unknown as (vdoth: number, f0: number, f90: number) => number;
const areaTerms = js.fn("mlAreaTerms") as unknown as (shape: number, minv: number[][], s: V3, n: V3, v: V3, c: V3, hx: V3, hy: V3) => number[];
const areaSpecular = js.fn("mlAreaSpecularChannel") as unknown as (c: number, f0: number, f90: number, fr: number[], ff: number) => number;

// --- Babylon's formulas, from its WGSL ------------------------------------------------------------------------------
const EPS = 0.0000001; // helperFunctions: const Epsilon
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => scale(a, 1 / Math.hypot(...a));
const saturate = (x: number) => Math.min(1, Math.max(0, x));
const saturateEps = (x: number) => Math.min(1, Math.max(EPS, x));
const pow5 = (x: number) => x * x * x * x * x;
/** pbrDirectLightingFalloffFunctions: computeDistanceLightFalloff_GLTF. */
function babylonDistance(d2: number, invRange2: number): number {
  let f = 1 / Math.max(d2, EPS);
  const factor = d2 * invRange2;
  let att = saturate(1 - factor * factor);
  att *= att;
  return f * att;
}
/** computeDirectionalLightFalloff_GLTF. */
function babylonCone(dir: V3, L: V3, angleScale: number, angleOffset: number): number {
  const f = saturate(dot(scale(dir, -1), L) * angleScale + angleOffset);
  return f * f;
}
/** spotLight.pure.js:331-332 (angle and innerAngle as the rig sets them, `lighting.ts:855-858`). */
function babylonSpotAngles(spotAngleDeg: number, softness: number): [number, number] {
  const angle = (spotAngleDeg * Math.PI) / 180;
  const inner = angle * (1 - softness);
  const cosHalf = Math.cos(angle * 0.5);
  const s = 1 / Math.max(0.001, Math.cos(inner * 0.5) - cosHalf);
  return [s, -cosHalf * s];
}
/** computeDirectionalLightFalloff_IES: the profile texture (180 texels, bilinear, clamped) at acos(cd) / π. */
function babylonIes(dir: V3, L: V3, texels: Float32Array): number {
  const u = Math.acos(Math.max(-1, Math.min(1, dot(scale(dir, -1), L)))) / Math.PI;
  const n = texels.length;
  const x = u * n - 0.5;
  const i0 = Math.floor(x), t = x - i0;
  const at = (i: number) => texels[Math.max(0, Math.min(n - 1, i))]!;
  return at(i0) * (1 - t) + at(i0 + 1) * t;
}
/** computePointAndSpotPreLightingInfo + computeDiffuseLighting + computeSpecularLighting (height-correlated, Lambert). */
function babylonPunctual(surface: V3, N: V3, V: V3, roughness: number, lightPos: V3, attenuation: (L: V3, d2: number) => number, f0: number, f90: number) {
  const offset = sub(lightPos, surface);
  const d2 = dot(offset, offset);
  const L = norm(offset);
  const H = norm(add(V, L));
  const VdotH = saturate(dot(V, H));
  const NdotL = saturateEps(dot(N, L));
  const NdotV = Math.abs(dot(N, V)) + EPS; // pbr.fragment: absEps
  const att = attenuation(L, d2);
  const diffuse = (1 / Math.PI) * att * NdotL;
  const NdotH = saturateEps(dot(N, H));
  const alphaG = roughness * roughness + 0.0005; // convertRoughnessToAverageSlope
  const a2 = alphaG * alphaG;
  const dd = NdotH * NdotH * (a2 - 1) + 1;
  const D = a2 / (Math.PI * dd * dd);
  const GGXV = NdotL * Math.sqrt(NdotV * (NdotV - a2 * NdotV) + a2);
  const GGXL = NdotV * Math.sqrt(NdotL * (NdotL - a2 * NdotL) + a2);
  const Vis = 0.5 / (GGXV + GGXL);
  const F = f0 + (f90 - f0) * pow5(1 - VdotH); // fresnelSchlickGGX
  return { diffuse, specular: F * D * Vis * att * NdotL };
}

// --- Random but repeatable configurations ---------------------------------------------------------------------------
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function randomUnit(r: () => number): V3 {
  const z = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - z * z);
  return [s * Math.cos(a), s * Math.sin(a), z];
}
/** A surface point, its normal, a view direction above it, and a roughness. */
function surface(r: () => number) {
  const N = randomUnit(r);
  let V = randomUnit(r);
  if (dot(V, N) < 0.05) V = norm(add(V, scale(N, 1.2 - dot(V, N))));
  return { P: [r() * 4 - 2, r() * 4 - 2, r() * 4 - 2] as V3, N, V, roughness: 0.05 + r() * 0.9 };
}
const near = (a: number, b: number, rel: number, abs = 1e-9) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));

describe("punctual lights against Babylon's PBR (ADR 0783 §1)", () => {
  it("point lights: falloff, diffuse and GGX specular agree, for 400 configurations and every Fresnel", () => {
    const r = rng(1);
    for (let i = 0; i < 400; i++) {
      const s = surface(r);
      const light: V3 = add(s.P, scale(randomUnit(r), 0.3 + r() * 9));
      const range = r() < 0.2 ? 16384 : 2 + r() * 12;
      const inv = 1 / (range * range);
      const [diffuse, specular, VdotH, att] = punctual(s.P, s.N, s.V, s.roughness, light, inv, [0, 0, 1], 0, 1, -1);
      const f0 = 0.04 + r() * 0.9;
      const b = babylonPunctual(s.P, s.N, s.V, s.roughness, light, (_L, d2) => babylonDistance(d2, inv), f0, 1);
      expect(near(diffuse!, b.diffuse, 1e-7), `diffuse ${i}`).toBe(true);
      expect(near(specular! * fresnel(VdotH!, f0, 1), b.specular, 1e-6), `specular ${i}`).toBe(true);
      expect(att!).toBeCloseTo(babylonDistance(dot(sub(light, s.P), sub(light, s.P)), inv), 9);
    }
  });

  it("reaches nothing at and past the range, and is 1/d² near the light", () => {
    const at = (d: number, range: number) => punctual([0, 0, 0], [0, 0, 1], [0, 0, 1], 0.5, [0, 0, d], 1 / (range * range), [0, 0, 1], 0, 1, -1)[3]!;
    expect(at(10, 10)).toBe(0);
    expect(at(12, 10)).toBe(0);
    expect(at(0.1, 10)).toBeCloseTo(100, 2);
    expect(at(5, 10)).toBeCloseTo((1 / 25) * (1 - 0.0625) ** 2, 12);
  });

  it("spot lights: the glTF cone with the rig's inner angle, for every softness", () => {
    const r = rng(2);
    for (const softness of [0, 0.2, 0.5, 1]) {
      for (const spotAngle of [10, 30, 60, 120, 179]) {
        const [cs, co] = babylonSpotAngles(spotAngle, softness);
        for (let i = 0; i < 60; i++) {
          const s = surface(r);
          const light: V3 = add(s.P, scale(randomUnit(r), 0.5 + r() * 6));
          // Aim near the surface so points fall inside, on the edge and outside the cone.
          const dir = norm(add(norm(sub(s.P, light)), scale(randomUnit(r), r() * 1.2)));
          const inv = 1 / 100;
          const [diffuse, specular, VdotH] = punctual(s.P, s.N, s.V, s.roughness, light, inv, dir, cs, co, -1);
          const b = babylonPunctual(s.P, s.N, s.V, s.roughness, light, (L, d2) => babylonDistance(d2, inv) * babylonCone(dir, L, cs, co), 0.04, 1);
          expect(near(diffuse!, b.diffuse, 1e-7), `diffuse ${spotAngle}/${softness}/${i}`).toBe(true);
          expect(near(specular! * fresnel(VdotH!, 0.04, 1), b.specular, 1e-6), `specular ${spotAngle}/${softness}/${i}`).toBe(true);
        }
      }
    }
  });

  it("spot lights with an IES profile: the row sampled as Babylon's 8-bit profile texture, in place of the cone", () => {
    const profile = parseIes(readFileSync(new URL("../lights/fixtures/downlight.ies", import.meta.url), "utf8"));
    const row = iesSpotRow(profile);
    const texels = new Float32Array(IES_SPOT_SAMPLES);
    for (let i = 0; i < texels.length; i++) texels[i] = Math.round(Math.min(1, Math.max(0, row[i]!)) * 255) / 255; // iesTextures.ts upload
    const r = rng(3);
    for (let i = 0; i < 300; i++) {
      const s = surface(r);
      const light: V3 = add(s.P, scale(randomUnit(r), 0.5 + r() * 6));
      const dir = randomUnit(r);
      const L = norm(sub(light, s.P));
      const [first, t] = iesTexels(dir, L, IES_SPOT_SAMPLES);
      const ies = iesLerp(texels[first!]!, texels[Math.min(first! + 1, IES_SPOT_SAMPLES - 1)]!, t!);
      expect(ies).toBeCloseTo(babylonIes(dir, L, texels), 6);
      const [diffuse] = punctual(s.P, s.N, s.V, s.roughness, light, 0.01, dir, 99, -99, ies);
      const b = babylonPunctual(s.P, s.N, s.V, s.roughness, light, (LL, d2) => babylonDistance(d2, 0.01) * babylonIes(dir, LL, texels), 0.04, 1);
      expect(near(diffuse!, b.diffuse, 1e-5), `ies ${i}`).toBe(true);
    }
    // The ends clamp: straight along the axis reads texel 0, straight back the last.
    expect(iesTexels([0, 0, 1], [0, 0, -1], IES_SPOT_SAMPLES)).toEqual([0, 0]);
    expect(iesTexels([0, 0, 1], [0, 0, 1], IES_SPOT_SAMPLES)[0]).toBe(IES_SPOT_SAMPLES - 1);
  });

  it("uses Babylon's epsilon and minimum variance", () => {
    expect(BABYLON_EPSILON).toBe(EPS);
    expect(BABYLON_MINIMUM_VARIANCE).toBe(0.0005);
  });
});

/** The clamped-cosine form factor of a shape, integrated numerically over its surface (∫ cosθ cosθ' / (π d²) dA). */
function numericFormFactor(shape: AreaShape, P: V3, N: V3, center: V3, ax: V3, ay: V3, hw: number, hh: number): number {
  const n = 220;
  let sum = 0;
  const z = cross(ax, ay);
  const visit = (q: V3, normal: V3, dA: number, twoSided: boolean) => {
    const d = sub(q, P);
    const d2 = dot(d, d);
    const L = scale(d, 1 / Math.sqrt(d2));
    const cosS = dot(N, L);
    let cosL = -dot(normal, L);
    if (twoSided) cosL = Math.abs(cosL);
    if (cosS > 0 && cosL > 0) sum += (cosS * cosL * dA) / (Math.PI * d2);
  };
  if (shape === "tube") {
    // The lateral surface (the tube emits all round) and its two flat ends.
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = -hw + ((i + 0.5) / n) * 2 * hw, phi = ((j + 0.5) / n) * 2 * Math.PI;
        const normal = add(scale(ay, Math.cos(phi)), scale(z, Math.sin(phi)));
        visit(add(add(center, scale(ax, a)), scale(normal, hh)), normal, ((2 * hw) / n) * ((2 * Math.PI * hh) / n), false);
      }
    }
    for (const end of [-1, 1]) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const rr = hh * Math.sqrt((i + 0.5) / n), phi = ((j + 0.5) / n) * 2 * Math.PI;
          const q = add(add(center, scale(ax, end * hw)), add(scale(ay, rr * Math.cos(phi)), scale(z, rr * Math.sin(phi))));
          visit(q, scale(ax, end), (Math.PI * hh * hh) / (n * n), false);
        }
      }
    }
    return sum;
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const u = ((i + 0.5) / n) * 2 - 1, v = ((j + 0.5) / n) * 2 - 1;
      if (shape === "disc" && u * u + v * v > 1) continue;
      visit(add(add(center, scale(ax, u * hw)), scale(ay, v * hh)), z, ((2 * hw) / n) * ((2 * hh) / n), false);
    }
  }
  return sum;
}

describe("area lights against Babylon's LTC shading (ADR 0688, 0785 §3)", () => {
  const identity = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (const shape of ["rectangle", "disc", "tube"] as const) {
    it(`${shape}: diffuse is the shape's clamped-cosine form factor`, () => {
      const r = rng(10 + AREA_SHAPE_IDS[shape]);
      let checked = 0;
      for (let i = 0; i < 24; i++) {
        const s = surface(r);
        const ax = randomUnit(r);
        const ay = norm(cross(randomUnit(r), ax));
        const hw = 0.2 + r() * 0.8, hh = shape === "tube" ? 0.03 + r() * 0.05 : 0.2 + r() * 0.8;
        // Face the shape toward the surface (rectangles and discs emit along +Z) from 1.5–4 m away.
        const center = add(s.P, scale(norm(add(s.N, scale(randomUnit(r), 0.6))), 1.5 + r() * 2.5));
        let x = ax, y = ay;
        if (shape !== "tube" && dot(cross(x, y), sub(s.P, center)) < 0) [x, y] = [y, x];
        const [diffuse] = areaTerms(AREA_SHAPE_IDS[shape], identity, s.P, s.N, s.V, center, scale(x, hw), scale(y, hh));
        const expected = numericFormFactor(shape, s.P, s.N, center, x, y, hw, hh);
        if (expected < 1e-4) continue;
        checked++;
        // The horizon is clipped as an equivalent sphere cap (areaShapes.ts); a tube's side is a ribbon, a few per cent off
        // (areaShapes.test.ts allows 4 % for a tube above the horizon).
        expect(near(diffuse!, expected, shape === "tube" ? 0.08 : 0.05, 2e-4), `${shape} ${i}: ${diffuse} vs ${expected}`).toBe(true);
      }
      expect(checked).toBeGreaterThan(12);
    });

    it(`${shape}: specular is the LTC integral of the pixel's matrix (the mirror tested against numeric GGX)`, () => {
      const r = rng(20 + AREA_SHAPE_IDS[shape]);
      for (let i = 0; i < 24; i++) {
        const s = surface(r);
        const a = 0.2 + r() * 2; // a diagonal inverse LTC matrix: symmetric about the normal, so row or column order agree
        const minv = [
          [a, 0, 0],
          [0, a, 0],
          [0, 0, 1],
        ];
        const ax = randomUnit(r);
        const ay = norm(cross(randomUnit(r), ax));
        const hw = 0.2 + r() * 0.8, hh = shape === "tube" ? 0.05 : 0.2 + r() * 0.8;
        const center = add(s.P, scale(norm(add(s.N, scale(randomUnit(r), 0.5))), 1 + r() * 3));
        let x = ax, y = ay;
        if (shape !== "tube" && dot(cross(x, y), sub(s.P, center)) < 0) [x, y] = [y, x];
        const [, specular] = areaTerms(AREA_SHAPE_IDS[shape], minv, s.P, s.N, s.V, center, scale(x, hw), scale(y, hh));
        // The same geometry in the shading frame, through the JavaScript mirror.
        let t1 = sub(s.V, scale(s.N, dot(s.V, s.N)));
        t1 = norm(t1);
        const t2 = cross(s.N, t1);
        const frame = (p: V3): V3 => [dot(t1, p), dot(t2, p), dot(s.N, p)];
        const fx = frame(x), fy = frame(y);
        const expected = ltcIntegrate({ shape, center: frame(sub(center, s.P)), axisX: fx, axisY: fy, halfWidth: hw, halfHeight: hh }, [a, 0, 0, 0, a, 0, 0, 0, 1]);
        expect(near(specular!, expected, 1e-4, 1e-7), `${shape} ${i}`).toBe(true);
      }
    });
  }

  it("specular colour as the forward path's computeAreaSpecularLighting (ADR 0811 §2), per channel", () => {
    // c × (F0·fresnel.x + (F90 − F0)·fresnel.y) × form factor.
    expect(areaSpecular(0.8, 0.04, 1, [0.9, 0.1], 0.3)).toBeCloseTo(0.8 * (0.04 * 0.9 + 0.96 * 0.1) * 0.3, 12);
    expect(areaSpecular(1, 0.5, 1, [0.7, 0.2], 1)).toBeCloseTo(0.45, 12);
    // Linear in the light: a light in nits (thousands) is as bright as its colour says, not its square.
    expect(areaSpecular(15000, 0.04, 1, [0.9, 0.1], 0.3)).toBeCloseTo(15000 * areaSpecular(1, 0.04, 1, [0.9, 0.1], 0.3), 6);
  });
});

// ADR 0783 §3 (T23): an area light's sample. Its cell steered by the tile's 2 × 2 bitmask, a point uniformly in it on the
// shape, and the weight that keeps the estimated visible share the shape's, through the KSL's JavaScript twin, against
// `lights/areaShapes.ts`'s `samplePoint` and `sampleCell` (the shapes' reference sampler).
describe("area light samples (ADR 0783 T23)", () => {
  const cellPick = js.fn("mlAreaCellPick") as unknown as (mask: number, u: number) => number[];
  const cellUv = js.fn("mlAreaCellUv") as unknown as (shape: number, cell: number, u1: number, u2: number) => number[];
  const areaPoint = js.fn("mlAreaPoint") as unknown as (shape: number, c: V3, hx: V3, hy: V3, uv: number[]) => number[];

  for (const shape of ["rectangle", "disc", "tube"] as const) {
    it(`${shape}: a point in a cell is samplePoint's at the same numbers, in that cell`, () => {
      const r = rng(30 + AREA_SHAPE_IDS[shape]);
      const out: number[] = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < 300; i++) {
        const x = randomUnit(r);
        const y = norm(cross(randomUnit(r), x));
        const hw = 0.1 + r() * 2, hh = shape === "tube" ? 0.02 + r() * 0.3 : 0.1 + r() * 2;
        const center: V3 = [r() * 10 - 5, r() * 10 - 5, r() * 10 - 5];
        const cell = Math.floor(r() * 4);
        const [u, v] = cellUv(AREA_SHAPE_IDS[shape], cell, r(), r()) as [number, number];
        expect(sampleCell(shape, u, v), `${shape} ${i}`).toBe(cell);
        samplePoint({ shape, center, axisX: x, axisY: y, halfWidth: hw, halfHeight: hh }, u, v, out);
        const p = areaPoint(AREA_SHAPE_IDS[shape], center, scale(x, hw), scale(y, hh), [u, v]);
        for (let k = 0; k < 3; k++) expect(p[k]!, `${shape} ${i}`).toBeCloseTo(out[k]!, 4);
      }
    });
  }

  it("picks every cell alike without a mask, and steers toward the cells the list saw lit", () => {
    for (let mask = 0; mask < 16; mask++) {
      const n = 4000;
      const counts = [0, 0, 0, 0];
      const p = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        const [cell, probability] = cellPick(mask, (i + 0.5) / n) as [number, number];
        counts[cell]!++;
        p[cell] = probability;
      }
      expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      for (let c = 0; c < 4; c++) {
        expect(counts[c]! / n, `mask ${mask} cell ${c}`).toBeCloseTo(p[c]!, 2);
        if (mask === 0 || mask === 15) expect(p[c]).toBeCloseTo(0.25, 6);
        // A lit cell is 4 times as likely as one seen dark, and no cell is ever left out (the estimate stays unbiased).
        else expect(p[c]! / p[(mask & 1) !== 0 ? 0 : (mask & 2) !== 0 ? 1 : (mask & 4) !== 0 ? 2 : 3]!).toBeCloseTo((mask & (1 << c)) !== 0 ? 1 : 0.25, 6);
      }
    }
  });

  it("compiles to WGSL and GLSL (no name either language reserves)", () => {
    for (const name of ["mlAreaCellPick", "mlAreaCellUv", "mlAreaPoint"]) {
      expect(LIGHT_EVAL.text("wgsl")).toContain(`fn ${name}(`);
      expect(LIGHT_EVAL.text("glsl")).toMatch(new RegExp(`vec[23] ${name}\\(`));
    }
  });

  it("estimates the shape's visible share without bias whatever the mask: E[visible × ¼ / p(cell)]", () => {
    // Cells 0 and 3 visible, 1 and 2 blocked: the true share is ½, whether the list's mask is right, wrong or empty.
    const visible = [1, 0, 0, 1];
    for (const mask of [0, 0b1001, 0b0110, 0b0001, 0b1111]) {
      const n = 8000;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const [cell, probability] = cellPick(mask, (i + 0.5) / n) as [number, number];
        sum += (visible[cell]! * 0.25) / probability;
      }
      expect(sum / n, `mask ${mask}`).toBeCloseTo(0.5, 2);
    }
  });
});
