import { describe, expect, it } from "vitest";
import { bindNodeModule, boundNodeModule, type NodeHostCore } from "./host";
import type { NodeModule } from "./module";

// The node host (ADR 0370, T45t) through the loader's and the fault report's calls: a module bound to a core's handle
// answers for it until the core frees that handle, so a module reloaded in the editor doesn't stay alive in the host.

/** A core as the host sees it: its memory, and the handles `releaseIdle` frees. */
function fakeCore(): NodeHostCore & { free(handle: number): void } {
  const listeners = new Set<(handle: number) => void>();
  return {
    buffer: () => new ArrayBuffer(64),
    onAssetReleased(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    free(handle) {
      for (const l of listeners) l(handle);
    },
  };
}

const module = (name: string) => ({ name }) as unknown as NodeModule;

describe("the node module host", () => {
  it("unbinds a module when the core frees its handle, and only that core's", () => {
    const core = fakeCore();
    const other = fakeCore();
    const old = module("old");
    bindNodeModule(core, 901, old, "plugins/acme/nodes/a.wasm");
    bindNodeModule(core, 902, module("new"), "plugins/acme/nodes/a.wasm");
    bindNodeModule(other, 903, module("elsewhere"), "plugins/acme/nodes/b.wasm");
    expect(boundNodeModule(901)?.module).toBe(old);

    core.free(901);
    expect(boundNodeModule(901)).toBeUndefined();
    expect(boundNodeModule(902)).toBeDefined();
    core.free(903); // not this core's handle
    expect(boundNodeModule(903)).toBeDefined();
    other.free(903);
    expect(boundNodeModule(903)).toBeUndefined();
  });

  it("binds a freed handle the core hands out again to the new module", () => {
    const core = fakeCore();
    bindNodeModule(core, 911, module("first"), "plugins/acme/nodes/a.wasm");
    core.free(911);
    const second = module("second");
    bindNodeModule(core, 911, second, "plugins/acme/nodes/a.wasm");
    expect(boundNodeModule(911)?.module).toBe(second);
  });
});
