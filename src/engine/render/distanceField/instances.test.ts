// ADR 0784 §2: the instance table: rows (inverse matrix, world box, scales), change tracking, still and moving, dirty
// boxes on add, remove, teleport, start of motion and settling.
import { describe, expect, it } from "vitest";
import { FieldInstanceTable, type FieldInstanceDesc } from "./instances";
import { INSTANCE, INSTANCE_FLAGS, INSTANCE_SOURCE, NONE, STILL_FRAMES } from "./layout";

const desc = (over: Partial<FieldInstanceDesc> = {}): FieldInstanceDesc => ({
  source: (INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | 5,
  localBox: [-1, -1, -1, 1, 1, 1],
  coverage: 1,
  flags: 0,
  material: 3,
  ...over,
});

/** A column-major matrix: scale (sx, sy, sz), a rotation of `angle` about y, then translation t. */
function matrix(t: [number, number, number], s: [number, number, number] = [1, 1, 1], angle = 0): number[] {
  const c = Math.cos(angle), n = Math.sin(angle);
  return [c * s[0], 0, -n * s[0], 0, 0, s[1], 0, 0, n * s[2], 0, c * s[2], 0, t[0], t[1], t[2], 1];
}

const dirtyBoxes = (t: FieldInstanceTable) => Array.from({ length: t.dirtyBoxCount }, (_, i) => Array.from(t.dirtyBoxes.subarray(i * 6, i * 6 + 6)).map((v) => Math.round(v * 1000) / 1000));
const changed = (t: FieldInstanceTable) => Array.from(t.changed.subarray(0, t.changedCount));
const moving = (t: FieldInstanceTable) => Array.from(t.moving.subarray(0, t.movingCount)).sort();

describe("rows", () => {
  it("hold the inverse matrix, the world box and the scales", () => {
    const t = new FieldInstanceTable(4);
    const m = matrix([10, 2, -3], [2, 3, 0.5], Math.PI / 6);
    const row = t.add(m, desc());
    const at = row * INSTANCE.WORDS;
    // A world point maps back to the local point it came from.
    const local = [0.3, -0.7, 0.9];
    const world = [0, 1, 2].map((r) => m[r]! * local[0]! + m[4 + r]! * local[1]! + m[8 + r]! * local[2]! + m[12 + r]!);
    for (let r = 0; r < 3; r++) {
      const w = at + INSTANCE.WORLD_TO_LOCAL + r * 4;
      expect(t.f32[w]! * world[0]! + t.f32[w + 1]! * world[1]! + t.f32[w + 2]! * world[2]! + t.f32[w + 3]!).toBeCloseTo(local[r]!, 4);
    }
    expect(t.f32[at + INSTANCE.SCALE_MIN]).toBeCloseTo(0.5);
    expect(t.f32[at + INSTANCE.SCALE_MAX]).toBeCloseTo(3);
    // Every corner of the local box is inside the world box.
    for (let k = 0; k < 8; k++) {
      const p = [k & 1 ? 1 : -1, k & 2 ? 1 : -1, k & 4 ? 1 : -1];
      for (let r = 0; r < 3; r++) {
        const w = m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!;
        expect(w).toBeGreaterThanOrEqual(t.f32[at + INSTANCE.BOX_MIN + r]! - 1e-4);
        expect(w).toBeLessThanOrEqual(t.f32[at + INSTANCE.BOX_MAX + r]! + 1e-4);
      }
    }
    expect(t.u32[at + INSTANCE.SOURCE]).toBe(desc().source);
    expect(t.u32[at + INSTANCE.MATERIAL]).toBe(3);
    expect(t.f32[at + INSTANCE.COVERAGE]).toBe(1);
  });

  it("grow past their first capacity and reuse a removed row, which reads as nothing", () => {
    const t = new FieldInstanceTable(2);
    const rows = [0, 1, 2, 3, 4].map((i) => t.add(matrix([i, 0, 0]), desc()));
    expect(t.capacity).toBeGreaterThanOrEqual(5);
    expect(t.f32[rows[4]! * INSTANCE.WORDS + INSTANCE.BOX_MIN]).toBeCloseTo(3);
    t.remove(rows[1]!);
    expect(t.u32[rows[1]! * INSTANCE.WORDS + INSTANCE.SOURCE]).toBe(INSTANCE_SOURCE.NONE);
    expect(t.u32[rows[1]! * INSTANCE.WORDS + INSTANCE.MATERIAL]).toBe(NONE);
    expect(t.add(matrix([9, 0, 0]), desc())).toBe(rows[1]);
    expect(t.count).toBe(5);
  });
});

describe("change tracking", () => {
  it("lists each changed row once until taken", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    const b = t.add(matrix([5, 0, 0]), desc());
    t.setMatrix(a, matrix([0, 1, 0]));
    t.setMatrix(a, matrix([0, 2, 0]));
    expect(changed(t)).toEqual([a, b]);
    t.takeChanges();
    expect(changed(t)).toEqual([]);
    expect(t.dirtyBoxCount).toBe(0);
    t.setMatrix(b, matrix([5, 0, 0])); // unchanged: nothing
    expect(changed(t)).toEqual([]);
  });

  it("dirties the box of a still instance added or removed", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([10, 0, 0]), desc());
    expect(dirtyBoxes(t)).toEqual([[9, -1, -1, 11, 1, 1]]);
    t.takeChanges();
    t.remove(a);
    expect(dirtyBoxes(t)).toEqual([[9, -1, -1, 11, 1, 1]]);
    expect(changed(t)).toEqual([a]);
  });

  it("dirties the old and new box of a teleported still instance, which stays still", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    t.takeChanges();
    t.setMatrix(a, matrix([20, 0, 0]), true);
    expect(dirtyBoxes(t)).toEqual([[-1, -1, -1, 1, 1, 1], [19, -1, -1, 21, 1, 1]]);
    expect(t.isMoving(a)).toBe(false);
    expect(moving(t)).toEqual([]);
  });
});

describe("still and moving", () => {
  it("moves on a matrix change: its old box dirty once, then nothing while it moves", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    t.endFrame();
    t.takeChanges();
    t.setMatrix(a, matrix([0.1, 0, 0]));
    expect(t.isMoving(a)).toBe(true);
    expect(moving(t)).toEqual([a]);
    expect(t.u32[a * INSTANCE.WORDS + INSTANCE.FLAGS]! & INSTANCE_FLAGS.MOVING).toBe(INSTANCE_FLAGS.MOVING);
    expect(dirtyBoxes(t)).toEqual([[-1, -1, -1, 1, 1, 1]]);
    t.endFrame();
    t.takeChanges();
    t.setMatrix(a, matrix([0.2, 0, 0]));
    expect(dirtyBoxes(t)).toEqual([]);
    expect(changed(t)).toEqual([a]);
  });

  it(`settles after ${STILL_FRAMES} unchanged frames, dirtying the box it settled in`, () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    t.endFrame();
    t.setMatrix(a, matrix([3, 0, 0]));
    t.endFrame(); // the frame it moved
    t.takeChanges();
    for (let f = 1; f < STILL_FRAMES; f++) {
      t.endFrame();
      expect(t.isMoving(a)).toBe(true);
    }
    expect(dirtyBoxes(t)).toEqual([]);
    t.endFrame(); // the STILL_FRAMES-th unchanged frame
    expect(t.isMoving(a)).toBe(false);
    expect(moving(t)).toEqual([]);
    expect(t.u32[a * INSTANCE.WORDS + INSTANCE.FLAGS]! & INSTANCE_FLAGS.MOVING).toBe(0);
    expect(dirtyBoxes(t)).toEqual([[2, -1, -1, 4, 1, 1]]);
    expect(changed(t)).toEqual([a]);
  });

  it("keeps moving while it keeps changing", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    for (let f = 0; f < STILL_FRAMES * 3; f++) {
      if (f % (STILL_FRAMES - 1) === 0) t.setMatrix(a, matrix([f, 0, 0]));
      t.endFrame();
    }
    expect(t.isMoving(a)).toBe(true);
  });

  it("dirties nothing when a moving instance is removed or teleported", () => {
    const t = new FieldInstanceTable();
    const a = t.add(matrix([0, 0, 0]), desc());
    const b = t.add(matrix([5, 0, 0]), desc());
    t.setMatrix(a, matrix([1, 0, 0]));
    t.setMatrix(b, matrix([6, 0, 0]));
    t.takeChanges();
    t.setMatrix(a, matrix([50, 0, 0]), true);
    t.remove(b);
    expect(dirtyBoxes(t)).toEqual([]);
    expect(moving(t)).toEqual([a]);
  });

  it("keeps the moving list right as instances join and leave in any order", () => {
    const t = new FieldInstanceTable();
    const rows = [0, 1, 2, 3].map((i) => t.add(matrix([i * 10, 0, 0]), desc()));
    for (const r of rows) t.setMatrix(r, matrix([r * 10 + 1, 0, 0]));
    t.remove(rows[1]!);
    expect(moving(t)).toEqual([rows[0], rows[2], rows[3]].sort());
    t.remove(rows[0]!);
    t.remove(rows[3]!);
    expect(moving(t)).toEqual([rows[2]]);
  });

  it("allocates nothing per frame once sized", () => {
    const t = new FieldInstanceTable(8);
    const rows = [0, 1, 2, 3].map((i) => t.add(matrix([i * 10, 0, 0]), desc()));
    const arrays = [t.f32, t.u32, t.changed, t.moving, t.dirtyBoxes];
    for (let f = 0; f < 100; f++) {
      for (const r of rows) t.setMatrix(r, matrix([r * 10 + (f % 7), 0, 0]));
      t.endFrame();
      t.takeChanges();
    }
    expect([t.f32, t.u32, t.changed, t.moving, t.dirtyBoxes]).toEqual(arrays);
    for (let k = 0; k < 5; k++) expect([t.f32, t.u32, t.changed, t.moving, t.dirtyBoxes][k]).toBe(arrays[k]);
  });
});
