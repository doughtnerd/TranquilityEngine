/**
 * The HLOD `approximate` builder's geometry (ADR 0786 §2.2, T20; Unreal's Approximated Mesh, no Unreal source used): one
 * mesh for the whole HLOD cell, with new UVs for its baked material.
 *
 * 1. Every source surface, whatever its material, merged into one mesh in cell space (`merge.ts`) and simplified as a
 *    whole to the layer's `texel` metres (absolute error).
 * 2. Faces nothing sees are culled: those facing down (a far proxy is seen from above and the sides), and those no ray
 *    reaches from above or the sides: from just off each face's centre, rays up and out in `CULL_DIRECTIONS` that hit
 *    the proxy itself before leaving the cell's box (`rays.ts`). A face any ray escapes from is kept.
 * 3. New UVs from the lightmap UV generator (`lightmapUv/xatlas.ts`, 0695), into an atlas of `texel` metres a texel:
 *    the side is the smallest power of two that holds the surface area (with a quarter spare for chart padding), at
 *    least 64 and at most `HLOD_ATLAS_MAX` (2,048; 1,024 for a layer of a metre a texel or coarser, the "far" layer).
 *
 * The bake (`bake.ts`) then fills the atlases from the source triangles. Runs in the editor's import worker. Pure;
 * renderer-free. Internal: not public API.
 */
import { MeshoptSimplifier } from "meshoptimizer/simplifier";
import { unwrap } from "../lightmapUv/xatlas";
import type { VertexStreams } from "../lod/streams";
import { mergeParts, simplify, type HlodPart } from "./merge";
import { TriangleRays, type RayHit } from "./rays";
import type { HlodBuildRequest } from "./types";

/** The atlas's largest side for a fine layer, and for a layer of 1 m a texel or coarser. */
export const HLOD_ATLAS_MAX = 2048;
export const HLOD_ATLAS_MAX_COARSE = 1024;
/** The smallest atlas side. */
export const HLOD_ATLAS_MIN = 64;
/** The default texel size when a layer gives none, metres. */
export const HLOD_DEFAULT_TEXEL = 1;
/** Texels of padding xatlas leaves around each chart. */
const PADDING = 2;
/** A face whose normal's Y is below this faces down and is culled. */
const DOWN = -0.7;

/** Directions (unit) a face's visibility rays go: straight up, then rings up 45° and level, eight around each. */
export const CULL_DIRECTIONS: readonly (readonly [number, number, number])[] = (() => {
  const out: [number, number, number][] = [[0, 1, 0]];
  for (const elevation of [Math.PI / 4, 0]) {
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4, c = Math.cos(elevation);
      out.push([Math.cos(a) * c, Math.sin(elevation), Math.sin(a) * c]);
    }
  }
  return out;
})();

/** The approximated geometry: positions, normals and the new UVs; the atlas size; what the build did. */
export interface ApproximateGeometry {
  readonly streams: VertexStreams;
  readonly indices: Uint32Array;
  readonly atlasWidth: number;
  readonly atlasHeight: number;
  readonly sourceTriangles: number;
  /** Triangles after simplifying, and how many the culling removed of them. */
  readonly simplifiedTriangles: number;
  readonly culledTriangles: number;
}

/** The atlas side for `area` square metres at `texel` metres a texel (see the module comment). */
export function approximateAtlasSize(area: number, texel: number): number {
  const max = texel >= 1 ? HLOD_ATLAS_MAX_COARSE : HLOD_ATLAS_MAX;
  const texels = (area / (texel * texel)) * 1.25;
  let side = HLOD_ATLAS_MIN;
  while (side * side < texels && side < max) side *= 2;
  return side;
}

/** Builds the geometry of an `approximate` proxy for `request` (see the module comment). */
export async function buildApproximateGeometry(request: HlodBuildRequest): Promise<ApproximateGeometry> {
  if (request.layer.builder !== "approximate") throw new Error(`HLOD: layer "${request.layer.name}" is ${request.layer.builder}, not approximate`);
  const texel = request.layer.texel ?? HLOD_DEFAULT_TEXEL;
  if (!(texel > 0)) throw new Error(`HLOD: layer "${request.layer.name}"'s texel must be positive`);
  await MeshoptSimplifier.ready;
  const parts: HlodPart[] = [];
  let sourceTriangles = 0;
  for (const mesh of request.meshes) {
    const groups = mesh.groups.length ? mesh.groups : [{ start: 0, count: mesh.indices.length, materialIndex: 0 }];
    for (const g of groups) {
      const count = g.count - (g.count % 3);
      if (count > 0) parts.push({ mesh, start: g.start, count }), (sourceTriangles += count / 3);
    }
  }
  const empty: VertexStreams = { positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
  if (parts.length === 0) return { streams: empty, indices: new Uint32Array(0), atlasWidth: HLOD_ATLAS_MIN, atlasHeight: HLOD_ATLAS_MIN, sourceTriangles, simplifiedTriangles: 0, culledTriangles: 0 };
  const merged = mergeParts(parts);
  // Positions and normals only: the proxy's UVs are new, and the sources' colours are baked.
  const geometry: VertexStreams = { ...merged.streams, uvs: null, colors: null };
  const simplified = simplify(geometry, merged.indices, texel);
  const kept = cullHidden(simplified.streams.positions, simplified.indices);
  const simplifiedTriangles = simplified.indices.length / 3;
  if (kept.length === 0) return { streams: empty, indices: kept, atlasWidth: HLOD_ATLAS_MIN, atlasHeight: HLOD_ATLAS_MIN, sourceTriangles, simplifiedTriangles, culledTriangles: simplifiedTriangles };
  const side = approximateAtlasSize(surfaceArea(simplified.streams.positions, kept), texel);
  const unwrapped = await unwrap(simplified.streams.positions, simplified.streams.normals, kept, { resolution: side, padding: PADDING });
  const n = unwrapped.source.length;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const sp = simplified.streams.positions, sn = simplified.streams.normals;
  for (let i = 0; i < n; i++) {
    const s = unwrapped.source[i]!;
    for (let k = 0; k < 3; k++) {
      positions[i * 3 + k] = sp[s * 3 + k]!;
      normals[i * 3 + k] = sn ? sn[s * 3 + k]! : 0;
    }
  }
  if (!sn) faceNormals(positions, unwrapped.indices, normals);
  const streams: VertexStreams = { ...empty, positions, normals, uvs: unwrapped.uvs };
  return { streams, indices: unwrapped.indices, atlasWidth: side, atlasHeight: side, sourceTriangles, simplifiedTriangles, culledTriangles: simplifiedTriangles - kept.length / 3 };
}

/** The triangles of `indices` something can see (see the module comment, step 2). */
export function cullHidden(positions: Float32Array, indices: Uint32Array): Uint32Array {
  const tris = indices.length / 3;
  if (tris === 0) return indices;
  const rays = new TriangleRays(positions, indices);
  // The cell's box (rays leaving it escape), and an offset off each face scaled to it.
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]!); maxX = Math.max(maxX, positions[i]!);
    minY = Math.min(minY, positions[i + 1]!); maxY = Math.max(maxY, positions[i + 1]!);
    minZ = Math.min(minZ, positions[i + 2]!); maxZ = Math.max(maxZ, positions[i + 2]!);
  }
  const reach = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 2 + 1;
  const eps = reach * 1e-5;
  const hit: RayHit = { t: 0, triangle: 0, u: 0, v: 0 };
  const out: number[] = [];
  for (let t = 0; t < tris; t++) {
    const a = indices[t * 3]! * 3, b = indices[t * 3 + 1]! * 3, c = indices[t * 3 + 2]! * 3;
    const e1x = positions[b]! - positions[a]!, e1y = positions[b + 1]! - positions[a + 1]!, e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[c]! - positions[a]!, e2y = positions[c + 1]! - positions[a + 1]!, e2z = positions[c + 2]! - positions[a + 2]!;
    // The engine's winding (0546): a front face's right-hand normal points inward, so the outward normal is e2 × e1.
    let nx = e2y * e1z - e2z * e1y, ny = e2z * e1x - e2x * e1z, nz = e2x * e1y - e2y * e1x;
    const len = Math.hypot(nx, ny, nz);
    if (len === 0) continue;
    nx /= len; ny /= len; nz /= len;
    if (ny < DOWN) continue;
    const cx = (positions[a]! + positions[b]! + positions[c]!) / 3 + nx * eps;
    const cy = (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3 + ny * eps;
    const cz = (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3 + nz * eps;
    let seen = false;
    for (const [dx, dy, dz] of CULL_DIRECTIONS) {
      if (dx * nx + dy * ny + dz * nz <= 0) continue; // behind the face
      if (!rays.cast(cx, cy, cz, dx, dy, dz, 0, reach, hit)) { seen = true; break; }
    }
    if (seen) out.push(indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!);
  }
  return Uint32Array.from(out);
}

function surfaceArea(positions: Float32Array, indices: Uint32Array): number {
  let area = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const e1x = positions[b]! - positions[a]!, e1y = positions[b + 1]! - positions[a + 1]!, e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[c]! - positions[a]!, e2y = positions[c + 1]! - positions[a + 1]!, e2z = positions[c + 2]! - positions[a + 2]!;
    area += Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) / 2;
  }
  return area;
}

/** Flat normals for a mesh without any (each vertex takes its last face's). */
function faceNormals(positions: Float32Array, indices: Uint32Array, out: Float32Array): void {
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const e1x = positions[b]! - positions[a]!, e1y = positions[b + 1]! - positions[a + 1]!, e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[c]! - positions[a]!, e2y = positions[c + 1]! - positions[a + 1]!, e2z = positions[c + 2]! - positions[a + 2]!;
    const nx = e2y * e1z - e2z * e1y, ny = e2z * e1x - e2x * e1z, nz = e2x * e1y - e2y * e1x;
    const len = Math.hypot(nx, ny, nz) || 1;
    for (const v of [a, b, c]) { out[v] = nx / len; out[v + 1] = ny / len; out[v + 2] = nz / len; }
  }
}
