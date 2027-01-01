/**
 * @internal The generated kernels' texts, host half (CM4, task KT; `native/render/crates/render-core/src/kernels/
 * texts.rs`). The core's module holds no module's WGSL: the four files are beside it, and one is fetched the first time
 * a pass of the core asks for it (`kernel_texts_wanted`), then handed over (`kernel_text`), once an instance. Until it
 * is there the core leaves those passes out, so nothing here is waited for. A file that does not load, or is not the
 * one this build was made with, is said by name and its module stays off.
 *
 * Imports nothing of the renderer. Called by `CoreHost.executeFrame`, on the page and in the worker alike.
 */
import { wasmModuleSource } from "../../wasm/moduleSource";
import type { CoreMemory } from "./CoreMemory";

/** The modules by their bit in `kernel_texts_wanted`, with the words a warning names them by and their file. */
const MODULES: readonly { readonly what: string; readonly file: () => URL }[] = [
  { what: "virtual shadow maps", file: () => new URL("./wasm/myco_render.vsm.wgsl", import.meta.url) },
  { what: "distance field", file: () => new URL("./wasm/myco_render.field.wgsl", import.meta.url) },
  { what: "many lights", file: () => new URL("./wasm/myco_render.lights.wgsl", import.meta.url) },
  { what: "global illumination", file: () => new URL("./wasm/myco_render.gi.wgsl", import.meta.url) },
];

/** By instance: the modules whose file is on its way or was answered, a bit each. */
const asked = new WeakMap<CoreMemory, number>();

/**
 * Starts the fetch of every text the core has come to want. Once a frame: one call into the module and no allocation
 * while it wants nothing new. A core with no such call (the worker build's page-side module) wants nothing.
 */
export function loadKernelTexts(memory: CoreMemory, warn: (message: string) => void): void {
  const call = memory.call.kernel_texts_wanted;
  if (!call) return;
  const wanted = call() >>> 0;
  if (wanted === 0) return;
  const before = asked.get(memory) ?? 0;
  const fresh = wanted & ~before;
  if (fresh === 0) return;
  asked.set(memory, before | fresh);
  for (let module = 0; module < MODULES.length; module++) {
    if (fresh & (1 << module)) void load(memory, module, warn);
  }
}

async function load(memory: CoreMemory, module: number, warn: (message: string) => void): Promise<void> {
  const { what, file } = MODULES[module]!;
  const url = file();
  let bytes: Uint8Array | null = null;
  let why = "it is not the file this build of the core was made with";
  try {
    bytes = await read(url);
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  try {
    if (memory.dead || hand(memory, module, bytes)) return;
    warn(`[myco] The render core's ${what} kernels did not load (${url.href}): ${why}. The module is off.`);
  } catch (err) {
    if (!memory.dead) console.error(`[myco] Handing the render core its ${what} kernels threw:`, err);
  }
}

async function read(url: URL): Promise<Uint8Array> {
  const source = await wasmModuleSource(url);
  if (!(source instanceof URL)) return source;
  const response = await fetch(source);
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** The file into the module, or that there is none (`null`); false when no text was taken. */
function hand(memory: CoreMemory, module: number, bytes: Uint8Array | null): boolean {
  const at = bytes && bytes.length > 0 ? memory.call.kernel_text_stage(bytes.length) >>> 0 : 0;
  if (at !== 0) new Uint8Array(memory.memory.buffer, at, bytes!.length).set(bytes!);
  const taken = memory.call.kernel_text(module, at, at === 0 ? 0 : bytes!.length) === 1;
  // The text is on the module's heap now, which may have grown: the views are looked at again.
  memory.sync();
  return taken;
}
