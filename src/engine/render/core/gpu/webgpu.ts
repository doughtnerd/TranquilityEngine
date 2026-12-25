/**
 * @internal The WebGPU objects the device's owner (`DeviceOwner.ts`) touches, as far as it touches them. The project
 * carries no WebGPU typings, so these are structural: the browser's `navigator.gpu`, `GPUAdapter` and `GPUDevice`
 * satisfy them, and so does a test's stand-in.
 */

/** A `GPUAdapter`, as far as the owner uses one. */
export interface GpuAdapter {
  readonly features: { forEach(visit: (feature: string) => void): void };
  readonly limits: object;
  requestDevice(descriptor: GpuDeviceDescriptor): Promise<GpuDevice>;
}

/** A `GPUDevice`, as far as the owner uses one. */
export interface GpuDevice {
  readonly queue: unknown;
  /** Settles when the device is lost, whatever the reason (`"destroyed"` when someone called `destroy`). */
  readonly lost: Promise<{ readonly reason?: string; readonly message?: string } | undefined>;
  destroy(): void;
  /**
   * `GPUDevice` is an event target: `"uncapturederror"` is dispatched for an error no error scope caught (a validation
   * error, an out-of-memory). Babylon adds its own listener the same way; neither replaces the other.
   */
  addEventListener(type: "uncapturederror", listener: (event: { readonly error?: { readonly message?: string } }) => void): void;
}

/** What a device is requested with. */
export interface GpuDeviceDescriptor {
  label: string;
  requiredFeatures: string[];
  requiredLimits: Record<string, number>;
}

/** `navigator.gpu`, as far as the owner uses it. */
export interface Gpu {
  requestAdapter(): Promise<GpuAdapter | null>;
}
