// The transform columns from the ECS (`Transforms.ts`, task B12; ADR 0786; `api-and-models.md` sections 3.3 and 11.4),
// through the host's own `transforms` and the drawable writer, against the committed module: the origin-relative matrix
// read back from the core's `world` column, the rows a write puts in the table's log, and what a move of the origin
// rewrites.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWABLE } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK } from "./MeshWriter";

function capacities(drawables: number): FrameCapacities {
  return { drawables, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

let frameNumber = 0;
function settings(origin: readonly number[] = [0, 0, 0]): FrameInputs {
  frameNumber++;
  return { frame: frameNumber, dt: 1 / 60, time: frameNumber / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: Float64Array.from(origin), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

async function started(drawables = 8): Promise<CoreHost> {
  const host = await CoreHost.create([]);
  made.push(host);
  expect(host.beginFrame(capacities(drawables), settings())).toBe(true);
  return host;
}

/** Plans the open frame and opens the next, at render origin `origin` (the host gives it to the transform part). */
function next(host: CoreHost, drawables = 8, origin: readonly number[] = [0, 0, 0]): void {
  expect(host.plan().refused).toBe(false);
  expect(host.beginFrame(capacities(drawables), settings(origin))).toBe(true);
}

const row = (handle: number): number => handle & HANDLE_INDEX_MASK;
/** The drawable's `world` column, as the core holds it. */
const column = (host: CoreHost, handle: number): number[] => [...host.table(DRAWABLE).world.subarray(row(handle) * 16, row(handle) * 16 + 16)];
/** The rows in the drawable log this frame, in order. */
const logged = (host: CoreHost): number[] => {
  const log = host.memory.log(DRAWABLE.id);
  return [...log.subarray(1, 1 + log[0]!)];
};
const dirty = (host: CoreHost, handle: number): number => host.table(DRAWABLE).dirty[row(handle)]!;

/** A rotation about Y by `a` radians, scaled by `s`, translated to x, y, z: column-major doubles (`LocalToWorld`). */
function matrix(a: number, s: number, x: number, y: number, z: number): Float64Array {
  const c = Math.cos(a) * s, n = Math.sin(a) * s;
  return Float64Array.of(c, 0, -n, 0, 0, s, 0, 0, n, 0, c, 0, x, y, z, 1);
}
/** `m` rounded to f32, element by element. */
const f32 = (m: ArrayLike<number>): number[] => Array.from(m, (v) => Math.fround(v));

describe("the transform columns from the ECS, origin-relative (B12)", () => {
  it("keeps a large-world drawable exact: 1,000 km out, with the origin near it, its matrix is the one at the origin", async () => {
    const host = await started();
    const t = host.transforms;
    // The offsets from the origin: in f32, 1,000 km out, these round to the nearest 1/16 m before any subtraction.
    const dx = 0.3, dy = 1.7, dz = -0.1;
    const near = host.drawables.create(1);
    t.writeWorld(near, matrix(0.6, 1.25, dx, dy, dz), 0);
    const atOrigin = column(host, near);
    expect(atOrigin).toEqual(f32(matrix(0.6, 1.25, dx, dy, dz)));

    next(host);
    const ox = 999_424, oy = 2_048, oz = -999_424; // the 1,024 m grid point nearest a camera 1,000 km out
    t.setOrigin([ox, oy, oz]);
    const far = host.drawables.create(2);
    const world = matrix(0.6, 1.25, ox + dx, oy + dy, oz + dz);
    t.writeWorld(far, world, 0);
    const relative = column(host, far);
    // f32 of the relative value, subtracted in doubles
    expect(relative).toEqual(f32([...world.subarray(0, 12), world[12]! - ox, world[13]! - oy, world[14]! - oz, 1]));
    expect(relative).toEqual(atOrigin);
    // subtracted in f32, the translation would be off by centimetres
    expect(Math.fround(Math.fround(ox + dx) - ox)).not.toBe(relative[12]);
    expect(Math.fround(Math.fround(oz + dz) - oz)).not.toBe(relative[14]);
  });

  it("reads the matrix at `from` of a larger array", async () => {
    const host = await started();
    const a = host.drawables.create(1);
    const many = new Float64Array(48);
    many.set(matrix(1.1, 2, 5_000_000.25, 0, 7), 16);
    host.transforms.setOrigin([5_000_000, 0, 0]);
    host.transforms.writeWorld(a, many, 16);
    expect(column(host, a)).toEqual(f32([...matrix(1.1, 2, 0.25, 0, 7)]));
  });

  it("writes nothing for a still drawable: not marked, not logged, this frame or the next", async () => {
    const host = await started();
    const t = host.transforms;
    const a = host.drawables.create(1);
    const b = host.drawables.create(2);
    t.writeWorld(a, matrix(0, 1, 10, 0, 0), 0);
    t.writeWorld(b, matrix(0, 1, 20, 0, 0), 0);
    next(host);
    const setWorld = vi.spyOn(host.meshes, "setWorld");
    for (let frame = 0; frame < 3; frame++) {
      t.writeWorld(a, matrix(0, 1, 10, 0, 0), 0); // a new array, the same numbers
      t.writeWorld(b, matrix(0, 1, 20 + frame + 1, 0, 0), 0);
      expect(logged(host)).toEqual([row(b)]);
      expect(dirty(host, a)).toBe(0);
      expect(column(host, b)[12]).toBe(20 + frame + 1);
      next(host);
    }
    expect(setWorld).toHaveBeenCalledTimes(3);
    // a change in any element is a move
    const turned = matrix(0, 1, 10, 0, 0);
    turned[5] = 1.0000001;
    t.writeWorld(a, turned, 0);
    expect(logged(host)).toEqual([row(a)]);
    expect(column(host, a)[5]).toBe(Math.fround(1.0000001));
  });

  it("writes nothing for a still drawable the mesh feature writes (its matrix already relative)", async () => {
    const host = await started();
    const a = host.drawables.create(1);
    const m = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1);
    host.drawables.setTransform(a, 1, m);
    expect(column(host, a)).toEqual([...m]);
    next(host);
    host.drawables.setTransform(a, 1, Float32Array.from(m));
    expect(logged(host)).toEqual([]);
    m[13] = 6;
    host.drawables.setTransform(a, 1, m);
    expect(logged(host)).toEqual([row(a)]);
    expect(column(host, a)[13]).toBe(6);
  });

  it("rewrites every row once when the origin moves, and no row after", async () => {
    const host = await started();
    const t = host.transforms;
    const worlds = [matrix(0.2, 1, 1_000_100.5, 3, -2.25), matrix(1.3, 0.5, 999_000, -40, 1_000_700.75), matrix(2.9, 3, 1_001_023.125, 0.5, 998_976)];
    const handles = worlds.map((_, i) => host.drawables.create(i + 1));
    handles.forEach((h, i) => t.writeWorld(h, worlds[i]!, 0));
    // one the mesh feature writes, relative to its own origin: not this object's to move
    const feature = host.drawables.create(9);
    const featureMatrix = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1);
    host.drawables.setTransform(feature, 9, featureMatrix);
    next(host);

    const setWorld = vi.spyOn(host.meshes, "setWorld");
    const origin = [999_424, 0, 999_424];
    t.setOrigin(origin);
    expect(setWorld).toHaveBeenCalledTimes(3);
    expect(logged(host)).toEqual(handles.map(row));
    handles.forEach((h, i) => {
      const w = worlds[i]!;
      expect(column(host, h)).toEqual(f32([...w.subarray(0, 12), w[12]! - origin[0]!, w[13]! - origin[1]!, w[14]! - origin[2]!, 1]));
    });
    expect(column(host, feature)).toEqual([...featureMatrix]);
    // the ECS writes the same transforms after the rebase: nothing more
    handles.forEach((h, i) => t.writeWorld(h, worlds[i]!, 0));
    t.setOrigin(origin);
    expect(setWorld).toHaveBeenCalledTimes(3);
    next(host, 8, origin); // the next frame keeps the origin: the host's own call writes nothing
    handles.forEach((h, i) => t.writeWorld(h, Float64Array.from(worlds[i]!), 0));
    t.setOrigin([999_424, 0, 999_424]);
    expect(setWorld).toHaveBeenCalledTimes(3);
    expect(logged(host)).toEqual([]);
  });

  it("forgets a row the core freed: a rebase neither writes it nor counts it stale", async () => {
    const host = await started();
    const t = host.transforms;
    const kept = host.drawables.create(1);
    const gone = host.drawables.create(2);
    const m = matrix(0, 1, 4_096, 0, 0);
    t.writeWorld(kept, m, 0);
    t.writeWorld(gone, m, 0);
    host.drawables.release(gone);
    next(host); // the core frees `gone` at this plan
    next(host);
    const setWorld = vi.spyOn(host.meshes, "setWorld");
    t.setOrigin([4_096, 0, 0]);
    expect(setWorld).toHaveBeenCalledTimes(1);
    expect(logged(host)).toEqual([row(kept)]);
    expect(host.meshes.takeStale(DRAWABLE.id)).toBe(0);
    // a write through the freed handle is stale: counted, nothing written
    t.writeWorld(gone, m, 0);
    expect(host.meshes.takeStale(DRAWABLE.id)).toBe(1);
    expect(logged(host)).toEqual([row(kept)]);
  });

  it("writes nothing through the null handle, and grows past the rows it kept", async () => {
    const host = await started(4);
    const t = host.transforms;
    t.writeWorld(0, matrix(0, 1, 1, 1, 1), 0);
    expect(logged(host)).toEqual([]);
    expect(host.meshes.takeStale(DRAWABLE.id)).toBe(0);
    next(host, 600);
    const handles: number[] = [];
    for (let i = 0; i < 500; i++) handles.push(host.drawables.create(i + 1));
    handles.forEach((h, i) => t.writeWorld(h, matrix(0, 1, i, 0, 0), 0));
    handles.forEach((h, i) => expect(column(host, h)[12]).toBe(i));
  });
});
