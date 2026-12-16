// ADR 0781 with ADR 0118 / 0776: a model mesh built into clusters, referenced on its own with node pivots. Its node-space
// copy moves its vertices and levels into the node's space, but a cluster mesh is built once in model space and shared
// by every renderer of the model: the node-space copy must not carry it (it would draw at the model-space place through
// the node's matrix, the pose applied twice). The model-space part (`#Part#model`) keeps it, with its pose, so the
// renderer draws it through the pose; and it is the very cluster mesh the whole model has, not a copy.
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "./Assets";
import { loadMeshes } from "./models";
import { memoryClusterCache, setClusterHost } from "../models/meshClusters";
import type { ClusterMesh } from "../models/clusters/types";

/** A flat 6 × 6 grid of quads as a glTF mesh on a node moved aside and turned about Y, so its pose isn't the identity. */
function posedGridGltf(): string {
  const n = 6;
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) positions.push(x / n, 0, z / n), normals.push(0, 1, 0);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  const p = new Float32Array(positions), nm = new Float32Array(normals), ix = new Uint32Array(indices);
  const bin = new Uint8Array(p.byteLength + nm.byteLength + ix.byteLength);
  bin.set(new Uint8Array(p.buffer), 0);
  bin.set(new Uint8Array(nm.buffer), p.byteLength);
  bin.set(new Uint8Array(ix.buffer), p.byteLength * 2);
  const half = Math.PI / 12;
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Grid", mesh: 0, translation: [6, 0.5, -3], rotation: [0, Math.sin(half), 0, Math.cos(half)] }],
    meshes: [{ name: "GridMesh", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}` }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: p.byteLength },
      { buffer: 0, byteOffset: p.byteLength, byteLength: nm.byteLength },
      { buffer: 0, byteOffset: p.byteLength * 2, byteLength: ix.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: p.length / 3, type: "VEC3", min: [0, 0, 0], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5126, count: nm.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: ix.length, type: "SCALAR" },
    ],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(gltf)).toString("base64")}`;
}

/** What the builder would make; only carried here, so its contents don't matter (the scene never reads them). */
const BUILT = { bounds: [0, 0, 0, 1, 0, 1] } as unknown as ClusterMesh;

describe("a cluster mesh and node pivots (ADR 0781, 0118, 0776)", () => {
  afterEach(() => {
    setClusterHost(null);
    Assets.clearSources();
  });

  it("stays off the node-space copy and on the model-space part, one shared cluster mesh", async () => {
    let builds = 0;
    setClusterHost({ generate: async () => (builds++, BUILT), cache: memoryClusterCache() });
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "models/grid.gltf": posedGridGltf(), "models/grid.gltf.meta.json": { format: "myco.import@1", lod: null, clusters: { maxError: 0, attributes: true, minTriangles: 1 } } }));

    const [whole] = await loadMeshes("asset:models/grid.gltf");
    const [node] = await loadMeshes("asset:models/grid.gltf#Grid");
    const [model] = await loadMeshes("asset:models/grid.gltf#Grid#model");
    expect(builds).toBe(1);
    expect(whole.lods?.clusters?.mesh).toBe(BUILT);
    // The part in its node's space: vertices moved, no cluster mesh (it is in model space).
    expect(node).not.toBe(whole);
    expect(node.pose).toBeUndefined();
    expect(node.lods).toBeDefined();
    expect(node.lods!.clusters).toBeUndefined();
    expect(node.lods!.levels[0].mesh).toBe(node);
    // The model-space part: the same cluster mesh (not a copy) with the pose that places it.
    expect(model.lods!.clusters).toBe(whole.lods!.clusters);
    expect(model.pose).toBeDefined();
  });
});
