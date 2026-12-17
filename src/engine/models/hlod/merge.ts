/**
 * The HLOD `merged` builder (ADR 0786 §2.2, T11): one HLOD cell's static meshes, placed in cell space by their
 * matrices, merged into one mesh per material and simplified with meshoptimizer to the layer's `error` in metres
 * (absolute error, like Unreal's merged HLOD layers; no Unreal source used). Surfaces sharing a material across meshes
 * become one draw. Streams kept: positions, normals (transformed by the inverse transpose and renormalised), the first
 * UV set, and colours when every merged source had them; tangents, second UVs, skins and morphs are dropped (the proxy
 * is static and far). Mirrored matrices flip their triangles' winding so faces stay front-facing.
 *
 * Runs in the editor's import worker (`workerGenerator.ts`, an `hlod` request). Pure; renderer-free. Internal: not
 * public API.
 */
import { MeshoptSimplifier, type SimplifierFlags } from "meshoptimizer/simplifier";
import { remapIndices, remapStreams, UNUSED, vertexCount, weldRemap, type VertexStreams } from "../lod/streams";
import type { HlodBuildRequest, HlodProxy, HlodProxyMesh, HlodSourceMesh } from "./types";

/** The simplification target when a `merged` layer gives none, metres (to tune against S3). */
export const HLOD_DEFAULT_ERROR = 0.5;

/** Attribute weights while simplifying (the LOD pipeline's: normals 1, UVs and colours 0.5). */
const WEIGHT = { normal: 1, uv: 0.5, color: 0.5 } as const;

/** One surface to merge: a source mesh's index range under one material. */
export interface HlodPart { readonly mesh: HlodSourceMesh; readonly start: number; readonly count: number }

/** Build a `merged` proxy for `request` (see the module comment). */
export async function buildMergedProxy(request: HlodBuildRequest): Promise<HlodProxy> {
  if (request.layer.builder !== "merged") throw new Error(`HLOD: layer "${request.layer.name}" is ${request.layer.builder}, not merged`);
  await MeshoptSimplifier.ready;
  const error = request.layer.error ?? HLOD_DEFAULT_ERROR;
  const byMaterial = new Map<string, HlodPart[]>();
  let sourceTriangles = 0;
  for (const mesh of request.meshes) {
    if (mesh.matrix.length !== 16) throw new Error("HLOD: a source mesh's matrix must be 16 numbers");
    const groups = mesh.groups.length ? mesh.groups : [{ start: 0, count: mesh.indices.length - (mesh.indices.length % 3), materialIndex: 0 }];
    for (const g of groups) {
      const count = g.count - (g.count % 3);
      if (count <= 0) continue;
      const material = mesh.materials[g.materialIndex] ?? "";
      let list = byMaterial.get(material);
      if (!list) byMaterial.set(material, (list = []));
      list.push({ mesh, start: g.start, count });
      sourceTriangles += count / 3;
    }
  }
  const meshes: HlodProxyMesh[] = [];
  const bounds: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const material of [...byMaterial.keys()].sort()) {
    const merged = mergeParts(byMaterial.get(material)!);
    const simplified = simplify(merged.streams, merged.indices, error);
    if (simplified.indices.length === 0) continue;
    meshes.push({ material, ...simplified });
    triangles += simplified.indices.length / 3;
    const p = simplified.streams.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < bounds[k]) bounds[k] = p[i + k];
        if (p[i + k] > bounds[k + 3]) bounds[k + 3] = p[i + k];
      }
    }
  }
  if (meshes.length === 0) bounds.fill(0);
  return { cell: request.cell, layer: request.layer.name, origin: request.origin, meshes, sourceTriangles, triangles, bounds };
}

/** Every part's used vertices, transformed into cell space, and its triangles, in one mesh (the `approximate` builder's too). */
export function mergeParts(parts: readonly HlodPart[]): { streams: VertexStreams; indices: Uint32Array } {
  const withNormals = parts.every((p) => p.mesh.streams.normals);
  const withUvs = parts.every((p) => p.mesh.streams.uvs);
  const withColors = parts.every((p) => p.mesh.streams.colors);
  // Count each part's distinct vertices to size the arrays once.
  const locals = parts.map((p) => {
    const n = vertexCount(p.mesh.streams);
    const local = new Uint32Array(n).fill(UNUSED);
    let used = 0;
    for (let i = p.start; i < p.start + p.count; i++) {
      const v = p.mesh.indices[i];
      if (v >= n) throw new Error("HLOD: an index is past the mesh's vertices");
      if (local[v] === UNUSED) local[v] = used++;
    }
    return { local, used };
  });
  const total = locals.reduce((n, l) => n + l.used, 0);
  const positions = new Float32Array(total * 3);
  const normals = withNormals ? new Float32Array(total * 3) : null;
  const uvs = withUvs ? new Float32Array(total * 2) : null;
  const colors = withColors ? new Float32Array(total * 4) : null;
  const indices = new Uint32Array(parts.reduce((n, p) => n + p.count, 0));
  let base = 0;
  let at = 0;
  parts.forEach((part, pi) => {
    const { local, used } = locals[pi];
    const s = part.mesh.streams;
    const m = part.mesh.matrix;
    const normal = normalMatrix(m);
    const mirrored = normal.det < 0;
    for (let v = 0; v < local.length; v++) {
      const o = local[v];
      if (o === UNUSED) continue;
      const d = base + o;
      const x = s.positions[v * 3], y = s.positions[v * 3 + 1], z = s.positions[v * 3 + 2];
      positions[d * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
      positions[d * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      positions[d * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (normals && s.normals) {
        const nx = s.normals[v * 3], ny = s.normals[v * 3 + 1], nz = s.normals[v * 3 + 2];
        const n = normal.m;
        const tx = n[0] * nx + n[3] * ny + n[6] * nz, ty = n[1] * nx + n[4] * ny + n[7] * nz, tz = n[2] * nx + n[5] * ny + n[8] * nz;
        const len = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
        normals[d * 3] = tx / len; normals[d * 3 + 1] = ty / len; normals[d * 3 + 2] = tz / len;
      }
      if (uvs && s.uvs) { uvs[d * 2] = s.uvs[v * 2]; uvs[d * 2 + 1] = s.uvs[v * 2 + 1]; }
      if (colors && s.colors) for (let k = 0; k < 4; k++) colors[d * 4 + k] = s.colors[v * 4 + k];
    }
    for (let i = part.start; i < part.start + part.count; i += 3) {
      const a = base + local[part.mesh.indices[i]], b = base + local[part.mesh.indices[i + 1]], c = base + local[part.mesh.indices[i + 2]];
      indices[at++] = a;
      indices[at++] = mirrored ? c : b;
      indices[at++] = mirrored ? b : c;
    }
    base += used;
  });
  const streams: VertexStreams = { positions, normals, uvs, uvs2: null, colors, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
  return { streams, indices };
}

/** The inverse transpose of a column-major 4 × 4's upper 3 × 3 (column-major 3 × 3, up to a positive scale) and its determinant. */
function normalMatrix(m: Float64Array): { m: Float64Array; det: number } {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  // Cofactors of the column-major matrix [[a d g], [b e h], [c f i]]; laid out as the inverse transpose's columns.
  const out = new Float64Array([e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d]);
  const det = a * out[0] + d * out[3] + g * out[6];
  // The cofactor matrix is det × the inverse transpose: undo det's sign, so a mirror doesn't turn normals inside out.
  if (det < 0) for (let k = 0; k < 9; k++) out[k] = -out[k];
  return { m: out, det };
}

/** Weld the merged mesh, simplify it to `error` metres, and keep only the vertices the result uses (`MeshoptSimplifier.ready` first). */
export function simplify(source: VertexStreams, sourceIndices: Uint32Array, error: number): { streams: VertexStreams; indices: Uint32Array } {
  const welded = weldRemap(source);
  const streams = remapStreams(source, welded.remap, welded.unique);
  const indices = remapIndices(sourceIndices, welded.remap);
  const parts: { array: Float32Array; size: number; weight: number }[] = [];
  if (streams.normals) parts.push({ array: streams.normals, size: 3, weight: WEIGHT.normal });
  if (streams.uvs) parts.push({ array: streams.uvs, size: 2, weight: WEIGHT.uv });
  if (streams.colors) parts.push({ array: streams.colors, size: 4, weight: WEIGHT.color });
  const stride = parts.reduce((n, p) => n + p.size, 0);
  const count = welded.unique;
  const attr = new Float32Array(count * stride);
  let offset = 0;
  for (const p of parts) {
    for (let v = 0; v < count; v++) for (let k = 0; k < p.size; k++) attr[v * stride + offset + k] = p.array[v * p.size + k];
    offset += p.size;
  }
  const weights = parts.flatMap((p) => Array<number>(p.size).fill(p.weight));
  const flags: SimplifierFlags[] = ["ErrorAbsolute"];
  const [out] = error > 0 && indices.length > 3
    ? MeshoptSimplifier.simplifyWithAttributes(indices, streams.positions, 3, attr, stride, weights, null, 0, error, flags)
    : [indices];
  // Compact: the vertices the result uses, in first-use order.
  const fetch = new Uint32Array(count).fill(UNUSED);
  let next = 0;
  for (let k = 0; k < out.length; k++) if (fetch[out[k]] === UNUSED) fetch[out[k]] = next++;
  return { streams: remapStreams(streams, fetch, next), indices: remapIndices(out, fetch) };
}
