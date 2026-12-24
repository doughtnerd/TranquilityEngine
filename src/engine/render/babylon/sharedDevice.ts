/**
 * @internal One GPU device, made here by the engine's host code and shared by Babylon and the render core (ADR 0827,
 * ruling R14; `docs/design/0827-render-core/architecture.md` sections 2.2, 3.2 and 3.4). A texture one side draws into
 * can then be sampled by the other with no copy, because both sides' commands go to the one device's queue.
 *
 * Only a World's surface created while `Graphics.renderCore.cascades` is on has one (ADR 0829; `createEngine.ts`
 * decides). Every other engine makes its own device, as before.
 *
 * **Who gets the device, and how.**
 * - *Babylon* through {@link SharedDevice.provide}, given to its engine as the `deviceProvider` option that the
 *   project's Babylon patch adds (`patches/@babylonjs+core+9.32.0.patch`, `webgpuEngine.pure.js`). Babylon calls it
 *   when it starts and again each time it starts over after a lost device.
 * - *The render core* through {@link SharedDevice.attachCore}, which hands the device to the core module's
 *   `device_attach_web`. wgpu has no "adopt this device" constructor, so the core's backend puts a `requestAdapter`
 *   shim on `navigator.gpu` for the one call wgpu makes and takes it off in the same step
 *   (`native/render/crates/render-wgpu/src/web.rs`); nothing here installs anything.
 *
 * **The device is the host's.** It is requested here with what Babylon would have asked for (every feature the
 * adapter has, its limits rather than WebGPU's minimums), so a shared device is no weaker than Babylon's own. Babylon
 * never destroys it (the patch); {@link SharedDevice.dispose} does, and `bindSharedDevice` calls that when the engine
 * is disposed.
 *
 * **A lost device** (section 3.4). The state becomes `"lost"` and a replacement is requested at once, then after 1 s,
 * then after 5 s. When one arrives the state is `"ready"` again, Babylon's waiting `provide` call resolves with it and
 * Babylon rebuilds itself on it. The core's host is told through {@link SharedDevice.onStateChange}; attaching the
 * core again and declaring its scene again from there is its part, and is not built yet. After the third failure the
 * state is `"unavailable"` and `provide` rejects. A device that was destroyed on purpose is not replaced.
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

/** A `GPUAdapter`, as far as this module uses one. (The project carries no WebGPU typings.) */
export interface GpuAdapter {
  readonly features: { forEach(visit: (feature: string) => void): void };
  readonly limits: object;
  requestDevice(descriptor: GpuDeviceDescriptor): Promise<GpuDevice>;
}

/** A `GPUDevice`, as far as this module uses one. */
export interface GpuDevice {
  readonly queue: unknown;
  /** Settles when the device is lost; `reason` is `"destroyed"` when that was on purpose. */
  readonly lost: Promise<{ readonly reason?: string; readonly message?: string } | undefined>;
  destroy(): void;
}

/** What a device is requested with. */
export interface GpuDeviceDescriptor {
  label: string;
  requiredFeatures: string[];
  requiredLimits: Record<string, number>;
}

/** `navigator.gpu`, as far as this module uses it. */
export interface Gpu {
  requestAdapter(): Promise<GpuAdapter | null>;
}

/** The adapter and the device made on it: what Babylon's `deviceProvider` option answers with. */
export interface DeviceGrant {
  readonly adapter: GpuAdapter;
  readonly device: GpuDevice;
}

/**
 * Where the shared device is (architecture.md section 2.2): `"ready"` with a device; `"lost"` while a replacement is
 * requested; `"unavailable"` when three requests failed; `"disposed"` when it was destroyed on purpose.
 */
export type DeviceState = "ready" | "lost" | "unavailable" | "disposed";

/**
 * The core module's `device_attach_web` (`src/engine/render/core/wasm/myco_render.js`): it takes the device, its
 * queue and a canvas to present to (`undefined`: none), and resolves to a status code, 0 for attached.
 */
export type CoreAttach = (device: unknown, queue: unknown, canvas: undefined) => Promise<number>;

/** The device a World's Babylon engine and the render core share. */
export interface SharedDevice {
  readonly state: DeviceState;
  /** The device in use; `null` unless the state is `"ready"`. A new object after every recovery. */
  readonly grant: DeviceGrant | null;
  /**
   * Babylon's `deviceProvider`: the device in use, or, while it is lost, the replacement once there is one. Rejects
   * when there will be none (`"unavailable"`, `"disposed"`).
   */
  readonly provide: () => Promise<DeviceGrant>;
  /**
   * Gives the device in use to the render core and resolves to the core's status code (0: attached). Babylon
   * presents, so the core gets no canvas. The call can grow the core's memory when it resolves: make typed-array
   * views over that memory again afterwards (ruling R37). Called once the core is initialised, and again each time
   * the state returns to `"ready"` after a loss. Rejects when there is no device to give.
   */
  attachCore(attach: CoreAttach): Promise<number>;
  /** Calls `listener` with the new state at every change. Returns the call that stops it. */
  onStateChange(listener: (state: DeviceState) => void): () => void;
  /** Destroys the device and ends recovery. Pending and later `provide` calls reject. */
  dispose(): void;
}

/** What `provide`'s race answers with for a device that has not been lost. */
const ALIVE = Symbol("alive");

/** When a replacement device is requested after a loss, in milliseconds from the loss or the failed request before. */
const RETRY_DELAYS_MS = [0, 1000, 5000];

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
  return { label: "MycoSharedDevice", requiredFeatures, requiredLimits };
}

async function requestGrant(gpu: Gpu): Promise<DeviceGrant> {
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("no WebGPU adapter");
  return { adapter, device: await adapter.requestDevice(deviceDescriptor(adapter)) };
}

class HostDevice implements SharedDevice {
  state: DeviceState = "ready";
  grant: DeviceGrant | null = null;
  /** `provide` calls made while the device was lost. */
  private waiting: { resolve(grant: DeviceGrant): void; reject(error: Error): void }[] = [];
  private readonly listeners = new Set<(state: DeviceState) => void>();
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly gpu: Gpu,
    first: DeviceGrant,
  ) {
    this.adopt(first);
  }

  readonly provide = async (): Promise<DeviceGrant> => {
    const grant = this.grant;
    if (grant) {
      // A device whose loss has already settled is never handed out, even to a call made before the loss was handled
      // here: a settled `lost` wins this race, and by the time the race is read `adopt`'s handler has run (it was
      // added to `lost` first), so the second look sees the new state.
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

  dispose(): void {
    if (this.state === "disposed") return;
    const grant = this.grant;
    this.end("disposed");
    grant?.device.destroy();
    this.listeners.clear();
  }

  private gone(): Error {
    return new Error(`[myco] the shared GPU device is ${this.state}`);
  }

  /**
   * Takes `grant` as the device in use and watches for its loss. This runs before anything else is given the device,
   * so this loss handler is the first on `lost`: it has run before Babylon's, and before `provide` reads its race.
   */
  private adopt(grant: DeviceGrant): void {
    this.grant = grant;
    void grant.device.lost.then((info) => {
      if (this.grant !== grant) return; // disposed, or already replaced
      if (info?.reason === "destroyed") return this.end("disposed");
      this.grant = null;
      this.set("lost");
      this.recover(0);
    });
  }

  /** Requests a replacement: attempt `attempt` of `RETRY_DELAYS_MS`. */
  private recover(attempt: number): void {
    this.retry = setTimeout(() => {
      this.retry = null;
      requestGrant(this.gpu).then(
        (grant) => {
          if (this.state !== "lost") return grant.device.destroy(); // disposed while the request was out
          this.adopt(grant);
          this.set("ready");
          for (const waiter of this.waiting.splice(0)) waiter.resolve(grant);
        },
        () => {
          if (this.state !== "lost") return;
          if (attempt + 1 < RETRY_DELAYS_MS.length) this.recover(attempt + 1);
          else this.end("unavailable");
        },
      );
    }, RETRY_DELAYS_MS[attempt]);
  }

  /** There will be no device again: `state` is `"unavailable"` or `"disposed"`. */
  private end(state: "unavailable" | "disposed"): void {
    this.grant = null;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.set(state);
    const error = this.gone();
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }

  private set(state: DeviceState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener(state);
  }
}

/**
 * Requests the adapter and the device every sharer will use, from `gpu` (the page's `navigator.gpu` unless given).
 * Rejects when the browser gives no adapter or no device: the first request is tried once, so a machine whose WebGPU
 * can't start reaches the WebGL2 engine without a wait.
 */
export async function createSharedDevice(gpu: Gpu = (navigator as unknown as { gpu: Gpu }).gpu): Promise<SharedDevice> {
  return new HostDevice(gpu, await requestGrant(gpu));
}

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
