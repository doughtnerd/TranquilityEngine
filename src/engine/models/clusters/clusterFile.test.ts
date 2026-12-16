import { describe, expect, it } from "vitest";
import { DEFAULT_CLUSTER_SETTINGS } from "../../scene/clusters/types";
import {
  CLUSTER_FILE_HEADER_BYTES,
  CLUSTER_FILE_VERSION,
  decodeClusterFile,
  decodeClusterResident,
  encodeClusterFile,
  isClusterFile,
  readClusterFileHeader,
  type ClusterFileContent,
} from "./clusterFile";
import { buildClusterHierarchy } from "./hierarchy";
import { packClusterPages } from "./pages";
import { quantizeClusterMesh } from "./quantize";
import { CLUSTER_NONE, CLUSTER_STREAM, BVH_EMPTY, BVH_LEAF, type ClusterMesh } from "./types";

/** A tiny mesh: 3 clusters, 2 groups, 1 BVH node, 2 pages; `seed` varies the numbers, `colors` the page bytes. */
function makeMesh(seed: number, colors: boolean): ClusterMesh {
  const pageA = 64 + (colors ? 8 : 0);
  const pageB = 36;
  const pageBytes = new Uint8Array(pageA + pageB);
  for (let i = 0; i < pageBytes.length; i++) pageBytes[i] = (i * 7 + seed) & 0xff;
  const f = (n: number, base: number): Float32Array => Float32Array.from({ length: n }, (_, i) => base + i * 0.25 + seed);
  return {
    bounds: [-1, -2, -3, 1 + seed, 2, 3],
    surfaces: 2,
    levels: 2,
    sourceTriangles: 300 + seed,
    streams: CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV | (colors ? CLUSTER_STREAM.COLOR : 0),
    clusters: {
      count: 3,
      boxes: f(18, 0.5),
      spheres: f(12, 1.5),
      errors: Float32Array.of(0, 0.125 + seed, 3.4028234663852886e38),
      refined: Uint32Array.of(CLUSTER_NONE, CLUSTER_NONE, 0),
      group: Uint32Array.of(0, 0, 1),
      surface: Uint16Array.of(0, 1, 65535),
      vertexOffset: Uint32Array.of(0, 3, 0),
      vertexCount: Uint8Array.of(3, 255, 4),
      indexOffset: Uint32Array.of(0, 3, 0),
      triangleCount: Uint8Array.of(1, 128, 2),
    },
    groups: {
      count: 2,
      boxes: f(12, 2),
      spheres: f(8, 3),
      errors: Float32Array.of(0.5, 3.4028234663852886e38),
      firstCluster: Uint32Array.of(0, 2),
      clusterCount: Uint8Array.of(2, 1),
      depth: Uint8Array.of(0, 1),
      page: Uint32Array.of(0, 1),
    },
    bvh: {
      count: 1,
      boxes: f(48, 4),
      spheres: f(32, 5),
      errors: f(8, 6),
      children: Uint32Array.of(BVH_LEAF | 0, BVH_LEAF | 1, BVH_EMPTY, BVH_EMPTY, BVH_EMPTY, BVH_EMPTY, BVH_EMPTY, BVH_EMPTY),
    },
    pages: {
      count: 2,
      byteOffset: Uint32Array.of(0, pageA),
      byteLength: Uint32Array.of(pageA, pageB),
      vertices: Uint32Array.of(258, 4),
      triangles: Uint32Array.of(129, 2),
      firstGroup: Uint32Array.of(0, 1),
      groupCount: Uint32Array.of(1, 1),
      level: Uint8Array.of(0, 1),
      dependencyStart: Uint32Array.of(0, 1, 1),
      dependencies: Uint32Array.of(1),
    },
    pageBytes,
  };
}

const content = (): ClusterFileContent => ({
  settings: DEFAULT_CLUSTER_SETTINGS,
  meshes: [
    { mesh: 0, key: "key-a", data: makeMesh(0, false) },
    { mesh: 3, key: "key-b", data: makeMesh(1, true) },
  ],
});

/** Tables as arrays of plain numbers, for comparing across array kinds. */
function plain(value: unknown): unknown {
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

/** The input mesh as decoding gives it back: the page offsets count from the file's page section. */
function expected(mesh: ClusterMesh, base: number): unknown {
  const pages = { ...mesh.pages, byteOffset: mesh.pages.byteOffset.map((o) => o + base) };
  return plain({ ...mesh, pages, pageBytes: null });
}

/** A version-1 mesh as the page split encodes it: one group of two clusters sharing vertices, normals, UVs and colours. */
function version1Mesh(): ClusterMesh {
  const vertices = 12;
  const positions = Float32Array.from({ length: vertices * 3 }, (_, i) => Math.sin(i) * 3);
  const normals = Float32Array.from({ length: vertices * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0));
  const uvs = Float32Array.from({ length: vertices * 2 }, (_, i) => i * 0.37 - 2);
  const colors = Float32Array.from({ length: vertices * 4 }, (_, i) => (i % 5) / 4);
  const streams = CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV | CLUSTER_STREAM.COLOR;
  const packed = packClusterPages({
    bounds: [-3, -3, -3, 3, 3, 3],
    surfaces: 1,
    levels: 1,
    sourceTriangles: 7,
    streams,
    vertexStreams: { positions, normals, uvs, uvs2: null, colors, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
    clusters: {
      count: 2,
      boxes: new Float32Array(12),
      spheres: new Float32Array(8),
      errors: new Float32Array(2),
      refined: Uint32Array.of(CLUSTER_NONE, CLUSTER_NONE),
      group: Uint32Array.of(0, 0),
      surface: new Uint16Array(2),
      vertexStart: Uint32Array.of(0, 8, 16),
      vertices: Uint32Array.from({ length: 16 }, (_, i) => (i < 8 ? i : i - 4)),
      triangleStart: Uint32Array.of(0, 4, 7),
      triangles: Uint8Array.of(0, 1, 2, 2, 3, 4, 4, 5, 6, 5, 6, 7, 0, 1, 2, 3, 4, 5, 5, 6, 7),
    },
    groups: { count: 1, boxes: new Float32Array(6), spheres: new Float32Array(4), errors: new Float32Array(1), firstCluster: new Uint32Array(1), clusterCount: Uint8Array.of(2), depth: new Uint8Array(1) },
  });
  return { bounds: [-3, -3, -3, 3, 3, 3], surfaces: 1, levels: 1, sourceTriangles: 7, streams, clusters: packed.clusters, groups: packed.groups, bvh: buildClusterHierarchy(packed.groups), pages: packed.pages, pageBytes: packed.pageBytes };
}

describe("clusterFile", () => {
  it("round-trips two meshes, with and without colours, every element type", () => {
    const input = content();
    const bytes = encodeClusterFile(input);
    const out = decodeClusterFile(bytes.buffer as ArrayBuffer);
    expect(out.settings).toEqual(input.settings);
    expect(out.meshes.map((m) => [m.mesh, m.key])).toEqual([[0, "key-a"], [3, "key-b"]]);
    const first = input.meshes[0]!.data;
    const second = input.meshes[1]!.data;
    const secondBase = (first.pageBytes!.length + 3) & ~3;
    expect(plain({ ...out.meshes[0]!.data, pageBytes: null })).toEqual(expected(first, 0));
    expect(plain({ ...out.meshes[1]!.data, pageBytes: null })).toEqual(expected(second, secondBase));
    const pageBytes = out.meshes[0]!.data.pageBytes!;
    expect(Array.from(pageBytes.subarray(0, first.pageBytes!.length))).toEqual(Array.from(first.pageBytes!));
    expect(Array.from(pageBytes.subarray(secondBase, secondBase + second.pageBytes!.length))).toEqual(Array.from(second.pageBytes!));
    // Element types survive.
    const c = out.meshes[0]!.data.clusters;
    expect(c.boxes).toBeInstanceOf(Float32Array);
    expect(c.surface).toBeInstanceOf(Uint16Array);
    expect(c.vertexCount).toBeInstanceOf(Uint8Array);
    expect(c.refined).toBeInstanceOf(Uint32Array);
    expect(c.surface[2]).toBe(65535);
    expect(out.meshes[0]!.data.groups.errors[1]).toBe(3.4028234663852886e38);
  });

  it("lays out a 16-byte header, JSON padded to 4, then the resident and page sections", () => {
    const bytes = encodeClusterFile(content());
    expect(isClusterFile(bytes.buffer as ArrayBuffer)).toBe(true);
    const header = readClusterFileHeader(bytes.buffer as ArrayBuffer);
    expect(header.version).toBe(CLUSTER_FILE_VERSION);
    expect(header.jsonLength % 4).toBe(0);
    const [rs, rl] = header.json.resident;
    const [ps, pl] = header.json.pages;
    expect(rs).toBe(CLUSTER_FILE_HEADER_BYTES + header.jsonLength);
    expect(ps).toBe(rs + rl);
    expect(ps + pl).toBe(bytes.length);
    for (const m of header.json.meshes) {
      for (const t of [m.clusters, m.groups, m.bvh, m.pages]) for (const [o] of Object.values(t.arrays)) expect(o % 4).toBe(0);
    }
  });

  it("decodes to views of the input and one shared page-section view", () => {
    const buffer = encodeClusterFile(content()).buffer as ArrayBuffer;
    const out = decodeClusterFile(buffer);
    for (const { data } of out.meshes) {
      expect(data.clusters.boxes.buffer).toBe(buffer);
      expect(data.clusters.surface.buffer).toBe(buffer);
      expect(data.groups.clusterCount.buffer).toBe(buffer);
      expect(data.bvh.children.buffer).toBe(buffer);
      expect(data.pages.level.buffer).toBe(buffer);
      expect(data.pageBytes!.buffer).toBe(buffer);
    }
    expect(out.meshes[1]!.data.pageBytes).toBe(out.meshes[0]!.data.pageBytes);
  });

  it("refuses a bad magic, another version and short buffers", () => {
    const bytes = encodeClusterFile(content());
    const copy = (): Uint8Array => bytes.slice();

    const badMagic = copy();
    badMagic[0] = 0x58;
    expect(isClusterFile(badMagic.buffer as ArrayBuffer)).toBe(false);
    expect(() => readClusterFileHeader(badMagic.buffer as ArrayBuffer)).toThrow(/not a cluster file/);
    expect(() => decodeClusterFile(badMagic.buffer as ArrayBuffer)).toThrow(/not a cluster file/);

    const badVersion = copy();
    new DataView(badVersion.buffer).setUint32(8, CLUSTER_FILE_VERSION + 1, true);
    expect(() => readClusterFileHeader(badVersion.buffer as ArrayBuffer)).toThrow(/version/);
    expect(() => decodeClusterFile(badVersion.buffer as ArrayBuffer)).toThrow(/version/);

    expect(isClusterFile(new ArrayBuffer(4))).toBe(false);
    expect(() => readClusterFileHeader(new ArrayBuffer(4))).toThrow(/not a cluster file/);

    const { jsonLength, json } = readClusterFileHeader(bytes.buffer as ArrayBuffer);
    const cutJson = bytes.slice(0, CLUSTER_FILE_HEADER_BYTES + jsonLength - 1);
    expect(() => readClusterFileHeader(cutJson.buffer as ArrayBuffer)).toThrow(/cut short/);

    const cutResident = bytes.slice(0, json.resident[0] + json.resident[1] - 4);
    expect(() => decodeClusterFile(cutResident.buffer as ArrayBuffer)).toThrow(/cut short/);

    const cutPages = bytes.slice(0, bytes.length - 4);
    expect(() => decodeClusterFile(cutPages.buffer as ArrayBuffer)).toThrow(/cut short/);
    // The header alone still reads when only the header and JSON are given.
    const headOnly = bytes.slice(0, json.resident[0]);
    expect(readClusterFileHeader(headOnly.buffer as ArrayBuffer).json.meshes).toHaveLength(2);
  });

  it("writes version 2 and refuses version 0", () => {
    expect(CLUSTER_FILE_VERSION).toBe(2);
    const bytes = encodeClusterFile(content());
    expect(new DataView(bytes.buffer).getUint32(8, true)).toBe(2);
    new DataView(bytes.buffer).setUint32(8, 0, true);
    expect(() => decodeClusterFile(bytes.buffer as ArrayBuffer)).toThrow(/version 0/);
  });

  it("still reads a version-1 file, its 32-byte records quantised to version 2 as the builder now stores them", () => {
    // A version-1 file: the page split's pages, under a header saying 1.
    const v1 = version1Mesh();
    const bytes = encodeClusterFile({ settings: DEFAULT_CLUSTER_SETTINGS, meshes: [{ mesh: 2, key: "old", data: v1 }] });
    new DataView(bytes.buffer).setUint32(8, 1, true);
    const out = decodeClusterFile(bytes.buffer as ArrayBuffer);
    expect(out.meshes.map((m) => [m.mesh, m.key])).toEqual([[2, "old"]]);
    const read = out.meshes[0]!.data, now = quantizeClusterMesh(v1);
    expect(Array.from(read.pageBytes!)).toEqual(Array.from(now.pageBytes!));
    expect(plain(read.pages)).toEqual(plain(now.pages));
    expect(plain(read.clusters)).toEqual(plain(now.clusters));
    // By range, a version-1 file can't be read: its pages aren't version 2's.
    const header = readClusterFileHeader(bytes.buffer as ArrayBuffer);
    const [rs, rl] = header.json.resident;
    expect(() => decodeClusterResident(header, bytes.subarray(rs, rs + rl), null)).toThrow(/version 1/);
  });

  it("decodes the resident section alone, its pages left to a page source (version 2), at any 4-byte place or none", () => {
    const bytes = encodeClusterFile(content());
    const header = readClusterFileHeader(bytes.buffer as ArrayBuffer);
    const [rs, rl] = header.json.resident;
    const whole = decodeClusterFile(bytes.buffer as ArrayBuffer);
    for (const shift of [0, 4, 1]) {
      const resident = new Uint8Array(rl + shift).subarray(shift);
      resident.set(bytes.subarray(rs, rs + rl));
      const out = decodeClusterResident(header, resident, null);
      expect(out.meshes.map((m) => m.data.pageBytes)).toEqual([null, null]);
      for (let i = 0; i < 2; i++) expect(plain({ ...out.meshes[i]!.data, pageBytes: null })).toEqual(plain({ ...whole.meshes[i]!.data, pageBytes: null }));
    }
    expect(() => decodeClusterResident(header, bytes.subarray(rs, rs + rl - 4), null)).toThrow(/resident section/);
  });

  it("refuses a mesh without its page bytes", () => {
    const input = content();
    const bad: ClusterFileContent = { ...input, meshes: [{ ...input.meshes[0]!, data: { ...input.meshes[0]!.data, pageBytes: null } }] };
    expect(() => encodeClusterFile(bad)).toThrow(/pageBytes/);
  });
});
