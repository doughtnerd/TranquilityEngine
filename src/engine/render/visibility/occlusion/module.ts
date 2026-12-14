/**
 * The committed `myco_visibility` module (ADR 0543, 0739), instantiated once per page or Node process and shared by the
 * occlusion core (`core.ts`) and shadow caster culling (`../casterCulling.ts`): fetched in browsers, read from disk in Node
 * (the dedicated server, tests). Not public API.
 */
import { wasmModuleSource } from "../../../wasm/moduleSource";

/** The module's exports and its memory. */
export interface VisibilityModule {
  readonly wasm: typeof import("./wasm/myco_visibility.js");
  readonly memory: WebAssembly.Memory;
}

let loading: Promise<VisibilityModule> | null = null;

/** @internal The module, instantiated on the first call. Rejects without WebAssembly SIMD: check `supportsSimd128` first. */
export function visibilityModule(): Promise<VisibilityModule> {
  return (loading ??= (async () => {
    const wasm = await import("./wasm/myco_visibility.js");
    const out = await wasm.default({ module_or_path: await wasmModuleSource(new URL("./wasm/myco_visibility_bg.wasm", import.meta.url)) });
    return { wasm, memory: out.memory };
  })());
}
