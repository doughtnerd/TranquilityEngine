/**
 * `builtin:grass` (ADR 0761 §4), renderer-neutral: a generated clump of 7 curved, tapered blades, 3 segments each
 * (42 triangles), no texture (so no cutout). Drawn two-sided. Its normals are bent towards up so a field lights evenly
 * from either side (as most game grass), and its vertex colour runs from a dark root to a light tip, which the
 * detail's `colors` tint. The same clump every time (a fixed seed).
 */

/** The clump's geometry: x, y, z / normal / linear r, g, b, a per vertex, and three indices a triangle. */
export interface GrassClumpGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
  /** Metres from its root to its tallest tip. */
  readonly height: number;
}

export const GRASS_BLADES = 7;
export const GRASS_SEGMENTS = 3;
/** Linear colour at the blades' roots and tips. */
const ROOT = [0.035, 0.07, 0.018];
const TIP = [0.26, 0.4, 0.1];
/** How far normals lean to straight up (0: the blade's own face, 1: up). */
const NORMAL_UP = 0.65;

let made: GrassClumpGeometry | null = null;

/** The clump (made once). */
export function grassClump(): GrassClumpGeometry {
  return (made ??= buildClump());
}

function buildClump(): GrassClumpGeometry {
  let seed = 0x6772617373; // "grass"
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const rows = GRASS_SEGMENTS + 1;
  const vertices = GRASS_BLADES * rows * 2;
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), colors = new Float32Array(vertices * 4);
  const indices = new Uint32Array(GRASS_BLADES * GRASS_SEGMENTS * 6);
  let v = 0, t = 0, top = 0;
  for (let b = 0; b < GRASS_BLADES; b++) {
    // The blade's root, facing (the way its flat side looks), lean and size.
    const angle = (b / GRASS_BLADES) * Math.PI * 2 + rand() * 0.8;
    const r = b === 0 ? 0 : 0.04 + rand() * 0.09;
    const rootX = Math.cos(angle) * r, rootZ = Math.sin(angle) * r;
    const facing = rand() * Math.PI * 2;
    const fx = Math.cos(facing), fz = Math.sin(facing); // the face normal's horizontal direction
    const wx = -fz, wz = fx; // across the blade
    const height = 0.35 + rand() * 0.25;
    const lean = (0.12 + rand() * 0.18) * height; // the tip's horizontal reach along the facing
    const width = 0.035 + rand() * 0.015;
    const first = v;
    for (let row = 0; row < rows; row++) {
      const s = row / GRASS_SEGMENTS;
      // A curved blade: it rises with s and bends forward with s², tapering to a narrow tip.
      const cx = rootX + fx * lean * s * s, cz = rootZ + fz * lean * s * s, cy = height * (1 - 0.15 * s * s) * s;
      const half = (width * (1 - 0.9 * s)) / 2;
      // The face normal: the blade's tangent (the derivative of the centre line) × across (wx, 0, wz), then toward up.
      const tx = fx * 2 * lean * s, ty = height * (1 - 0.45 * s * s), tz = fz * 2 * lean * s;
      let nx = ty * wz, ny = tz * wx - tx * wz, nz = -ty * wx;
      let len = Math.hypot(nx, ny, nz) || 1;
      nx = (nx / len) * (1 - NORMAL_UP);
      ny = (ny / len) * (1 - NORMAL_UP) + NORMAL_UP;
      nz = (nz / len) * (1 - NORMAL_UP);
      len = Math.hypot(nx, ny, nz) || 1;
      for (const side of [-1, 1]) {
        positions[v * 3] = cx + wx * half * side;
        positions[v * 3 + 1] = cy;
        positions[v * 3 + 2] = cz + wz * half * side;
        normals[v * 3] = nx / len;
        normals[v * 3 + 1] = ny / len;
        normals[v * 3 + 2] = nz / len;
        const k = s * s * (3 - 2 * s);
        colors[v * 4] = ROOT[0]! + (TIP[0]! - ROOT[0]!) * k;
        colors[v * 4 + 1] = ROOT[1]! + (TIP[1]! - ROOT[1]!) * k;
        colors[v * 4 + 2] = ROOT[2]! + (TIP[2]! - ROOT[2]!) * k;
        colors[v * 4 + 3] = 1;
        v++;
      }
      top = Math.max(top, cy);
    }
    for (let seg = 0; seg < GRASS_SEGMENTS; seg++) {
      const a = first + seg * 2, c = a + 2;
      indices.set([a, c, a + 1, a + 1, c, c + 1], t);
      t += 6;
    }
  }
  return { positions, normals, colors, indices, height: top };
}
