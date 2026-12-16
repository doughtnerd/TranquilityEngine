// ADR 0784 §2: the mesh-field atlas: shelf placement, streaming by instance, budget pressure (farthest to the mip,
// then out, with counters), repacking, and the FIELD_ENTRY rows.
import { describe, expect, it } from "vitest";
import type { MeshField } from "../../models/distanceField/format";
import { MeshFieldAtlas, Residency, UPLOAD_LEVEL0, UPLOAD_MIP } from "./atlas";
import { ATLAS_PAGE_SIZE, FIELD_ENTRY, FIELD_ENTRY_FLAGS, NONE } from "./layout";

/** A field of `d`³ voxels (bytes left zero; the atlas only places them). */
function field(d: number, e = d, f = d): MeshField {
  const mip = [Math.ceil(d / 2), Math.ceil(e / 2), Math.ceil(f / 2)] as const;
  return { dims: [d, e, f], mipDims: mip, min: [-1, -2, -3], voxel: 0.1, flags: 0, triangles: 12, voxels: new Uint8Array(d * e * f), mip: new Uint8Array(mip[0] * mip[1] * mip[2]) };
}

const bytes = (d: number) => d ** 3 + Math.ceil(d / 2) ** 3;

/** The boxes resident in `atlas` as [page, x, y, z, w, h, d] for each level of each slot. */
function boxes(atlas: MeshFieldAtlas, slots: number[]): number[][] {
  const out: number[][] = [];
  for (const s of slots) {
    const at = s * FIELD_ENTRY.WORDS, U = atlas.entriesU32, f = atlas.field(s)!;
    if (U[at + FIELD_ENTRY.PAGE] !== NONE) out.push([U[at + FIELD_ENTRY.PAGE]!, U[at + FIELD_ENTRY.TEXEL]!, U[at + FIELD_ENTRY.TEXEL + 1]!, U[at + FIELD_ENTRY.TEXEL + 2]!, ...f.dims]);
    if (U[at + FIELD_ENTRY.MIP_PAGE] !== NONE) out.push([U[at + FIELD_ENTRY.MIP_PAGE]!, U[at + FIELD_ENTRY.MIP_TEXEL]!, U[at + FIELD_ENTRY.MIP_TEXEL + 1]!, U[at + FIELD_ENTRY.MIP_TEXEL + 2]!, ...f.mipDims]);
  }
  return out;
}

/** True when no two boxes overlap and every box is inside its page. */
function disjoint(list: number[][]): boolean {
  for (const b of list) if (b[1]! + b[4]! > ATLAS_PAGE_SIZE || b[2]! + b[5]! > ATLAS_PAGE_SIZE || b[3]! + b[6]! > ATLAS_PAGE_SIZE) return false;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!, b = list[j]!;
      if (a[0] !== b[0]) continue;
      if ([1, 2, 3].every((k) => a[k]! < b[k]! + b[k + 3]! && b[k]! < a[k]! + a[k + 3]!)) return false;
    }
  }
  return true;
}

describe("streaming", () => {
  it("makes a mesh resident with its first instance and drops it after its last", () => {
    const atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: 1e9 });
    const s = atlas.register(field(40));
    atlas.update();
    expect(atlas.residencyOf(s)).toBe(Residency.OUT);
    atlas.retain(s);
    atlas.retain(s);
    atlas.update();
    expect(atlas.residencyOf(s)).toBe(Residency.FULL);
    expect(atlas.bytes).toBe(bytes(40));
    expect(Array.from(atlas.uploads.subarray(0, atlas.uploadCount * 2))).toEqual([s, UPLOAD_LEVEL0, s, UPLOAD_MIP]);
    atlas.takeChanges();
    atlas.release(s);
    atlas.update();
    expect(atlas.residencyOf(s)).toBe(Residency.FULL);
    expect(atlas.uploadCount).toBe(0);
    atlas.release(s);
    atlas.update();
    expect(atlas.residencyOf(s)).toBe(Residency.OUT);
    expect(atlas.bytes).toBe(0);
  });

  it("writes each slot's FIELD_ENTRY row and lists it dirty once", () => {
    const atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: 1e9 });
    const s = atlas.register(field(20, 10, 30));
    atlas.retain(s);
    atlas.update();
    const at = s * FIELD_ENTRY.WORDS;
    expect(Array.from(atlas.entriesF32.subarray(at + FIELD_ENTRY.LOCAL_MIN, at + FIELD_ENTRY.LOCAL_MIN + 3))).toEqual([-1, -2, -3]);
    expect(atlas.entriesF32[at + FIELD_ENTRY.VOXEL]).toBeCloseTo(0.1);
    expect(Array.from(atlas.entriesU32.subarray(at + FIELD_ENTRY.DIMS, at + FIELD_ENTRY.DIMS + 3))).toEqual([20, 10, 30]);
    expect(atlas.entriesU32[at + FIELD_ENTRY.FLAGS]).toBe(FIELD_ENTRY_FLAGS.RESIDENT);
    expect(Array.from(atlas.dirtyRows.subarray(0, atlas.dirtyCount))).toEqual([s]);
  });
});

describe("placement", () => {
  it("never overlaps boxes, and reuses room that is freed", () => {
    const atlas = new MeshFieldAtlas({ pages: 2, budgetBytes: 1e12 });
    const sizes = [64, 17, 128, 33, 5, 90, 64, 64, 12, 128, 40, 77];
    const slots = sizes.map((d) => atlas.register(field(d, (d * 3) % 61 + 4, d)));
    for (const s of slots) atlas.retain(s);
    atlas.update();
    expect(slots.every((s) => atlas.residencyOf(s) === Residency.FULL)).toBe(true);
    expect(disjoint(boxes(atlas, slots))).toBe(true);
    for (const s of slots.slice(0, 6)) atlas.release(s);
    atlas.update();
    const more = [100, 50, 70].map((d) => atlas.register(field(d)));
    for (const s of more) atlas.retain(s);
    atlas.update();
    const live = [...slots.slice(6), ...more];
    expect(live.every((s) => atlas.residencyOf(s) === Residency.FULL)).toBe(true);
    expect(disjoint(boxes(atlas, live))).toBe(true);
  });

  it("packs every page again when fragmented room can't take a box", () => {
    const atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: 1e12 });
    // Two slabs of 128 deep: tall thin boxes, then free every other one and ask for a big box.
    const thin = Array.from({ length: 8 }, () => atlas.register(field(32, 256, 128)));
    for (const s of thin) atlas.retain(s);
    atlas.update();
    expect(thin.every((s) => atlas.residencyOf(s) === Residency.FULL)).toBe(true);
    for (const s of thin.filter((_, i) => i % 2 === 0)) atlas.release(s);
    atlas.update();
    const big = atlas.register(field(128, 128, 128));
    atlas.retain(big);
    atlas.setDistance(big, 0);
    atlas.update();
    expect(atlas.repacks).toBe(1);
    expect(atlas.residencyOf(big)).toBe(Residency.FULL);
    const live = [big, ...thin.filter((_, i) => i % 2 === 1)];
    expect(disjoint(boxes(atlas, live))).toBe(true);
  });
});

describe("budget pressure", () => {
  it("drops the farthest to their mip first, then out, counting each", () => {
    const d = 64;
    const atlas = new MeshFieldAtlas({ pages: 4, budgetBytes: 3 * bytes(d) });
    const slots = [0, 1, 2, 3, 4].map(() => atlas.register(field(d)));
    slots.forEach((s, i) => {
      atlas.retain(s);
      atlas.setDistance(s, 10 * i); // slot 4 is the farthest
    });
    atlas.update();
    // 5 × 294,912 over 3 × 294,912: the two farthest at the mip (2 × 262,144 saved) still leave it over, so the
    // third farthest drops to its mip as well; the mips fit.
    expect(slots.map((s) => atlas.residencyOf(s))).toEqual([Residency.FULL, Residency.FULL, Residency.MIP, Residency.MIP, Residency.MIP]);
    expect(atlas.meshesAtMip).toBe(3);
    expect(atlas.meshesDropped).toBe(0);
    expect(atlas.bytes).toBeLessThanOrEqual(3 * bytes(d));
    // Move the farthest close: it takes level 0 and another drops.
    atlas.setDistance(slots[4]!, -1);
    atlas.update();
    expect(atlas.residencyOf(slots[4]!)).toBe(Residency.FULL);
    expect(atlas.residencyOf(slots[1]!)).toBe(Residency.MIP);
  });

  it("drops meshes out, farthest first, only once every mesh is at its mip", () => {
    const d = 64;
    const atlas = new MeshFieldAtlas({ pages: 4, budgetBytes: bytes(d) + 2 * Math.ceil(d / 2) ** 3 });
    const slots = Array.from({ length: 12 }, () => atlas.register(field(d)));
    slots.forEach((s, i) => {
      atlas.retain(s);
      atlas.setDistance(s, i);
    });
    atlas.update();
    // 12 mips are 393,216 bytes against 360,448: the farthest drops out, the rest stay at their mip.
    expect(atlas.residencyOf(slots[0]!)).toBe(Residency.MIP);
    expect(atlas.meshesAtMip).toBe(11);
    expect(atlas.meshesDropped).toBe(1);
    expect(atlas.residencyOf(slots[11]!)).toBe(Residency.OUT);
    expect(atlas.entriesU32[slots[11]! * FIELD_ENTRY.WORDS + FIELD_ENTRY.FLAGS]).toBe(0);
    expect(atlas.entriesU32[slots[1]! * FIELD_ENTRY.WORDS + FIELD_ENTRY.FLAGS]).toBe(FIELD_ENTRY_FLAGS.MIP_ONLY);
    expect(atlas.entriesU32[slots[1]! * FIELD_ENTRY.WORDS + FIELD_ENTRY.PAGE]).toBe(NONE);
  });

  it("keeps a mesh at its mip when its level 0 finds no room though the bytes allow it", () => {
    // Two 160³ boxes can't share a 256³ page (160 + 160 > 256 on every axis); their 80³ mips can.
    const atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: 1e12 });
    const slots = Array.from({ length: 3 }, () => atlas.register(field(160)));
    slots.forEach((s, i) => (atlas.retain(s), atlas.setDistance(s, i)));
    atlas.update();
    expect(slots.map((s) => atlas.residencyOf(s))).toEqual([Residency.FULL, Residency.MIP, Residency.MIP]);
    expect(atlas.meshesAtMip).toBe(2);
    expect(atlas.repacks).toBe(1);
    expect(disjoint(boxes(atlas, slots))).toBe(true);
  });
});

describe("registration", () => {
  it("reuses an unregistered slot and grows past its first capacity", () => {
    const atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: 1e9 });
    const slots = Array.from({ length: 40 }, () => atlas.register(field(4)));
    expect(new Set(slots).size).toBe(40);
    atlas.unregister(slots[7]!);
    expect(atlas.field(slots[7]!)).toBeNull();
    expect(atlas.register(field(4))).toBe(slots[7]);
  });
});
