/**
 * L1 spherical harmonics for light probe volumes (ADR 0687 §1; Ramamoorthi & Hanrahan 2001).
 *
 * A probe's cube capture is projected onto the first two SH bands (4 coefficients per colour channel) and convolved
 * with the clamped cosine at once, so what is stored is ready to evaluate: for a unit normal `n`,
 *
 *     irradiance(n) / π = c0 + c1 · n        (per channel, clamped at 0)
 *
 * which is the outgoing radiance of a white Lambertian surface: the same quantity Babylon's own environment
 * irradiance holds before the albedo multiplies it. A constant sky of radiance `L` gives `c0 = L` and `c1 = 0`.
 *
 * Per probe: 12 floats, `[r0, rx, ry, rz, g0, gx, gy, gz, b0, bx, by, bz]` (`SH_FLOATS`), one RGBA texel per channel
 * when packed for the GPU (`pack.ts`).
 */

/** Floats per probe: four coefficients for each of red, green and blue. */
export const SH_FLOATS = 12;

const Y00 = 0.28209479177387814; // 1 / (2√π)
const Y1 = 0.4886025119029199; // √3 / (2√π)
/** Band 1's cosine-lobe convolution over π: (2π/3) / π. */
const A1_OVER_PI = 2 / 3;

/**
 * The six cube faces in capture order (+X, −X, +Y, −Y, +Z, −Z: right, left, up, down, front, back), each as the world
 * direction its centre faces and the world axes its pixel x (left to right) and y (top to bottom) run along. These are
 * Babylon's own face orientations for reading a cube back (`CubeMapToSphericalPolynomialTools`), which the Babylon
 * side reads its captures with, so the neutral projection agrees with the renderer's image of the cube.
 */
export const CUBE_FACES: readonly { readonly normal: readonly number[]; readonly x: readonly number[]; readonly y: readonly number[] }[] = [
  { normal: [1, 0, 0], x: [0, 0, -1], y: [0, -1, 0] },
  { normal: [-1, 0, 0], x: [0, 0, 1], y: [0, -1, 0] },
  { normal: [0, 1, 0], x: [1, 0, 0], y: [0, 0, 1] },
  { normal: [0, -1, 0], x: [1, 0, 0], y: [0, 0, -1] },
  { normal: [0, 0, 1], x: [1, 0, 0], y: [0, -1, 0] },
  { normal: [0, 0, -1], x: [-1, 0, 0], y: [0, -1, 0] },
];

/** Per face size: each texel's unit direction (xyz) and solid angle, in face then row order. Made once per size. */
interface TexelTable {
  readonly dirs: Float32Array;
  readonly solid: Float32Array;
  readonly total: number;
}

const tables = new Map<number, TexelTable>();

/** The signed solid angle of the face rectangle from the face centre to `(x, y)` (Driscoll's cube texel area). */
const area = (x: number, y: number): number => Math.atan2(x * y, Math.sqrt(x * x + y * y + 1));

function texelTable(size: number): TexelTable {
  let t = tables.get(size);
  if (t) return t;
  const n = size * size;
  const dirs = new Float32Array(6 * n * 3), solid = new Float32Array(6 * n);
  const du = 2 / size, half = du / 2;
  let total = 0;
  for (let f = 0; f < 6; f++) {
    const { normal: c, x: ax, y: ay } = CUBE_FACES[f]!;
    for (let py = 0; py < size; py++) {
      const v = -1 + half + py * du;
      for (let px = 0; px < size; px++) {
        const u = -1 + half + px * du;
        const dx = c[0]! + ax[0]! * u + ay[0]! * v, dy = c[1]! + ax[1]! * u + ay[1]! * v, dz = c[2]! + ax[2]! * u + ay[2]! * v;
        const len = Math.hypot(dx, dy, dz), at = f * n + py * size + px;
        dirs[at * 3] = dx / len;
        dirs[at * 3 + 1] = dy / len;
        dirs[at * 3 + 2] = dz / len;
        const w = area(u - half, v - half) - area(u - half, v + half) - area(u + half, v - half) + area(u + half, v + half);
        solid[at] = w;
        total += w;
      }
    }
  }
  t = { dirs, solid, total };
  tables.set(size, t);
  return t;
}

/**
 * Project a cube capture into a probe's 12 coefficients at `out[offset…]`. `faces` are the six faces in
 * `CUBE_FACES` order, each `size × size` pixels of `stride` channels (RGB first, linear radiance), rows top to bottom.
 * NaN and negative channels count as 0.
 */
export function projectCubeToL1(faces: readonly ArrayLike<number>[], size: number, out: Float32Array, offset = 0, stride = 4): void {
  const t = texelTable(size), n = size * size;
  let r0 = 0, rx = 0, ry = 0, rz = 0, g0 = 0, gx = 0, gy = 0, gz = 0, b0 = 0, bx = 0, by = 0, bz = 0;
  for (let f = 0; f < 6; f++) {
    const face = faces[f]!;
    for (let p = 0; p < n; p++) {
      const at = f * n + p, w = t.solid[at]!;
      const x = t.dirs[at * 3]!, y = t.dirs[at * 3 + 1]!, z = t.dirs[at * 3 + 2]!;
      const r = clean(face[p * stride]!) * w, g = clean(face[p * stride + 1]!) * w, b = clean(face[p * stride + 2]!) * w;
      r0 += r; rx += r * x; ry += r * y; rz += r * z;
      g0 += g; gx += g * x; gy += g * y; gz += g * z;
      b0 += b; bx += b * x; by += b * y; bz += b * z;
    }
  }
  // The texels' solid angles sum to 4π up to rounding: scale so they do exactly.
  const norm = (4 * Math.PI) / t.total;
  const k0 = norm * Y00 * Y00, k1 = norm * A1_OVER_PI * Y1 * Y1;
  out[offset] = r0 * k0; out[offset + 1] = rx * k1; out[offset + 2] = ry * k1; out[offset + 3] = rz * k1;
  out[offset + 4] = g0 * k0; out[offset + 5] = gx * k1; out[offset + 6] = gy * k1; out[offset + 7] = gz * k1;
  out[offset + 8] = b0 * k0; out[offset + 9] = bx * k1; out[offset + 10] = by * k1; out[offset + 11] = bz * k1;
}

const clean = (v: number): number => (v > 0 && Number.isFinite(v) ? v : 0);

/**
 * A probe's irradiance over π (a white Lambertian surface's radiance) for the unit normal `(nx, ny, nz)`, from its 12
 * coefficients at `coeffs[offset…]`, into `out` (RGB, clamped at 0). What the shader evaluates per texel.
 */
export function evaluateL1(coeffs: ArrayLike<number>, offset: number, nx: number, ny: number, nz: number, out: [number, number, number]): [number, number, number] {
  for (let c = 0; c < 3; c++) {
    const o = offset + c * 4;
    out[c] = Math.max(0, coeffs[o]! + coeffs[o + 1]! * nx + coeffs[o + 2]! * ny + coeffs[o + 3]! * nz);
  }
  return out;
}
