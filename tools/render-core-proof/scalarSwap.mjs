// Seam S7: scalar against SIMD, by two exports of the player. The coordinator builds the core's module twice:
// `native/render/build.mjs` writes the SIMD module to src/engine/render/core/wasm/ (committed), and with `--scalar` the same
// module without +simd128 to test-results/render-core/scalar/ under the same file names (never committed, never shipped).
// The runner exports the player once as it is, then (for `--core-build scalar`) once more into a folder of its own, and
// replaces the core's wasm in that second export with the scalar one. The engine has no loading hook for this.
//
// WHERE THE MODULE LIVES IN AN EXPORT. An export is the prebuilt player (dist/player/, Vite) plus the project's files
// (src/export/webBuild.ts). The player is built with `base: "./"` and a module a chunk loads by
// `new URL("./myco_render.wasm", import.meta.url)` is emitted as `assets/myco_render-<hash>.wasm`, as the visibility
// module is (`assets/myco_visibility_bg-<hash>.wasm`). So the file to replace is the one in the export's tree whose name is
// `myco_render` plus an optional `-<hash>` and `.wasm`. Only the `.wasm` differs between the builds: the wasm-bindgen glue
// (`myco_render.js`) is the same source, bundled into a chunk, so it is not copied. NOTHING LOADS THE CORE'S MODULE TODAY,
// so a current export has no such file: `planScalarSwap` then says so (`shipped: false`) and the runner records
// `coreModuleShipped: false` and fails a scalar run rather than measure the wrong thing. If a later build inlines the module
// (as Rapier's is) the swap cannot find it and says so; ship it as a file then.
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, posix } from "node:path";

/** The core's module among a player's files: `myco_render.wasm` or Vite's `myco_render-<hash>.wasm`, in any folder. */
export const CORE_WASM = /(^|\/)myco_render(-[A-Za-z0-9_-]+)?\.wasm$/;

/** Every file under `dir` as forward-slash paths relative to it, sorted. */
export function listFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), r);
      else out.push(r);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out.sort();
}

/**
 * The swap as a list: `exported` is the export's files and `scalar` the scalar folder's (both relative, forward slashes).
 * Returns `{ shipped, replace, problems }`: `replace` is `{ from, to }` pairs (a file of the scalar folder, and the
 * export's file it replaces); `shipped` is whether the export carries the module at all; `problems` says what stops a swap.
 */
export function planScalarSwap(exported, scalar) {
  const targets = exported.filter((f) => CORE_WASM.test(f));
  const sources = scalar.filter((f) => CORE_WASM.test(f));
  const problems = [];
  if (!targets.length) problems.push("the export carries no myco_render*.wasm: nothing loads the core's module yet, or it is inlined in a chunk (ship it as a file)");
  if (!sources.length) problems.push("the scalar folder has no myco_render.wasm: run `node native/render/build.mjs --scalar` first");
  if (sources.length > 1) problems.push(`the scalar folder has several modules: ${sources.join(", ")}`);
  if (problems.length) return { shipped: targets.length > 0, replace: [], problems };
  return { shipped: true, replace: targets.map((to) => ({ from: sources[0], to })), problems };
}

/** The sha256 (hex) of a file's bytes. */
export function fileHash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Replace the core's module in the export at `exportDir` with the scalar one from `scalarDir`. Returns what was done:
 * `{ shipped, replaced: [{ file, from, before, after }], problems }` (hashes, so the result file proves the swap).
 * Throws nothing for a plan with problems: the caller decides.
 */
export function applyScalarSwap(exportDir, scalarDir, { sourceHash = null } = {}) {
  const plan = planScalarSwap(listFiles(exportDir), listFiles(scalarDir));
  const replaced = [];
  // The scalar build records no hash.json; the module itself embeds the sources' hash as 16 raw bytes (render-wasm's
  // build.rs). A module that lacks the current sources' hash was built from other sources (or another ABI): refuse it.
  if (sourceHash && plan.replace.length) {
    const module = readFileSync(join(scalarDir, ...plan.replace[0].from.split(posix.sep)));
    if (!module.includes(Buffer.from(sourceHash, "hex"))) {
      return {
        shipped: plan.shipped,
        replaced,
        problems: [`the scalar module was built from other sources than the current ones (it does not embed source hash ${sourceHash}): run \`node native/render/build.mjs --scalar\``],
      };
    }
  }
  for (const { from, to } of plan.replace) {
    const target = join(exportDir, ...to.split(posix.sep));
    const source = join(scalarDir, ...from.split(posix.sep));
    const before = fileHash(target);
    copyFileSync(source, target);
    replaced.push({ file: to, from, before, after: fileHash(target) });
  }
  return { shipped: plan.shipped, replaced, problems: plan.problems };
}

/** The core's module in an export: its path (relative) and sha256, or null when the export carries none. */
export function shippedCoreModule(exportDir) {
  const file = listFiles(exportDir).find((f) => CORE_WASM.test(f));
  if (!file) return null;
  const path = join(exportDir, ...file.split("/"));
  return { file, sha256: fileHash(path), bytes: statSync(path).size };
}
