// ADR 0781 §4 step 6: the pulled vertex's decoding, run as JavaScript from the same KSL the GPU compiles
// (`VERTEX_DECODE.js()`), over pages `models/clusters/pages.ts` encodes and placed in a pool as `tables.ts` addresses them.
// The buffer reads are mirrored here, step for step with `clusterPull`'s WGSL.
import { describe, expect, it } from "vitest";
import { packClusterPages } from "../../models/clusters/pages";
import { CLUSTER_NONE, CLUSTER_STREAM, type ClusterDag, type PackedClusterPages } from "../../models/clusters/types";
import { CLUSTER_PACKED, CLUSTER_DRAW_VERTICES, NONE, VERTEX, clusterWgsl } from "./layout";
import { CLUSTER_DRAW_BINDINGS, VERTEX_DECODE, clusterPullWgsl } from "./vertexPull";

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

/** Unit vectors, the octahedron's corners and folds among them (z < 0 is the folded half). */
function unit(r: () => number, i: number): number[] {
  const special = [
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0.5, -0.5, -Math.SQRT1_2],
    [-0.6, 0, -0.8],
  ];
  if (i < special.length) return special[i];
  for (;;) {
    const v = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1];
    const l = Math.hypot(...v);
    if (l > 0.1 && l <= 1) return v.map((x) => x / l);
  }
}

/** A one-group DAG of clusters with `triangles[i]` triangles each, every stream present (colours when `colors`). */
function dag(triangles: readonly number[], colors: boolean): ClusterDag {
  const r = rng(7);
  const vertsOf = (t: number) => Math.min(255, t + 2);
  const vertexCount = triangles.reduce((n, t) => n + vertsOf(t), 0);
  const positions = new Float32Array(vertexCount * 3).map(() => r() * 20 - 10);
  const normals = new Float32Array(vertexCount * 3);
  const tangents = new Float32Array(vertexCount * 4);
  const uvs = new Float32Array(vertexCount * 2).map(() => r() * 8 - 4);
  const uvs2 = new Float32Array(vertexCount * 2).map((_, i) => (i % 9 === 0 ? 1 : i % 11 === 0 ? 0 : r()));
  const rgba = new Float32Array(vertexCount * 4).map(() => r());
  for (let v = 0; v < vertexCount; v++) {
    normals.set(unit(r, v), v * 3);
    tangents.set(unit(r, (v + 3) % 11), v * 4);
    tangents[v * 4 + 3] = v % 2 ? -1 : 1;
  }
  const n = triangles.length;
  const vertexStart = new Uint32Array(n + 1);
  const triangleStart = new Uint32Array(n + 1);
  const total = triangles.reduce((a, b) => a + b, 0);
  const tri = new Uint8Array(total * 3);
  for (let c = 0, v = 0, t = 0; c < n; c++) {
    vertexStart[c] = v;
    triangleStart[c] = t;
    const verts = vertsOf(triangles[c]);
    for (let i = 0; i < triangles[c]; i++, t++) for (let k = 0; k < 3; k++) tri[t * 3 + k] = Math.floor(r() * verts);
    v += verts;
    vertexStart[c + 1] = v;
    triangleStart[c + 1] = t;
  }
  return {
    bounds: [-10, -10, -10, 10, 10, 10],
    surfaces: 1,
    levels: 1,
    sourceTriangles: total,
    streams: CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.UV | CLUSTER_STREAM.LIGHTMAP_UV | (colors ? CLUSTER_STREAM.COLOR : 0),
    vertexStreams: { positions, normals, tangents, uvs, uvs2, colors: colors ? rgba : null, joints: null, weights: null, influences: 0, morphs: [] },
    clusters: {
      count: n,
      boxes: new Float32Array(n * 6),
      spheres: new Float32Array(n * 4),
      errors: new Float32Array(n),
      refined: new Uint32Array(n).fill(CLUSTER_NONE),
      group: new Uint32Array(n),
      surface: new Uint16Array(n),
      vertexStart,
      vertices: Uint32Array.from({ length: vertexCount }, (_, i) => i),
      triangleStart,
      triangles: tri,
    },
    groups: { count: 1, boxes: new Float32Array(6), spheres: new Float32Array(4), errors: new Float32Array(1), firstCluster: new Uint32Array(1), clusterCount: Uint8Array.of(n), depth: new Uint8Array(1) },
  };
}

/** The pool with `packed`'s one page at word `base`, and the cluster records' `PACKED`, `VERTEX`, `INDEX`, `COLOR` as `tables.ts` writes them. */
function place(packed: PackedClusterPages, base: number, colors: boolean) {
  const bytes = packed.pageBytes;
  const pool = new Uint32Array(base + bytes.byteLength / 4 + 4).fill(0xdeadbeef);
  pool.set(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), base);
  const vertices = packed.pages.vertices[0];
  const c = packed.clusters;
  const records = Array.from({ length: c.count }, (_, i) => ({
    packed: c.triangleCount[i] & CLUSTER_PACKED.TRIANGLES_MASK,
    vertex: base + c.vertexOffset[i] * 8,
    color: colors ? base + vertices * 8 + c.vertexOffset[i] : NONE,
    index: (base + vertices * (8 + (colors ? 1 : 0))) * 4 + c.indexOffset[i],
  }));
  return { pool, floats: new Float32Array(pool.buffer), records };
}

const decode = VERTEX_DECODE.js();
const fn = <T extends unknown[], R>(name: string) => decode.fn(name) as unknown as (...args: T) => R;
const cornerDrawn = fn<[number, number], boolean>("clusterCornerDrawn");
const indexByte = fn<[number, number], number>("clusterIndexByte");
const vertexWord = fn<[number, number], number>("clusterVertexWord");
const octahedral = fn<[number], number[]>("clusterOctahedral");
const tangentSign = fn<[number], number>("clusterTangentSign");
const unorm16x2 = fn<[number], number[]>("clusterUnorm16x2");
const unorm8x4 = fn<[number], number[]>("clusterUnorm8x4");

/** `clusterPull` in JavaScript: the same reads, in the same order, through the decoding's JavaScript twin. */
function pull(pool: Uint32Array, floats: Float32Array, cluster: { packed: number; vertex: number; index: number; color: number }, corner: number) {
  if (!cornerDrawn(cluster.packed, corner)) return null;
  const byte = cluster.index + corner;
  const local = indexByte(pool[byte >> 2], byte);
  const v = vertexWord(cluster.vertex, local);
  const p = v + VERTEX.POSITION;
  const tangent = pool[v + VERTEX.TANGENT];
  return {
    local,
    position: [floats[p], floats[p + 1], floats[p + 2]],
    normal: octahedral(pool[v + VERTEX.NORMAL]),
    uv: [floats[v + VERTEX.UV], floats[v + VERTEX.UV + 1]],
    tangent: [...octahedral(tangent), tangentSign(tangent)],
    lightmapUv: unorm16x2(pool[v + VERTEX.LIGHTMAP_UV]),
    color: cluster.color !== NONE ? unorm8x4(pool[cluster.color + local]) : [1, 1, 1, 1],
  };
}

const close = (actual: readonly number[], expected: ArrayLike<number>, within: number) => {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(within);
};

describe("pulled vertex inputs (ADR 0781 §4 step 6)", () => {
  for (const colors of [true, false]) {
    it(`decodes every corner of every cluster as the page encoder wrote it${colors ? ", with colours" : ""}`, () => {
      const source = dag([128, 5, 42], colors);
      const packed = packClusterPages(source);
      const { pool, floats, records } = place(packed, 5, colors);
      const s = source.vertexStreams;
      let corners = 0;
      for (let k = 0; k < records.length; k++) {
        const o = k; // one group: the page keeps the clusters' order
        const triangles = packed.clusters.triangleCount[k];
        for (let corner = 0; corner < CLUSTER_DRAW_VERTICES; corner++) {
          const got = pull(pool, floats, records[k], corner);
          if (corner >= triangles * 3) {
            expect(got).toBeNull(); // a NaN position in the WGSL
            continue;
          }
          corners++;
          expect(got).not.toBeNull();
          const local = source.clusters.triangles[source.clusters.triangleStart[o] * 3 + corner];
          expect(got!.local).toBe(local);
          const v = source.clusters.vertices[source.clusters.vertexStart[o] + local];
          close(got!.position, s.positions.subarray(v * 3, v * 3 + 3), 0);
          close(got!.uv, s.uvs!.subarray(v * 2, v * 2 + 2), 0);
          // Octahedral snorm16: within a few steps of 1/32767 (the y half rounded to the sign's parity for tangents).
          close(got!.normal, s.normals!.subarray(v * 3, v * 3 + 3), 2e-4);
          close(got!.tangent.slice(0, 3), s.tangents!.subarray(v * 4, v * 4 + 3), 3e-4);
          expect(got!.tangent[3]).toBe(s.tangents![v * 4 + 3]);
          close(got!.lightmapUv, s.uvs2!.subarray(v * 2, v * 2 + 2), 0.5 / 65535 + 1e-9);
          close(got!.color, colors ? s.colors!.subarray(v * 4, v * 4 + 4) : [1, 1, 1, 1], 0.5 / 255 + 1e-9);
        }
      }
      expect(corners).toBe((128 + 5 + 42) * 3);
    });
  }

  it("decodes a zero word (an absent stream) as +z and UV (0, 0)", () => {
    close(octahedral(0), [0, 0, 1], 0);
    expect(tangentSign(0)).toBe(1);
    close(unorm16x2(0), [0, 0], 0);
  });

  it("reads index bytes little-endian at any alignment", () => {
    const word = 0x44332211;
    expect([0, 1, 2, 3, 4, 7].map((b) => indexByte(word, b))).toEqual([0x11, 0x22, 0x33, 0x44, 0x11, 0x44]);
  });
});

describe("the pull's WGSL", () => {
  const wgsl = clusterPullWgsl(3);

  it("starts from the records' prelude and declares the bindings read-only in the group asked for", () => {
    expect(wgsl.startsWith(clusterWgsl())).toBe(true);
    for (const b of CLUSTER_DRAW_BINDINGS) expect(wgsl).toContain(`@group(3) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    expect(clusterPullWgsl(0)).toContain("@group(0) @binding(3) var<storage, read> clusterVisible");
  });

  it("is the decoding's KSL in WGSL, called by clusterPull with the record's word constants", () => {
    expect(wgsl).toContain(VERTEX_DECODE.text("wgsl"));
    for (const field of ["POSITION", "NORMAL", "UV", "TANGENT", "LIGHTMAP_UV"]) expect(wgsl).toContain(`v + CLUSTER_VERTEX_${field}`);
    expect(wgsl).toMatch(/fn clusterPull\(vertexIndex: u32, instanceIndex: u32\)/);
    expect(wgsl).toContain(`bitcast<f32>(0x7fc00000u | (cluster.packed & 0u))`); // the NaN, from a value read at run time
  });
});
