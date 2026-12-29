// The handle supply of the core's row tables (`Handles.ts`; `api-and-models.md` section 3.2, rulings R7 and R41),
// through its own interface, against the committed module. The pools, the fallback past them and a full table are
// covered through `CoreHost` (`CoreHost.test.ts`, "handles"); this file covers how many rows a frame asks for.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWABLE, DRAWABLE_FLAGS, SKIN_INSTANCE, SUBMESH } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { Handles, POOL_ROWS } from "./Handles";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "./MeshWriter";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

/** A started core (the page has one), and a handle supply of its own over the core's memory. */
async function supply(): Promise<{ host: CoreHost; handles: Handles }> {
  const host = await CoreHost.create([]);
  made.push(host);
  return { host, handles: new Handles(host.memory) };
}

describe("the rows a frame asks for", () => {
  it("are row 0, the objects, the pool and the rows not yet back; they grow by half at least and never shrink", async () => {
    const { handles } = await supply();
    expect(handles.rowsFor(DRAWABLE.id, 100)).toBe(1 + 100 + POOL_ROWS);
    // fewer objects: what was asked stays
    expect(handles.rowsFor(DRAWABLE.id, 50)).toBe(1 + 100 + POOL_ROWS);
    // more objects: at least half as much again
    const before = 1 + 100 + POOL_ROWS;
    expect(handles.rowsFor(DRAWABLE.id, 101)).toBe(before + (before >>> 1));
    // far more: exactly what is needed, when that is more than half as much again
    expect(handles.rowsFor(DRAWABLE.id, 10_000)).toBe(1 + 10_000 + POOL_ROWS);
    // each table on its own
    expect(handles.rowsFor(SUBMESH.id, 0)).toBe(1 + POOL_ROWS);
  });

  it("count the handles held when more than the objects asked, and the rows freed but not yet back", async () => {
    const { host, handles } = await supply();
    // the core's table has room: the host's frame reserves it
    expect(host.beginFrame(capacities({ drawables: 1000 }), settings(1))).toBe(true);
    const taken: number[] = [];
    for (let i = 0; i < 300; i++) taken.push(handles.alloc(DRAWABLE.id));
    expect(taken).not.toContain(0);
    // 300 held, 0 asked: the held count is what is reserved for
    const held = 1 + 300 + POOL_ROWS;
    expect(handles.rowsFor(DRAWABLE.id, 0)).toBe(held);
    // 10 freed and 10 made again: 300 held and 10 rows the core has not taken back
    for (let i = 0; i < 10; i++) handles.free(DRAWABLE.id, taken[i]!);
    for (let i = 0; i < 10; i++) expect(handles.alloc(DRAWABLE.id)).not.toBe(0);
    expect(handles.rowsFor(DRAWABLE.id, 0)).toBe(held + (held >>> 1));
    host.plan();
  });
});

const index = (handle: number): number => handle & HANDLE_INDEX_MASK;
const generation = (handle: number): number => handle >>> 22;

/** A frame that opens with `drawables` objects wanted, and the host to run more. */
async function started(drawables = 0): Promise<CoreHost> {
  const host = await CoreHost.create([]);
  made.push(host);
  expect(host.beginFrame(capacities({ drawables }), settings(1))).toBe(true);
  return host;
}

let frameNumber = 1;
/** Plans the open frame and opens the next one. */
function nextFrame(host: CoreHost, drawables = 0): void {
  host.plan();
  expect(host.beginFrame(capacities({ drawables }), settings(++frameNumber))).toBe(true);
}

describe("the supply past the pool", () => {
  it("never answers 'retry next frame' while reserve remains: the core gives the rest one by one", async () => {
    frameNumber = 1;
    const host = await started(1000);
    const calls = vi.spyOn(host.memory.call, "table_try_alloc");
    const seen = new Set<number>();
    for (let i = 0; i < POOL_ROWS + 1000; i++) {
      const handle = host.alloc(DRAWABLE.id);
      expect(handle).not.toBe(0);
      expect(seen.has(index(handle))).toBe(false);
      seen.add(index(handle));
    }
    expect(calls.mock.calls.length).toBeGreaterThan(0);
    expect(calls.mock.calls.length).toBeLessThanOrEqual(1000);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("says how many rows it can give, freed rows apart until the core has them back, and none of a table nobody asked for (K63)", async () => {
    frameNumber = 1;
    const host = await started(10);
    expect(host.room(SKIN_INSTANCE.id)).toBe(0);
    const room = host.room(DRAWABLE.id), taken: number[] = [];
    expect(room).toBeGreaterThan(0);
    while (host.room(DRAWABLE.id) !== 0) taken.push(host.alloc(DRAWABLE.id));
    expect([taken.length, taken.includes(0)]).toEqual([room, false]);
    host.free(DRAWABLE.id, taken[0]!);
    expect(host.room(DRAWABLE.id)).toBe(0);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("answers 0 when the pool and the reserve are both used up: counted by the core, warned once, and nothing waits", async () => {
    frameNumber = 1;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await started(10);
    let made = 0;
    while (host.alloc(DRAWABLE.id) !== 0) made++;
    expect(made).toBeGreaterThanOrEqual(10 + POOL_ROWS);
    expect(host.alloc(DRAWABLE.id)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(2);
    // a reserve is what makes room again, in the same frame's table before the next frame_begin
    expect(host.reserve(DRAWABLE.id, 50)).toBe(true);
    for (let i = 0; i < 50; i++) expect(host.alloc(DRAWABLE.id)).not.toBe(0);
    host.plan();
  });
});

describe("first in, first out, and retirement", () => {
  it("a freed row is handed out again in the order it was freed, with a newer generation", async () => {
    frameNumber = 1;
    const host = await started(100);
    const taken: number[] = [];
    for (let i = 0; i < 100; i++) taken.push(host.alloc(DRAWABLE.id));
    const freed = [taken[40]!, taken[3]!, taken[77]!, taken[10]!];
    nextFrame(host, 100);
    for (const handle of freed) host.free(DRAWABLE.id, handle);
    // freed in this frame: back after the next plan and the frame_begin after that (R41); a fresh row is made first
    nextFrame(host, 100);
    nextFrame(host, 100);
    nextFrame(host, 100);
    const again: number[] = [];
    for (let i = 0; i < 100 + POOL_ROWS && again.length < freed.length; i++) {
      const handle = host.alloc(DRAWABLE.id);
      if (freed.some((old) => index(old) === index(handle))) again.push(handle);
    }
    expect(again.map(index)).toEqual(freed.map(index));
    for (let i = 0; i < freed.length; i++) expect(generation(again[i]!)).toBe(generation(freed[i]!) + 1);
    host.plan();
  });

  it("a row freed and made again in the same frame is not the same row", async () => {
    frameNumber = 1;
    const host = await started(10);
    const first = host.alloc(DRAWABLE.id);
    host.plan();
    host.beginFrame(capacities({ drawables: 10 }), settings(++frameNumber));
    host.free(DRAWABLE.id, first);
    const again = new Set<number>();
    for (let i = 0; i < 20; i++) again.add(index(host.alloc(DRAWABLE.id)));
    expect(again.has(index(first))).toBe(false);
    host.plan();
  });

  it("a stale handle is refused: its writes are skipped and counted, and the row's new owner is untouched", async () => {
    frameNumber = 1;
    const host = await started(4);
    const old = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(old, new Float32Array(16).fill(1));
    nextFrame(host, 4);
    host.free(DRAWABLE.id, old);
    nextFrame(host, 4);
    nextFrame(host, 4);
    let owner = 0;
    for (let i = 0; i < 4 + POOL_ROWS && !owner; i++) {
      const handle = host.alloc(DRAWABLE.id);
      if (index(handle) === index(old)) owner = handle;
    }
    expect(owner).not.toBe(0);
    expect(owner).not.toBe(old);
    host.meshes.setWorld(owner, new Float32Array(16).fill(2));
    host.meshes.setWorld(old, new Float32Array(16).fill(9));
    expect(host.memory.views(DRAWABLE).world[index(owner) * 16]).toBe(2);
    host.plan();
    expect(host.diagnostics().staleWrites).toBeGreaterThan(0);
  });

  it("a row whose generation reaches 1,023 is retired: it is never handed out again", async () => {
    frameNumber = 1;
    const host = await started(2);
    let handle = host.alloc(DRAWABLE.id);
    const slot = index(handle);
    let seen = generation(handle);
    let retired = false;
    // keep freeing and taking the same row (the only one the pool of this test follows)
    for (let turn = 0; turn < 1100 && seen < 1023; turn++) {
      nextFrame(host, 2);
      host.free(DRAWABLE.id, handle);
      nextFrame(host, 2);
      nextFrame(host, 2);
      let next = 0;
      for (let i = 0; i < 2 + POOL_ROWS; i++) {
        const taken = host.alloc(DRAWABLE.id);
        if (index(taken) === slot) next = taken;
        else host.free(DRAWABLE.id, taken);
      }
      if (!next) {
        retired = true;
        break;
      }
      handle = next;
      seen = generation(handle);
    }
    // the row was handed out with every generation up to 1,022 and then never again
    expect(retired).toBe(true);
    expect(seen).toBe(1022);
    host.plan();
  }, 120_000);
});

describe("the pool", () => {
  it("is filled again at begun: the frame after a drained pool takes from it without a call into the core", async () => {
    frameNumber = 1;
    const host = await started(10);
    for (let i = 0; i < POOL_ROWS + 5; i++) host.alloc(DRAWABLE.id);
    nextFrame(host, 10);
    const calls = vi.spyOn(host.memory.call, "table_try_alloc");
    const taken = new Set<number>();
    for (let i = 0; i < POOL_ROWS; i++) taken.add(host.alloc(DRAWABLE.id));
    expect(calls).not.toHaveBeenCalled();
    expect(taken.has(0)).toBe(false);
    expect(taken.size).toBe(POOL_ROWS);
    host.plan();
  });
});

describe("reserve", () => {
  it("grows the memory inside the call: a view taken before is detached, one taken after is whole, and rows keep their values", async () => {
    frameNumber = 1;
    const host = await started(4);
    const handle = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(handle, new Float32Array(16).fill(3));
    host.plan();
    const before = host.memory.views(DRAWABLE).world;
    const bytes = host.memory.memory.buffer.byteLength;
    expect(host.reserve(DRAWABLE.id, 50_000)).toBe(true);
    expect(host.memory.memory.buffer.byteLength).toBeGreaterThan(bytes);
    expect(before.length).toBe(0);
    const after = host.table(DRAWABLE).world;
    expect(after.buffer).toBe(host.memory.memory.buffer);
    expect(after.length).toBeGreaterThanOrEqual(50_000 * 16);
    expect(after[index(handle) * 16]).toBe(3);
  });

  it("is kept by the next frame_begin: the frame asks for at least what was reserved, and the log covers it", async () => {
    frameNumber = 1;
    const host = await started(4);
    host.plan();
    expect(host.reserve(DRAWABLE.id, 5000)).toBe(true);
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(++frameNumber))).toBe(true);
    expect(host.sent.drawables).toBeGreaterThanOrEqual(1 + 5000 + POOL_ROWS);
    expect(host.sent.logRows).toBeGreaterThanOrEqual(host.sent.drawables);
    host.plan();
  });

  it("counts the handles held and asks for nothing when there are no objects", async () => {
    frameNumber = 1;
    const host = await started(300);
    for (let i = 0; i < 300; i++) host.alloc(DRAWABLE.id);
    const bytes = host.memory.memory.buffer.byteLength;
    expect(host.reserve(DRAWABLE.id, 0)).toBe(true);
    expect(host.memory.memory.buffer.byteLength).toBe(bytes);
    host.plan();
    expect(host.reserve(SUBMESH.id, 100)).toBe(true);
    host.beginFrame(capacities(), settings(++frameNumber));
    expect(host.sent.submeshes).toBeGreaterThanOrEqual(1 + 100 + POOL_ROWS);
    host.plan();
  });
});

describe("a level of 20,000 drawables", () => {
  const LEVEL = 20_000;

  it("is reserved before the frame that creates it, and appears in that one frame", async () => {
    frameNumber = 1;
    const host = await started(0);
    host.plan();
    const calls = vi.spyOn(host.memory.call, "table_try_alloc");
    const grown = vi.spyOn(host.memory.memory, "grow");

    // the loader reserves: the memory grows here
    const bytes = host.memory.memory.buffer.byteLength;
    expect(host.reserve(DRAWABLE.id, LEVEL)).toBe(true);
    expect(host.memory.memory.buffer.byteLength).toBeGreaterThanOrEqual(bytes);
    expect(host.table(DRAWABLE).world.length).toBeGreaterThanOrEqual(LEVEL * 16);

    // the frame that creates the objects
    expect(host.beginFrame(capacities(), settings(++frameNumber))).toBe(true);
    const opened = host.memory.memory.buffer.byteLength;
    grown.mockClear();
    const handles = new Set<number>();
    for (let i = 0; i < LEVEL; i++) {
      const handle = host.alloc(DRAWABLE.id);
      expect(handle).not.toBe(0);
      handles.add(handle);
      host.meshes.setFlags(handle, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 0, 0, 0);
    }
    expect(handles.size).toBe(LEVEL);
    expect(calls.mock.calls.length).toBeLessThanOrEqual(LEVEL);
    host.plan();
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(LEVEL);
    expect(host.diagnostics().createRefused).toBe(0);
    expect(host.diagnostics().logOverflows).toBe(0);
    // no growth after the reserve and the frame's start: not while creating, and not while planning
    expect(grown).not.toHaveBeenCalled();
    expect(host.memory.memory.buffer.byteLength).toBe(opened);
  });

  it("then a steady frame allocates nothing on the page", async () => {
    frameNumber = 1;
    const host = await started(0);
    host.plan();
    expect(host.reserve(DRAWABLE.id, LEVEL)).toBe(true);
    host.beginFrame(capacities(), settings(++frameNumber));
    const handles = new Int32Array(LEVEL);
    for (let i = 0; i < LEVEL; i++) {
      handles[i] = host.alloc(DRAWABLE.id);
      host.meshes.setFlags(handles[i]! >>> 0, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 0, 0, 0);
    }
    const steady = (): void => {
      host.plan();
      host.beginFrame(capacities({ drawables: LEVEL }), settings(++frameNumber));
      const one = host.alloc(DRAWABLE.id);
      host.free(DRAWABLE.id, one);
    };
    for (let i = 0; i < 20; i++) steady();
    const gc = globalThis as { gc?: () => void };
    gc.gc?.();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 300; i++) steady();
    const grew = process.memoryUsage().heapUsed - before;
    // with `--expose-gc` the number is exact; without it the page's heap may hold garbage of its own, so the bound is wide
    expect(grew).toBeLessThan(gc.gc ? 128 * 1024 : 8 * 1024 * 1024);
    host.plan();
  });
});
