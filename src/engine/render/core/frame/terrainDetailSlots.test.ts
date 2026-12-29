// The slots of the terrain details' instances (task D17a part 2): the host's layout against the core's
// (`render-core/src/terrain/details/layout.rs`, whose constants the WGSL chunk is compared with in
// `tests/terrain_details_wgsl.rs`), what fills a slot, and which slots of the buffer are whose.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as slots from "./terrainDetailSlots";
import { DETAIL_SLOT_WORDS, fillInstances, SlotRanges } from "./terrainDetailSlots";

describe("the details' slots (task D17a part 2; layout revision 13)", () => {
  it("has the layout's slot, which the core's WGSL names too", () => {
    // the layout's constants (`render-abi`'s `terrain_detail_slot`), as the core's layout module reads them
    const rust = readFileSync("native/render/crates/render-core/src/terrain/details/layout.rs", "utf8");
    const named = [...rust.matchAll(/pub const (DETAIL_(?:SLOT|INSTANCE)_[A-Z_]+): (?:usize|u64) =[^;]*terrain_detail_slot::([A-Z]+)/g)].map((m) => [m[1], m[2]]);
    expect(named).toEqual([
      ["DETAIL_SLOT_BYTES", "BYTES"],
      ["DETAIL_INSTANCE_RANDOM", "RANDOM"],
      ["DETAIL_INSTANCE_NOISE", "NOISE"],
      ["DETAIL_INSTANCE_ROW", "ROW"],
    ]);
    // and the numbers the WGSL holds, which a core test compares with that module
    const wgsl = readFileSync("native/render/shaders/kinds/terrain_detail_records.wgsl", "utf8");
    const host = slots as unknown as Record<string, number>;
    for (const name of ["DETAIL_SLOT_WORDS", "DETAIL_INSTANCE_RANDOM", "DETAIL_INSTANCE_NOISE", "DETAIL_INSTANCE_ROW"]) {
      const value = new RegExp(`const ${name}: u32 = (\\d+)u;`).exec(wgsl);
      expect([name, host[name]]).toEqual([name, Number(value?.[1])]);
    }
    expect([slots.DETAIL_SLOT_BYTES, DETAIL_SLOT_WORDS]).toEqual([64, 16]);
    // no head: a range is its instances
    expect(Object.keys(slots).filter((name) => name.includes("HEAD") || name === "fillHead")).toEqual([]);
  });

  it("fills an instance with its matrix, its two values and its row", () => {
    const floats = new Float32Array(4 * DETAIL_SLOT_WORDS).fill(9), words = new Uint32Array(floats.buffer);
    // two instances, the second of which is written (from instance 1) into slot 2, of row 37 of table 30
    const matrices = new Float32Array(32), params = new Float32Array(8);
    for (let i = 0; i < 32; i++) matrices[i] = 100 + i;
    params.set([0.125, 0.25, 7, 7, 0.375, 0.625, 7, 7]);
    fillInstances(floats, words, 2, matrices, params, 1, 1, 37);
    const at = 2 * DETAIL_SLOT_WORDS;
    const want = [...matrices.subarray(16, 32)];
    want[3] = 0.375; // the thinning random
    want[7] = 0.625; // the colour noise
    for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14]) expect([k, floats[at + k]]).toEqual([k, want[k]]);
    expect([words[at + 11], words[at + 15]]).toEqual([37, 0]);
    // nothing else was touched
    expect(floats[0]).toBe(9);
    expect(floats[DETAIL_SLOT_WORDS]).toBe(9);
    expect(floats[3 * DETAIL_SLOT_WORDS]).toBe(9);
  });

  it("hands out runs first-fit, never slot 0, and joins what is given back", () => {
    const r = new SlotRanges(16);
    const a = r.alloc(4), b = r.alloc(4), c = r.alloc(4);
    expect([a, b, c, r.used]).toEqual([1, 5, 9, 12]);
    expect(r.alloc(4)).toBe(0); // three slots are left
    expect(r.alloc(3)).toBe(13);
    r.free(b, 4);
    expect(r.alloc(5)).toBe(0); // the free slots are not next to each other
    r.free(a, 4);
    expect(r.alloc(8)).toBe(1); // joined with the run after it
    r.free(1, 8);
    r.free(c, 4);
    r.free(13, 3);
    expect(r.used).toBe(0);
    expect(r.alloc(15)).toBe(1);
    expect(r.alloc(1)).toBe(0);
  });

  it("keeps every run where it was when the buffer grows", () => {
    const r = new SlotRanges(8);
    expect(r.alloc(7)).toBe(1);
    expect(r.alloc(4)).toBe(0);
    r.grow(16);
    expect([r.slots, r.used]).toEqual([16, 7]);
    expect(r.alloc(8)).toBe(8);
    r.free(1, 7);
    r.grow(8); // never fewer
    expect(r.slots).toBe(16);
    expect(r.alloc(7)).toBe(1);
    // a buffer whose last slots are free grows that run
    const tail = new SlotRanges(8);
    expect(tail.alloc(3)).toBe(1);
    tail.grow(12);
    expect(tail.alloc(8)).toBe(4);
  });
});
