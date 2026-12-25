/**
 * @internal The web host's half of `SurfaceHandle` (ADR 0827 §2.5): the one module that turns a page canvas into a handle
 * and a handle back into a canvas. A handle here is the canvas itself under a brand (`render/feature/surfaceHandle.ts`),
 * so neither direction allocates. The Babylon backend (where it hands a canvas to Babylon) and the web entry points
 * (start-up, UI code that owns DOM canvases) call it; a native host never loads it.
 */
import type { SurfaceHandle } from "./feature/surfaceHandle";

export type WebCanvas = HTMLCanvasElement | OffscreenCanvas;

/** A canvas or an OffscreenCanvas (also in a worker) draws through `getContext` and is an event target; a native window handle is neither. */
function isWebCanvas(value: unknown): value is WebCanvas {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { getContext?: unknown; addEventListener?: unknown };
  return typeof v.getContext === "function" || typeof v.addEventListener === "function";
}

/** The handle of a page canvas (or an OffscreenCanvas): the same object. */
export function surfaceOf(canvas: WebCanvas): SurfaceHandle {
  return canvas as unknown as SurfaceHandle;
}

/** The canvas behind a handle this host made. Throws for a handle another host made (a native window). */
export function canvasOf(handle: SurfaceHandle): WebCanvas {
  if (!isWebCanvas(handle)) throw new Error("This surface handle was not made by the web host: it is not a canvas.");
  return handle;
}

/** The page canvas behind a handle (the DOM's: it has a style and takes events). Throws for an OffscreenCanvas or another host's handle. */
export function htmlCanvasOf(handle: SurfaceHandle): HTMLCanvasElement {
  const canvas = canvasOf(handle);
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) throw new Error("This surface handle is an OffscreenCanvas, not a page canvas.");
  return canvas as HTMLCanvasElement;
}
