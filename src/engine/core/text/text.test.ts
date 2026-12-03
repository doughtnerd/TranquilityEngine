import { describe, expect, it } from "vitest";
import { fnv1a } from "../hash";
import { bytesEqual, decodeUtf8, EncodedStrings, encodeUtf8Into, equalsUtf8, hashBytes, InternTable, utf8ByteLength } from "./index";

const SAMPLES = ["", "a", "Anne Bonny", "héllo", "€uro", "日本語", "🏴‍☠️ pirates", "a\u0000b", "mixed é 日 🎉 x"];

const encode = (s: string) => {
  const out = new Uint8Array(utf8ByteLength(s));
  encodeUtf8Into(s, out, 0, out.length);
  return out;
};

describe("UTF-8 (ADR 0680)", () => {
  it("encodes as TextEncoder does, lengths included", () => {
    for (const s of SAMPLES) {
      expect(utf8ByteLength(s), s).toBe(new TextEncoder().encode(s).length);
      expect([...encode(s)], s).toEqual([...new TextEncoder().encode(s)]);
    }
  });

  it("encodes lone surrogates as U+FFFD, as TextEncoder does", () => {
    for (const s of ["\ud800", "x\udc00y", "\ud83d"]) expect([...encode(s)]).toEqual([...new TextEncoder().encode(s)]);
  });

  it("decodes what it encodes, and what TextEncoder encodes", () => {
    for (const s of SAMPLES) {
      const bytes = new TextEncoder().encode(s);
      expect(decodeUtf8(bytes, 0, bytes.length)).toBe(s);
    }
  });

  it("decodes a range inside a larger buffer", () => {
    const buf = new Uint8Array(32).fill(0x41);
    const n = encodeUtf8Into("日本", buf, 5, 20);
    expect(n).toBe(6);
    expect(decodeUtf8(buf, 5, n)).toBe("日本");
    expect(buf[4]).toBe(0x41);
    expect(buf[11]).toBe(0x41);
  });

  it("decodes malformed bytes as U+FFFD", () => {
    expect(decodeUtf8(Uint8Array.of(0x61, 0xff, 0x62), 0, 3)).toBe("a�b");
    expect(decodeUtf8(Uint8Array.of(0xe6, 0x97), 0, 2)).toBe("�"); // cut short
    expect(decodeUtf8(Uint8Array.of(0xc0, 0x80), 0, 2)).toContain("�"); // overlong
  });

  it("decodes long strings (past one fromCharCode chunk)", () => {
    const s = "ab日".repeat(3000);
    const bytes = encode(s);
    expect(decodeUtf8(bytes, 0, bytes.length)).toBe(s);
  });

  it("cuts at the last whole character that fits, never mid-character", () => {
    const out = new Uint8Array(16);
    expect(encodeUtf8Into("ab€", out, 0, 4)).toBe(2); // € takes 3, only 2 left
    expect(encodeUtf8Into("ab€", out, 0, 5)).toBe(5);
    expect(encodeUtf8Into("🎉🎉", out, 0, 7)).toBe(4);
    expect(decodeUtf8(out, 0, 4)).toBe("🎉");
    expect(encodeUtf8Into("abc", out, 0, 0)).toBe(0);
  });

  it("compares a string with bytes without decoding", () => {
    for (const s of SAMPLES) {
      const b = encode(s);
      expect(equalsUtf8(s, b, 0, b.length), s).toBe(true);
      expect(equalsUtf8(s + "x", b, 0, b.length), s).toBe(false);
      if (b.length > 0) expect(equalsUtf8(s, b, 0, b.length - 1), s).toBe(false);
    }
    const b = encode("héllo");
    expect(equalsUtf8("hello", b, 0, b.length)).toBe(false);
    expect(equalsUtf8("hèllo", b, 0, b.length)).toBe(false);
    expect(bytesEqual(b, 0, encode("héllo"), 0, b.length)).toBe(true);
    expect(bytesEqual(b, 0, encode("hèllo"), 0, b.length)).toBe(false);
  });
});

describe("hashBytes", () => {
  it("is FNV-1a over the range, as the engine's hash module computes it", () => {
    const buf = new Uint8Array(20);
    const n = encodeUtf8Into("captain", buf, 3, 17);
    expect(hashBytes(buf, 3, n)).toBe(fnv1a("captain"));
  });
});

describe("InternTable", () => {
  it("returns one shared string for equal bytes, decoding only once", () => {
    const table = new InternTable();
    const a = encode("Red team");
    const buf = new Uint8Array(40);
    buf.set(a, 7);
    const first = table.get(a, 0, a.length);
    expect(first).toBe("Red team");
    expect(table.get(buf, 7, a.length)).toBe(first);
    expect(table.decodes).toBe(1);
    expect(table.get(a, 0, 0)).toBe("");
  });

  it("stays bounded: unique strings evict the least recently used", () => {
    const table = new InternTable({ sets: 4, ways: 2 });
    expect(table.capacity).toBe(8);
    const keep = encode("keep me");
    table.get(keep, 0, keep.length);
    for (let i = 0; i < 1000; i++) {
      const b = encode(`chat line ${i}`);
      expect(table.get(b, 0, b.length)).toBe(`chat line ${i}`);
      table.get(keep, 0, keep.length); // used every time: stays
    }
    expect(table.size).toBeLessThanOrEqual(8);
    const before = table.decodes;
    table.get(keep, 0, keep.length);
    expect(table.decodes).toBe(before);
  });

  it("tells strings apart that share a hash set", () => {
    const table = new InternTable({ sets: 1, ways: 3 });
    const names = ["a", "b", "c"].map(encode);
    const got = names.map((b) => table.get(b, 0, b.length));
    expect(got).toEqual(["a", "b", "c"]);
    expect(names.map((b) => table.get(b, 0, b.length))).toEqual(["a", "b", "c"]);
    expect(table.decodes).toBe(3);
  });
});

describe("EncodedStrings", () => {
  it("encodes once per string and stays bounded", () => {
    const cache = new EncodedStrings(2);
    const a = cache.get("Anne");
    expect([...a]).toEqual([...new TextEncoder().encode("Anne")]);
    expect(cache.get("Anne")).toBe(a);
    cache.get("b");
    cache.get("c"); // over the limit: starts again
    expect(cache.get("Anne")).not.toBe(a);
  });
});
