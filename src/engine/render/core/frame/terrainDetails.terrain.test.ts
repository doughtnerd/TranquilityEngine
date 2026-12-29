// A terrain's details where the whole engine does not reach (task D17a part 2): `TerrainDetailRows` driven through
// its own interface, on the null device, by a terrain that says what its row is, the plugin's port, and a frame's two
// steps as the surface runs a row writer.
//
// - **Their terrain's row.** The rows of table 30 are live only while the row of table 28 they name is. The engine's
//   own terrain writes its row live in the frame its maps are written, so `terrainDetails.test.ts` never has a frame
//   between the two; a terrain whose maps the core has no staging room for in a frame, or whose row it had no room
//   for, has.
// - **A buffer too small.** The Terrain plugin hands a chunk again for every cell it places in it, which would hide a
//   chunk left behind when the one buffer of instances is made again, larger; here a chunk is handed once.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderFeature } from "../../feature/host";
import type { TerrainDetailKind, TerrainDetailsPort, TerrainDrawingHost, TerrainGrassGeometry } from "../../feature/terrain";
import { STATUS_OK, TERRAIN, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS, TERRAIN_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import type { CoreFrameContext } from "./hooks";
import { TerrainDetailRows, type DetailTerrain } from "./terrainDetails";
import { terrainDrawer, terrainRows } from "./terrainRows";
import { DETAIL_INSTANCE_ROW, DETAIL_SLOT_BYTES, DETAIL_SLOT_WORDS } from "./terrainDetailSlots";

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

/** One upright triangle with a tip a metre up: all a clump needs to be here. */
const CLUMP: TerrainGrassGeometry = {
  positions: Float32Array.of(-0.1, 0, 0, 0.1, 0, 0, 0, 1, 0),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
  colors: Float32Array.of(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1),
  indices: Uint32Array.of(0, 1, 2),
  height: 1,
};

const GRASS: TerrainDetailKind = { mesh: "builtin:grass", material: "", distance: 40, density: 1, healthy: [1, 1, 1], dry: [0.5, 0.5, 0.5], castShadows: false, wind: 0.5, maxScale: 1 };

const capacities = (): FrameCapacities => ({ drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, terrains: 2 });

/** `count` instances side by side, a metre apart. */
function instances(count: number): { matrices: Float32Array; params: Float32Array } {
  const matrices = new Float32Array(count * 16), params = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    matrices[i * 16] = matrices[i * 16 + 5] = matrices[i * 16 + 10] = matrices[i * 16 + 15] = 1;
    matrices[i * 16 + 12] = i;
    params[i * 4] = i / count;
  }
  return { matrices, params };
}

/** A live row of table 30. */
interface Row {
  row: number;
  terrain: number;
  buffer: number;
  first: number;
  count: number;
}

interface Stage {
  host: CoreHost;
  /** What the details read of their terrain. */
  terrain: { -readonly [K in keyof DetailTerrain]: DetailTerrain[K] };
  port: TerrainDetailsPort;
  /** One frame: the writer's capacities and settings, `between` and its rows in the write window, the plan, the draw. */
  frame(between?: () => void): void;
  live(): Row[];
}

async function stage(): Promise<Stage> {
  const host = await CoreHost.create([], { device: "null", wholeFrame: true });
  made.push(host);
  expect(host.attachNullDevice()).toBe(STATUS_OK);
  const details = new TerrainDetailRows(host, CLUMP);
  const terrain = { row: 0, rowLive: false };
  const port = details.create("ground", terrain);
  port.setKinds([GRASS]);
  port.setVisible(true);
  let n = 0;
  return {
    host,
    terrain,
    port,
    frame(between = () => {}) {
      const c = capacities();
      const settings: FrameInputs = { frame: ++n, dt: 1 / 60, time: n / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
      details.prepare(c, settings);
      expect(host.beginFrame(c, settings)).toBe(true);
      between();
      details.write();
      expect(host.plan().refused).toBe(false);
      expect(host.executeFrame(0)).toBe(STATUS_OK);
    },
    live() {
      const t = host.table(TERRAIN_DETAIL), out: Row[] = [];
      for (let row = 1; row < host.memory.capacity(TERRAIN_DETAIL.id); row++) {
        if (t.flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE) out.push({ row, terrain: t.terrain[row]!, buffer: t.instances[row]!, first: t.firstInstance[row]!, count: t.instanceCount[row]! });
      }
      return out;
    },
  };
}

const BOX = { x0: 0, z0: 0, x1: 5, z1: 1, minY: 0, maxY: 0 };

describe("a terrain's details and their terrain's row", () => {
  it("are live while the terrain's row is, and follow it when it leaves, returns or is another row", async () => {
    const { host, terrain, port, frame, live } = await stage();
    const terrains = (): number[] => live().map((r) => r.terrain);
    // The terrain has no row yet (the core had no room for one in its first frame).
    const { matrices, params } = instances(5);
    port.setChunk(0, 0, 5, matrices, params, BOX);
    frame();
    frame();
    expect(terrains()).toEqual([]);

    // Its row arrives, not drawn yet (a map on its way): still none. Then drawn: the chunk's row is live and names it.
    let first = 0;
    frame(() => {
      first = host.alloc(TERRAIN.id);
      terrain.row = first;
    });
    expect(first).not.toBe(0);
    frame();
    expect(terrains()).toEqual([]);
    terrain.rowLive = true;
    frame();
    expect(terrains()).toEqual([first]);
    frame();
    expect(terrains()).toEqual([first]);

    // The row is not drawn for a frame (a stroke's texels waiting for staging room): the details' row is not live in
    // that frame, and is again in the next.
    terrain.rowLive = false;
    frame();
    expect(terrains()).toEqual([]);
    terrain.rowLive = true;
    frame();
    expect(terrains()).toEqual([first]);

    // Another row (its terrain was made again): the details name the new one.
    let second = 0;
    frame(() => {
      second = host.alloc(TERRAIN.id);
      host.free(TERRAIN.id, first);
      terrain.row = second;
    });
    expect(second & HANDLE_INDEX_MASK).not.toBe(first & HANDLE_INDEX_MASK);
    frame();
    expect(terrains()).toEqual([second]);
  });

  it("have the world's box of their chunk as their terrain's matrix places it, turned and scaled, and write no instance for it", async () => {
    const { host, terrain, port, frame, live } = await stage();
    frame(() => {
      terrain.row = host.alloc(TERRAIN.id);
      terrain.rowLive = true;
    });
    const { matrices, params } = instances(5);
    port.setChunk(0, 0, 5, matrices, params, { x0: 2, z0: -1, x1: 7, z1: 3, minY: 0.5, maxY: 4 });
    frame();
    frame();
    const row = live()[0]!.row;
    const bounds = (): number[] => Array.from(host.table(TERRAIN_DETAIL).bounds.subarray(row * 6, row * 6 + 6));
    // With no matrix the terrain's space is the world's: the chunk's box, grown by what an instance reaches.
    const own = bounds();
    expect(own[0]!).toBeLessThan(2);
    expect(own[3]!).toBeGreaterThan(7);
    expect(own[4]!).toBeGreaterThan(4);

    // The terrain's node turned a quarter about the up axis, scaled 2 along its x, 3 up and 0.5 along its z, and moved.
    const m = [0, 0, -2, 0, 0, 3, 0, 0, 0.5, 0, 0, 0, 100, 10, -50, 1];
    const write = vi.spyOn(coreBuffers(host), "write");
    port.setMatrix(Float64Array.from([9, 9, ...m]), 2);
    frame();
    // the box of the own box's eight corners, each placed by the matrix
    const want = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner++) {
      const x = own[corner & 1 ? 3 : 0]!, y = own[corner & 2 ? 4 : 1]!, z = own[corner & 4 ? 5 : 2]!;
      for (let k = 0; k < 3; k++) {
        const at = m[k]! * x + m[4 + k]! * y + m[8 + k]! * z + m[12 + k]!;
        want[k] = Math.min(want[k]!, at);
        want[3 + k] = Math.max(want[3 + k]!, at);
      }
    }
    const turned = bounds();
    for (let k = 0; k < 6; k++) expect([k, turned[k]]).toEqual([k, expect.closeTo(want[k]!, 4)]);
    // (the terrain's x is the world's -z here: the box is long where the chunk was wide)
    expect(turned[5]! - turned[2]!).toBeCloseTo(2 * (own[3]! - own[0]!), 4);
    // the instances are in the terrain's own space: none is written for a matrix, and the row keeps its slots
    expect(write).not.toHaveBeenCalled();
    expect(live().map((r) => [r.row, r.first, r.count])).toEqual([[row, 1, 5]]);

    // The same matrix again writes no row; no matrix is the world's space again.
    const written = vi.spyOn(host.meshes, "markWritten");
    port.setMatrix(m);
    frame();
    expect(written).not.toHaveBeenCalled();
    port.setMatrix(null);
    frame();
    expect(bounds()).toEqual(own);
  });
});

describe("the terrain drawer's details port (CM3 seam S0j)", () => {
  it("has the details of the terrain it is told, whichever was made last, and none of a port that is no terrain of this core", async () => {
    const host = await CoreHost.create([], { device: "null", wholeFrame: true });
    made.push(host);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    const context = { host } as CoreFrameContext;
    // the drawer's core half, as the plugin's feature is handed it, and the row writer registered beside it
    let drawing: TerrainDrawingHost | null = null;
    terrainDrawer(context, {
      geometry: { positions: new Float32Array(0), indices: () => new Uint16Array(0) },
      grass: CLUMP,
      feature: (ports) => {
        drawing = ports;
        return {} as RenderFeature;
      },
    });
    const ports = drawing as unknown as TerrainDrawingHost;
    const writer = terrainRows(context);
    let n = 0;
    const frame = (): void => {
      const c = capacities();
      const settings: FrameInputs = { frame: ++n, dt: 1 / 60, time: n / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
      writer.prepare!(c, settings);
      expect(host.beginFrame(c, settings)).toBe(true);
      writer.write!();
      expect(host.plan().refused).toBe(false);
      expect(host.executeFrame(0)).toBe(STATUS_OK);
    };

    // Two terrains: the first is drawn (its shape, its heights and a splat map), the second, made after it, never is.
    const first = ports.create("first"), second = ports.create("second");
    first.setShape(32, 32, 10, 0, 10);
    first.setHeights(33, new Uint16Array(33 * 33));
    first.setSplat(33, [new Uint8Array(33 * 33 * 4)]);
    first.setLayers([{ albedo: "", normal: "", mask: "", tiling: 4, tint: [1, 1, 1] }], 45);
    first.setVisible(true);
    // The first's details, made once both terrains are: told their terrain, not paired with the one made last.
    const details = ports.createDetails("first", first);
    details.setKinds([GRASS]);
    details.setVisible(true);
    const { matrices, params } = instances(5);
    details.setChunk(0, 0, 5, matrices, params, BOX);
    // And details told a port that is no terrain of this core's (another backend's): said once, never drawn.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stray = ports.createDetails("stray", { ...first });
    stray.setKinds([GRASS]);
    stray.setVisible(true);
    stray.setChunk(0, 0, 3, matrices, params, BOX);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(['[myco] the details of the terrain "stray" were made for a terrain that is none of this core\'s: the core frame draws none of them.']);

    for (let i = 0; i < 6; i++) frame();
    const terrains = host.table(TERRAIN), live: number[] = [];
    for (let row = 1; row < host.memory.capacity(TERRAIN.id); row++) if (terrains.flags[row]! & TERRAIN_FLAGS.LIVE) live.push(row);
    expect(live).toHaveLength(1); // the first's row
    const t = host.table(TERRAIN_DETAIL), rows: number[][] = [];
    for (let row = 1; row < host.memory.capacity(TERRAIN_DETAIL.id); row++) if (t.flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE) rows.push([t.terrain[row]! & HANDLE_INDEX_MASK, t.instanceCount[row]!]);
    expect(rows).toEqual([[live[0], 5]]);
    expect(host.diagnostics().errorsReported).toBe(0);
    warn.mockRestore();
    second.dispose();
  });
});

describe("the details' one buffer of instances", () => {
  it("is made again, larger, when a chunk has no room in it: every chunk is written into the new one, and its row names it", async () => {
    const { host, terrain, port, frame, live } = await stage();
    frame(() => {
      terrain.row = host.alloc(TERRAIN.id);
      terrain.rowLive = true;
    });
    const few = instances(5);
    port.setChunk(0, 0, 5, few.matrices, few.params, BOX);
    frame();
    frame();
    const before = live();
    expect(before.map((r) => r.count)).toEqual([5]);
    const old = before[0]!.buffer;

    // A chunk of more instances than the first buffer has slots: handed once, as the first was.
    const MANY = 5000;
    const many = instances(MANY);
    port.setChunk(1, 0, MANY, many.matrices, many.params, { ...BOX, x1: MANY });
    frame();
    frame();
    const after = live();
    expect(after.map((r) => r.count).sort((a, b) => a - b)).toEqual([5, MANY]);
    const small = after.find((r) => r.count === 5)!, large = after.find((r) => r.count === MANY)!;
    expect(small.row).toBe(before[0]!.row);
    // one buffer still, another than before; the old one is the core's no more
    expect(small.buffer).not.toBe(old);
    expect(large.buffer).toBe(small.buffer);
    const buffers = coreBuffers(host);
    expect(buffers.write(old, 0, new Uint8Array(DETAIL_SLOT_BYTES))).not.toBe(STATUS_OK);
    // the two runs of slots do not meet
    expect(small.first + small.count <= large.first || large.first + large.count <= small.first).toBe(true);
    // (an instance a slot: the first chunk's five from slot 1, where it was)
    expect([before[0]!.first, small.first]).toEqual([1, 1]);

    // The first chunk, which nobody handed again, is in the new buffer: each instance names its row and has its place.
    expect(buffers.request(small.buffer, small.first * DETAIL_SLOT_BYTES, 5 * DETAIL_SLOT_BYTES, 7)).toBe(STATUS_OK);
    let got: Uint8Array | null = null;
    for (let n = 0; n < 6 && got === null; n++) {
      frame();
      buffers.drain((channel, _frame, heap, at, length) => {
        if (channel === 7) got = heap.slice(at, at + length);
      });
    }
    expect(got, "the readback was answered").not.toBeNull();
    const bytes = got as unknown as Uint8Array;
    const words = new Uint32Array(bytes.buffer, 0, 5 * DETAIL_SLOT_WORDS), floats = new Float32Array(bytes.buffer, 0, 5 * DETAIL_SLOT_WORDS);
    for (let i = 0; i < 5; i++) {
      const at = i * DETAIL_SLOT_WORDS;
      expect(words[at + DETAIL_INSTANCE_ROW]).toBe(small.row);
      expect(floats[at + 12]).toBe(i);
    }
    expect(host.diagnostics().errorsReported).toBe(0);
  });
});
