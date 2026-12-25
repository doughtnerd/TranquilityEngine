// The live queries (`Queries.ts`, task B10) through the host, against the module: a query sees the writes made before
// it in the same frame, with no `plan` between (ruling R10), and a stale handle answers nothing.
import { afterEach, describe, expect, it } from "vitest";
import { DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32 } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "./MeshWriter";

function capacities(): FrameCapacities {
  return { drawables: 8, batches: 0, meshes: 2, submeshes: 2, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

let frameNumber = 0;
function settings(): FrameInputs {
  frameNumber++;
  return { frame: frameNumber, dt: 1 / 60, time: frameNumber / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

const at = (x: number, y: number, z: number): Float32Array => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const hits = () => ({ count: 0, drawables: new Uint32Array(4), submeshes: new Uint32Array(4), distances: new Float32Array(4), boxes: new Uint8Array(4) });

/** A core with one planned visible drawable at x = 10 on layer 1, its mesh a box from (-1, -2, -3) to (1, 2, 3) with no CPU copy; the next frame open. */
async function scene(): Promise<{ host: CoreHost; a: number }> {
  const host = await CoreHost.create([]);
  made.push(host);
  expect(host.beginFrame(capacities(), settings())).toBe(true);
  const mesh = host.alloc(MESH.id);
  host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE, 0, MESH_INDEX_FORMAT_U32, 3, 3, [-1, -2, -3, 1, 2, 3], 0, 0);
  const d = host.drawables;
  const a = d.create(1);
  d.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, NO_VIS_SLOT, 1, 0, 0);
  d.setLevels(a, new Uint32Array(8), new Uint32Array(8), mesh & HANDLE_INDEX_MASK);
  d.setTransform(a, 1, at(10, 0, 0));
  host.plan();
  expect(host.beginFrame(capacities(), settings())).toBe(true);
  return { host, a };
}

describe("the live queries", () => {
  it("a ray finds a planned drawable on its box, nearest face first, and only on the layers asked", async () => {
    const { host, a } = await scene();
    const out = hits();
    expect(host.queries.ray({ origin: [0, 0, 0], direction: [1, 0, 0], length: Infinity }, 1, out)).toBe(1);
    expect(out.drawables[0]).toBe(a);
    expect(out.distances[0]).toBeCloseTo(9, 4);
    expect(out.boxes[0]).toBe(1); // no CPU copy of the mesh: the hit is on its box
    expect(host.queries.ray({ origin: [0, 0, 0], direction: [1, 0, 0], length: Infinity }, 2, out)).toBe(0);
    expect(host.queries.ray({ origin: [0, 0, 0], direction: [1, 0, 0], length: 5 }, 1, out)).toBe(0);
    host.plan();
  });

  it("a moved selection picks at its new place in the same frame: write, then query, no plan between", async () => {
    const { host, a } = await scene();
    host.drawables.setTransform(a, 1, at(0, 0, 20));
    const out = hits();
    expect(host.queries.ray({ origin: [0, 0, 0], direction: [1, 0, 0], length: Infinity }, 1, out)).toBe(0);
    expect(host.queries.ray({ origin: [0, 0, 0], direction: [0, 0, 2], length: Infinity }, 1, out)).toBe(1);
    expect(out.drawables[0]).toBe(a);
    expect(out.distances[0]).toBeCloseTo(17, 4);
    const box = new Float32Array(6);
    expect(host.queries.bounds(a, box)).toBe(true);
    [-1, -2, 17, 1, 2, 23].forEach((want, i) => expect(box[i]).toBeCloseTo(want, 4));
    host.plan();
  });

  it("bounds answers for a live handle only, and castRaysDown casts nothing at a mesh without a CPU copy", async () => {
    const { host, a } = await scene();
    const box = new Float32Array(7);
    expect(host.queries.bounds(a, box, 1)).toBe(true);
    [9, -2, -3, 11, 2, 3].forEach((want, i) => expect(box[1 + i]).toBeCloseTo(want, 4));
    expect(host.queries.bounds(a + (1 << 22), box)).toBe(false);
    const grid = { originX: 8, originZ: 0, iStep: [1, 0] as const, jStep: [0, 1] as const, columns: 300, rowStart: 0, rowEnd: 2, top: 10, bottom: -10 };
    const down = { height: new Float32Array(600).fill(5), inside: new Uint8Array(600).fill(9) };
    expect(host.queries.castRaysDown(grid, 1, down)).toBe(0);
    expect(down.height.every((h) => Number.isNaN(h))).toBe(true);
    expect(down.inside.every((v) => v === 0)).toBe(true);
    host.plan();
  });
});
