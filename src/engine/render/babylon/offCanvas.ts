/**
 * ADR 0821 (gap 17): frames drawn off the canvas, so the canvas keeps the picture it shows.
 *
 * A quality tier's change compiles every material's shaders and pipelines again. The frames that do it draw in full
 * (the warm-up's batches, the graph in its new passes), with draws skipped while their pipelines compile. Unreal blocks
 * while it applies such a setting and the last image stays on screen; here the frames are drawn, off the canvas.
 *
 * On WebGPU the engine's main pass draws into a texture like the canvas's while this is on (a patch of Babylon's
 * `_startMainRenderPass`, `patches/`): the same format, size and sample counts, so every pipeline made is the one the
 * shown frame uses. The canvas's own texture isn't taken, and a canvas nothing draws to keeps its image (`ImageHold`).
 * Elsewhere pipelines compile inside the draw that needs them, nothing is skipped, and frames are shown as drawn.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";

/** Draw `engine`'s frames off its canvas from now on (`on`), or onto it again. Returns whether they are drawn off it. */
export function drawOffCanvas(engine: AbstractEngine, on: boolean): boolean {
  if (!engine.isWebGPU) return false;
  (engine as unknown as { _mycoOffCanvas?: boolean })._mycoOffCanvas = on;
  return on;
}
