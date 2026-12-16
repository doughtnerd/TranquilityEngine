/**
 * Probe directions (ADR 0784 §5): the octahedral map every world and screen probe stores its radiance in
 * (`PROBE_OCT_SIZE`² texels, with a one-texel border for bilinear filtering, `PROBE_OCT_BORDERED`²), and the projection
 * of such a map onto L1 spherical harmonics in `probeVolume/sh.ts`'s convention (so `evaluateL1` and the probe-volume
 * shader read the result as they read baked probes). A WGSL library (`octahedralWgsl`) and its JavaScript mirror, kept
 * line for line alike; the tests check the mirror. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * The map (Cigolle et al. 2014, "A Survey of Efficient Representations for Independent Unit Vectors", §3.2;
 * Majercik et al. 2019, DDGI): a direction's coordinates in [−1, 1]² put the +z hemisphere inside the diamond
 * |u| + |v| ≤ 1 and fold the −z hemisphere over its edges. Texel (i, j) of an `n`-wide map holds the direction at its
 * centre, `((i + ½) / n × 2 − 1, (j + ½) / n × 2 − 1)`. The border copies the texel across the map's edge, mirrored
 * (DDGI's rule: an edge texel takes its row's or column's mirror on the opposite side, a corner the opposite corner), so
 * bilinear filtering wraps the sphere seamlessly.
 */

/** A direction's octahedral coordinates (`x`, `y` of a unit vector `d`), in [−1, 1]², into `out`. */
export function octEncode(dx: number, dy: number, dz: number, out: [number, number]): [number, number] {
  const k = 1 / (Math.abs(dx) + Math.abs(dy) + Math.abs(dz));
  let u = dx * k, v = dy * k;
  if (dz < 0) {
    const fu = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
    v = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
    u = fu;
  }
  out[0] = u;
  out[1] = v;
  return out;
}

/** The unit direction at octahedral coordinates (`u`, `v`), into `out`. */
export function octDecode(u: number, v: number, out: [number, number, number]): [number, number, number] {
  let x = u, y = v;
  const z = 1 - Math.abs(u) - Math.abs(v);
  const t = Math.max(-z, 0);
  x += x >= 0 ? -t : t;
  y += y >= 0 ? -t : t;
  const len = Math.hypot(x, y, z);
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
  return out;
}

/** The direction texel (`i`, `j`) of an `n`-wide map holds (no border), into `out`. */
export const octTexelDirection = (i: number, j: number, n: number, out: [number, number, number]): [number, number, number] => octDecode(((i + 0.5) / n) * 2 - 1, ((j + 0.5) / n) * 2 - 1, out);

/** The texel of an `n`-wide map (no border) whose cell holds direction `d`, into `out` as [i, j]. */
export function octDirectionTexel(dx: number, dy: number, dz: number, n: number, out: [number, number]): [number, number] {
  octEncode(dx, dy, dz, out);
  out[0] = Math.min(n - 1, Math.floor((out[0] * 0.5 + 0.5) * n));
  out[1] = Math.min(n - 1, Math.floor((out[1] * 0.5 + 0.5) * n));
  return out;
}

/**
 * The interior texel a texel of a bordered map (`n` + 2 wide, interior 1 … `n`) copies, into `out` as [i, j]; an
 * interior texel is itself.
 */
export function octBorderSource(i: number, j: number, n: number, out: [number, number]): [number, number] {
  const last = n + 1;
  let si = i, sj = j;
  const edgeI = i === 0 || i === last, edgeJ = j === 0 || j === last;
  if (edgeI && edgeJ) {
    si = i === 0 ? n : 1;
    sj = j === 0 ? n : 1;
  } else if (edgeJ) {
    si = last - i;
    sj = j === 0 ? 1 : n;
  } else if (edgeI) {
    si = i === 0 ? 1 : n;
    sj = last - j;
  }
  out[0] = si;
  out[1] = sj;
  return out;
}

/** Per map width: each texel's direction (xyz) and solid angle, row by row. Made once per width. */
interface OctTable {
  readonly dirs: Float32Array;
  readonly solid: Float32Array;
}

const tables = new Map<number, OctTable>();
/** Sub-samples per texel side when measuring a texel's solid angle. */
const SUBSAMPLES = 8;

/** The width-`n` map's table: directions at texel centres, solid angles summed over sub-texel cells (they sum to 4π). */
function octTable(n: number): OctTable {
  let t = tables.get(n);
  if (t) return t;
  const dirs = new Float32Array(n * n * 3), solid = new Float32Array(n * n);
  const d: [number, number, number] = [0, 0, 0], a: [number, number, number] = [0, 0, 0], b: [number, number, number] = [0, 0, 0], c: [number, number, number] = [0, 0, 0];
  const m = n * SUBSAMPLES, step = 2 / m;
  let total = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      octTexelDirection(i, j, n, d);
      dirs.set(d, (j * n + i) * 3);
      // The texel's solid angle: each sub-cell as two spherical triangles (Van Oosterom–Strackee).
      let w = 0;
      for (let sj = 0; sj < SUBSAMPLES; sj++) {
        for (let si = 0; si < SUBSAMPLES; si++) {
          const u0 = -1 + (i * SUBSAMPLES + si) * step, v0 = -1 + (j * SUBSAMPLES + sj) * step;
          octDecode(u0, v0, a);
          octDecode(u0 + step, v0, b);
          octDecode(u0 + step, v0 + step, c);
          w += triangleSolidAngle(a, b, c);
          octDecode(u0, v0 + step, b);
          w += triangleSolidAngle(a, c, b);
        }
      }
      solid[j * n + i] = w;
      total += w;
    }
  }
  const norm = (4 * Math.PI) / total;
  for (let k = 0; k < solid.length; k++) solid[k] = solid[k]! * norm;
  t = { dirs, solid };
  tables.set(n, t);
  return t;
}

/** The solid angle of the spherical triangle (`a`, `b`, `c`), unit vectors (Van Oosterom & Strackee 1983). */
function triangleSolidAngle(a: readonly number[], b: readonly number[], c: readonly number[]): number {
  const det = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  const ab = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!, bc = b[0]! * c[0]! + b[1]! * c[1]! + b[2]! * c[2]!, ca = c[0]! * a[0]! + c[1]! * a[1]! + c[2]! * a[2]!;
  return Math.abs(2 * Math.atan2(det, 1 + ab + bc + ca));
}

/** The solid angle of texel (`i`, `j`) of an `n`-wide map. */
export const octTexelSolidAngle = (i: number, j: number, n: number): number => octTable(n).solid[j * n + i]!;

const Y00 = 0.28209479177387814; // 1 / (2√π)
const Y1 = 0.4886025119029199; // √3 / (2√π)
/** Band 1's cosine-lobe convolution over π (as `probeVolume/sh.ts`). */
const A1_OVER_PI = 2 / 3;

/**
 * An `n`-wide octahedral radiance map (no border; `stride` channels a texel, RGB first, rows in `j` order) projected
 * onto L1 SH and convolved with the clamped cosine, into `out[offset … offset + 12)` in `probeVolume/sh.ts`'s layout
 * and convention (`evaluateL1` reads it: a constant sky of radiance `L` gives `c0 = L`, `c1 = 0`).
 */
export function projectOctToL1(radiance: ArrayLike<number>, n: number, out: Float32Array, offset = 0, stride = 3): void {
  const t = octTable(n);
  let r0 = 0, rx = 0, ry = 0, rz = 0, g0 = 0, gx = 0, gy = 0, gz = 0, b0 = 0, bx = 0, by = 0, bz = 0;
  for (let p = 0; p < n * n; p++) {
    const w = t.solid[p]!, x = t.dirs[p * 3]!, y = t.dirs[p * 3 + 1]!, z = t.dirs[p * 3 + 2]!;
    const r = clean(radiance[p * stride]!) * w, g = clean(radiance[p * stride + 1]!) * w, b = clean(radiance[p * stride + 2]!) * w;
    r0 += r; rx += r * x; ry += r * y; rz += r * z;
    g0 += g; gx += g * x; gy += g * y; gz += g * z;
    b0 += b; bx += b * x; by += b * y; bz += b * z;
  }
  const k0 = Y00 * Y00, k1 = A1_OVER_PI * Y1 * Y1;
  out[offset] = r0 * k0; out[offset + 1] = rx * k1; out[offset + 2] = ry * k1; out[offset + 3] = rz * k1;
  out[offset + 4] = g0 * k0; out[offset + 5] = gx * k1; out[offset + 6] = gy * k1; out[offset + 7] = gz * k1;
  out[offset + 8] = b0 * k0; out[offset + 9] = bx * k1; out[offset + 10] = by * k1; out[offset + 11] = bz * k1;
}

const clean = (v: number): number => (v > 0 && Number.isFinite(v) ? v : 0);

/**
 * The WGSL mirror: `giOctEncode`, `giOctDecode`, `giOctTexelDirection`, `giOctDirectionTexel`, `giOctBorderSource`, and
 * `giShL1Evaluate` (`probeVolume/sh.ts`'s `evaluateL1`, one channel's four coefficients). The projection runs as a
 * reduction in the probe kernels (wave 2), weighted by `octTexelSolidAngle`'s table, uploaded once.
 */
export function octahedralWgsl(): string {
  return /* wgsl */ `
fn giSignNotZero(v: vec2f) -> vec2f {
  return select(vec2f(-1.0), vec2f(1.0), v >= vec2f(0.0));
}

fn giOctEncode(d: vec3f) -> vec2f {
  let p = d.xy / (abs(d.x) + abs(d.y) + abs(d.z));
  if (d.z < 0.0) {
    return (vec2f(1.0) - abs(p.yx)) * giSignNotZero(p);
  }
  return p;
}

fn giOctDecode(e: vec2f) -> vec3f {
  var n = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  return normalize(n);
}

fn giOctTexelDirection(texel: vec2u, n: u32) -> vec3f {
  return giOctDecode((vec2f(texel) + vec2f(0.5)) / f32(n) * 2.0 - vec2f(1.0));
}

fn giOctDirectionTexel(d: vec3f, n: u32) -> vec2u {
  return min(vec2u((giOctEncode(d) * 0.5 + vec2f(0.5)) * f32(n)), vec2u(n - 1u));
}

// The interior texel a texel of a bordered map (n + 2 wide) copies; an interior texel is itself.
fn giOctBorderSource(texel: vec2u, n: u32) -> vec2u {
  let last = n + 1u;
  let edgeI = texel.x == 0u || texel.x == last;
  let edgeJ = texel.y == 0u || texel.y == last;
  if (edgeI && edgeJ) {
    return vec2u(select(1u, n, texel.x == 0u), select(1u, n, texel.y == 0u));
  }
  if (edgeJ) {
    return vec2u(last - texel.x, select(n, 1u, texel.y == 0u));
  }
  if (edgeI) {
    return vec2u(select(n, 1u, texel.x == 0u), last - texel.y);
  }
  return texel;
}

// One channel of probeVolume/sh.ts's L1 layout (c0, cx, cy, cz) at unit normal n, clamped at 0.
fn giShL1Evaluate(c: vec4f, n: vec3f) -> f32 {
  return max(0.0, c.x + dot(c.yzw, n));
}
`;
}
