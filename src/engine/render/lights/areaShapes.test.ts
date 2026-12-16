import { describe, expect, it } from "vitest";
import { AREA_SHAPE_FUNCTIONS, AREA_SHAPE_IDS, AREA_SHAPE_KSL, AREA_SHAPES, areaShapeArea, ltcIntegrate, sampleCell, samplePoint, type AreaLightGeometry, type AreaShape } from "./areaShapes";

type V3 = [number, number, number];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: readonly number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** A shape at `center` whose emitting side faces the origin (X×Y toward it), X turned by `spin` about the facing axis. */
function facing(shape: AreaShape, center: V3, halfWidth: number, halfHeight: number, spin = 0): AreaLightGeometry {
  const n = norm([-center[0], -center[1], -center[2]]);
  const helper: V3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const x0 = norm(cross(helper, n));
  const y0 = cross(n, x0);
  const c = Math.cos(spin), s = Math.sin(spin);
  const axisX: V3 = [x0[0] * c + y0[0] * s, x0[1] * c + y0[1] * s, x0[2] * c + y0[2] * s];
  return { shape, center, axisX, axisY: cross(n, axisX), halfWidth, halfHeight };
}

/**
 * The inverse matrix of an LTC lobe we construct (row by row): a clamped cosine squeezed to width `alpha` and turned
 * toward the mirror direction of a view `viewDeg` from the normal, with a skew, as the fitted GGX matrices look.
 */
function lobe(alpha: number, viewDeg: number, skew = 0.15): number[] {
  const t = (viewDeg * Math.PI) / 180;
  const c = Math.cos(t), s = Math.sin(t);
  // minv = S⁻¹ · diag(1/α, 1/α, 1) · Rᵀ, R turning +Z to (sin t, 0, cos t), S a shear of X by Z.
  const r = [c / alpha, 0, -s / alpha, 0, 1 / alpha, 0, s, 0, c];
  return [r[0] - skew * r[6], r[1] - skew * r[7], r[2] - skew * r[8], r[3], r[4], r[5], r[6], r[7], r[8]];
}

/** The LTC lobe's density at unit direction `w` (`minv` row by row; the identity is the clamped cosine / π). */
function lobeDensity(minv: number[], w: readonly number[]): number {
  const x = minv[0] * w[0] + minv[1] * w[1] + minv[2] * w[2];
  const y = minv[3] * w[0] + minv[4] * w[1] + minv[5] * w[2];
  const z = minv[6] * w[0] + minv[7] * w[1] + minv[8] * w[2];
  if (z <= 0) return 0;
  const l = Math.hypot(x, y, z);
  const det = minv[0] * (minv[4] * minv[8] - minv[5] * minv[7]) - minv[1] * (minv[3] * minv[8] - minv[5] * minv[6]) + minv[2] * (minv[3] * minv[7] - minv[4] * minv[6]);
  return (z / l / Math.PI) * Math.abs(det) / (l * l * l);
}

/** The lobe integrated over a patch at `p` with normal `n` and area `dA`, if the patch faces the origin. */
function patch(minv: number[], p: readonly number[], n: readonly number[], dA: number): number {
  const r2 = dot(p, p);
  const r = Math.sqrt(r2);
  const facingCos = -dot(n, p) / r;
  if (facingCos <= 0) return 0;
  return lobeDensity(minv, [p[0] / r, p[1] / r, p[2] / r]) * facingCos * dA / r2;
}

/** The numeric reference: the lobe integrated over every surface element of the shape. */
function numeric(g: AreaLightGeometry, minv: number[], steps = 240): number {
  const { center: c, axisX: x, axisY: y, halfWidth: hw, halfHeight: hh } = g;
  const z = cross(x, y);
  const at = (a: number, b: number, w = 0): V3 => [c[0] + a * x[0] + b * y[0] + w * z[0], c[1] + a * x[1] + b * y[1] + w * z[1], c[2] + a * x[2] + b * y[2] + w * z[2]];
  let sum = 0;
  if (g.shape === "rectangle") {
    const dA = (4 * hw * hh) / (steps * steps);
    for (let i = 0; i < steps; i++) for (let j = 0; j < steps; j++) sum += patch(minv, at(((i + 0.5) / steps * 2 - 1) * hw, ((j + 0.5) / steps * 2 - 1) * hh), z, dA);
    return sum;
  }
  const disc = (cen: (a: number, b: number) => V3, n: V3, ra: number, rb: number) => {
    const dA = (Math.PI * ra * rb) / (steps * steps);
    for (let i = 0; i < steps; i++) {
      const r = Math.sqrt((i + 0.5) / steps);
      for (let j = 0; j < steps; j++) {
        const phi = ((j + 0.5) / steps) * 2 * Math.PI;
        sum += patch(minv, cen(r * Math.cos(phi) * ra, r * Math.sin(phi) * rb), n, dA);
      }
    }
  };
  if (g.shape === "disc") {
    disc((a, b) => at(a, b), z, hw, hh);
    return sum;
  }
  // Tube: the side, then the two flat ends.
  const r = hh;
  const dA = (2 * hw * 2 * Math.PI * r) / (steps * steps);
  for (let i = 0; i < steps; i++) {
    const a = ((i + 0.5) / steps * 2 - 1) * hw;
    for (let j = 0; j < steps; j++) {
      const phi = ((j + 0.5) / steps) * 2 * Math.PI;
      const cy = Math.cos(phi), sz = Math.sin(phi);
      sum += patch(minv, at(a, r * cy, r * sz), [cy * y[0] + sz * z[0], cy * y[1] + sz * z[1], cy * y[2] + sz * z[2]], dA);
    }
  }
  disc((b, w) => at(hw, b, w), [x[0], x[1], x[2]], r, r);
  disc((b, w) => at(-hw, b, w), [-x[0], -x[1], -x[2]], r, r);
  return sum;
}

/** Within `rel` of the reference, or `abs` for small values. */
function near(actual: number, expected: number, rel: number, abs = 0.002): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(rel * expected, abs));
}

/** A tube along an arbitrary axis, all round emitting: X along `dir`. */
function tube(center: V3, dir: V3, halfLength: number, radius: number): AreaLightGeometry {
  const x = norm(dir);
  const helper: V3 = Math.abs(x[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const y = norm(cross(helper, x));
  return { shape: "tube", center, axisX: x, axisY: y, halfWidth: halfLength, halfHeight: radius };
}

describe("area light shapes (ADR 0785 §3)", () => {
  it("each shape has its own uniform id, the rectangle 0 as before", () => {
    expect(AREA_SHAPES.map((s) => AREA_SHAPE_IDS[s])).toEqual([0, 1, 2]);
  });

  it("ltcIntegrate with the identity matrix is the Lambert form factor: a rectangle, disc and tube against numeric integration over each shape", () => {
    const cases: AreaLightGeometry[] = [
      facing("rectangle", [0, 0, 3], 1, 0.5),
      facing("rectangle", [1.5, -0.5, 2], 0.6, 0.4, 0.7),
      facing("disc", [0, 0, 2], 1, 1),
      facing("disc", [1, 0.5, 2.5], 0.8, 0.4, 0.3),
      facing("disc", [-1, 0, 1.5], 0.5, 0.5),
      tube([0, 0, 2], [1, 0, 0], 1, 0.05),
      tube([0.5, 0.3, 1.5], [1, 0.2, 0.4], 0.8, 0.04),
      tube([0, 0, 3], [0, 1, 1], 1, 0.3),
    ];
    // Rectangles and discs are exact (the edge integrals; the disc's cone); a tube's side is a thin cylinder, so wider
    // tubes drift by a few per cent.
    for (const g of cases) near(ltcIntegrate(g, IDENTITY), numeric(g, IDENTITY), g.shape === "tube" ? 0.04 : 0.005, 0.0005);
  });

  it("ltcIntegrate with fitted LTC matrices (several roughnesses and view angles) matches numeric integration of the fitted lobe: rectangles and discs within 0.5 %, tubes within 2 %", () => {
    for (const alpha of [0.3, 0.6, 1]) {
      for (const view of [0, 35, 65]) {
        const minv = lobe(alpha, view);
        const t = (view * Math.PI) / 180;
        // Lights near the lobe's direction, where it reads most of them.
        const at = (d: number, off: number): V3 => [Math.sin(t) * d + off, 0.2, Math.cos(t) * d];
        const cases: AreaLightGeometry[] = [facing("rectangle", at(2.5, 0), 0.6, 0.4), facing("disc", at(2.5, 0.3), 0.5, 0.3, 0.4), tube(at(2, -0.2), [0, 1, 0.3], 0.7, 0.04)];
        for (const g of cases) near(ltcIntegrate(g, minv), numeric(g, minv), g.shape === "tube" ? 0.02 : 0.005, 0.0005);
      }
    }
  });

  it("disc: equal axes is a disc; behind the horizon it is 0; partly below the horizon it follows the sphere form factor", () => {
    // A disc of radius r straight above, at height h: r² / (h² + r²) exactly.
    for (const [h, r] of [[1, 1], [2, 0.5], [0.5, 2]]) expect(ltcIntegrate(facing("disc", [0, 0, h], r, r), IDENTITY)).toBeCloseTo((r * r) / (h * h + r * r), 6);
    // Equal axes: turning the disc about its normal changes nothing.
    const g = facing("disc", [1, 0.2, 2], 0.6, 0.6);
    expect(ltcIntegrate(facing("disc", [1, 0.2, 2], 0.6, 0.6, 1.1), IDENTITY)).toBeCloseTo(ltcIntegrate(g, IDENTITY), 6);
    // Below the horizon, or seen from behind: nothing.
    expect(ltcIntegrate(facing("disc", [0, 2, -1], 0.5, 0.5), IDENTITY)).toBe(0);
    const back = facing("disc", [0, 0, 2], 0.5, 0.5);
    expect(ltcIntegrate({ ...back, axisY: [-back.axisY[0], -back.axisY[1], -back.axisY[2]] }, IDENTITY)).toBe(0);
    // Straddling the horizon: within the sphere approximation's error of the numeric value.
    for (const c of [[2, 0, 0.2], [1.5, 0.5, -0.1], [1, 0, 0.4]] as V3[]) {
      const s = facing("disc", c, 0.7, 0.7);
      const expected = numeric(s, IDENTITY);
      expect(expected).toBeGreaterThan(0.005);
      near(ltcIntegrate(s, IDENTITY), expected, 0.01, 0.0005);
    }
  });

  it("tube: emits all round; caps are added only when the diameter is over a tenth of the length", () => {
    // Mirrored about the axis, the same light: no side is the back.
    const above = ltcIntegrate(tube([0, 0, 2], [1, 0, 0], 1, 0.05), IDENTITY);
    expect(above).toBeGreaterThan(0);
    const turned = tube([0, 0, 2], [1, 0, 0], 1, 0.05);
    expect(ltcIntegrate({ ...turned, axisY: [0, -1, 0] }, IDENTITY)).toBeCloseTo(above, 9);
    expect(ltcIntegrate({ ...turned, axisY: [0, 0, 1] }, IDENTITY)).toBeCloseTo(above, 9);
    // Seen end on, only the end shows: a disc's form factor when the tube is wide, nothing when it's narrow.
    const wide = tube([0, 0, 3], [0, 0, 1], 0.5, 0.2); // diameter 0.4 > a tenth of 1
    expect(ltcIntegrate(wide, IDENTITY)).toBeCloseTo((0.2 * 0.2) / (2.5 * 2.5 + 0.2 * 0.2), 6);
    const narrow = tube([0, 0, 3], [0, 0, 1], 0.5, 0.04); // diameter 0.08 < 0.1
    expect(ltcIntegrate(narrow, IDENTITY)).toBe(0);
    // And just past the threshold the caps come in.
    expect(ltcIntegrate(tube([0, 0, 3], [0, 0, 1], 0.5, 0.051), IDENTITY)).toBeGreaterThan(0);
  });

  it("areaShapeArea: rectangle w·h, disc π·w·h/4, tube's lateral area plus caps", () => {
    expect(areaShapeArea("rectangle", 2, 3)).toBe(6);
    expect(areaShapeArea("disc", 2, 3)).toBeCloseTo((Math.PI * 6) / 4, 12);
    expect(areaShapeArea("tube", 2, 0.5)).toBeCloseTo(2 * Math.PI * 0.25 * 2 + 2 * Math.PI * 0.25 * 0.25, 12);
  });

  it("samplePoint: points lie on the shape; density integrates to 1 over it; the disc's concentric map is uniform by area", () => {
    const base = { center: [1, 2, 3] as V3, axisX: norm([1, 1, 0]), axisY: norm([-1, 1, 0.5]) };
    const axisY = norm(sub(base.axisY, base.axisX.map((v) => v * dot(base.axisY, base.axisX))));
    const z = cross(base.axisX, axisY);
    const out = new Float32Array(6);
    const n = 64;
    for (const shape of AREA_SHAPES) {
      const g: AreaLightGeometry = { shape, center: base.center, axisX: base.axisX, axisY, halfWidth: 1.5, halfHeight: 0.4 };
      const area = areaShapeArea(shape, 3, 0.8);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const density = samplePoint(g, (i + 0.5) / n, (j + 0.5) / n, out);
          expect(density * area).toBeCloseTo(1, 9);
          const d = sub(out, base.center);
          const a = dot(d, base.axisX), b = dot(d, axisY), c = dot(d, z);
          const normal = [out[3], out[4], out[5]];
          expect(Math.hypot(normal[0], normal[1], normal[2])).toBeCloseTo(1, 5);
          if (shape === "rectangle") {
            expect(Math.abs(a)).toBeLessThanOrEqual(1.5 + 1e-5);
            expect(Math.abs(b)).toBeLessThanOrEqual(0.4 + 1e-5);
            expect(Math.abs(c)).toBeLessThan(1e-5);
            expect(dot(normal, z)).toBeCloseTo(1, 5);
          } else if (shape === "disc") {
            expect((a / 1.5) ** 2 + (b / 0.4) ** 2).toBeLessThanOrEqual(1 + 1e-4);
            expect(Math.abs(c)).toBeLessThan(1e-5);
            expect(dot(normal, z)).toBeCloseTo(1, 5);
          } else {
            const side = Math.hypot(b, c);
            const onSide = Math.abs(side - 0.4) < 1e-4 && Math.abs(a) <= 1.5 + 1e-5;
            const onEnd = Math.abs(Math.abs(a) - 1.5) < 1e-4 && side <= 0.4 + 1e-4;
            expect(onSide || onEnd).toBe(true);
            if (onSide && !onEnd) expect(dot(normal, [d[0] - a * base.axisX[0], d[1] - a * base.axisX[1], d[2] - a * base.axisX[2]]) / side).toBeCloseTo(1, 4);
            else expect(Math.abs(dot(normal, base.axisX))).toBeCloseTo(1, 4);
          }
        }
      }
    }
    // Uniform by area: on a unit disc, each ring of equal area holds an equal share of a uniform grid of samples.
    const unit: AreaLightGeometry = { shape: "disc", center: [0, 0, 0], axisX: [1, 0, 0], axisY: [0, 1, 0], halfWidth: 1, halfHeight: 1 };
    const rings = new Array(8).fill(0);
    const m = 400;
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
      samplePoint(unit, (i + 0.5) / m, (j + 0.5) / m, out);
      rings[Math.min(7, Math.floor((out[0] * out[0] + out[1] * out[1]) * 8))]++;
    }
    for (const r of rings) expect(Math.abs(r / (m * m) - 1 / 8)).toBeLessThan(0.005);
    // So is the tube: the share of samples on its ends is their share of its area.
    const t: AreaLightGeometry = { shape: "tube", center: [0, 0, 0], axisX: [1, 0, 0], axisY: [0, 1, 0], halfWidth: 1, halfHeight: 0.5 };
    let ends = 0;
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
      samplePoint(t, (i + 0.5) / m, (j + 0.5) / m, out);
      if (Math.abs(out[3]) > 0.5) ends++;
    }
    expect(ends / (m * m)).toBeCloseTo((2 * Math.PI * 0.25) / areaShapeArea("tube", 2, 1), 2);
  });

  it("sampleCell: quadrants for rectangle and disc, lengthwise quarters for the tube, each holding a quarter of uniform samples", () => {
    const out = new Float32Array(6);
    const n = 40;
    for (const shape of AREA_SHAPES) {
      const g: AreaLightGeometry = { shape, center: [0, 0, 0], axisX: [1, 0, 0], axisY: [0, 1, 0], halfWidth: 1, halfHeight: 0.3 };
      const counts = [0, 0, 0, 0];
      const lowest = [Infinity, Infinity, Infinity, Infinity], highest = [-Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const u1 = (i + 0.5) / n, u2 = (j + 0.5) / n;
        const cell = sampleCell(shape, u1, u2);
        counts[cell]++;
        samplePoint(g, u1, u2, out);
        if (shape === "tube") {
          lowest[cell] = Math.min(lowest[cell], out[0]);
          highest[cell] = Math.max(highest[cell], out[0]);
        } else {
          expect(out[0] > 0).toBe((cell & 1) === 1);
          expect(out[1] > 0).toBe((cell & 2) === 2);
        }
      }
      expect(counts).toEqual([400, 400, 400, 400]);
      // The tube's quarters run from −X to +X, without overlapping.
      if (shape === "tube") for (let c = 1; c < 4; c++) expect(lowest[c]).toBeGreaterThanOrEqual(highest[c - 1] - 1e-6);
    }
  });

  it("the KSL twins (AREA_SHAPE_KSL) match these mirrors through shaderSource's JS evaluation", () => {
    const js = AREA_SHAPE_FUNCTIONS.js();
    for (const name of Object.values(AREA_SHAPE_KSL)) expect(() => js.fn(name)).not.toThrow();
    const evaluate = js.fn(AREA_SHAPE_KSL.evaluate) as (...a: unknown[]) => number[];
    const sphere = js.fn(AREA_SHAPE_KSL.sphereFormFactor) as (f: number[]) => number;
    // KM3 takes columns; minv is row by row.
    const km3 = (m: number[]) => [[m[0], m[3], m[6]], [m[1], m[4], m[7]], [m[2], m[5], m[8]]];
    const scale = (v: readonly number[], s: number) => v.map((x) => x * s);
    const cases: AreaLightGeometry[] = [
      facing("rectangle", [0.5, 0.2, 2], 0.6, 0.4, 0.3),
      facing("rectangle", [2, 0, 0.3], 0.6, 0.6),
      facing("disc", [0.4, -0.3, 1.8], 0.7, 0.3, 0.5),
      facing("disc", [2, 0, 0.2], 0.7, 0.7),
      tube([0, 0.3, 2], [1, 0.2, 0.1], 0.8, 0.04),
      tube([0, 0, 3], [0, 0.3, 1], 0.5, 0.2),
    ];
    for (const minv of [IDENTITY, lobe(0.4, 30), lobe(0.8, 60)]) {
      for (const g of cases) {
        const [diffuse, specular] = evaluate(AREA_SHAPE_IDS[g.shape], km3(minv), [...g.center], scale(g.axisX, g.halfWidth), scale(g.axisY, g.halfHeight));
        expect(diffuse).toBeCloseTo(ltcIntegrate(g, IDENTITY), 9);
        expect(specular).toBeCloseTo(ltcIntegrate(g, minv), 9);
      }
    }
    // The sphere form factor alone: overhead it is |f|, below the horizon 0, straddling it between.
    expect(sphere([0, 0, 0.3])).toBeCloseTo(0.3, 9);
    expect(sphere([0, 0.1, -0.2])).toBe(0);
    const side = sphere([0.3, 0, 0.05]);
    expect(side).toBeGreaterThan(0.05);
    expect(side).toBeLessThan(0.3);
  });
});
