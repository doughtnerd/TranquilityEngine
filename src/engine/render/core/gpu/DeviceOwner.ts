/**
 * @internal The render core's GPU device: made here, owned here, handed out from here (ADR 0827 ruling R14, task C1;
 * `docs/design/0827-render-core/architecture.md` sections 2.2 and 3.4). One owner per World's surface that needs the
 * core's device; whether a surface needs it is the caller's decision (`babylon/createEngine.ts`: only a World's
 * surface made while `Graphics.renderCore.cascades` is on, ADR 0829). Every other engine makes its own device.
 *
 * The owner names no renderer type. It hands its device out through {@link DeviceProvider}:
 * - to **guests**, renderers that draw on a device they did not request, through {@link DeviceProvider.provide}.
 *   Babylon is the guest while it hosts the frame: `createEngine` gives `provide` to its engine as the Babylon patch's
 *   `deviceProvider` option (`patches/@babylonjs+core+9.32.0.patch`), which Babylon awaits at start and again each
 *   time it starts over after a lost device. A guest never destroys the device;
 * - to **the render core** through {@link DeviceProvider.attachCore}, which calls the core module's
 *   `device_attach_web` with the device and its queue (wgpu adopts it through the shim in
 *   `native/render/crates/render-wgpu/src/web.rs`).
 *
 * **The request** is what Babylon asks of an adapter with `enableAllFeatures` and `setMaximumLimits`: every feature the
 * adapter has and its limits, not WebGPU's minimums (contract CR-E6). A device made here is so no weaker than the one
 * Babylon would make itself, and a geometry pass with six colour targets and a depth (36 bytes a sample, over the
 * default 32) validates on it.
 *
 * # The loss path (v1)
 *
 * A device that is lost while the owner holds it, for any reason but the owner's own {@link DeviceProvider.dispose}
 * (a driver reset, the GPU process restarted, or `GPUDevice.destroy()` called by anyone else: the way a test forces a
 * loss, R62), goes down one path:
 *
 * 1. The state becomes `"lost"` and every state listener is told. The core's host stops drawing with the core
 *    (`coreCascades.ts` drops its attachment). Babylon sees the loss on its own `device.lost` handler and starts over:
 *    its `initAsync` awaits `provide`, which holds it.
 * 2. A replacement is requested at once, then 1 s after a failure, then 5 s after another. After the third failure the
 *    state is `"unavailable"`, waiting `provide` calls reject, and nothing more is requested.
 * 3. A replacement is watched for its own loss at once (a loss now goes back to step 1 for it), and
 *    {@link DeviceProvider.generation} counts it.
 * 4. The restore steps run, in the order they were added ({@link DeviceProvider.addRestoreStep}), each awaited and
 *    given the new device; a step that fails is warned about and the next runs. While they run the state stays
 *    `"lost"` and nobody else is given the device. **This is where later tasks put what they restore** (re-wrapping
 *    shared textures, re-fetching assets): they add a step, without changing this file's path.
 * 5. The state becomes `"ready"`: listeners first (the core's host attaches the core to the new device on its next
 *    frame through `attachCore`, and declares its geometry and texture imports again, `coreCascades.ts`), then every
 *    waiting `provide` call resolves with the new device and Babylon rebuilds itself on it.
 *
 * What this restores: the device itself; Babylon, as far as Babylon's own context restore goes (its engine state,
 * pipelines, bind groups, and the buffers and textures it can make again from its own copies); the core's attachment
 * and, through the core's host, the casters' geometry and the alpha textures' imports. What it does not: anything the
 * core held that its host does not declare again (nothing else today), assets whose bytes were dropped after upload
 * (task C8's re-fetch), `Graphics.deviceState` (task C13, record 0833), and the loading screen while the
 * World is held (section 3.4's, not built).
 *
 * # Failures (task C2)
 *
 * Every error no error scope caught on a held device (its `uncapturederror`) and every loss above is a
 * {@link DeviceFailure}: counted ({@link DeviceProvider.failures}) and told to the failure listeners
 * ({@link DeviceProvider.onFailure}), a loss before the state listeners. The core's cascades turn the depth group off on
 * that device and have their cache redraw every layer (`coreCascades.ts`); a replacement device tries the group again.
 */
import type { Gpu, GpuAdapter, GpuDevice, GpuDeviceDescriptor } from "./webgpu";

/** The adapter and the device made on it: what a guest is given (Babylon's `deviceProvider` answer). */
export interface DeviceGrant {
  readonly adapter: GpuAdapter;
  readonly device: GpuDevice;
}

/**
 * Where the device is (architecture.md section 2.2): `"ready"` with a device; `"lost"` while a replacement is requested
 * and restored; `"unavailable"` when three requests failed; `"disposed"` when the owner destroyed it on purpose.
 */
export type DeviceState = "ready" | "lost" | "unavailable" | "disposed";

/**
 * The core module's `device_attach_web` (`src/engine/render/core/wasm/myco_render.js`, through `CoreHost.attachDevice`):
 * it takes the device, its queue and a canvas to present to (`undefined`: none), and resolves to a status code, 0 for
 * attached.
 */
export type CoreAttach = (device: unknown, queue: unknown, canvas: undefined) => Promise<number>;

/** A step of the loss path: given the replacement device before anyone else is (step 4 of this file's header). */
export type RestoreStep = (grant: DeviceGrant) => void | Promise<unknown>;

/**
 * A failure on a device the owner holds (task C2, "the host's path for GPU-side failures"): an error no error scope
 * caught (`"error"`, the device's `uncapturederror`), or the device lost for any reason but the owner's own `dispose`
 * (`"lost"`). `generation` is the device's ({@link DeviceProvider.generation} when it was held).
 */
export interface DeviceFailure {
  readonly kind: "error" | "lost";
  readonly generation: number;
  readonly message: string;
}

/** The device's owner, as its users see it. */
export interface DeviceProvider {
  readonly state: DeviceState;
  /** The device in use; `null` unless the state is `"ready"`. A new object after every recovery. */
  readonly grant: DeviceGrant | null;
  /** Which device this is: 1 for the first, one more for each replacement (counted when it arrives, step 3). */
  readonly generation: number;
  /**
   * A guest's request: the device in use, or, while it is lost, the replacement once it is restored. Never a device
   * whose loss has settled. Rejects when there will be none (`"unavailable"`, `"disposed"`).
   */
  readonly provide: () => Promise<DeviceGrant>;
  /**
   * Gives the device in use to the render core and resolves to the core's status code (0: attached). The guest
   * presents, so the core gets no canvas. The call can grow the core's memory when it resolves: make typed-array views
   * over that memory again afterwards (ruling R37). Called once the core is initialised, and again each time the
   * state returns to `"ready"` after a loss. Rejects when there is no device to give.
   */
  attachCore(attach: CoreAttach): Promise<number>;
  /** Calls `listener` with the new state at every change. Returns the call that stops it. */
  onStateChange(listener: (state: DeviceState) => void): () => void;
  /** Adds a step to the loss path, run with every replacement device after the steps added before it. Returns the call that removes it. */
  addRestoreStep(step: RestoreStep): () => void;
  /**
   * The failures on the devices the owner held since it was made ({@link DeviceFailure}): the render core's host
   * reports them as its `groupFailures`. An error Babylon made counts too: the device can't say whose call it was.
   */
  readonly failures: number;
  /**
   * Calls `listener` with each failure, after counting it; a loss before the state listeners hear of it. Returns the
   * call that stops it.
   */
  onFailure(listener: (failure: DeviceFailure) => void): () => void;
  /** Destroys the device and ends recovery. Pending and later `provide` calls reject. */
  dispose(): void;
}

/** What `provide`'s race answers with for a device that has not been lost. */
const ALIVE = Symbol("alive");

/** When a replacement device is requested after a loss, in milliseconds from the loss or the failed request before. */
const RETRY_DELAYS_MS = [0, 1000, 5000];

/** The label every device the owner makes carries (a capture or a validation message names it). */
const LABEL = "MycoSharedDevice";

/** What Babylon asks of an adapter with `enableAllFeatures` and `setMaximumLimits` (`webgpuEngine.pure.js`, `initAsync`). */
function deviceDescriptor(adapter: GpuAdapter): GpuDeviceDescriptor {
  const requiredFeatures: string[] = [];
  adapter.features.forEach((feature) => requiredFeatures.push(feature));
  const requiredLimits: Record<string, number> = {};
  const limits = adapter.limits as Record<string, number>;
  // Limits are accessors on the object's prototype in a browser, so own keys alone would find none.
  for (const name in limits) {
    // Chrome lists these two in its developer mode, and a device can't be asked for them.
    if (name !== "minSubgroupSize" && name !== "maxSubgroupSize") requiredLimits[name] = limits[name];
  }
  return { label: LABEL, requiredFeatures, requiredLimits };
}

async function requestGrant(gpu: Gpu): Promise<DeviceGrant> {
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("no WebGPU adapter");
  return { adapter, device: await adapter.requestDevice(deviceDescriptor(adapter)) };
}

class DeviceOwner implements DeviceProvider {
  state: DeviceState = "ready";
  grant: DeviceGrant | null = null;
  generation = 0;
  failures = 0;
  /** The device the owner holds: in use, or being restored. A loss of any other device is not the owner's. */
  private held: DeviceGrant | null = null;
  private readonly failureListeners = new Set<(failure: DeviceFailure) => void>();
  /** `provide` calls made while the device was lost. */
  private waiting: { resolve(grant: DeviceGrant): void; reject(error: Error): void }[] = [];
  private readonly listeners = new Set<(state: DeviceState) => void>();
  private readonly steps: RestoreStep[] = [];
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly gpu: Gpu,
    first: DeviceGrant,
  ) {
    this.hold(first);
    this.grant = first;
  }

  readonly provide = async (): Promise<DeviceGrant> => {
    const grant = this.grant;
    if (grant) {
      // A device whose loss has already settled is never handed out, even to a call made before the loss was handled
      // here: a settled `lost` wins this race, and by the time the race is read `hold`'s handler has run (it was added
      // to `lost` first), so the second look sees the new state.
      const outcome = await Promise.race([grant.device.lost, ALIVE]);
      return outcome === ALIVE ? grant : this.provide();
    }
    if (this.state === "lost") return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
    throw this.gone();
  };

  async attachCore(attach: CoreAttach): Promise<number> {
    const grant = this.grant;
    if (!grant) throw this.gone();
    return attach(grant.device, grant.device.queue, undefined);
  }

  onStateChange(listener: (state: DeviceState) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  onFailure(listener: (failure: DeviceFailure) => void): () => void {
    this.failureListeners.add(listener);
    return () => void this.failureListeners.delete(listener);
  }

  addRestoreStep(step: RestoreStep): () => void {
    this.steps.push(step);
    return () => {
      const at = this.steps.indexOf(step);
      if (at >= 0) this.steps.splice(at, 1);
    };
  }

  dispose(): void {
    if (this.state === "disposed") return;
    const held = this.held;
    this.end("disposed"); // lets go of `held` first, so its loss below is not taken for one
    held?.device.destroy();
    this.listeners.clear();
    this.failureListeners.clear();
    this.steps.length = 0;
  }

  private gone(): Error {
    return new Error(`[myco] the shared GPU device is ${this.state}`);
  }

  /**
   * Holds `grant` and watches for its loss (step 3). This runs before anything else is given the device, so this
   * handler is the first on `lost`: it has run before a guest's, and before `provide` reads its race.
   */
  private hold(grant: DeviceGrant): void {
    this.held = grant;
    const generation = ++this.generation;
    // Task C2: an error no scope caught, on the device while the owner holds it, is a failure (counted, and told).
    grant.device.addEventListener("uncapturederror", (event) => {
      if (this.held === grant) this.fail({ kind: "error", generation, message: event.error?.message ?? "" });
    });
    void grant.device.lost.then((info) => {
      if (this.held !== grant) return; // let go of on purpose (dispose), or already replaced
      this.fail({ kind: "lost", generation, message: info?.message ?? "" });
      if (this.held !== grant) return; // a failure listener disposed the owner
      this.held = null;
      this.grant = null;
      if (this.state !== "lost") this.set("lost"); // a replacement lost while being restored: still lost
      if (this.state !== "lost") return; // a listener disposed the owner on hearing of the loss: no replacement is asked for
      this.recover(0);
    });
  }

  /** Requests a replacement: attempt `attempt` of `RETRY_DELAYS_MS` (step 2). */
  private recover(attempt: number): void {
    this.retry = setTimeout(() => {
      this.retry = null;
      requestGrant(this.gpu).then(
        (grant) => {
          if (this.state !== "lost") return grant.device.destroy(); // disposed while the request was out
          this.hold(grant);
          void this.restore(grant);
        },
        () => {
          if (this.state !== "lost") return;
          if (attempt + 1 < RETRY_DELAYS_MS.length) this.recover(attempt + 1);
          else this.end("unavailable");
        },
      );
    }, RETRY_DELAYS_MS[attempt]);
  }

  /** Steps 4 and 5: the restore steps on `grant`, then `"ready"`, unless `grant` was lost or let go of meanwhile. */
  private async restore(grant: DeviceGrant): Promise<void> {
    for (const step of [...this.steps]) {
      if (this.held !== grant) return; // lost again (its own recovery is under way) or disposed
      try {
        await step(grant);
      } catch (error) {
        console.warn("[myco] a step of the GPU device's loss path failed; the others go on:", error);
      }
    }
    if (this.held !== grant) return;
    this.grant = grant;
    this.set("ready");
    for (const waiter of this.waiting.splice(0)) waiter.resolve(grant);
  }

  /** There will be no device again: `state` is `"unavailable"` or `"disposed"`. */
  private end(state: "unavailable" | "disposed"): void {
    this.grant = null;
    this.held = null;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.set(state);
    const error = this.gone();
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }

  private fail(failure: DeviceFailure): void {
    this.failures++;
    for (const listener of [...this.failureListeners]) {
      try {
        listener(failure);
      } catch (error) {
        console.warn("[myco] a listener of the GPU device's failures threw; the others are told:", error);
      }
    }
  }

  /** Moves to `state` and tells every listener. One that throws is warned of: the others, and the recovery that goes on after this call, are not its to stop. */
  private set(state: DeviceState): void {
    this.state = state;
    for (const listener of [...this.listeners]) {
      try {
        listener(state);
      } catch (error) {
        console.warn("[myco] a listener of the GPU device's state threw; the others are told:", error);
      }
    }
  }
}

/**
 * Requests the adapter and the device the core and its guests will use, from `gpu` (the page's `navigator.gpu` unless
 * given). Rejects when the browser gives no adapter or no device: the first request is tried once, so a machine whose
 * WebGPU can't start reaches the WebGL2 engine without a wait.
 */
export async function createDeviceProvider(gpu: Gpu = (navigator as unknown as { gpu: Gpu }).gpu): Promise<DeviceProvider> {
  return new DeviceOwner(gpu, await requestGrant(gpu));
}
