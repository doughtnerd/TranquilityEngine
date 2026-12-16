/**
 * Vertex compression for cluster meshes (ADR 0781 §2, wave 4: `.mycoclusters` version 2): the page split's version-1
 * pages (`pages.ts`, 32-byte records, `CLUSTER_VERTEX`) re-encoded as `types.ts`'s `QUANTIZED` layout, which is what a
 * `ClusterMesh`, a version-2 file and the GPU's pool hold. Pure, no Babylon. Internal: not public API.
 *
 * - **Positions** go on one grid per mesh, 21 bits an axis in two words: the grid's origin and step are the same in every
 *   cluster of the mesh, so a vertex two clusters share lands on the same grid point in both and decodes to the same
 *   position: the surface stays crack-free (Bevy quantises per mesh for the same reason, `from_mesh.rs`'s
 *   `vertex_position_quantization_factor`; Karis et al., "Nanite: A Deep Dive", SIGGRAPH 2021: positions on a global grid,
 *   stored relative to each cluster). The step is the mesh box's largest side over `2^21 − 1`: 0.05 mm for a 100 m
 *   building.
 * - **UVs** take each cluster's own range, 16 bits a component (Nanite's per-cluster attribute ranges): a UV two clusters
 *   share may differ by half of either cluster's step, a sub-texel seam for any cluster whose UV range is under 64
 *   repeats of a 2048-texel texture.
 * - **Normals, tangents** (octahedral, Cigolle et al. 2014), **the lightmap UV** (unorm16 × 2) and **colours** (unorm8 × 4)
 *   were already one word each in version 1 and are copied as they are; an absent stream takes no word at all.
 *
 * Per vertex that is 2 words plus one a stream: 20 bytes with normals, tangents and UVs, against version 1's 32 (36 with
 * colours), and a header of `QUANTIZED.HEADER_WORDS` words a cluster. Page order, groups, clusters, the BVH and the page
 * dependencies don't change; only the page table's byte ranges and each cluster's offsets do.
 */
import { CLUSTER_STREAM, CLUSTER_VERTEX, QUANTIZED, quantizedStride, type ClusterMesh, type ClusterMeshClusters, type ClusterPages } from "./types";

/** Largest grid step a position axis holds. */
const POSITION_MAX = 2 ** QUANTIZED.POSITION_BITS - 1;
/** Largest step a UV component holds. */
const UV_MAX = 65535;

/** `x` as the nearest f32 not below it (so a range divided by it fits its steps). */
function f32AtLeast(x: number): number {
  const f = Math.fround(x);
  if (f >= x) return f;
  const bits = new Float32Array([f]);
  const u = new Uint32Array(bits.buffer);
  u[0] += f > 0 ? 1 : -1;
  return bits[0];
}

/** The mesh's position grid: its origin (the box's lower corner, as f32) and step (as f32). */
function positionGrid(bounds: ArrayLike<number>): { origin: [number, number, number]; step: number } {
  const origin: [number, number, number] = [Math.fround(bounds[0]), Math.fround(bounds[1]), Math.fround(bounds[2])];
  let extent = 0;
  for (let a = 0; a < 3; a++) extent = Math.max(extent, bounds[a + 3] - origin[a]);
  return { origin, step: extent > 0 ? f32AtLeast(extent / POSITION_MAX) : 1 };
}

const quantize = (x: number, origin: number, step: number, max: number): number => (step > 0 ? Math.min(max, Math.max(0, Math.round((x - origin) / step))) : 0);

/**
 * `mesh` with its pages in version 2. `mesh` holds version-1 pages, as the page split leaves them and a version-1 file
 * stores them (`pageBytes` must be non-null). Copies; `mesh` is untouched.
 */
export function quantizeClusterMesh(mesh: ClusterMesh): ClusterMesh {
  const bytes = mesh.pageBytes;
  if (!bytes) throw new Error("quantizeClusterMesh: the mesh's pages aren't in memory");
  const src = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const c = mesh.clusters, p = mesh.pages, g = mesh.groups;
  const streams = mesh.streams & 31;
  const colors = (streams & CLUSTER_STREAM.COLOR) !== 0;
  const stride = quantizedStride(streams);
  const grid = positionGrid(mesh.bounds);

  // Version 2's page lengths and each cluster's offsets.
  const byteOffset = new Uint32Array(p.count);
  const byteLength = new Uint32Array(p.count);
  const vertexOffset = new Uint32Array(c.count);
  const indexOffset = new Uint32Array(c.count);
  let total = 0;
  for (let page = 0; page < p.count; page++) {
    const first = g.firstCluster[p.firstGroup[page]];
    const lastGroup = p.firstGroup[page] + p.groupCount[page] - 1;
    const end = g.firstCluster[lastGroup] + g.clusterCount[lastGroup];
    let words = 0;
    for (let k = first; k < end; k++) {
      vertexOffset[k] = words;
      words += QUANTIZED.HEADER_WORDS + c.vertexCount[k] * stride;
    }
    let index = words * 4;
    for (let k = first; k < end; k++) {
      indexOffset[k] = index;
      index += c.triangleCount[k] * 3;
    }
    byteOffset[page] = total;
    byteLength[page] = (index + 3) & ~3;
    total += byteLength[page];
  }

  const out = new Uint8Array(total);
  const dst = new DataView(out.buffer);
  for (let page = 0; page < p.count; page++) {
    const v1 = p.byteOffset[page];
    const v1Colors = v1 + p.vertices[page] * CLUSTER_VERTEX.BYTES;
    const v1Indices = v1Colors + (colors ? p.vertices[page] * 4 : 0);
    const base = byteOffset[page];
    const first = g.firstCluster[p.firstGroup[page]];
    const lastGroup = p.firstGroup[page] + p.groupCount[page] - 1;
    const end = g.firstCluster[lastGroup] + g.clusterCount[lastGroup];
    for (let k = first; k < end; k++) {
      const n = c.vertexCount[k];
      const from = c.vertexOffset[k]; // version 1: in vertices
      // The cluster's UV range (0 without UVs).
      let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1v = -Infinity;
      if (streams & CLUSTER_STREAM.UV) {
        for (let i = 0; i < n; i++) {
          const at = v1 + (from + i) * CLUSTER_VERTEX.BYTES + CLUSTER_VERTEX.UV * 4;
          const u = src.getFloat32(at, true), v = src.getFloat32(at + 4, true);
          u0 = Math.min(u0, u);
          v0 = Math.min(v0, v);
          u1 = Math.max(u1, u);
          v1v = Math.max(v1v, v);
        }
      } else u0 = v0 = u1 = v1v = 0;
      const uOrigin = Math.fround(u0), vOrigin = Math.fround(v0);
      const uStep = u1 > uOrigin ? f32AtLeast((u1 - uOrigin) / UV_MAX) : 0;
      const vStep = v1v > vOrigin ? f32AtLeast((v1v - vOrigin) / UV_MAX) : 0;

      const h = base + vertexOffset[k] * 4;
      dst.setUint32(h + QUANTIZED.STREAMS * 4, streams, true);
      for (let a = 0; a < 3; a++) dst.setFloat32(h + (QUANTIZED.ORIGIN + a) * 4, grid.origin[a], true);
      dst.setFloat32(h + QUANTIZED.STEP * 4, grid.step, true);
      dst.setFloat32(h + QUANTIZED.UV_ORIGIN * 4, uOrigin, true);
      dst.setFloat32(h + (QUANTIZED.UV_ORIGIN + 1) * 4, vOrigin, true);
      dst.setFloat32(h + QUANTIZED.UV_STEP * 4, uStep, true);
      dst.setFloat32(h + (QUANTIZED.UV_STEP + 1) * 4, vStep, true);

      for (let i = 0; i < n; i++) {
        const s = v1 + (from + i) * CLUSTER_VERTEX.BYTES;
        const r = h + (QUANTIZED.HEADER_WORDS + i * stride) * 4;
        const x = quantize(src.getFloat32(s, true), grid.origin[0], grid.step, POSITION_MAX);
        const y = quantize(src.getFloat32(s + 4, true), grid.origin[1], grid.step, POSITION_MAX);
        const z = quantize(src.getFloat32(s + 8, true), grid.origin[2], grid.step, POSITION_MAX);
        dst.setUint32(r, (x | ((y & 0x7ff) << 21)) >>> 0, true);
        dst.setUint32(r + 4, ((y >>> 11) | (z << 10)) >>> 0, true);
        let w = r + QUANTIZED.POSITION_WORDS * 4;
        if (streams & CLUSTER_STREAM.NORMAL) {
          dst.setUint32(w, src.getUint32(s + CLUSTER_VERTEX.NORMAL * 4, true), true);
          w += 4;
        }
        if (streams & CLUSTER_STREAM.TANGENT) {
          dst.setUint32(w, src.getUint32(s + CLUSTER_VERTEX.TANGENT * 4, true), true);
          w += 4;
        }
        if (streams & CLUSTER_STREAM.UV) {
          const qu = quantize(src.getFloat32(s + CLUSTER_VERTEX.UV * 4, true), uOrigin, uStep, UV_MAX);
          const qv = quantize(src.getFloat32(s + CLUSTER_VERTEX.UV * 4 + 4, true), vOrigin, vStep, UV_MAX);
          dst.setUint32(w, (qu | (qv << 16)) >>> 0, true);
          w += 4;
        }
        if (streams & CLUSTER_STREAM.LIGHTMAP_UV) {
          dst.setUint32(w, src.getUint32(s + CLUSTER_VERTEX.LIGHTMAP_UV * 4, true), true);
          w += 4;
        }
        if (colors) dst.setUint32(w, src.getUint32(v1Colors + (from + i) * 4, true), true);
      }
      out.set(bytes.subarray(v1Indices + c.indexOffset[k], v1Indices + c.indexOffset[k] + c.triangleCount[k] * 3), base + indexOffset[k]);
    }
  }

  const clusters: ClusterMeshClusters = { ...c, vertexOffset, indexOffset };
  const pages: ClusterPages = { ...p, byteOffset, byteLength };
  return { ...mesh, clusters, pages, pageBytes: out };
}
