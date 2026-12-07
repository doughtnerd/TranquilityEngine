/**
 * Directional lightmaps (ADR 0690 §5, Unity's and Enlighten's model): beside each texel's irradiance, the dominant
 * direction light arrives from, so a normal map (or any normal other than the one baked) still shades baked light.
 *
 * **Stored** as 8-bit RGBA, linear: `rgb = d · 0.5 + 0.5`, where `d` is the bake core's luminance-weighted mean
 * direction (length ≤ 1: how directional the light is), and `a` the rebalancing weight `w = dot(N, d) · 0.5 + 0.5`
 * for the texel's baked normal `N` (`0.5 + 0.5·|d|`, as if N pointed along d, when no normal is given).
 *
 * **Shading** with a normal `n` (the shader's rule, `shadeDirectional` here):
 *
 *     E(n) = E · (dot(n, d) · 0.5 + 0.5) / max(w, 1e-4)
 *
 * so the baked normal gets back exactly the baked irradiance, a normal turned toward the light more, one turned away
 * less, and light with no dominant direction (`d` ≈ 0) shades flat. Pure.
 */

/** The smallest rebalancing weight the shader divides by. */
export const MIN_DIRECTIONAL_WEIGHT = 1e-4;

/**
 * Directions (3 floats per texel) as RGBA bytes, 4 per texel, into `out` (made when not given or too short). `normals`
 * (3 floats per texel, unit length) are the baked normals the weight is computed for; null assumes each points along
 * its texel's direction. Directions longer than 1 are shortened to 1.
 */
export function encodeDirections(directions: ArrayLike<number>, normals: ArrayLike<number> | null, out?: Uint8Array): Uint8Array {
  const n = Math.floor(directions.length / 3);
  const bytes = out && out.length >= n * 4 ? out : new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    let x = finite(directions[i * 3]!), y = finite(directions[i * 3 + 1]!), z = finite(directions[i * 3 + 2]!);
    const len = Math.hypot(x, y, z);
    if (len > 1) {
      x /= len;
      y /= len;
      z /= len;
    }
    const o = i * 4;
    bytes[o] = toByte(x * 0.5 + 0.5);
    bytes[o + 1] = toByte(y * 0.5 + 0.5);
    bytes[o + 2] = toByte(z * 0.5 + 0.5);
    // The weight is computed from the direction as stored, so the baked normal decodes to exactly the baked value.
    const qx = bytes[o]! / 127.5 - 1, qy = bytes[o + 1]! / 127.5 - 1, qz = bytes[o + 2]! / 127.5 - 1;
    const dot = normals ? qx * finite(normals[i * 3]!) + qy * finite(normals[i * 3 + 1]!) + qz * finite(normals[i * 3 + 2]!) : Math.hypot(qx, qy, qz);
    bytes[o + 3] = Math.max(1, toByte(dot * 0.5 + 0.5));
  }
  return bytes;
}

/** Texel `i` of direction bytes, decoded into `out`: `[dx, dy, dz, w]`. */
export function decodeDirection(bytes: ArrayLike<number>, i: number, out: Float32Array | number[]): void {
  const o = i * 4;
  out[0] = (bytes[o]! / 255) * 2 - 1;
  out[1] = (bytes[o + 1]! / 255) * 2 - 1;
  out[2] = (bytes[o + 2]! / 255) * 2 - 1;
  out[3] = bytes[o + 3]! / 255;
}

/** The shading factor for normal `(nx, ny, nz)` of a decoded direction `[dx, dy, dz, w]` (multiply the irradiance by it). */
export function shadeDirectional(decoded: ArrayLike<number>, nx: number, ny: number, nz: number): number {
  const half = (nx * decoded[0]! + ny * decoded[1]! + nz * decoded[2]!) * 0.5 + 0.5;
  return half / Math.max(decoded[3]!, MIN_DIRECTIONAL_WEIGHT);
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

function toByte(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
}
