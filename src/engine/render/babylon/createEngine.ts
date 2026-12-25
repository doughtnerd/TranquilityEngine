/**
 * @internal The one way a Babylon engine is made (ADR 0244): for a World's surface (`BabylonRenderer.create`)
 * and for every editor preview and thumbnail engine. WebGPU where the browser has it, with the adapter's
 * limits rather than WebGPU's minimums (a material with clustered lights, ADR 0079, cascaded shadows and
 * two-sided lighting passes more than the minimum 16 values between its stages). If WebGPU is advertised
 * but can't start (`initAsync` throws: a blocklisted adapter, a device that can't be made), it warns,
 * disposes the half-started engine and falls back to the WebGL2 engine, loaded only then: a game starts on
 * the slower backend rather than not at all.
 *
 * **Who makes the GPU device** (ADR 0827 ruling R14, ADR 0829, task C1). Babylon does, with one exception: a World's
 * surface (`worldSurface`) created while `Graphics.renderCore.cascades` is on draws on the render core's device
 * (`render/core/gpu/DeviceOwner.ts`), as its guest: the engine is made over the device the core's provider gives it
 * (the Babylon patch's `deviceProvider` option), at start and after a lost device, and never requests or destroys one.
 * Previews, thumbnails, the WebGL2 engine and every engine made with the switch off never take that path, and with
 * every switch off the core's module is not loaded.
 *
 * **`Graphics.deviceState`** (ADR 0833) follows a World's surface's device only, never a preview's or a thumbnail's: the
 * core's owner where it made the device (`followDeviceOwner`), else Babylon's own notifications, on WebGPU and WebGL2
 * alike (`followBabylonDevice`).
 */
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { limitBindGroups } from "./bindGroupLimit";
import { keepDrawBundles } from "./drawBundles";
import { renderCoreSwitches } from "../core/flags";
import type { SurfaceHandle } from "../feature/surfaceHandle";
import { htmlCanvasOf } from "../webSurface";
import { createDeviceProvider, type DeviceProvider } from "../core/gpu/DeviceOwner";
import { bindSharedDevice } from "./sharedDevice";
import { followDeviceOwner } from "../deviceState";
import { followBabylonDevice } from "./babylonDeviceState";

/** @internal How an engine draws. */
export interface EngineOptions {
  /** Multisampling (default on). */
  antialias?: boolean;
  /**
   * A canvas that stays transparent where nothing is drawn and keeps its drawing buffer (previews, which copy
   * it into 2D canvases). WebGPU canvases are always premultiplied-alpha and readable right after drawing.
   */
  transparent?: boolean;
  /**
   * The engine draws a World's surface, not a preview or a thumbnail. Only such an engine may draw on a GPU device
   * shared with the render core (`sharedDeviceOf`), and only when it is made while `Graphics.renderCore.cascades` is on.
   */
  worldSurface?: boolean;
}

/** @internal A Babylon engine drawing into `canvas`. Rejects only if neither WebGPU nor WebGL2 starts. */
export async function createEngine(surface: SurfaceHandle, options: EngineOptions = {}): Promise<AbstractEngine> {
  const canvas = htmlCanvasOf(surface); // the web host hands Babylon its canvas
  const antialias = options.antialias ?? true;
  if (await WebGPUEngine.IsSupportedAsync) {
    let gpu: WebGPUEngine | null = null;
    let shared: DeviceProvider | null = null;
    try {
      // The gate: the core's device only for a World's surface made with the cascades switch on.
      if (options.worldSurface && renderCoreSwitches.cascades) shared = await createDeviceProvider();
      // `deviceProvider` is the Babylon patch's option: Babylon, the guest, takes the adapter and device from it, now and after a loss.
      const sharing = shared ? { deviceProvider: shared.provide } : {};
      gpu = new WebGPUEngine(canvas, { antialias, adaptToDeviceRatio: false, setMaximumLimits: true, enableAllFeatures: true, ...sharing });
      await gpu.initAsync();
      keepDrawBundles(gpu);
      limitBindGroups(gpu);
      if (shared) bindSharedDevice(gpu, shared);
      if (shared) followDeviceOwner(gpu, shared);
      else if (options.worldSurface) followBabylonDevice(gpu);
      return gpu;
    } catch (err) {
      shared?.dispose(); // the core's device goes with the engine that couldn't start on it
      console.warn("[myco] WebGPU couldn't start; using WebGL2:", err);
      try {
        gpu?.dispose(); // its listeners and canvas hooks
      } catch {
        // A half-started engine may not dispose cleanly; the WebGL2 engine replaces it either way.
      }
    }
  }
  const { Engine } = await import("@babylonjs/core/Engines/engine.js");
  const engine = new Engine(canvas, antialias, { adaptToDeviceRatio: false, ...(options.transparent ? { alpha: true, preserveDrawingBuffer: true } : {}) });
  if (options.worldSurface) followBabylonDevice(engine);
  return engine;
}
