/**
 * The size a view draws at this frame, for whatever measures its detail in pixels (ADR 0821 gaps 35 and 38): the water's
 * grid, the mesh clusters, the clouds' march. Not the terrain's patches: they are also its shadow casters, so a patch that
 * switches detail redraws the virtual shadow maps' pages under it, which cost more than the triangles saved (ADR 0821). A canvas camera's Babylon viewport is the whole canvas,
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

/**
 * The internal viewport `camera`'s view draws into (its allocated size, the largest it draws at, and this frame's), or
 * null for a camera no frame draws. For what allocates by the largest size and draws a part of it (ADR 0821 gap 38).
 */
export function drawnViewport(camera: Camera | null | undefined): ViewportScale | null {
  return (camera ? views.get(camera) : undefined) ?? null;
}
