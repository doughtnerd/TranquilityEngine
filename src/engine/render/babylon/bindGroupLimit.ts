/**
 * Babylon 9.32 remembers every WebGPU bind group it ever made, by the ids of the buffers, samplers and textures in it, and
 * never forgets one: those of buffers and textures long freed stay for the page's life (ADR 0747). A quality tier switch
 * replaces most of them, and left some 10 MB behind each time.
 *
 * This starts that memory over once it has grown past `MOST_REMEMBERED`. Nothing drawn is lost: each draw holds its own
 * bind groups while nothing in them changed, and one that changed back to a forgotten set makes it again.
 *
 * Relies on Babylon internals (`WebGPUCacheBindGroups`): re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { WebGPUCacheBindGroups } from "@babylonjs/core/Engines/WebGPU/webgpuCacheBindGroups.js";

/** Draws' sets of bind groups made before it starts over: more than the tech demo draws with at once, several times. */
export const MOST_REMEMBERED = 8192;

/** Keep the bind groups Babylon remembers for `engine` (and any other: they share them) in bounds, from frame to frame. */
export function limitBindGroups(engine: Pick<AbstractEngine, "onEndFrameObservable">): void {
  engine.onEndFrameObservable.add(() => {
    if (WebGPUCacheBindGroups.Statistics.totalCreated > MOST_REMEMBERED) WebGPUCacheBindGroups.ResetCache();
  });
}
