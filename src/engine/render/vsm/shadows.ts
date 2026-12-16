/**
 * `createVirtualShadows` (ADR 0782): composes the pool (`pool.ts`), the maps, the casters, the kernels and the counters
 * behind the `VirtualShadows` port (`index.ts`). Raw WebGPU, no Babylon. Internal: not public API.
 */
import type { GpuCommands } from "../gpuKernels/commands";
import type { GpuDevice } from "../gpuKernels/webgpu";
import type { VirtualShadows, VirtualShadowsOptions } from "./index";

/**
 * Virtual shadow maps on `device` (Babylon's, or any). `commands` carries uploads in the frame's order (the renderer's
 * `FrameCommands`; `ImmediateCommands` in tools and tests).
 */
export function createVirtualShadows(device: GpuDevice, commands: GpuCommands, options: VirtualShadowsOptions): VirtualShadows {
  void device;
  void commands;
  void options;
  throw new Error("virtual shadows: not built yet (ADR 0782 wave 1)");
}
