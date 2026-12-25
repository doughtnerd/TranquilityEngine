/**
 * @internal `Graphics.deviceState` where Babylon owns the device (ADR 0833 point 3, task C13): a World surface's engine
 * made without the render core's device, on WebGPU or on the WebGL2 fallback. Babylon tells of a loss
 * (`onContextLostObservable`: WebGPU's `device.lost`, WebGL's `webglcontextlost`) and of the restore
 * (`onContextRestoredObservable`); it tells of no failed restore, so this watches its restore itself:
 *
 * - **its re-initialisation** (`_restoreEngineAfterContextLost(initEngine)`: on WebGPU `initAsync`, which asks the
 *   browser for one new adapter and device; on WebGL the context's set-up). Babylon logs a failure and gives up: nothing
 *   is drawn again, so the state is `"unavailable"`;
 * - **its rebuild of what it held** (`_rebuildGraphicsResources`, after the re-initialisation). Babylon does not catch
 *   a throw there either and never tells of the restore (milestone SM2 found it throws on WebGPU today), so a throw
 *   there while the device is lost is `"unavailable"` too. The throw goes on to Babylon's caller as before.
 *
 * Relies on those two Babylon internals: re-check on each Babylon upgrade. Removed with Babylon in stage (e). Not public
 * API (ADR 0010): the state names no Babylon type.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { followDevice } from "../deviceState";

/** The two Babylon internals watched (`abstractEngine.pure.js`). */
interface RestoringEngine {
  _restoreEngineAfterContextLost(initEngine: () => unknown): void;
  _rebuildGraphicsResources(): void;
}

/** Follows the device Babylon owns for the World surface `engine` draws, until the engine is disposed. */
export function followBabylonDevice(engine: AbstractEngine): void {
  const device = followDevice(engine);
  let lost = false;
  const giveUp = () => {
    if (!lost) return;
    lost = false;
    device.set("unavailable");
  };
  engine.onContextLostObservable.add(() => {
    lost = true;
    // Babylon writes the browser's reason to the console itself ("WebGPU context lost."); it keeps none to read.
    device.failed("lost", "");
    device.set("lost");
  });
  engine.onContextRestoredObservable.add(() => {
    if (!lost) return;
    lost = false;
    device.set("ready");
  });
  const restoring = engine as unknown as RestoringEngine;
  const restore = restoring._restoreEngineAfterContextLost;
  restoring._restoreEngineAfterContextLost = function (initEngine) {
    restore.call(this, async () => {
      try {
        return await initEngine();
      } catch (error) {
        giveUp();
        throw error;
      }
    });
  };
  const rebuild = restoring._rebuildGraphicsResources;
  restoring._rebuildGraphicsResources = function () {
    try {
      rebuild.call(this);
    } catch (error) {
      giveUp();
      throw error;
    }
  };
  engine.onDisposeObservable.addOnce(() => device.release());
}
