// The handle supply of the core's row tables (`Handles.ts`; `api-and-models.md` section 3.2, rulings R7 and R41),
// through its own interface, against the committed module. The pools, the fallback past them and a full table are
// covered through `CoreHost` (`CoreHost.test.ts`, "handles"); this file covers how many rows a frame asks for.
import { afterEach, describe, expect, it } from "vitest";
import { DRAWABLE, SUBMESH } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { Handles, POOL_ROWS } from "./Handles";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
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
