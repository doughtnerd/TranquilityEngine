/**
 * A GPU buffer made outside Babylon (a compute core's, on the same device), bound by Babylon draws as a storage buffer
 * (`WebGPUEngine.setStorageBuffer`). Babylon's `StorageBuffer` makes its own buffer; this wraps one that exists.
 *
 * Babylon binds a storage buffer's `DataBuffer.capacity` bytes (`webgpuCacheBindGroups.ts`: `resource.size =
 * dataBuffer.capacity`), and a `WebGPUDataBuffer` made from a resource alone has a capacity of 0: every bind group of a
 * draw that bound it was invalid ("Binding size … is zero"), so its render bundle failed and the draw showed nothing
 * (the virtual shadow receivers, ADR 0782: every lit mesh vanished from the view). The capacity is the buffer's size.
 *
 * Relies on Babylon internals (`WebGPUDataBuffer`, `capacity`, `references`): re-check on each Babylon upgrade. Not
 * public API (ADR 0010).
 */
import type { DataBuffer } from "@babylonjs/core/Buffers/dataBuffer.js";
import { WebGPUDataBuffer } from "@babylonjs/core/Meshes/WebGPU/webgpuDataBuffer.js";
import type { GpuBuffer } from "../gpuKernels/webgpu";

/** What a draw context binds: Babylon's `StorageBuffer` has the same `getBuffer`. */
export interface RawStorageBuffer {
  getBuffer(): DataBuffer;
}

/**
 * @internal `buffer` (a WebGPU `GPUBuffer`, which has its `size`) as a storage buffer Babylon draws bind whole. Its owner
 * destroys it: Babylon never releases it.
 */
export function rawStorageBuffer(buffer: GpuBuffer): RawStorageBuffer {
  const size = (buffer as { readonly size?: number }).size;
  if (!size) throw new Error("[myco] a storage buffer bound by Babylon draws needs its size (a GPUBuffer's `size`)");
  const data = new WebGPUDataBuffer(buffer, size);
  data.references = Infinity; // the owner's to destroy, whatever Babylon releases
  return { getBuffer: () => data };
}
