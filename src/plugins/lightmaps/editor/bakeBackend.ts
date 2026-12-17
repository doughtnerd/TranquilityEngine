/**
 * Which lightmap baker runs where (ADR 0695, 0790): native in the desktop editor's page (Tauri commands, threaded with
 * rayon), the wasm module on a pool of Web Workers in a browser page (`bakePool.ts`: the page stays responsive and every
 * core but one traces), and the wasm module inline where there are no Workers (Node tests). `tools/bake-lightmaps.mjs`
 * hands the bake its own pool of Node worker threads instead.
 */
import { isTauri } from "../../../engine/platform/FileSystem";
import { loadWasmBakeCore, nativeBakeCore, type BakeCore } from "./bakeCore";
import { bakeThreads, pooledBakeCore } from "./bakePool";

/** The browser editor's pool: module Workers running `bakePoolWorker.ts`, one a core but one (the page keeps it). */
function browserPoolCore(): BakeCore {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return pooledBakeCore(
    () => new Worker(new URL("./bakePoolWorker.ts", import.meta.url), { type: "module" }),
    (sceneBytes) => bakeThreads(Math.max(1, (navigator.hardwareConcurrency || 2) - 1), sceneBytes, memory ? memory * 2 ** 30 : null),
  );
}

/** The baker for where the editor runs. */
export function loadBakeCore(): Promise<BakeCore> {
  if (isTauri()) return Promise.resolve(nativeBakeCore());
  if (typeof Worker === "function") return Promise.resolve(browserPoolCore());
  return loadWasmBakeCore();
}
