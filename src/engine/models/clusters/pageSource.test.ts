// ADR 0781 §6 (wave 4, T19): a cluster file opened by range, its pages read one at a time, from memory, a Blob and HTTP
// (a stand-in `fetch` here; `src/export/serveClusterRanges.test.ts` runs the real `serve.mjs`).
import { describe, expect, it } from "vitest";
import { DEFAULT_CLUSTER_SETTINGS } from "../../scene/clusters/types";
import { encodeClusterFile, decodeClusterFile } from "./clusterFile";
import { buildClusterHierarchy } from "./hierarchy";
import { packClusterPages } from "./pages";
import { blobByteSource, httpByteSource, memoryByteSource, memoryPageSource, openClusterFile, type ByteSource } from "./pageSource";
import { quantizeClusterMesh } from "./quantize";
import { CLUSTER_NONE, CLUSTER_STREAM, type ClusterMesh } from "./types";

/** A version-1 mesh of `clusters` one-group clusters (one page), as the page split encodes it. */
function version1Mesh(seed: number): ClusterMesh {
  const vertices = 12;
  const positions = Float32Array.from({ length: vertices * 3 }, (_, i) => Math.sin(i + seed) * 3);
  const normals = Float32Array.from({ length: vertices * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0));
  const uvs = Float32Array.from({ length: vertices * 2 }, (_, i) => i * 0.37 - 2 + seed);
  const streams = CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV;
  const packed = packClusterPages({
    bounds: [-3, -3, -3, 3, 3, 3],
    surfaces: 1,
    levels: 1,
    sourceTriangles: 7,
    streams,
    vertexStreams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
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

const meshes = () => [quantizeClusterMesh(version1Mesh(0)), quantizeClusterMesh(version1Mesh(1))];
const file = (data: ClusterMesh[]) => encodeClusterFile({ settings: DEFAULT_CLUSTER_SETTINGS, meshes: data.map((d, i) => ({ mesh: i * 2, key: `k${i}`, data: d })) });

/** `source` with every read it serves logged. */
function logged(source: ByteSource): { source: ByteSource; reads: [number, number][] } {
  const reads: [number, number][] = [];
  return { reads, source: { read: (offset, length) => (reads.push([offset, length]), source.read(offset, length)) } };
}

/** Each page's bytes, as the whole file decodes them. */
const pagesOf = (bytes: Uint8Array) =>
  decodeClusterFile(bytes.slice().buffer).meshes.map(({ data }) => Array.from({ length: data.pages.count }, (_, p) => Array.from(data.pageBytes!.subarray(data.pages.byteOffset[p], data.pages.byteOffset[p] + data.pages.byteLength[p]))));

describe("cluster page sources (ADR 0781 §6)", () => {
  const sources: [string, (bytes: Uint8Array) => ByteSource][] = [
    ["memory", (b) => memoryByteSource(b)],
    ["a Blob", (b) => blobByteSource(new Blob([b.slice()]))],
    ["HTTP that answers ranges with 206", (b) => httpByteSource("https://game.test/robot.fbx.mycoclusters", rangeServer(b, true))],
    ["HTTP that ignores ranges (200, whole file)", (b) => httpByteSource("https://game.test/robot.fbx.mycoclusters", rangeServer(b, false))],
  ];
  for (const [name, make] of sources) {
    it(`opens a version-2 file from ${name} without its pages, then reads each page as the whole file holds it`, async () => {
      const bytes = file(meshes());
      const { source, reads } = logged(make(bytes));
      const opened = await openClusterFile(source);
      // Header, header and JSON, resident section: no page bytes yet.
      expect(reads).toHaveLength(3);
      const json = decodeClusterFile(bytes.slice().buffer);
      const pageStart = reads[2][0] + reads[2][1];
      for (const [offset, length] of reads) expect(offset + length).toBeLessThanOrEqual(pageStart);
      expect(opened.content.meshes.map((m) => [m.mesh, m.key, m.data.pageBytes])).toEqual([[0, "k0", null], [2, "k1", null]]);
      expect(Array.from(opened.content.meshes[1].data.clusters.vertexOffset)).toEqual(Array.from(json.meshes[1].data.clusters.vertexOffset));
      const want = pagesOf(bytes);
      for (let m = 0; m < want.length; m++) {
        for (let p = 0; p < want[m].length; p++) {
          const before = reads.length;
          expect(Array.from(await opened.pages(m).read(p))).toEqual(want[m][p]);
          expect(reads.length).toBe(before + 1); // one range a page
          expect(reads.at(-1)![1]).toBe(opened.content.meshes[m].data.pages.byteLength[p]);
        }
      }
      await expect(opened.pages(0).read(1)).rejects.toThrow(/page 1 of 1/);
    });
  }

  it("reads a version-1 file whole and serves its pages quantised from memory", async () => {
    const v1 = version1Mesh(0);
    const bytes = encodeClusterFile({ settings: DEFAULT_CLUSTER_SETTINGS, meshes: [{ mesh: 0, key: "k", data: v1 }] });
    new DataView(bytes.buffer).setUint32(8, 1, true);
    const { source, reads } = logged(memoryByteSource(bytes));
    const opened = await openClusterFile(source);
    expect(reads.at(-1)).toEqual([0, bytes.byteLength]);
    const data = opened.content.meshes[0].data;
    const quantized = quantizeClusterMesh(v1);
    expect(data.pageBytes).not.toBeNull();
    expect(Array.from(await opened.pages(0).read(0))).toEqual(Array.from(quantized.pageBytes!));
  });

  it("refuses what isn't a cluster file, a page past the end and a short or failed HTTP answer", async () => {
    await expect(openClusterFile(memoryByteSource(new Uint8Array(64)))).rejects.toThrow(/not a cluster file/);
    await expect(openClusterFile(memoryByteSource(new Uint8Array(8)))).rejects.toThrow(/16 bytes at 0/);
    await expect(blobByteSource(new Blob([new Uint8Array(10)])).read(4, 8)).rejects.toThrow(/8 bytes at 4 asked for, 6 given/);
    const bytes = new Uint8Array(32).map((_, i) => i);
    const short: typeof fetch = () => Promise.resolve(new Response(bytes.slice(0, 3), { status: 206 }));
    await expect(httpByteSource("u", short).read(0, 4)).rejects.toThrow(/\(206\): 4 bytes at 0 asked for, 3 given/);
    const missing: typeof fetch = () => Promise.resolve(new Response("no", { status: 404 }));
    await expect(httpByteSource("u", missing).read(0, 4)).rejects.toThrow(/HTTP 404 for bytes 0–3/);
    expect(Array.from(await httpByteSource("u", rangeServer(bytes, true)).read(30, 2))).toEqual([30, 31]);
  });

  it("serves an in-memory mesh's pages (a mesh built in the editor)", async () => {
    const [mesh] = meshes();
    const pages = memoryPageSource(mesh);
    expect(Array.from(await pages.read(0))).toEqual(Array.from(mesh.pageBytes!.subarray(0, mesh.pages.byteLength[0])));
    expect(() => memoryPageSource({ ...mesh, pageBytes: null })).toThrow(/aren't in memory/);
  });
});

/** A `fetch` over `bytes` that answers `Range: bytes=a-b` with 206 (`ranges`) or the whole file with 200. */
function rangeServer(bytes: Uint8Array, ranges: boolean): typeof fetch {
  return (_url, init) => {
    const range = new Headers(init?.headers).get("range");
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (!ranges || !m) return Promise.resolve(new Response(bytes.slice(), { status: 200 }));
    return Promise.resolve(new Response(bytes.slice(Number(m[1]), Number(m[2]) + 1), { status: 206 }));
  };
}
