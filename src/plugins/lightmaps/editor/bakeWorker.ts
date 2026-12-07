// The lightmap bake worker (ADR 0695): a module Worker the browser editor spawns (`bakeWorkerCore.ts`,
// `new Worker(new URL("./bakeWorker.ts", import.meta.url), { type: "module" })`) that runs the wasm bake core for the
// page, so a bake never blocks the editor. The wasm module is fetched beside its glue on first use.
import { loadWasmBakeCore } from "./bakeCore";
import { serveBakeCore, type BakePort } from "./bakeWorkerCore";

serveBakeCore(self as unknown as BakePort, loadWasmBakeCore);
