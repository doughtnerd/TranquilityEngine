// Task W12a: every table of layout revision 11 the page can fill reaches the worker's core. Rows are written on the
// page-side module of the worker build (`CoreHost` with `device: "page"`, as `pageFrame.ts` makes it), each frame's
// packet is sent to the worker's own logic (`WorkerCore`, over the null-device build) as the surface sends it, and the
// row the page wrote is read back from the worker's core: the build's one memory, through the memory module's own
// interface (`CoreMemory.load("null")`, the null build's `views`). For each row table (21, 23 to 26, 28, 30, 31) and
// each list (22, 27, 29): with no row, with rows, and after its capacity grew.
import { afterEach, describe, expect, it } from "vitest";
import {
  CLUSTER_MODEL,
  CLUSTER_PAGE,
  CROWD_AGENT,
  CROWD_ARCHETYPE,
  DECAL,
  FIELD_INSTANCE,
  LIGHTMAP,
  MATERIAL,
  MATERIAL_SURFACE_OPAQUE,
  MORPH_WEIGHT,
  PROBE,
  SKIN_INSTANCE,
  STATIC_BLOCK,
  STATUS_OK,
  TERRAIN,
  TERRAIN_DETAIL,
  TERRAIN_PATCH,
} from "../abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import { CoreMemory, type CoreTable, type RowTableId } from "../CoreMemory";
import type { CoreFeed } from "../feeds";
import { BUFFER_USAGE } from "../HostBuffers";
import { HANDLE_INDEX_MASK, type OtherTable } from "../MeshWriter";
import type { WorkerClock } from "./pacing";
import { PacketFeed, type PacketSink } from "./packetFeed";
import { WORKER_PROTOCOL, type FromWorker, type Upload } from "./protocol";
import { WorkerCore } from "./WorkerCore";

/** A worker clock whose animation frames run when the test says, with no GPU to wait for (the null device). */
class StepClock implements WorkerClock {
  t = 0;
  private readonly frames: (() => void)[] = [];
  now(): number {
    return this.t;
  }
  nextFrame(run: () => void): void {
    this.frames.push(run);
  }
  workDone(): Promise<void> | null {
    return null;
  }
  async vsync(): Promise<void> {
    this.t += 16;
    for (const run of this.frames.splice(0)) run();
    for (let i = 0; i < 4; i++) await Promise.resolve();
  }
}

/** A row table, its capacity field, and a column of its own no stage of the core rewrites (`loops: []`). */
const ROW_TABLES: readonly { table: OtherTable & { id: RowTableId }; field: keyof FrameCapacities; column: string }[] = [
  { table: PROBE, field: "probes", column: "owner" },
  { table: SKIN_INSTANCE, field: "skinInstances", column: "owner" },
  { table: STATIC_BLOCK, field: "staticBlocks", column: "cell" },
  { table: CLUSTER_MODEL, field: "clusterModels", column: "nodes" },
  { table: CLUSTER_PAGE, field: "clusterPages", column: "index" },
  { table: CROWD_ARCHETYPE, field: "crowdArchetypes", column: "impostorMaterial" }, // (`clips` is a buffer of the page's, mapped: below)
  { table: TERRAIN, field: "terrains", column: "owner" },
  { table: TERRAIN_DETAIL, field: "terrainDetails", column: "instanceCount" },
  { table: LIGHTMAP, field: "lightmaps", column: "scale" },
  { table: DECAL, field: "decals", column: "owner" }, // (layout revision 15)
  { table: FIELD_INSTANCE, field: "fieldInstances", column: "drawable" }, // (layout revision 15, seam S4)
] as never;

/** A list, its capacity and count fields, and a column of it. */
const LISTS = [
  { table: MORPH_WEIGHT, capacity: "morphWeights", count: "morphWeightCount", column: "weight" },
  { table: CROWD_AGENT, capacity: "crowdAgents", count: "crowdAgentCount", column: "heading" },
  { table: TERRAIN_PATCH, capacity: "terrainPatches", count: "terrainPatchCount", column: "span" },
] as const;

type Column = Float32Array | Uint32Array;
const columnOf = (memory: CoreMemory, table: CoreTable, column: string): Column => (memory.views(table) as unknown as Record<string, Column>)[column]!;

const hosts: CoreHost[] = [];
const workers: WorkerCore[] = [];
afterEach(async () => {
  for (const w of workers.splice(0)) await w.handle({ type: "dispose" });
  for (const h of hosts.splice(0)) h.dispose();
});

/**
 * A page half and a worker: `lists` says each list's capacity and rows this frame and what its rows hold; the page
 * half's packets go to the worker one frame at a time, each with the uploads given. `frame` returns the worker's answer.
 */
async function pageAndWorker() {
  const lists = new Map<CoreTable, { capacity: number; rows: number; value: (row: number) => number }>();
  // the packet's room in the frame arena, and the lists' capacities, counts and rows, as a list's writer gives them
  const feed: CoreFeed = {
    part: null,
    prepare: (_host, c: FrameCapacities, s: FrameInputs) => {
      c.arenaBytes = 1 << 20;
      for (const l of LISTS) {
        const it = lists.get(l.table);
        if (!it) continue;
        (c as unknown as Record<string, number>)[l.capacity] = it.capacity;
        (s as unknown as Record<string, number>)[l.count] = it.rows;
      }
    },
    write: (host) => {
      host.memory.sync();
      for (const l of LISTS) {
        const it = lists.get(l.table);
        if (!it) continue;
        const column = columnOf(host.memory, l.table, l.column);
        for (let row = 0; row < it.rows; row++) column[row] = it.value(row);
      }
    },
    apply: () => undefined,
    detach: () => undefined,
  };
  const sink: PacketSink = { sending: () => true, mostInFlight: 2, buffer: (n) => new ArrayBuffer(n) };
  const packets = new PacketFeed(sink);
  const page = await CoreHost.create([feed, packets], { device: "page", packets: true });
  hosts.push(page);
  const clock = new StepClock();
  const said: FromWorker[] = [];
  const core = new WorkerCore((m) => void said.push({ ...m }), clock);
  workers.push(core);
  await core.handle({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
  await core.handle({ type: "canvas", canvas: null, width: 64, height: 64 });
  const worker = await CoreMemory.load("null");
  expect(worker).not.toBe(page.memory); // two modules: nothing is read where it was written
  let n = 0;
  const frame = async (uploads: readonly Upload[] | null = null): Promise<Extract<FromWorker, { type: "framed" }>> => {
    n++;
    const summary = page.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] });
    expect(summary.refused, `page frame ${n}`).toBe(false);
    const packet = packets.collect(page, summary);
    expect(packet, `packet of frame ${n}`).not.toBeNull();
    const buffer = packet!.buffer.slice(0);
    await core.handle({ type: "frame", id: n, buffer, length: packet!.length, width: 64, height: 64, uploads, answers: null, spares: null });
    await clock.vsync();
    const answer = said.filter((m): m is Extract<FromWorker, { type: "framed" }> => m.type === "framed").find((m) => m.id === n);
    expect(answer, `answer to frame ${n}`).toBeDefined();
    expect(answer!.status, `frame ${n}`).toBe(STATUS_OK);
    expect(answer!.dropped).toBe(false);
    worker.sync();
    return answer!;
  };
  return { page, worker, lists, frame };
}

const index = (handle: number): number => handle & HANDLE_INDEX_MASK;

describe("the worker's core takes every revision-11 table the page fills (W12a)", { timeout: 60_000 }, () => {
  it.each(ROW_TABLES)("row table $table.id ($table.name): no row, rows, and rows after its capacity grew", async ({ table, column }) => {
    const { page, worker, frame } = await pageAndWorker();
    // reserved, no row yet: the worker's table has the page's capacity and nothing written
    expect(page.reserve(table.id, 4)).toBe(true);
    await frame();
    expect(worker.capacity(table.id)).toBe(page.memory.capacity(table.id));
    expect(worker.capacity(table.id)).toBeGreaterThanOrEqual(4);
    expect([...columnOf(worker, table, column)].every((v) => v === 0)).toBe(true);

    // two rows written on the page: the same rows in the worker
    const first = [page.alloc(table.id), page.alloc(table.id)];
    for (const [i, handle] of first.entries()) {
      const row = page.meshes.markWritten(table, handle);
      columnOf(page.memory, table, column)[row] = 7 + i * 11;
    }
    await frame();
    const read = (handle: number) => columnOf(worker, table, column)[index(handle)];
    expect(first.map(read)).toEqual([7, 18]);

    // grown past its capacity: the rows before stay, the new one far past the old capacity is the page's too
    const grown = 4 * worker.capacity(table.id) + 3;
    expect(page.reserve(table.id, grown)).toBe(true);
    const more: number[] = [];
    for (let i = 0; i < grown - 2; i++) more.push(page.alloc(table.id));
    const last = more.at(-1)!;
    columnOf(page.memory, table, column)[page.meshes.markWritten(table, last)] = 99;
    await frame();
    expect(worker.capacity(table.id)).toBe(page.memory.capacity(table.id));
    expect(worker.capacity(table.id)).toBeGreaterThanOrEqual(grown);
    expect(first.map(read)).toEqual([7, 18]);
    expect(read(last)).toBe(99);
  });

  it.each(LISTS)("list $table.id ($table.name): no row, rows, and rows after its capacity grew", async ({ table, column }) => {
    const { worker, lists, frame } = await pageAndWorker();
    // room for 4, none written: the worker's list has the room, and no row
    lists.set(table, { capacity: 4, rows: 0, value: () => 0 });
    await frame();
    expect(worker.capacity(table.id)).toBeGreaterThanOrEqual(4);
    expect([...columnOf(worker, table, column)].every((v) => v === 0)).toBe(true);
    // 3 rows: the page's values
    lists.set(table, { capacity: 4, rows: 3, value: (row) => row + 0.5 });
    await frame();
    expect([...columnOf(worker, table, column).subarray(0, 3)]).toEqual([0.5, 1.5, 2.5]);
    // grown to 1000 rows: each the page's
    lists.set(table, { capacity: 1000, rows: 1000, value: (row) => row * 2 + 0.25 });
    await frame();
    expect(worker.capacity(table.id)).toBeGreaterThanOrEqual(1000);
    const rows = columnOf(worker, table, column);
    let wrong = 0;
    for (let row = 0; row < 1000; row++) if (rows[row] !== row * 2 + 0.25) wrong++;
    expect(wrong).toBe(0);
  });
});

describe("the page's handles in the worker's rows are the worker core's own (D2)", { timeout: 60_000 }, () => {
  // The page's handles, in an order and with numbers the worker's core never hands out alike.
  const TEXTURE_A = (3 << 16) | 7, TEXTURE_B = (2 << 16) | 9, TEXTURE_C = (5 << 16) | 4, TEXTURE_D = (4 << 16) | 6, TEXTURE_E = (6 << 16) | 8;
  const BUFFER_A = 41, BUFFER_B = 42;
  const level = (texture: number): Upload => ({ kind: "texture", texture, width: 4, height: 2, layers: 1, format: 2, mips: 1, mip: 0, layer: 0, bytes: new Uint8Array(32).fill(9).buffer });
  const buffer = (number: number): Upload => ({ kind: "buffer", buffer: number, size: 256, usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST, offset: 0, bytes: null });
  const PAGES = [TEXTURE_A, TEXTURE_B, TEXTURE_C, TEXTURE_D, TEXTURE_E, BUFFER_A, BUFFER_B];

  /** Every value of `handles` a handle of the core's own: not 0, no page handle, and no two alike. */
  const ownAndApart = (...handles: number[]): void => {
    for (const handle of handles) expect(handle).not.toBe(0);
    for (const handle of handles) expect(PAGES).not.toContain(handle);
    expect(new Set(handles).size).toBe(handles.length);
  };

  it("a lightmap's two textures: from their levels, whatever row or texture came first, until they are freed", async () => {
    const { page, worker, frame } = await pageAndWorker();
    expect(page.reserve(LIGHTMAP.id, 4)).toBe(true);
    const row = page.alloc(LIGHTMAP.id);
    const write = (light: number, direction: number): void => {
      const at = page.meshes.markWritten(LIGHTMAP, row), t = page.memory.views(LIGHTMAP);
      t.light[at] = light;
      t.direction[at] = direction;
      t.scale[at] = 2;
    };
    const read = (): number[] => [worker.views(LIGHTMAP).light[index(row)]!, worker.views(LIGHTMAP).direction[index(row)]!];
    // the row comes with its light's level; its direction's level is not there yet
    write(TEXTURE_A, TEXTURE_B);
    await frame([level(TEXTURE_C), level(TEXTURE_A)]);
    const [light, none] = read();
    ownAndApart(light!);
    expect(none).toBe(0);
    // the direction's level, with no row written: the row names it from this frame, its light as it was
    await frame([level(TEXTURE_B)]);
    const both = read();
    expect(both[0]).toBe(light);
    ownAndApart(...both);
    // a frame with nothing leaves both
    await frame();
    expect(read()).toEqual(both);
    // the light re-baked: another texture, the old one freed
    write(TEXTURE_C, TEXTURE_B);
    await frame([{ kind: "textureFree", texture: TEXTURE_A }]);
    ownAndApart(...read());
    expect(read()[0]).not.toBe(light);
    expect(read()[1]).toBe(both[1]);
    await frame([{ kind: "textureFree", texture: TEXTURE_B }]);
    expect(read()[1]).toBe(0);
    expect(worker.views(LIGHTMAP).scale[index(row)]).toBe(2);
  });

  it("a probe's texture: from its level, until the row names none (task D13b)", async () => {
    const { page, worker, frame } = await pageAndWorker();
    expect(page.reserve(PROBE.id, 4)).toBe(true);
    const row = page.alloc(PROBE.id);
    const write = (texture: number): void => {
      page.memory.views(PROBE).texture[page.meshes.markWritten(PROBE, row)] = texture;
    };
    const read = (): number => worker.views(PROBE).texture[index(row)]!;
    write(TEXTURE_A);
    await frame();
    expect(read()).toBe(0);
    await frame([level(TEXTURE_A)]);
    ownAndApart(read());
    // its picture is made: the row lets go of the texture before the texture goes
    write(0);
    await frame([{ kind: "textureFree", texture: TEXTURE_A }]);
    expect(read()).toBe(0);
  });

  it("a crowd's bake: the worker's buffer for it, the next one after a re-bake, none once freed", async () => {
    const { page, worker, frame } = await pageAndWorker();
    expect(page.reserve(CROWD_ARCHETYPE.id, 4)).toBe(true);
    const rows = [page.alloc(CROWD_ARCHETYPE.id), page.alloc(CROWD_ARCHETYPE.id)];
    const write = (clips: number): void => {
      for (const row of rows) page.memory.views(CROWD_ARCHETYPE).clips[page.meshes.markWritten(CROWD_ARCHETYPE, row)] = clips;
    };
    const read = (): number[] => rows.map((row) => worker.views(CROWD_ARCHETYPE).clips[index(row)]!);
    await frame([buffer(BUFFER_A)]); // the bake goes a frame before the rows that name it (`crowdRows.ts`)
    write(BUFFER_A);
    await frame();
    const first = read()[0]!;
    ownAndApart(first);
    expect(read()).toEqual([first, first]);
    // baked again: the new buffer is made beside the old, then the rows name it and the old one goes
    await frame([buffer(BUFFER_B)]);
    expect(read()).toEqual([first, first]);
    write(BUFFER_B);
    await frame([{ kind: "bufferFree", buffer: BUFFER_A }]);
    const second = read()[0]!;
    ownAndApart(first, second);
    expect(read()).toEqual([second, second]);
    await frame([{ kind: "bufferFree", buffer: BUFFER_B }]);
    expect(read()).toEqual([0, 0]);
  });

  it("a terrain's height, two splat maps and two arrays, and its details' instances (W12b)", async () => {
    const { page, worker, frame } = await pageAndWorker();
    expect(page.reserve(TERRAIN.id, 4)).toBe(true);
    expect(page.reserve(TERRAIN_DETAIL.id, 4)).toBe(true);
    const terrain = page.alloc(TERRAIN.id), detail = page.alloc(TERRAIN_DETAIL.id);
    const at = page.meshes.markWritten(TERRAIN, terrain), t = page.memory.views(TERRAIN);
    t.height[at] = TEXTURE_A;
    t.splat.set([TEXTURE_B, TEXTURE_C], at * 2);
    t.albedo[at] = TEXTURE_D;
    t.normal[at] = TEXTURE_E;
    t.owner[at] = TEXTURE_A; // an entity id that is a number of a texture's too: not a handle
    page.memory.views(TERRAIN_DETAIL).instances[page.meshes.markWritten(TERRAIN_DETAIL, detail)] = BUFFER_A;
    const array = (texture: number, layer: number): Upload => ({ ...(level(texture) as Extract<Upload, { kind: "texture" }>), layers: 2, layer });
    const read = (): number[] => {
      const w = worker.views(TERRAIN), row = index(terrain);
      return [w.height[row]!, w.splat[row * 2]!, w.splat[row * 2 + 1]!, w.albedo[row]!, w.normal[row]!, worker.views(TERRAIN_DETAIL).instances[index(detail)]!];
    };
    // the rows come first, as the page's writer writes them once its own module took the bytes; the normals follow
    await frame([level(TEXTURE_C), array(TEXTURE_D, 0), array(TEXTURE_D, 1), level(TEXTURE_B), level(TEXTURE_A)]);
    const first = read();
    ownAndApart(...first.slice(0, 4));
    expect(first.slice(4)).toEqual([0, 0]);
    // no row written: the normals' array and the instances' buffer are named by the rows from the frame that made them
    await frame([array(TEXTURE_E, 0), array(TEXTURE_E, 1), buffer(BUFFER_A)]);
    const all = read();
    expect(all.slice(0, 4)).toEqual(first.slice(0, 4));
    ownAndApart(...all.slice(0, 5));
    ownAndApart(all[5]!);
    expect(worker.views(TERRAIN).owner[index(terrain)]).toBe(TEXTURE_A);
    await frame([{ kind: "textureFree", texture: TEXTURE_D }, { kind: "bufferFree", buffer: BUFFER_A }]);
    expect(read()).toEqual([...all.slice(0, 3), 0, all[4], 0]);
  });

  it("a material's eight further textures and its values' buffer, the values' other words as they came", async () => {
    const { page, worker, frame } = await pageAndWorker();
    expect(page.reserve(MATERIAL.id, 4)).toBe(true);
    const row = page.alloc(MATERIAL.id);
    page.meshes.writeMaterial(row, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
    const t = page.memory.views(MATERIAL), at = index(row);
    t.normalTexture[at] = TEXTURE_B;
    t.textures.set([TEXTURE_A, 0, 0, 0, 0, 0, TEXTURE_B, TEXTURE_C], at * 8);
    // an offset and a length that are numbers of the page's too: they are not handles
    t.values.set([BUFFER_A, 256, BUFFER_B, 0], at * 4);
    await frame([level(TEXTURE_C), level(TEXTURE_A), level(TEXTURE_B), buffer(BUFFER_B), buffer(BUFFER_A)]);
    const read = () => ({ normal: worker.views(MATERIAL).normalTexture[at]!, textures: [...worker.views(MATERIAL).textures.subarray(at * 8, at * 8 + 8)], values: [...worker.views(MATERIAL).values.subarray(at * 4, at * 4 + 4)] });
    const { normal, textures, values } = read();
    ownAndApart(textures[0]!, textures[6]!, textures[7]!);
    expect(textures.slice(1, 6)).toEqual([0, 0, 0, 0, 0]);
    expect(textures[6]).toBe(normal);
    ownAndApart(values[0]!);
    expect(values.slice(1)).toEqual([256, BUFFER_B, 0]);
    await frame([{ kind: "textureFree", texture: TEXTURE_A }, { kind: "bufferFree", buffer: BUFFER_A }]);
    expect(read()).toEqual({ normal, textures: [0, ...textures.slice(1)], values: [0, 256, BUFFER_B, 0] });
  });
});
