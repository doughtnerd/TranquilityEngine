/**
 * Area light shapes (ADR 0785 §3), renderer-neutral: rectangles (as ADR 0688 ships them), discs and tubes, shaded with
 * linearly transformed cosines. The KSL functions (names in `AREA_SHAPE_KSL`, text in `AREA_SHAPE_FUNCTIONS`) run in the
 * forward material's `areaLighting` point and in 0783's shade pass; these JavaScript mirrors are tested against numeric
 * integration of GGX and Lambert over each shape. `samplePoint` is 0783's sampler's way to pick a point on a shape.
 *
 * **Shapes**, sized by the Light's `width` and `height` (metres), in the light node's local space:
 * - `rectangle`: `width` along X, `height` along Y, emitting toward +Z (one-sided).
 * - `disc`: an ellipse with axes `width` (X) and `height` (Y), emitting toward +Z (one-sided).
 * - `tube`: a capsule along X, `width` long and `height` in diameter, emitting all round. Its ends are flat discs.
 *
 * **The LTC frame.** As Heitz's code: the shading point is the origin, its normal +Z, the view direction in the XZ
 * plane; `minv` is the inverse LTC matrix for the pixel's roughness and view angle (9 numbers, row by row, from the
 * LTC1 table, `areaLightTables.ts`). The integrals return the form factor of the transformed shape against the clamped
 * cosine (0–1, before the Fresnel and magnitude terms of LTC2).
 *
 * **How each shape integrates** (as built):
 * - Rectangle: the polygon's vector form factor (Heitz 2016, exact edge integrals), horizon-clipped as a sphere cap.
 * - Disc: Heitz and Hill 2017's disk method. The transformed ellipse is still an ellipse; the cone from the origin through
 *   it is an elliptic cone, whose eigen-decomposition (here Smith's closed form for a symmetric 3 × 3, not their cubic
 *   solver) gives its axis and half-angle tangents `L1`, `L2`; its form factor is `L1·L2 / √((1+L1²)(1+L2²))`, exact for
 *   the cone, along the axis. The horizon is handled as for an equivalent sphere cap.
 * - The sphere cap's horizon clipping (`mycoSphereFormFactor`) is computed in closed form (Snyder 1996, the formula Frostbite
 *   "Moving Frostbite to PBR" §4.7.2 uses for sphere and disc lights), the same function Heitz and Hill tabulate. Spike
 *   S3: Babylon's `LTC2` does carry that table in its `.w` channel (indexed by `(z·0.5 + 0.5, |f|)`), but Babylon never
 *   reads it, and a texture would tie these functions to a sampler; the formula costs one `acos` and one `atan`.
 * - Tube: Heitz and Hill 2017's line integral. The lateral surface is a thin cylinder: seen from the shading point it is a
 *   ribbon `2r` wide across the plane holding the point and the axis, so its integral is `2r` × the line's integral per
 *   unit width, in closed form after the transform. The transform scales that width by `1 / |minv⁻ᵀ·o|` (`o` the plane's
 *   normal; their width factor). Where the tube's diameter is over a tenth of its length its two flat ends are added as
 *   discs (§3.2).
 *
 * References: Heitz, Dupuy, Hill, Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines",
 * SIGGRAPH 2016; Heitz, Hill, "Real-Time Line- and Disk-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2017
 * course; Snyder, "Area Light Sources for Real-Time Graphics", MSR-TR-96-11 (the clipped sphere cap); Lagarde, de
 * Rousiers, "Moving Frostbite to Physically Based Rendering 3.0", 2014, §4.7.2; Smith, "Eigenvalues of a symmetric 3 × 3
 * matrix", CACM 1961; Duff et al., "Building an Orthonormal Basis, Revisited", JCGT 2017 (the caps' axes); Shirley, Chiu,
 * "A Low Distortion Map Between Disk and Square", JGT 1997 (disc samples); Unity HDRP `AreaLighting.hlsl` (line lights,
 * `EllipseIrradiance`) for the method. Godot 4 (MIT) `shaders/area_lights_inc.glsl:261-392` for the rectangle's
 * evaluation.
 */
import { shaderSource } from "../shaderSource/shaderSource";

/** `Light.areaShape` (ADR 0785 §3.1). */
export type AreaShape = "rectangle" | "disc" | "tube";
export const AREA_SHAPES: readonly AreaShape[] = ["rectangle", "disc", "tube"];

/**
 * The per-light uniform value of each shape (ADR 0785 §3.2): the material branches on it at run time, so shapes need no
 * define and no shader variant.
 */
export const AREA_SHAPE_IDS: Readonly<Record<AreaShape, number>> = Object.freeze({ rectangle: 0, disc: 1, tube: 2 });

/** The KSL functions of the shapes (ADR 0785 §3.2), in `AREA_SHAPE_FUNCTIONS`. */
export const AREA_SHAPE_KSL = Object.freeze({
  /** `KF mycoLtcDisc(KM3 minv, KV3 center, KV3 axisX, KV3 axisY)`: a disc's form factor in the LTC frame (axes are half-axes). */
  disc: "mycoLtcDisc",
  /** `KF mycoLtcLine(KM3 minv, KV3 p0, KV3 p1)`: a segment's integral per unit width in the LTC frame (Heitz and Hill 2017, closed form). */
  line: "mycoLtcLine",
  /** `KF mycoLtcTube(KM3 minv, KV3 p0, KV3 p1, KF radius)`: the line × the diameter, plus cap discs when wide. */
  tube: "mycoLtcTube",
  /** `KF mycoSphereFormFactor(KV3 f)`: the horizon-clipped sphere-cap form factor of a vector form factor `f`. */
  sphereFormFactor: "mycoSphereFormFactor",
  /**
   * `KV2 mycoAreaShapeLight(KF shape, KM3 minv, KV3 center, KV3 halfX, KV3 halfY)`: the `areaLighting` point's entry,
   * branching on `AREA_SHAPE_IDS`. `halfX`, `halfY` are the shape's half-axes in the shading frame (a tube's `halfY` is
   * its radius). Returns `(diffuse, specular)`: the identity's form factor and `minv`'s.
   */
  evaluate: "mycoAreaShapeLight",
} as const);

/** A shape in some space: its centre, its unit axes, and its half-sizes along them (ADR 0785 §3.1). */
export interface AreaLightGeometry {
  readonly shape: AreaShape;
  readonly center: readonly [number, number, number];
  /** Unit X axis (the rectangle's width, the disc's first axis, the tube's length). */
  readonly axisX: readonly [number, number, number];
  /** Unit Y axis. The emitting side of a rectangle or disc is `axisX × axisY`'s side (+Z locally). */
  readonly axisY: readonly [number, number, number];
  /** Half the width (tube: half the length). */
  readonly halfWidth: number;
  /** Half the height (tube: the radius). */
  readonly halfHeight: number;
}

const PI = Math.PI;

/** The KSL of the shapes. The functions use only their arguments, so they run in any pass that includes them. */
export const AREA_SHAPE_FUNCTIONS = shaderSource(/* KSL */ `
CONST(KF, MYCO_AREA_PI) = 3.14159265;

// The form factor of a sphere cap whose vector form factor is f, clipped by the horizon z = 0 (Snyder 1996; Frostbite's
// illuminanceSphereOrDisk divided by pi): |f| is sin^2 of the cap's half-angle, f / |f| its centre.
FN(KF, mycoSphereFormFactor, KV3 f) {
  VAR(KF, len) = length(f);
  if (len < 0.000001) {
    return 0.0;
  }
  VAR(KF, cosT) = clamp(f.z / len, -1.0, 1.0);
  VAR(KF, s2) = min(len, 0.9999);
  if (cosT * cosT > s2) {
    return s2 * max(cosT, 0.0);
  }
  VAR(KF, sinT) = sqrt(1.0 - cosT * cosT);
  VAR(KF, x) = sqrt(1.0 / s2 - 1.0);
  VAR(KF, y) = clamp(-x * cosT / sinT, -1.0, 1.0);
  VAR(KF, sy) = sinT * sqrt(1.0 - y * y);
  return max(((cosT * acos(y) - x * sy) * s2 + atan(sy / x)) / MYCO_AREA_PI, 0.0);
}

// One polygon edge's vector form factor (times 2 pi), unit vectors a and b.
FN(KV3, mycoLtcEdge, KV3 a, KV3 b) {
  VAR(KV3, c) = cross(a, b);
  VAR(KF, s) = length(c);
  if (s < 0.0000001) {
    return c;
  }
  return c * (atan2(s, dot(a, b)) / s);
}

// A rectangle (half-axes axisX, axisY; emitting toward axisX x axisY) in the LTC frame.
FN(KF, mycoLtcRect, KM3 minv, KV3 center, KV3 axisX, KV3 axisY) {
  if (dot(cross(axisX, axisY), center) >= 0.0) {
    return 0.0;
  }
  VAR(KV3, q0) = normalize(minv * (center - axisX - axisY));
  VAR(KV3, q1) = normalize(minv * (center + axisX - axisY));
  VAR(KV3, q2) = normalize(minv * (center + axisX + axisY));
  VAR(KV3, q3) = normalize(minv * (center - axisX + axisY));
  VAR(KV3, f) = mycoLtcEdge(q0, q1) + mycoLtcEdge(q1, q2) + mycoLtcEdge(q2, q3) + mycoLtcEdge(q3, q0);
  return mycoSphereFormFactor(f * (-0.5 / MYCO_AREA_PI));
}

// An ellipse (half-axes axisX, axisY; emitting toward axisX x axisY) in the LTC frame: Heitz and Hill 2017's disk.
FN(KF, mycoLtcDisc, KM3 minv, KV3 center, KV3 axisX, KV3 axisY) {
  if (dot(cross(axisX, axisY), center) >= 0.0) {
    return 0.0;
  }
  VAR(KV3, c) = minv * center;
  VAR(KV3, v1) = minv * axisX;
  VAR(KV3, v2) = minv * axisY;
  VAR(KV3, n) = cross(v1, v2);
  VAR(KF, nl) = length(n);
  if (nl < 1e-12) {
    return 0.0;
  }
  n = n / nl;
  VAR(KF, l) = dot(n, c);
  if (l < 0.0) {
    n = -n;
    l = -l;
  }
  if (l < 1e-9) {
    return 0.0;
  }
  // The ellipse in its plane, frame (u1, u2), at height l along n: centre l * k, quadratic form E = (A A^T)^-1.
  VAR(KV3, u1) = normalize(v1);
  VAR(KV3, u2) = cross(n, u1);
  VAR(KF, k0) = dot(c, u1) / l;
  VAR(KF, k1) = dot(c, u2) / l;
  VAR(KF, a1) = dot(v1, u1);
  VAR(KF, b1) = dot(v2, u1);
  VAR(KF, b2) = dot(v2, u2);
  VAR(KF, s00) = a1 * a1 + b1 * b1;
  VAR(KF, s01) = b1 * b2;
  VAR(KF, s11) = b2 * b2;
  VAR(KF, det) = s00 * s11 - s01 * s01;
  if (det <= 0.0) {
    return 0.0;
  }
  VAR(KF, e00) = s11 / det;
  VAR(KF, e01) = -s01 / det;
  VAR(KF, e11) = s00 / det;
  VAR(KF, ek0) = e00 * k0 + e01 * k1;
  VAR(KF, ek1) = e01 * k0 + e11 * k1;
  // The cone through the ellipse, (q - k z)^T E (q - k z) = z^2 / l^2, as a symmetric matrix, scaled to unit size.
  VAR(KF, q00) = e00;
  VAR(KF, q01) = e01;
  VAR(KF, q02) = -ek0;
  VAR(KF, q11) = e11;
  VAR(KF, q12) = -ek1;
  VAR(KF, q22) = k0 * ek0 + k1 * ek1 - 1.0 / (l * l);
  VAR(KF, sc) = max(max(max(abs(q00), abs(q11)), max(abs(q22), abs(q01))), max(abs(q02), abs(q12)));
  q00 = q00 / sc;
  q01 = q01 / sc;
  q02 = q02 / sc;
  q11 = q11 / sc;
  q12 = q12 / sc;
  q22 = q22 / sc;
  // Its eigenvalues (Smith 1961): two positive, one negative (the cone's axis).
  VAR(KF, q) = (q00 + q11 + q22) / 3.0;
  VAR(KF, p2) = (q00 - q) * (q00 - q) + (q11 - q) * (q11 - q) + (q22 - q) * (q22 - q) + 2.0 * (q01 * q01 + q02 * q02 + q12 * q12);
  VAR(KF, p) = sqrt(p2 / 6.0);
  if (p < 1e-12) {
    return 0.0;
  }
  VAR(KF, b00) = (q00 - q) / p;
  VAR(KF, b11) = (q11 - q) / p;
  VAR(KF, b22) = (q22 - q) / p;
  VAR(KF, b01) = q01 / p;
  VAR(KF, b02) = q02 / p;
  VAR(KF, b12) = q12 / p;
  VAR(KF, r) = clamp(0.5 * (b00 * (b11 * b22 - b12 * b12) - b01 * (b01 * b22 - b12 * b02) + b02 * (b01 * b12 - b11 * b02)), -1.0, 1.0);
  VAR(KF, phi) = acos(r) / 3.0;
  VAR(KF, eMax) = q + 2.0 * p * cos(phi);
  VAR(KF, eMin) = q + 2.0 * p * cos(phi + 2.0943951);
  VAR(KF, eMid) = 3.0 * q - eMax - eMin;
  if (eMin >= 0.0 || eMid <= 0.0) {
    return 0.0;
  }
  VAR(KF, t1) = -eMin / eMax;
  VAR(KF, t2) = -eMin / eMid;
  VAR(KF, ff) = sqrt(t1 * t2 / ((1.0 + t1) * (1.0 + t2)));
  // The axis: the eigenvector of eMin, the largest cross product of two rows of Q - eMin I.
  VAR(KV3, r0) = KV3(q00 - eMin, q01, q02);
  VAR(KV3, r1) = KV3(q01, q11 - eMin, q12);
  VAR(KV3, r2) = KV3(q02, q12, q22 - eMin);
  VAR(KV3, w) = cross(r0, r1);
  VAR(KV3, w1) = cross(r0, r2);
  VAR(KV3, w2) = cross(r1, r2);
  if (dot(w1, w1) > dot(w, w)) {
    w = w1;
  }
  if (dot(w2, w2) > dot(w, w)) {
    w = w2;
  }
  VAR(KV3, dir) = normalize(u1 * w.x + u2 * w.y + n * w.z);
  if (dot(dir, c) < 0.0) {
    dir = -dir;
  }
  return mycoSphereFormFactor(dir * ff);
}

// A segment's integral per unit width in the LTC frame (Heitz and Hill 2017): a ribbon across the plane holding the
// origin and the segment, its width scaled by the transform, integrated in closed form against the clamped cosine.
FN(KF, mycoLtcLine, KM3 minv, KV3 p0, KV3 p1) {
  VAR(KV3, o) = cross(p0, p1);
  VAR(KF, ol) = length(o);
  if (ol < 1e-12) {
    return 0.0;
  }
  o = o / ol;
  VAR(KV3, c0) = minv[0];
  VAR(KV3, c1) = minv[1];
  VAR(KV3, c2) = minv[2];
  VAR(KV3, it) = cross(c1, c2) * o.x + cross(c2, c0) * o.y + cross(c0, c1) * o.z;
  VAR(KF, wf) = abs(dot(c0, cross(c1, c2))) / length(it);
  VAR(KV3, a0) = minv * p0;
  VAR(KV3, b0) = minv * p1;
  if (a0.z <= 0.0 && b0.z <= 0.0) {
    return 0.0;
  }
  VAR(KV3, a) = a0;
  VAR(KV3, b) = b0;
  if (a0.z < 0.0) {
    a = a0 + (b0 - a0) * (a0.z / (a0.z - b0.z));
  }
  if (b0.z < 0.0) {
    b = b0 + (a0 - b0) * (b0.z / (b0.z - a0.z));
  }
  VAR(KV3, ab) = b - a;
  VAR(KF, abl) = length(ab);
  if (abl < 1e-12) {
    return 0.0;
  }
  VAR(KV3, t) = ab / abl;
  VAR(KF, l1) = dot(a, t);
  VAR(KF, l2) = dot(b, t);
  VAR(KV3, po) = a - t * l1;
  VAR(KF, d) = length(po);
  if (d < 1e-9) {
    return 0.0;
  }
  VAR(KF, d2) = d * d;
  VAR(KF, g) = l2 / (d2 + l2 * l2) + atan(l2 / d) / d - l1 / (d2 + l1 * l1) - atan(l1 / d) / d;
  VAR(KF, h) = 1.0 / (d2 + l2 * l2) - 1.0 / (d2 + l1 * l1);
  return max(wf * (0.5 * (po.z / d) * g - 0.5 * d * t.z * h) / MYCO_AREA_PI, 0.0);
}

// A tube from p0 to p1 of the given radius in the LTC frame: the lateral surface as a ribbon 2 * radius wide, plus its
// flat ends as discs where the diameter is over a tenth of the length.
FN(KF, mycoLtcTube, KM3 minv, KV3 p0, KV3 p1, KF radius) {
  VAR(KF, f) = 2.0 * radius * mycoLtcLine(minv, p0, p1);
  VAR(KV3, axis) = p1 - p0;
  VAR(KF, len) = length(axis);
  if (2.0 * radius > 0.1 * len) {
    VAR(KV3, t) = KV3(1.0, 0.0, 0.0);
    if (len > 1e-9) {
      t = axis / len;
    }
    // Two unit axes whose cross product is t (Duff et al. 2017).
    VAR(KF, s) = select(-1.0, 1.0, t.z >= 0.0);
    VAR(KF, ka) = -1.0 / (s + t.z);
    VAR(KF, kb) = t.x * t.y * ka;
    VAR(KV3, e1) = KV3(1.0 + s * t.x * t.x * ka, s * kb, -s * t.x) * radius;
    VAR(KV3, e2) = KV3(kb, s + t.y * t.y * ka, -t.y) * radius;
    f = f + mycoLtcDisc(minv, p1, e1, e2) + mycoLtcDisc(minv, p0, e2, e1);
  }
  return f;
}

// The areaLighting point's entry: (diffuse, specular) form factors of the shape (0 rectangle, 1 disc, 2 tube).
FN(KV2, mycoAreaShapeLight, KF shape, KM3 minv, KV3 center, KV3 halfX, KV3 halfY) {
  VAR(KM3, id) = KM3(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
  VAR(KV2, r) = KV2(0.0);
  if (shape < 0.5) {
    r = KV2(mycoLtcRect(id, center, halfX, halfY), mycoLtcRect(minv, center, halfX, halfY));
  } else {
    if (shape < 1.5) {
      r = KV2(mycoLtcDisc(id, center, halfX, halfY), mycoLtcDisc(minv, center, halfX, halfY));
    } else {
      VAR(KF, radius) = length(halfY);
      r = KV2(mycoLtcTube(id, center - halfX, center + halfX, radius), mycoLtcTube(minv, center - halfX, center + halfX, radius));
    }
  }
  return clamp(r, KV2(0.0), KV2(1.0));
}
`);

// --- JavaScript mirrors (the same maths as the KSL above, line for line; no allocation) ---------------------------------

type Vec = Float64Array;
const vec = (): Vec => new Float64Array(3);
const A = vec(), B = vec(), C = vec(), D = vec(), E = vec(), F = vec(), G = vec(), H = vec(), N = vec(), U1 = vec(), U2 = vec();
const Q0 = vec(), Q1 = vec(), Q2 = vec(), Q3 = vec(), V1 = vec(), V2 = vec(), W = vec(), W1 = vec(), W2 = vec();
const P0 = vec(), P1 = vec(), HX = vec(), HY = vec(), CEN = vec();

function set(o: Vec, x: number, y: number, z: number): Vec {
  o[0] = x;
  o[1] = y;
  o[2] = z;
  return o;
}
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: ArrayLike<number>): number => Math.sqrt(dot(a, a));
function cross(a: ArrayLike<number>, b: ArrayLike<number>, o: Vec): Vec {
  return set(o, a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
}
/** `m` (row by row) × `v`. */
function mul(m: ArrayLike<number>, v: ArrayLike<number>, o: Vec): Vec {
  return set(o, m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]);
}
function normalizeTo(o: Vec): Vec {
  const l = len(o);
  return set(o, o[0] / l, o[1] / l, o[2] / l);
}
const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);

/** `mycoSphereFormFactor`. */
function sphereFormFactor(fx: number, fy: number, fz: number): number {
  const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (l < 0.000001) return 0;
  const cosT = clamp(fz / l, -1, 1);
  const s2 = Math.min(l, 0.9999);
  if (cosT * cosT > s2) return s2 * Math.max(cosT, 0);
  const sinT = Math.sqrt(1 - cosT * cosT);
  const x = Math.sqrt(1 / s2 - 1);
  const y = clamp((-x * cosT) / sinT, -1, 1);
  const sy = sinT * Math.sqrt(1 - y * y);
  return Math.max(((cosT * Math.acos(y) - x * sy) * s2 + Math.atan(sy / x)) / PI, 0);
}

/** `mycoLtcEdge`, added to `acc`. */
function edgeAdd(a: Vec, b: Vec, acc: Vec): void {
  cross(a, b, W);
  const s = len(W);
  const k = s < 0.0000001 ? 1 : Math.atan2(s, dot(a, b)) / s;
  acc[0] += W[0] * k;
  acc[1] += W[1] * k;
  acc[2] += W[2] * k;
}

function corner(m: ArrayLike<number>, c: Vec, ax: Vec, ay: Vec, sx: number, sy: number, o: Vec): Vec {
  set(G, c[0] + sx * ax[0] + sy * ay[0], c[1] + sx * ax[1] + sy * ay[1], c[2] + sx * ax[2] + sy * ay[2]);
  return normalizeTo(mul(m, G, o));
}

/** `mycoLtcRect`. */
function ltcRect(m: ArrayLike<number>, c: Vec, ax: Vec, ay: Vec): number {
  if (dot(cross(ax, ay, N), c) >= 0) return 0;
  corner(m, c, ax, ay, -1, -1, Q0);
  corner(m, c, ax, ay, 1, -1, Q1);
  corner(m, c, ax, ay, 1, 1, Q2);
  corner(m, c, ax, ay, -1, 1, Q3);
  set(F, 0, 0, 0);
  edgeAdd(Q0, Q1, F);
  edgeAdd(Q1, Q2, F);
  edgeAdd(Q2, Q3, F);
  edgeAdd(Q3, Q0, F);
  const k = -0.5 / PI;
  return sphereFormFactor(F[0] * k, F[1] * k, F[2] * k);
}

/** `mycoLtcDisc`. */
function ltcDisc(m: ArrayLike<number>, center: ArrayLike<number>, ax: ArrayLike<number>, ay: ArrayLike<number>): number {
  if (dot(cross(ax, ay, N), center) >= 0) return 0;
  const c = mul(m, center, C);
  const v1 = mul(m, ax, V1);
  const v2 = mul(m, ay, V2);
  const n = cross(v1, v2, N);
  const nl = len(n);
  if (nl < 1e-12) return 0;
  set(n, n[0] / nl, n[1] / nl, n[2] / nl);
  let l = dot(n, c);
  if (l < 0) {
    set(n, -n[0], -n[1], -n[2]);
    l = -l;
  }
  if (l < 1e-9) return 0;
  const u1 = normalizeTo(set(U1, v1[0], v1[1], v1[2]));
  const u2 = cross(n, u1, U2);
  const k0 = dot(c, u1) / l, k1 = dot(c, u2) / l;
  const a1 = dot(v1, u1), b1 = dot(v2, u1), b2 = dot(v2, u2);
  const s00 = a1 * a1 + b1 * b1, s01 = b1 * b2, s11 = b2 * b2;
  const det = s00 * s11 - s01 * s01;
  if (det <= 0) return 0;
  const e00 = s11 / det, e01 = -s01 / det, e11 = s00 / det;
  const ek0 = e00 * k0 + e01 * k1, ek1 = e01 * k0 + e11 * k1;
  let q00 = e00, q01 = e01, q02 = -ek0, q11 = e11, q12 = -ek1, q22 = k0 * ek0 + k1 * ek1 - 1 / (l * l);
  const sc = Math.max(Math.abs(q00), Math.abs(q11), Math.abs(q22), Math.abs(q01), Math.abs(q02), Math.abs(q12));
  q00 /= sc;
  q01 /= sc;
  q02 /= sc;
  q11 /= sc;
  q12 /= sc;
  q22 /= sc;
  const q = (q00 + q11 + q22) / 3;
  const p2 = (q00 - q) ** 2 + (q11 - q) ** 2 + (q22 - q) ** 2 + 2 * (q01 * q01 + q02 * q02 + q12 * q12);
  const p = Math.sqrt(p2 / 6);
  if (p < 1e-12) return 0;
  const b00 = (q00 - q) / p, b11 = (q11 - q) / p, b22 = (q22 - q) / p, c01 = q01 / p, c02 = q02 / p, c12 = q12 / p;
  const r = clamp(0.5 * (b00 * (b11 * b22 - c12 * c12) - c01 * (c01 * b22 - c12 * c02) + c02 * (c01 * c12 - b11 * c02)), -1, 1);
  const phi = Math.acos(r) / 3;
  const eMax = q + 2 * p * Math.cos(phi);
  const eMin = q + 2 * p * Math.cos(phi + 2.0943951);
  const eMid = 3 * q - eMax - eMin;
  if (eMin >= 0 || eMid <= 0) return 0;
  const t1 = -eMin / eMax, t2 = -eMin / eMid;
  const ff = Math.sqrt((t1 * t2) / ((1 + t1) * (1 + t2)));
  set(D, q00 - eMin, q01, q02);
  set(E, q01, q11 - eMin, q12);
  set(H, q02, q12, q22 - eMin);
  let w = cross(D, E, W);
  const w1 = cross(D, H, W1);
  const w2 = cross(E, H, W2);
  if (dot(w1, w1) > dot(w, w)) w = w1;
  if (dot(w2, w2) > dot(w, w)) w = w2;
  const dir = normalizeTo(set(G, u1[0] * w[0] + u2[0] * w[1] + n[0] * w[2], u1[1] * w[0] + u2[1] * w[1] + n[1] * w[2], u1[2] * w[0] + u2[2] * w[1] + n[2] * w[2]));
  const s = dot(dir, c) < 0 ? -ff : ff;
  return sphereFormFactor(dir[0] * s, dir[1] * s, dir[2] * s);
}

/** `mycoLtcLine`. */
function ltcLine(m: ArrayLike<number>, p0: Vec, p1: Vec): number {
  const o = cross(p0, p1, G);
  const ol = len(o);
  if (ol < 1e-12) return 0;
  set(o, o[0] / ol, o[1] / ol, o[2] / ol);
  // minv's columns c0, c1, c2; minv⁻ᵀ·o = (o.x c1×c2 + o.y c2×c0 + o.z c0×c1) / det.
  set(D, m[0], m[3], m[6]);
  set(E, m[1], m[4], m[7]);
  set(H, m[2], m[5], m[8]);
  const det = Math.abs(dot(D, cross(E, H, W)));
  const ix = W[0] * o[0], iy = W[1] * o[0], iz = W[2] * o[0];
  cross(H, D, W);
  const jx = ix + W[0] * o[1], jy = iy + W[1] * o[1], jz = iz + W[2] * o[1];
  cross(D, E, W);
  const wf = det / Math.sqrt((jx + W[0] * o[2]) ** 2 + (jy + W[1] * o[2]) ** 2 + (jz + W[2] * o[2]) ** 2);
  const a0 = mul(m, p0, A);
  const b0 = mul(m, p1, B);
  if (a0[2] <= 0 && b0[2] <= 0) return 0;
  let ax = a0[0], ay = a0[1], az = a0[2], bx = b0[0], by = b0[1], bz = b0[2];
  if (a0[2] < 0) {
    const k = a0[2] / (a0[2] - b0[2]);
    ax = a0[0] + (b0[0] - a0[0]) * k;
    ay = a0[1] + (b0[1] - a0[1]) * k;
    az = a0[2] + (b0[2] - a0[2]) * k;
  }
  if (b0[2] < 0) {
    const k = b0[2] / (b0[2] - a0[2]);
    bx = b0[0] + (a0[0] - b0[0]) * k;
    by = b0[1] + (a0[1] - b0[1]) * k;
    bz = b0[2] + (a0[2] - b0[2]) * k;
  }
  const abl = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2);
  if (abl < 1e-12) return 0;
  const tx = (bx - ax) / abl, ty = (by - ay) / abl, tz = (bz - az) / abl;
  const l1 = ax * tx + ay * ty + az * tz;
  const l2 = bx * tx + by * ty + bz * tz;
  const px = ax - tx * l1, py = ay - ty * l1, pz = az - tz * l1;
  const d = Math.sqrt(px * px + py * py + pz * pz);
  if (d < 1e-9) return 0;
  const d2 = d * d;
  const g = l2 / (d2 + l2 * l2) + Math.atan(l2 / d) / d - l1 / (d2 + l1 * l1) - Math.atan(l1 / d) / d;
  const h = 1 / (d2 + l2 * l2) - 1 / (d2 + l1 * l1);
  return Math.max((wf * (0.5 * (pz / d) * g - 0.5 * d * tz * h)) / PI, 0);
}

/** `mycoLtcTube`. */
function ltcTube(m: ArrayLike<number>, p0: Vec, p1: Vec, radius: number): number {
  let f = 2 * radius * ltcLine(m, p0, p1);
  const lx = p1[0] - p0[0], ly = p1[1] - p0[1], lz = p1[2] - p0[2];
  const l = Math.sqrt(lx * lx + ly * ly + lz * lz);
  if (2 * radius > 0.1 * l) {
    let tx = 1, ty = 0, tz = 0;
    if (l > 1e-9) {
      tx = lx / l;
      ty = ly / l;
      tz = lz / l;
    }
    const s = tz >= 0 ? 1 : -1;
    const ka = -1 / (s + tz);
    const kb = tx * ty * ka;
    set(HX, (1 + s * tx * tx * ka) * radius, s * kb * radius, -s * tx * radius);
    set(HY, kb * radius, (s + ty * ty * ka) * radius, -ty * radius);
    f += ltcDisc(m, p1, HX, HY) + ltcDisc(m, p0, HY, HX);
  }
  return f;
}

/**
 * The shape's LTC integral (ADR 0785 §3.2), the JavaScript mirror of the KSL: `geometry` in the LTC frame (the shading
 * point at the origin, its normal +Z), `minv` the inverse LTC matrix (9 numbers, row by row; the identity gives the
 * Lambert form factor). Rectangles go through the polygon integral, discs through Heitz and Hill's disk method, tubes
 * through the line integral times the projected diameter, with cap discs where the tube is wider than a tenth of its
 * length. Returns 0–1.
 */
export function ltcIntegrate(geometry: AreaLightGeometry, minv: ArrayLike<number>): number {
  const { center: c, axisX: x, axisY: y, halfWidth: hw, halfHeight: hh } = geometry;
  set(CEN, c[0], c[1], c[2]);
  set(HX, x[0] * hw, x[1] * hw, x[2] * hw);
  let f: number;
  if (geometry.shape === "tube") {
    set(P0, c[0] - HX[0], c[1] - HX[1], c[2] - HX[2]);
    set(P1, c[0] + HX[0], c[1] + HX[1], c[2] + HX[2]);
    f = ltcTube(minv, P0, P1, hh);
  } else {
    set(HY, y[0] * hh, y[1] * hh, y[2] * hh);
    f = geometry.shape === "disc" ? ltcDisc(minv, CEN, HX, HY) : ltcRect(minv, CEN, HX, HY);
  }
  return clamp(f, 0, 1);
}

/** The shape's emitting area in square metres (`width`, `height` as the Light's): power for the fog's point stand-in (§3.2). */
export function areaShapeArea(shape: AreaShape, width: number, height: number): number {
  switch (shape) {
    case "rectangle":
      return width * height;
    case "disc":
      return (PI * width * height) / 4;
    case "tube": {
      const r = height / 2;
      return 2 * PI * r * width + 2 * PI * r * r;
    }
  }
}

/**
 * A point on the shape for 0783's sampler (ADR 0785 §3.3), from two uniform numbers `u1`, `u2` in [0, 1): rectangle
 * uniformly, disc by Shirley and Chiu's concentric map, tube as a point on the segment and an angle on its circle.
 * `geometry` in world space. Writes the point to `out[0..2]` and the emitter's unit normal there to `out[3..5]`, and
 * returns the density per unit area (1 / area).
 *
 * The tube is sampled over its whole surface, ends included, uniformly by area: `u1` runs along the tube unrolled, the
 * −X end first (a disc of area πr², which is a strip r/2 long of the lateral surface), then the side, then the +X end;
 * `u2` is the angle (on the ends, with `u1`'s share there as the radius², so they are uniform too).
 */
export function samplePoint(geometry: AreaLightGeometry, u1: number, u2: number, out: Float32Array | number[]): number {
  const { center: c, axisX: x, axisY: y, halfWidth: hw, halfHeight: hh } = geometry;
  const zx = x[1] * y[2] - x[2] * y[1], zy = x[2] * y[0] - x[0] * y[2], zz = x[0] * y[1] - x[1] * y[0];
  let a: number, b: number, nz = 0;
  let nx = 0, ny = 0, alongZ = 0;
  let density: number;
  if (geometry.shape === "tube") {
    const r = hh;
    const cap = r / 2;
    const total = 2 * cap + 2 * hw;
    const s = u1 * total;
    const angle = 2 * PI * u2;
    const ca = Math.cos(angle), sa = Math.sin(angle);
    density = 1 / areaShapeArea("tube", 2 * hw, 2 * r);
    if (s < cap || s >= cap + 2 * hw) {
      const end = s < cap ? -1 : 1;
      const rr = r * Math.sqrt(end < 0 ? s / cap : Math.min((s - cap - 2 * hw) / cap, 1));
      a = end * hw;
      b = rr * ca;
      alongZ = rr * sa;
      nx = end;
    } else {
      a = s - cap - hw;
      b = r * ca;
      alongZ = r * sa;
      ny = ca;
      nz = sa;
    }
  } else if (geometry.shape === "disc") {
    // Shirley and Chiu's concentric map, square to disc, uniform by area.
    const sx = 2 * u1 - 1, sy = 2 * u2 - 1;
    let rr = 0, phi = 0;
    if (sx !== 0 || sy !== 0) {
      if (Math.abs(sx) > Math.abs(sy)) {
        rr = sx;
        phi = (PI / 4) * (sy / sx);
      } else {
        rr = sy;
        phi = PI / 2 - (PI / 4) * (sx / sy);
      }
    }
    a = rr * Math.cos(phi) * hw;
    b = rr * Math.sin(phi) * hh;
    nz = 1;
    density = 1 / (PI * hw * hh);
  } else {
    a = (2 * u1 - 1) * hw;
    b = (2 * u2 - 1) * hh;
    nz = 1;
    density = 1 / (4 * hw * hh);
  }
  out[0] = c[0] + a * x[0] + b * y[0] + alongZ * zx;
  out[1] = c[1] + a * x[1] + b * y[1] + alongZ * zy;
  out[2] = c[2] + a * x[2] + b * y[2] + alongZ * zz;
  out[3] = nx * x[0] + ny * y[0] + nz * zx;
  out[4] = nx * x[1] + ny * y[1] + nz * zy;
  out[5] = nx * x[2] + ny * y[2] + nz * zz;
  return density;
}

/**
 * The cell of 0783's 2 × 2 visibility bitmask a sample falls in (ADR 0785 §3.3), 0–3: a rectangle's and disc's
 * quadrants (bit 0: +X half, bit 1: +Y half), a tube's four lengthwise quarters (from −X to +X, its ends in the end
 * quarters). Uses the same `u1`, `u2` as `samplePoint`: the concentric map keeps each square quadrant in its disc quadrant.
 */
export function sampleCell(shape: AreaShape, u1: number, u2: number): number {
  if (shape === "tube") return Math.min(3, Math.max(0, Math.floor(u1 * 4)));
  return (u1 >= 0.5 ? 1 : 0) | (u2 >= 0.5 ? 2 : 0);
}
