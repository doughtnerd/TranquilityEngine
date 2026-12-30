// Cluster meshes as rows of the render core's cluster model and cluster page tables (ADR 0834, tasks D8b′ and D8b″),
// over the core's null-device build: each frame's only feed is the rows' `prepare` and `write`, and the tables are
// read back from the host the way the core's cluster plan reads them. The bytes cross through a port: one that
// remembers what it was handed (and can refuse), and the core's own (`cluster_records`, `cluster_page`), with a mesh
// the cluster builder made, whose state is read back from the core (`cluster_state`).
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { ClusterMesh } from "../../../models/clusters/types";
import type { LodSource } from "../../../models/lod/generate";
import { CLUSTER, GROUP, NODE_CHILDREN, NODE_SLOT } from "../../clusters/layout";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS, STATUS_OK } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost, type FrameCapacities } from "../CoreHost";
import { providePipelines } from "../corePipelines";
import type { CoreFeed } from "../feeds";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { provideWorkerCalls, type ClusterRefusal, type ClusterWord, type WorkerCalls } from "../workerCalls";
import { clusterRecords, clusterRecordsWords, HEADER_WORDS, PAGE_WORDS, RECORDS_MAGIC } from "./clusterRecords";
import { ClusterRows, CoreClusterBytes, FETCHES, GRACE, PAGE_FULL, PAGE_LATER, PAGE_TAKEN, type ClusterBytes } from "./clusterRows";

let host: CoreHost | null = null;
let rows: ClusterRows;
/** The rows the host's feed prepares and writes. */
let holder: { rows: ClusterRows | null } = { rows: null };
let frameNo = 0;
/** What the pages in the core are to stay under, in bytes; none when undefined (`write`'s argument left out). */
let budget: number | undefined;
/** The views' error threshold, in pixels; none said when undefined (`write`'s second argument left out). */
let threshold: number | undefined;
/** The cameras a frame draws. */
let cameras = 1;
/** What the core says of its pipelines (`corePipelines.ts`): the mark a row writer takes, and the last whose pipelines are made. */
let pipelines = { mark: 0, settled: 0 };
/** The frames until the first mesh of a device is drawn by clusters, its pages in, where the pipelines are made at once. */
const TO_KERNELS = 3;

async function makeHost(bytes?: ClusterBytes): Promise<void> {
  holder = { rows: null };
  const feed: CoreFeed = {
    part: null,
    prepare: (_h, c) => holder.rows?.prepare(c, 0, cameras),
    write: () => (threshold !== undefined ? holder.rows?.write(budget, threshold) : budget === undefined ? holder.rows?.write() : holder.rows?.write(budget)),
    apply() {},
    detach() {},
  };
  host = await CoreHost.create([feed], { device: "null", wholeFrame: true });
  host.attachNullDevice();
  // (no frame here has a view, and most run none of the core's own: whether its pipelines are made is said in its place)
  providePipelines(host, { mark: () => pipelines.mark, settled: () => pipelines.settled });
  rows = bytes === undefined ? new ClusterRows(host) : new ClusterRows(host, bytes);
  holder.rows = rows;
}

function frame(count = 1): void {
  for (let i = 0; i < count; i++) host!.frame({ frame: ++frameNo, dt: 1 / 60, time: frameNo / 60, origin: [0, 0, 0] });
}

beforeEach(() => {
  frameNo = 0;
  budget = undefined;
  threshold = undefined;
  cameras = 1;
  pipelines = { mark: 0, settled: 0 };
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
      // the fine page's groups were made into the coarse page's: it depends on it
      dependencyStart: fineFirst ? Uint32Array.of(0, 1, 1) : Uint32Array.of(0, 0, 1),
      dependencies: fineFirst ? Uint32Array.of(1) : Uint32Array.of(0),
    },
    pageBytes: loaded ? new Uint8Array(4096 + 8192) : null,
  } as unknown as ClusterMesh;
}

const PAGE = 4096;

/** A read of a page asked of a {@link Source}: `land` answers it. */
interface Read {
  page: number;
  land(bytes: Uint8Array | null): void;
}

/** A mesh's pages by reads that the test answers. */
interface Source {
  reads: Read[];
  read: NonNullable<ClusterMesh["pageSource"]>["read"];
}

function source(): Source {
  const s: Source = { reads: [], read: (page, tag, landed) => void s.reads.push({ page, land: (bytes) => landed(tag, bytes) }) };
  return s;
}

/**
 * A mesh of three levels, by its shape alone, each page {@link PAGE} bytes: page 0 is the coarsest level (the root),
 * page 1 the level below (it depends on page 0), pages 2 and 3 the finest (each depends on page 1). Its bytes are in
 * memory, each page filled with its index plus 1, unless it is given a source to read them from.
 */
function tall(from?: Source): ClusterMesh {
  const bytes = new Uint8Array(4 * PAGE);
  for (let i = 0; i < 4; i++) bytes.fill(i + 1, i * PAGE, (i + 1) * PAGE);
  return {
    surfaces: 1,
    levels: 3,
    bvh: { count: 3 },
    groups: { count: 5 },
    clusters: { count: 9 },
    pages: {
      count: 4,
      byteOffset: Uint32Array.of(0, PAGE, 2 * PAGE, 3 * PAGE),
      byteLength: Uint32Array.of(PAGE, PAGE, PAGE, PAGE),
      firstGroup: Uint32Array.of(4, 2, 0, 1),
      groupCount: Uint32Array.of(1, 2, 1, 1),
      level: Uint8Array.of(2, 1, 0, 0),
      dependencyStart: Uint32Array.of(0, 0, 1, 2, 3),
      dependencies: Uint32Array.of(0, 1, 1),
    },
    pageBytes: from === undefined ? bytes : null,
    ...(from === undefined ? {} : { pageSource: from }),
  } as unknown as ClusterMesh;
}

interface Port extends ClusterBytes {
  models: number[];
  pages: number[];
  /** The first byte of each page handed, and how many bytes it was. */
  handed: number[][];
  evicted: number[];
  forgotten: number[];
  /** Pages it does not take now (handed again the next frame), by index; whether it refuses records; what `state` answers. */
  refused: Set<number>;
  noRecords: boolean;
  losses: number;
  marks: number;
  wanted: number;
  /** The bytes of pages its pool holds at most (a page past them is answered `PAGE_FULL`), and the bytes in it. */
  room: number;
  held: number;
  /** What `limit` answers, and how many times it was asked. */
  limitBytes: number;
  limits: number;
  /** Every page handed, taken or not. */
  asked: number;
  /** The thresholds it was handed. */
  thresholds: number[];
  /** The pages it took whose write the device refused after, as `unwritten` names them, until they are taken out. */
  gone: [model: number, page: number][];
}

/** A port that takes what it is not told to refuse, and remembers what it was handed. */
function taking(): Port {
  const sizes = new Map<string, number>();
  const port: Port = {
    refusal: null,
    models: [],
    pages: [],
    handed: [],
    evicted: [],
    forgotten: [],
    refused: new Set(),
    noRecords: false,
    losses: 0,
    marks: 0,
    wanted: 0,
    room: Infinity,
    held: 0,
    limitBytes: Infinity,
    limits: 0,
    asked: 0,
    thresholds: [],
    gone: [],
    records: (model) => (port.noRecords ? 0 : (port.models.push(model), 7)),
    page: (model, index, bytes) => {
      port.asked++;
      if (port.refused.has(index)) return PAGE_LATER;
      if (port.held + bytes.byteLength > port.room) return PAGE_FULL;
      port.held += bytes.byteLength;
      sizes.set(`${model}:${index}`, bytes.byteLength);
      port.pages.push(index);
      port.handed.push([bytes[0]!, bytes.byteLength]);
      return PAGE_TAKEN;
    },
    evict: (model, index) => {
      port.held -= sizes.get(`${model}:${index}`) ?? 0;
      sizes.delete(`${model}:${index}`);
      port.gone = port.gone.filter(([row, page]) => row !== (model & HANDLE_INDEX_MASK) || page !== index);
      port.evicted.push(index);
    },
    limit: () => (port.limits++, port.limitBytes),
    threshold: (pixels) => void port.thresholds.push(pixels),
    forget: (model) => void port.forgotten.push(model),
    state: (out) => {
      out.lost = port.losses;
      out.marks = port.marks;
      out.wanted = port.wanted;
      out.unwritten = port.gone.length;
    },
    unwritten: (out) => {
      const pairs = port.gone.slice(0, out.length / 2);
      out.set(pairs.flat());
      return pairs.length;
    },
    why: () => "no room",
  };
  return port;
}

/**
 * The core's marks of frame `frame`, as its frame writes them in the page rows of `mesh` and says them in its state:
 * the pages `wanted` and the pages `drawn`, by page index.
 */
function mark(port: { marks: number; wanted: number }, mesh: ClusterMesh, frame: number, wanted: number[], drawn: number[]): void {
  const p = host!.table(CLUSTER_PAGE), model = rows.modelOf(mesh);
  for (let at = 1; at < p.flags.length; at++) {
    if ((p.flags[at]! & CLUSTER_PAGE_FLAGS.LIVE) === 0 || p.model[at] !== model) continue;
    if (wanted.includes(p.index[at]!)) p.wanted[at] = frame;
    if (drawn.includes(p.index[at]!)) p.drawn[at] = frame;
  }
  port.marks = frame;
  port.wanted = wanted.length;
}

/** The page row of `mesh`'s page `index`. */
function pageRow(mesh: ClusterMesh, index: number): number {
  const p = host!.table(CLUSTER_PAGE), model = rows.modelOf(mesh);
  for (let at = 1; at < p.flags.length; at++) {
    if ((p.flags[at]! & CLUSTER_PAGE_FLAGS.LIVE) !== 0 && p.model[at] === model && p.index[at] === index) return at;
  }
  throw new Error(`the mesh has no page ${index}`);
}

/** Whether each page of the model is flagged resident, by page index. */
function resident(model: number): boolean[] {
  const p = host!.table(CLUSTER_PAGE), found: boolean[] = [];
  for (let at = 1; at < p.flags.length; at++) {
    if ((p.flags[at]! & CLUSTER_PAGE_FLAGS.LIVE) !== 0 && p.model[at] === model) found[p.index[at]!] = (p.flags[at]! & CLUSTER_PAGE_FLAGS.RESIDENT) !== 0;
  }
  return found;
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
    frame(TO_KERNELS);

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
    frame(TO_KERNELS);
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

describe("cluster rows: streaming", () => {
  it("hands a mesh in memory its pages coarsest first while the budget has room, each page its own bytes", async () => {
    const port = taking();
    await makeHost(port);
    budget = 2 * PAGE;
    const m = tall();
    rows.acquire(m);
    frame(TO_KERNELS);
    // the root and the level under it fill the budget: the finest pages stay out
    expect(port.pages).toEqual([0, 1]);
    expect(port.handed).toEqual([[1, PAGE], [2, PAGE]]);
    expect(resident(rows.modelOf(m))).toEqual([true, true, false, false]);
    expect(rows.drawn(m)).toBe(true);
    // a root is handed whatever the budget
    budget = 0;
    const other = tall();
    rows.acquire(other);
    frame(2);
    expect(port.pages).toEqual([0, 1, 0]);
    expect(rows.drawn(other)).toBe(true);
    expect(resident(rows.modelOf(other))).toEqual([true, false, false, false]);
  });

  it("hands a page the core's marks wanted, and makes room by taking out the page drawn longest ago", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 2 * PAGE;
    const m = tall();
    rows.acquire(m);
    frame(2);
    const model = rows.modelOf(m);
    expect(port.pages).toEqual([0, 1]);

    // page 2 wanted with the budget full: page 1 was placed too lately to go (its `drawn` is of no frame it was in), so
    // the page is not placed, and a warning says so once
    mark(port, m, 5, [2], [0, 1]);
    frame();
    expect(port.pages).toEqual([0, 1]);
    expect(port.evicted).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/cluster pages a view wanted found no room within the quality tier's clusterMemory/);
    // the same marks again ask for nothing: a page is asked for when the core's marks step
    frame(3);
    expect(port.pages).toEqual([0, 1]);

    // room for one more: the next marks that want it place it
    budget = 3 * PAGE;
    mark(port, m, 9, [2], [0, 1]);
    frame();
    expect(port.pages).toEqual([0, 1, 2]);
    expect(port.handed[2]).toEqual([3, PAGE]);
    expect(resident(model)).toEqual([true, true, true, false]);

    // page 3 wanted, the budget full again. Long after page 2 was placed, the marks draw pages 0 and 1 and not page 2:
    // page 2 goes (page 1 holds nothing else, but the latest marks drew it; page 0 is a root)
    frame(10);
    mark(port, m, 30, [3], [0, 1]);
    frame();
    expect(port.evicted).toEqual([2]);
    expect(port.pages).toEqual([0, 1, 2, 3]);
    expect(resident(model)).toEqual([true, true, false, true]);

    // a lower budget is met as soon as a page may go: page 3, which no marks drew, once it has been in long enough;
    // page 1 then holds nothing and goes when the marks stop drawing it; the root never does
    budget = PAGE;
    frame(10);
    mark(port, m, 50, [], [0, 1]);
    frame();
    expect(port.evicted).toEqual([2, 3]);
    mark(port, m, 60, [], [0]);
    frame();
    expect(port.evicted).toEqual([2, 3, 1]);
    mark(port, m, 70, [], []);
    frame(3);
    expect(port.evicted).toEqual([2, 3, 1]);
    expect(resident(model)).toEqual([true, false, false, false]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("asks for the pages a wanted page depends on first", async () => {
    const port = taking();
    await makeHost(port);
    budget = PAGE; // the root alone
    const m = tall();
    rows.acquire(m);
    frame(2);
    expect(port.pages).toEqual([0]);
    budget = 4 * PAGE;
    // page 3 is wanted and page 1, which it depends on, is out: page 1 is handed, and page 3 by the marks after
    mark(port, m, 5, [3], [0]);
    frame();
    expect(port.pages).toEqual([0, 1]);
    mark(port, m, 6, [3], [0]);
    frame();
    expect(port.pages).toEqual([0, 1, 3]);
  });

  it("reads a mesh's pages from its source: the roots at once, the rest as the marks want them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    const from = source();
    const m = tall(from);
    const page = (index: number): Uint8Array => new Uint8Array(PAGE).fill(index + 1);
    rows.acquire(m);
    frame(2);
    // the root is being read, once: the mesh is not drawn by its clusters until it is in
    expect(from.reads.map((read) => read.page)).toEqual([0]);
    expect(rows.drawn(m)).toBe(false);
    expect(port.pages).toEqual([]);
    const before = rows.version;
    from.reads[0]!.land(page(0));
    frame();
    expect(port.pages).toEqual([0]);
    expect(port.handed).toEqual([[1, PAGE]]);
    expect(rows.drawn(m)).toBe(true);
    expect(rows.version).not.toBe(before);
    // nothing else is read until the core's marks want a page
    frame(2);
    expect(from.reads.length).toBe(1);

    // pages 2 and 3 wanted: page 1, which they depend on, is read; a page being read is not read twice
    mark(port, m, 5, [2, 3], [0]);
    frame();
    mark(port, m, 6, [2, 3], [0]);
    frame();
    expect(from.reads.map((read) => read.page)).toEqual([0, 1]);
    from.reads[1]!.land(page(1));
    mark(port, m, 7, [2, 3], [0]);
    frame();
    expect(port.pages).toEqual([0, 1]);
    expect(from.reads.map((read) => read.page)).toEqual([0, 1, 2, 3]);

    // a read that fails leaves its page out, with a warning, and is not started again by later marks
    from.reads[2]!.land(null);
    from.reads[3]!.land(page(3));
    // a source that answers a read twice is not listened to the second time
    from.reads[3]!.land(page(0));
    frame();
    expect(port.pages).toEqual([0, 1, 3]);
    expect(port.handed[2]).toEqual([4, PAGE]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("page could not be read");
    mark(port, m, 9, [2], [0, 1, 3]);
    frame(2);
    expect(from.reads.length).toBe(4);
    expect(resident(rows.modelOf(m))).toEqual([true, true, false, true]);
  });

  it("leaves a mesh plain when its root cannot be read, and reads again once every page is handed again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    const from = source();
    const m = tall(from);
    rows.acquire(m);
    frame();
    from.reads[0]!.land(null);
    frame(3);
    expect(rows.drawn(m)).toBe(false);
    expect(from.reads.length).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("coarsest page could not be read");
    // the device replaced: every page again, the failed read among them
    host!.attachNullDevice();
    frame();
    expect(from.reads.length).toBe(2);
    from.reads[1]!.land(new Uint8Array(PAGE));
    frame(TO_KERNELS);
    expect(rows.drawn(m)).toBe(true);
  });

  it("does not hand over a page that lands after its mesh was given back, or whose dependency went meanwhile", async () => {
    const port = taking();
    await makeHost(port);
    const from = source();
    const m = tall(from);
    rows.acquire(m);
    frame();
    rows.release(m);
    from.reads[0]!.land(new Uint8Array(PAGE));
    frame(2);
    expect(port.pages).toEqual([]);

    // held again: page 1 is read while every page is handed again (the core lost its pool), and lands with its root out
    rows.acquire(m);
    frame();
    from.reads[1]!.land(new Uint8Array(PAGE));
    frame();
    expect(port.pages).toEqual([0]);
    mark(port, m, 5, [1], [0]);
    frame();
    expect(from.reads.map((read) => read.page)).toEqual([0, 0, 1]);
    port.losses = 1;
    frame(); // the root is out, and being read again
    from.reads[2]!.land(new Uint8Array(PAGE));
    frame();
    expect(port.pages).toEqual([0]);
    expect(rows.drawn(m)).toBe(false);
    from.reads[3]!.land(new Uint8Array(PAGE));
    frame();
    expect(port.pages).toEqual([0, 0]);
    expect(rows.drawn(m)).toBe(true);
  });

  it("reads sixteen pages at once at most", async () => {
    const port = taking();
    await makeHost(port);
    const from = source();
    const meshes = Array.from({ length: FETCHES + 2 }, () => tall(from));
    for (const m of meshes) rows.acquire(m);
    frame(2);
    expect(from.reads.length).toBe(FETCHES);
    for (const read of from.reads.slice(0, 3)) read.land(new Uint8Array(PAGE));
    frame();
    // the three landed are handed, and the two roots that waited for a slot are read
    expect(port.pages).toEqual([0, 0, 0]);
    expect(from.reads.length).toBe(FETCHES + 2);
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

/**
 * The core's `cluster_state` words: pools lost, pages in, models in, the pool's bytes, the bytes used, the version;
 * then the frame of the latest marks read back and the pages they had drawn and wanted.
 */
function state(): number[] {
  const buffers = coreBuffers(host!);
  if (!(buffers instanceof HostBuffers)) throw new Error("the host's buffers are not the module's");
  const at = buffers.staged(new Uint8Array(36));
  host!.memory.call.cluster_state(at, 36);
  return Array.from(new Uint32Array(host!.buffer(), at, 9));
}

const padded = (mesh: ClusterMesh): number => Array.from(mesh.pages.byteLength).reduce((sum, bytes) => sum + Math.ceil(bytes / 4) * 4, 0);

describe("cluster rows: the core's pool (K3)", () => {
  it("does not hand again a page the pool had no room for until a page leaves, and takes one out for a page a view wants", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.room = 3 * PAGE; // the pool holds three of the mesh's four pages, whatever the budget
    await makeHost(port);
    const m = tall();
    rows.acquire(m);
    frame(2);
    // the root, the level under it and one of the finest are in; the other found the pool full
    expect(port.pages).toEqual([0, 1, 2]);
    expect(port.asked).toBe(4);
    // nothing changed: the page is not copied over and refused again, frame after frame
    frame(12);
    expect(port.asked).toBe(4);
    expect(port.evicted).toEqual([]);

    // a view wants it, and draws pages 0 and 1 and not page 2: page 2 is taken out and page 3 goes in
    mark(port, m, 30, [3], [0, 1]);
    frame();
    expect(port.evicted).toEqual([2]);
    expect(port.pages).toEqual([0, 1, 2, 3]);
    expect(resident(rows.modelOf(m))).toEqual([true, true, false, true]);
    expect(port.asked).toBe(5);

    // page 2 wanted again while the marks draw every page that is in: it is offered once (a page left since the pool
    // was last full), nothing may go, so it stays out (the mesh draws its coarser clusters there), which is said
    // once, by the pool; the marks after want it still, and it is not offered again
    frame(10);
    mark(port, m, 50, [2], [0, 1, 3]);
    frame();
    expect(port.asked).toBe(6);
    mark(port, m, 51, [2], [0, 1, 3]);
    frame(3);
    mark(port, m, 55, [2], [0, 1, 3]);
    frame(3);
    expect(port.asked).toBe(6);
    expect(port.evicted).toEqual([2]);
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/cluster pages a view wanted found no room in the render core's cluster pool/);
  });

  it("keeps the pages within the pool's limit when the tier's budget is larger, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.limitBytes = port.room = 2 * PAGE;
    await makeHost(port);
    budget = 4 * PAGE; // the tier's: room for the whole mesh
    const m = tall();
    rows.acquire(m);
    frame(2);
    // the budget in effect is the pool's: the root and the level under it, and nothing is offered past them
    expect(port.pages).toEqual([0, 1]);
    expect(port.asked).toBe(2);
    frame(6);
    expect(port.asked).toBe(2);
    expect(port.limits).toBe(1);
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/the quality tier's clusterMemory \(\d+ MB\) is more than the render core's cluster pool holds on this device/);

    // a page a view wants finds no room within the limit and nothing may go (the marks draw both pages): the port is
    // not asked, and what is said names the pool, not the tier's budget
    frame(10);
    mark(port, m, 30, [2], [0, 1]);
    frame();
    expect(port.asked).toBe(2);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1]![0])).toMatch(/cluster pages a view wanted found no room in the render core's cluster pool/);

    // a device replaced whose bindings are larger: the limit is asked again, every page is handed again, all four fit
    port.limitBytes = port.room = 4 * PAGE;
    host!.attachNullDevice();
    frame(2);
    expect(port.limits).toBe(2);
    expect(port.pages).toEqual([0, 1, 0, 1, 2, 3]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("leaves a mesh plain whose coarsest page finds no room in the pool, says so once, and hands it once a page left", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.room = PAGE;
    await makeHost(port);
    const first = tall(), second = tall();
    rows.acquire(first);
    frame(TO_KERNELS);
    expect(rows.drawn(first)).toBe(true);
    rows.acquire(second);
    frame(8);
    // the pool refused the first mesh's page 1, a page the root's size, and none has left: the second mesh's root is
    // not copied over to be refused frame after frame; it draws plain
    expect(rows.drawn(second)).toBe(false);
    expect(port.pages).toEqual([0]);
    expect(port.asked).toBe(2);
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/a cluster mesh's coarsest pages found no room in the render core's cluster pool.*it draws as a plain mesh/);
    // the first mesh is given back: its page leaves, and the root goes in
    rows.release(first);
    port.held = 0; // (the port's `forget` took the model's pages out)
    frame(2);
    expect(rows.drawn(second)).toBe(true);
    expect(port.pages).toEqual([0, 0]);
  });

  it("hands a page the core did not take this frame again the next, as before", async () => {
    const port = taking();
    await makeHost(port);
    const m = tall();
    port.refused.add(1);
    rows.acquire(m);
    frame(3);
    // the root is in; page 1 is offered each frame (the core's staging empties with its frame)
    expect(port.pages).toEqual([0]);
    expect(port.asked).toBe(1 + 3);
    port.refused.clear();
    frame(2);
    expect(port.pages).toEqual([0, 1, 2, 3]);
  });
});

describe("cluster rows: a page is never placed without its dependencies (K21)", () => {
  /**
   * Two regions, A and B, each {@link PAGE} bytes a page: page 0 is the root (a cluster a region), pages 1 and 2 the
   * level below (A's and B's), page 3 the finest, both regions'. It depends on both pages it was made from.
   */
  function joined(): ClusterMesh {
    const m = tall();
    const pages = { ...m.pages, level: Uint8Array.of(2, 1, 1, 0), dependencyStart: Uint32Array.of(0, 0, 1, 2, 4), dependencies: Uint32Array.of(0, 0, 1, 2) };
    return { ...m, pages } as ClusterMesh;
  }
  /** Each cluster of {@link joined}: its page, its region, and the page of the group that refines it (-1: none). */
  const CLUSTERS: [page: number, region: string, finer: number][] = [
    [0, "A", 1],
    [0, "B", 2],
    [1, "A", 3],
    [2, "B", 3],
    [3, "A", -1],
    [3, "B", -1],
  ];
  /**
   * What a cut draws with every error seen (the kernels' rule: a cluster of a page that is in is drawn unless the
   * group that refines it is in): the regions, one entry a cluster drawn. Each region once is the surface; twice, two
   * surfaces drawn over each other.
   */
  const cut = (inCore: boolean[]): string[] => CLUSTERS.filter(([page, , finer]) => inCore[page] && !(finer >= 0 && inCore[finer])).map(([, region]) => region);

  it("keeps the pages a wanted page depends on when room is made for it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 3 * PAGE;
    const m = joined();
    rows.acquire(m);
    frame(12);
    expect(port.pages).toEqual([0, 1, 2]);
    // a view near A wants page 3 and draws nothing of B: page 2 is undrawn, held by no page and past its grace, the
    // one page that may go, and page 3 depends on it
    mark(port, m, 20, [3], [0, 1]);
    frame();
    const inCore = resident(rows.modelOf(m));
    expect(cut(inCore).sort()).toEqual(["A", "B"]);
    expect(inCore).toEqual([true, true, true, false]);
    expect(port.evicted).toEqual([]);

    // with another page that may go, that one goes, whatever was drawn longer ago
    budget = 4 * PAGE;
    const other = mesh(true);
    other.pages.byteOffset.set([0, 0]);
    other.pages.byteLength.set([0, PAGE]);
    rows.acquire(other);
    frame(12);
    expect(port.pages).toEqual([0, 1, 2, 0, 1]);
    // (drawn later than page 2 ever was: by its frame alone page 2 would go first)
    host!.table(CLUSTER_PAGE).drawn[pageRow(other, 1)] = 30;
    mark(port, m, 40, [3], [0, 1]);
    frame();
    expect(port.evicted).toEqual([1]);
    expect(resident(rows.modelOf(other))).toEqual([true, false]);
    expect(resident(rows.modelOf(m))).toEqual([true, true, true, true]);
    expect(cut(resident(rows.modelOf(m))).sort()).toEqual(["A", "B"]);
  });
});

describe("cluster rows: what goes for a page that does not fit (K23)", () => {
  /** {@link mesh} with a finer page of `size` bytes. */
  function large(size: number, from?: Source): ClusterMesh {
    const m = mesh(from === undefined);
    m.pages.byteOffset.set([0, PAGE]);
    m.pages.byteLength.set([PAGE, size]);
    return (from === undefined ? { ...m, pageBytes: new Uint8Array(PAGE + size) } : { ...m, pageSource: from }) as ClusterMesh;
  }

  it("takes nothing out for a page that all that may go leaves too little room for", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 5 * PAGE;
    const cache = tall(), m = large(4 * PAGE);
    rows.acquire(cache);
    frame();
    rows.acquire(m);
    frame(12);
    expect(port.pages).toEqual([0, 1, 2, 3, 0]);
    // the camera turned to the other mesh: pages 1, 2 and 3 of the first may go, three pages where four are wanted
    for (let n = 20; n < 24; n++) {
      mark(port, m, n, [1], [0]);
      frame();
    }
    expect(port.evicted).toEqual([]);
    expect(port.asked).toBe(5);
    expect(resident(rows.modelOf(cache))).toEqual([true, true, true, true]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/within the quality tier's clusterMemory/);
    // a budget they do leave room in: all three go (the finest first), and the page is in
    budget = 6 * PAGE;
    mark(port, m, 30, [1], [0]);
    frame();
    expect(port.evicted).toEqual([2, 3, 1]);
    expect(resident(rows.modelOf(m))).toEqual([true, true]);
  });

  it("reads no page that would find no room once it landed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 5 * PAGE;
    const from = source(), m = large(4 * PAGE, from), cache = tall();
    rows.acquire(cache);
    rows.acquire(m);
    frame();
    from.reads[0]!.land(new Uint8Array(PAGE));
    frame(12);
    for (let n = 20; n < 24; n++) {
      mark(port, m, n, [1], [0]);
      frame();
      from.reads[from.reads.length - 1]!.land(new Uint8Array(4 * PAGE));
      frame();
    }
    expect(from.reads.map((read) => read.page)).toEqual([0]);
    expect(port.evicted).toEqual([]);
  });

  it("counts the pages whose reads travel as in: no more are read than find room once they land (K31)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 3 * PAGE;
    const from = source(), m = tall(from);
    rows.acquire(m);
    frame();
    from.reads[0]!.land(new Uint8Array(PAGE));
    mark(port, m, 20, [1], [0]);
    frame(2);
    from.reads[1]!.land(new Uint8Array(PAGE));
    frame();
    // room for one page more, and two are wanted
    mark(port, m, 21, [2, 3], [0, 1]);
    frame();
    expect(from.reads.map((read) => read.page)).toEqual([0, 1, 2]);
    mark(port, m, 22, [2, 3], [0, 1]);
    frame();
    expect(from.reads).toHaveLength(3);
    // the read fails: its room is another's
    from.reads[2]!.land(null);
    mark(port, m, 23, [2, 3], [0, 1]);
    frame();
    expect(from.reads.map((read) => read.page)).toEqual([0, 1, 2, 3]);
    from.reads[3]!.land(new Uint8Array(PAGE));
    frame();
    expect(resident(rows.modelOf(m))).toEqual([true, true, false, true]);
    expect(port.evicted).toEqual([]);
  });

  it("counts them for a root too: it is read when it finds room once they landed, and none is said while they travel (K32)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.limitBytes = port.room = PAGE;
    await makeHost(port);
    const [a, b] = [source(), source()], [first, second] = [tall(a), tall(b)];
    rows.acquire(first);
    rows.acquire(second);
    frame(3);
    // the pool holds one of the two roots
    expect([a.reads.length, b.reads.length]).toEqual([1, 0]);
    expect(warn).not.toHaveBeenCalled();
    a.reads[0]!.land(new Uint8Array(PAGE));
    frame(3);
    expect(rows.drawn(first)).toBe(true);
    expect(b.reads).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    // the room is the second's once the first is gone, and so it is when a read fails
    rows.release(first);
    port.held = 0; // (the port's `forget` took the model's pages out)
    frame();
    expect(b.reads).toHaveLength(1);
    const c = source();
    rows.acquire(tall(c));
    frame(2);
    expect(c.reads).toHaveLength(0);
    b.reads[0]!.land(null);
    frame(2);
    expect(c.reads).toHaveLength(1);
    expect(port.asked).toBe(1);
  });

  it("takes nothing out for a root that all that may go leaves too little room for in the pool", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.limitBytes = port.room = 5 * PAGE;
    await makeHost(port);
    const cache = tall();
    rows.acquire(cache);
    frame(12);
    // pages 2 and 3 may go; the root is three pages, and one page is free
    mark(port, cache, 20, [], [0, 1]);
    frame();
    const m = mesh(true);
    m.pages.byteLength.set([4 * PAGE, 0]);
    rows.acquire({ ...m, pageBytes: new Uint8Array(4 * PAGE) } as ClusterMesh);
    frame(4);
    expect(port.evicted).toEqual([]);
    expect(resident(rows.modelOf(cache))).toEqual([true, true, true, true]);
  });
});

describe("cluster rows: a page the port took whose write the device refused (K28)", () => {
  const row = (m: ClusterMesh): number => rows.modelOf(m) & HANDLE_INDEX_MASK;

  it("counts it out with the pages that rest on it, and does not hand it again until every page is", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    const m = tall(), other = tall();
    rows.acquire(m, "Rock");
    rows.acquire(other);
    frame(TO_KERNELS);
    expect(resident(rows.modelOf(m))).toEqual([true, true, true, true]);
    const { version } = rows;
    port.gone = [[row(m), 1]];
    frame();
    expect(resident(rows.modelOf(m))).toEqual([true, false, false, false]);
    expect(resident(rows.modelOf(other))).toEqual([true, true, true, true]);
    expect(port.evicted).toEqual([2, 3, 1]);
    expect(port.gone).toEqual([]);
    expect(rows.drawn(m)).toBe(true);
    expect(rows.version).toBe(version);
    expect(warn.mock.calls.map(([text]) => String(text)).filter((text) => text.includes("\"Rock\""))).toHaveLength(1);
    // wanted, it is neither handed nor read again, nor are the pages that rest on it
    const { asked } = port;
    for (let n = 20; n < 23; n++) {
      mark(port, m, n, [1, 2, 3], [0]);
      frame();
    }
    expect(port.asked).toBe(asked);
    // a device replaced: every page again
    host!.attachNullDevice();
    frame();
    expect(resident(rows.modelOf(m))).toEqual([true, true, true, true]);
  });

  it("draws the mesh plain when it is a root, and frees the budget of all of its pages", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    budget = 5 * PAGE;
    const m = tall();
    rows.acquire(m);
    frame();
    const { version } = rows;
    // more than one answer holds, in no order of theirs
    port.gone = [3, 0, 2].map((page) => [row(m), page]);
    frame();
    expect(rows.drawn(m)).toBe(false);
    expect(rows.version).not.toBe(version);
    expect(resident(rows.modelOf(m))).toEqual([false, false, false, false]);
    expect(port.held).toBe(0);
    const other = tall();
    rows.acquire(other);
    frame(3);
    expect(resident(rows.modelOf(other))).toEqual([true, true, true, true]);
    expect(rows.drawn(m)).toBe(false);
  });

  it("drops every page of more than one answer of the core's", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    const meshes = Array.from({ length: 40 }, () => tall());
    for (const m of meshes) rows.acquire(m);
    frame();
    port.gone = meshes.map((m) => [row(m), 3]);
    frame();
    for (const m of meshes) expect(resident(rows.modelOf(m))).toEqual([true, true, true, false]);
  });
});

describe("cluster rows: a refusal that is not the pool's (K25)", () => {
  it("hands a page again to a replaced device's pool, whatever the last one refused", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.room = 0;
    await makeHost(port);
    const m = tall();
    rows.acquire(m);
    frame(3);
    expect(port.asked).toBe(1);
    // nothing was in, so nothing leaves with the device
    port.room = Infinity;
    host!.attachNullDevice();
    frame(TO_KERNELS);
    expect(rows.drawn(m)).toBe(true);
    expect(port.pages).toEqual([0, 1, 2, 3]);
  });

  it("does not take a module with no memory for a page for a full pool: the page is handed again, and it is said once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await makeHost();
    const m = await builtMesh();
    const buffers = coreBuffers(host!);
    if (!(buffers instanceof HostBuffers)) throw new Error("the host's buffers are not the module's");
    const staged = buffers.staged.bind(buffers), least = Math.min(...m.pages.byteLength);
    // (the records' block is the one larger than any page)
    const records = clusterRecordsWords(m) * 4, sizes = new Set(m.pages.byteLength);
    expect(sizes.has(records)).toBe(false);
    const none = vi.spyOn(buffers, "staged").mockImplementation((bytes) => (bytes.byteLength >= least && sizes.has(bytes.byteLength) ? 0 : staged(bytes)));
    rows.acquire(m);
    frame(3);
    expect(rows.drawn(m)).toBe(false);
    none.mockRestore();
    // memory came back: no page left the pool, and none has to
    frame();
    expect(rows.drawn(m)).toBe(true);
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/no memory/);
  });
});

describe("cluster rows: a root that can never be placed (K17)", () => {
  /** {@link tall}'s four pages as two levels: pages 0 and 1 the roots, pages 2 and 3 the finest, one on each. */
  function twoRoots(from?: Source): ClusterMesh {
    const m = tall(from);
    const pages = { ...m.pages, level: Uint8Array.of(1, 1, 0, 0), dependencyStart: Uint32Array.of(0, 0, 0, 1, 2), dependencies: Uint32Array.of(0, 1) };
    return { ...m, levels: 2, pages } as ClusterMesh;
  }

  it("gives a mesh up whose roots are more than the pool ever holds: nothing goes out for it, and it is said once by name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.limitBytes = port.room = 1.5 * PAGE;
    await makeHost(port);
    const first = mesh(true), m = twoRoots();
    // (a small mesh with a page that may go: a root of a quarter page and a finer page of half a page)
    first.pages.byteOffset.set([0, PAGE / 4]);
    first.pages.byteLength.set([PAGE / 4, PAGE / 2]);
    rows.acquire(first);
    frame(2);
    expect(port.pages).toEqual([0, 1]);
    frame(12);
    mark(port, first, 20, [], [0]);
    rows.acquire(m, "models/cliff.glb");
    frame(3);
    // neither root was handed, and the page that may go was not taken out for them
    expect(port.evicted).toEqual([]);
    expect(port.asked).toBe(2);
    expect(rows.drawn(m)).toBe(false);
    expect(rows.drawn(first)).toBe(true);
    // a page that leaves the pool does not start it over
    budget = 0;
    mark(port, first, 40, [], [0]);
    frame(3);
    expect(port.evicted).toEqual([1]);
    expect(port.asked).toBe(2);
    const said = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("coarsest"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/"models\/cliff\.glb".*coarsest pages.*more than the render core's cluster pool ever holds.*plain mesh/);

    // a device whose pool holds them: both go in
    port.limitBytes = port.room = 4 * PAGE;
    host!.attachNullDevice();
    frame(TO_KERNELS);
    expect(rows.drawn(m)).toBe(true);
  });

  it("takes no page out for roots that other meshes' roots leave no room for, and hands them once those left", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    port.limitBytes = port.room = 2 * PAGE;
    await makeHost(port);
    const first = tall(), second = twoRoots();
    rows.acquire(first);
    frame(2);
    expect(port.pages).toEqual([0, 1]);
    frame(12);
    mark(port, first, 20, [], [0]);
    rows.acquire(second);
    frame(3);
    // page 1 of the first mesh may go, but with it gone the second mesh's two roots still do not fit
    expect(port.evicted).toEqual([]);
    expect(port.asked).toBe(2);
    rows.release(first);
    port.held = 0; // (the port's `forget` took the model's pages out)
    frame();
    expect(rows.drawn(second)).toBe(true);
  });

  it("gives a mesh up whose root cannot be read: its other roots leave the pool, those that travel are not placed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = taking();
    await makeHost(port);
    for (const landsFirst of [true, false]) {
      port.pages.length = port.evicted.length = 0;
      warn.mockClear();
      const from = source(), name = `models/arch-${landsFirst}.glb`, m = twoRoots(from);
      let looked = 0;
      Object.defineProperty(m, "pageSource", { get: () => (looked++, from) });
      rows.acquire(m, name);
      frame();
      expect(from.reads.map((read) => read.page)).toEqual([0, 1]);
      if (landsFirst) from.reads[0]!.land(new Uint8Array(PAGE));
      frame();
      from.reads[1]!.land(null);
      frame();
      if (!landsFirst) from.reads[0]!.land(new Uint8Array(PAGE));
      frame();
      expect(port.pages).toEqual(landsFirst ? [0] : []);
      expect(port.evicted).toEqual(landsFirst ? [0] : []);
      expect(port.held).toBe(0);
      expect(rows.drawn(m)).toBe(false);
      // and it is not walked again
      looked = 0;
      frame(5);
      expect(looked).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain(`"${name}"`);
      rows.release(m);
    }
  });
});

describe("cluster rows: a steady frame (K6)", () => {
  it("looks at no page row while the roots alone are over the budget and nothing may go", async () => {
    const port = taking();
    await makeHost(port);
    budget = 0; // roots are handed whatever the budget, and never taken out
    const a = tall(), b = tall();
    rows.acquire(a);
    rows.acquire(b);
    frame(3);
    expect(port.pages).toEqual([0, 0]);
    const table = vi.spyOn(host!, "table");
    frame(6);
    expect(table.mock.calls.filter((call) => call[0] === CLUSTER_PAGE)).toEqual([]);
    expect(port.evicted).toEqual([]);
    // and a page that comes in over the budget still goes once it may: after its grace, with no other change
    table.mockRestore();
    budget = 3 * PAGE;
    mark(port, a, 9, [1], [0]);
    frame();
    expect(port.pages).toEqual([0, 0, 1]);
    budget = 0;
    mark(port, a, 10, [], [0]);
    frame(12);
    expect(port.evicted).toEqual([1]);
  });
});

describe("cluster rows: plain until the kernels are made (K57)", () => {
  /** One frame more, its mark the frame's number, after which the core says that the pipelines up to mark `settled` are made. */
  const step = (settled: number): void => {
    pipelines.mark = frameNo + 1;
    frame();
    pipelines.settled = settled;
  };

  it("draws no mesh by clusters until the pipelines of the frame after the first with its rows are made, then a later one at once", async () => {
    const port = taking();
    await makeHost(port);
    pipelines.settled = -1;
    const m = tall(), later = tall();
    rows.acquire(m);
    step(0);
    expect(port.pages, "its rows and bytes are in from the first frame").toEqual([0, 1, 2, 3]);
    step(1); // (all that frame 1 asked for is made: it made the kernels' layouts, and asked for none)
    step(1); // (heard here; this frame's own are still to be made)
    step(2);
    const before = rows.version;
    step(3);
    expect(rows.drawn(m)).toBe(false);
    expect(rows.version).toBe(before);
    step(3);
    expect(rows.drawn(m)).toBe(true);
    expect(rows.version, "its renderers are looked at again").not.toBe(before);
    pipelines.settled = -1; // (something else compiles)
    rows.acquire(later);
    step(-1);
    expect(rows.drawn(later)).toBe(true);
    expect(rows.drawn(m)).toBe(true);
  });

  it("counts room in each camera's list for a surface's bins drawn in both phases and every bin they may come to (FX37)", async () => {
    await makeHost(taking());
    rows.acquire(tall());
    const ranges = (surfaces: number, of: number): number => {
      const capacities = { ranges: 100 } as FrameCapacities;
      rows.prepare(capacities, surfaces, of);
      return capacities.ranges - 100;
    };
    // a surface is a bin a winding; a bin that is drawn has a record a phase and one for each of three keys more, and
    // a row of `ranges` gives a list two records
    const records = 2 * (2 + 3);
    expect(ranges(7, 1) * 2).toBe(7 * records);
    expect(ranges(7, 3) * 2).toBe(3 * 7 * records);
    // within the cluster views a frame has, and the surfaces it draws
    expect(ranges(7, 40) * 2).toBe(16 * 7 * records);
    expect(ranges(5000, 1) * 2).toBe(2048 * records);
  });

  it("ends a row's wait while other rows go on naming their models, the answers a frame late (a worker, FX37)", async () => {
    await makeHost(taking());
    const m = tall();
    rows.acquire(m);
    /** A frame that is still with the worker while the next is built (`MAX_FRAMES_IN_FLIGHT` is 2): the one before it is answered. Nothing is ever pending. */
    const late = (): void => step(frameNo);
    for (let i = 0; i < 12; i++) late();
    expect(rows.drawn(m), "the kernels are made").toBe(true);
    const since = rows.linked();
    for (let i = 0; i < 60; i++) {
      late();
      rows.linked(); // (another renderer comes, or one's colour is animated: `worldRows.ts` names its row anew)
    }
    expect(rows.drawn(m, since), "60 frames after its row named the model, all it asked for made").toBe(true);
  });

  it("ends no wait before its own frame is answered, whichever waits are out before it (FX37)", async () => {
    await makeHost(taking());
    const m = tall();
    rows.acquire(m);
    for (let i = 0; i < 12; i++) step(frameNo + 1);
    // three rows name their models in three frames, none of them answered yet
    const before = frameNo;
    const waits = [1, 2, 3].map(() => {
      step(before);
      return rows.linked();
    });
    const drawn = (): boolean[] => waits.map((since) => rows.drawn(m, since));
    step(before);
    expect(drawn()).toEqual([false, false, false]);
    step(before + 1);
    step(before + 1); // (heard here: the first one's frame is made)
    expect(drawn()).toEqual([true, false, false]);
    step(before + 2);
    step(before + 2); // (the second's too, which waits with the third)
    expect(drawn()[2]).toBe(false);
    step(before + 3);
    step(before + 3);
    expect(drawn()).toEqual([true, true, true]);
  });

  it("does not take a core that was asked for no kernel for one that made them: no camera, no mesh, another device", async () => {
    await makeHost(taking());
    const m = tall();
    cameras = 0;
    rows.acquire(m);
    frame(5);
    expect(rows.drawn(m)).toBe(false);
    cameras = 1;
    frame(TO_KERNELS - 1);
    expect(rows.drawn(m)).toBe(false);
    // given back on the way, and held again
    rows.release(m);
    frame();
    rows.acquire(m);
    frame(TO_KERNELS - 1);
    expect(rows.drawn(m)).toBe(false);
    frame();
    expect(rows.drawn(m)).toBe(true);
    // made, they stay made without a camera or a mesh
    rows.release(m);
    cameras = 0;
    frame();
    rows.acquire(m);
    frame();
    expect(rows.drawn(m)).toBe(true);
    cameras = 1;
    host!.attachNullDevice();
    frame(TO_KERNELS - 1);
    expect(rows.drawn(m)).toBe(false);
    frame();
    expect(rows.drawn(m)).toBe(true);
  });
});

describe("cluster rows: the views' error threshold (K4)", () => {
  it("hands the port the threshold when it changes, and again to a core on another device", async () => {
    const port = taking();
    await makeHost(port);
    threshold = 2; // the Low tier's two pixels over no LOD bias
    const m = tall();
    rows.acquire(m);
    frame(4);
    expect(port.thresholds).toEqual([2]);
    threshold = 0.5;
    frame(3);
    expect(port.thresholds).toEqual([2, 0.5]);
    host!.attachNullDevice();
    frame(2);
    expect(port.thresholds).toEqual([2, 0.5, 0.5]);
  });

  it("reaches the core's cluster views through its own port", async () => {
    await makeHost();
    const call = host!.memory.call;
    expect(call.cluster_pixel_error(0)).toBe(1);
    threshold = 1.5 / 0.75; // the Medium tier's pixels over a LOD bias of 0.75
    rows.acquire(await builtMesh());
    frame(2);
    expect(call.cluster_pixel_error(0)).toBe(2);
    threshold = 0.25;
    frame();
    expect(call.cluster_pixel_error(0)).toBe(0.25);
  });
});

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

describe("cluster rows of a core in a worker, which answers later (W12b)", () => {
  /** What went to the worker, in order: records `r`, a page's index, a threshold `e`, and `-r`, `-<index>` for the frees. */
  let sent: string[];
  /** Whether it takes pages now. */
  let taking: boolean;
  /** What the worker's core said last, and what it refused that nobody heard of. */
  let core: { -readonly [K in keyof ClusterWord]: ClusterWord[K] };
  let refusals: [what: ClusterRefusal, model: number, page: number][];
  /** What it has yet to answer for: nothing, but where a test says otherwise. */
  let open: (model: number, page: number) => boolean;
  let warn: MockInstance<typeof console.warn>;

  async function inWorker(): Promise<void> {
    sent = [];
    taking = true;
    refusals = [];
    open = () => false;
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    core = {
      lost: 0,
      marks: 0,
      wanted: 0,
      limit: 0,
      get refused() {
        return refusals.length !== 0;
      },
      kernelsRefused: false,
      take: (each) => {
        for (const refusal of refusals.splice(0)) each(...refusal);
      },
      unanswered: (model, page) => open(model, page),
    };
    await makeHost({} as ClusterBytes); // (replaced below, by rows that choose their own port)
    provideWorkerCalls(host!, {
      clusterRecords: () => void sent.push("r"),
      clusterRecordsFree: () => void sent.push("-r"),
      clusterPage: (_model, page) => taking && (sent.push(String(page)), true),
      clusterPageFree: (_model, page) => void sent.push(`-${page}`),
      clusterPixelError: (pixels) => void sent.push(`e${pixels}`),
      clusters: core,
    } as Partial<WorkerCalls> as WorkerCalls);
    rows = new ClusterRows(host!);
    holder.rows = rows;
  }
  const taken = (): string[] => sent.splice(0);
  const warned = (text: string): number => warn.mock.calls.filter((c) => String(c[0]).includes(text)).length;
  /** {@link tall}, whose records are written into a block here: of no node, group or cluster, as it has none. */
  const flat = (from?: Source): ClusterMesh => ({ ...tall(from), bvh: { count: 0 }, groups: { count: 0 }, clusters: { count: 0 } }) as unknown as ClusterMesh;

  it("sends a mesh's records, then every page that has room, the coarsest first", async () => {
    await inWorker();
    const m = flat();
    rows.acquire(m);
    taking = false;
    frame(TO_KERNELS);
    expect(taken()).toEqual(["r"]);
    expect(rows.drawn(m)).toBe(false);
    taking = true; // (more than a frame carries: the rest with the frames after)
    frame();
    expect(taken()).toEqual(["0", "1", "2", "3"]);
    expect(rows.drawn(m)).toBe(true);
    frame(3);
    expect(taken()).toEqual([]);
    rows.release(m);
    expect(taken()).toEqual(["-r"]);
  });

  it("streams by the views' marks: a file's page is read when one wanted it, and the page drawn longest ago makes room", async () => {
    await inWorker();
    const s = source(), m = flat(s);
    const land = (): number[] => s.reads.splice(0).map((r) => (r.land(new Uint8Array(PAGE)), r.page));
    budget = 3 * PAGE;
    rows.acquire(m);
    frame();
    expect(land()).toEqual([0]);
    frame(3);
    expect(land(), "no view wanted another").toEqual([]);
    mark(core, m, 4, [1], [0]);
    frame();
    expect(land()).toEqual([1]);
    frame();
    mark(core, m, 6, [2], [0, 1]);
    frame();
    expect(land()).toEqual([2]);
    frame();
    expect(taken()).toEqual(["r", "0", "1", "2"]);
    // the view turns to page 3: page 2 leaves for it, but not before the marks can have seen it in, two frames later than on the page
    for (let n = 9; n < 20; n++) {
      mark(core, m, n, [3], [0, 1]);
      frame();
      if (s.reads.length !== 0) break;
    }
    expect(frameNo - 8, "frames since page 2 was placed").toBe(GRACE + 3);
    expect(land()).toEqual([3]);
    frame();
    expect(taken()).toEqual(["-2", "3"]);
  });

  it("draws a mesh plain until the worker's core said that its coarsest page is in, whatever else is on its way (K57)", async () => {
    await inWorker();
    const m = flat(), other = flat();
    rows.acquire(m);
    open = () => true;
    frame(3);
    expect(taken()).toEqual(["r", "0", "1", "2", "3"]);
    expect(rows.drawn(m)).toBe(false);
    const before = rows.version;
    open = (model, page) => model !== rows.modelOf(m) || page !== 0;
    rows.acquire(other);
    frame();
    expect([rows.drawn(m), rows.drawn(other), rows.version === before]).toEqual([true, false, false]);
    // a pool the core lost: its word on the page handed again is waited for
    open = () => true;
    core.lost++;
    frame(2);
    expect(rows.drawn(m)).toBe(false);
    open = () => false;
    frame();
    expect([rows.drawn(m), rows.drawn(other)]).toEqual([true, true]);
    const steady = rows.version;
    frame(3);
    expect(rows.version).toBe(steady);
  });

  it("goes back to the plain mesh when the worker's core refused the records after all, and offers them once another mesh went", async () => {
    await inWorker();
    const m = flat(), other = flat();
    rows.acquire(other);
    rows.acquire(m, "statue.glb");
    frame(TO_KERNELS);
    const model = rows.modelOf(m), before = rows.version;
    expect(rows.drawn(m)).toBe(true);
    taken();
    refusals.push(["records", model, 0]);
    frame();
    expect(rows.drawn(m)).toBe(false);
    expect(rows.drawn(other)).toBe(true);
    expect(rows.version).not.toBe(before);
    expect([host!.table(CLUSTER_MODEL).data[rowOf(model)], resident(model)]).toEqual([0, [false, false, false, false]]);
    expect(warned('the cluster mesh "statue.glb"\'s records did not reach the render core')).toBe(1);
    expect(taken().at(-1)).toBe("-r");
    frame(3);
    expect(taken()).toEqual([]);
    rows.release(other);
    frame();
    expect(taken()).toEqual(["-r", "r", "0", "1", "2", "3"]);
    expect(rows.drawn(m)).toBe(true);
  });

  it("takes a page the pool had no room for out again: a root makes room for itself, another waits for a view's wish", async () => {
    await inWorker();
    const m = flat(), other = flat();
    rows.acquire(other);
    rows.acquire(m);
    frame();
    mark(core, other, 1, [], [0, 1, 2]); // (page 3 of it was never drawn)
    frame(GRACE + 3);
    taken();
    refusals.push(["full", rows.modelOf(m), 3], ["full", rows.modelOf(m), 0]);
    frame();
    // all of it out (each page rests on the root), the other mesh's page not drawn makes room, and the root goes again
    expect(taken().filter((w) => !w.startsWith("-"))).toEqual(["0"]);
    expect(resident(rows.modelOf(other))).toEqual([true, true, true, false]);
    expect(resident(rows.modelOf(m))).toEqual([true, false, false, false]);
    expect(rows.drawn(m)).toBe(true);
  });

  it("leaves a page whose write the device refused out, and a mesh whose coarsest it is draws plain", async () => {
    await inWorker();
    const m = flat(), other = flat();
    rows.acquire(m);
    rows.acquire(other);
    frame();
    refusals.push(["unwritten", rows.modelOf(m), 2], ["unwritten", rows.modelOf(other), 0]);
    frame(3);
    expect(resident(rows.modelOf(m))).toEqual([true, true, false, true]);
    expect([rows.drawn(m), rows.drawn(other)]).toEqual([true, false]);
    expect([warned("the device refused a page of"), warned("coarsest page: it draws as a plain mesh")]).toEqual([1, 1]);
  });

  it("goes by the pool's limit of the worker's device once that is said, and says the tier's budget is over it only then", async () => {
    await inWorker();
    budget = 200 * 1024 * 1024;
    // a root more than the pool every device has holds
    const big = 130 * 1024 * 1024, m = flat();
    const wide = { ...m, pages: { ...m.pages, byteLength: Uint32Array.of(big, PAGE, PAGE, PAGE) }, pageBytes: new Uint8Array(big + PAGE) } as ClusterMesh;
    rows.acquire(wide);
    frame(2);
    expect(taken()).toEqual(["r"]);
    core.limit = 150 * 1024 * 1024;
    frame();
    expect(taken()).toEqual(["0", "1", "2", "3"]);
    expect(rows.drawn(wide)).toBe(true);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining("(200 MB) is more than the render core's cluster pool holds on this device (150 MB)")]);
  });

  it("sends records, pages and the threshold again, once, after a device replaced, as the worker may be another", async () => {
    await inWorker();
    threshold = 2;
    const m = flat();
    rows.acquire(m);
    frame(2);
    expect(taken()).toEqual(["e2", "r", "0", "1", "2", "3"]);
    host!.attachNullDevice();
    frame(3);
    expect(taken().filter((w) => !w.startsWith("-"))).toEqual(["e2", "r", "0", "1", "2", "3"]);
    expect(rows.drawn(m)).toBe(true);
    // a pool the same core lost: the pages alone
    core.lost++;
    frame(3);
    expect(taken().filter((w) => !w.startsWith("-"))).toEqual(["0", "1", "2", "3"]);
  });
});

describe("cluster rows over the core's own port", () => {
  it("hands a built mesh's records and pages to the core: the row's data is the core's token, every page is in its pool", async () => {
    await makeHost();
    expect(rows.refusal).toBeNull();
    const m = await builtMesh();
    expect(state().slice(0, 3)).toEqual([0, 0, 0]);
    rows.acquire(m);
    frame(TO_KERNELS);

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
    // no view culls these clusters: the core has read no marks back, and the port says so
    expect(state().slice(6)).toEqual([0, 0, 0]);
    const said = { lost: -1, marks: -1, wanted: -1, unwritten: -1, limit: -1 };
    const port = new CoreClusterBytes(host!);
    port.state(said);
    expect(said).toEqual({ lost: 0, marks: 0, wanted: 0, unwritten: 0, limit: 0 });
    expect(port.unwritten(new Uint32Array(2))).toBe(0);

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
    frame(TO_KERNELS);
    const [lost, pagesIn, models, , used, after] = state();
    expect([lost, pagesIn, models]).toEqual([0, m.pages.count, 1]);
    expect(used).toBe(padded(m));
    expect(after).toBeGreaterThan(version);
    expect(rows.drawn(m)).toBe(true);
  });

  it("sets the core's pool limit from its device's limits, at the first frame and for each device after (K3)", async () => {
    await makeHost();
    const call = host!.memory.call, MIB = 1024 * 1024;
    // the null device names no limit: WebGPU's default binding size, which is the core's own
    expect(host!.deviceLimit("maxStorageBufferBindingSize")).toBe(0);
    rows.acquire(await builtMesh());
    frame(2);
    expect(call.cluster_pool_limit(0)).toBe(128 * MIB);
    // a device whose largest buffer is smaller than its largest storage binding: the pool is one buffer, bound whole
    const limits: Record<string, number> = { maxStorageBufferBindingSize: 1024 * MIB, maxBufferSize: 512 * MIB };
    const limit = vi.spyOn(host!, "deviceLimit").mockImplementation((name) => limits[name] ?? 0);
    host!.attachNullDevice();
    frame(2);
    expect(call.cluster_pool_limit(0)).toBe(512 * MIB);
    // one that names more than the core addresses: 2 GiB
    limits.maxStorageBufferBindingSize = limits.maxBufferSize = 4 * 1024 * MIB - 4;
    host!.attachNullDevice();
    frame(2);
    expect(call.cluster_pool_limit(0) >>> 0).toBe(2048 * MIB);
    // the limit is asked of the device once a device, not each frame
    const asked = limit.mock.calls.length;
    frame(5);
    expect(limit.mock.calls.length).toBe(asked);
  });

  it("makes the pool anew within the limit of a device that allows less than the one before (K22)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await makeHost();
    const MIB = 1024 * 1024, m = await builtMesh(), count = m.pages.count, size = Math.ceil((40 * MIB) / count / 4) * 4;
    const big = {
      ...m,
      pages: { ...m.pages, byteOffset: Uint32Array.from({ length: count }, (_, i) => i * size), byteLength: new Uint32Array(count).fill(size) },
      pageBytes: new Uint8Array(count * size),
    } as ClusterMesh;
    rows.acquire(big);
    const drawn = (): void => {
      frame();
      expect(host!.executeFrame(0)).toBe(STATUS_OK);
    };
    for (let i = 0; i < 4; i++) drawn();
    expect(state()[1]).toBe(count);
    expect(state()[3]).toBeGreaterThanOrEqual(40 * MIB);
    // the replacement's largest binding is 16 MiB (the null device names no limit: the host's answer is doubled)
    const limits: Record<string, number> = { maxStorageBufferBindingSize: 16 * MIB, maxBufferSize: 256 * MIB };
    vi.spyOn(host!, "deviceLimit").mockImplementation((name) => limits[name] ?? 0);
    host!.attachNullDevice();
    for (let i = 0; i < 4; i++) {
      drawn();
      expect(state()[3]).toBeLessThanOrEqual(16 * MIB);
    }
    // and the pages stream into it again, as many as it holds
    expect(rows.drawn(big)).toBe(true);
    expect(state()[1]).toBe(Math.floor((16 * MIB) / size));
  });

  it("says once when the tier's budget is more than the core's pool holds on its device (K3)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await makeHost();
    budget = 1024 * 1024 * 1024; // the Ultra tier's
    rows.acquire(await builtMesh());
    frame(6);
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toEqual(["[myco] the quality tier's clusterMemory (1024 MB) is more than the render core's cluster pool holds on this device (128 MB): cluster pages stream within 128 MB"]);
  });

  it("hands over the following frames the pages the core took no more bytes for in one (K3)", async () => {
    await makeHost();
    const m = await builtMesh();
    // the built mesh's records with pages that come to 40 MiB: more than the core keeps between two frames (32 MiB)
    const count = m.pages.count, size = Math.ceil((40 * 1024 * 1024) / count / 4) * 4;
    const big = {
      ...m,
      pages: { ...m.pages, byteOffset: Uint32Array.from({ length: count }, (_, i) => i * size), byteLength: new Uint32Array(count).fill(size) },
      pageBytes: new Uint8Array(count * size),
    } as ClusterMesh;
    rows.acquire(big);
    // (each frame is drawn: the core writes the bytes that wait to its pool when it draws, which empties its staging)
    const drawn = (): void => {
      frame();
      expect(host!.executeFrame(0)).toBe(STATUS_OK);
    };
    drawn();
    // the first frame takes what fits the staging: not every page, and none is taken for refused for good
    const first = state()[1]!;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(count);
    // the rest follow, a staging a frame, with nothing asked of the marks
    for (let i = 0; i < 4; i++) drawn();
    expect(state()[1]).toBe(count);
    expect(rows.drawn(big)).toBe(true);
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
