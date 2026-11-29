import { describe, expect, it } from "vitest";
import { ByteIn, ByteOut, ByteReadError, utf8Prefix, utf8PrefixString } from "./byteCursor";

describe("byte cursors", () => {
  it("read back what was written, growing past the first buffer", () => {
    const o = new ByteOut(4);
    o.u8(255); o.u16(65535); o.u32(0xffffffff); o.i32(-7); o.f64(Math.PI); o.raw(new Uint8Array([1, 2, 3])); o.text("héllo", 64);
    const i = new ByteIn(o.done());
    expect([i.u8(), i.u16(), i.u32(), i.i32(), i.f64()]).toEqual([255, 65535, 0xffffffff, -7, Math.PI]);
    expect([...i.raw(3)]).toEqual([1, 2, 3]);
    expect(i.text(64)).toBe("héllo");
    expect(i.left).toBe(0);
  });

  it("cut strings on a code-point boundary", () => {
    expect(new TextDecoder().decode(utf8Prefix("aé", 2))).toBe("a"); // é is 2 bytes: never half of it
    expect(utf8Prefix("abc", 3).byteLength).toBe(3);
    const o = new ByteOut();
    o.text("😀😀", 6);
    expect(new ByteIn(o.done()).text(6)).toBe("😀");
  });

  it("cut strings as strings: the same prefix, and the string itself when it fits", () => {
    expect(utf8PrefixString("aé", 2)).toBe("a");
    expect(utf8PrefixString("😀😀", 7)).toBe("😀");
    expect(utf8PrefixString("é".repeat(200), 256)).toBe("é".repeat(128));
    const lone = "a\ud800"; // a lone surrogate encodes as U+FFFD, but a string that fits is handed back unchanged
    expect(utf8PrefixString(lone, 8)).toBe(lone);
  });

  it("refuse reads past the end, strings over the cap and bytes that aren't UTF-8", () => {
    expect(() => new ByteIn(new Uint8Array(3)).u32()).toThrow(ByteReadError);
    const long = new ByteOut();
    long.text("abcdef", 64);
    expect(() => new ByteIn(long.done()).text(4)).toThrow("a string of 6 bytes");
    expect(() => new ByteIn(new Uint8Array([1, 0, 0xff])).text(8)).toThrow("a string isn't UTF-8");
  });
});
