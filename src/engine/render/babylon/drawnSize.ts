/**
 * The size a view draws at this frame, for whatever measures its detail in pixels (ADR 0821 gaps 35 and 38): the terrain's
 * patches, the water's grid, the mesh clusters, the clouds' march. A canvas camera's Babylon viewport is the whole canvas,
 * whatever the upscaler or dynamic resolution draws, so the canvas's size is the wrong one to measure error in; Unreal's
 * Nanite and landscape follow the screen percentage. The frame graph records each view's internal viewport
 * (`ViewportScale`, ADR 0780 §2.1) against its camera when it builds it; the viewport moves with dynamic resolution, so a
 * reader asking each frame gets this frame's size with nothing copied (and so no second computation of it).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { ViewportScale } from "./viewportScale";

const views = new WeakMap<Camera, ViewportScale>();

/** The frame graph: `camera` draws into `viewport` (called whenever it makes the view's viewport). */
export function recordDrawnView(camera: Camera, viewport: ViewportScale): void {
  views.set(camera, viewport);
}

/**
 * The pixels `camera`'s view is tall at this frame's internal size (the upscaler's, scaled by dynamic resolution), or
 * `fallback` for a camera no frame draws (a probe's or the editor's own, a frame not yet built). Ask once a frame.
 */
export function drawnHeight(camera: Camera | null | undefined, fallback: number): number {
  const viewport = camera ? views.get(camera) : undefined;
  return viewport ? viewport.height : fallback;
}

/** As `drawnHeight`, the width. */
export function drawnWidth(camera: Camera | null | undefined, fallback: number): number {
  const viewport = camera ? views.get(camera) : undefined;
  return viewport ? viewport.width : fallback;
}
