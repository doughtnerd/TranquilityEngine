import { describe, expect, it } from "vitest";
import { DBUFFER_LAYOUT, DBUFFER_NEUTRAL_TEXEL, DBUFFER_PACK_FORMAT, DBUFFER_PACK_WORDS, DECAL_AFFECTS_ALL } from "./decals";
import { GEOMETRY_FLAG_PLANAR_RECEIVER, GEOMETRY_FLAG_RECEIVES_DECALS, GEOMETRY_FLAG_RULES, geometryFlags } from "./geometryFlags";

/** A packed word's four bytes, lowest first, as 0–1. */
const bytes = (word: number): number[] => [0, 8, 16, 24].map((shift) => ((word >>> shift) & 0xff) / 255);

describe("the DBuffer's layout (ADR 0785 §6.2)", () => {
  it("has HDRP's three planes plus the tint plane, in attachment order, with the record's formats", () => {
    expect(DBUFFER_LAYOUT.map((t) => [t.name, t.format])).toEqual([
      ["db0", "rgba8unorm-srgb"],
      ["db1", "rgba8unorm"],
      ["db2", "rgba8unorm"],
      ["db3", "rgba8unorm"],
    ]);
  });

  it("clears to 'no decal': nothing added and every weight 1, the tint white", () => {
    expect(DBUFFER_LAYOUT.map((t) => t.clear)).toEqual([
      [0, 0, 0, 1],
      [0, 0, 0, 1],
      [0, 0, 0, 1],
      [1, 1, 1, 1],
    ]);
  });

  it("composes premultiplied planes in draw order, and multiplies the tint", () => {
    for (const t of DBUFFER_LAYOUT.slice(0, 3)) {
      expect(t.colorBlend).toEqual(["one", "oneMinusSrcAlpha"]);
      expect(t.alphaBlend).toEqual(["zero", "oneMinusSrcAlpha"]);
    }
    expect(DBUFFER_LAYOUT[3]!.colorBlend).toEqual(["dst", "zero"]);
  });

  it("a decal affects every channel unless its look says", () => {
    expect(DECAL_AFFECTS_ALL).toEqual({ albedo: true, normal: true, mask: true });
  });
});

describe("the packed DBuffer texel (ADR 0785 §6.4)", () => {
  it("is one rgba32uint texel of four words", () => {
    expect(DBUFFER_PACK_FORMAT).toBe("rgba32uint");
    expect(Object.values(DBUFFER_PACK_WORDS).sort()).toEqual([0, 1, 2, 3]);
  });

  it("is neutral without decals: weights 1, tint white, nothing added", () => {
    const t = DBUFFER_NEUTRAL_TEXEL;
    expect(bytes(t[DBUFFER_PACK_WORDS.albedo])).toEqual([0, 0, 0, 1]);
    expect(bytes(t[DBUFFER_PACK_WORDS.tintNormalWeight])).toEqual([1, 1, 1, 1]);
    expect(bytes(t[DBUFFER_PACK_WORDS.mask])).toEqual([0, 0, 0, 1]);
    for (const w of t) expect(Number.isInteger(w) && w >= 0 && w <= 0xffffffff).toBe(true);
  });
});

describe("the geometry pass's flag bits (ADR 0785 §6.6)", () => {
  it("are separate bits a half float holds exactly", () => {
    expect(GEOMETRY_FLAG_RECEIVES_DECALS & GEOMETRY_FLAG_PLANAR_RECEIVER).toBe(0);
    expect([geometryFlags(false, false), geometryFlags(true, false), geometryFlags(false, true), geometryFlags(true, true)]).toEqual([0, 1, 2, 3]);
  });

  it("are read back by the planar test from the alpha, rounded (ADR 0785 §1.4, T24)", () => {
    const planar = GEOMETRY_FLAG_RULES.js().fn("mycoPlanarReceiverPixel") as unknown as (flags: number) => boolean;
    expect([0, 1, 2, 3].map((f) => planar(f))).toEqual([false, false, true, true]);
    expect(planar(1.96)).toBe(true); // a blended read near 2
    expect(planar(2.6)).toBe(true); // rounds to 3
    expect(planar(0.4)).toBe(false);
    expect(planar(-1)).toBe(false); // a cleared target
    for (const dialect of ["wgsl", "glsl"] as const) expect(GEOMETRY_FLAG_RULES.text(dialect)).toContain("mycoPlanarReceiverPixel");
  });
});
