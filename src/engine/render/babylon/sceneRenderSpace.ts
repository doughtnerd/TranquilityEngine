/**
 * The render space a Babylon scene draws in (ADR 0786 §3.2): the World's (`render/renderOrigin.ts`), set by the renderer
 * that draws that World into the scene, for the scene's own passes (histories, cut detection) that hold render-space
 * values from frame to frame and know the scene, not the World. Internal: not public API.
 */
import type { Scene } from "@babylonjs/core/scene.js";
import type { RenderOriginFrame, RenderSpace } from "../renderOrigin";

const spaces = new WeakMap<Scene, RenderSpace>();

/** The renderer's: `scene` draws in `space`. */
export function setSceneRenderSpace(scene: Scene, space: RenderSpace): void {
  spaces.set(scene, space);
}

const AT_WORLD_ORIGIN: RenderOriginFrame = { x: 0, y: 0, z: 0, rebased: false, dx: 0, dy: 0, dz: 0, epoch: 0 };

/** This frame's render origin of what `scene` draws (the world origin for a scene no World's renderer drew yet). */
export function sceneOrigin(scene: Scene): RenderOriginFrame {
  return spaces.get(scene)?.frame ?? AT_WORLD_ORIGIN;
}
