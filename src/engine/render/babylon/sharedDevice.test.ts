// ADR 0827 (ruling R14), task C1: Babylon's side of the render core's device: which engine draws on it, and the order
// of submits at a seam. The device itself, its loss and its recovery are `render/core/gpu/DeviceOwner.test.ts`'s; how
// Babylon's engine takes it as a guest is `engine/tests/createEngine.test.ts`'s.
import { describe, expect, it } from "vitest";
import { bindSharedDevice, runSeam, sharedDeviceOf, type SharedDevice } from "./sharedDevice";

/** A device owner, as far as an engine's binding uses it. */
function standInProvider(): SharedDevice & { disposed: number } {
  const provider = {
    state: "ready" as const,
    grant: null,
    generation: 1,
    failures: 0,
    disposed: 0,
    provide: async () => Promise.reject(new Error("unused")),
    attachCore: async () => 0,
    onStateChange: () => () => {},
    addRestoreStep: () => () => {},
    onFailure: () => () => {},
    dispose: () => void provider.disposed++,
  };
  return provider;
}

describe("the engine's device (task C1)", () => {
  it("is found from the engine it is bound to, and disposed when that engine is", () => {
    const shared = standInProvider();
    const disposers: (() => void)[] = [];
    const engine = { onDisposeObservable: { addOnce: (callback: () => void) => disposers.push(callback) } };
    expect(sharedDeviceOf(engine)).toBeNull();
    bindSharedDevice(engine, shared);
    expect(sharedDeviceOf(engine)).toBe(shared);
    expect(sharedDeviceOf({})).toBeNull();
    expect(shared.disposed).toBe(0);
    for (const dispose of disposers) dispose();
    expect(shared.disposed).toBe(1);
  });
});

describe("the flush rule at a seam (architecture.md section 3.2)", () => {
  /** One queue; a guest that records passes into an encoder it submits when flushed, as Babylon's engine does. */
  function standInFrame() {
    const queue: string[] = [];
    const recorded: string[] = [];
    const babylon = {
      record: (pass: string) => void recorded.push(pass),
      flushFramebuffer: () => void queue.push(...recorded.splice(0)),
    };
    return { queue, babylon };
  }

  it("puts the core's passes after what Babylon recorded before the seam and before what it records after", () => {
    const { queue, babylon } = standInFrame();
    babylon.record("babylon: reads the texture as it was");
    babylon.record("babylon: draws into the texture");
    const status = runSeam(babylon, () => {
      queue.push("core: draws over it"); // the core submits inside its call
      return 0;
    });
    babylon.record("babylon: samples what the core drew");
    babylon.flushFramebuffer(); // the end of Babylon's frame

    expect(status).toBe(0);
    expect(queue).toEqual(["babylon: reads the texture as it was", "babylon: draws into the texture", "core: draws over it", "babylon: samples what the core drew"]);
  });

  it("flushes once a seam, before the core", () => {
    const order: string[] = [];
    runSeam({ flushFramebuffer: () => void order.push("flush") }, () => void order.push("core"));
    expect(order).toEqual(["flush", "core"]);
  });

  it("refuses core passes that would be submitted after the call returns", () => {
    expect(() => runSeam({ flushFramebuffer: () => undefined }, async () => 0)).toThrow("returned a promise");
  });
});
