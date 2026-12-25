// ADR 0833 point 3, task C13: `Graphics.deviceState` where Babylon owns the device, on the WebGL engine's path. Node has
// no WebGL context, so Babylon's `NullEngine` (the WebGL engine's class family, with the same restore path) stands in,
// and the test does what the WebGL engine's own `webglcontextlost` and `webglcontextrestored` handlers do
// (`thinEngine.pure.js`): tell of the loss, then restore through `_restoreEngineAfterContextLost` with the context's
// set-up. WebGPU's path, from a real `device.lost`, is `engine/tests/createEngine.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Graphics } from "../Graphics";
import { followBabylonDevice } from "./babylonDeviceState";

/** The WebGL engine's restore, as its `webglcontextrestored` handler calls it. */
interface Restoring {
  _restoreEngineAfterContextLost(initEngine: () => unknown): void;
  _rebuildGraphicsResources(): void;
}

describe("Graphics.deviceState on Babylon's WebGL path (ADR 0833)", () => {
  let engine: NullEngine;
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined); // Babylon's "context restoration failed"
    engine = new NullEngine();
  });
  afterEach(() => {
    engine.dispose();
    vi.restoreAllMocks();
  });

  /** The context is lost, then the browser gives it back and Babylon sets it up with `initEngine`. */
  function loseAndRestore(initEngine: () => unknown) {
    engine.onContextLostObservable.notifyObservers(engine);
    const lost = Graphics.deviceState;
    (engine as unknown as Restoring)._restoreEngineAfterContextLost(initEngine);
    return lost;
  }

  it('reads "lost" on the loss and "ready" once Babylon has restored itself', async () => {
    followBabylonDevice(engine);
    const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));
    expect(loseAndRestore(() => undefined)).toBe("lost");
    await restored;
    expect(Graphics.deviceState).toBe("ready");
  });

  it('reads "unavailable" when the context can\'t be set up again', async () => {
    followBabylonDevice(engine);
    expect(
      loseAndRestore(() => {
        throw new Error("no context");
      }),
    ).toBe("lost");
    await vi.waitFor(() => expect(Graphics.deviceState).toBe("unavailable"), { timeout: 2000 });
  });

  it('reads "unavailable" when Babylon\'s rebuild of what it held throws, which it tells of no restore after', async () => {
    const rejected: unknown[] = [];
    const onRejection = (reason: unknown) => void rejected.push(reason);
    process.on("unhandledRejection", onRejection); // Babylon's restore runs in a timer of its own and doesn't catch it
    try {
      (engine as unknown as Restoring)._rebuildGraphicsResources = () => {
        throw new Error("a render target lacks its texture");
      };
      followBabylonDevice(engine);
      expect(loseAndRestore(() => undefined)).toBe("lost");
      await vi.waitFor(() => expect(Graphics.deviceState).toBe("unavailable"), { timeout: 2000 });
      await vi.waitFor(() => expect(rejected).toHaveLength(1), { timeout: 2000 }); // the throw goes on, as before
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it('reads "ready" again once the engine is disposed', () => {
    followBabylonDevice(engine);
    engine.onContextLostObservable.notifyObservers(engine);
    expect(Graphics.deviceState).toBe("lost");
    engine.dispose();
    expect(Graphics.deviceState).toBe("ready");
  });
});
