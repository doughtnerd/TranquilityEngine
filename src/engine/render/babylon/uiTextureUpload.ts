// Internal (ADR 0075, 0120, 0561): a GUI texture's uploads on WebGPU — a canvas that reads back cheaply, and writing only
// the part a redraw touched. Babylon types stay inside this folder (ADR 0010).
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { flipRows, redrawnPixels, type PixelRect } from "../pixelRegions";

/**
 * On WebGPU, a GUI texture's update writes only the part its redraw touched (ADR 0075 notes). Babylon
 * GUI redraws only its invalidated rectangle, but its update copied the whole canvas with
 * `copyExternalImageToTexture`, which cost about 5–15 ms of GPU queue time per copy whatever its
 * size, and the pirates HUD's moving ship markers redraw it every other frame. Reading the redrawn
 * pixels back and writing them with `writeTexture` costs in proportion to their area. Anything the
 * shortcut can't do exactly (the first upload, a resize, a full redraw, mipmaps, premultiplied alpha,
 * WebGL2) goes through Babylon's own update.
 */
/** The bit of WebGPU's queue this uses (the project builds without WebGPU's type declarations). */
interface GPUQueueLike {
  writeTexture(destination: { texture: unknown; origin: { x: number; y: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number }): void;
}

/**
 * Make `create`'s GUI texture on a canvas whose 2D context reads back cheaply
 * (`willReadFrequently`) on WebGPU, where `uploadRedrawnPart` reads the redrawn pixels each redraw.
 * Chrome draws a canvas on the GPU until a few readbacks, then moves it to the CPU: that move took
 * about 440 ms of one frame when a pirates match's HUD first drew (ADR 0120). Created on the CPU,
 * readbacks are a copy from the start. Babylon makes the canvas in `DynamicTexture` with
 * `engine.createCanvas` and takes its context with a plain `getContext("2d")`, which returns the
 * context already made with this setting.
 */
export function readableCanvas<T>(engine: AbstractEngine, create: () => T): T {
  if (!engine.isWebGPU) return create();
  const original = engine.createCanvas;
  engine.createCanvas = ((width: number, height: number) => {
    const canvas = original.call(engine, width, height);
    try {
      (canvas as HTMLCanvasElement).getContext("2d", { willReadFrequently: true });
    } catch {
      /* a canvas without 2D (none in browsers): Babylon gets its own context */
    }
    return canvas;
  }) as AbstractEngine["createCanvas"];
  try {
    return create();
  } finally {
    engine.createCanvas = original;
  }
}

export function uploadRedrawnPart(adt: AdvancedDynamicTexture): void {
  const engine = adt.getScene()?.getEngine() as (AbstractEngine & { _device?: { queue: GPUQueueLike } }) | undefined;
  if (!engine?.isWebGPU || !engine._device) return;
  const device = engine._device;
  let pending: PixelRect | null = null;
  let flipped = new Uint8Array(0);
  // Called after layout, as the redraw starts: the invalidated rectangle is final then.
  adt.onBeginRenderObservable.add(() => {
    const r = (adt as unknown as { _invalidatedRectangle: { left: number; top: number; width: number; height: number } | null })._invalidatedRectangle;
    const size = adt.getSize();
    pending = r ? redrawnPixels(r, size.width, size.height) : null;
  });
  const full = adt.update.bind(adt);
  adt.update = (invertY?: boolean, premulAlpha?: boolean, allowGPUOptimization?: boolean) => {
    const rect = pending;
    pending = null;
    const internal = adt.getInternalTexture();
    const gpu = (internal as unknown as { _hardwareTexture?: { underlyingResource?: unknown } } | null)?._hardwareTexture?.underlyingResource;
    const size = adt.getSize();
    if (!rect || !internal || !gpu || !internal.isReady || internal.generateMipMaps || premulAlpha || internal.width !== size.width || internal.height !== size.height) {
      full(invertY, premulAlpha, allowGPUOptimization);
      return;
    }
    const rowBytes = rect.width * 4;
    let pixels: Uint8ClampedArray | Uint8Array = adt.getContext().getImageData(rect.x, rect.y, rect.width, rect.height).data;
    let y = rect.y;
    if (invertY) {
      pixels = flipped = flipRows(pixels, rowBytes, rect.height, flipped);
      y = size.height - rect.y - rect.height;
    }
    device.queue.writeTexture({ texture: gpu, origin: { x: rect.x, y } }, pixels, { bytesPerRow: rowBytes, rowsPerImage: rect.height }, { width: rect.width, height: rect.height });
  };
}
