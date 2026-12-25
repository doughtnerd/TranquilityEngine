// The drawable writer (`DrawableWriter.ts`, task B2; `api-and-models.md` sections 3.1 to 3.3), through its own
// interface, against the committed module: each method's columns and dirty group read back through the host's tables
// and log before `plan`, and what the core made of them after (`prev_world`, the bounds, the live rows, the stale
// writes); stale and null handles; the two parts later tasks fill (B12's transforms, B8's palettes) and their defaults;
// a write after the memory grew.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWABLE, DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, STATUS_OK } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { MatrixTransforms, NO_PALETTES, type DrawablePalettes, type DrawableTransforms } from "./DrawableParts";
import { DrawableWriter } from "./DrawableWriter";
import { Handles } from "./Handles";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "./MeshWriter";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

let frameNumber = 0;
function settings(): FrameInputs {
  frameNumber++;
  return { frame: frameNumber, dt: 1 / 60, time: frameNumber / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

/** A started core with a frame open for `drawables` objects. */
async function started(drawables = 8): Promise<CoreHost> {
  const host = await CoreHost.create([]);
  made.push(host);
  expect(host.beginFrame(capacities({ drawables, meshes: 2, submeshes: 2 }), settings())).toBe(true);
  return host;
}

/** Plans the open frame and opens the next. */
function next(host: CoreHost, drawables = 8): void {
  host.plan();
  expect(host.beginFrame(capacities({ drawables, meshes: 2, submeshes: 2 }), settings())).toBe(true);
}

const G = DRAWABLE.groups;
const row = (handle: number): number => handle & HANDLE_INDEX_MASK;
/** A translation by x, y, z, column-major. */
const at = (x: number, y: number, z: number): Float32Array => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
/** The rows in the drawable log, in order. */
const logged = (host: CoreHost): number[] => {
  const log = host.memory.log(DRAWABLE.id);
  return [...log.subarray(1, 1 + log[0]!)];
};
const dirty = (host: CoreHost, handle: number): number => host.table(DRAWABLE).dirty[row(handle)]!;

describe("the drawable writer's columns and dirty groups", () => {
  it("create gives a row with its owner written (IDENTITY), logged once however many groups are written after", async () => {
    const host = await started();
    const d = host.drawables;
    const a = d.create(42);
    expect(a).not.toBe(0);
    expect(host.table(DRAWABLE).owner[row(a)]).toBe(42);
    expect(dirty(host, a)).toBe(G.IDENTITY);
    expect(logged(host)).toEqual([row(a)]);

    d.setTransform(a, 42, at(1, 2, 3));
    d.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 0b1010, 7, 99, 1.25, 3);
    d.setLevels(a, Uint32Array.of(1, 2, 3, 4, 5, 6, 7, 8), Uint32Array.of(8, 7, 6, 5, 4, 3, 2, 1), 5);
    d.setMaterials(a, 11, 3);
    d.setParams(a, 0, 0.5, 0.25, 0.125, 0.0625);
    d.setParams(a, 2, 0.75, 0, 0, 0);
    expect(dirty(host, a)).toBe(G.IDENTITY | G.TRANSFORM | G.FLAGS | G.MESH | G.MATERIAL | G.PARAMS);
    expect(logged(host)).toEqual([row(a)]);

    const t = host.table(DRAWABLE), r = row(a);
    expect([...t.world.subarray(r * 16, r * 16 + 16)]).toEqual([...at(1, 2, 3)]);
    expect([t.flags[r], t.layerMask[r], t.visSlot[r], t.sortId[r], t.sortOffset[r], t.renderLayer[r]]).toEqual([DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 0b1010, 7, 99, 1.25, 3]);
    expect([...t.levelBatch.subarray(r * 8, r * 8 + 8)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...t.casterBatch.subarray(r * 8, r * 8 + 8)]).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    expect([t.mesh[r], t.matFirst[r], t.matCount[r]]).toEqual([5, 11, 3]);
    // vector 0 and vector 2 written, the tint (1) and the user data (3) left as they were
    expect([...t.params.subarray(r * 16, r * 16 + 16)]).toEqual([0.5, 0.25, 0.125, 0.0625, 0, 0, 0, 0, 0.75, 0, 0, 0, 0, 0, 0, 0]);

    // after the plan: the log is read and emptied, the masks cleared, the row live
    const summary = host.plan();
    expect(summary.refused).toBe(false);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);
    expect(host.table(DRAWABLE).dirty[r]).toBe(0);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("each method sets its own group alone, and the core reads the transform: prev_world follows, the bounds are the mesh's moved", async () => {
    const host = await started();
    const d = host.drawables;
    // a mesh row with model-space bounds, which the core moves by the drawable's world
    const mesh = host.alloc(MESH.id);
    host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE, 0, MESH_INDEX_FORMAT_U32, 3, 3, [-1, -2, -3, 1, 2, 3], 0, 0);
    const a = d.create(1);
    d.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, NO_VIS_SLOT, 1, 0, 0);
    d.setLevels(a, new Uint32Array(8), new Uint32Array(8), row(mesh));
    d.setTransform(a, 1, at(10, 0, 0));
    next(host);
    expect(logged(host)).toEqual([]);
    const cases: [number, () => void][] = [
      [G.TRANSFORM, () => d.setTransform(a, 1, at(20, 0, 0))],
      [G.FLAGS, () => d.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.CAST_SHADOW, 1, NO_VIS_SLOT, 1, 0, 0)],
      [G.MESH, () => d.setLevels(a, new Uint32Array(8), new Uint32Array(8), row(mesh))],
      [G.MATERIAL, () => d.setMaterials(a, 1, 1)],
      [G.PARAMS, () => d.setParams(a, 1, 1, 0, 0, 1)],
      [G.IDENTITY, () => d.setOwner(a, 2)],
      [G.FLAGS, () => d.setOcclusion(a, 2, 7)], // layout revision 7: role and occluder are group FLAGS
    ];
    for (const [group, write] of cases) {
      write();
      expect(dirty(host, a), `group ${group}`).toBe(group);
      expect(logged(host)).toEqual([row(a)]);
      next(host);
      expect(dirty(host, a)).toBe(0);
    }
    const t = host.table(DRAWABLE), r = row(a);
    expect(t.world[r * 16 + 12]).toBe(20);
    expect(t.prevWorld[r * 16 + 12]).toBe(20); // read two frames ago: prev_world has caught up
    // the core pads its bounds outwards by a few units in the last place
    const bounds = [...t.worldBounds.subarray(r * 8, r * 8 + 8)].filter((_, i) => i % 4 !== 3);
    [19, -2, -3, 21, 2, 3].forEach((want, i) => expect(bounds[i]).toBeCloseTo(want, 4));
    expect(bounds[0]).toBeLessThanOrEqual(19);
    expect(bounds[3]).toBeGreaterThanOrEqual(21);
    expect(t.owner[r]).toBe(2);
    expect([t.occlusionRole[r], t.occluder[r]]).toEqual([2, 7]);
    host.plan();
  });

  it("release gives the row back: the core frees it at the plan, and its handle is stale from then on", async () => {
    const host = await started();
    const d = host.drawables;
    const a = d.create(1), b = d.create(2);
    d.setFlags(a, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 1, 0, 0);
    d.setFlags(b, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 2, 0, 0);
    next(host);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);
    d.release(a);
    next(host);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(1);
    expect(host.table(DRAWABLE).gen[row(a)]).not.toBe(a >>> 22);
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});

describe("stale and null handles", () => {
  it("a stale handle writes nothing through any method and is counted once a write; the null handle writes nothing and is not counted", async () => {
    const host = await started();
    const d = host.drawables;
    const a = d.create(1);
    d.setTransform(a, 1, at(1, 1, 1));
    d.setFlags(a, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 1, 0, 0);
    next(host);
    d.release(a);
    next(host); // freed at this plan
    const t = host.table(DRAWABLE), r = row(a);
    const before = { world: [...t.world.subarray(r * 16, r * 16 + 16)], flags: t.flags[r], owner: t.owner[r] };
    const stale: (() => void)[] = [
      () => d.setTransform(a, 1, at(9, 9, 9)),
      () => d.setFlags(a, DRAWABLE_FLAGS.LIVE, 2, 3, 4, 5, 6),
      () => d.setLevels(a, new Uint32Array(8).fill(3), new Uint32Array(8).fill(3), 3),
      () => d.setMaterials(a, 3, 3),
      () => d.setParams(a, 3, 9, 9, 9, 9),
      () => d.setOwner(a, 9),
      () => d.setOcclusion(a, 1, 9),
      () => d.release(a),
    ];
    for (const write of stale) write();
    // the null handle
    d.setTransform(0, 1, at(9, 9, 9));
    d.setFlags(0, DRAWABLE_FLAGS.LIVE, 2, 3, 4, 5, 6);
    d.setLevels(0, new Uint32Array(8), new Uint32Array(8), 3);
    d.setMaterials(0, 3, 3);
    d.setParams(0, 1, 9, 9, 9, 9);
    d.setOwner(0, 9);
    d.setOcclusion(0, 1, 9);
    d.release(0);
    expect(logged(host)).toEqual([]);
    const now = host.table(DRAWABLE);
    expect({ world: [...now.world.subarray(r * 16, r * 16 + 16)], flags: now.flags[r], owner: now.owner[r] }).toEqual(before);
    expect(now.dirty[r]).toBe(0);
    host.plan();
    expect(host.diagnostics().staleWrites).toBe(stale.length);
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(0);
  });

  it("create answers 0 when the table is full, which the core counts", async () => {
    const host = await started(1);
    const d = host.drawables;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const capacity = host.sent.drawables;
    let refused = 0;
    for (let i = 0; i < capacity + 8; i++) if (d.create(i + 1) === 0) refused++;
    expect(refused).toBeGreaterThan(0);
    host.plan();
    expect(host.diagnostics().createRefused).toBeGreaterThan(0);
  });
});

describe("the parts later tasks fill (seam T5)", () => {
  it("hands setTransform to B12's part and setPalette to B8's, with what the caller gave", async () => {
    const host = await started();
    const transforms: DrawableTransforms = { write: vi.fn() };
    const palettes: DrawablePalettes = { write: vi.fn() };
    const d = new DrawableWriter(host.memory, host.meshes, new Handles(host.memory), { transforms, palettes });
    const a = d.create(5);
    const m = at(1, 2, 3);
    d.setTransform(a, 5, m, 0);
    d.setPalette(a, 5, true);
    d.setPalette(a, 5, false);
    expect(transforms.write).toHaveBeenCalledExactlyOnceWith(a, 5, m, 0);
    expect(palettes.write).toHaveBeenNthCalledWith(1, a, 5, true);
    expect(palettes.write).toHaveBeenNthCalledWith(2, a, 5, false);
    // the writer wrote no world itself: B12's part owns the column
    expect(host.table(DRAWABLE).world[row(a) * 16 + 12]).toBe(0);
    host.plan();
  });

  it("by default writes the matrix as given and no palette", async () => {
    const host = await started();
    const d = host.drawables;
    const a = d.create(5);
    next(host);
    d.setTransform(a, 5, Float32Array.of(0, 0, 0, ...at(4, 5, 6)), 3);
    expect([...host.table(DRAWABLE).world.subarray(row(a) * 16, row(a) * 16 + 16)]).toEqual([...at(4, 5, 6)]);
    expect(dirty(host, a)).toBe(G.TRANSFORM);
    next(host);
    d.setPalette(a, 5, true);
    expect(logged(host)).toEqual([]); // nothing written: the proof writes no palette
    const t = host.table(DRAWABLE);
    expect([t.skinPalette[row(a)], t.skinMeshInstance[row(a)]]).toEqual([0, 0]);
    // the defaults as parts of their own
    const transforms = new MatrixTransforms(host.meshes);
    transforms.write(a, 5, at(7, 8, 9), 0);
    expect(host.table(DRAWABLE).world[row(a) * 16 + 12]).toBe(7);
    NO_PALETTES.write(a, 5, true);
    host.meshes.setSkin(a, 64, 3); // what B8's part writes through
    expect([host.table(DRAWABLE).skinPalette[row(a)], host.table(DRAWABLE).skinMeshInstance[row(a)]]).toEqual([64, 3]);
    expect(dirty(host, a)).toBe(G.TRANSFORM | G.IDENTITY);
    host.plan();
  });
});

describe("the memory rule", () => {
  it("a write after the memory grew, between two frames and inside a frame, lands in the tables as they now are", async () => {
    const host = await started();
    const d = host.drawables;
    const a = d.create(1);
    d.setFlags(a, DRAWABLE_FLAGS.LIVE, 1, NO_VIS_SLOT, 1, 0, 0);
    host.plan();
    // between two frames: a call that moves the tables to a larger block
    const bytes = host.memory.memory.buffer.byteLength;
    expect(host.memory.call.scene_reserve(DRAWABLE.id, 100_000)).toBe(STATUS_OK);
    expect(host.memory.memory.buffer.byteLength).toBeGreaterThan(bytes);
    expect(host.beginFrame(capacities({ drawables: 8 }), settings())).toBe(true);
    d.setTransform(a, 1, at(3, 0, 0));
    expect(host.table(DRAWABLE).world[row(a) * 16 + 12]).toBe(3);
    // inside the frame: the memory grows outside any call of the core's
    host.memory.memory.grow(4);
    d.setOwner(a, 77);
    const b = d.create(2);
    expect(b).not.toBe(0);
    expect(host.table(DRAWABLE).owner[row(a)]).toBe(77);
    expect(host.table(DRAWABLE).owner[row(b)]).toBe(2);
    expect(logged(host)).toEqual([row(a), row(b)]);
    host.plan();
    expect(host.table(DRAWABLE).world[row(a) * 16 + 12]).toBe(3);
    expect(host.table(DRAWABLE).owner[row(a)]).toBe(77);
    // the frame after: the core kept the move as the row's motion
    expect(host.beginFrame(capacities({ drawables: 8 }), settings())).toBe(true);
    host.plan();
    expect(host.table(DRAWABLE).prevWorld[row(a) * 16 + 12]).toBe(3);
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});
