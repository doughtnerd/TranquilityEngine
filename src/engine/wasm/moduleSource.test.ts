// ADR 0610: where a committed wasm module comes from: its URL in a browser, its bytes from disk in Node.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { wasmModuleSource } from "./moduleSource";

describe("wasmModuleSource", () => {
  it("reads a file: URL from disk", async () => {
    const url = new URL("../tween/wasm/myco_tween_bg.wasm", import.meta.url);
    const source = await wasmModuleSource(url);
    expect(source).toBeInstanceOf(Uint8Array);
    expect(new Uint8Array(source as Uint8Array)).toEqual(new Uint8Array(readFileSync(url)));
    expect(WebAssembly.validate(source as Uint8Array<ArrayBuffer>)).toBe(true);
  });

  it("leaves any other URL to the glue's fetch", async () => {
    const url = new URL("https://example.test/assets/myco_tween_bg-1a2b.wasm");
    expect(await wasmModuleSource(url)).toBe(url);
  });

  it("rejects a file that isn't there", async () => {
    await expect(wasmModuleSource(new URL("./missing.wasm", import.meta.url))).rejects.toThrow();
  });
});
