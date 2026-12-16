// ADR 0783 §2 (T11): the IES atlas. Rows as Babylon's 8-bit profile texture holds them, shared by key and counted, freed
// rows reused, growth by doubling with a version, and the changed rows reported for upload.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IES_SPOT_SAMPLES, iesSpotRow, parseIes } from "./ies";
import { IesAtlas } from "./iesAtlas";

const downlight = parseIes(readFileSync(new URL("./fixtures/downlight.ies", import.meta.url), "utf8"));

describe("the IES atlas", () => {
  it("holds a profile's row quantised to 8 bits, as Babylon's texture does", () => {
    const atlas = new IesAtlas();
    const row = atlas.acquire("a.ies", downlight);
    expect(row).toBe(0);
    const exact = iesSpotRow(downlight);
    for (let i = 0; i < IES_SPOT_SAMPLES; i++) {
      const byte = Math.round(Math.min(1, Math.max(0, exact[i]!)) * 255);
      expect(atlas.data[i]).toBeCloseTo(byte / 255, 7);
    }
    expect(Math.max(...atlas.data.subarray(0, IES_SPOT_SAMPLES))).toBeCloseTo(1, 7);
  });
  it("shares a row by key, and frees it when its last user lets go; a freed row is reused", () => {
    const atlas = new IesAtlas();
    expect(atlas.acquire("a.ies", downlight)).toBe(0);
    expect(atlas.acquire("b.ies", downlight)).toBe(1);
    expect(atlas.acquire("a.ies", downlight)).toBe(0);
    atlas.release("a.ies");
    expect(atlas.acquire("c.ies", downlight)).toBe(2);
    atlas.release("a.ies");
    expect(atlas.acquire("d.ies", downlight)).toBe(0);
    atlas.release("unknown.ies");
  });
  it("reports the rows changed since the last upload", () => {
    const atlas = new IesAtlas();
    expect(atlas.dirty).toBe(false);
    atlas.acquire("a.ies", downlight);
    atlas.acquire("b.ies", downlight);
    expect([atlas.dirty, atlas.dirtyFirst, atlas.dirtyLast]).toEqual([true, 0, 1]);
    atlas.markUploaded();
    expect(atlas.dirty).toBe(false);
    atlas.acquire("a.ies", downlight);
    expect(atlas.dirty).toBe(false);
  });
  it("doubles when full, keeps its rows, counts a version and asks for a whole upload", () => {
    const atlas = new IesAtlas(2);
    atlas.acquire("a.ies", downlight);
    atlas.acquire("b.ies", downlight);
    atlas.markUploaded();
    const before = atlas.data.slice(0, 2 * IES_SPOT_SAMPLES);
    expect(atlas.acquire("c.ies", downlight)).toBe(2);
    expect(atlas.capacity).toBe(4);
    expect(atlas.version).toBe(1);
    expect(Array.from(atlas.data.subarray(0, 2 * IES_SPOT_SAMPLES))).toEqual(Array.from(before));
    expect([atlas.dirtyFirst, atlas.dirtyLast]).toEqual([0, 2]);
  });
});
