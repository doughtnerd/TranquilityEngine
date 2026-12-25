/**
 * @internal The render core's GPU device as Babylon's side sees it (ADR 0827, ruling R14; task C1;
 * `docs/design/0827-render-core/architecture.md` sections 2.2, 3.2 and 3.4): which engine draws on it, and the order
 * in which the two renderers submit at a seam. One device, shared by Babylon and the render core, so a texture one side
 * draws into can be sampled by the other with no copy: both sides' commands go to the one device's queue.
 *
 * **The device is the core's.** `render/core/gpu/DeviceOwner.ts` makes it (every feature the adapter has, its limits
 * rather than WebGPU's minimums), owns its lifetime and its loss path, and hands it out through its provider: to Babylon,
 * its guest, as the Babylon patch's `deviceProvider` option (`createEngine.ts`), and to the core through
 * {@link SharedDevice.attachCore}. Only a World's surface created while `Graphics.renderCore.cascades` is on has one
 * (ADR 0829; `createEngine.ts` decides). Every other engine makes its own device, as before.
 *
 * {@link bindSharedDevice} ties the device to the engine that draws on it: {@link sharedDeviceOf} finds it from the
 * engine, and the engine's disposal disposes it (Babylon never destroys a provided device: the patch). A lost device's
 * path is the owner's (its header, "The loss path"); a renderer that uses the core watches
 * {@link SharedDevice.onStateChange} and attaches the core again when the state is `"ready"` (`coreCascades.ts`).
 *
 * # The flush rule at a seam (section 3.2)
 *
 * While Babylon hosts the frame, the core draws its passes at *seams*: points between two Babylon passes. Babylon and
 * the core each record into their own command encoders, and the queue runs command buffers in the order they were
 * **submitted**, whatever order they were recorded in. So that each side reads what the other wrote:
 *
 * 1. **Before the core's passes, Babylon submits everything it has recorded** (`flushFramebuffer`: it ends Babylon's
 *    open render pass, submits its upload and render encoders and starts new ones). The core's passes then run after
 *    every Babylon pass recorded before the seam: what Babylon drew into a shared texture is there for the core to
 *    read or draw over, and Babylon's earlier reads of that texture still see it as it was.
 * 2. **The core submits before its seam call returns** (`execute_seam` leaves no encoder open). Its writes are on the
 *    queue ahead of anything Babylon records afterwards.
 * 3. **Babylon goes on in its new encoders**, submitted at its next flush or at the end of its frame, so its later
 *    passes read the core's writes. Nothing is flushed after the core.
 *
 * {@link runSeam} is that order; a seam is never run any other way. What its caller must see to:
 * - a seam sits between Babylon passes. The flush ends Babylon's open pass, so a pass that was meant to continue
 *   would start again on its target;
 * - Babylon's timestamp query restarts at every flush, so the per-pass timer (ADR 0825) closes its open timing before
 *   the seam;
 * - the core's call can grow the core's memory, so typed-array views over it are made again afterwards
 *   (`api-and-models.md` section 4.4);
 * - a texture both sides use is made by the host on this device, wrapped for Babylon (`wrapWebGPUTexture`, then
 *   `updateWrappedWebGPUTexture` with the same texture, which makes the view Babylon samples through; Babylon has no
 *   public way to hand out the `GPUTexture` of a texture it made itself), and imported into the core
 *   (`seam_texture_import`) before the seam, and again only when it was replaced (a resize, a tier change, a new
 *   device): compare the `GPUTexture` by identity.
 *
 * A write made straight on the queue (`writeBuffer`, `writeTexture`) by either side takes effect where it is called,
 * in order with the submits around it.
 */

import type { DeviceProvider } from "../core/gpu/DeviceOwner";

/**
 * The device a World's Babylon engine and the render core share, as the renderer reads it from the engine
 * ({@link sharedDeviceOf}): the guest's and the core's part of the owner's {@link DeviceProvider}, its loss path's
 * restore steps, and its failures (task C2: the depth group turns off on a device that failed, `coreCascades.ts`).
 */
export type SharedDevice = Pick<
  DeviceProvider,
  "state" | "grant" | "generation" | "provide" | "attachCore" | "onStateChange" | "addRestoreStep" | "failures" | "onFailure" | "dispose"
>;

/** A Babylon engine, as far as binding a device to it goes. */
interface DisposableEngine {
  readonly onDisposeObservable: { addOnce(callback: () => void): unknown };
}

const bound = new WeakMap<object, SharedDevice>();

/** Notes that `engine` draws on `device` ({@link sharedDeviceOf}), and destroys the device when the engine is disposed. */
export function bindSharedDevice(engine: DisposableEngine, device: SharedDevice): void {
  bound.set(engine, device);
  engine.onDisposeObservable.addOnce(() => device.dispose());
}

/** The device `engine` shares with the render core, or `null` for an engine that made its own (most do). */
export function sharedDeviceOf(engine: object): SharedDevice | null {
  return bound.get(engine) ?? null;
}

/** What hosts the frame and draws the passes around a seam: Babylon's engine. */
export interface SeamHost {
  /** Ends the open render pass, submits everything recorded so far, and starts new encoders. */
  flushFramebuffer(): void;
}

/**
 * Runs the core's passes of one seam by the flush rule (this file's header): Babylon submits what it has recorded,
 * then `core` records and submits its own command buffer, and its result is returned. `core` must have submitted by
 * the time it returns, so it can't be asynchronous.
 */
export function runSeam<T>(host: SeamHost, core: () => T): T {
  host.flushFramebuffer();
  const result = core();
  if (result instanceof Promise) throw new Error("[myco] a seam's core passes must be submitted before the call returns; it returned a promise");
  return result;
}
