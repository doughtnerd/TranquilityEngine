// The render core's TypeScript host against the committed module (ADR 0827; the proof's task P3): the memory's views,
// the handles and their pools, the writer's rows and the log, and the frame the feeds run in. Everything goes through
// what a renderer calls: `CoreHost`, `CoreMemory`, `MeshWriter` and `offerFeed`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MESH, STATUS_OK, SUBMESH } from "./abi";
import { CoreHost, POOL_ROWS, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { CoreMemory } from "./CoreMemory";
import { offerFeed, type CoreFeed } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK, MeshWriter, NO_VIS_SLOT } from "./MeshWriter";

const T = DRAWABLE.groups.TRANSFORM, F = DRAWABLE.groups.FLAGS, P = DRAWABLE.groups.PARAMS;

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

/** A matrix whose 16 elements are `value`, `value + 1`, ... */
function matrix(value: number): Float32Array {
  return Float32Array.from({ length: 16 }, (_, i) => value + i);
}

const row = (handle: number): number => handle & HANDLE_INDEX_MASK;
const worldOf = (host: CoreHost, handle: number): number[] => [...host.memory.views(DRAWABLE).world.subarray(row(handle) * 16, row(handle) * 16 + 16)];
const prevOf = (host: CoreHost, handle: number): number[] => [...host.memory.views(DRAWABLE).prevWorld.subarray(row(handle) * 16, row(handle) * 16 + 16)];

afterEach(() => {
  CoreHost.current?.dispose();
  renderCoreSwitches.extraction = renderCoreSwitches.casterFeed = renderCoreSwitches.cascades = false;
  vi.restoreAllMocks();
});

describe("the host and the module", () => {
  it("makes the page's one core, and a second host is refused until the first is disposed", async () => {
    const host = await CoreHost.create({});
    expect(CoreHost.current).toBe(host);
    await expect(CoreHost.create({})).rejects.toThrow("already in use");
    host.dispose();
    expect(CoreHost.current).toBeNull();
    const next = await CoreHost.create({});
    expect(next.memory).toBe(host.memory); // one instance of the module a page
  });

  it("reserves each row table for the objects asked, the pool and row 0, and the logs for as many rows as the drawables", async () => {
    const host = await CoreHost.create({});
    expect(host.memory.capacity(DRAWABLE.id)).toBe(0);
    expect(host.beginFrame(capacities({ drawables: 100, batches: 3 }), settings(1))).toBe(true);
    expect(host.memory.capacity(DRAWABLE.id)).toBe(1 + 100 + POOL_ROWS);
    expect(host.memory.capacity(BATCH.id)).toBe(1 + 3 + POOL_ROWS);
    for (const table of [MESH, SUBMESH, MATERIAL]) expect(host.memory.capacity(table.id)).toBe(1 + POOL_ROWS);
    expect(host.memory.logRows).toBe(1 + 100 + POOL_ROWS);
    expect(host.memory.log(DRAWABLE.id).length).toBe(1 + host.memory.logRows);
    expect(host.plan().refused).toBe(false);
    // a capacity never goes down
    host.beginFrame(capacities(), settings(2));
    expect(host.memory.capacity(DRAWABLE.id)).toBe(1 + 100 + POOL_ROWS);
    host.plan();
  });
});

describe("views over the core's memory", () => {
  it("what is written through the views is what the core reads: a frame's world is the next frame's prev_world", async () => {
    const host = await CoreHost.create({});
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
    const host = await CoreHost.create({});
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
    const host = await CoreHost.create({});
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    host.plan();
    const epoch = host.memory.epoch;
    const views = host.memory.views(DRAWABLE);
    host.beginFrame(capacities({ drawables: 4 }), settings(2));
    host.plan();
    expect(host.memory.epoch).toBe(epoch);
    expect(host.memory.views(DRAWABLE)).toBe(views);
  });

  it("a write through views taken before the tables moved throws in a development build, and works once they are taken again", async () => {
    const host = await CoreHost.create({});
    host.beginFrame(capacities({ drawables: 4 }), settings(1));
    const handle = host.alloc(DRAWABLE.id);
    const writer = new MeshWriter(host.memory); // a writer the host does not keep bound
    writer.setWorld(handle, matrix(1));
    host.memory.call.scene_reserve(DRAWABLE.id, 5000); // the table moves to a larger block
    expect(() => writer.setWorld(handle, matrix(2))).toThrow(/views taken at epoch \d+; the tables moved/);
    expect(() => writer.setFlags(handle, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 0, 0, 0)).toThrow(/tables moved/);
    writer.bind();
    writer.setWorld(handle, matrix(3));
    expect(worldOf(host, handle)).toEqual([...matrix(3)]);
    host.plan();
  });
});

describe("handles", () => {
  it("come from a pool filled in beginFrame, then from the core one at a time, and a full table refuses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await CoreHost.create({});
    const calls = vi.spyOn(host.memory.call, "table_try_alloc");
    // room for 300 objects beside the pool's 256
    host.beginFrame(capacities({ drawables: 300 }), settings(1));
    const made = new Set<number>();
    for (let i = 0; i < POOL_ROWS; i++) made.add(host.alloc(DRAWABLE.id));
    expect(calls).not.toHaveBeenCalled(); // the pool: no call into the module
    for (let i = 0; i < 300; i++) made.add(host.alloc(DRAWABLE.id));
    expect(calls).toHaveBeenCalledTimes(300); // past the pool: the fallback
    expect(made.has(0)).toBe(false);
    expect(made.size).toBe(POOL_ROWS + 300);
    expect(new Set([...made].map(row)).size).toBe(made.size);

    // the table is full: 557 rows hold 556 objects
    expect(host.alloc(DRAWABLE.id)).toBe(0);
    expect(host.alloc(DRAWABLE.id)).toBe(0);
    expect(host.createRefused).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    host.plan();
    expect(host.diagnostics().createRefused).toBe(2);

    // the next frame reserves for what is held and fills the pool again
    host.beginFrame(capacities(), settings(2));
    expect(host.memory.capacity(DRAWABLE.id)).toBeGreaterThanOrEqual(1 + 556 + POOL_ROWS);
    calls.mockClear();
    expect(host.alloc(DRAWABLE.id)).not.toBe(0);
    expect(calls).not.toHaveBeenCalled();
    host.plan();
  });

  it("allocRun gives rows one after another", async () => {
    const host = await CoreHost.create({});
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
    const host = await CoreHost.create({});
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
    host.meshes.setParams(gone, [1, 1, 0, 0], 0.5);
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
    const host = await CoreHost.create({});
    host.beginFrame(capacities({ drawables: 4, batches: 1 }), settings(1));
    const a = host.alloc(DRAWABLE.id), b = host.alloc(DRAWABLE.id);
    const w = host.meshes;
    const log = host.memory.log(DRAWABLE.id);
    w.setWorld(a, matrix(1));
    w.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, 7, 3, 0.25, 2);
    w.setParams(a, [2, 3, 4, 5], 0.5);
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
    expect([...d.params.subarray(row(a) * 16, row(a) * 16 + 9)]).toEqual([2, 3, 4, 5, 0, 0, 0, 0, 0.5]);

    host.plan();
    expect(log[0]).toBe(0);
    expect(d.dirty[row(a)]).toBe(0);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);
  });

  it("writes the rows of the batch, mesh, submesh and material tables whole, each in its own log", async () => {
    const host = await CoreHost.create({});
    host.beginFrame(capacities({ drawables: 1, batches: 1, meshes: 1, submeshes: 2, materials: 1 }), settings(1));
    const w = host.meshes;
    const mesh = host.alloc(MESH.id), material = host.alloc(MATERIAL.id), batch = host.alloc(BATCH.id), drawable = host.alloc(DRAWABLE.id);
    const submeshes = [...host.allocRun(SUBMESH.id, 2)];
    w.writeMaterial(material, 1, 0b1001, 0.4, 0, [1, 1, 0, 0], 7);
    w.writeSubmesh(submeshes[0]!, 0, 30, 0, 0);
    w.writeSubmesh(submeshes[1]!, 30, 6, 1, 0);
    w.writeMesh(mesh, 0b11, 1, 0, 24, 36, [-1, -2, -3, 1, 2, 3], row(submeshes[0]!), 2);
    w.writeBatch(batch, 0b111, row(mesh), row(material), row(submeshes[0]!), 2);
    w.writeBatch(batch, 0b111, row(mesh), row(material), row(submeshes[0]!), 2);
    w.setLevel(drawable, 2, row(batch), row(mesh));
    expect(() => w.setLevel(drawable, 8, row(batch), row(mesh))).toThrow(RangeError);

    for (const [table, rows] of [[BATCH, 1], [MESH, 1], [SUBMESH, 2], [MATERIAL, 1]] as const) expect(host.memory.log(table.id)[0], table.name).toBe(rows);
    const m = host.memory.views(MESH);
    expect([...m.localBounds.subarray(row(mesh) * 6, row(mesh) * 6 + 6)]).toEqual([-1, -2, -3, 1, 2, 3]);
    expect([m.vertexCount[row(mesh)], m.indexCount[row(mesh)], m.submeshFirst[row(mesh)], m.submeshCount[row(mesh)]]).toEqual([24, 36, row(submeshes[0]!), 2]);
    const s = host.memory.views(SUBMESH);
    expect([s.indexStart[row(submeshes[1]!)], s.indexCount[row(submeshes[1]!)], s.materialSlot[row(submeshes[1]!)]]).toEqual([30, 6, 1]);
    const mat = host.memory.views(MATERIAL);
    expect([mat.surface[row(material)], mat.flags[row(material)], mat.version[row(material)]]).toEqual([1, 0b1001, 7]);
    expect(mat.alphaCutoff[row(material)]).toBeCloseTo(0.4);
    const b = host.memory.views(BATCH);
    expect([b.flags[row(batch)], b.mesh[row(batch)], b.material[row(batch)], b.submeshFirst[row(batch)], b.submeshCount[row(batch)]]).toEqual([0b111, row(mesh), row(material), row(submeshes[0]!), 2]);
    const d = host.memory.views(DRAWABLE);
    expect([...d.levelBatch.subarray(row(drawable) * 8, row(drawable) * 8 + 8)]).toEqual([0, 0, row(batch), 0, 0, 0, 0, 0]);
    expect(d.mesh[row(drawable)]).toBe(row(mesh));

    host.plan();
    const live = host.diagnostics().rowsLive;
    expect([live[DRAWABLE.id], live[BATCH.id], live[MESH.id], live[SUBMESH.id], live[MATERIAL.id]]).toEqual([1, 1, 1, 2, 1]);
  });
});

describe("a frame and its feeds", () => {
  function feed(part: CoreFeed["part"], said: string[], name: string): CoreFeed {
    return {
      part,
      prepare(_host, c, s) {
        said.push(`${name}:prepare`);
        c.drawables = Math.max(c.drawables, 8);
        s.viewCount = 0;
      },
      write(host) {
        said.push(`${name}:write`);
        if (part === null) host.meshes.setWorld(host.alloc(DRAWABLE.id), matrix(1));
      },
      apply(host, summary) {
        said.push(`${name}:apply:${summary.frame}:${host.batchRanges().count}`);
      },
      detach() {
        said.push(`${name}:detach`);
      },
    };
  }

  it("runs the owner's feeds around frame_begin and plan, a feed with a part only while its switch is on", async () => {
    const owner = {};
    const said: string[] = [];
    const takeBack = [offerFeed(owner, feed(null, said, "rows")), offerFeed(owner, feed("casterFeed", said, "casters")), offerFeed({}, feed(null, said, "another owner's"))];
    const host = await CoreHost.create(owner);
    const summary = host.frame({ frame: 5, dt: 1 / 60, time: 2, origin: [1024, 0, -2048] });
    expect(said).toEqual(["rows:prepare", "rows:write", "rows:apply:5:0"]);
    expect(summary.frame).toBe(5);
    expect(summary.refused).toBe(false);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);

    said.length = 0;
    renderCoreSwitches.casterFeed = true;
    host.frame({ frame: 6, dt: 1 / 60, time: 2, origin: [0, 0, 0] });
    expect(said).toEqual(["rows:prepare", "casters:prepare", "rows:write", "casters:write", "rows:apply:6:0", "casters:apply:6:0"]);

    // the lists of the later tasks: there, and empty until the core's stages fill them
    expect(host.instanceStreams().count).toBe(0);
    expect(host.casterRows().count).toBe(0);
    expect(host.movedCasters().count).toBe(0);
    expect(host.batchRanges().columns.batch).toBeInstanceOf(Uint32Array);

    said.length = 0;
    host.dispose();
    expect(said).toEqual(["rows:detach", "casters:detach"]);
    for (const take of takeBack) take();
  });

  it("has the feeds offered for its owner load their code before it is made, and no other owner's", async () => {
    const owner = {};
    const said: string[] = [];
    const loading = (name: string): CoreFeed => ({
      ...feed(null, said, name),
      load: () => Promise.resolve().then(() => void said.push(`${name}:loaded`)),
    });
    const takeBack = [offerFeed(owner, loading("rows")), offerFeed(owner, feed(null, said, "plain")), offerFeed({}, loading("another owner's"))];
    const host = await CoreHost.create(owner);
    expect(said).toEqual(["rows:loaded"]);
    host.dispose();
    for (const take of takeBack) take();

    // a load that fails: no host is made, and the core is free for the next
    const broken = offerFeed(owner, { ...feed(null, said, "broken"), load: () => Promise.reject(new Error("no such chunk")) });
    await expect(CoreHost.create(owner)).rejects.toThrow("no such chunk");
    expect(CoreHost.current === null).toBe(true);
    broken();
    (await CoreHost.create(owner)).dispose();
  });

  it("says once that a part whose switch is on has no feed yet", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = await CoreHost.create({});
    host.frame({ frame: 1, dt: 0, time: 0, origin: [0, 0, 0] });
    expect(warn).not.toHaveBeenCalled();
    renderCoreSwitches.cascades = true;
    host.frame({ frame: 2, dt: 0, time: 0, origin: [0, 0, 0] });
    host.frame({ frame: 3, dt: 0, time: 0, origin: [0, 0, 0] });
    const cascades = warn.mock.calls.filter(([message]) => String(message).includes("renderCore.cascades"));
    expect(cascades.length).toBe(1);
    expect(String(cascades[0]![0])).toContain("task P7b");
  });
});

describe("the module", () => {
  it("is loaded once", async () => {
    expect(await CoreMemory.load()).toBe(await CoreMemory.load());
  });
});
