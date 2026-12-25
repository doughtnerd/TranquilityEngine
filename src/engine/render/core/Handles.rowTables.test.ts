// The light table (14) and the LOD group table (19) in the page's handle supply (seam T13 before wave 5): allocated,
// written, logged, freed and reused through `CoreHost` against the committed module, as tables 1 to 5 are; and asked
// for on demand, so a frame that never names them costs no row and no call.
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIGHT, LOD_GROUP } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { POOL_ROWS } from "./Handles";
import { HANDLE_INDEX_MASK, type OtherTable } from "./MeshWriter";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const index = (handle: number): number => handle & HANDLE_INDEX_MASK;
const generation = (handle: number): number => handle >>> 22;

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

async function makeHost(): Promise<CoreHost> {
  const host = await CoreHost.create([]);
  made.push(host);
  return host;
}

/** What each table's capacity field is, and one column of its own to write. */
const TABLES: readonly { table: OtherTable; field: "lights" | "lodGroups"; write: (host: CoreHost, row: number, value: number) => void; read: (host: CoreHost, row: number) => number }[] = [
  { table: LIGHT, field: "lights", write: (host, row, value) => void (host.memory.views(LIGHT).intensity[row] = value), read: (host, row) => host.memory.views(LIGHT).intensity[row]! },
  { table: LOD_GROUP, field: "lodGroups", write: (host, row, value) => void (host.memory.views(LOD_GROUP).size[row] = value), read: (host, row) => host.memory.views(LOD_GROUP).size[row]! },
];

/** A table's live rows as the core counts them (`Diagnostics.rows_live`, ids from 16 in `rows_live_high`). */
function rowsLive(host: CoreHost, id: number): number {
  const d = host.diagnostics();
  return id < 16 ? d.rowsLive[id]! : d.rowsLiveHigh[id - 16]!;
}

describe.each(TABLES)("table $table.id ($table.name) in the page's supply", ({ table, field, write, read }) => {
  it("costs nothing until asked for: no row, no pool refill, no log, and 0 in its capacity", async () => {
    const host = await makeHost();
    const batches = vi.spyOn(host.memory.call, "table_alloc_batch");
    for (let frame = 1; frame <= 3; frame++) {
      expect(host.beginFrame(capacities({ drawables: 4 }), settings(frame))).toBe(true);
      expect(host.plan().refused).toBe(false);
    }
    expect(host.sent[field]).toBe(0);
    expect(host.memory.capacity(table.id)).toBe(0);
    expect(host.memory.log(table.id).length).toBe(0);
    expect(batches.mock.calls.some(([id]) => id === table.id)).toBe(false);
  });

  it("is allocated, written, logged, freed, and its row made again two frames later with a newer generation", async () => {
    const host = await makeHost();
    let frame = 0;
    // a writer reserves before its first rows: the table is asked for from here on
    expect(host.reserve(table.id, 4)).toBe(true);
    expect(host.memory.capacity(table.id)).toBeGreaterThanOrEqual(1 + 4 + POOL_ROWS);
    const batches = vi.spyOn(host.memory.call, "table_alloc_batch");
    expect(host.beginFrame(capacities({ [field]: 4 }), settings(++frame))).toBe(true);
    expect(host.sent[field]).toBeGreaterThanOrEqual(1 + 4 + POOL_ROWS);
    // its pool was filled at frame_begin: the allocs below cost no call into the module
    expect(batches.mock.calls.some(([id]) => id === table.id)).toBe(true);
    const tryAlloc = vi.spyOn(host.memory.call, "table_try_alloc");
    const handle = host.alloc(table.id);
    const other = host.alloc(table.id);
    expect(tryAlloc).not.toHaveBeenCalled();
    expect(handle).not.toBe(0);
    expect(index(other)).not.toBe(index(handle));
    const row = index(handle);

    // written: the dirty bit and the log, once a frame however often it is marked
    expect(host.meshes.markWritten(table, handle)).toBe(row);
    write(host, row, 5);
    expect(host.meshes.markWritten(table, handle)).toBe(row);
    expect(host.meshes.markWritten(table, other)).toBe(index(other));
    const log = host.memory.log(table.id);
    expect(log.length).toBe(1 + host.memory.logRows);
    expect([...log.subarray(0, 3)]).toEqual([2, row, index(other)]);
    expect(host.plan().refused).toBe(false);
    // the core read the log: the row is live, its dirty bit cleared, its value kept
    expect(rowsLive(host, table.id)).toBe(2);
    expect(host.memory.views(table).dirty[row]).toBe(0);
    expect(read(host, row)).toBe(5);

    // freed in frame 2: back in the supply from the frame_begin after the next plan (R41)
    expect(host.beginFrame(capacities(), settings(++frame))).toBe(true);
    host.free(table.id, handle);
    expect(host.plan().refused).toBe(false);
    expect(rowsLive(host, table.id)).toBe(1);
    expect(host.beginFrame(capacities(), settings(++frame))).toBe(true);
    host.plan();
    expect(host.beginFrame(capacities(), settings(++frame))).toBe(true);
    let again = 0;
    for (let i = 0; i < host.sent[field]! && !again; i++) {
      const next = host.alloc(table.id);
      expect(next).not.toBe(0);
      if (index(next) === row) again = next;
    }
    expect(generation(again)).toBe(generation(handle) + 1);
    // the old handle is stale now: its write is skipped and counted, the row's new owner untouched
    expect(host.meshes.markWritten(table, again)).toBe(row);
    write(host, row, 7);
    const stale = host.diagnostics().staleWrites;
    expect(host.meshes.markWritten(table, handle)).toBe(0);
    expect(read(host, row)).toBe(7);
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(stale + 1);
  });

  it("an alloc before any reserve answers 0, as a full table does, and the next frame reserves the table", async () => {
    const host = await makeHost();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(host.beginFrame(capacities(), settings(1))).toBe(true);
    expect(host.alloc(table.id)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    host.plan();
    expect(host.beginFrame(capacities(), settings(2))).toBe(true);
    expect(host.sent[field]).toBe(1 + POOL_ROWS);
    expect(host.alloc(table.id)).not.toBe(0);
    host.plan();
  });

  it("hands out runs of rows next to each other", async () => {
    const host = await makeHost();
    expect(host.reserve(table.id, 8)).toBe(true);
    expect(host.beginFrame(capacities({ [field]: 8 }), settings(1))).toBe(true);
    const run = [...host.allocRun(table.id, 3)];
    expect(run.length).toBe(3);
    expect(run.map(index)).toEqual([index(run[0]!), index(run[0]!) + 1, index(run[0]!) + 2]);
    host.plan();
  });

  it("a frame with rows of the table allocates nothing on the page", async () => {
    const host = await makeHost();
    let frame = 0;
    expect(host.reserve(table.id, 64)).toBe(true);
    host.beginFrame(capacities({ [field]: 64 }), settings(++frame));
    const handles = new Int32Array(64);
    for (let i = 0; i < handles.length; i++) handles[i] = host.alloc(table.id);
    const steady = (): void => {
      for (let i = 0; i < handles.length; i++) {
        const row = host.meshes.markWritten(table, handles[i]! >>> 0);
        if (row) write(host, row, i);
      }
      host.plan();
      host.beginFrame(capacities({ [field]: 64 }), settings(++frame));
      const one = host.alloc(table.id);
      host.free(table.id, one);
    };
    for (let i = 0; i < 20; i++) steady();
    const gc = globalThis as { gc?: () => void };
    gc.gc?.();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 300; i++) steady();
    const grew = process.memoryUsage().heapUsed - before;
    // as `Handles.test.ts`: exact with `--expose-gc`, a wide bound without it
    expect(grew).toBeLessThan(gc.gc ? 128 * 1024 : 8 * 1024 * 1024);
    host.plan();
  });
});

describe("the capacities of tables asked for on demand", () => {
  it("a number given before the table is asked for reaches the core as rows; once asked, the supply counts objects", async () => {
    const host = await makeHost();
    expect(host.beginFrame(capacities({ lights: 6 }), settings(1))).toBe(true);
    expect(host.sent.lights).toBe(6);
    expect(host.memory.capacity(LIGHT.id)).toBe(6);
    host.plan();
    expect(host.reserve(LIGHT.id, 10)).toBe(true);
    expect(host.beginFrame(capacities({ lights: 10 }), settings(2))).toBe(true);
    expect(host.sent.lights).toBe(1 + 10 + POOL_ROWS);
    // the logs cover the table's rows
    expect(host.memory.logRows).toBeGreaterThanOrEqual(host.sent.lights!);
    host.plan();
  });
});
