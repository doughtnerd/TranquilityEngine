// ADR 0782 §3 step 1: the caster table's uploads and the frame's invalidation boxes, through `VsmCasterTable` with
// fake commands that keep what was written: a moved still caster dirties its old and new boxes, a mover its box every
// frame, an unchanged one nothing, and an overflow invalidates every map instead.
import { describe, expect, it } from "vitest";
import type { GpuCommands } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { VsmCasterTable } from "./casters";
import type { VsmCasterState } from "./index";
import { CASTER, CASTER_FLAGS, DIRTY, DIRTY_KIND } from "./layout";

const ROWS = { destroy() {} } as GpuBuffer;
const DIRTY_BUFFER = { destroy() {} } as GpuBuffer;
const MOVER_IDS = { destroy() {} } as GpuBuffer;

function fakeCommands() {
  const writes: { buffer: GpuBuffer; offset: number; words: Uint32Array }[] = [];
  const commands: GpuCommands = {
    record: () => {},
    write: (buffer, offset, bytes) => void writes.push({ buffer, offset, words: new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) }),
    submitted: (done) => done(),
  };
  return { commands, writes };
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function caster(over: Partial<VsmCasterState> = {}): VsmCasterState {
  return { world: IDENTITY, boxMin: [0, 0, 0], boxMax: [1, 1, 1], bin: 0, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 1, material: 2, version: 0, ...over };
}

/** The boxes `upload` wrote: [kind, minX, maxX]. */
function boxesOf(writes: { buffer: GpuBuffer; words: Uint32Array }[], count: number): [number, number, number][] {
  const w = writes.filter((x) => x.buffer === DIRTY_BUFFER).at(-1)!.words;
  const f = new Float32Array(w.buffer);
  return Array.from({ length: count }, (_, i) => [w[i * DIRTY.WORDS + DIRTY.KIND]!, f[i * DIRTY.WORDS + DIRTY.BOX_MIN]!, f[i * DIRTY.WORDS + DIRTY.BOX_MAX]!]);
}

describe("the VSM caster table (ADR 0782 §3–§4)", () => {
  it("uploads a new still caster's row and dirties its box once", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const id = table.add()!;
    table.set(id, caster({ boxMin: [2, 0, 0], boxMax: [3, 1, 1] }));
    const n = table.upload(commands, ROWS, DIRTY_BUFFER);
    expect(n).toBe(1);
    expect(boxesOf(writes, n)).toEqual([[DIRTY_KIND.STILL, 2, 3]]);
    const row = writes.find((w) => w.buffer === ROWS)!;
    expect(row.offset).toBe(id * CASTER.WORDS * 4);
    expect(row.words[CASTER.FLAGS]).toBe(CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS);
    expect(table.extent).toBe(id + 1);
    // Nothing changed: nothing written.
    writes.length = 0;
    table.set(id, caster({ boxMin: [2, 0, 0], boxMax: [3, 1, 1] }));
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(0);
    expect(writes).toHaveLength(0);
  });

  it("dirties a moved still caster's old box and its new one", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const id = table.add()!;
    table.set(id, caster());
    table.upload(commands, ROWS, DIRTY_BUFFER);
    table.set(id, caster({ boxMin: [5, 0, 0], boxMax: [6, 1, 1] }));
    const n = table.upload(commands, ROWS, DIRTY_BUFFER);
    expect(boxesOf(writes, n)).toEqual([
      [DIRTY_KIND.STILL, 0, 1],
      [DIRTY_KIND.STILL, 5, 6],
    ]);
  });

  it("dirties a still caster's box once when only its material, version, visibility or finest level changes", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const id = table.add()!;
    table.set(id, caster());
    table.upload(commands, ROWS, DIRTY_BUFFER);
    for (const change of [{ material: 9 }, { version: 1 }, { hidden: true }, { minLevel: 12 }]) {
      table.set(id, caster(change));
      expect(boxesOf(writes, table.upload(commands, ROWS, DIRTY_BUFFER))).toEqual([[DIRTY_KIND.STILL, 0, 1]]);
      table.set(id, caster());
      table.upload(commands, ROWS, DIRTY_BUFFER);
    }
  });

  it("uploads the movers' ids when that list changes, for the compose pages' culling (ADR 0794)", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const a = table.add()!, b = table.add()!, c = table.add()!;
    table.set(a, caster({ mover: true }));
    table.set(b, caster());
    table.set(c, caster({ mover: true }));
    table.upload(commands, ROWS, DIRTY_BUFFER, MOVER_IDS);
    expect(table.moverTotal).toBe(2);
    expect([...writes.filter((w) => w.buffer === MOVER_IDS).at(-1)!.words].sort()).toEqual([a, c].sort());
    // Movers moving again leave the list as it is: nothing written.
    writes.length = 0;
    table.set(a, caster({ mover: true, boxMin: [2, 0, 0], boxMax: [3, 1, 1] }));
    table.upload(commands, ROWS, DIRTY_BUFFER, MOVER_IDS);
    expect(writes.some((w) => w.buffer === MOVER_IDS)).toBe(false);
    // One stops: the list shrinks.
    table.set(a, caster());
    table.upload(commands, ROWS, DIRTY_BUFFER, MOVER_IDS);
    expect(table.moverTotal).toBe(1);
    expect([...writes.filter((w) => w.buffer === MOVER_IDS).at(-1)!.words]).toEqual([c]);
  });

  it("dirties a mover's box every frame as MOVER, and its old box as STILL when it starts moving", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const id = table.add()!;
    table.set(id, caster());
    table.upload(commands, ROWS, DIRTY_BUFFER);
    table.set(id, caster({ mover: true, boxMin: [3, 0, 0], boxMax: [4, 1, 1] }));
    expect(boxesOf(writes, table.upload(commands, ROWS, DIRTY_BUFFER))).toEqual([
      [DIRTY_KIND.STILL, 0, 1],
      [DIRTY_KIND.MOVER, 3, 4],
    ]);
    // A frame with no change: the mover's box again, its row not written.
    writes.length = 0;
    expect(boxesOf(writes, table.upload(commands, ROWS, DIRTY_BUFFER))).toEqual([[DIRTY_KIND.MOVER, 3, 4]]);
    expect(writes.some((w) => w.buffer === ROWS)).toBe(false);
    // It stops: its new box is still and dirtied; no more mover boxes.
    table.set(id, caster({ boxMin: [7, 0, 0], boxMax: [8, 1, 1] }));
    expect(boxesOf(writes, table.upload(commands, ROWS, DIRTY_BUFFER))).toEqual([[DIRTY_KIND.STILL, 7, 8]]);
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(0);
  });

  it("dirties a removed still caster's box, writes its row empty, and reuses its id", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(2, 16);
    const a = table.add()!;
    const b = table.add()!;
    expect(table.add()).toBeNull();
    table.set(a, caster());
    table.set(b, caster({ casts: false }));
    table.upload(commands, ROWS, DIRTY_BUFFER);
    table.remove(a);
    table.remove(b); // not casting: no box
    expect(boxesOf(writes, table.upload(commands, ROWS, DIRTY_BUFFER))).toEqual([[DIRTY_KIND.STILL, 0, 1]]);
    expect(writes.filter((w) => w.buffer === ROWS).at(-1)!.words.every((x) => x === 0)).toBe(true);
    expect(table.add()).toBe(b);
  });

  it("overflows past the dirty capacity: every map is invalidated instead, and movers wait", () => {
    const { commands } = fakeCommands();
    const table = new VsmCasterTable(8, 2);
    for (let i = 0; i < 3; i++) table.set(table.add()!, caster({ boxMin: [i, 0, 0] }));
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(2);
    expect(table.overflowed).toBe(true);
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(0);
    expect(table.overflowed).toBe(false);
  });

  it("takes boxes of casters without rows (cluster casters, T25): a still change queued with the rows', a mover's after the rows' movers, each frame anew", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 4);
    const id = table.add()!;
    table.set(id, caster({ mover: true, boxMin: [5, 0, 0], boxMax: [6, 1, 1] }));
    table.box([9, 0, 0, 10, 1, 1, 20, 0, 0, 21, 1, 1], 6, false);
    table.box([30, 0, 0, 31, 1, 1], 0, true);
    let n = table.upload(commands, ROWS, DIRTY_BUFFER);
    expect(boxesOf(writes, n)).toEqual([
      [DIRTY_KIND.STILL, 20, 21],
      [DIRTY_KIND.MOVER, 5, 6],
      [DIRTY_KIND.MOVER, 30, 31],
    ]);
    // The given mover is this frame's alone; the row's stays a mover.
    n = table.upload(commands, ROWS, DIRTY_BUFFER);
    expect(boxesOf(writes, n)).toEqual([[DIRTY_KIND.MOVER, 5, 6]]);
    // Past the capacity, still boxes invalidate every map; movers are dropped.
    for (let i = 0; i < 5; i++) table.box([0, 0, 0, 1, 1, 1], 0, false);
    for (let i = 0; i < 5; i++) table.box([0, 0, 0, 1, 1, 1], 0, true);
    n = table.upload(commands, ROWS, DIRTY_BUFFER);
    expect(table.overflowed).toBe(true);
    expect(n).toBe(4);
  });
});

describe("the caster table across a render origin rebase (ADR 0786 §3.2, T17)", () => {
  const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
  it("moves every row with the space and dirties nothing, nor when the feed sets it again a rounding away", () => {
    const { commands, writes } = fakeCommands();
    const table = new VsmCasterTable(8, 16);
    const id = table.add()!;
    const x = Math.fround(5900.3 - 5120);
    table.set(id, caster({ world: at(x), boxMin: [x - 0.5, 0, 0], boxMax: [x + 0.5, 1, 1] }));
    table.upload(commands, ROWS, DIRTY_BUFFER);
    writes.length = 0;
    table.rebase(1024, 0, 0);
    const y = Math.fround(5900.3 - 6144); // the same place, rounded in the new space
    expect(y).not.toBe(Math.fround(x - 1024));
    table.set(id, caster({ world: at(y), boxMin: [y - 0.5, 0, 0], boxMax: [y + 0.5, 1, 1] }));
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(0);
    const row = new Float32Array(writes.find((w) => w.buffer === ROWS)!.words.buffer);
    expect(row[CASTER.WORLD + 12]).toBeCloseTo(5900.3 - 6144, 3);
    expect(row[CASTER.BOX_MIN]).toBeCloseTo(5900.3 - 6144 - 0.5, 3);
    // Off a rebase frame the same nudge is a move.
    table.set(id, caster({ world: at(y + 5e-4), boxMin: [y + 5e-4 - 0.5, 0, 0], boxMax: [y + 5e-4 + 0.5, 1, 1] }));
    expect(table.upload(commands, ROWS, DIRTY_BUFFER)).toBe(2);
  });
});
