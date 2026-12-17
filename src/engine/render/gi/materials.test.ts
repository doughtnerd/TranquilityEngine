// ADR 0784 §4 (T24): GI's material rows. A row is written only when a value changes (a flickering sign costs one row),
// its flags say whether it emits, rows start white and opaque, and the table grows to the row asked for.
import { describe, expect, it } from "vitest";
import { GI_MATERIAL, GI_MATERIAL_FLAGS } from "./layout";
import { GiMaterialTable } from "./materials";

const rowOf = (t: GiMaterialTable, row: number) => Array.from(t.f32.subarray(row * GI_MATERIAL.WORDS, row * GI_MATERIAL.WORDS + 7));
const changes = (t: GiMaterialTable) => Array.from(t.changed.subarray(0, t.changedCount)).sort((a, b) => a - b);

describe("GI material rows (ADR 0784 §4, T24)", () => {
  it("starts every row white, opaque and dark, each changed once", () => {
    const t = new GiMaterialTable(4);
    expect(t.capacity).toBe(4);
    expect(changes(t)).toEqual([0, 1, 2, 3]);
    expect(rowOf(t, 2)).toEqual([1, 1, 1, 1, 0, 0, 0]);
    t.takeChanges();
    expect(t.changedCount).toBe(0);
  });

  it("writes a row and its emissive flag, and marks it changed once however often it is set", () => {
    const t = new GiMaterialTable(4);
    t.takeChanges();
    expect(t.set(1, [0.5, 0.25, 0], 0.75, [0, 2, 0])).toBe(true);
    expect(t.set(1, [0.5, 0.25, 0], 0.75, [0, 3, 0])).toBe(true);
    expect(changes(t)).toEqual([1]);
    expect(rowOf(t, 1)).toEqual([0.5, 0.25, 0, 0.75, 0, 3, 0]);
    expect(t.u32[GI_MATERIAL.WORDS + GI_MATERIAL.FLAGS]).toBe(GI_MATERIAL_FLAGS.EMISSIVE);
    t.set(1, [0.5, 0.25, 0], 0.75, [0, 0, 0]);
    expect(t.u32[GI_MATERIAL.WORDS + GI_MATERIAL.FLAGS]).toBe(0);
  });

  it("changes nothing when the values are the same: a steady frame uploads no row", () => {
    const t = new GiMaterialTable(4);
    t.set(2, [0.1, 0.2, 0.3], 1, [0, 0, 0]);
    t.takeChanges();
    expect(t.set(2, [0.1, 0.2, 0.3], 1, [0, 0, 0])).toBe(false);
    expect(t.changedCount).toBe(0);
  });

  it("clamps colours to zero and opacity to 0..1, and resets a row to the default", () => {
    const t = new GiMaterialTable(2);
    t.set(0, [-1, 2, 0.5], 3, [-4, 0, 1]);
    expect(rowOf(t, 0)).toEqual([0, 2, 0.5, 1, 0, 0, 1]);
    t.reset(0);
    expect(rowOf(t, 0)).toEqual([1, 1, 1, 1, 0, 0, 0]);
  });

  it("grows to the row asked for, keeping rows and pending changes, new rows changed once", () => {
    const t = new GiMaterialTable(2);
    t.takeChanges();
    t.set(1, [0.2, 0.2, 0.2], 1, [0, 0, 0]);
    t.set(5, [0.3, 0.3, 0.3], 1, [1, 1, 1]);
    expect(t.capacity).toBe(6);
    expect(rowOf(t, 1)).toEqual([0.2, 0.2, 0.2, 1, 0, 0, 0].map((v) => Math.fround(v)));
    expect(changes(t)).toEqual([1, 2, 3, 4, 5]);
  });
});
