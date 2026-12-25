// ADR 0786 §1.5 step 3 (T13): the cell loader over the worker's core, through a real MessageChannel (buffers are
// transferred and come back): loads into pooled buffers, waits for assets, cancels and fails without losing a buffer.
import { describe, expect, it } from "vitest";
import type { World } from "../../core/World";
import { AssetResidency, type AssetLoadPort } from "./assetResidency";
import { BufferPool } from "./bufferPool";
import { COLLIDER_ROW, DRAW_ROW, writeCellArchive, writeCellEntry } from "./cellFile";
import { openCellLoader, type CellLoaderOptions } from "./cellLoader";
import { serveCellLoader, type CellWorkerPort, type CellWorkerReply, type CellWorkerRequest, type FetchRange } from "./cellLoaderCore";
import { cellKey, cellKeyText } from "./grid";
import { DEFAULT_PARTITION, PARTITION_FORMAT, type CellKey, type PartitionManifest } from "./types";

const A = cellKey(0, 1, 0, 2);
const B = cellKey(0, -3, 0, 0);
const enc = new TextEncoder();

function rows(n: number, rowBytes: number, seed: number): Uint8Array {
  const b = new ArrayBuffer(n * rowBytes);
  const w = new Uint32Array(b), f = new Float32Array(b);
  for (let r = 0; r < n; r++) {
    w[r * 16] = r;
    for (let k = 4; k < 16; k++) f[r * 16 + k] = seed + r + k / 8;
  }
  return new Uint8Array(b);
}

function entry(key: CellKey, draws: number): Uint8Array {
  return writeCellEntry({ key: cellKeyText(key, true), origin: [0, 0, 0], counts: { draws, lodGroups: 0, colliders: 1, shapes: 1, actors: 0 }, assets: [0] }, [
    { kind: "draws", bytes: rows(draws, DRAW_ROW.BYTES, key % 7) },
    { kind: "colliders", bytes: rows(1, COLLIDER_ROW.BYTES, 3) },
    { kind: "shapes", bytes: enc.encode(JSON.stringify({ shapes: [{ kind: "box", halfExtents: [1, 2, 3] }], layers: [0], materials: [null] })) },
    { kind: "statics", bytes: enc.encode(JSON.stringify({ entries: [{ node: "lamp", type: "Light", data: {}, matrix: [], layer: 0 }], materialSets: [] })) },
  ]);
}

const manifest = {
  format: PARTITION_FORMAT,
  settings: { ...DEFAULT_PARTITION, enabled: true, is2D: true },
  layers: [""],
  assets: ["models/a.glb", "models/b.glb"],
  cells: [
    { key: cellKeyText(A, true), bounds: [0, 0, 0, 1, 1, 1], offset: 0, length: 0, assets: [0, 1], layers: [0] },
    { key: cellKeyText(B, true), bounds: [0, 0, 0, 1, 1, 1], offset: 0, length: 0, assets: [1], layers: [0] },
  ],
  hlodCells: [],
  sceneHash: "x",
} as unknown as PartitionManifest;

interface Gate {
  readonly promise: Promise<void>;
  open(): void;
}
function gate(): Gate {
  let open = (): void => {};
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

/** The worker's core on one end of a MessageChannel, reading `archive` from memory; `hold` delays entry reads. */
async function setup(archive: Uint8Array, options: { hold?: Gate; residency?: AssetResidency; world?: World } = {}) {
  const channel = new MessageChannel();
  const fetchRange: FetchRange = async (_url, offset, length, signal) => {
    if (offset > 0 && options.hold) await options.hold.promise;
    if (signal?.aborted) throw new Error("aborted");
    return archive.slice(offset, offset + length);
  };
  serveCellLoader(channel.port2 as unknown as CellWorkerPort<CellWorkerRequest, CellWorkerReply>, fetchRange);
  const pool = new BufferPool();
  const port = channel.port1 as unknown as CellLoaderOptions["port"];
  const loader = await openCellLoader({ port, url: "cells.mycocells", manifest, pool, residency: options.residency ?? null, world: options.world });
  const events: string[] = [];
  let wake = (): void => {};
  loader.bind({
    loaded: (k) => {
      events.push(`loaded ${cellKeyText(k, true)}`);
      wake();
    },
    failed: (k, reason) => {
      events.push(`failed ${cellKeyText(k, true)}: ${reason}`);
      wake();
    },
  });
  const next = (): Promise<void> => new Promise((r) => (wake = r));
  const close = (): void => channel.port1.close();
  return { loader, pool, events, next, close };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1));
};

describe("the cell loader (ADR 0786 §1.5, T13)", () => {
  it("loads a cell's entry into a pooled buffer and returns the buffer on unload", async () => {
    const archive = await writeCellArchive([{ key: A, bytes: entry(A, 3) }, { key: B, bytes: entry(B, 5) }]);
    const t = await setup(archive);
    const done = t.next();
    t.loader.load(A, 0);
    await done;
    expect(t.events).toEqual(["loaded 0,1,2"]);
    const cell = t.loader.cell(A)!;
    expect(cell.index).toBe(0);
    expect(cell.draws!.rows).toBe(3);
    expect(cell.draws!.floats[16 + 5]).toBeCloseTo((A % 7) + 1 + 5 / 8, 5);
    expect(cell.colliders!.rows).toBe(1);
    expect(cell.json.shapes!.shapes[0]).toEqual({ kind: "box", halfExtents: [1, 2, 3] });
    expect(cell.json.statics!.entries[0]!.node).toBe("lamp");
    expect(cell.json.actors).toBeNull();
    expect(t.pool.stats.outstanding).toBe(1);
    expect(t.loader.stats.bytesLoaded).toBe(cell.bytes.byteLength);
    t.loader.unload(A);
    expect(t.loader.cell(A)).toBeUndefined();
    expect(t.pool.stats.outstanding).toBe(0);
    expect(t.loader.stats.bytesLoaded).toBe(0);
    // The second load reuses the pooled buffer.
    const again = t.next();
    t.loader.load(A, 0);
    await again;
    expect(t.pool.stats.hits).toBe(1);
    t.close();
  });

  it("waits for the cell's assets, and releases their references on unload", async () => {
    const archive = await writeCellArchive([{ key: A, bytes: entry(A, 3) }]);
    const asset = gate();
    const port: AssetLoadPort = { load: () => asset.promise.then(() => 1000), release: () => {} };
    const residency = new AssetResidency(manifest.assets, port, { now: () => 0 }, { budgetBytes: 1 << 20 });
    const t = await setup(archive, { residency });
    t.loader.load(A, 0);
    await settle();
    expect(t.events).toEqual([]); // bytes are in, assets aren't
    const done = t.next();
    asset.open();
    await done;
    expect(t.events).toEqual(["loaded 0,1,2"]);
    expect(residency.references(0)).toBe(1);
    expect(residency.references(1)).toBe(1);
    t.loader.unload(A);
    expect(residency.references(0)).toBe(0);
    expect(residency.references(1)).toBe(0);
    t.close();
  });

  it("cancels a load in flight: the sink isn't called and the buffer comes back to the pool", async () => {
    const archive = await writeCellArchive([{ key: A, bytes: entry(A, 3) }]);
    const hold = gate();
    const t = await setup(archive, { hold });
    t.loader.load(A, 0);
    t.loader.cancel(A);
    expect(t.pool.stats.outstanding).toBe(1); // still in the worker
    // Wanted again before the first load's buffer came back: two loads of one cell in flight.
    const done = t.next();
    t.loader.load(A, 0);
    hold.open();
    await done;
    await settle();
    expect(t.events).toEqual(["loaded 0,1,2"]);
    expect(t.pool.stats.outstanding).toBe(1);
    expect(t.loader.stats.cancels).toBe(1);
    t.close();
  });

  it("fails a bad entry or an unknown cell, returning the buffer", async () => {
    const bad = entry(A, 3);
    bad[0] = 0x58; // not MYCOCELL
    const archive = await writeCellArchive([{ key: A, bytes: bad }, { key: B, bytes: entry(A, 2) }], false);
    const t = await setup(archive);
    let done = t.next();
    t.loader.load(A, 0);
    await done;
    expect(t.events[0]).toMatch(/^failed 0,1,2: .*MYCOCELL/);
    done = t.next();
    t.loader.load(B, 1);
    await done;
    expect(t.events[1]).toMatch(/^failed 0,-3,0: the entry for cell .* holds cell 0,1,2/);
    t.loader.load(cellKey(0, 9, 0, 9), 0);
    expect(t.events[2]).toBe("failed 0,9,9: the archive has no entry for it");
    expect(t.pool.stats.outstanding).toBe(0);
    expect(t.loader.cell(A)).toBeUndefined();
    t.close();
  });

  it("tells the World's renderer how many draw rows a cell holds as it loads, before activation makes them (ADR 0827)", async () => {
    const archive = await writeCellArchive([{ key: A, bytes: entry(A, 3) }, { key: B, bytes: entry(B, 5) }]);
    const told: { drawables?: number; loaded: string[] }[] = [];
    let events: string[] = [];
    const reserveObjects = <T,>(count: (source: T) => { drawables?: number }, source: T) => told.push({ drawables: count(source).drawables, loaded: [...events] });
    const world = { render: { reserveObjects } } as unknown as World;
    const t = await setup(archive, { world });
    events = t.events;
    let done = t.next();
    t.loader.load(A, 0);
    await done;
    done = t.next();
    t.loader.load(B, 1);
    await done;
    expect(told.map((c) => c.drawables)).toEqual([3, 5]);
    expect(told[0]!.loaded).toEqual([]); // told before the cell is reported loaded
    t.close();
  });

  it("asks nothing of a World whose renderer takes no word, or of a loader made without a World", async () => {
    const archive = await writeCellArchive([{ key: A, bytes: entry(A, 3) }]);
    for (const world of [undefined, { render: null } as unknown as World, { render: {} } as unknown as World]) {
      const t = await setup(archive, { world });
      const done = t.next();
      t.loader.load(A, 0);
      await done;
      expect(t.events).toEqual(["loaded 0,1,2"]);
      t.close();
    }
  });
});
