/**
 * Which Babylon meshes are warm-up draws (ADR 0080, 0816 §3): the hidden meshes the pipeline warmer (`warmUp.ts`)
 * draws so their pipelines compile before the scene needs them. A warm-up draw is drawn by every pass that could draw
 * its renderer, as Unreal's PSO precaching collects a component's pipelines for every mesh pass whatever is visible. So
 * no visibility rule applies to it: a pass that culls what it draws (a shadow map's caster size, a light's range, cone
 * or cube face, a cascade's box, the view) asks here and draws a warm-up draw anyway.
 *
 * The warmer marks what it makes; a mesh stops being one when it's disposed. Only warm-up draws are exempt: the
 * scene's own draws are culled as ever while the warm-up runs.
 *
 * Not public API.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";

const warm = new WeakSet<AbstractMesh>();
/** Marked meshes not yet disposed: none on most frames, when asking costs a comparison. */
let live = 0;

/** @internal `mesh` is a warm-up draw from now until it's disposed. */
export function markWarmDraw(mesh: AbstractMesh): void {
  if (warm.has(mesh)) return;
  warm.add(mesh);
  live++;
  mesh.onDisposeObservable.addOnce(() => {
    warm.delete(mesh);
    live--;
  });
}

/** @internal Whether `mesh` is a warm-up draw: no pass culls it. */
export function isWarmDraw(mesh: AbstractMesh): boolean {
  return live > 0 && warm.has(mesh);
}
