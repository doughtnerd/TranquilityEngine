// ADR 0370 (T13t): the animation core's loader. Without `simd128` it never instantiates the module, warns once and
// reports `unsupported` (Animators stay at their bind pose); a failed instantiation is tried again on the next load;
// this Node's WebAssembly passes the real feature check.
import { describe, expect, it, vi } from "vitest";
import { MEMORY_NEEDED, STATUS_OK } from "../wasm/wire/core";
import type { AnimationWasm } from "./AnimationCore";
import { createAnimationCoreLoader } from "./loader";
import { encodeRecord } from "./records";
import { supportsSimd128 } from "./simd";

describe("loading the animation core", () => {
  it("reports unsupported without simd128, warning once and never instantiating", async () => {
    const instantiate = vi.fn(() => Promise.reject(new Error("must not instantiate")));
    const warn = vi.fn();
    const load = createAnimationCoreLoader({ supportsSimd: () => false, instantiate, warn });
    expect(await load()).toEqual({ status: "unsupported" });
    expect(await load({ maxBones: 64 })).toEqual({ status: "unsupported" });
    expect(instantiate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/simd128.*bind pose/);
  });

  it("tries a failed instantiation again on the next load", async () => {
    const instantiate = vi.fn(() => Promise.reject(new Error("offline")));
    const load = createAnimationCoreLoader({ supportsSimd: () => true, instantiate, warn: vi.fn() });
    await expect(load()).rejects.toThrow("offline");
    await expect(load()).rejects.toThrow("offline");
    expect(instantiate).toHaveBeenCalledTimes(2);
  });

  it("frees a bone-map guess's profile when the core traps on the guess (ADR 0610)", async () => {
    const released: number[] = [];
    const wasm = {
      init: () => encodeRecord(MEMORY_NEEDED, { status: STATUS_OK, bytes: 1 << 16, pages: 1 }),
      profile_decode: () => 7,
      guess_bone_map: () => {
        throw new WebAssembly.RuntimeError("unreachable");
      },
      release: (h: number) => void released.push(h),
    } as unknown as AnimationWasm;
    const memory = new WebAssembly.Memory({ initial: 1 });
    const load = createAnimationCoreLoader({ supportsSimd: () => true, instantiate: () => Promise.resolve({ wasm, memory }), warn: vi.fn() });
    const loaded = await load();
    if (loaded.status !== "ready") throw new Error("the fake core starts");
    expect(() => loaded.core.guessBoneMap(new Uint8Array(8), new Uint8Array(8))).toThrow(WebAssembly.RuntimeError);
    expect(released).toEqual([7]);
  });

  it("detects simd128 in this runtime", () => {
    expect(supportsSimd128()).toBe(true);
  });
});
