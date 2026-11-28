// ADR 0475: one FNV-1a. Its values (the published test vectors), the UTF-16 variant persisted keys keep, and a guard
// that no other module writes FNV-1a's offset basis.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { fnv1a, fnv1aHex, fnv1aUtf16, hex32 } from "./hash";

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
const ALLOWED = new Set(["engine/core/hash.ts", "engine/render/shaderGraph/compile.ts"]);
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
