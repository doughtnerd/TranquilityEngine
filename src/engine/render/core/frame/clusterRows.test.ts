// Cluster meshes as rows of the render core's cluster model and cluster page tables (ADR 0834, task D8b′), over the
// core's null-device build: each frame's only feed is the rows' `prepare` and `write`, and the tables are read back
// from the host the way the core's cluster plan reads them. The bytes cross through a port: one that takes them, as
// a core with the export will, and the default one, which refuses by name.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ClusterMesh } from "../../../models/clusters/types";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS } from "../abi";
import { CoreHost } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { ClusterRows, NO_CLUSTER_BYTES, type ClusterBytes } from "./clusterRows";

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
});

/** A mesh of two levels: page 0 the coarse level's (group 2), page 1 the fine level's (groups 0 and 1); `loaded` gives it its bytes. */
function mesh(loaded: boolean): ClusterMesh {
  return {
    surfaces: 2,
    levels: 2,
    bvh: { count: 3 },
    groups: { count: 3 },
    clusters: { count: 5 },
    pages: {
      count: 2,
      byteLength: Uint32Array.of(4096, 8192),
      firstGroup: Uint32Array.of(2, 0),
      groupCount: Uint32Array.of(1, 2),
      level: Uint8Array.of(1, 0),
    },
    pageBytes: loaded ? new Uint8Array(4096 + 8192) : null,
  } as unknown as ClusterMesh;
}

/** A port that takes everything, and remembers what it was handed. */
function taking(): ClusterBytes & { records: ClusterBytes["records"]; models: number[]; pages: number[] } {
  const models: number[] = [], pages: number[] = [];
  return {
    refusal: null,
    models,
    pages,
    records: (model) => (models.push(model), 7),
    page: (_page, _mesh, index) => (pages.push(index), true),
  };
}

const rowOf = (handle: number): number => handle & HANDLE_INDEX_MASK;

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

    const p = host!.table(CLUSTER_PAGE);
    const found: Record<number, number[]> = {};
    for (let at = 1; at < p.flags.length; at++) {
      if ((p.flags[at]! & CLUSTER_PAGE_FLAGS.LIVE) === 0) continue;
      expect(p.model[at]).toBe(model);
      found[p.index[at]!] = [p.flags[at]!, p.firstGroup[at]!, p.groupCount[at]!, p.level[at]!, p.bytes[at]!];
    }
    const resident = CLUSTER_PAGE_FLAGS.LIVE | CLUSTER_PAGE_FLAGS.RESIDENT;
    expect(found).toEqual({
      0: [resident | CLUSTER_PAGE_FLAGS.PINNED, 2, 1, 1, 4096], // the coarsest level: pinned
      1: [resident, 0, 2, 0, 8192],
    });

    // nothing more is handed over in a frame where nothing changed
    frame(2);
    expect(port.models.length).toBe(1);
    expect(port.pages.length).toBe(2);
  });

  it("refuses by name with the default port: the rows say what the model is, and it is not drawn by its clusters", async () => {
    await makeHost();
    expect(rows.refusal).toBe(NO_CLUSTER_BYTES.refusal);
    expect(rows.refusal).toContain("cluster bytes");
    const m = mesh(true);
    rows.acquire(m);
    frame(2);

    const model = rows.modelOf(m);
    expect(model).not.toBe(0);
    const t = host!.table(CLUSTER_MODEL), row = rowOf(model);
    expect(t.flags[row]).toBe(CLUSTER_MODEL_FLAGS.LIVE);
    expect(t.data[row]).toBe(0);
    expect(rows.drawn(m)).toBe(false);
    const p = host!.table(CLUSTER_PAGE);
    for (let at = 1; at < p.flags.length; at++) expect(p.flags[at]! & CLUSTER_PAGE_FLAGS.RESIDENT).toBe(0);
  });

  it("shares a mesh's rows between its users and gives them back with the last", async () => {
    await makeHost(taking());
    const m = mesh(true);
    rows.acquire(m);
    rows.acquire(m);
    frame();
    const model = rows.modelOf(m);
    const before = rows.version;
    rows.release(m);
    expect(rows.modelOf(m)).toBe(model);
    expect(rows.version).toBe(before);
    rows.release(m);
    expect(rows.modelOf(m)).toBe(0);
    expect(rows.drawn(m)).toBe(false);
    expect(rows.version).not.toBe(before);
    frame();
    expect(host!.table(CLUSTER_MODEL).flags[rowOf(model)]! & CLUSTER_MODEL_FLAGS.LIVE).toBe(0);
  });

  it("hands a page over when its bytes are loaded, not before", async () => {
    const port = taking();
    await makeHost(port);
    const m = mesh(false);
    rows.acquire(m);
    frame(2);
    expect(rows.drawn(m)).toBe(true);
    expect(port.pages).toEqual([]);
    (m as { pageBytes: Uint8Array | null }).pageBytes = new Uint8Array(4096 + 8192);
    frame();
    expect(port.pages).toEqual([0, 1]);
  });
});
