// Where a committed wasm module comes from (ADR 0610): what a wasm-bindgen glue's `default({ module_or_path })` takes.
// Browsers fetch it by its URL (the glue streams and compiles it); Node, whose fetch has no file URLs (the dedicated
// server, tests, the CLIs), reads the file from disk. Every loader of a committed module (the animation core and its
// compiler, the tween module, the layout, visibility and input modules) asks here, so the rule lives in one place.
//
// The caller still writes `new URL("./wasm/<name>_bg.wasm", import.meta.url)` itself: that literal is what Vite finds
// to serve and bundle the file beside the module.

/** @internal The module at `url` for a glue's `module_or_path`: the URL itself, or its bytes read from disk for a `file:` URL. */
export async function wasmModuleSource(url: URL): Promise<URL | Uint8Array> {
  if (url.protocol !== "file:") return url;
  // A variable specifier keeps bundlers from pulling node:fs into web builds.
  const fsModule = "node:fs/promises";
  const { readFile } = (await import(/* @vite-ignore */ fsModule)) as { readFile(path: URL): Promise<Uint8Array> };
  return readFile(url);
}
