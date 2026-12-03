// ADR 0475: one FNV-1a. Its values (the published test vectors), the UTF-16 variant persisted keys keep, and a guard
// that no other module writes FNV-1a's offset basis. ADR 0485: one SHA-256 (the same digest with or without WebCrypto)
// and one bytes <-> hex codec, with a guard that no other module digests SHA-256 itself.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToHex, contentHash, fnv1a, fnv1aHex, fnv1aUtf16, hex32, hexToBytes, sha256Hex, sha256HexSync } from "./hash";

const utf8 = (s: string) => new TextEncoder().encode(s);

describe("sha256Hex", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("matches the FIPS 180-4 test vectors, synchronously and through WebCrypto", async () => {
    const vectors: [string, string][] = [
      ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
      ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
      ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
    ];
    for (const [text, hash] of vectors) {
      expect(sha256HexSync(utf8(text))).toBe(hash);
      expect(await sha256Hex(utf8(text))).toBe(hash);
    }
  });

  it("matches Node's SHA-256 across block boundaries and non-ASCII text", () => {
    for (const text of ["x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(1000), "On est en retard.", "日本語のテキスト 🎮", "العربية"]) {
      expect(sha256HexSync(utf8(text))).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    }
  });

  it("gives the same digest where crypto.subtle is missing (a page that isn't a secure context)", async () => {
    const bytes = Uint8Array.from({ length: 3000 }, (_, i) => (i * 37) & 0xff);
    const withSubtle = await sha256Hex(bytes);
    const framed = await contentHash(["a", bytes]);
    vi.stubGlobal("crypto", { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    expect(await sha256Hex(bytes)).toBe(withSubtle);
    expect(await contentHash(["a", bytes])).toBe(framed);
  });

  it("keeps contentHash's length-prefixed value", async () => {
    expect(await contentHash(["ab", "c"])).not.toBe(await contentHash(["a", "bc"]));
    const framed = Uint8Array.of(0, 0, 0, 2, 0x61, 0x62, 0, 0, 0, 1, 0x63);
    expect(await contentHash(["ab", "c"], 64)).toBe(createHash("sha256").update(framed).digest("hex"));
  });
});

describe("bytes <-> hex", () => {
  it("round-trips, lower-case, two digits a byte", () => {
    expect(bytesToHex(Uint8Array.of(0, 15, 16, 255))).toBe("000f10ff");
    expect(bytesToHex(Uint8Array.of(1, 2).buffer)).toBe("0102");
    expect(bytesToHex([256 + 0xab])).toBe("ab");
    expect(hexToBytes("000F10ff")).toEqual(Uint8Array.of(0, 15, 16, 255));
    expect(hexToBytes("")).toEqual(new Uint8Array(0));
  });

  it("refuses what isn't hex instead of guessing", () => {
    expect(hexToBytes("zz")).toBeNull();
    expect(hexToBytes("abc")).toBeNull();
    expect(hexToBytes("0x01")).toBeNull();
    expect(hexToBytes(" 01")).toBeNull();
  });
});

describe("fnv1a", () => {
  it("matches the FNV-1a 32-bit test vectors, over strings and bytes alike", () => {
    expect(["", "a", "foobar"].map(fnv1aHex)).toEqual(["811c9dc5", "e40c292c", "bf9cf968"]);
    expect(fnv1aHex(new TextEncoder().encode("foobar"))).toBe("bf9cf968");
    expect(fnv1a("foobar")).toBe(0xbf9cf968);
  });

  it("continues from a seed as if the texts were one", () => {
    expect(fnv1a("bar", fnv1a("foo"))).toBe(fnv1a("foobar"));
    expect(fnv1aUtf16("bar", fnv1aUtf16("foo"))).toBe(fnv1aUtf16("foobar"));
  });

  it("hashes a string's UTF-8 bytes; the UTF-16 variant agrees on ASCII only", () => {
    expect(fnv1aUtf16("foobar")).toBe(fnv1a("foobar"));
    expect(fnv1aUtf16("é")).not.toBe(fnv1a("é"));
    expect(fnv1a("é")).toBe(fnv1a(Uint8Array.of(0xc3, 0xa9)));
  });

  it("pads hex to eight digits", () => {
    expect(hex32(0xabc)).toBe("00000abc");
    expect(hex32(-1)).toBe("ffffffff");
  });
});

const SRC = join(__dirname, "../..");
/**
 * The owning module; the shader graph's two-part name hash (FNV-1a and a second, different mix in one pass); and
 * navigation, frozen until its upstream merge (CLAUDE.md).
 */
const ALLOWED = new Set(["engine/core/hash.ts", "engine/render/shaderGraph/graphWalk.ts"]);
const FROZEN = ["engine/nav/", "plugins/navigation/"];

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

it("no module outside hash.ts writes its own FNV-1a (ADR 0475)", () => {
  const copies = sources(SRC)
    .map((f) => relative(SRC, f).replaceAll("\\", "/"))
    .filter((f) => !ALLOWED.has(f) && !FROZEN.some((p) => f.startsWith(p)))
    .filter((f) => /0x811c9dc5|2166136261/i.test(readFileSync(join(SRC, f), "utf8")));
  expect(copies).toEqual([]);
});

it("no module outside hash.ts digests SHA-256 itself (ADR 0485)", () => {
  const copies = sources(SRC)
    .map((f) => relative(SRC, f).replaceAll("\\", "/"))
    .filter((f) => f !== "engine/core/hash.ts" && !FROZEN.some((p) => f.startsWith(p)))
    .filter((f) => /digest\(\s*"SHA-256"|0x428a2f98/i.test(readFileSync(join(SRC, f), "utf8")));
  expect(copies).toEqual([]);
});

describe("in the audio worklet", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // The worklet's core loader imports `bytesToHex`; an AudioWorkletGlobalScope has no TextEncoder.
  it("loads and converts bytes where TextEncoder doesn't exist", async () => {
    vi.stubGlobal("TextEncoder", undefined);
    vi.resetModules();
    const hash = await import("./hash");
    expect(hash.bytesToHex(new Uint8Array([0, 171, 255]))).toBe("00abff");
  });
});
