// Cluster meshes as rows of the render core's cluster model and cluster page tables (ADR 0834, tasks D8b′ and D8b″),
// over the core's null-device build: each frame's only feed is the rows' `prepare` and `write`, and the tables are
// read back from the host the way the core's cluster plan reads them. The bytes cross through a port: one that
// remembers what it was handed (and can refuse), and the core's own (`cluster_records`, `cluster_page`), with a mesh
// the cluster builder made, whose state is read back from the core (`cluster_state`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { ClusterMesh } from "../../../models/clusters/types";
import type { LodSource } from "../../../models/lod/generate";
import { CLUSTER, GROUP, NODE_CHILDREN, NODE_SLOT } from "../../clusters/layout";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { clusterRecords, clusterRecordsWords, HEADER_WORDS, PAGE_WORDS, RECORDS_MAGIC } from "./clusterRecords";
import { ClusterRows, type ClusterBytes } from "./clusterRows";

let host: CoreHost | null = null;
let rows: ClusterRows;
let frameNo = 0;

async function makeHost(bytes?: ClusterBytes): Promise<void> {
  const holder: { rows: ClusterRows | null } = { rows: null };
  const feed: CoreFeed = {
    part: null,
    prepare: (_h, c) => holder.rows?.prepare(c),
    write: () => holder.rows?.write(),
    apply() {},
    detach() {},
  };
  host = await CoreHost.create([feed], { device: "null", wholeFrame: true });
  host.attachNullDevice();
  rows = bytes === undefined ? new ClusterRows(host) : new ClusterRows(host, bytes);
  holder.rows = rows;
}

function frame(count = 1): void {
  for (let i = 0; i < count; i++) host!.frame({ frame: ++frameNo, dt: 1 / 60, time: frameNo / 60, origin: [0, 0, 0] });
}

beforeEach(() => {
  frameNo = 0;
});

afterEach(() => {
  host?.dispose();
  host = null;
  vi.restoreAllMocks();
});

/**
 * A mesh of two levels, by its shape alone: one page of the coarse level (group 2) and one of the fine level (groups 0
 * and 1), the coarse one first unless `fineFirst`; `loaded` gives it its bytes.
 */
function mesh(loaded: boolean, fineFirst = false): ClusterMesh {
  return {
    surfaces: 2,
    levels: 2,
    bvh: { count: 3 },
    groups: { count: 3 },
    clusters: { count: 5 },
    pages: {
      count: 2,
      byteOffset: fineFirst ? Uint32Array.of(0, 8192) : Uint32Array.of(0, 4096),
      byteLength: fineFirst ? Uint32Array.of(8192, 4096) : Uint32Array.of(4096, 8192),
      firstGroup: fineFirst ? Uint32Array.of(0, 2) : Uint32Array.of(2, 0),
      groupCount: fineFirst ? Uint32Array.of(2, 1) : Uint32Array.of(1, 2),
      level: fineFirst ? Uint8Array.of(0, 1) : Uint8Array.of(1, 0),
    },
    pageBytes: loaded ? new Uint8Array(4096 + 8192) : null,
  } as unknown as ClusterMesh;
}

interface Port extends ClusterBytes {
  models: number[];
  pages: number[];
  evicted: number[];
  forgotten: number[];
  /** Pages it refuses, by index; whether it refuses records; what `lost` answers. */
  refused: Set<number>;
  noRecords: boolean;
  losses: number;
}

/** A port that takes what it is not told to refuse, and remembers what it was handed. */
function taking(): Port {
  const port: Port = {
    refusal: null,
    models: [],
    pages: [],
    evicted: [],
    forgotten: [],
    refused: new Set(),
    noRecords: false,
    losses: 0,
    records: (model) => (port.noRecords ? 0 : (port.models.push(model), 7)),
    page: (_model, _mesh, index) => !port.refused.has(index) && (port.pages.push(index), true),
    evict: (_model, index) => void port.evicted.push(index),
    forget: (model) => void port.forgotten.push(model),
    lost: () => port.losses,
    why: () => "no room",
  };
  return port;
}

const rowOf = (handle: number): number => handle & HANDLE_INDEX_MASK;

/** The live page rows by page index: flags, first group, groups, level, bytes. */
function pageRows(model: number): Record<number, number[]> {
  const p = host!.table(CLUSTER_PAGE);
  const found: Record<number, number[]> = {};
  for (let at = 1; at < p.flags.length; at++) {
    if ((p.flags[at]! & CLUSTER_PAGE_FLAGS.LIVE) === 0) continue;
    expect(p.model[at]).toBe(model);
    found[p.index[at]!] = [p.flags[at]!, p.firstGroup[at]!, p.groupCount[at]!, p.level[at]!, p.bytes[at]!];
  }
  return found;
}

const LIVE = CLUSTER_PAGE_FLAGS.LIVE, RESIDENT = CLUSTER_PAGE_FLAGS.LIVE | CLUSTER_PAGE_FLAGS.RESIDENT, PINNED = CLUSTER_PAGE_FLAGS.PINNED;

describe("cluster rows", () => {
  it("writes a model's shape and its pages, and flags a page resident once its bytes crossed", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(true);
    rows.acquire(m);
    expect(rows.modelOf(m)).toBe(0);
    frame();

    const model = rows.modelOf(m);
    expect(model).not.toBe(0);
    const t = host!.table(CLUSTER_MODEL), row = rowOf(model);
    expect(t.flags[row]).toBe(CLUSTER_MODEL_FLAGS.LIVE);
    expect([t.nodes[row], t.groups[row], t.clusters[row], t.pages[row], t.surfaces[row]]).toEqual([3, 3, 5, 2, 2]);
    // the records crossed: the row says so, and the mesh is drawn by its clusters
    expect(t.data[row]).toBe(7);
    expect(rows.drawn(m)).toBe(true);
    expect(port.models).toEqual([model]);
    expect(port.pages).toEqual([0, 1]);
    expect(pageRows(model)).toEqual({
      0: [RESIDENT | PINNED, 2, 1, 1, 4096], // the coarsest level: pinned
      1: [RESIDENT, 0, 2, 0, 8192],
    });

    // nothing more is handed over in a frame where nothing changed
    frame(2);
    expect(port.models.length).toBe(1);
    expect(port.pages.length).toBe(2);
  });

  it("hands the coarsest level's pages first, and draws by clusters once they are in", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(true, true);
    port.refused.add(1); // the coarse page
    rows.acquire(m);
    frame();
    // the coarse page is asked for first and refused: the fine one is not handed before it
    expect(port.pages).toEqual([]);
    expect(rows.drawn(m)).toBe(false);
    const model = rows.modelOf(m);
    expect(pageRows(model)).toEqual({ 0: [LIVE, 0, 2, 0, 8192], 1: [LIVE | PINNED, 2, 1, 1, 4096] });

    // the coarse page is taken, the fine one refused: the mesh is drawn by its clusters, and the fine page asked again
    port.refused.clear();
    port.refused.add(0);
    const before = rows.version;
    frame();
    expect(port.pages).toEqual([1]);
    expect(rows.drawn(m)).toBe(true);
    expect(rows.version).not.toBe(before);
    expect(pageRows(model)).toEqual({ 0: [LIVE, 0, 2, 0, 8192], 1: [RESIDENT | PINNED, 2, 1, 1, 4096] });
    port.refused.clear();
    frame();
    expect(port.pages).toEqual([1, 0]);
    expect(pageRows(model)[0]).toEqual([RESIDENT, 0, 2, 0, 8192]);
  });

  it("warns once when the records are refused, draws the mesh plain, and offers them again when a mesh is given back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.noRecords = true;
    await makeHost(port);
    const m = mesh(true), other = mesh(true);
    rows.acquire(m);
    rows.acquire(other);
    frame(3);
    expect(rows.drawn(m)).toBe(false);
    expect(host!.table(CLUSTER_MODEL).data[rowOf(rows.modelOf(m))]).toBe(0);
    expect(port.pages).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("no room");

    // a mesh's rows are given back: the core may have room now
    port.noRecords = false;
    frame();
    expect(rows.drawn(m)).toBe(false);
    rows.release(other);
    frame();
    expect(rows.drawn(m)).toBe(true);
    expect(port.models).toEqual([rows.modelOf(m)]);
  });

  it("shares a mesh's rows between its users, gives them back with the last and has the core forget the model", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(true);
    rows.acquire(m);
    rows.acquire(m);
    frame();
    const model = rows.modelOf(m);
    const before = rows.version;
    rows.release(m);
    expect(rows.modelOf(m)).toBe(model);
    expect(rows.version).toBe(before);
    expect(port.forgotten).toEqual([]);
    rows.release(m);
    expect(rows.modelOf(m)).toBe(0);
    expect(rows.drawn(m)).toBe(false);
    expect(rows.version).not.toBe(before);
    expect(port.forgotten).toEqual([model]);
    frame();
    expect(host!.table(CLUSTER_MODEL).flags[rowOf(model)]! & CLUSTER_MODEL_FLAGS.LIVE).toBe(0);
  });

  it("hands a page over when its bytes are loaded, not before", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(false);
    rows.acquire(m);
    frame(2);
    expect(port.models.length).toBe(1);
    expect(rows.drawn(m)).toBe(false);
    expect(port.pages).toEqual([]);
    (m as { pageBytes: Uint8Array | null }).pageBytes = new Uint8Array(4096 + 8192);
    frame();
    expect(port.pages).toEqual([0, 1]);
    expect(rows.drawn(m)).toBe(true);
  });

  it("hands every page again when the core found its pages' bytes gone, and when its device was replaced", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(true);
    rows.acquire(m);
    frame(2);
    expect(port.pages).toEqual([0, 1]);

    port.losses = 1;
    port.refused.add(1);
    const before = rows.version;
    frame();
    // each page that was in is taken out of the core first, then handed: the fine one is refused this frame
    expect(port.evicted).toEqual([0, 1]);
    expect(port.pages).toEqual([0, 1, 0]);
    expect(rows.version).not.toBe(before);
    expect(pageRows(rows.modelOf(m))).toEqual({ 0: [RESIDENT | PINNED, 2, 1, 1, 4096], 1: [LIVE, 0, 2, 0, 8192] });
    port.refused.clear();
    frame(2);
    expect(port.pages).toEqual([0, 1, 0, 1]);
    expect(port.models.length).toBe(1);

    host!.attachNullDevice();
    frame(2);
    expect(port.evicted).toEqual([0, 1, 0, 1]);
    expect(port.pages).toEqual([0, 1, 0, 1, 0, 1]);
  });
});

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const v = z * side + x;
      positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
      normals.set([0, 1, 0], v * 3);
      uvs.set([x / n, z / n], v * 2);
    }
  }
  const indices = new Uint32Array(n * n * 6);
  for (let z = 0, at = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side, d = c + 1;
      indices.set([a, c, b, b, c, d], at);
      at += 6;
    }
  }
  return { streams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices, groups: [] };
}

let built: ClusterMesh | null = null;

/** A mesh the cluster builder made: several levels, several pages. */
async function builtMesh(): Promise<ClusterMesh> {
  built ??= await buildClusterMesh(bumpy(96), { maxError: 0, attributes: true, minTriangles: 0 });
  return built!;
}

/** The core's `cluster_state` words: pools lost, pages in, models in, the pool's bytes, the bytes used, the version. */
function state(): number[] {
  const buffers = coreBuffers(host!);
  if (!(buffers instanceof HostBuffers)) throw new Error("the host's buffers are not the module's");
  const at = buffers.staged(new Uint8Array(24));
  host!.memory.call.cluster_state(at, 24);
  return Array.from(new Uint32Array(host!.buffer(), at, 6));
}

const padded = (mesh: ClusterMesh): number => Array.from(mesh.pages.byteLength).reduce((sum, bytes) => sum + Math.ceil(bytes / 4) * 4, 0);

describe("cluster records", () => {
  it("packs a built mesh as the block the core's store reads", async () => {
    const m = await builtMesh();
    expect(m.levels).toBeGreaterThan(1);
    expect(m.pages.count).toBeGreaterThan(1);
    const block = clusterRecords(m), f = new Float32Array(block.buffer);
    expect(block.length).toBe(clusterRecordsWords(m));
    expect(Array.from(block.subarray(0, HEADER_WORDS))).toEqual([RECORDS_MAGIC, m.bvh.count, m.groups.count, m.clusters.count, m.pages.count, m.surfaces, 0, 0]);
    // a node slot, a group and a cluster, each where the header's counts put it, with the mesh's own indices
    const slot = NODE_CHILDREN + 1, node = HEADER_WORDS + slot * NODE_SLOT.WORDS;
    expect(block[node + NODE_SLOT.CHILD]).toBe(m.bvh.children[slot]);
    expect(f[node + NODE_SLOT.ERROR]).toBe(m.bvh.errors[slot]);
    expect(Array.from(f.subarray(node + NODE_SLOT.BOX_MAX, node + NODE_SLOT.BOX_MAX + 3))).toEqual(Array.from(m.bvh.boxes.subarray(slot * 6 + 3, slot * 6 + 6)));
    const groups = HEADER_WORDS + m.bvh.count * NODE_CHILDREN * NODE_SLOT.WORDS, g = m.groups.count - 1, group = groups + g * GROUP.WORDS;
    expect(Array.from(block.subarray(group, group + GROUP.WORDS))).toEqual([m.groups.firstCluster[g], m.groups.clusterCount[g], m.groups.page[g], 0]);
    const clusters = groups + m.groups.count * GROUP.WORDS, c = m.clusters.count - 1, cluster = clusters + c * CLUSTER.WORDS;
    expect(Array.from(f.subarray(cluster + CLUSTER.SPHERE, cluster + CLUSTER.SPHERE + 4))).toEqual(Array.from(m.clusters.spheres.subarray(c * 4, c * 4 + 4)));
    const depth = m.groups.depth[m.clusters.group[c]!]!;
    expect(block[cluster + CLUSTER.PACKED]).toBe((m.clusters.triangleCount[c]! | (m.clusters.surface[c]! << 8) | (depth << 24)) >>> 0);
    expect([block[cluster + CLUSTER.VERTEX], block[cluster + CLUSTER.INDEX], block[cluster + CLUSTER.GROUP], block[cluster + CLUSTER.REFINED]]).toEqual([
      m.clusters.vertexOffset[c],
      m.clusters.indexOffset[c],
      m.clusters.group[c],
      m.clusters.refined[c],
    ]);
    const pages = clusters + m.clusters.count * CLUSTER.WORDS, last = m.pages.count - 1;
    expect(Array.from(block.subarray(pages + last * PAGE_WORDS))).toEqual([m.pages.firstGroup[last], m.pages.groupCount[last]]);
  });
});

describe("cluster rows over the core's own port", () => {
  it("hands a built mesh's records and pages to the core: the row's data is the core's token, every page is in its pool", async () => {
    await makeHost();
    expect(rows.refusal).toBeNull();
    const m = await builtMesh();
    expect(state().slice(0, 3)).toEqual([0, 0, 0]);
    rows.acquire(m);
    frame();

    const model = rows.modelOf(m), t = host!.table(CLUSTER_MODEL);
    expect(t.data[rowOf(model)]).not.toBe(0);
    expect(rows.drawn(m)).toBe(true);
    const [lost, pagesIn, models, poolBytes, used] = state();
    expect([lost, pagesIn, models]).toEqual([0, m.pages.count, 1]);
    expect(used).toBe(padded(m));
    expect(poolBytes).toBeGreaterThanOrEqual(used!);
    const p = host!.table(CLUSTER_PAGE);
    for (let at = 1; at < p.flags.length; at++) if ((p.flags[at]! & LIVE) !== 0) expect(p.flags[at]! & CLUSTER_PAGE_FLAGS.RESIDENT).not.toBe(0);

    // a steady frame hands nothing: the core's version stands
    const version = state()[5];
    frame(3);
    expect(state()[5]).toBe(version);

    // the last user gone: the core forgets the model and its pages
    rows.release(m);
    frame();
    expect(state().slice(0, 3)).toEqual([0, 0, 0]);
    expect(state()[4]).toBe(0);
  });

  it("hands the pages again in the frame after a device replaced, so the core finds none of them gone", async () => {
    await makeHost();
    const m = await builtMesh();
    rows.acquire(m);
    frame(2);
    const version = state()[5]!;
    host!.attachNullDevice();
    frame(2);
    const [lost, pagesIn, models, , used, after] = state();
    expect([lost, pagesIn, models]).toEqual([0, m.pages.count, 1]);
    expect(used).toBe(padded(m));
    expect(after).toBeGreaterThan(version);
    expect(rows.drawn(m)).toBe(true);
  });

  it("says the core's words when the core refuses a model's records", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await makeHost();
    const m = await builtMesh();
    // a mesh whose page table names a group it does not have: the core refuses the block
    const broken = { ...m, pages: { ...m.pages, firstGroup: m.pages.firstGroup.map(() => m.groups.count) } } as ClusterMesh;
    rows.acquire(broken);
    frame(2);
    expect(rows.drawn(broken)).toBe(false);
    expect(host!.table(CLUSTER_MODEL).data[rowOf(rows.modelOf(broken))]).toBe(0);
    expect(state().slice(1, 3)).toEqual([0, 0]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/cluster mesh's records did not reach the render core \(.*(group|page|index).*\)/);
    expect(host!.memory.call.cluster_refusals(0, 0)).toBe(1);
  });
});
