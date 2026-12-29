// The slots of the terrain details' instances (task D17a part 2): the host's layout against the core's
// (`render-core/src/terrain/details/layout.rs`, whose constants the WGSL chunk is compared with in
// `tests/terrain_details_wgsl.rs`), what fills a slot, and which slots of the buffer are whose.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as slots from "./terrainDetailSlots";
import { DETAIL_SLOT_WORDS, fillHead, fillInstances, SlotRanges } from "./terrainDetailSlots";

describe("the details' slots (task D17a part 2)", () => {
  it("has the core's layout, name for name", () => {
    const rust = readFileSync("native/render/crates/render-core/src/terrain/details/layout.rs", "utf8");
    const core = new Map<string, number>();
    for (const m of rust.matchAll(/pub const (DETAIL_(?:SLOT|INSTANCE|HEAD)_[A-Z_]+): usize = (\d+);/g)) core.set(m[1]!, Number(m[2]));
    expect([...core.keys()].sort()).toEqual(["DETAIL_HEAD_DENSITY", "DETAIL_HEAD_HEIGHT", "DETAIL_HEAD_ROW", "DETAIL_HEAD_WIND", "DETAIL_INSTANCE_HEAD", "DETAIL_INSTANCE_NOISE", "DETAIL_INSTANCE_RANDOM", "DETAIL_SLOT_WORDS"]);
    const host = slots as unknown as Record<string, number>;
    for (const [name, value] of core) expect([name, host[name]]).toEqual([name, value]);
    expect(slots.DETAIL_SLOT_BYTES).toBe(DETAIL_SLOT_WORDS * 4);
  });

  it("fills a head with its row, and an instance with its matrix, its two values and its head's slot", () => {
    const floats = new Float32Array(4 * DETAIL_SLOT_WORDS).fill(9), words = new Uint32Array(floats.buffer);
    fillHead(floats, words, 1, 37, 0.5, 0.75, 1.25);
    expect([...words.subarray(16, 17)]).toEqual([37]);
    expect([...floats.subarray(17, 20)]).toEqual([0.5, 0.75, 1.25]);
    expect([...words.subarray(20, 32)]).toEqual(new Array(12).fill(0));

    // two instances, the second of which is written (from instance 1) into slot 2, under the head of slot 5
    const matrices = new Float32Array(32), params = new Float32Array(8);
    for (let i = 0; i < 32; i++) matrices[i] = 100 + i;
    params.set([0.125, 0.25, 7, 7, 0.375, 0.625, 7, 7]);
    fillInstances(floats, words, 2, matrices, params, 1, 1, 5);
    const at = 2 * DETAIL_SLOT_WORDS;
    const want = [...matrices.subarray(16, 32)];
    want[3] = 0.375; // the thinning random
    want[7] = 0.625; // the colour noise
    for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14]) expect([k, floats[at + k]]).toEqual([k, want[k]]);
    expect([words[at + 11], words[at + 15]]).toEqual([5, 0]);
    // nothing else was touched
    expect(floats[0]).toBe(9);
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
