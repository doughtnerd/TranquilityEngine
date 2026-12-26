/**
 * @internal The worker's GPU device as the page follows it (task W5′): `Graphics.deviceState` and a surface's device
 * report (`deviceState.ts`) follow the render core's device owner through `followDeviceOwner`; with the core frame in a
 * worker the owner is in the worker, so this is its stand-in on the page, fed by the worker's `device` messages
 * (`protocol.ts` step 7). The field so reads as on the page's own core frame: `"ready"`, `"lost"` while the worker's
 * owner gets another device, `"unavailable"` once its three requests failed; and each failure the owner counted is
 * counted here, a loss warned of once on the console by `deviceState.ts` as on the page.
 *
 * **Across workers** (a worker replaced whole, `WorkerSurface.ts`): the surface says `"lost"` while a new worker starts
 * and `"ready"` once it presents ({@link WorkerDevice.set}); each worker's owner counts its failures from 0, so the
 * count here is the sum over the surface's workers ({@link WorkerDevice.nextWorker}). {@link WorkerDevice.dispose} ends
 * the following (the surface's end, or its fallback to the page, whose own owner is followed then).
 */
import type { OwnedDevice } from "../../deviceState";
import type { FromWorker, WorkerDeviceState } from "./protocol";

type State = OwnedDevice["state"];
type Failure = { readonly kind: "error" | "lost"; readonly message: string };

/** See the file's header. One a worker surface. */
export class WorkerDevice implements OwnedDevice {
  state: State = "ready";
  failures = 0;
  /** The failures of the surface's workers before the current one. */
  private before = 0;
  private readonly stateListeners = new Set<(state: State) => void>();
  private readonly failureListeners = new Set<(failure: Failure) => void>();

  onStateChange(listener: (state: State) => void): () => void {
    this.stateListeners.add(listener);
    return () => void this.stateListeners.delete(listener);
  }

  onFailure(listener: (failure: Failure) => void): () => void {
    this.failureListeners.add(listener);
    return () => void this.failureListeners.delete(listener);
  }

  /** The worker's `device` message: its failure told first (as the owner tells its listeners), then its state. */
  told(message: Extract<FromWorker, { type: "device" }>): void {
    if (this.state === "disposed") return;
    this.failures = this.before + message.failures;
    if (message.failure) for (const listener of [...this.failureListeners]) listener(message.failure);
    this.set(message.state);
  }

  /** The state the surface itself knows of (a worker replaced: lost while the new one starts, ready once it presents). */
  set(state: WorkerDeviceState): void {
    if (this.state === "disposed" || this.state === state) return;
    this.state = state;
    for (const listener of [...this.stateListeners]) listener(state);
  }

  /** A new worker takes the old one's place: its owner counts from 0, after the failures counted so far. */
  nextWorker(): void {
    this.before = this.failures;
  }

  /** The device is followed no more. */
  dispose(): void {
    if (this.state === "disposed") return;
    this.state = "disposed";
    for (const listener of [...this.stateListeners]) listener("disposed");
    this.stateListeners.clear();
    this.failureListeners.clear();
  }
}
