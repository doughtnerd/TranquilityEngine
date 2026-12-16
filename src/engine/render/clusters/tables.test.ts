// ADR 0781 §3: the cluster tables, driven through `ClusterTables` with a fake device and fake recorded commands that
// keep each buffer's bytes. Records are decoded from what was written, by `layout.ts`'s word constants.
import { describe, expect, it } from "vitest";
import type { ClusterMesh } from "../../models/clusters/types";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterCapacities, ClusterInstanceState, ClusterViewState } from "./index";
import {
  BIN_MAP,
  BIN_SET_CAMERA,
  BIN_SET_SHADOW,
  CHILD_EMPTY,
  CHILD_LEAF,
  CLUSTER,
  CLUSTER_PACKED,
  GROUP,
  GROUP_FLAGS,
  INSTANCE,
  INSTANCE_FLAGS,
  MESH,
  NODE_CHILDREN,
  NODE_SLOT,
  NONE,
  NO_BIN,
  TERMINAL_ERROR,
  VIEW,
  VIEW_FLAGS,
} from "./layout";
import { ClusterTables, QUEUES_PER_VIEW } from "./tables";

class FakeBuffer implements GpuBuffer {
  readonly bytes: Uint8Array;
  destroyed = false;
  constructor(
    readonly size: number,
    readonly label: string,
  ) {
    this.bytes = new Uint8Array(size);
  }
  destroy(): void {
    this.destroyed = true;
  }
}

function fakeGpu() {
  const buffers: FakeBuffer[] = [];
  const writes: { target: FakeBuffer; offset: number; size: number }[] = [];
  const pending: (() => void)[] = [];
  const device = {
    createBuffer: (d: { size: number; label?: string }) => {
      const b = new FakeBuffer(d.size, d.label ?? "");
      buffers.push(b);
      return b;
    },
    queue: {
      writeBuffer: () => {
        throw new Error("the tables write through their commands");
      },
      submit: () => {},
    },
  } as unknown as GpuDevice;
  const encoder = {
    copyBufferToBuffer(source: FakeBuffer, sourceOffset: number, target: FakeBuffer, targetOffset: number, size: number) {
      target.bytes.set(source.bytes.subarray(sourceOffset, sourceOffset + size), targetOffset);
    },
  } as unknown as GpuEncoder;
  const commands: GpuCommands = {
    record: (work) => work(encoder),
    write: (buffer, offset, view) => {
      const target = buffer as FakeBuffer;
      if (target.destroyed) throw new Error("write to a destroyed buffer");
      target.bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), offset);
      writes.push({ target, offset, size: view.byteLength });
    },
    submitted: (done) => {
      pending.push(done);
    },
  };
  return { device, commands, buffers, writes, submit: () => pending.splice(0).forEach((d) => d()) };
}

const u32 = (b: GpuBuffer): Uint32Array => new Uint32Array((b as FakeBuffer).bytes.buffer);
const f32 = (b: GpuBuffer): Float32Array => new Float32Array((b as FakeBuffer).bytes.buffer);
const f = (x: number): number => Math.fround(x);
/** `CLUSTER.PACKED`'s level bits of a level-1 cluster (cluster 3 of `makeMesh`). */
const L1 = 1 << CLUSTER_PACKED.LEVEL_SHIFT;

/**
 * A mesh built by hand: 4 clusters in 3 groups on 2 pages, a 2-node BVH.
 * - page 0 (10 vertices, 18 triangles): group 0 (clusters 0, 1), group 1 (cluster 2), level 0.
 * - page 1 (5 vertices, 7 triangles): group 2 (cluster 3, simplified from group 0; terminal), level 1.
 * - node 0: slot 0 → node 1, slot 1 → group 2; node 1: slot 0 → group 0, slot 1 → group 1.
 * Floats are `seed` plus their index, so each one can be told apart.
 */
function makeMesh(seed: number, colors: boolean): ClusterMesh {
  const seq = (n: number, from: number) => Float32Array.from({ length: n }, (_, i) => seed + from + i);
  const children = new Uint32Array(16).fill(0xffffffff);
  children.set([1, 0x80000000 | 2], 0);
  children.set([0x80000000 | 0, 0x80000000 | 1], 8);
  return {
    bounds: [-1, -2, -3, 1, 2, 3],
    surfaces: colors ? 2 : 1,
    levels: 2,
    sourceTriangles: 18,
    streams: colors ? 16 : 0,
    clusters: {
      count: 4,
      boxes: seq(24, 0),
      spheres: seq(16, 100),
      errors: Float32Array.from([0, 0, 0, seed + 0.5]),
      refined: Uint32Array.from([NONE, NONE, NONE, 0]),
      group: Uint32Array.from([0, 0, 1, 2]),
      surface: Uint16Array.from([0, colors ? 1 : 0, 0, 0]),
      vertexOffset: Uint32Array.from([0, 4, 7, 0]),
      vertexCount: Uint8Array.from([4, 3, 3, 5]),
      indexOffset: Uint32Array.from([0, 30, 45, 0]),
      triangleCount: Uint8Array.from([10, 5, 3, 7]),
    },
    groups: {
      count: 3,
      boxes: seq(18, 200),
      spheres: seq(12, 300),
      errors: Float32Array.from([seed + 0.5, seed + 0.25, TERMINAL_ERROR]),
      firstCluster: Uint32Array.from([0, 2, 3]),
      clusterCount: Uint8Array.from([2, 1, 1]),
      depth: Uint8Array.from([0, 0, 1]),
      page: Uint32Array.from([0, 0, 1]),
    },
    bvh: { count: 2, boxes: seq(96, 400), spheres: seq(64, 500), errors: seq(16, 600), children },
    pages: {
      count: 2,
      byteOffset: Uint32Array.from([0, 0]),
      byteLength: Uint32Array.from([0, 0]),
      vertices: Uint32Array.from([10, 5]),
      triangles: Uint32Array.from([18, 7]),
      firstGroup: Uint32Array.from([0, 2]),
      groupCount: Uint32Array.from([2, 1]),
      level: Uint8Array.from([0, 1]),
      dependencyStart: Uint32Array.from([0, 1, 1]),
      dependencies: Uint32Array.from([1]),
    },
    pageBytes: null,
  };
}

const CAPS: ClusterCapacities = {
  instances: 1000,
  clusters: 100,
  nodes: 50,
  groups: 50,
  bins: 16,
  binMapEntries: 100,
  views: 4,
  visibleClusters: 1024,
  queueItems: 512,
  poolBytes: 1 << 20,
};

function setup(caps: Partial<ClusterCapacities> = {}) {
  const gpu = fakeGpu();
  const tables = new ClusterTables(gpu.device, { ...CAPS, ...caps });
  const flush = () => {
    tables.upload(gpu.commands);
    gpu.submit();
    gpu.writes.length = 0;
  };
  return { gpu, tables, flush };
}

/** Upload, and what was written. */
function uploaded(s: ReturnType<typeof setup>) {
  s.gpu.writes.length = 0;
  const replaced = s.tables.upload(s.gpu.commands);
  return { replaced, writes: s.gpu.writes.slice() };
}

const word = (b: GpuBuffer, record: number, stride: number, field: number) => u32(b)[record * stride + field];
const float = (b: GpuBuffer, record: number, stride: number, field: number) => f32(b)[record * stride + field];
const cluster = (s: ReturnType<typeof setup>, c: number, field: number) => word(s.tables.buffers.clusters, c, CLUSTER.WORDS, field);
const group = (s: ReturnType<typeof setup>, g: number, field: number) => word(s.tables.buffers.groups, g, GROUP.WORDS, field);

describe("ClusterTables: packing meshes", () => {
  it("packs each mesh's records with global indices (the second mesh's bases added)", () => {
    const s = setup();
    const a = s.tables.addMesh(makeMesh(0, false));
    const b = s.tables.addMesh(makeMesh(1000, true));
    expect([a, b]).toEqual([0, 1]);
    s.tables.upload(s.gpu.commands);
    const { meshes, nodes, groups, clusters } = s.tables.buffers;

    // Mesh records.
    const mesh = (m: number, field: number) => word(meshes, m, MESH.WORDS, field);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((w) => mesh(0, w))).toEqual([0, 0, 0, 0, 2, 3, 4, 1]);
    expect([mesh(1, MESH.FIRST_NODE), mesh(1, MESH.FIRST_GROUP), mesh(1, MESH.FIRST_CLUSTER), mesh(1, MESH.FIRST_PAGE)]).toEqual([2, 3, 4, 2]);
    expect([mesh(1, MESH.NODES), mesh(1, MESH.GROUPS), mesh(1, MESH.CLUSTERS), mesh(1, MESH.SURFACES)]).toEqual([2, 3, 4, 2]);

    // Node slots of mesh B: node 2 (its root) and node 3.
    const slot = (n: number, s8: number) => n * NODE_CHILDREN + s8;
    const child = (n: number, s8: number) => word(nodes, slot(n, s8), NODE_SLOT.WORDS, NODE_SLOT.CHILD);
    expect(child(2, 0)).toBe(3);
    expect(child(2, 1)).toBe((CHILD_LEAF | 5) >>> 0);
    expect(child(2, 2)).toBe(CHILD_EMPTY);
    expect(child(3, 0)).toBe((CHILD_LEAF | 3) >>> 0);
    expect(child(3, 1)).toBe((CHILD_LEAF | 4) >>> 0);
    expect(child(0, 0)).toBe(1); // mesh A's root points at its own node 1
    expect(child(1, 1)).toBe((CHILD_LEAF | 1) >>> 0);
    // Mesh B's node 1, slot 1 (local slot 9): its box, sphere and error from the BVH's arrays.
    const fl = (field: number) => float(nodes, slot(3, 1), NODE_SLOT.WORDS, field);
    expect([0, 1, 2, 3].map((i) => fl(NODE_SLOT.SPHERE + i))).toEqual([1500 + 36, 1500 + 37, 1500 + 38, 1500 + 39]);
    expect([0, 1, 2].map((i) => fl(NODE_SLOT.BOX_MIN + i))).toEqual([1400 + 54, 1400 + 55, 1400 + 56]);
    expect([0, 1, 2].map((i) => fl(NODE_SLOT.BOX_MAX + i))).toEqual([1400 + 57, 1400 + 58, 1400 + 59]);
    expect(fl(NODE_SLOT.ERROR)).toBe(1600 + 9);

    // Groups of mesh B: global 3, 4, 5.
    const g = (i: number, field: number) => word(groups, i, GROUP.WORDS, field);
    expect([g(3, GROUP.FIRST_CLUSTER), g(3, GROUP.CLUSTERS), g(3, GROUP.PAGE), g(3, GROUP.FLAGS)]).toEqual([4, 2, 2, 0]);
    expect([g(4, GROUP.FIRST_CLUSTER), g(4, GROUP.CLUSTERS), g(4, GROUP.PAGE)]).toEqual([6, 1, 2]);
    expect([g(5, GROUP.FIRST_CLUSTER), g(5, GROUP.CLUSTERS), g(5, GROUP.PAGE)]).toEqual([7, 1, 3]);

    // Clusters of mesh B: global 4–7.
    const cw = (i: number, field: number) => word(clusters, i, CLUSTER.WORDS, field);
    const cf = (i: number, field: number) => float(clusters, i, CLUSTER.WORDS, field);
    expect([0, 1, 2, 3].map((i) => cf(5, CLUSTER.SPHERE + i))).toEqual([1104, 1105, 1106, 1107]);
    expect([0, 1, 2].map((i) => cf(5, CLUSTER.BOX_MIN + i))).toEqual([1006, 1007, 1008]);
    expect([0, 1, 2].map((i) => cf(5, CLUSTER.BOX_MAX + i))).toEqual([1009, 1010, 1011]);
    expect(cf(7, CLUSTER.ERROR)).toBe(1000.5);
    expect(cw(5, CLUSTER.PACKED)).toBe(5 | (1 << CLUSTER_PACKED.SURFACE_SHIFT));
    expect(cw(7, CLUSTER.PACKED)).toBe(7 | (1 << CLUSTER_PACKED.LEVEL_SHIFT)); // its group's depth: level 1
    expect(cw(3, CLUSTER.PACKED) >>> CLUSTER_PACKED.LEVEL_SHIFT).toBe(1); // mesh A's
    expect(cw(4, CLUSTER.PACKED) >>> CLUSTER_PACKED.LEVEL_SHIFT).toBe(0);
    expect(cw(7, CLUSTER.REFINED)).toBe(3);
    expect(cw(4, CLUSTER.REFINED)).toBe(NONE);
    expect(cw(3, CLUSTER.REFINED)).toBe(0); // mesh A's
    for (let i = 0; i < 8; i++) expect([cw(i, CLUSTER.VERTEX), cw(i, CLUSTER.INDEX)]).toEqual([NONE, NONE]);
    // Each cluster's own global group (streaming's drawn marks), resident or not: A's groups are 0–2, B's 3–5.
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => cw(i, CLUSTER.GROUP))).toEqual([0, 0, 1, 2, 3, 3, 4, 5]);
  });

  it("reuses a removed mesh's handle and ranges", () => {
    const s = setup();
    const a = s.tables.addMesh(makeMesh(0, false))!;
    s.tables.addMesh(makeMesh(1000, true));
    s.tables.removeMesh(a);
    expect(s.tables.addMesh(makeMesh(2000, true))).toBe(a);
    s.tables.upload(s.gpu.commands);
    const mesh = (field: number) => word(s.tables.buffers.meshes, a, MESH.WORDS, field);
    expect([mesh(MESH.FIRST_NODE), mesh(MESH.FIRST_GROUP), mesh(MESH.FIRST_CLUSTER), mesh(MESH.FIRST_PAGE), mesh(MESH.SURFACES)]).toEqual([0, 0, 0, 0, 2]);
    expect(float(s.tables.buffers.clusters, 0, CLUSTER.WORDS, CLUSTER.BOX_MIN)).toBe(2000);
  });
});

describe("ClusterTables: residency", () => {
  it("sets pool addresses, RESIDENT and FINER_RESIDENT from the pages placed, and clears them when a page leaves", () => {
    const s = setup();
    const a = s.tables.addMesh(makeMesh(0, false))!;
    const b = s.tables.addMesh(makeMesh(1000, true))!;
    s.flush();

    // Mesh B, page 0 at word 100 (version 2): each block's header at 100 + vertexOffset, indices from byte 100 × 4 + indexOffset.
    s.tables.setPage(b, 0, { word: 100, words: 200 });
    s.tables.upload(s.gpu.commands);
    expect([cluster(s, 4, CLUSTER.VERTEX), cluster(s, 4, CLUSTER.INDEX)]).toEqual([100, 400]);
    expect([cluster(s, 5, CLUSTER.VERTEX), cluster(s, 5, CLUSTER.INDEX)]).toEqual([104, 430]);
    expect([cluster(s, 6, CLUSTER.VERTEX), cluster(s, 6, CLUSTER.INDEX)]).toEqual([107, 445]);
    expect([group(s, 3, GROUP.FLAGS), group(s, 4, GROUP.FLAGS), group(s, 5, GROUP.FLAGS)]).toEqual([GROUP_FLAGS.RESIDENT, GROUP_FLAGS.RESIDENT, 0]);
    // Cluster 7 was simplified from group 3, now resident; its own page isn't.
    expect(cluster(s, 7, CLUSTER.PACKED)).toBe((7 | L1 | CLUSTER_PACKED.FINER_RESIDENT) >>> 0);
    expect(cluster(s, 7, CLUSTER.VERTEX)).toBe(NONE);
    // Mesh A is untouched.
    expect(cluster(s, 3, CLUSTER.PACKED)).toBe(7 | L1);
    expect(group(s, 0, GROUP.FLAGS)).toBe(0);

    // Mesh A, page 1 at word 500: indices from byte 500 × 4.
    s.tables.setPage(a, 1, { word: 500, words: 50 });
    s.tables.setPage(b, 1, { word: 300, words: 50 });
    s.tables.upload(s.gpu.commands);
    expect([cluster(s, 3, CLUSTER.VERTEX), cluster(s, 3, CLUSTER.INDEX)]).toEqual([500, 2000]);
    expect(cluster(s, 3, CLUSTER.PACKED)).toBe(7 | L1); // its finer group (A's page 0) isn't resident
    expect(group(s, 2, GROUP.FLAGS)).toBe(GROUP_FLAGS.RESIDENT);
    expect([cluster(s, 7, CLUSTER.VERTEX), cluster(s, 7, CLUSTER.INDEX)]).toEqual([300, 1200]);

    // Mesh B's page 0 leaves.
    s.tables.setPage(b, 0, null);
    s.tables.upload(s.gpu.commands);
    for (const c of [4, 5, 6]) expect([cluster(s, c, CLUSTER.VERTEX), cluster(s, c, CLUSTER.INDEX), cluster(s, c, CLUSTER.GROUP)]).toEqual([NONE, NONE, c === 6 ? 4 : 3]);
    expect([group(s, 3, GROUP.FLAGS), group(s, 4, GROUP.FLAGS), group(s, 5, GROUP.FLAGS)]).toEqual([0, 0, GROUP_FLAGS.RESIDENT]);
    expect(cluster(s, 7, CLUSTER.PACKED)).toBe(7 | L1);
    expect(cluster(s, 7, CLUSTER.VERTEX)).toBe(300);
    expect(cluster(s, 5, CLUSTER.PACKED)).toBe(5 | (1 << CLUSTER_PACKED.SURFACE_SHIFT));
  });
});

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function instanceState(over: Partial<ClusterInstanceState> = {}): ClusterInstanceState {
  return { world: IDENTITY, previous: IDENTITY, scaleOffset: [1, 1, 0, 0], casts: false, occludable: false, hidden: false, mirrored: false, layers: 1, ...over };
}

describe("ClusterTables: instances", () => {
  it("writes the matrices, the world box and ERROR_SCALE from a non-uniformly scaled, rotated, moved matrix", () => {
    const s = setup();
    s.tables.addMesh(makeMesh(0, false));
    const m = s.tables.addMesh(makeMesh(1000, true))!;
    const i = s.tables.addInstance(m)!;
    // Scale (2, 3, 0.5), then 90° about z, then moved by (10, 20, 30): columns are the images of the axes.
    const world = [0, 2, 0, 0, -3, 0, 0, 0, 0, 0, 0.5, 0, 10, 20, 30, 1];
    const previous = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 19, 29, 1];
    s.tables.setInstance(i, instanceState({ world, previous, scaleOffset: [0.5, 0.25, 0.125, 0.75], casts: true, occludable: true, mirrored: true, layers: 6 }));
    s.tables.upload(s.gpu.commands);
    const { instances } = s.tables.buffers;
    const fl = (field: number, n: number) => Array.from({ length: n }, (_, k) => float(instances, i, INSTANCE.WORDS, field + k));
    const wd = (field: number) => word(instances, i, INSTANCE.WORDS, field);
    expect(fl(INSTANCE.WORLD, 16)).toEqual(world);
    expect(fl(INSTANCE.PREVIOUS, 16)).toEqual(previous);
    expect(fl(INSTANCE.SCALE_OFFSET, 4)).toEqual([0.5, 0.25, 0.125, 0.75]);
    // Bounds x ∈ [−1, 1], y ∈ [−2, 2], z ∈ [−3, 3]: world x = −3y + 10, y = 2x + 20, z = z / 2 + 30.
    expect(fl(INSTANCE.BOX_MIN, 3)).toEqual([4, 18, 28.5]);
    expect(fl(INSTANCE.BOX_MAX, 3)).toEqual([16, 22, 31.5]);
    expect(fl(INSTANCE.ERROR_SCALE, 1)).toEqual([3]);
    expect(wd(INSTANCE.MESH)).toBe(m);
    expect(wd(INSTANCE.FLAGS)).toBe(INSTANCE_FLAGS.CASTS | INSTANCE_FLAGS.OCCLUDABLE | INSTANCE_FLAGS.MIRRORED);
    expect(wd(INSTANCE.LAYERS)).toBe(6);

    // A skewed matrix: the largest axis scale is the longest column.
    const skew = [1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    s.tables.setInstance(i, instanceState({ world: skew, previous: skew, hidden: true }));
    s.tables.upload(s.gpu.commands);
    expect(fl(INSTANCE.ERROR_SCALE, 1)).toEqual([f(Math.SQRT2)]);
    expect(fl(INSTANCE.BOX_MIN, 3)).toEqual([-1, -3, -3]);
    expect(fl(INSTANCE.BOX_MAX, 3)).toEqual([1, 3, 3]);
    expect(wd(INSTANCE.FLAGS)).toBe(INSTANCE_FLAGS.HIDDEN);
  });

  it("starts an instance hidden with no bins, gives each a bin-map range of its surfaces, and writes its bins", () => {
    const s = setup();
    const a = s.tables.addMesh(makeMesh(0, false))!;
    const b = s.tables.addMesh(makeMesh(1000, true))!;
    const i0 = s.tables.addInstance(b)!;
    const i1 = s.tables.addInstance(a)!;
    const i2 = s.tables.addInstance(b)!;
    expect([i0, i1, i2]).toEqual([0, 1, 2]);
    expect(s.tables.instanceCount).toBe(3);
    s.tables.setInstanceBins(i2, [3, NO_BIN], [7, 8]);
    s.tables.upload(s.gpu.commands);
    const { instances, binMap } = s.tables.buffers;
    const wd = (inst: number, field: number) => word(instances, inst, INSTANCE.WORDS, field);
    expect([wd(i0, INSTANCE.FIRST_BIN), wd(i1, INSTANCE.FIRST_BIN), wd(i2, INSTANCE.FIRST_BIN)]).toEqual([0, 2, 3]);
    expect([wd(i0, INSTANCE.MESH), wd(i1, INSTANCE.MESH), wd(i2, INSTANCE.MESH)]).toEqual([b, a, b]);
    expect(wd(i0, INSTANCE.FLAGS)).toBe(INSTANCE_FLAGS.HIDDEN);
    const entry = (e: number) => [word(binMap, e, BIN_MAP.WORDS, BIN_MAP.CAMERA), word(binMap, e, BIN_MAP.WORDS, BIN_MAP.SHADOW)];
    expect([entry(0), entry(1), entry(2)]).toEqual([
      [NO_BIN, NO_BIN],
      [NO_BIN, NO_BIN],
      [NO_BIN, NO_BIN],
    ]);
    expect([entry(3), entry(4)]).toEqual([
      [3, 7],
      [NO_BIN, 8],
    ]);
  });

  it("reuses a removed instance's row and bin-map range, and hides the removed row", () => {
    const s = setup();
    const b = s.tables.addMesh(makeMesh(1000, true))!;
    const i0 = s.tables.addInstance(b)!;
    s.tables.addInstance(b);
    s.tables.setInstance(i0, instanceState());
    s.tables.setInstanceBins(i0, [1, 2], [3, 4]);
    s.tables.upload(s.gpu.commands);
    s.tables.removeInstance(i0);
    s.tables.upload(s.gpu.commands);
    expect(word(s.tables.buffers.instances, i0, INSTANCE.WORDS, INSTANCE.FLAGS) & INSTANCE_FLAGS.HIDDEN).toBe(INSTANCE_FLAGS.HIDDEN);
    expect(s.tables.instanceCount).toBe(2);
    const again = s.tables.addInstance(b)!;
    expect(again).toBe(i0);
    s.tables.upload(s.gpu.commands);
    expect(word(s.tables.buffers.instances, again, INSTANCE.WORDS, INSTANCE.FIRST_BIN)).toBe(0);
    expect(word(s.tables.buffers.binMap, 0, BIN_MAP.WORDS, BIN_MAP.CAMERA)).toBe(NO_BIN);
  });

  it("grows a table toward its capacity: the buffer is replaced, the version bumped, every row uploaded again", () => {
    const s = setup({ binMapEntries: 1000 });
    const m = s.tables.addMesh(makeMesh(0, false))!;
    s.flush();
    const version = s.tables.version;
    const first = s.tables.buffers.instances as FakeBuffer;
    for (let k = 0; k < 300; k++) {
      const i = s.tables.addInstance(m)!;
      s.tables.setInstance(i, instanceState({ layers: k + 1 }));
    }
    expect(s.tables.upload(s.gpu.commands)).toBe(true);
    expect(s.tables.version).toBeGreaterThan(version);
    const grown = s.tables.buffers.instances;
    expect(grown).not.toBe(first);
    expect(first.destroyed).toBe(false);
    s.gpu.submit();
    expect(first.destroyed).toBe(true);
    for (let k = 0; k < 300; k++) expect(word(grown, k, INSTANCE.WORDS, INSTANCE.LAYERS)).toBe(k + 1);
  });
});

describe("ClusterTables: views", () => {
  const planes = Array.from({ length: 24 }, (_, k) => k + 0.5);
  const clip = Array.from({ length: 16 }, (_, k) => k + 100);
  const pyramidClip = Array.from({ length: 16 }, (_, k) => k + 200);

  it("writes a view's row and its regions from its index and the capacities", () => {
    const s = setup();
    const camera = s.tables.addView("camera")!;
    const shadow = s.tables.addView("shadow")!;
    expect([camera, shadow]).toEqual([0, 1]);
    const state: ClusterViewState = {
      planes,
      clip,
      eye: [1, 2, 3],
      orthographic: true,
      pixelScale: 500,
      pixelError: 1.5,
      near: 0.25,
      minSize: 2,
      layers: 5,
      pyramid: { buffer: new FakeBuffer(4, "pyramid"), clip: pyramidClip },
    };
    s.tables.setView(shadow, state);
    s.tables.setView(camera, { ...state, planes: planes.slice(0, 16), orthographic: false, pyramid: null });
    s.tables.upload(s.gpu.commands);
    const { views } = s.tables.buffers;
    const fl = (v: number, field: number, n: number) => Array.from({ length: n }, (_, k) => float(views, v, VIEW.WORDS, field + k));
    const wd = (v: number, field: number) => word(views, v, VIEW.WORDS, field);
    expect(fl(shadow, VIEW.PLANES, 24)).toEqual(planes);
    expect(fl(shadow, VIEW.CLIP, 16)).toEqual(clip);
    expect(fl(shadow, VIEW.PYRAMID_CLIP, 16)).toEqual(pyramidClip);
    expect(fl(shadow, VIEW.EYE, 3)).toEqual([1, 2, 3]);
    expect(fl(shadow, VIEW.PIXEL_SCALE, 4)).toEqual([500, 1.5, 0.25, 2]);
    expect(wd(shadow, VIEW.PLANE_COUNT)).toBe(6);
    expect(wd(shadow, VIEW.FLAGS)).toBe(VIEW_FLAGS.ORTHOGRAPHIC | VIEW_FLAGS.OCCLUSION);
    expect(wd(shadow, VIEW.BIN_SET)).toBe(BIN_SET_SHADOW);
    expect(wd(shadow, VIEW.LAYERS)).toBe(5);
    expect(wd(shadow, VIEW.VISIBLE_FIRST)).toBe(1024);
    expect(wd(shadow, VIEW.VISIBLE_CAPACITY)).toBe(1024);
    expect(wd(shadow, VIEW.FIRST_ARGS)).toBe(16);
    expect(wd(shadow, VIEW.FIRST_QUEUE)).toBe(QUEUES_PER_VIEW);
    expect(wd(camera, VIEW.PLANE_COUNT)).toBe(4);
    expect(wd(camera, VIEW.FLAGS)).toBe(0);
    expect(wd(camera, VIEW.BIN_SET)).toBe(BIN_SET_CAMERA);
    expect([wd(camera, VIEW.VISIBLE_FIRST), wd(camera, VIEW.FIRST_ARGS), wd(camera, VIEW.FIRST_QUEUE)]).toEqual([0, 0, 0]);

    // A removed view's index is handed out again, with its kind's bin set.
    s.tables.removeView(camera);
    expect(s.tables.addView("shadow")).toBe(camera);
    s.tables.setView(camera, state);
    s.tables.upload(s.gpu.commands);
    expect(wd(camera, VIEW.BIN_SET)).toBe(BIN_SET_SHADOW);
  });
});

describe("ClusterTables: capacities", () => {
  for (const [name, caps] of [
    ["nodes", { nodes: 3 }],
    ["groups", { groups: 5 }],
    ["clusters", { clusters: 7 }],
  ] as const) {
    it(`refuses a mesh whose ${name} don't fit, changing nothing`, () => {
      const s = setup(caps);
      const a = s.tables.addMesh(makeMesh(0, false))!;
      s.flush();
      expect(s.tables.addMesh(makeMesh(1000, true))).toBeNull();
      expect(uploaded(s).writes).toEqual([]);
      // The refused mesh took nothing: once the first leaves, it fits at the same bases.
      s.tables.removeMesh(a);
      expect(s.tables.addMesh(makeMesh(1000, true))).toBe(a);
      s.tables.upload(s.gpu.commands);
      const mesh = (field: number) => word(s.tables.buffers.meshes, a, MESH.WORDS, field);
      expect([mesh(MESH.FIRST_NODE), mesh(MESH.FIRST_GROUP), mesh(MESH.FIRST_CLUSTER)]).toEqual([0, 0, 0]);
    });
  }

  it("refuses an instance when the instance table is full", () => {
    const s = setup({ instances: 2 });
    const m = s.tables.addMesh(makeMesh(0, false))!;
    s.tables.addInstance(m);
    s.tables.addInstance(m);
    s.flush();
    expect(s.tables.addInstance(m)).toBeNull();
    expect(s.tables.instanceCount).toBe(2);
    expect(uploaded(s).writes).toEqual([]);
    expect((s.tables.buffers.instances as FakeBuffer).size).toBeLessThanOrEqual(2 * INSTANCE.WORDS * 4);
  });

  it("refuses an instance whose surfaces don't fit the bin map, keeping its row free", () => {
    const s = setup({ binMapEntries: 3 });
    const a = s.tables.addMesh(makeMesh(0, false))!;
    const b = s.tables.addMesh(makeMesh(1000, true))!;
    expect(s.tables.addInstance(b)).toBe(0);
    s.flush();
    expect(s.tables.addInstance(b)).toBeNull();
    expect(s.tables.instanceCount).toBe(1);
    expect(uploaded(s).writes).toEqual([]);
    expect(s.tables.addInstance(a)).toBe(1);
    s.tables.upload(s.gpu.commands);
    expect(word(s.tables.buffers.instances, 1, INSTANCE.WORDS, INSTANCE.FIRST_BIN)).toBe(2);
  });

  it("refuses a view when the view table is full", () => {
    const s = setup({ views: 1 });
    expect(s.tables.addView("camera")).toBe(0);
    s.flush();
    expect(s.tables.addView("shadow")).toBeNull();
    expect(uploaded(s).writes).toEqual([]);
  });
});

describe("ClusterTables: uploads", () => {
  it("writes nothing in a frame where nothing changed, nor when a row is set to what it already holds", () => {
    const s = setup();
    const m = s.tables.addMesh(makeMesh(0, false))!;
    const i = s.tables.addInstance(m)!;
    const v = s.tables.addView("camera")!;
    const state = instanceState({ layers: 3 });
    const view: ClusterViewState = { planes: [0, 1, 0, 0], clip: IDENTITY, eye: [0, 0, 0], orthographic: false, pixelScale: 1, pixelError: 1, near: 0.1, minSize: 0, layers: 1, pyramid: null };
    s.tables.setInstance(i, state);
    s.tables.setInstanceBins(i, [0], [NO_BIN]);
    s.tables.setView(v, view);
    s.tables.setPage(m, 0, { word: 0, words: 10 });
    const first = uploaded(s);
    expect(first.writes.length).toBeGreaterThan(0);
    s.gpu.submit();

    expect(uploaded(s)).toEqual({ replaced: false, writes: [] });
    s.tables.setInstance(i, state);
    s.tables.setInstanceBins(i, [0], [NO_BIN]);
    s.tables.setView(v, view);
    expect(uploaded(s)).toEqual({ replaced: false, writes: [] });

    // One instance changed: only its row goes up.
    s.tables.setInstance(i, instanceState({ layers: 4 }));
    const one = uploaded(s);
    expect(one.writes).toEqual([{ target: s.tables.buffers.instances, offset: i * INSTANCE.WORDS * 4, size: INSTANCE.WORDS * 4 }]);
  });

  it("makes the buffers draws bind with the factory, and destroys every buffer once disposed work is submitted", () => {
    const gpu = fakeGpu();
    const made: string[] = [];
    const tables = new ClusterTables(gpu.device, CAPS, (size, label) => {
      made.push(label);
      return new FakeBuffer(size, label);
    });
    tables.upload(gpu.commands);
    expect(made.length).toBe(2); // clusters and instances
    const all = Object.values(tables.buffers) as FakeBuffer[];
    expect(new Set(all).size).toBe(7);
    tables.dispose(gpu.commands);
    expect(all.some((b) => b.destroyed)).toBe(false);
    gpu.submit();
    expect(all.every((b) => b.destroyed)).toBe(true);
  });
});
