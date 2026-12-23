// ADR 0784 §2: the merge's work on the CPU. A camera cut rebuilds nearest clipmap first within the budget; a steady
// frame does nothing; a scroll merges the bricks that entered; dirty boxes and movers merge only the bricks within the
// margin of them, movers over the stash and back; the region cull lists exactly the instances near each brick.
import { describe, expect, it } from "vitest";
import { unpackBrickCoord, validEmpty } from "./clipmapMath";
import { FieldInstanceTable } from "./instances";
import { BRICK, BRICK_COORD, BRICK_VOXELS, FIELD_CLIPMAPS, INSTANCE_SOURCE, NONE, STILL_FRAMES } from "./layout";
import { BRICK_STATE, MERGE_MODE, MergeSchedule } from "./mergeSchedule";

const BOX = INSTANCE_SOURCE.BOX << INSTANCE_SOURCE.KIND_SHIFT;
const UNIT = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];

/** A column-major model matrix: translation and uniform scale. */
const at = (x: number, y: number, z: number, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z, 1];

const half = (size: number) => (FIELD_CLIPMAPS * (size / BRICK_VOXELS) ** 3) / 2;

function schedule(size = 128, bricksPerFrame = half(size), stashBricks = 64) {
  return new MergeSchedule({ fieldSize: size, bricksPerFrame, stashBricks });
}

/** The frame's bricks as { clipmap, mode, stash, pairs: instance rows }. */
function work(s: MergeSchedule) {
  const out: { clipmap: number; texel: number[]; mode: number; stash: number; pairs: number[] }[] = [];
  const c = [0, 0, 0, 0] as [number, number, number, number];
  for (let i = 0; i < s.brickCount; i++) {
    const b = i * BRICK.WORDS;
    const coord = s.bricks[b + BRICK.COORD]!;
    unpackBrickCoord(coord, c);
    const first = s.bricks[b + BRICK.FIRST_PAIR]!, n = s.bricks[b + BRICK.PAIRS]!;
    out.push({ clipmap: c[3], texel: [c[0], c[1], c[2]], mode: coord & (BRICK_COORD.STASH_STILL | BRICK_COORD.FROM_STASH | BRICK_COORD.RESTORE), stash: s.bricks[b + BRICK.STASH]!, pairs: Array.from(s.pairs.subarray(first, first + n)) });
  }
  return out;
}

/** A schedule placed at `eye` with every clipmap valid. */
function settled(eye = [0, 1, 0], size = 128, stashBricks = 1024) {
  const s = schedule(size, half(size), stashBricks);
  const table = new FieldInstanceTable();
  s.plan(eye, true, table);
  s.plan(eye, false, table);
  return { s, table };
}

describe("a camera cut (ADR 0784 §2, Budgets)", () => {
  for (const size of [128, 192, 256] as const) {
    it(`rebuilds 4 × ${size}³ in two frames at half the bricks a frame, nearest clipmap first`, () => {
      const s = schedule(size);
      const table = new FieldInstanceTable();
      const B3 = (size / BRICK_VOXELS) ** 3;
      expect(s.plan([3, 1, -2], true, table)).toBe(true);
      expect(s.brickCount).toBe(half(size));
      expect(Array.from(s.clipmapBricks)).toEqual([B3, B3, 0, 0]);
      expect(s.stats.bricksPending).toBe(2 * B3);
      expect(s.clipmaps.map(validEmpty)).toEqual([false, false, true, true]);
      expect(s.plan([3, 1, -2], false, table)).toBe(true);
      expect(Array.from(s.clipmapBricks)).toEqual([0, 0, B3, B3]);
      expect(s.stats.bricksPending).toBe(0);
      expect(s.clipmaps.map(validEmpty)).toEqual([false, false, false, false]);
    });
  }

  it("leaves what the budget doesn't reach pending, and the clipmap invalid until done", () => {
    const s = schedule(128, 1000);
    const table = new FieldInstanceTable();
    s.plan([0, 0, 0], true, table);
    expect(s.brickCount).toBe(1000);
    expect(Array.from(s.clipmapBricks)).toEqual([1000, 0, 0, 0]);
    expect(s.stats.bricksPending).toBe(4 * 4096 - 1000);
    expect(validEmpty(s.clipmaps[0]!)).toBe(true);
    for (let f = 0; f < 4; f++) s.plan([0, 0, 0], false, table);
    expect(validEmpty(s.clipmaps[0]!)).toBe(false);
    expect(validEmpty(s.clipmaps[1]!)).toBe(true);
  });
});

describe("steady frames and scrolling (ADR 0784 §2, Updates)", () => {
  it("does nothing on a steady frame, reusing its arrays", () => {
    const { s, table } = settled();
    const bricks = s.bricks, pairs = s.pairs;
    for (let f = 0; f < 5; f++) expect(s.plan([0.3, 1.2, 0.1], false, table)).toBe(false);
    expect(s.brickCount).toBe(0);
    expect(s.bricks).toBe(bricks);
    expect(s.pairs).toBe(pairs);
  });

  it("merges only the bricks that entered when the camera crosses a brick", () => {
    const { s, table } = settled([0, 1, 0]);
    // Clipmap 0's brick is 8 × 0.4 m = 3.2 m at 128³; clipmap 1's 6.4 m.
    expect(s.plan([3.3, 1, 0], false, table)).toBe(true);
    expect(Array.from(s.clipmapBricks)).toEqual([16 * 16, 0, 0, 0]);
    expect(work(s).every((b) => b.texel[0] === work(s)[0]!.texel[0] && b.mode === MERGE_MODE.WHOLE)).toBe(true);
    expect(validEmpty(s.clipmaps[0]!)).toBe(false);
    expect(s.plan([3.3, 1, 0], false, table)).toBe(false);
  });

  it("shrinks the valid box to the overlap while entering bricks are pending", () => {
    const s = schedule(128, 10);
    const table = new FieldInstanceTable();
    s.plan([0, 0, 0], true, table);
    for (let f = 0; f < 4 * 4096; f += 10) s.plan([0, 0, 0], false, table);
    const before = Array.from(s.clipmaps[0]!.validMax);
    s.plan([3.3, 0, 0], false, table);
    expect(s.clipmaps[0]!.validMin[0]).toBe(s.clipmaps[0]!.origin[0]);
    expect(s.clipmaps[0]!.validMax[0]).toBe(before[0]); // the entered slab isn't valid yet
    for (let f = 0; f < 30; f++) s.plan([3.3, 0, 0], false, table);
    expect(s.clipmaps[0]!.validMax[0]).toBe(s.clipmaps[0]!.origin[0]! + 128);
  });
});

describe("dirty boxes and the region cull (ADR 0784 §2)", () => {
  it("merges the bricks within the margin of an added instance, listing it there and nowhere else", () => {
    const { s, table } = settled();
    const near = table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const far = table.add(at(40, 1, 40), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    expect(s.plan([0, 1, 0], false, table)).toBe(true);
    const bricks = work(s);
    // Clipmap 0 (0.4 m voxels, 3.2 m bricks): a 1 m box at (1, 1, 1) grown by a brick spans bricks -1..1 on each axis.
    expect(bricks.filter((b) => b.clipmap === 0)).toHaveLength(27);
    expect(bricks.filter((b) => b.clipmap === 0).every((b) => b.pairs.includes(near) && !b.pairs.includes(far))).toBe(true);
    // Clipmaps 2 and 3 merge the bricks too, but leave instances smaller than a voxel out of their lists.
    expect(bricks.filter((b) => b.clipmap === 3).every((b) => b.pairs.length === 0)).toBe(true);
    expect(bricks.filter((b) => b.pairs.includes(far)).every((b) => b.clipmap === 1 || b.clipmap === 0)).toBe(true);
    expect(s.plan([0, 1, 0], false, table)).toBe(false);
  });

  it("lists a large instance in every merged brick it comes near", () => {
    const { s, table } = settled();
    const floor = table.add([60, 0, 0, 0, 0, 1, 0, 0, 0, 0, 60, 0, 0, -0.5, 0, 1], { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan([0, 1, 0], false, table);
    const bricks = work(s);
    expect(bricks.length).toBeGreaterThan(100);
    for (const b of bricks) expect(b.pairs).toEqual([floor]);
    expect(s.stats.pairs).toBe(bricks.length);
  });

  it("lists an instance that covers a whole clipmap in the few bricks merged, with small ones beside it, around an eye far from the origin", () => {
    // The floor's box covers hundreds of bricks of each clipmap; the frame merges the 27 around each of two crates set
    // apart, so the floor is tested against the frame's bricks, not looked up cell by cell. In clipmap 0 the floor is
    // thin (y -1..0: bricks -2..1 with the margin); one crate is above it (y 7.5..8.5: bricks 1..3, one layer shared)
    // and one stands on it (y 0..1: bricks -1..1, all shared).
    const eye = [-371, 1, 533];
    const { s, table } = settled(eye);
    const floor = table.add([60, 0, 0, 0, 0, 1, 0, 0, 0, 0, 60, 0, -371, -0.5, 533, 1], { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan(eye, false, table);
    table.endFrame();
    const high = table.add(at(-370, 8, 533), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const low = table.add(at(-357, 0.5, 546), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    expect(s.plan(eye, false, table)).toBe(true);
    const near = work(s).filter((b) => b.clipmap === 0);
    expect(near).toHaveLength(54);
    const lists = (rows: number[]) => near.filter((b) => b.pairs.length === rows.length && rows.every((r, i) => b.pairs[i] === r)).length;
    expect([lists([floor, high]), lists([high]), lists([floor, low])]).toEqual([9, 18, 27]);
    // Each brick lists an instance near it once, whichever way the instance found it.
    const all = work(s);
    expect(s.stats.pairs).toBe(all.reduce((n, b) => n + b.pairs.length, 0));
    for (const b of all) expect(new Set(b.pairs).size).toBe(b.pairs.length);
    expect(all.filter((b) => b.clipmap >= 2).every((b) => !b.pairs.includes(high) && !b.pairs.includes(low))).toBe(true);
    expect(all.filter((b) => b.clipmap === 3).every((b) => b.pairs.length === 1 && b.pairs[0] === floor)).toBe(true);
  });

  it("re-merges a removed instance's box, without it", () => {
    const { s, table } = settled();
    const row = table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan([0, 1, 0], false, table);
    table.remove(row);
    expect(s.plan([0, 1, 0], false, table)).toBe(true);
    expect(work(s).filter((b) => b.clipmap === 0)).toHaveLength(27);
    expect(work(s).every((b) => b.pairs.length === 0)).toBe(true);
  });

  it("re-merges a box it is told of (a mesh field became resident)", () => {
    const { s, table } = settled();
    s.markDirty([0.5, 0.5, 0.5, 1.5, 1.5, 1.5]);
    expect(s.plan([0, 1, 0], false, table)).toBe(true);
    expect(work(s).filter((b) => b.clipmap === 0)).toHaveLength(27);
  });
});

describe("moving instances over the stash (ADR 0784 §2, Moving objects)", () => {
  function moving() {
    const { s, table } = settled();
    const still = table.add(at(1, 0.2, 1, 3), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const mover = table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    return { s, table, still, mover };
  }

  it("stashes the still content, then merges only the mover over it, frame after frame", () => {
    const { s, table, still, mover } = moving();
    table.setMatrix(mover, at(1.1, 1, 1));
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    const first = work(s).filter((b) => b.clipmap === 0);
    // Its old box (it starts moving) is dirty, and the bricks it touches are stashed: one merge each, still and mover.
    expect(first.length).toBe(27);
    expect(first.every((b) => b.mode === MERGE_MODE.STASH_STILL && b.stash !== NONE)).toBe(true);
    expect(first.every((b) => b.pairs.includes(still) && b.pairs.includes(mover))).toBe(true);
    expect(s.stats.bricksStashed).toBeGreaterThan(27);
    table.setMatrix(mover, at(1.2, 1, 1));
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    const next = work(s).filter((b) => b.clipmap === 0);
    expect(next.length).toBe(27);
    expect(next.every((b) => b.mode === MERGE_MODE.FROM_STASH)).toBe(true);
    expect(next.every((b) => b.pairs.length === 1 && b.pairs[0] === mover)).toBe(true);
    expect(next.map((b) => b.stash).sort()).toEqual(first.map((b) => b.stash).sort());
  });

  it("lists only the mover over a stash, though a still instance covers the whole clipmap", () => {
    const { s, table } = settled();
    const floor = table.add([60, 0, 0, 0, 0, 1, 0, 0, 0, 0, 60, 0, 0, -0.5, 0, 1], { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const one = table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const other = table.add(at(15, 1, 15), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    const step = (dx: number) => {
      table.setMatrix(one, at(1 + dx, 1, 1));
      table.setMatrix(other, at(15 + dx, 1, 15));
      s.plan([0, 1, 0], false, table);
      table.endFrame();
      return work(s).filter((b) => b.clipmap === 0);
    };
    const lists = (bricks: ReturnType<typeof step>, rows: number[]) => bricks.filter((b) => b.pairs.length === rows.length && rows.every((r, i) => b.pairs[i] === r)).length;
    // Two movers set apart: the floor's cells between them outnumber the frame's bricks, so it is tested against those.
    const first = step(0.1);
    expect(first.every((b) => b.mode === MERGE_MODE.STASH_STILL)).toBe(true);
    expect([first.length, lists(first, [floor, one]), lists(first, [floor, other])]).toEqual([54, 27, 27]);
    const next = step(0.2);
    expect(next.every((b) => b.mode === MERGE_MODE.FROM_STASH)).toBe(true);
    expect([next.length, lists(next, [one]), lists(next, [other])]).toEqual([54, 27, 27]);
  });

  it("restores the bricks a mover leaves and frees their slots", () => {
    const { s, table, mover } = moving();
    table.setMatrix(mover, at(1.1, 1, 1));
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    const inUse = s.stats.stashInUse;
    // A long way within clipmap 0: every old brick restored, new ones stashed.
    table.setMatrix(mover, at(15, 1, 1));
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    const bricks = work(s).filter((b) => b.clipmap === 0);
    expect(bricks.filter((b) => b.mode === MERGE_MODE.RESTORE)).toHaveLength(27);
    expect(bricks.filter((b) => b.mode === MERGE_MODE.RESTORE).every((b) => b.pairs.length === 0)).toBe(true);
    expect(bricks.filter((b) => b.mode === MERGE_MODE.STASH_STILL)).toHaveLength(27);
    expect(s.stats.bricksRestored).toBeGreaterThanOrEqual(27);
    expect(s.stats.stashInUse).toBeLessThanOrEqual(inUse);
  });

  it("merges the box a mover settles in as still content once it has been still for STILL_FRAMES frames", () => {
    const { s, table, mover } = moving();
    table.setMatrix(mover, at(1.1, 1, 1));
    s.plan([0, 1, 0], false, table);
    table.endFrame();
    for (let f = 0; f < STILL_FRAMES; f++) {
      s.plan([0, 1, 0], false, table);
      table.endFrame();
      expect(work(s).filter((b) => b.clipmap === 0).every((b) => b.mode === MERGE_MODE.FROM_STASH)).toBe(true);
    }
    expect(table.isMoving(mover)).toBe(false);
    s.plan([0, 1, 0], false, table);
    // Settled: its bricks merge whole (stale, so not restored), slots freed.
    const settledWork = work(s).filter((b) => b.clipmap === 0);
    expect(settledWork).toHaveLength(27);
    expect(settledWork.map((b) => [b.mode, b.pairs.includes(mover)])).toEqual(settledWork.map(() => [MERGE_MODE.WHOLE, true]));
    expect(s.stats.stashInUse).toBe(0);
    expect(s.plan([0, 1, 0], false, table)).toBe(false);
  });

  it("merges movers whole when the stash is full, and again once they leave", () => {
    const { s, table } = settled([0, 1, 0], 128, 4);
    const mover = table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    s.plan([0, 1, 0], false, table);
    table.setMatrix(mover, at(1.1, 1, 1));
    s.plan([0, 1, 0], false, table);
    expect(s.stats.bricksStashed).toBe(4);
    expect(s.stats.bricksWithoutStash).toBeGreaterThan(0);
    const whole = work(s).filter((b) => b.mode === MERGE_MODE.WHOLE && b.clipmap === 0);
    expect(whole.length).toBeGreaterThan(0);
    expect(whole.every((b) => b.stash === NONE && b.pairs.includes(mover))).toBe(true);
    table.setMatrix(mover, at(30, 1, 1));
    s.plan([0, 1, 0], false, table);
    s.plan([0, 1, 0], false, table);
    // Bricks it left without a slot merge whole again (the trail removed).
    expect(work(s).some((b) => b.mode === MERGE_MODE.WHOLE)).toBe(true);
  });
});

describe("brick states for the fieldUpdate view", () => {
  it("marks merged, stashed, invalid and stale bricks", () => {
    const s = schedule(128, 4096);
    const table = new FieldInstanceTable();
    s.plan([0, 0, 0], true, table);
    const states = new Uint32Array(4 * 4096);
    expect(s.brickStates(states)).toBe(4 * 4096);
    expect(states.subarray(0, 4096).every((v) => v === BRICK_STATE.MERGED)).toBe(true);
    expect(states.subarray(4096).every((v) => v === BRICK_STATE.INVALID)).toBe(true);
  });
});

describe("a render origin rebase (ADR 0786 §3.2, T17)", () => {
  for (const size of [128, 192, 256] as const) {
    it(`moves the ${size}³ clipmaps' integer origins with the space: nothing enters but where a period doesn't divide it`, () => {
      const { s, table } = settled([700, 1, -300], size);
      const row = table.add(at(690, 1, -300), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
      s.plan([700, 1, -300], false, table);
      while (s.stats.bricksPending > 0) s.plan([700, 1, -300], false, table);
      const before = s.clipmaps.map((c) => Array.from(c.origin));
      // The camera stays where it is in the world; the origin moves to (1,024, 0, 0): render space moves by -1,024 in x.
      table.rebase(1024, 0, 0);
      s.rebase(1024, 0, 0);
      expect(s.plan([700 - 1024, 1, -300], false, table)).toBe(true); // clipmap 3: 409.6 m, 2.5 periods: a cut
      expect(Array.from(s.clipmapBricks)).toEqual([0, 0, 0, s.clipmapBricks[3]!]);
      expect(s.clipmapBricks[3]).toBeGreaterThan(0);
      for (let k = 0; k < 3; k++) expect(Array.from(s.clipmaps[k]!.origin)).toEqual([before[k]![0]! - 1024 / s.voxels[k]!, before[k]![1], before[k]![2]]);
      expect(s.clipmaps.slice(0, 3).map(validEmpty)).toEqual([false, false, false]);
      // The instance didn't move: it is still, its row is where the space put it.
      expect(table.isMoving(row)).toBe(false);
      const box = [0, 0, 0, 0, 0, 0];
      table.worldBox(row, box);
      expect(box[0]).toBeCloseTo(690 - 1024 - 0.5, 4);
    });
  }

  it("keeps clipmap 3 too when the move is two periods (2,048 m)", () => {
    const { s, table } = settled([10, 1, 10], 128);
    s.rebase(-2048, 0, 2048);
    expect(s.plan([10 + 2048, 1, 10 - 2048], false, table)).toBe(false);
    expect(s.stats.bricksPending).toBe(0);
  });
});
