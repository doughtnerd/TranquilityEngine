/**
 * Version 2's vertex compression (ADR 0781 §2, wave 4): `quantizeClusterMesh` over the page split's version-1 pages,
 * read back by the layout `types.ts`'s `QUANTIZED` states (decoded here from that statement, apart from the code): every
 * stream within its stated bound, shared vertices on one grid point (no cracks), indices and the one-word streams
 * unchanged, every combination of streams, and the size against version 1 on a mesh the real builder made.
 */
import { describe, expect, it } from "vitest";
import type { LodSource } from "../lod/generate";
import { buildClusterDag } from "./build";
import { buildClusterHierarchy } from "./hierarchy";
import { packClusterPages } from "./pages";
import { quantizeClusterMesh } from "./quantize";
import { CLUSTER_NONE, CLUSTER_STREAM, CLUSTER_VERTEX, QUANTIZED, quantizedStride, type ClusterDag, type ClusterMesh } from "./types";

/** A seeded PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A DAG of two groups (two levels) whose clusters share vertices: cluster `c` uses source vertices `c × 20 … c × 20 + 39`,
 * so neighbours share 20. Positions over a 37 m box off the origin, tiling UVs over −4…12.
 */
function dag(streams: number): ClusterDag {
  const r = rng(11 + streams);
  const clusters = 6, perCluster = 40, triangles = 30;
  const vertexCount = clusters * 20 + 20;
  const positions = new Float32Array(vertexCount * 3).map((_, i) => [5, -3, 100][i % 3]! + r() * [37, 12, 20][i % 3]!);
  const unit = (): number[] => {
    for (;;) {
      const v = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1];
      const l = Math.hypot(...v);
      if (l > 0.1 && l <= 1) return v.map((x) => x / l);
    }
  };
  const normals = new Float32Array(vertexCount * 3);
  const tangents = new Float32Array(vertexCount * 4);
  for (let v = 0; v < vertexCount; v++) {
    normals.set(unit(), v * 3);
    tangents.set([...unit(), v % 3 ? 1 : -1], v * 4);
  }
  const uvs = new Float32Array(vertexCount * 2).map(() => r() * 16 - 4);
  const uvs2 = new Float32Array(vertexCount * 2).map(() => r());
  const colors = new Float32Array(vertexCount * 4).map(() => r());
  const vertexStart = Uint32Array.from({ length: clusters + 1 }, (_, c) => c * perCluster);
  const triangleStart = Uint32Array.from({ length: clusters + 1 }, (_, c) => c * triangles);
  const vertices = new Uint32Array(clusters * perCluster);
  for (let c = 0; c < clusters; c++) for (let i = 0; i < perCluster; i++) vertices[c * perCluster + i] = c * 20 + i;
  const tri = new Uint8Array(clusters * triangles * 3).map(() => Math.floor(r() * perCluster));
  const has = (bit: number) => (streams & bit) !== 0;
  return {
    bounds: [5, -3, 100, 42, 9, 120],
    surfaces: 1,
    levels: 2,
    sourceTriangles: clusters * triangles,
    streams,
    vertexStreams: {
      positions,
      normals: has(CLUSTER_STREAM.NORMAL) ? normals : null,
      tangents: has(CLUSTER_STREAM.TANGENT) ? tangents : null,
      uvs: has(CLUSTER_STREAM.UV) ? uvs : null,
      uvs2: has(CLUSTER_STREAM.LIGHTMAP_UV) ? uvs2 : null,
      colors: has(CLUSTER_STREAM.COLOR) ? colors : null,
      joints: null,
      weights: null,
      influences: 0,
      morphs: [],
    },
    clusters: {
      count: clusters,
      boxes: new Float32Array(clusters * 6),
      spheres: new Float32Array(clusters * 4),
      errors: new Float32Array(clusters),
      refined: Uint32Array.from({ length: clusters }, (_, c) => (c < 4 ? CLUSTER_NONE : 0)),
      group: Uint32Array.from({ length: clusters }, (_, c) => (c < 4 ? 0 : 1)),
      surface: new Uint16Array(clusters),
      vertexStart,
      vertices,
      triangleStart,
      triangles: tri,
    },
    groups: { count: 2, boxes: new Float32Array(12), spheres: Float32Array.of(0, 0, 0, 1, 50, 0, 0, 1), errors: new Float32Array(2), firstCluster: Uint32Array.of(0, 4), clusterCount: Uint8Array.of(4, 2), depth: Uint8Array.of(0, 1) },
  };
}

/** The page split's version-1 mesh of `d`. */
function version1(d: ClusterDag): ClusterMesh {
  const packed = packClusterPages(d);
  return { bounds: d.bounds, surfaces: d.surfaces, levels: d.levels, sourceTriangles: d.sourceTriangles, streams: d.streams, clusters: packed.clusters, groups: packed.groups, bvh: buildClusterHierarchy(packed.groups), pages: packed.pages, pageBytes: packed.pageBytes };
}

/** Vertex `i` of cluster `k` of a version-2 mesh, decoded as `QUANTIZED` states it. */
function decode2(m: ClusterMesh, k: number, i: number) {
  const view = new DataView(m.pageBytes!.buffer, m.pageBytes!.byteOffset, m.pageBytes!.byteLength);
  const page = m.groups.page[m.clusters.group[k]];
  const h = m.pages.byteOffset[page] + m.clusters.vertexOffset[k] * 4;
  const word = (w: number) => view.getUint32(h + w * 4, true);
  const float = (w: number) => view.getFloat32(h + w * 4, true);
  const streams = word(QUANTIZED.STREAMS);
  const stride = quantizedStride(streams);
  const r = QUANTIZED.HEADER_WORDS + i * stride;
  const w0 = word(r), w1 = word(r + 1);
  const q = [w0 & 0x1fffff, (w0 >>> 21) | ((w1 & 0x3ff) << 11), (w1 >>> 10) & 0x1fffff];
  const step = float(QUANTIZED.STEP);
  const f = Math.fround;
  const position = q.map((qa, a) => f(float(QUANTIZED.ORIGIN + a) + f(qa * step)));
  let at = r + 2;
  const next = (bit: number): number | null => (streams & bit ? word(at++) : null);
  const normal = next(CLUSTER_STREAM.NORMAL);
  const tangent = next(CLUSTER_STREAM.TANGENT);
  const uvWord = next(CLUSTER_STREAM.UV);
  const uv = uvWord === null ? null : [float(QUANTIZED.UV_ORIGIN) + (uvWord & 0xffff) * float(QUANTIZED.UV_STEP), float(QUANTIZED.UV_ORIGIN + 1) + (uvWord >>> 16) * float(QUANTIZED.UV_STEP + 1)];
  const lightmapUv = next(CLUSTER_STREAM.LIGHTMAP_UV);
  const color = next(CLUSTER_STREAM.COLOR);
  return { streams, step, uvStep: [float(QUANTIZED.UV_STEP), float(QUANTIZED.UV_STEP + 1)], position, positionWords: [w0, w1], normal, tangent, uv, lightmapUv, color };
}

/** Vertex `i` of cluster `k` of a version-1 mesh, as `CLUSTER_VERTEX` states it. */
function decode1(m: ClusterMesh, k: number, i: number) {
  const view = new DataView(m.pageBytes!.buffer, m.pageBytes!.byteOffset, m.pageBytes!.byteLength);
  const page = m.groups.page[m.clusters.group[k]];
  const at = m.pages.byteOffset[page] + (m.clusters.vertexOffset[k] + i) * CLUSTER_VERTEX.BYTES;
  const colors = m.pages.byteOffset[page] + m.pages.vertices[page] * CLUSTER_VERTEX.BYTES;
  return {
    position: [0, 1, 2].map((a) => view.getFloat32(at + a * 4, true)),
    normal: view.getUint32(at + CLUSTER_VERTEX.NORMAL * 4, true),
    tangent: view.getUint32(at + CLUSTER_VERTEX.TANGENT * 4, true),
    uv: [view.getFloat32(at + CLUSTER_VERTEX.UV * 4, true), view.getFloat32(at + CLUSTER_VERTEX.UV * 4 + 4, true)],
    lightmapUv: view.getUint32(at + CLUSTER_VERTEX.LIGHTMAP_UV * 4, true),
    color: m.streams & CLUSTER_STREAM.COLOR ? view.getUint32(colors + (m.clusters.vertexOffset[k] + i) * 4, true) : 0,
  };
}

/** Cluster `k`'s index bytes, version 1 or 2. */
function indices(m: ClusterMesh, k: number, version: 1 | 2): number[] {
  const page = m.groups.page[m.clusters.group[k]];
  let at = m.pages.byteOffset[page] + m.clusters.indexOffset[k];
  if (version === 1) at += m.pages.vertices[page] * (CLUSTER_VERTEX.BYTES + (m.streams & CLUSTER_STREAM.COLOR ? 4 : 0));
  return [...m.pageBytes!.subarray(at, at + m.clusters.triangleCount[k] * 3)];
}

const ALL = CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.UV | CLUSTER_STREAM.LIGHTMAP_UV | CLUSTER_STREAM.COLOR;
const COMBINATIONS = [0, CLUSTER_STREAM.NORMAL, CLUSTER_STREAM.TANGENT, CLUSTER_STREAM.UV, CLUSTER_STREAM.LIGHTMAP_UV, CLUSTER_STREAM.COLOR, CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.UV, ALL];

describe("version 2's vertex compression (ADR 0781 §2)", () => {
  for (const streams of COMBINATIONS) {
    it(`keeps every stream within its bound and the rest unchanged (streams ${streams})`, () => {
      const v1 = version1(dag(streams));
      const v2 = quantizeClusterMesh(v1);
      // The mesh grid: the box's largest side (37 m) over 2^21 − 1 steps, about 18 µm.
      const step = decode2(v2, 0, 0).step;
      expect(step).toBeGreaterThanOrEqual(37 / (2 ** 21 - 1));
      expect(step).toBeLessThan(37.0001 / (2 ** 21 - 1));
      let checked = 0;
      for (let k = 0; k < v1.clusters.count; k++) {
        expect(indices(v2, k, 2), `cluster ${k}`).toEqual(indices(v1, k, 1));
        for (let i = 0; i < v1.clusters.vertexCount[k]; i++) {
          const a = decode1(v1, k, i), b = decode2(v2, k, i);
          expect(b.streams).toBe(streams);
          // Half a step, plus the f32 decode's rounding: half an ulp of the offset (at most the 37 m side) and of the sum.
          for (let x = 0; x < 3; x++) expect(Math.abs(b.position[x] - a.position[x])).toBeLessThanOrEqual(step / 2 + (37 + Math.abs(a.position[x])) * 2 ** -24);
          expect(b.normal).toBe(streams & CLUSTER_STREAM.NORMAL ? a.normal : null);
          expect(b.tangent).toBe(streams & CLUSTER_STREAM.TANGENT ? a.tangent : null);
          expect(b.lightmapUv).toBe(streams & CLUSTER_STREAM.LIGHTMAP_UV ? a.lightmapUv : null);
          expect(b.color).toBe(streams & CLUSTER_STREAM.COLOR ? a.color : null);
          if (streams & CLUSTER_STREAM.UV) {
            // The cluster's own range (−4…12 here) over 65535 steps: within half a step, about 0.00012.
            for (let x = 0; x < 2; x++) {
              expect(b.uvStep[x]).toBeLessThan(16.0001 / 65535);
              expect(Math.abs(b.uv![x] - a.uv[x])).toBeLessThanOrEqual(b.uvStep[x] / 2 + 16 * 2 ** -23);
            }
          } else expect(b.uv).toBeNull();
          checked++;
        }
      }
      expect(checked).toBe(6 * 40);
      // Page order, groups, the BVH and the dependencies are the page split's.
      expect(v2.groups).toBe(v1.groups);
      expect(v2.bvh).toBe(v1.bvh);
      expect(v2.pages.dependencies).toBe(v1.pages.dependencies);
      for (let p = 0; p < v2.pages.count; p++) expect(v2.pages.byteLength[p] % 4).toBe(0);
    });
  }

  it("puts a vertex two clusters share on the same grid point in both, so the surface has no cracks", () => {
    const d = dag(ALL);
    const v2 = quantizeClusterMesh(version1(d));
    // Cluster c's vertices 20…39 are cluster c + 1's 0…19 (the page split keeps a group's clusters in order).
    let shared = 0;
    for (let k = 0; k + 1 < 4; k++) {
      for (let i = 0; i < 20; i++) {
        expect(decode2(v2, k, 20 + i).positionWords).toEqual(decode2(v2, k + 1, i).positionWords);
        shared++;
      }
    }
    expect(shared).toBe(60);
  });

  it("refuses a mesh whose pages aren't in memory", () => {
    expect(() => quantizeClusterMesh({ ...version1(dag(0)), pageBytes: null })).toThrow(/in memory/);
  });

  it("stores a mesh the builder made in about 60 % of version 1's bytes, 20 bytes a vertex for normals, tangents and UVs", async () => {
    // A 64 × 64 grid bent into a wave, with normals, tangents and UVs (the common case), through the real builder.
    const n = 64, side = n + 1, count = side * side;
    const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), tangents = new Float32Array(count * 4), uvs = new Float32Array(count * 2);
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        const v = z * side + x;
        positions.set([x / 4, Math.sin(x / 5) * Math.cos(z / 7), z / 4], v * 3);
        normals.set([0, 1, 0], v * 3);
        tangents.set([1, 0, 0, 1], v * 4);
        uvs.set([x / 8, z / 8], v * 2);
      }
    }
    const index: number[] = [];
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const a = z * side + x;
        index.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
      }
    }
    const source: LodSource = { streams: { positions, normals, tangents, uvs, uvs2: null, colors: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: new Uint32Array(index), groups: [] };
    const v1 = version1(await buildClusterDag(source, { maxError: 0, attributes: true, minTriangles: 0 }));
    const v2 = quantizeClusterMesh(v1);
    expect(v1.streams).toBe(CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.UV);
    expect(quantizedStride(v1.streams) * 4).toBe(20);
    const vertices = v1.pages.vertices.reduce((a, b) => a + b, 0);
    const before = v1.pageBytes!.byteLength, after = v2.pageBytes!.byteLength;
    const ratio = after / before;
    // Records 20 of 32 bytes, plus a 36-byte header a cluster, beside unchanged indices.
    expect(ratio).toBeLessThan(0.7);
    expect(ratio).toBeGreaterThan(0.55);
    expect((after - v1.clusters.count * QUANTIZED.HEADER_WORDS * 4) / vertices).toBeLessThan(before / vertices - 11);
  });
});
