import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLUSTER_SETTINGS } from "../../scene/clusters/types";
import type { ClusterMesh } from "../clusters/types";
import { clusterCacheKey } from "./cache";
import type { LodSource } from "./generate";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "./workerGenerator";

// A plain function, not `vi.fn`: the spy records each returned promise with a handler of its own, which would report the
// stubbed rejection as unhandled.
const builder = vi.hoisted(() => {
  const state = { impl: (async () => null) as (source: unknown, settings: unknown) => Promise<unknown>, calls: [] as unknown[][] };
  return { state, buildClusterMesh: (...args: unknown[]) => (state.calls.push(args), state.impl(args[0], args[1])) };
});
vi.mock("../clusters/index", () => ({ buildClusterMesh: builder.buildClusterMesh }));

const source = (): LodSource => ({
  streams: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [],
  },
  indices: new Uint32Array([0, 1, 2, 2, 1, 3]),
  groups: [],
});

/** A cluster mesh of tiny tables; `pageBytes` is a view of one buffer that `pages.dependencies` also uses, to prove each buffer is sent once. */
function fakeMesh(): ClusterMesh {
  const f = (n: number) => new Float32Array(n).fill(1);
  const u = (n: number) => new Uint32Array(n).fill(2);
  const shared = new ArrayBuffer(16);
  const lod = { count: 1, boxes: f(6), spheres: f(4), errors: f(1), refined: u(1), group: u(1), surface: new Uint16Array(1) };
  return {
    bounds: [0, 0, 0, 1, 1, 1], surfaces: 1, levels: 1, sourceTriangles: 2, streams: 1,
    clusters: { ...lod, vertexOffset: u(1), vertexCount: new Uint8Array(1).fill(4), indexOffset: u(1), triangleCount: new Uint8Array(1).fill(2) },
    groups: { count: 1, boxes: f(6), spheres: f(4), errors: f(1), firstCluster: u(1), clusterCount: new Uint8Array(1), depth: new Uint8Array(1), page: u(1) },
    bvh: { count: 1, boxes: f(48), spheres: f(32), errors: f(8), children: u(8) },
    pages: {
      count: 1, byteOffset: u(1), byteLength: u(1), vertices: u(1), triangles: u(1), firstGroup: u(1), groupCount: u(1), level: new Uint8Array(1),
      dependencyStart: u(2), dependencies: new Uint32Array(shared, 0, 2),
    },
    pageBytes: new Uint8Array(shared, 8, 8),
  };
}

async function remote<T>(use: (clusters: ReturnType<typeof importGeneratorsOver>["clusters"]) => Promise<T>): Promise<T> {
  const channel = new MessageChannel();
  serveImportGeneration(channel.port2 as unknown as LodPort);
  const generators = importGeneratorsOver(channel.port1 as unknown as LodPort);
  channel.port1.start();
  channel.port2.start();
  try {
    return await use(generators.clusters);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
}

describe("the clusters request", () => {
  beforeEach(() => (builder.state.calls = []));

  it("delivers the builder's error to the caller", async () => {
    builder.state.impl = () => Promise.reject(new Error("meshoptimizer didn't load"));
    await expect(remote((clusters) => clusters(source(), DEFAULT_CLUSTER_SETTINGS))).rejects.toThrow("meshoptimizer didn't load");
  });

  it("resolves null when the builder leaves the mesh classic", async () => {
    builder.state.impl = async () => null;
    expect(await remote((clusters) => clusters(source(), DEFAULT_CLUSTER_SETTINGS))).toBeNull();
    expect(builder.state.calls).toHaveLength(1);
    expect(builder.state.calls[0]![1]).toEqual(DEFAULT_CLUSTER_SETTINGS);
  });

  it("transfers every table's arrays and pageBytes, each buffer once", async () => {
    const mesh = fakeMesh();
    builder.state.impl = async () => mesh;
    const got = (await remote((clusters) => clusters(source(), DEFAULT_CLUSTER_SETTINGS)))!;
    expect(got.bvh.children).toEqual(new Uint32Array(8).fill(2));
    expect(got.pageBytes).toHaveLength(8);
    expect(got.pages.dependencies).toHaveLength(2);
    expect(got.groups.page).toEqual(new Uint32Array([2]));
    // Transferred, not copied: the sender's arrays are detached.
    expect(mesh.bvh.boxes.byteLength).toBe(0);
    expect(mesh.pageBytes!.byteLength).toBe(0);
    expect(mesh.clusters.vertexCount.byteLength).toBe(0);
  });
});

describe("clusterCacheKey", () => {
  const key = (s: LodSource = source(), settings = DEFAULT_CLUSTER_SETTINGS) => clusterCacheKey(s, settings);

  it("is the same for the same source and settings", () => {
    expect(key()).toBe(key());
  });

  it("changes with each settings field", () => {
    const keys = [
      key(),
      key(source(), { ...DEFAULT_CLUSTER_SETTINGS, maxError: 0.1 }),
      key(source(), { ...DEFAULT_CLUSTER_SETTINGS, attributes: false }),
      key(source(), { ...DEFAULT_CLUSTER_SETTINGS, minTriangles: 10 }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("changes with the source", () => {
    const moved = source();
    (moved.streams.positions as Float32Array)[0] += 0.5;
    const reindexed = { ...source(), indices: new Uint32Array([0, 1, 2, 3, 1, 2]) };
    const grouped = { ...source(), groups: [{ start: 0, count: 6, materialIndex: 1 }] };
    const keys = [key(), key(moved), key(reindexed), key(grouped)];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
