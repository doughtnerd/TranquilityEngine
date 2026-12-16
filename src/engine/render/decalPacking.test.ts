import { describe, expect, it } from "vitest";
import { linearToSrgb } from "../core/colorSpace";
import { DBUFFER_KSL, DBUFFER_SOURCE, packDBuffer, unpackDBuffer } from "./decalPacking";
import { DBUFFER_LAYOUT, DBUFFER_NEUTRAL_TEXEL, DBUFFER_PACK_WORDS, type DBufferSample } from "./decals";
import { octEncode } from "./octahedral";

const sample = (): DBufferSample => ({ albedo: [0, 0, 0], albedoWeight: 0, tint: [0, 0, 0], normal: [0, 0, 0], normalWeight: 0, mask: [0, 0, 0], maskWeight: 0 });
const clear = (name: string): readonly number[] => DBUFFER_LAYOUT.find((t) => t.name === name)!.clear;
const pack = (db0: number[], db1: number[], db2: number[], db3: number[]): Uint32Array => {
  const out = new Uint32Array(4);
  packDBuffer(db0, db1, db2, db3, out);
  return out;
};
/** One decal over the cleared planes, as the blend leaves it: colour × α added, weight (1 − α). */
const planes = (albedo: number[], alpha0: number, normal: number[], alpha1: number, mask: number[], alpha2: number, tint: number[]) => ({
  db0: [albedo[0]! * alpha0, albedo[1]! * alpha0, albedo[2]! * alpha0, 1 - alpha0],
  db1: [(normal[0]! * 0.5 + 0.5) * alpha1, (normal[1]! * 0.5 + 0.5) * alpha1, (normal[2]! * 0.5 + 0.5) * alpha1, 1 - alpha1],
  db2: [mask[0]! * alpha2, mask[1]! * alpha2, mask[2]! * alpha2, 1 - alpha2],
  db3: [tint[0]!, tint[1]!, tint[2]!, 1],
});
const unit = (v: number[]): number[] => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return v.map((x) => x / l);
};

describe("the DBuffer's packed texel (ADR 0785 §6.4–6.5)", () => {
  it("packDBuffer of the cleared planes (DBUFFER_LAYOUT's clear values) is DBUFFER_NEUTRAL_TEXEL", () => {
    expect(Array.from(pack([...clear("db0")], [...clear("db1")], [...clear("db2")], [...clear("db3")]))).toEqual([...DBUFFER_NEUTRAL_TEXEL]);
  });

  it("the neutral texel unpacks to no change: weights 1, tint white, nothing added", () => {
    const s = unpackDBuffer(DBUFFER_NEUTRAL_TEXEL, 0, sample());
    expect(s).toEqual({ albedo: [0, 0, 0], albedoWeight: 1, tint: [1, 1, 1], normal: [expect.anything(), expect.anything(), expect.anything()], normalWeight: 1, mask: [0, 0, 0], maskWeight: 1 });
    expect(Math.hypot(...s.normal)).toBeCloseTo(0, 12);
  });

  it("unpackDBuffer inverts packDBuffer within 8 bits per channel (albedo through sRGB) and 16 bits per octahedral axis", () => {
    const n = unit([0.3, -0.5, 0.8]);
    const p = planes([0.25, 0.5, 0.75], 0.6, n, 0.5, [0.1, 0.9, 0.4], 0.8, [0.2, 0.6, 1]);
    const words = pack(p.db0, p.db1, p.db2, p.db3);
    const s = unpackDBuffer(words, 0, sample());
    // albedo: linear in, sRGB bytes, linear out: within half a byte in sRGB space
    const premul = [0.25 * 0.6, 0.5 * 0.6, 0.75 * 0.6];
    s.albedo.forEach((v, i) => expect(Math.abs(linearToSrgb(v) - linearToSrgb(premul[i]!))).toBeLessThanOrEqual(0.5 / 255 + 1e-9));
    expect(s.albedoWeight).toBeCloseTo(0.4, 2);
    expect(Math.abs(s.albedoWeight - 0.4)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    // everything else is linear bytes
    s.tint.forEach((v, i) => expect(Math.abs(v - [0.2, 0.6, 1][i]!)).toBeLessThanOrEqual(0.5 / 255 + 1e-9));
    s.mask.forEach((v, i) => expect(Math.abs(v - [0.1, 0.9, 0.4][i]! * 0.8)).toBeLessThanOrEqual(0.5 / 255 + 1e-9));
    expect(Math.abs(s.maskWeight - 0.2)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    // the normal: its direction within the octahedral grid, its length 1 − weight
    expect(Math.abs(s.normalWeight - 0.5)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    const len = Math.hypot(...s.normal);
    expect(len).toBeCloseTo(1 - s.normalWeight, 6);
    s.normal.forEach((v, i) => expect(v / len).toBeCloseTo(n[i]!, 3));
  });

  it("round-trips normals on every side of the octahedron, including the folded lower half", () => {
    for (const v of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, -1, 0], [0.5, 0.5, -0.7], [-0.6, 0.2, -0.3], [0.2, -0.9, -0.1], [-0.3, -0.3, 0.9]]) {
      const n = unit(v);
      const p = planes([0, 0, 0], 0, n, 1, [0, 0, 0], 0, [1, 1, 1]);
      const s = unpackDBuffer(pack(p.db0, p.db1, p.db2, p.db3), 0, sample());
      // weight 0: the full length, the direction as given
      expect(s.normalWeight).toBe(0);
      s.normal.forEach((x, i) => expect(x, `${v}`).toBeCloseTo(n[i]!, 3));
    }
  });

  it("stacked decals keep the blended direction (the telescoped premultiplied normal)", () => {
    // two decals blended ONE, ONE_MINUS_SRC_ALPHA: first (n₁, α₁) then (n₂, α₂)
    const n1 = unit([1, 0, 1]);
    const n2 = unit([-1, 0, 1]);
    const a1 = 0.5;
    const a2 = 0.5;
    const enc = (n: number[], a: number, dst: number[], i: number) => (n[i]! * 0.5 + 0.5) * a + dst[i]! * (1 - a);
    const first = [0, 1, 2].map((i) => enc(n1, a1, [0, 0, 0], i));
    const second = [0, 1, 2].map((i) => enc(n2, a2, first, i));
    const w = (1 - a1) * (1 - a2);
    const s = unpackDBuffer(pack([0, 0, 0, 1], [...second, w], [0, 0, 0, 1], [1, 1, 1, 1]), 0, sample());
    // Nd = Σ nᵢ αᵢ Π later (1 − αⱼ): n₁·0.25 + n₂·0.5; its direction leans to n₂ (z agrees)
    const expected = [0, 1, 2].map((i) => n1[i]! * a1 * (1 - a2) + n2[i]! * a2);
    const len = Math.hypot(...expected);
    expect(s.normal[0]! / Math.hypot(...s.normal)).toBeCloseTo(expected[0]! / len, 3);
    expect(s.normal[2]! / Math.hypot(...s.normal)).toBeCloseTo(expected[2]! / len, 3);
  });

  it("the normal's length isn't stored: Nd = direction × (1 − normal weight)", () => {
    const n = unit([0.1, 0.7, 0.4]);
    // the same direction at two weights, and a different premultiplied length at the same weight
    const a = unpackDBuffer(pack([0, 0, 0, 1], planes([0, 0, 0], 0, n, 0.25, [0, 0, 0], 0, [1, 1, 1]).db1, [0, 0, 0, 1], [1, 1, 1, 1]), 0, sample());
    const b = unpackDBuffer(pack([0, 0, 0, 1], planes([0, 0, 0], 0, n, 0.75, [0, 0, 0], 0, [1, 1, 1]).db1, [0, 0, 0, 1], [1, 1, 1, 1]), 0, sample());
    expect(Math.hypot(...a.normal)).toBeCloseTo(0.25, 2);
    expect(Math.hypot(...b.normal)).toBeCloseTo(0.75, 2);
    // word 2 holds the direction only: the same for both
    const wa = pack([0, 0, 0, 1], planes([0, 0, 0], 0, n, 0.25, [0, 0, 0], 0, [1, 1, 1]).db1, [0, 0, 0, 1], [1, 1, 1, 1]);
    const wb = pack([0, 0, 0, 1], planes([0, 0, 0], 0, n, 0.75, [0, 0, 0], 0, [1, 1, 1]).db1, [0, 0, 0, 1], [1, 1, 1, 1]);
    expect(wa[DBUFFER_PACK_WORDS.normal]).toBe(wb[DBUFFER_PACK_WORDS.normal]);
    expect(wa[DBUFFER_PACK_WORDS.tintNormalWeight]).not.toBe(wb[DBUFFER_PACK_WORDS.tintNormalWeight]);
  });

  it("words follow DBUFFER_PACK_WORDS, bytes lowest first", () => {
    const words = pack([1, 1, 1, 0.5], [0, 0, 0, 0.2], [0.2, 0.4, 0.6, 0.8], [0.4, 0.6, 0.8, 1]);
    const byte = (v: number) => Math.round(v * 255);
    // albedo: 1 linear is 255 in sRGB; the weight byte on top
    expect(words[DBUFFER_PACK_WORDS.albedo]).toBe(((byte(0.5) << 24) | 0xffffff) >>> 0);
    // tint rgb, then the normal weight
    expect(words[DBUFFER_PACK_WORDS.tintNormalWeight]).toBe(((byte(0.2) << 24) | (byte(0.8) << 16) | (byte(0.6) << 8) | byte(0.4)) >>> 0);
    expect(words[DBUFFER_PACK_WORDS.mask]).toBe(((byte(0.8) << 24) | (byte(0.6) << 16) | (byte(0.4) << 8) | byte(0.2)) >>> 0);
    // the normal: octahedral x in the low 16 bits, y in the high 16, of oct × 0.5 + 0.5
    const n = unit([0.6, -0.2, 0.5]);
    const p = planes([0, 0, 0], 0, n, 1, [0, 0, 0], 0, [1, 1, 1]);
    const w = pack(p.db0, p.db1, p.db2, p.db3);
    const oct = [0, 0];
    octEncode(n[0]!, n[1]!, n[2]!, oct);
    const x = Math.round((oct[0]! * 0.5 + 0.5) * 65535);
    const y = Math.round((oct[1]! * 0.5 + 0.5) * 65535);
    expect(w[DBUFFER_PACK_WORDS.normal]).toBe(((y << 16) | x) >>> 0);
    expect(w[DBUFFER_PACK_WORDS.normal]! >>> 31).toBe(y >>> 15); // unsigned: the top bit isn't a sign
  });

  it("values are held to 0–1 and the texel can be written at an offset into a longer array", () => {
    const out = new Uint32Array(8).fill(7);
    packDBuffer([2, -1, 0.5, 5], [0, 0, 0, 1], [0, 0, 0, 1], [1, 1, 1, 1], out, 4);
    expect(Array.from(out.subarray(0, 4))).toEqual([7, 7, 7, 7]);
    const s = unpackDBuffer(out, 4, sample());
    expect(s.albedo[0]).toBeCloseTo(1, 9);
    expect(s.albedo[1]).toBe(0);
    expect(s.albedoWeight).toBe(1);
  });

  it("unpack allocates nothing: it writes the caller's DBufferSample and returns it", () => {
    const out = sample();
    const arrays = [out.albedo, out.tint, out.normal, out.mask];
    const r = unpackDBuffer(DBUFFER_NEUTRAL_TEXEL, 0, out);
    expect(r).toBe(out);
    expect([r.albedo, r.tint, r.normal, r.mask]).toEqual(arrays);
    arrays.forEach((a, i) => expect([r.albedo, r.tint, r.normal, r.mask][i]).toBe(a));
  });

  describe("the KSL twins (DBUFFER_KSL) match these mirrors through shaderSource's JS evaluation", () => {
    const js = DBUFFER_SOURCE.js();
    const kPack = js.fn(DBUFFER_KSL.pack);
    const kAlbedo = js.fn(DBUFFER_KSL.albedo);
    const kTint = js.fn(DBUFFER_KSL.tint);
    const kNormal = js.fn(DBUFFER_KSL.normal);
    const kMask = js.fn(DBUFFER_KSL.mask);
    const packK = (db0: number[], db1: number[], db2: number[], db3: number[]): number[] => [0, 1, 2, 3].map((w) => (kPack(db0, db1, db2, db3, w) as number) >>> 0);

    const cases = [
      { name: "cleared", db0: [0, 0, 0, 1], db1: [0, 0, 0, 1], db2: [0, 0, 0, 1], db3: [1, 1, 1, 1] },
      { name: "one decal", ...planes([0.25, 0.5, 0.75], 0.6, unit([0.3, -0.5, 0.8]), 0.5, [0.1, 0.9, 0.4], 0.8, [0.2, 0.6, 1]) },
      { name: "folded normal", ...planes([1, 0.1, 0.02], 1, unit([-0.4, 0.5, -0.76]), 0.9, [0, 0, 1], 0.3, [1, 0.5, 0.25]) },
      { name: "straight down", ...planes([0.5, 0.5, 0.5], 0.5, [0, 0, -1], 1, [0.5, 0.5, 0.5], 0.5, [0.9, 0.9, 0.9]) },
    ];

    for (const c of cases) {
      it(`${c.name}: pack gives the same four words, and unpack the same values`, () => {
        const mirror = pack(c.db0, c.db1, c.db2, c.db3);
        const k = packK(c.db0, c.db1, c.db2, c.db3);
        expect(k).toEqual(Array.from(mirror));
        const s = unpackDBuffer(mirror, 0, sample());
        const a = kAlbedo(k[0]!) as number[];
        s.albedo.forEach((v, i) => expect(a[i]).toBeCloseTo(v, 9));
        expect(a[3]).toBeCloseTo(s.albedoWeight, 9);
        (kTint(k[1]!) as number[]).forEach((v, i) => expect(v).toBeCloseTo(s.tint[i]!, 9));
        const nr = kNormal(k[1]!, k[2]!) as number[];
        s.normal.forEach((v, i) => expect(nr[i]).toBeCloseTo(v, 9));
        expect(nr[3]).toBeCloseTo(s.normalWeight, 9);
        const m = kMask(k[3]!) as number[];
        s.mask.forEach((v, i) => expect(m[i]).toBeCloseTo(v, 9));
        expect(m[3]).toBeCloseTo(s.maskWeight, 9);
      });
    }

    it("the cleared planes pack to the neutral texel in KSL too", () => {
      expect(packK([0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [1, 1, 1, 1])).toEqual([...DBUFFER_NEUTRAL_TEXEL]);
    });

    it("the text translates to both languages, reading uints with no texture of its own", () => {
      for (const language of ["wgsl", "glsl"] as const) {
        const t = DBUFFER_SOURCE.text(language);
        for (const name of Object.values(DBUFFER_KSL)) expect(t).toContain(name);
        expect(t).not.toMatch(/\bKU\b|\bKV4\b/);
      }
    });
  });
});
