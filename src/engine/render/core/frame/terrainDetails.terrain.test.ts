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
import { afterEach, describe, expect, it } from "vitest";
import type { TerrainDetailKind, TerrainDetailsPort, TerrainGrassGeometry } from "../../feature/terrain";
import { STATUS_OK, TERRAIN, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { TerrainDetailRows, type DetailTerrain } from "./terrainDetails";
import { DETAIL_HEAD_ROW, DETAIL_INSTANCE_HEAD, DETAIL_SLOT_BYTES, DETAIL_SLOT_WORDS } from "./terrainDetailSlots";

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
        if (t.flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE) out.push({ row, terrain: t.terrain[row]!, buffer: t.instances[row]!, first: t.healthy[row * 4 + 3]!, count: t.instanceCount[row]! });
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
    expect(small.first + small.count <= large.first - 1 || large.first + large.count <= small.first - 1).toBe(true);

    // The first chunk, which nobody handed again, is in the new buffer: its head names its row, each instance its
    // head and its place.
    expect(buffers.request(small.buffer, (small.first - 1) * DETAIL_SLOT_BYTES, 6 * DETAIL_SLOT_BYTES, 7)).toBe(STATUS_OK);
    let got: Uint8Array | null = null;
    for (let n = 0; n < 6 && got === null; n++) {
      frame();
      buffers.drain((channel, _frame, heap, at, length) => {
        if (channel === 7) got = heap.slice(at, at + length);
      });
    }
    expect(got, "the readback was answered").not.toBeNull();
    const bytes = got as unknown as Uint8Array;
    const words = new Uint32Array(bytes.buffer, 0, 6 * DETAIL_SLOT_WORDS), floats = new Float32Array(bytes.buffer, 0, 6 * DETAIL_SLOT_WORDS);
    expect(words[DETAIL_HEAD_ROW]).toBe(small.row);
    for (let i = 0; i < 5; i++) {
      const at = (1 + i) * DETAIL_SLOT_WORDS;
      expect(words[at + DETAIL_INSTANCE_HEAD]).toBe(small.first - 1);
      expect(floats[at + 12]).toBe(i);
    }
    expect(host.diagnostics().errorsReported).toBe(0);
  });
});
