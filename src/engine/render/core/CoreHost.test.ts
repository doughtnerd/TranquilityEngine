// The render core's TypeScript host against the committed module (ADR 0827; the proof's tasks P3 and P3b): the
// memory's views, the handles and their pools, the writer's rows and the log, the rings, and the frame the feeds run
// in. Everything goes through what a renderer calls: `CoreHost`, `CoreMemory`, `MeshWriter` and a list of feeds.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MESH, STATUS_OK, SUBMESH, VIEW_INPUTS } from "./abi";
import { CoreBusyError, CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { CoreMemory } from "./CoreMemory";
import type { CoreFeed } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, MeshWriter, NO_VIS_SLOT, type MovedRows } from "./MeshWriter";

const T = DRAWABLE.groups.TRANSFORM, F = DRAWABLE.groups.FLAGS, P = DRAWABLE.groups.PARAMS;

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number, over: Partial<FrameInputs> = {}): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false, ...over };
}

/** A matrix whose 16 elements are `value`, `value + 1`, ... */
function matrix(value: number): Float32Array {
  return Float32Array.from({ length: 16 }, (_, i) => value + i);
}

const row = (handle: number): number => handle & HANDLE_INDEX_MASK;
const worldOf = (host: CoreHost, handle: number): number[] => [...host.memory.views(DRAWABLE).world.subarray(row(handle) * 16, row(handle) * 16 + 16)];
const prevOf = (host: CoreHost, handle: number): number[] => [...host.memory.views(DRAWABLE).prevWorld.subarray(row(handle) * 16, row(handle) * 16 + 16)];

/** The hosts a test made, disposed after it: the page has one core. */
const made: CoreHost[] = [];
async function makeHost(feeds: readonly CoreFeed[] = []): Promise<CoreHost> {
  const host = await CoreHost.create(feeds);
  made.push(host);
  return host;
}

afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  renderCoreSwitches.extraction = renderCoreSwitches.casterFeed = renderCoreSwitches.cascades = false;
  vi.restoreAllMocks();
});

describe("the host and the module", () => {
  it("makes the page's one core; a second host is refused, and told when the first is disposed", async () => {
    const host = await makeHost();
    const refused = await CoreHost.create([]).then(
      () => null,
      (err: unknown) => err,
    );
    expect(refused).toBeInstanceOf(CoreBusyError);
    expect((refused as Error).message).toContain("already in use");
    let free = false;
    void (refused as CoreBusyError).released.then(() => (free = true));
    await Promise.resolve();
    expect(free).toBe(false);
    host.dispose();
    await (refused as CoreBusyError).released;
    expect(free).toBe(true);
    const next = await makeHost();
    expect(next.memory).toBe(host.memory); // one instance of the module a page
  });

  it("reserves each row table for the objects asked, its pool and row 0, the logs for as many rows as the drawables, and says what it sent", async () => {
    const host = await makeHost();
    expect(host.memory.capacity(DRAWABLE.id)).toBe(0);
    expect(host.sent.drawables).toBe(0);
    expect(host.beginFrame(capacities({ drawables: 100, batches: 3, visSlots: 40, views: 2, instances: 500 }), settings(1))).toBe(true);
    // the rows beside the objects asked for are the same for every table: row 0 and the pool
    const beside = host.sent.meshes;
    expect(beside).toBeGreaterThan(1);
    expect(host.sent.drawables).toBe(100 + beside);
    expect(host.sent.batches).toBe(3 + beside);
    for (const [table, name] of [[DRAWABLE, "drawables"], [BATCH, "batches"], [MESH, "meshes"], [SUBMESH, "submeshes"], [MATERIAL, "materials"]] as const) expect(host.memory.capacity(table.id), name).toBe(host.sent[name]);
    expect(host.sent.logRows).toBe(host.sent.drawables);
    expect(host.memory.logRows).toBe(host.sent.logRows);
    expect(host.memory.log(DRAWABLE.id).length).toBe(1 + host.memory.logRows);
    // the lists are sized as asked
    expect([host.sent.visSlots, host.sent.views, host.sent.instances]).toEqual([40, 2, 500]);
    expect(host.memory.capacity(VIEW_INPUTS.id)).toBe(2 * 40);
    expect(host.plan().refused).toBe(false);
    // a capacity never goes down
    host.beginFrame(capacities({ visSlots: 8 }), settings(2));
    expect(host.sent.drawables).toBe(100 + beside);
    expect(host.sent.visSlots).toBe(40);
    host.plan();
  });
});

describe("views over the core's memory", () => {
  it("what is written through the views is what the core reads: a frame's world is the next frame's prev_world", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const a = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(a, matrix(10));
    host.plan();
    // a row written for the first time: the core gave it prev_world = world
    expect(prevOf(host, a)).toEqual([...matrix(10)]);

    host.beginFrame(capacities({ drawables: 4 }), settings(2));
    host.meshes.setWorld(a, matrix(20));
    host.plan();
    expect(worldOf(host, a)).toEqual([...matrix(20)]);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);

    // a frame in which it does not move: prev_world catches up, and nothing is in the log
    host.beginFrame(capacities({ drawables: 4 }), settings(3));
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(0);
    host.plan();
    expect(prevOf(host, a)).toEqual([...matrix(20)]);
  });

  it("a view made before a call that grows the memory is detached; one made after is not", async () => {
    const host = await makeHost();
    const memory = host.memory;
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const handle = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(handle, matrix(1));
    host.plan();
    const before = memory.views(DRAWABLE).world;
    const epoch = memory.epoch;
    const bytes = memory.memory.buffer.byteLength;

    expect(memory.call.scene_reserve(DRAWABLE.id, 200_000)).toBe(STATUS_OK);
    expect(memory.memory.buffer.byteLength).toBeGreaterThan(bytes);
    expect(before.length).toBe(0); // detached: a write through it would be lost without an error
    expect(memory.epoch).toBeGreaterThan(epoch);
    const after = memory.views(DRAWABLE).world;
    expect(after.length).toBe(200_000 * 16);
    expect(after.buffer).toBe(memory.memory.buffer);
    // the rows moved with the table
    expect([...after.subarray(row(handle) * 16, row(handle) * 16 + 16)]).toEqual([...matrix(1)]);
  });

  it("a frame that moves nothing makes no view again", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    host.plan();
    const epoch = host.memory.epoch;
    const views = host.memory.views(DRAWABLE);
    host.beginFrame(capacities({ drawables: 4 }), settings(2));
    host.plan();
    expect(host.memory.epoch).toBe(epoch);
    expect(host.memory.views(DRAWABLE)).toBe(views);
  });

  it("a writer whose views are from before the tables moved takes them again, and its write lands", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const handle = host.alloc(DRAWABLE.id);
    const writer = new MeshWriter(host.memory); // a writer the host does not keep bound
    writer.setWorld(handle, matrix(1));
    host.memory.call.scene_reserve(DRAWABLE.id, 5000); // the table moves to a larger block
    writer.setWorld(handle, matrix(2));
    writer.setFlags(handle, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 0, 0, 0);
    expect(worldOf(host, handle)).toEqual([...matrix(2)]);
    expect(host.memory.views(DRAWABLE).flags[row(handle)]).toBe(DRAWABLE_FLAGS.LIVE);
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("memory that grew outside any call of the core is noticed: the views are taken again and nothing is thrown", async () => {
    const host = await makeHost();
    const memory = host.memory;
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const handle = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(handle, matrix(1));
    const before = memory.views(DRAWABLE).world;
    // what an allocation inside the module would do between two of the host's calls
    memory.memory.grow(1);
    expect(before.length).toBe(0);
    host.meshes.setWorld(handle, matrix(5));
    host.meshes.setParams(handle, [2, 2, 0, 0]);
    expect(worldOf(host, handle)).toEqual([...matrix(5)]);
    expect(memory.views(DRAWABLE).world.buffer).toBe(memory.memory.buffer);
    expect(host.plan().refused).toBe(false);
    // and with nothing written in between: the host's own reads take them again
    memory.memory.grow(1);
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(2))).toBe(true);
    expect(host.table(DRAWABLE).world.buffer).toBe(memory.memory.buffer);
    expect(worldOf(host, handle)).toEqual([...matrix(5)]);
    expect(host.plan().refused).toBe(false);
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});

describe("handles", () => {
  it("come from a pool filled in beginFrame, then from the core one at a time, and a full table refuses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await makeHost();
    const calls = vi.spyOn(host.memory.call, "table_try_alloc");
    // room for 300 objects beside the pool
    host.beginFrame(capacities({ drawables: 300 }), settings(1));
    const pool = host.sent.drawables - 1 - 300;
    expect(pool).toBeGreaterThan(0);
    const handles = new Set<number>();
    for (let i = 0; i < pool; i++) handles.add(host.alloc(DRAWABLE.id));
    expect(calls).not.toHaveBeenCalled(); // the pool: no call into the module
    for (let i = 0; i < 300; i++) handles.add(host.alloc(DRAWABLE.id));
    expect(calls).toHaveBeenCalledTimes(300); // past the pool: the fallback
    expect(handles.has(0)).toBe(false);
    expect(handles.size).toBe(pool + 300);
    expect(new Set([...handles].map(row)).size).toBe(handles.size);

    // the table is full: every row but row 0 holds an object
    expect(host.alloc(DRAWABLE.id)).toBe(0);
    expect(host.alloc(DRAWABLE.id)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(2);

    // the next frame reserves for what is held and fills the pool again
    host.beginFrame(capacities(), settings(2));
    expect(host.sent.drawables).toBeGreaterThanOrEqual(1 + pool + 300 + pool);
    calls.mockClear();
    expect(host.alloc(DRAWABLE.id)).not.toBe(0);
    expect(calls).not.toHaveBeenCalled();
    host.plan();
  });

  it("allocRun gives rows one after another", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ submeshes: 64 }), settings(1));
    const first = [...host.allocRun(SUBMESH.id, 3)];
    expect(first.map(row)).toEqual([row(first[0]!), row(first[0]!) + 1, row(first[0]!) + 2]);
    host.plan();
    // a freed row comes back first, alone: a run does not take it
    host.free(SUBMESH.id, first[1]!);
    host.beginFrame(capacities({ submeshes: 64 }), settings(2));
    host.plan();
    host.beginFrame(capacities({ submeshes: 64 }), settings(3));
    const second = [...host.allocRun(SUBMESH.id, 4)];
    expect(second.length).toBe(4);
    for (let i = 1; i < 4; i++) expect(row(second[i]!)).toBe(row(second[0]!) + i);
    expect(second.map(row)).not.toContain(row(first[1]!));
    host.plan();
  });

  it("a write through the handle of a freed row is skipped and counted", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const kept = host.alloc(DRAWABLE.id), gone = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(kept, matrix(1));
    host.meshes.setWorld(gone, matrix(2));
    host.plan();
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);

    host.beginFrame(capacities({ drawables: 4 }), settings(2));
    host.free(DRAWABLE.id, gone);
    host.plan(); // the free takes effect: the row's generation is bumped and the row is zero
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);

    host.beginFrame(capacities({ drawables: 4 }), settings(3));
    host.meshes.setWorld(gone, matrix(9));
    host.meshes.setParams(gone, [1, 1, 0, 0]);
    host.meshes.setWorld(0, matrix(9)); // the null handle: skipped, and not a stale write
    expect(worldOf(host, gone)).toEqual(new Array(16).fill(0));
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(0);
    host.plan();
    const diagnostics = host.diagnostics();
    expect(diagnostics.staleWrites).toBe(2);
    expect(diagnostics.rowsLive[DRAWABLE.id]).toBe(1);
    expect(worldOf(host, kept)).toEqual([...matrix(1)]);
  });
});

describe("the mesh writer", () => {
  it("puts a row in the log once, however many of its groups are written", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 4, batches: 1 }), settings(1));
    const a = host.alloc(DRAWABLE.id), b = host.alloc(DRAWABLE.id);
    const w = host.meshes;
    const log = host.memory.log(DRAWABLE.id);
    w.setWorld(a, matrix(1));
    w.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, 7, 3, 0.25, 2);
    w.setParams(a, [2, 3, 4, 5]);
    w.setWorld(a, matrix(2));
    expect(log[0]).toBe(1);
    expect(log[1]).toBe(row(a));
    const d = host.memory.views(DRAWABLE);
    expect(d.dirty[row(a)]).toBe(T | F | P);
    w.setWorld(b, matrix(3));
    expect([...log.subarray(0, 3)]).toEqual([2, row(a), row(b)]);

    // the values are in the columns the layout names
    expect(d.flags[row(a)]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    expect([d.layerMask[row(a)], d.visSlot[row(a)], d.sortId[row(a)], d.sortOffset[row(a)], d.renderLayer[row(a)]]).toEqual([1, 7, 3, 0.25, 2]);
    expect([...d.params.subarray(row(a) * 16, row(a) * 16 + 4)]).toEqual([2, 3, 4, 5]);

    host.plan();
    expect(log[0]).toBe(0);
    expect(d.dirty[row(a)]).toBe(0);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);
  });

  it("writes the rows of the batch, mesh, submesh and material tables whole, each in its own log", async () => {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables: 1, batches: 2, meshes: 1, submeshes: 2, materials: 2 }), settings(1));
    const w = host.meshes;
    const mesh = host.alloc(MESH.id), batch = host.alloc(BATCH.id), fading = host.alloc(BATCH.id), drawable = host.alloc(DRAWABLE.id);
    const materials = [...host.allocRun(MATERIAL.id, 2)];
    const submeshes = [...host.allocRun(SUBMESH.id, 2)];
    w.writeMaterial(materials[0]!, 1, 0b1001, 0.4, 3, [2, 2, 0.5, 0.25], 7);
    w.writeMaterial(materials[1]!, 0, 0b1000, 0, 0, [1, 1, 0, 0], 1);
    w.writeSubmesh(submeshes[0]!, 0, 30, 0, 0);
    w.writeSubmesh(submeshes[1]!, 30, 6, 1, 0);
    w.writeMesh(mesh, 0b11, 1, 0, 24, 36, [-1, -2, -3, 1, 2, 3], row(submeshes[0]!), 2);
    w.writeBatch(fading, 0b1111, row(mesh), row(materials[0]!), 2, row(submeshes[0]!), 2, 0);
    w.writeBatch(batch, 0b111, row(mesh), row(materials[0]!), 2, row(submeshes[0]!), 2, row(fading));
    w.writeBatch(batch, 0b111, row(mesh), row(materials[0]!), 2, row(submeshes[0]!), 2, row(fading));
    const levels = new Uint32Array(DRAWABLE_LEVELS), casters = new Uint32Array(DRAWABLE_LEVELS);
    levels[0] = levels[1] = casters[0] = row(batch);
    levels[2] = row(fading);
    w.setLevels(drawable, levels, casters, row(mesh));

    for (const [table, rows] of [[BATCH, 2], [MESH, 1], [SUBMESH, 2], [MATERIAL, 2]] as const) expect(host.memory.log(table.id)[0], table.name).toBe(rows);
    const m = host.memory.views(MESH);
    expect([...m.localBounds.subarray(row(mesh) * 6, row(mesh) * 6 + 6)]).toEqual([-1, -2, -3, 1, 2, 3]);
    expect([m.vertexCount[row(mesh)], m.indexCount[row(mesh)], m.submeshFirst[row(mesh)], m.submeshCount[row(mesh)]]).toEqual([24, 36, row(submeshes[0]!), 2]);
    const s = host.memory.views(SUBMESH);
    expect([s.indexStart[row(submeshes[1]!)], s.indexCount[row(submeshes[1]!)], s.materialSlot[row(submeshes[1]!)]]).toEqual([30, 6, 1]);
    const mat = host.memory.views(MATERIAL);
    const first = row(materials[0]!);
    expect([mat.surface[first], mat.flags[first], mat.version[first], mat.alphaTexture[first]]).toEqual([1, 0b1001, 7, 3]);
    expect(mat.alphaCutoff[first]).toBeCloseTo(0.4);
    expect([...mat.alphaUv.subarray(first * 4, first * 4 + 4)]).toEqual([2, 2, 0.5, 0.25]);
    const b = host.memory.views(BATCH);
    expect([b.flags[row(batch)], b.mesh[row(batch)], b.material[row(batch)], b.materialCount[row(batch)], b.submeshFirst[row(batch)], b.submeshCount[row(batch)], b.fadeBatch[row(batch)]]).toEqual([0b111, row(mesh), first, 2, row(submeshes[0]!), 2, row(fading)]);
    expect(b.fadeBatch[row(fading)]).toBe(0);
    const d = host.memory.views(DRAWABLE);
    expect([...d.levelBatch.subarray(row(drawable) * 8, row(drawable) * 8 + 8)]).toEqual([row(batch), row(batch), row(fading), 0, 0, 0, 0, 0]);
    expect([...d.casterBatch.subarray(row(drawable) * 8, row(drawable) * 8 + 8)]).toEqual([row(batch), 0, 0, 0, 0, 0, 0, 0]);
    expect(d.mesh[row(drawable)]).toBe(row(mesh));

    host.plan();
    const live = host.diagnostics().rowsLive;
    expect([live[DRAWABLE.id], live[BATCH.id], live[MESH.id], live[SUBMESH.id], live[MATERIAL.id]]).toEqual([1, 2, 1, 2, 2]);
  });

  it("writes the renderers queued as moved when the window opens: each once, with its last matrix, into every row it has", async () => {
    const host = await makeHost();
    const w = host.meshes;
    host.beginFrame(capacities({ drawables: 8 }), settings(1));
    const one: MovedRows = { handles: [host.alloc(DRAWABLE.id), host.alloc(DRAWABLE.id)], matrix: matrix(1), queue: 0, at: 0 };
    const two: MovedRows = { handles: [host.alloc(DRAWABLE.id), 0], matrix: matrix(2), queue: 0, at: 0 }; // its second row is not made yet
    const gone: MovedRows = { handles: [host.alloc(DRAWABLE.id)], matrix: matrix(3), queue: 0, at: 0 };
    const unplaced: MovedRows = { handles: [host.alloc(DRAWABLE.id)], matrix: null, queue: 0, at: 0 };
    w.flushWorlds(); // nothing queued: nothing written
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(0);
    host.plan();

    // the World is synced outside the window: moves are queued
    w.queueWorld(one);
    w.queueWorld(two);
    one.matrix = matrix(10); // it moved again before the frame: its last matrix is the one written
    w.queueWorld(one);
    w.queueWorld(gone);
    w.queueWorld(unplaced); // no matrix: nothing to write
    // released before the frame: its move is taken back, and its row freed
    w.unqueueWorld(gone);
    host.free(DRAWABLE.id, gone.handles[0]!);
    one.matrix = matrix(77); // changed with no word to the writer: the queue has the matrix it was told of
    host.beginFrame(capacities({ drawables: 8 }), settings(2));
    w.flushWorlds();
    // the rows in the order they were first queued, each once
    const log = host.memory.log(DRAWABLE.id);
    expect([...log.subarray(1, 1 + log[0]!)]).toEqual([row(one.handles[0]!), row(one.handles[1]!), row(two.handles[0]!)]);
    expect(worldOf(host, one.handles[0]!)).toEqual([...matrix(10)]);
    expect(worldOf(host, one.handles[1]!)).toEqual([...matrix(10)]);
    expect(worldOf(host, two.handles[0]!)).toEqual([...matrix(2)]);
    expect(worldOf(host, gone.handles[0]!)).toEqual(new Array(16).fill(0));
    expect(worldOf(host, unplaced.handles[0]!)).toEqual(new Array(16).fill(0));
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(0); // the freed row was not written to

    // a frame in which none moved writes none
    host.beginFrame(capacities({ drawables: 8 }), settings(3));
    w.flushWorlds();
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(0);
    host.plan();

    // queued again in a later frame, and more rows in a frame than the queue began with
    w.queueWorld(two);
    const many: MovedRows[] = [];
    host.beginFrame(capacities({ drawables: 700 }), settings(4));
    for (let i = 0; i < 600; i++) many.push({ handles: [host.alloc(DRAWABLE.id)], matrix: matrix(100 + i), queue: 0, at: 0 });
    for (const rows of many) w.queueWorld(rows);
    w.flushWorlds();
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(601);
    expect(worldOf(host, two.handles[0]!)).toEqual([...matrix(2)]);
    expect(worldOf(host, many[0]!.handles[0]!)).toEqual([...matrix(100)]);
    expect(worldOf(host, many[599]!.handles[0]!)).toEqual([...matrix(699)]);
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});

describe("a frame and its feeds", () => {
  function feed(part: CoreFeed["part"], said: string[], name: string): CoreFeed {
    return {
      part,
      prepare(_host, c, s) {
        said.push(`${name}:prepare:${s.viewCount}`);
        c.drawables = Math.max(c.drawables, 8);
        c.views = Math.max(c.views, s.viewCount + 1);
        c.visSlots = Math.max(c.visSlots, 16);
        s.viewCount += 1;
      },
      write(host) {
        said.push(`${name}:write:${host.sent.visSlots}`);
        if (part === null) host.meshes.setWorld(host.alloc(DRAWABLE.id), matrix(1));
      },
      apply(host, summary) {
        said.push(`${name}:apply:${summary.frame}:${summary.viewCount}:${host.batchRanges().count}`);
      },
      detach() {
        said.push(`${name}:detach`);
      },
    };
  }

  it("runs its feeds around frame_begin and plan, in order, a feed with a part only while its switch is on", async () => {
    const said: string[] = [];
    const feeds = [feed(null, said, "rows"), feed("casterFeed", said, "casters")];
    const host = await makeHost(feeds);
    const summary = host.frame({ frame: 5, dt: 1 / 60, time: 2, origin: [1024, 0, -2048] });
    expect(said).toEqual(["rows:prepare:0", "rows:write:16", "rows:apply:5:1:0"]);
    expect(summary.frame).toBe(5);
    expect(summary.refused).toBe(false);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);

    // a later feed takes the counts where the one before left them
    said.length = 0;
    renderCoreSwitches.casterFeed = true;
    host.frame({ frame: 6, dt: 1 / 60, time: 2, origin: [0, 0, 0] });
    expect(said).toEqual(["rows:prepare:0", "casters:prepare:1", "rows:write:16", "casters:write:16", "rows:apply:6:2:0", "casters:apply:6:2:0"]);

    // the lists of the later tasks: there, and empty until the core's stages fill them
    expect(host.instanceStreams().count).toBe(0);
    expect(host.casterRows().count).toBe(0);
    expect(host.movedCasters().count).toBe(0);
    expect(host.batchRanges().columns.batch).toBeInstanceOf(Uint32Array);
    // and the results ring has nothing a stage put there
    expect(host.readResults(() => undefined)).toBe(0);

    // a feed that joins the list runs from the next frame
    said.length = 0;
    renderCoreSwitches.casterFeed = false;
    feeds.push(feed(null, said, "late"));
    host.frame({ frame: 7, dt: 1 / 60, time: 2, origin: [0, 0, 0] });
    expect(said.filter((line) => line.includes(":prepare"))).toEqual(["rows:prepare:0", "late:prepare:1"]);

    said.length = 0;
    host.dispose();
    expect(said).toEqual(["rows:detach", "casters:detach", "late:detach"]);
  });

  it("has its feeds load their code before it is made", async () => {
    const said: string[] = [];
    const loading = (name: string): CoreFeed => ({
      ...feed(null, said, name),
      load: () => Promise.resolve().then(() => void said.push(`${name}:loaded`)),
    });
    const host = await makeHost([loading("rows"), feed(null, said, "plain")]);
    expect(said).toEqual(["rows:loaded"]);
    host.dispose();

    // a load that fails: no host is made, and the core is free for the next
    await expect(CoreHost.create([{ ...feed(null, said, "broken"), load: () => Promise.reject(new Error("no such chunk")) }])).rejects.toThrow("no such chunk");
    await makeHost();
  });

  it("says once that a part whose switch is on has no feed yet", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await makeHost();
    host.frame({ frame: 1, dt: 0, time: 0, origin: [0, 0, 0] });
    expect(warn).not.toHaveBeenCalled();
    renderCoreSwitches.cascades = true;
    host.frame({ frame: 2, dt: 0, time: 0, origin: [0, 0, 0] });
    host.frame({ frame: 3, dt: 0, time: 0, origin: [0, 0, 0] });
    const cascades = warn.mock.calls.filter(([message]) => String(message).includes("renderCore.cascades"));
    expect(cascades.length).toBe(1);
    expect(String(cascades[0]![0])).toContain("task P7b");
  });

  it("skips a frame the core refuses for its settings, warns of that kind of error once, and leaves no error in the ring", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await makeHost();
    // two views counted, room for one
    for (let frame = 1; frame <= 3; frame++) {
      expect(host.beginFrame(capacities({ drawables: 4, views: 1 }), settings(frame, { viewCount: 2 }))).toBe(false);
      const summary = host.plan();
      expect(summary.refused).toBe(true);
      expect(host.batchRanges().count).toBe(0);
    }
    const errors = warn.mock.calls.filter(([message]) => String(message).includes("the render core reported an error"));
    expect(errors.length).toBe(1);
    expect(String(errors[0]![0])).toContain("frame 1 was skipped");
    // every error was read and acknowledged: none was lost for want of room, however many frames were refused
    for (let frame = 4; frame < 600; frame++) {
      host.beginFrame(capacities({ drawables: 4, views: 1 }), settings(frame, { viewCount: 2 }));
      host.plan();
    }
    expect(host.diagnostics().errorsLost).toBe(0);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("the render core reported an error")).length).toBe(1);

    // a frame whose counts fit runs
    expect(host.beginFrame(capacities({ drawables: 4, views: 2 }), settings(600, { viewCount: 2 }))).toBe(true);
    expect(host.plan().refused).toBe(false);
  });
});

describe("the module", () => {
  it("is loaded once", async () => {
    expect(await CoreMemory.load()).toBe(await CoreMemory.load());
  });
});
