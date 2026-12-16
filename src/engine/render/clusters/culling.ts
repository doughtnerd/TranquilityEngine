/**
 * The cluster scene and its culling (ADR 0781 §4): per view, instances against the planes, the smallest size and the
 * pyramid; the BVH one indirect dispatch a level, skipping slots whose parent error is already under a pixel; clusters
 * drawn where their own error is under a pixel or their finer group isn't resident; then binning (count, prefix sum,
 * scatter, arguments). Raw WebGPU on `render/gpuKernels/`, as `visibility/gpuCulling.ts`. Internal: not public API.
 *
 * Wave-1 task T5 fills this file and `kernels/*.ts` (one phase); T13 adds the late phase in wave 3. Until then
 * `createClusterScene` throws "not built". It composes `ClusterPool` (`pool.ts`) and `ClusterTables` (`tables.ts`), T4's.
 *
 * References: Bevy `cull_instances.wesl:40-74`, `cull_bvh.wesl:27-109`, `cull_clusters.wesl:27-92`, `cull_shared.wesl`
 * (MIT/Apache-2.0, `79896718`); meshoptimizer `demo/clusterlod.h:134-164` (the draw rules for groups and BVH nodes).
 */
import type { GpuCommands } from "../gpuKernels/commands";
import type { GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterScene, ClusterSceneOptions } from "./index";

/**
 * A cluster scene on `device` (Babylon's, or any). `commands` carries its uploads and buffer copies in the frame's
 * order (the renderer's `FrameCommands`; `ImmediateCommands` in tools and tests).
 */
export function createClusterScene(device: GpuDevice, commands: GpuCommands, options: ClusterSceneOptions): ClusterScene {
  void device;
  void commands;
  void options;
  throw new Error("createClusterScene: not built (ADR 0781 wave 1, T5)");
}
