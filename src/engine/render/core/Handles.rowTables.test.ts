// The light table (14), the LOD group table (19) and layout revision 11's row tables (21, 23 to 26, 28, 30, 31) in the
// page's handle supply (seam T13 before wave 5; task 3d of S0e): allocated, written, logged, freed and reused through
// `CoreHost` against the committed module, as tables 1 to 5 are; and asked for on demand, so a frame that never names
// them costs no row and no call.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLUSTER_MODEL,
  CLUSTER_PAGE,
  CROWD_AGENT,
  CROWD_ARCHETYPE,
  LIGHT,
  DECAL,
  FIELD_INSTANCE,
  FOG_VOLUME,
  LIGHTMAP,
  LOD_GROUP,
  PROBE,
  MORPH_WEIGHT,
  SKIN_INSTANCE,
  STATIC_BLOCK,
  TABLES as ALL_TABLES,
  TERRAIN,
  TERRAIN_DETAIL,
  TERRAIN_PATCH,
} from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { ROW_TABLE_IDS, type RowTableId } from "./CoreMemory";
import type { CoreFeed } from "./feeds";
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

/** The `FrameCapacities` fields of the tables asked for on demand. */
type OnDemandField = "lights" | "probes" | "lodGroups" | "skinInstances" | "staticBlocks" | "clusterModels" | "clusterPages" | "crowdArchetypes" | "terrains" | "terrainDetails" | "lightmaps" | "decals" | "fieldInstances" | "fogVolumes";

/**
 * What each table's capacity field is, and one column of its own to write. For the tables since revision 11 the column is one
 * no stage of the core reads (`loops: []` in the layout), so a value written stays as written whatever the row holds.
 */
const TABLES: readonly { table: OtherTable; field: OnDemandField; write: (host: CoreHost, row: number, value: number) => void; read: (host: CoreHost, row: number) => number }[] = [
  { table: LIGHT, field: "lights", write: (host, row, value) => void (host.memory.views(LIGHT).intensity[row] = value), read: (host, row) => host.memory.views(LIGHT).intensity[row]! },
  { table: PROBE, field: "probes", write: (host, row, value) => void (host.memory.views(PROBE).owner[row] = value), read: (host, row) => host.memory.views(PROBE).owner[row]! },
  { table: LOD_GROUP, field: "lodGroups", write: (host, row, value) => void (host.memory.views(LOD_GROUP).size[row] = value), read: (host, row) => host.memory.views(LOD_GROUP).size[row]! },
  { table: SKIN_INSTANCE, field: "skinInstances", write: (host, row, value) => void (host.memory.views(SKIN_INSTANCE).owner[row] = value), read: (host, row) => host.memory.views(SKIN_INSTANCE).owner[row]! },
  { table: STATIC_BLOCK, field: "staticBlocks", write: (host, row, value) => void (host.memory.views(STATIC_BLOCK).cell[row] = value), read: (host, row) => host.memory.views(STATIC_BLOCK).cell[row]! },
  { table: CLUSTER_MODEL, field: "clusterModels", write: (host, row, value) => void (host.memory.views(CLUSTER_MODEL).nodes[row] = value), read: (host, row) => host.memory.views(CLUSTER_MODEL).nodes[row]! },
  { table: CLUSTER_PAGE, field: "clusterPages", write: (host, row, value) => void (host.memory.views(CLUSTER_PAGE).index[row] = value), read: (host, row) => host.memory.views(CLUSTER_PAGE).index[row]! },
  { table: CROWD_ARCHETYPE, field: "crowdArchetypes", write: (host, row, value) => void (host.memory.views(CROWD_ARCHETYPE).clips[row] = value), read: (host, row) => host.memory.views(CROWD_ARCHETYPE).clips[row]! },
  { table: TERRAIN, field: "terrains", write: (host, row, value) => void (host.memory.views(TERRAIN).owner[row] = value), read: (host, row) => host.memory.views(TERRAIN).owner[row]! },
  { table: TERRAIN_DETAIL, field: "terrainDetails", write: (host, row, value) => void (host.memory.views(TERRAIN_DETAIL).instanceCount[row] = value), read: (host, row) => host.memory.views(TERRAIN_DETAIL).instanceCount[row]! },
  { table: LIGHTMAP, field: "lightmaps", write: (host, row, value) => void (host.memory.views(LIGHTMAP).scale[row] = value), read: (host, row) => host.memory.views(LIGHTMAP).scale[row]! },
  { table: FOG_VOLUME, field: "fogVolumes", write: (host, row, value) => void (host.memory.views(FOG_VOLUME).owner[row] = value), read: (host, row) => host.memory.views(FOG_VOLUME).owner[row]! },
  { table: DECAL, field: "decals", write: (host, row, value) => void (host.memory.views(DECAL).owner[row] = value), read: (host, row) => host.memory.views(DECAL).owner[row]! },
  { table: FIELD_INSTANCE, field: "fieldInstances", write: (host, row, value) => void (host.memory.views(FIELD_INSTANCE).drawable[row] = value), read: (host, row) => host.memory.views(FIELD_INSTANCE).drawable[row]! },
];

/** A table's live rows as the core counts them (`CoreDiagnostics.rowsLive`, ids from 16 in `rowsLiveHigh`). */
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

  it("a row freed and made again in the same frame is not the same row", async () => {
    const host = await makeHost();
    expect(host.reserve(table.id, 8)).toBe(true);
    expect(host.beginFrame(capacities({ [field]: 8 }), settings(1))).toBe(true);
    const first = host.alloc(table.id);
    expect(index(first)).not.toBe(0);
    expect(host.meshes.markWritten(table, first)).toBe(index(first));
    host.plan();
    expect(host.beginFrame(capacities({ [field]: 8 }), settings(2))).toBe(true);
    host.free(table.id, first);
    const again = new Set<number>();
    for (let i = 0; i < 20; i++) again.add(index(host.alloc(table.id)));
    expect(again.has(0)).toBe(false);
    expect(again.has(index(first))).toBe(false);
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

/** Revision 11's row tables and revision 15's (the decals, the field's instances), by id. */
const LATER_ROWS = [SKIN_INSTANCE.id, STATIC_BLOCK.id, CLUSTER_MODEL.id, CLUSTER_PAGE.id, CROWD_ARCHETYPE.id, TERRAIN.id, TERRAIN_DETAIL.id, LIGHTMAP.id, DECAL.id, FIELD_INSTANCE.id] as const;
/** Revision 11's lists, rewritten whole each frame: no handles. */
const REVISION_11_LISTS = [MORPH_WEIGHT.id, CROWD_AGENT.id, TERRAIN_PATCH.id] as const;

// Compile-time: every one of these row tables is a `RowTableId`, and no list is (a list's id passed to `alloc`, `free`
// or `reserve` does not compile).
const rowsAreRowTables: [Exclude<(typeof LATER_ROWS)[number], RowTableId>] extends [never] ? true : false = true;
const listsAreNot: [Extract<(typeof REVISION_11_LISTS)[number], RowTableId>] extends [never] ? true : false = true;

describe("layout revision 11's tables and revision 15's", () => {
  it("the row tables with handles are the host's row tables; the lists are not", () => {
    expect(rowsAreRowTables && listsAreNot).toBe(true);
    expect([...ROW_TABLE_IDS]).toEqual([1, 2, 3, 4, 5, 14, 15, 16, 19, 21, 23, 24, 25, 26, 28, 30, 31, 32, 33]);
    // a table since revision 11 has handles (a `gen` column) exactly when it is a row table here
    for (const table of ALL_TABLES) {
      if (table.id < SKIN_INSTANCE.id) continue;
      const handles = table.columns.some((column) => column.name === "gen");
      expect((ROW_TABLE_IDS as readonly number[]).includes(table.id), `table ${table.id} (${table.name})`).toBe(handles);
    }
  });

  it("a host that never names them sends the frame it always sent: no row, no capacity, no call naming them", async () => {
    const host = await makeHost();
    const names = ["table_alloc_batch", "table_try_alloc", "table_free", "table_stale", "scene_reserve"] as const;
    const spies = names.map((name) => vi.spyOn(host.memory.call, name));
    for (let frame = 1; frame <= 3; frame++) {
      expect(host.beginFrame(capacities({ drawables: 4, batches: 2, meshes: 2, submeshes: 2, materials: 2 }), settings(frame))).toBe(true);
      const drawable = host.alloc(1);
      expect(drawable).not.toBe(0);
      expect(host.plan().refused).toBe(false);
    }
    for (const spy of spies) for (const [id] of spy.mock.calls as unknown as number[][]) expect([...LATER_ROWS, ...REVISION_11_LISTS]).not.toContain(id);
    for (const id of [...LATER_ROWS, ...REVISION_11_LISTS]) {
      expect(host.memory.capacity(id)).toBe(0);
      expect(rowsLive(host, id)).toBe(0);
    }
    for (const id of LATER_ROWS) expect(host.memory.log(id).length).toBe(0);
    const sent = host.sent;
    expect([sent.skinInstances, sent.staticBlocks, sent.clusterModels, sent.clusterPages, sent.crowdArchetypes, sent.terrains, sent.terrainDetails, sent.lightmaps, sent.decals, sent.fieldInstances]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("the page-side module of the worker build hands out and reads their rows as the core does", async () => {
    // the packet needs room in the frame arena: a feed asks for it, as the worker's page frame does
    const arena: CoreFeed = { part: null, prepare: (_host, c) => void (c.arenaBytes = 1 << 20), write: () => undefined, apply: () => undefined, detach: () => undefined };
    const host = await CoreHost.create([arena], { device: "page", packets: true });
    made.push(host);
    const clock = (frame: number) => ({ frame, dt: 1 / 60, time: frame / 60, origin: [0, 0, 0] });
    for (const { table } of TABLES) expect(host.reserve(table.id, 4)).toBe(true);
    expect(host.frame(clock(1)).refused).toBe(false);
    const rows = TABLES.map(({ table, write }) => {
      const handle = host.alloc(table.id);
      expect(index(handle), `table ${table.id}`).not.toBe(0);
      const row = host.meshes.markWritten(table, handle);
      expect(row).toBe(index(handle));
      write(host, row, 3);
      expect(host.memory.log(table.id)[0]).toBe(1);
      return { handle, row };
    });
    expect(host.frame(clock(2)).refused).toBe(false);
    expect(host.packetLength).toBeGreaterThan(0);
    TABLES.forEach(({ table, read }, i) => {
      expect(rowsLive(host, table.id), `table ${table.id}`).toBe(1);
      expect(read(host, rows[i]!.row)).toBe(3);
      host.free(table.id, rows[i]!.handle);
    });
    expect(host.frame(clock(3)).refused).toBe(false);
    for (const { table } of TABLES) expect(rowsLive(host, table.id), `table ${table.id}`).toBe(0);
  });

  it("an alloc in a list makes no row: the core has no handles for it and answers 0", async () => {
    const host = await makeHost();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(host.beginFrame(capacities(), settings(1))).toBe(true);
    for (const id of REVISION_11_LISTS) {
      // @ts-expect-error a list is not a row table: its id is not a `RowTableId`
      expect(host.alloc(id)).toBe(0);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    host.plan();
    expect(host.beginFrame(capacities(), settings(2))).toBe(true);
    for (const id of REVISION_11_LISTS) expect(host.memory.capacity(id)).toBe(0);
    host.plan();
  });
});
