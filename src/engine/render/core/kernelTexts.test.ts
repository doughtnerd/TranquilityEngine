// The kernels' texts through the core host (CM4, task KT). The null-device build links its texts and so wants none of
// them: what the module wants is put in its place here, and everything after is the real thing (the files beside the
// wasm, the module's own `kernel_text`). What a pass does before and after a text arrives is the core's, held by
// `render-core/tests/kernel_texts.rs`.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreHost } from "./CoreHost";

/** What a read of a kernel file answers in place of the file's bytes, by the file's module. */
const instead = new Map<string, () => Uint8Array>();
/** The kernel files read. */
const read: string[] = [];

vi.mock("../../wasm/moduleSource", async (original) => {
  const real = await original<typeof import("../../wasm/moduleSource")>();
  return {
    wasmModuleSource: async (url: URL) => {
      const kernels = /myco_render\.(\w+)\.wgsl$/.exec(url.pathname)?.[1];
      if (kernels === undefined) return real.wasmModuleSource(url);
      read.push(kernels);
      return instead.get(kernels)?.() ?? real.wasmModuleSource(url);
    },
  };
});

let host: CoreHost | null = null;
afterEach(() => {
  host?.dispose();
  host = null;
  read.length = 0;
  vi.restoreAllMocks();
});

async function started() {
  const warn = vi.fn<(text: string) => void>();
  host = await CoreHost.create([], { device: "null", wholeFrame: true, warn });
  host.attachNullDevice();
  const calls = host.memory.call;
  const wanted = vi.spyOn(calls, "kernel_texts_wanted");
  const given = vi.spyOn(calls, "kernel_text");
  let frame = 0;
  const draw = () => {
    frame++;
    host!.frame({ frame, dt: 1 / 60, time: frame / 60, origin: [0, 0, 0] });
    host!.executeFrame(0);
  };
  return { warn, wanted, given, draw };
}

describe("the kernels' texts (KT)", () => {
  it("reads no file while the core wants none", async () => {
    const { draw, given } = await started();
    draw();
    draw();
    expect(read).toEqual([]);
    expect(given).not.toHaveBeenCalled();
  });

  it("reads the file of a wanted module once and hands the core its bytes", async () => {
    const { draw, wanted, given, warn } = await started();
    wanted.mockReturnValue(1 << 3);
    draw();
    draw();
    await vi.waitFor(() => expect(given).toHaveBeenCalled());
    draw();
    expect(read).toEqual(["gi"]);
    const source = readFileSync(new URL("../../../../native/render/crates/render-core/src/kernels/gi.wgsl", import.meta.url));
    expect(given.mock.calls).toEqual([[3, expect.any(Number), source.length]]);
    expect(given.mock.results[0]!.value).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("says by name a file that does not load, and one that is not this build's, and tells the core", async () => {
    const { draw, wanted, given, warn } = await started();
    instead.set("field", () => {
      throw new Error("no such file");
    });
    instead.set("lights", () => new TextEncoder().encode("fn main() {}"));
    wanted.mockReturnValue((1 << 1) | (1 << 2));
    draw();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    const said = warn.mock.calls.map((call) => call[0]).sort();
    expect(said[0]).toMatch(/distance field kernels did not load \(.*myco_render\.field\.wgsl\): no such file\. The module is off\./);
    expect(said[1]).toMatch(/many lights kernels did not load \(.*myco_render\.lights\.wgsl\): it is not the file this build.*The module is off\./);
    expect(given).toHaveBeenCalledWith(1, 0, 0);
    draw();
    expect(read.sort()).toEqual(["field", "lights"]);
  });
});
