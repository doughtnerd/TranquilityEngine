// The render core's TypeScript host against the committed module (ADR 0827; the proof's tasks P3 and P3b): the
// memory's views, the handles and their pools, the writer's rows and the log, the rings, and the frame the feeds run
// in. Everything goes through what a renderer calls: `CoreHost`, `CoreMemory`, `MeshWriter` and a list of feeds.
import { afterEach, describe, expect, it, vi } from "vitest";
import { AMBIENT_OCCLUSION, BATCH, CAPACITIES, CLOUD_VALUES, COOKIE_RECT, DRAWABLE, DRAWABLE_FLAGS, FRAME_FLAGS, FRAME_SETTINGS, GLOBAL_ILLUMINATION, GROUP_DEPTH, IES_PROFILE, MATERIAL, MESH, MESH_VERTEX_LAYOUT_POSITION, SKY_VALUES, STATUS_NO_DEVICE, STATUS_OK, SUBMESH, TIER_FLAGS, VIEW_INPUTS, VIRTUAL_SHADOWS } from "./abi";
import { CoreBusyError, CoreHost, type FrameCapacities, type FrameClock, type FrameInputs } from "./CoreHost";
import { CoreMemory } from "./CoreMemory";
import type { CoreFeed } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { FRAME_RECORDS } from "./frameRecords";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, MeshWriter, NO_VIS_SLOT } from "./MeshWriter";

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
    const writer = new MeshWriter(host.memory, () => undefined); // a writer the host does not keep bound; the frame opened the window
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
    expect([mat.surface[first], mat.flags[first], mat.version[first], mat.alphaSlot[first]]).toEqual([1, 0b1001, 7, 3]);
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

  // Task FX25 (Q18): the whole way, from the device's rule to the answer: the null device refuses a buffer past WebGPU's
  // default `maxBufferSize`, `mesh_commit` answers 0 and the host false.
  it("answers false for a mesh the device refuses, each time it is asked, and true once the mesh fits", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {}), failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const host = await CoreHost.create([], { device: "null" });
    made.push(host);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    host.beginFrame(capacities({ meshes: 1 }), settings(1));
    const mesh = host.alloc(MESH.id);
    const VERTEX = 12, MOST = 256 * 1024 * 1024; // a position; the limit in bytes
    expect(host.meshAlloc(mesh, (Math.floor(MOST / VERTEX) + 1) * VERTEX, 6, MESH_VERTEX_LAYOUT_POSITION)).not.toBe(0);
    expect(host.meshCommit(mesh)).toBe(false);
    expect(host.meshCommit(mesh), "asked again, with no room made again").toBe(false);
    const said = [...warned.mock.calls, ...failed.mock.calls].map((line) => String(line[0]));
    expect(said.filter((line) => line.includes("a buffer has a size, within maxBufferSize"))).toHaveLength(1);

    expect(host.meshAlloc(mesh, 3 * VERTEX, 6, MESH_VERTEX_LAYOUT_POSITION)).not.toBe(0);
    expect(host.meshCommit(mesh)).toBe(true);
  }, 60_000);

  it("a mesh freed while the core has no device (one lost, none attached yet) is held no more", async () => {
    const host = await CoreHost.create([], { device: "null" });
    made.push(host);
    host.beginFrame(capacities({ meshes: 1 }), settings(1));
    const mesh = host.alloc(MESH.id);
    expect(host.meshAlloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION)).not.toBe(0);
    expect(host.diagnostics().meshesHeld).toBe(1);
    host.meshFree(mesh);
    host.free(MESH.id, mesh);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    expect(host.diagnostics().meshesHeld).toBe(0);
  }, 60_000);

  // Task Q34: the export's own answers from the null build's device, which has the memory and says so at the next poll.
  it("says a mesh's memory is not vouched for until the device has answered, a frame later", async () => {
    const host = await CoreHost.create([], { device: "null" });
    made.push(host);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    host.beginFrame(capacities({ meshes: 1 }), settings(1));
    const mesh = host.alloc(MESH.id);
    expect(host.meshAlloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION)).not.toBe(0);
    expect([host.meshCommit(mesh), host.meshWaits, host.meshAnswer(mesh)]).toEqual([true, true, "waits"]);
    host.plan();
    expect(host.executeFrame(0)).toBe(STATUS_OK);
    expect(host.meshAnswer(mesh)).toBe("taken");
    expect([host.meshCommit(mesh), host.meshWaits]).toEqual([true, false]);
    // the words of the other answers, which this device never gives
    const answer = vi.spyOn(host.memory.call, "mesh_commit").mockReturnValue(4);
    expect([host.meshCommit(mesh), host.meshAnswer(mesh), host.meshRefusedForGood]).toEqual([false, "lost", false]);
    answer.mockReturnValue(0);
    expect(host.meshAnswer(mesh)).toBe("refused");
    answer.mockReturnValue(2);
    expect([host.meshAnswer(mesh), host.meshRefusedForGood]).toEqual(["refused", true]);
  });
});

describe("the write window (ruling R55)", () => {
  /** A host with two drawables written in frame 1 (worlds 10 and 50) and planned. */
  async function twoRows(drawables = 8): Promise<{ host: CoreHost; a: number; b: number }> {
    const host = await makeHost();
    host.beginFrame(capacities({ drawables }), settings(1));
    const a = host.alloc(DRAWABLE.id), b = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(a, matrix(10));
    host.meshes.setWorld(b, matrix(50));
    host.plan();
    return { host, a, b };
  }

  it("a move written before beginFrame lands in the table once, and after plan the frame before's world is its prev_world", async () => {
    const { host, a } = await twoRows();
    const open = vi.spyOn(host.memory.call, "frame_open");
    // the World is synced: the first write opens the window, and goes straight into the row
    host.meshes.setWorld(a, matrix(20));
    expect(open).toHaveBeenCalledTimes(1);
    expect(worldOf(host, a)).toEqual([...matrix(20)]);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    const log = host.memory.log(DRAWABLE.id);
    expect([...log.subarray(0, 2)]).toEqual([1, row(a)]);
    // it moves again in the same sync: the same row, once in the log, its last matrix; the window is open already
    host.meshes.setWorld(a, matrix(30));
    expect(log[0]).toBe(1);
    expect(open).toHaveBeenCalledTimes(1);

    expect(host.beginFrame(capacities({ drawables: 8 }), settings(2))).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    host.plan();
    expect(worldOf(host, a)).toEqual([...matrix(30)]);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    expect(host.diagnostics().staleWrites).toBe(0);

    // the next plan's window opens again: prev_world catches up then
    host.meshes.setWorld(a, matrix(40));
    expect(open).toHaveBeenCalledTimes(2);
    expect(prevOf(host, a)).toEqual([...matrix(30)]);
    host.beginFrame(capacities({ drawables: 8 }), settings(3));
    host.plan();
  });

  it("a move, then a beginFrame that grows the table, then plan: the write moved with the table", async () => {
    const { host, a, b } = await twoRows(4);
    host.meshes.setWorld(a, matrix(20));
    const before = host.memory.views(DRAWABLE).world;
    const epoch = host.memory.epoch;
    expect(host.beginFrame(capacities({ drawables: 5000 }), settings(2))).toBe(true);
    expect(host.memory.epoch).not.toBe(epoch);
    expect(host.memory.views(DRAWABLE).world).not.toBe(before);
    expect(host.memory.log(DRAWABLE.id)[0]).toBe(1);
    expect(worldOf(host, a)).toEqual([...matrix(20)]);
    // a row made in the frame takes its matrix after frame_begin, as before
    const c = host.alloc(DRAWABLE.id);
    host.meshes.setWorld(c, matrix(70));
    host.plan();
    expect(worldOf(host, a)).toEqual([...matrix(20)]);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    expect(prevOf(host, c)).toEqual([...matrix(70)]);
    expect(worldOf(host, b)).toEqual([...matrix(50)]);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(3);
    expect(host.diagnostics().logOverflows).toBe(0);
  });

  it("moves in a frame the core refuses are kept: prev_world stays the last planned frame's, and the next frame reads them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { host, a, b } = await twoRows();
    host.meshes.setWorld(a, matrix(20));
    host.beginFrame(capacities({ drawables: 8 }), settings(2));
    host.plan();

    // frame 3: moves at the sync, then a frame the core refuses (two views counted, room for one)
    host.meshes.setWorld(a, matrix(30));
    host.meshes.setWorld(b, matrix(60));
    expect(host.beginFrame(capacities({ drawables: 8, views: 1 }), settings(3, { viewCount: 2 }))).toBe(false);
    expect(host.plan().refused).toBe(true);
    expect(prevOf(host, a)).toEqual([...matrix(20)]);

    // frame 4: a moves again; b does not
    host.meshes.setWorld(a, matrix(40));
    expect(prevOf(host, a)).toEqual([...matrix(20)]);
    expect(host.beginFrame(capacities({ drawables: 8 }), settings(4))).toBe(true);
    expect(host.plan().refused).toBe(false);
    expect(worldOf(host, a)).toEqual([...matrix(40)]);
    expect(prevOf(host, a)).toEqual([...matrix(20)]);
    // b's move of the refused frame was read in frame 4: the next open makes it b's prev_world
    host.meshes.setWorld(a, matrix(41));
    expect(prevOf(host, b)).toEqual([...matrix(60)]);
    expect(prevOf(host, a)).toEqual([...matrix(40)]);
    host.beginFrame(capacities({ drawables: 8 }), settings(5));
    host.plan();
  });

  it("moves in a frame with no core frame at all are read by the next, which keeps the last planned world as prev_world", async () => {
    const { host, a, b } = await twoRows();
    const open = vi.spyOn(host.memory.call, "frame_open");
    // a frame the renderer skipped the core: moves at the sync, no beginFrame, no plan
    host.meshes.setWorld(a, matrix(20));
    host.meshes.setWorld(b, matrix(55));
    // the next frame
    host.meshes.setWorld(a, matrix(30));
    expect(open).toHaveBeenCalledTimes(1);
    expect(host.beginFrame(capacities({ drawables: 8 }), settings(3))).toBe(true);
    host.plan();
    expect(worldOf(host, a)).toEqual([...matrix(30)]);
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    expect(worldOf(host, b)).toEqual([...matrix(55)]);
    // both were read as written in that plan: the next open copies them
    host.meshes.setWorld(a, matrix(31));
    expect(prevOf(host, b)).toEqual([...matrix(55)]);
    expect(prevOf(host, a)).toEqual([...matrix(30)]);
  });

  it("a move and then a free of the same renderer before beginFrame: the row is freed, not live, and starts clean", async () => {
    const { host, a, b } = await twoRows();
    host.meshes.setWorld(a, matrix(20));
    host.free(DRAWABLE.id, a); // no move is taken back: the core frees the row before it reads the log
    expect(host.beginFrame(capacities({ drawables: 8 }), settings(2))).toBe(true);
    host.plan();
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);
    expect(host.diagnostics().staleWrites).toBe(0);
    expect(worldOf(host, a)).toEqual(new Array(16).fill(0));
    expect(prevOf(host, a)).toEqual(new Array(16).fill(0));
    expect(host.memory.views(DRAWABLE).dirty[row(a)]).toBe(0);
    expect(worldOf(host, b)).toEqual([...matrix(50)]);
    // a write through the freed handle now is stale, and skipped
    host.meshes.setWorld(a, matrix(21));
    expect(worldOf(host, a)).toEqual(new Array(16).fill(0));
    host.beginFrame(capacities({ drawables: 8 }), settings(3));
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(1);
  });

  it("a call on the may-grow list between two moves inside the window: both moves land", async () => {
    const { host, a, b } = await twoRows();
    host.meshes.setWorld(a, matrix(20));
    const epoch = host.memory.epoch;
    // the tables move to larger blocks while the window is open
    expect(host.memory.call.scene_reserve(DRAWABLE.id, 50_000)).toBe(STATUS_OK);
    expect(host.memory.epoch).not.toBe(epoch);
    host.meshes.setWorld(b, matrix(60));
    expect(worldOf(host, a)).toEqual([...matrix(20)]);
    expect(worldOf(host, b)).toEqual([...matrix(60)]);
    expect([...host.memory.log(DRAWABLE.id).subarray(0, 3)]).toEqual([2, row(a), row(b)]);
    expect(host.beginFrame(capacities({ drawables: 8 }), settings(2))).toBe(true);
    host.plan();
    expect(prevOf(host, a)).toEqual([...matrix(10)]);
    expect(prevOf(host, b)).toEqual([...matrix(50)]);
    expect(host.diagnostics().staleWrites).toBe(0);
    host.meshes.setWorld(a, matrix(21));
    expect(prevOf(host, b)).toEqual([...matrix(60)]);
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

  it("takes a frame in which a feed throws as a refused frame: no feed applies it, the error is said once a feed, and the next frame runs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const said: string[] = [];
    let throwIn: "prepare" | "write" | "apply" | null = null;
    const broken = feed("casterFeed", said, "broken");
    const throwing: CoreFeed = {
      ...broken,
      prepare(host, c, s) {
        broken.prepare(host, c, s);
        if (throwIn === "prepare") throw new Error("broken prepare");
      },
      write(host) {
        broken.write(host);
        if (throwIn === "write") throw new Error("broken write");
      },
      apply(host, summary) {
        if (throwIn === "apply") throw new Error("broken apply");
        broken.apply(host, summary);
      },
    };
    renderCoreSwitches.casterFeed = true;
    const host = await makeHost([feed(null, said, "rows"), throwing, feed(null, said, "after")]);
    for (const phase of ["prepare", "write", "apply", "write"] as const) {
      throwIn = phase;
      said.length = 0;
      const summary = host.frame({ frame: 10, dt: 1 / 60, time: 1, origin: [0, 0, 0] });
      expect([phase, summary.refused]).toEqual([phase, true]);
      // a feed after the one that threw does not run on in its step, and none applies the frame (one before it that
      // already applied it is told by the summary)
      expect(said.filter((line) => line.startsWith("after:apply") || line.startsWith("broken:apply") || line.startsWith(`after:${phase}`) || (phase !== "apply" && line.includes(":apply")))).toEqual([]);
      throwIn = null;
      said.length = 0;
      const next = host.frame({ frame: 11, dt: 1 / 60, time: 1, origin: [0, 0, 0] });
      expect([phase, next.refused, said.filter((line) => line.includes(":apply")).length]).toEqual([phase, false, 3]);
    }
    // said once for the feed, with what it threw, in the engine's style
    expect(error.mock.calls.length).toBe(1);
    expect(String(error.mock.calls[0]![0])).toMatch(/^\[myco\] .*casterFeed/);
    expect(error.mock.calls[0]).toContainEqual(new Error("broken prepare"));
    expect(host.diagnostics().errorsLost).toBe(0);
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
    // said once, counted every time (layout revision 12's `errors_reported`): three frames, three errors
    expect(host.diagnostics().errorsReported).toBe(3);
    // every error was read and acknowledged: none was lost for want of room, however many frames were refused
    for (let frame = 4; frame < 600; frame++) {
      host.beginFrame(capacities({ drawables: 4, views: 1 }), settings(frame, { viewCount: 2 }));
      host.plan();
    }
    expect(host.diagnostics().errorsLost).toBe(0);
    expect(host.diagnostics().errorsReported).toBe(599);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("the render core reported an error")).length).toBe(1);

    // a frame whose counts fit runs
    expect(host.beginFrame(capacities({ drawables: 4, views: 2 }), settings(600, { viewCount: 2 }))).toBe(true);
    expect(host.plan().refused).toBe(false);
  });
});

describe("a loader's reserve (task B15)", () => {
  it("adds up the reserves loaders ask between two frames: the table has room for all of them", async () => {
    const host = await makeHost();
    expect(host.beginFrame(capacities(), settings(1))).toBe(true);
    host.plan();
    // a scene load and a streamed cell, one after the other before the next frame
    expect(host.reserve(DRAWABLE.id, 3000)).toBe(true);
    expect(host.reserve(DRAWABLE.id, 3000)).toBe(true);
    expect(host.allocRun(DRAWABLE.id, 6000)).toHaveLength(6000);
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("is not made inside the write window, which a row given back after the plan opens: it waits for the next frame_begin, ahead of the frame that creates", async () => {
    const host = await makeHost();
    expect(host.beginFrame(capacities({ drawables: 1 }), settings(1))).toBe(true);
    const handle = host.drawables.create(7);
    host.drawables.setFlags(handle, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 0, 0, 0);
    host.plan();
    // a renderer destroyed at the frame's end gives its row back: the first write after the plan opens the window
    host.drawables.release(handle);
    const reserved = vi.spyOn(host.memory.call, "scene_reserve");
    const bytes = host.memory.memory.buffer.byteLength;
    // a loader that finishes now (a scene load at the frame's end, a model's parse)
    expect(host.reserve(DRAWABLE.id, 5000)).toBe(true);
    expect(reserved).not.toHaveBeenCalled();
    expect(host.memory.memory.buffer.byteLength).toBe(bytes);
    // the next frame makes it before its frame_begin, and creates them all
    expect(host.beginFrame(capacities(), settings(2))).toBe(true);
    expect(reserved).toHaveBeenCalledTimes(1);
    expect(host.sent.drawables).toBeGreaterThanOrEqual(1 + 5000);
    expect(host.allocRun(DRAWABLE.id, 5000)).toHaveLength(5000);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(0);
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});

describe("layout revision 7's capacities", () => {
  it("writes the LOD groups' rows and the palette arena's joints with the rest: 0 unless a caller reserves them, and never lower", async () => {
    const host = await makeHost();
    // what the core is handed, read as frame_begin is called (the argument block is reused after it)
    const sent: [number, number][] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host.memory.data;
      sent.push([data.getUint32(at + CAPACITIES.fields.lodGroups.offset, true), data.getUint32(at + CAPACITIES.fields.paletteJoints.offset, true)]);
      return frameBegin(at, settingsAt);
    });
    const written = (call: number): [number, number] => sent[call]!;
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(1))).toBe(true);
    expect(written(0)).toEqual([0, 0]);
    expect([host.sent.lodGroups, host.sent.paletteJoints]).toEqual([0, 0]);
    host.plan();
    expect(host.beginFrame(capacities({ drawables: 4, lodGroups: 6, paletteJoints: 64 }), settings(2))).toBe(true);
    expect(written(1)).toEqual([6, 64]);
    expect([host.sent.lodGroups, host.sent.paletteJoints]).toEqual([6, 64]);
    expect(host.plan().refused).toBe(false);
    expect(host.beginFrame(capacities({ drawables: 4, lodGroups: 2 }), settings(3))).toBe(true);
    expect(written(2)).toEqual([6, 64]);
    host.plan();
  });

  it("a frame run through the feeds asks for neither unless a feed raises it", async () => {
    const host = await makeHost([
      { part: null, prepare: (_host, c) => void (c.lodGroups = 3), write() {}, apply() {}, detach() {} },
    ]);
    host.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect([host.sent.lodGroups, host.sent.paletteJoints]).toEqual([3, 0]);
  });
});

describe("layout revision 11's lists (tables 22, 27, 29)", () => {
  it("writes each list's capacity, never lower, and its rows this frame; 0 unless asked", async () => {
    const host = await makeHost();
    // what the core is handed, read as frame_begin is called (the argument block is reused after it)
    const sent: number[][] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host.memory.data;
      const c = CAPACITIES.fields, f = FRAME_SETTINGS.fields;
      sent.push([
        data.getUint32(at + c.morphWeights.offset, true), data.getUint32(at + c.crowdAgents.offset, true), data.getUint32(at + c.terrainPatches.offset, true),
        data.getUint32(settingsAt + f.morphWeightCount.offset, true), data.getUint32(settingsAt + f.crowdAgentCount.offset, true), data.getUint32(settingsAt + f.terrainPatchCount.offset, true),
      ]);
      return frameBegin(at, settingsAt);
    });
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(1))).toBe(true);
    expect(sent[0]).toEqual([0, 0, 0, 0, 0, 0]);
    expect([host.sent.morphWeights, host.sent.crowdAgents, host.sent.terrainPatches]).toEqual([0, 0, 0]);
    host.plan();
    expect(host.beginFrame(capacities({ drawables: 4, morphWeights: 48, crowdAgents: 1000, terrainPatches: 256 }), settings(2, { morphWeightCount: 12, crowdAgentCount: 900, terrainPatchCount: 70 }))).toBe(true);
    expect(sent[1]).toEqual([48, 1000, 256, 12, 900, 70]);
    expect([host.sent.morphWeights, host.sent.crowdAgents, host.sent.terrainPatches]).toEqual([48, 1000, 256]);
    // the tables hold the rows asked for
    expect([22, 27, 29].map((table) => host.memory.capacity(table))).toEqual([48, 1000, 256]);
    expect(host.plan().refused).toBe(false);
    // a smaller frame keeps the capacities and writes its own counts
    expect(host.beginFrame(capacities({ drawables: 4, crowdAgents: 10 }), settings(3, { crowdAgentCount: 10 }))).toBe(true);
    expect(sent[2]).toEqual([48, 1000, 256, 0, 10, 0]);
    host.plan();
  });

  it("a frame run through the feeds starts each from 0", async () => {
    let frames = 0;
    const host = await makeHost([
      { part: null, prepare: (_host, c, s) => { if (frames++ === 0) { c.terrainPatches = 64; s.terrainPatchCount = 5; } }, write() {}, apply() {}, detach() {} },
    ]);
    host.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect([host.sent.terrainPatches, host.settings.terrainPatchCount]).toEqual([64, 5]);
    host.frame({ frame: 2, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect([host.sent.terrainPatches, host.capacities.terrainPatches, host.settings.terrainPatchCount]).toEqual([64, 0, 0]);
  });
});

describe("layout revision 15's fields (CM4's task S2)", () => {
  it("hands the core the tier's bits as 16, and every word no task writes yet as 0, whatever the args block held", async () => {
    const host = await makeHost();
    const f = FRAME_SETTINGS.fields;
    const sent: { tierFlags: number; unwritten: number[] }[] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host.memory.data;
      sent.push({
        tierFlags: data.getUint16(settingsAt + f.tierFlags.offset, true),
        unwritten: [
          data.getUint32(at + CAPACITIES.fields.decals.offset, true),
          data.getUint32(at + CAPACITIES.fields.fieldInstances.offset, true),
          data.getUint8(settingsAt + f.manyLights.offset),
          ...[f.environmentImage, f.environmentPrefilterVersion, f.cookieAtlasSize, f.frameRecordBytes].map((field) => data.getUint32(settingsAt + field.offset, true)),
        ],
      });
      return frameBegin(at, settingsAt);
    });
    // (another call left its bytes in the block)
    const args = host.memory.call.args_ptr() >>> 0;
    host.memory.sync();
    new Uint8Array(host.memory.data.buffer, args, CAPACITIES.stride + FRAME_SETTINGS.stride).fill(0xff);
    // bits on both sides of the eighth, the last one a byte would have held
    const tierFlags = TIER_FLAGS.LOD_CROSSFADE | TIER_FLAGS.GLOBAL_ILLUMINATION | 0x100;
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(1, { tierFlags }))).toBe(true);
    expect(sent).toEqual([{ tierFlags, unwritten: [0, 0, 0, 0, 0, 0, 0] }]);
    host.plan();
  });

  it("asks the core for its caster rows in a whole frame whose tier has virtual shadow maps, and in no other (task D8b3a)", async () => {
    const host = await CoreHost.create([], { device: "null", wholeFrame: true });
    made.push(host);
    const asked: boolean[] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      asked.push((host.memory.data.getUint32(settingsAt + FRAME_SETTINGS.fields.flags.offset, true) & FRAME_FLAGS.CASTER_FEED) !== 0);
      return frameBegin(at, settingsAt);
    });
    for (const [at, tierFlags] of [0, TIER_FLAGS.VIRTUAL_SHADOWS, TIER_FLAGS.LOD_CROSSFADE].entries()) {
      host.beginFrame(capacities({ drawables: 4 }), settings(at + 1, { tierFlags }));
      host.plan();
    }
    expect(asked).toEqual([false, true, false]);
  });

  it("hands the core the environment a feed says, and none in a frame no feed says one (task D13a)", async () => {
    let says = true;
    const host = await makeHost([
      { part: null, prepare: (_host, _capacities, s) => { if (says) Object.assign(s, { environmentFlags: 1, environment: [2, 3, 0.25, 0.5], environmentImage: 7, environmentPrefilterVersion: 9 }); }, write() {}, apply() {}, detach() {} },
    ]);
    const f = FRAME_SETTINGS.fields;
    const sent: number[][] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host.memory.data;
      sent.push([
        data.getUint8(settingsAt + f.environmentFlags.offset),
        ...[0, 1, 2, 3].map((i) => data.getFloat32(settingsAt + f.environment.offset + i * 4, true)),
        ...[f.environmentImage, f.environmentPrefilterVersion].map((field) => data.getUint32(settingsAt + field.offset, true)),
      ]);
      return frameBegin(at, settingsAt);
    });
    host.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    says = false;
    host.frame({ frame: 2, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect(sent).toEqual([[1, 2, 3, 0.25, 0.5, 7, 9], [0, 0, 0, 0, 0, 0, 0]]);
  });

  it("puts the frame's records behind the settings, each where the core looks for it, and none of the last frame's in the next (CM4's S3)", async () => {
    const begun: { bytes: number; records: { opcode: number; version: number; at: number }[]; exposure: number; image: number }[] = [];
    let writes = true;
    const host = await makeHost([
      {
        part: null,
        prepare: (_host, _capacities, s) => {
          if (!writes) return;
          const records = s.records!;
          // (a cookie's 28 bytes leave a gap before the next record)
          records.data.setUint32(records.add(COOKIE_RECT) + COOKIE_RECT.fields.image.offset, 77, true);
          records.data.setFloat32(records.add(SKY_VALUES) + SKY_VALUES.fields.exposure.offset, 1.5, true);
          for (const layout of [CLOUD_VALUES, AMBIENT_OCCLUSION, VIRTUAL_SHADOWS, GLOBAL_ILLUMINATION, IES_PROFILE, AMBIENT_OCCLUSION]) records.add(layout);
        },
        write() {},
        apply() {},
        detach() {},
      },
    ]);
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host.memory.data, bytes = data.getUint32(settingsAt + FRAME_SETTINGS.fields.frameRecordBytes.offset, true);
      const from = settingsAt + FRAME_SETTINGS.stride, records = [];
      // as `render_core::scene::records` walks them: by the headers, each on 8 bytes from the settings' end
      for (let place = 0; place < bytes; ) {
        const opcode = data.getUint16(from + place, true);
        const layout = Object.values(FRAME_RECORDS).find((known) => known.opcode === opcode);
        if (!layout) throw new Error(`no record of kind ${opcode} at ${place}`);
        records.push({ opcode, version: data.getUint16(from + place + 2, true), at: place });
        place = Math.ceil((place + layout.stride) / 8) * 8;
      }
      const sky = records.find((record) => record.opcode === SKY_VALUES.opcode)?.at;
      begun.push({ bytes, records, exposure: sky === undefined ? NaN : data.getFloat32(from + sky + SKY_VALUES.fields.exposure.offset, true), image: data.getUint32(from + COOKIE_RECT.fields.image.offset, true) });
      return frameBegin(at, settingsAt);
    });
    const clock = (frame: number): FrameClock => ({ frame, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect(host.frame(clock(1)).refused).toBe(false);
    const written = [COOKIE_RECT, SKY_VALUES, CLOUD_VALUES, AMBIENT_OCCLUSION, VIRTUAL_SHADOWS, GLOBAL_ILLUMINATION, IES_PROFILE, AMBIENT_OCCLUSION];
    expect(begun[0]!.records.map(({ opcode, version }) => [opcode, version])).toEqual(written.map((layout) => [layout.opcode, layout.version]));
    expect(begun[0]!.records[1]!.at).toBe(32);
    expect([begun[0]!.exposure, begun[0]!.image]).toEqual([1.5, 77]);
    writes = false;
    expect(host.frame(clock(2)).refused).toBe(false);
    expect([begun[1]!.bytes, begun[1]!.records]).toEqual([0, []]);
  });
});

describe("the group call (task C2, layout revision 7)", () => {
  it("writes leave into the masks block the pass capacity sized, calls execute_group, and returns its status and done", async () => {
    const host = await makeHost();
    const memory = host.memory;
    expect(memory.seamLeave.length).toBe(0); // no block before a frame with a pass
    expect(host.beginFrame(capacities({ passes: 40 }), settings(1))).toBe(true);
    expect(host.plan().refused).toBe(false);
    // two words a half for 40 pass rows: leave at seam_masks_ptr, done right after it
    const ptr = memory.call.seam_masks_ptr() >>> 0;
    expect(ptr).not.toBe(0);
    expect([memory.seamLeave.byteOffset, memory.seamLeave.length]).toEqual([ptr, 2]);
    expect([memory.seamDone.byteOffset, memory.seamDone.length]).toEqual([ptr + 8, 2]);
    const call = vi.spyOn(memory.call, "execute_group");
    // a third word is past the half (more rows than the capacity): not read, and done is not overwritten
    const result = host.executeGroup(GROUP_DEPTH, Uint32Array.of(5, 0x8000_0000, 7));
    expect(call).toHaveBeenCalledWith(GROUP_DEPTH);
    // the core's status as it is: no device here, so the glue answers NoDevice before the body (C2's stub answers
    // NotImplemented with a device); nothing encoded either way
    expect(result.status).toBe(call.mock.results[0]!.value >>> 0);
    expect(result.status).toBe(STATUS_NO_DEVICE);
    expect([...memory.seamLeave]).toEqual([5, 0x8000_0000]);
    expect(result.done).toBe(memory.seamDone);
    expect([...result.done]).toEqual([0, 0]);
    expect(result.ms).toBeGreaterThanOrEqual(0);
    // a shorter leave clears the words after it
    host.executeGroup(GROUP_DEPTH, Uint32Array.of(1));
    expect([...memory.seamLeave]).toEqual([1, 0]);
  });

  it("re-reads the block after a call that grows the memory, and after a frame that grows the pass capacity", async () => {
    const host = await makeHost();
    const memory = host.memory;
    expect(host.beginFrame(capacities({ passes: 40 }), settings(1))).toBe(true);
    host.plan();
    const before = memory.seamLeave;
    // what an allocation inside the module would do (the group call is one that may)
    memory.memory.grow(1);
    expect(before.length).toBe(0); // detached
    host.executeGroup(GROUP_DEPTH, Uint32Array.of(3, 4));
    expect(memory.seamLeave.buffer).toBe(memory.memory.buffer);
    expect([...memory.seamLeave]).toEqual([3, 4]);

    // 100 pass rows: four words a half, at the address the core gives now
    expect(host.beginFrame(capacities({ passes: 100 }), settings(2))).toBe(true);
    host.plan();
    const ptr = memory.call.seam_masks_ptr() >>> 0;
    expect([memory.seamLeave.byteOffset, memory.seamLeave.length]).toEqual([ptr, 4]);
    expect([memory.seamDone.byteOffset, memory.seamDone.length]).toEqual([ptr + 16, 4]);
    expect([...memory.seamLeave]).toEqual([0, 0, 0, 0]); // frame_begin zeroes both halves
    // the block never shrinks: a frame asking fewer passes keeps four words (the host's capacity never goes down either)
    expect(host.beginFrame(capacities({ passes: 8 }), settings(3))).toBe(true);
    host.plan();
    expect(memory.seamLeave.length).toBe(4);
  });
});

describe("the module", () => {
  it("is loaded once", async () => {
    expect(await CoreMemory.load()).toBe(await CoreMemory.load());
  });
});
