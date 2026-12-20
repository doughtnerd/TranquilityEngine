/**
 * The bake's meta pass (ADR 0690 §3 as amended, 2026-12-19): each lightmapped surface's albedo and emission rasterised
 * into its atlas's texels, so a ray hitting it reflects the colour the renderer draws there (its material's constant
 * colours times its textures), not the constants alone. Unreal Lightmass exports every material's diffuse and emissive
 * the same way (Lightmass "material export", sampled per texel); Unity's Enlighten and Progressive Lightmapper run the
 * same pass ("meta pass") into the lightmap's UVs.
 *
 * Every triangle covers the texels whose centres it holds, then the texels it only touches (their nearest point on
 * it), then filled texels grow by a few texels into empty ones, so a hit near a chart's edge reads its own surface. A
 * texture is read at the mip level whose texels match the footprint of one lightmap texel on it.
 *
 * A mesh may blend materials per vertex instead (`MetaMesh.blend`: a terrain's splat layers, ADR 0808): a texel's colour
 * is then each material's at that point, weighted by the vertices' weights there.
 */
import type { SurfaceTexture } from "./surfaceImages";

/** A material's colours as the meta pass reads them. */
export interface MetaSurface {
  /** Linear albedo and alpha (constant colour). */
  readonly albedo: readonly [number, number, number, number];
  /** Linear emitted radiance (constant). */
  readonly emission: readonly [number, number, number];
  /** Unlit: the colour is emitted, nothing reflected (as the renderer draws it). */
  readonly unlit: boolean;
  /** Its colour texture (multiplying `albedo`) and emission texture, or null. */
  readonly albedoMap: SurfaceTexture | null;
  readonly emissionMap: SurfaceTexture | null;
  /** Texture repeats across the mesh's UVs. */
  readonly tiling: readonly [number, number];
  /** Which UV set the textures read: 0 or 1. */
  readonly uvSet: number;
}

/** A lightmapped mesh's triangles in one atlas. */
export interface MetaMesh {
  /** UV2 in the atlas (after its chart's scale and offset), 2 per vertex. */
  readonly atlasUv: Float32Array;
  /** The UV sets the textures may read (null: none; a texture then reads (0, 0)). */
  readonly uv0: Float32Array | null;
  readonly uv1: Float32Array | null;
  readonly indices: Uint32Array;
  /** Per triangle, its surface's index in `surfaces` (unread with `blend`). */
  readonly surfaces: Uint32Array;
  /** A per-vertex blend of surfaces instead: `surfaces.length` weights a vertex, for those indices into `surfaces`. */
  readonly blend?: { readonly weights: Float32Array; readonly surfaces: readonly number[] };
}

/** One atlas's texels: albedo RGBA and emission RGB, linear. */
export interface MetaTexels {
  readonly albedo: Float32Array;
  readonly emission: Float32Array;
}

/** Texels a filled region grows into empty ones by. */
const GROW = 3;

/** The meta pass for one `width × height` atlas. */
export function rasterizeMeta(width: number, height: number, meshes: readonly MetaMesh[], surfaces: readonly MetaSurface[]): MetaTexels {
  const albedo = new Float32Array(width * height * 4), emission = new Float32Array(width * height * 3);
  const filled = new Uint8Array(width * height);
  const a: [number, number, number, number] = [0, 0, 0, 0], e: [number, number, number, number] = [0, 0, 0, 0];

  const sum: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  const write = (mesh: MetaMesh, t: number, w0: number, w1: number, w2: number, texelArea: number, texel: number): void => {
    const blend = mesh.blend;
    if (!blend) {
      const s = surfaces[mesh.surfaces[t]!]!;
      shade(s, mesh, t, w0, w1, w2, uvFootprint(mesh, t, texelArea, s), texel);
      filled[texel] = 1;
      return;
    }
    const k = blend.surfaces.length, i0 = mesh.indices[t * 3]! * k, i1 = mesh.indices[t * 3 + 1]! * k, i2 = mesh.indices[t * 3 + 2]! * k;
    sum.fill(0);
    for (let l = 0; l < k; l++) {
      const w = blend.weights[i0 + l]! * w0 + blend.weights[i1 + l]! * w1 + blend.weights[i2 + l]! * w2;
      if (w <= 1e-4) continue;
      const s = surfaces[blend.surfaces[l]!]!;
      shade(s, mesh, t, w0, w1, w2, uvFootprint(mesh, t, texelArea, s), texel);
      for (let c = 0; c < 4; c++) sum[c] += w * albedo[texel * 4 + c]!;
      for (let c = 0; c < 3; c++) sum[4 + c] += w * emission[texel * 3 + c]!;
    }
    for (let c = 0; c < 4; c++) albedo[texel * 4 + c] = sum[c]!;
    for (let c = 0; c < 3; c++) emission[texel * 3 + c] = sum[4 + c]!;
    filled[texel] = 1;
  };
  /** Surface `s`'s colours at a point of triangle `t` into the texel. */
  const shade = (s: MetaSurface, mesh: MetaMesh, t: number, w0: number, w1: number, w2: number, footprint: number, texel: number): void => {
    const uv = s.uvSet === 1 ? mesh.uv1 : mesh.uv0;
    let u = 0, v = 0;
    if (uv) {
      const i0 = mesh.indices[t * 3]! * 2, i1 = mesh.indices[t * 3 + 1]! * 2, i2 = mesh.indices[t * 3 + 2]! * 2;
      u = (uv[i0]! * w0 + uv[i1]! * w1 + uv[i2]! * w2) * s.tiling[0];
      v = (uv[i0 + 1]! * w0 + uv[i1 + 1]! * w1 + uv[i2 + 1]! * w2) * s.tiling[1];
    }
    if (s.albedoMap) s.albedoMap.sample(u, v, footprint * s.albedoMap.width, a);
    else a[0] = a[1] = a[2] = a[3] = 1;
    if (s.emissionMap) s.emissionMap.sample(u, v, footprint * s.emissionMap.width, e);
    else e[0] = e[1] = e[2] = 1;
    for (let c = 0; c < 3; c++) {
      const base = s.albedo[c]! * a[c]!;
      albedo[texel * 4 + c] = s.unlit ? 0 : base;
      emission[texel * 3 + c] = s.unlit ? base : s.emission[c]! * e[c]!;
    }
    albedo[texel * 4 + 3] = s.albedo[3] * a[3];
  };

  for (const pass of [0, 1] as const) {
    for (const mesh of meshes) {
      const p = mesh.atlasUv, idx = mesh.indices;
      for (let t = 0; t < idx.length / 3; t++) {
        const i0 = idx[t * 3]! * 2, i1 = idx[t * 3 + 1]! * 2, i2 = idx[t * 3 + 2]! * 2;
        const ax = p[i0]! * width, ay = p[i0 + 1]! * height;
        const bx = p[i1]! * width, by = p[i1 + 1]! * height;
        const cx = p[i2]! * width, cy = p[i2 + 1]! * height;
        const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if (Math.abs(area) < 1e-12) continue;
        const texelArea = Math.abs(area) / 2;
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - pass)), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx) + pass));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - pass)), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy) + pass));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const texel = y * width + x;
            if (pass === 1 && filled[texel]) continue;
            const px = x + 0.5, py = y + 0.5;
            let w1 = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
            let w2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
            let w0 = 1 - w1 - w2;
            if (pass === 0) {
              if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            } else {
              // The texel's square touches the triangle: within a texel's half-diagonal of it, read its nearest point.
              const q = nearestOnTriangle(px, py, ax, ay, bx, by, cx, cy);
              if ((q[0] - px) ** 2 + (q[1] - py) ** 2 > 0.5) continue;
              w1 = ((q[0] - ax) * (cy - ay) - (cx - ax) * (q[1] - ay)) / area;
              w2 = ((bx - ax) * (q[1] - ay) - (q[0] - ax) * (by - ay)) / area;
              w0 = 1 - w1 - w2;
            }
            write(mesh, t, w0, w1, w2, texelArea, texel);
          }
        }
      }
    }
  }
  grow(width, height, albedo, emission, filled);
  return { albedo, emission };
}

/**
 * One lightmap texel's size on triangle `t`'s textures (surface `s`'s) in UV units (texture texels are this times the texture's
 * width): the square root of its UV area over its area in atlas texels.
 */
function uvFootprint(mesh: MetaMesh, t: number, texelArea: number, s: MetaSurface): number {
  const uv = s.uvSet === 1 ? mesh.uv1 : mesh.uv0;
  if (!uv) return 0;
  const i0 = mesh.indices[t * 3]! * 2, i1 = mesh.indices[t * 3 + 1]! * 2, i2 = mesh.indices[t * 3 + 2]! * 2;
  const ux = (uv[i1]! - uv[i0]!) * s.tiling[0], uy = (uv[i1 + 1]! - uv[i0 + 1]!) * s.tiling[1];
  const vx = (uv[i2]! - uv[i0]!) * s.tiling[0], vy = (uv[i2 + 1]! - uv[i0 + 1]!) * s.tiling[1];
  const uvArea = Math.abs(ux * vy - uy * vx) / 2;
  return Math.sqrt(uvArea / texelArea);
}

/** The point of triangle abc nearest p. */
function nearestOnTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): [number, number] {
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  const w1 = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
  const w2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
  if (w1 >= 0 && w2 >= 0 && w1 + w2 <= 1) return [px, py];
  let best: [number, number] = [ax, ay], bestD = Infinity;
  for (const [sx, sy, ex, ey] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) {
    const dx = ex - sx, dy = ey - sy, len = dx * dx + dy * dy;
    const k = len > 0 ? Math.max(0, Math.min(1, ((px - sx) * dx + (py - sy) * dy) / len)) : 0;
    const qx = sx + dx * k, qy = sy + dy * k, d = (qx - px) ** 2 + (qy - py) ** 2;
    if (d < bestD) {
      bestD = d;
      best = [qx, qy];
    }
  }
  return best;
}

/** Filled texels spread into empty neighbours `GROW` times (each empty texel takes its filled neighbours' mean). */
function grow(width: number, height: number, albedo: Float32Array, emission: Float32Array, filled: Uint8Array): void {
  for (let step = 0; step < GROW; step++) {
    const next = filled.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (filled[i]) continue;
        let n = 0;
        const sa = [0, 0, 0, 0], se = [0, 0, 0];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const j = ny * width + nx;
            if (!filled[j]) continue;
            for (let c = 0; c < 4; c++) sa[c] += albedo[j * 4 + c]!;
            for (let c = 0; c < 3; c++) se[c] += emission[j * 3 + c]!;
            n++;
          }
        }
        if (!n) continue;
        for (let c = 0; c < 4; c++) albedo[i * 4 + c] = sa[c]! / n;
        for (let c = 0; c < 3; c++) emission[i * 3 + c] = se[c]! / n;
        next[i] = 1;
      }
    }
    filled.set(next);
  }
}
