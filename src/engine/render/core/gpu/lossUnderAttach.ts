/**
 * @internal Whether a device went under an attach that failed (task FX28, D37). The attach's answer and the device's
 * `lost` are two promises of the browser's, in no order it promises: the attach may fail a task before the loss that
 * made it fail is told, and the failure then reads as the core's own.
 */
import type { DeviceProvider } from "./DeviceOwner";

/**
 * After an attach to `provider`'s device of `generation` failed: resolves once the owner has heard of the device's loss,
 * at once where it had already, and otherwise one macrotask later at most, the device then taken as still there. The
 * caller then reads `provider`'s state and generation.
 */
export function lossUnderAttach(provider: DeviceProvider, generation: number): Promise<void> {
  const grant = provider.grant;
  if (!grant || provider.state !== "ready" || provider.generation !== generation) return Promise.resolve();
  return new Promise((resolve) => {
    const over = setTimeout(resolve, 0);
    // The owner's own handler on `lost` was added first, as it took the device: it has run by this one.
    void grant.device.lost.then(() => {
      clearTimeout(over);
      resolve();
    });
  });
}
