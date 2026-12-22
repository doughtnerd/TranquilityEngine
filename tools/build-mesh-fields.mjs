#!/usr/bin/env node
// Build a project's mesh distance fields (ADR 0784 §1) headless in Node and store them beside each model as
// `<model>.sdf`, so the editor finds them current when it opens the project and builds nothing while a scene loads.
// A project the editor can't save (a sample shipped beside it) has no other way to get them: the editor builds each
// mesh's field on every start there.
//
//   node tools/build-mesh-fields.mjs <projectDir> [model ...] [--check] [--jobs N]
//
// - Reads the project folder as the Node commands do (`readProject`) and loads each model through the scene's own
//   loader (`loadModel`) with the hosts the editor installs (`src/editor/main.tsx`), the generators run in this process
//   instead of the import worker: LOD levels, lightmap UVs (read from `<model>.lightmapuv`; generated again only where
//   that file is out of date, and then not stored: `tools/bake-lightmaps.mjs --uvs` stores them) and mesh fields (the
//   committed wasm builder). So a field is built from the mesh the editor builds it from, under the key it computes,
//   and the loader itself writes the file (`withDistanceFields`, `distanceField/format.ts`). Cluster meshes aren't
//   built: no field reads them.
// - A model's file is rewritten only when its bytes change, and removed when no mesh of it takes a field any more.
//   Skinned and morphed meshes, meshes drawn only blended and empty ones take none (`fieldIneligibility`).
// - `model ...` limits the run to those project paths (`models/a.glb`); the default is every model in the project.
// - `--check` builds and writes nothing: it loads each model with a builder that refuses, and exits 1 when the editor
//   would build a field or write a file (a missing or out-of-date `.sdf`).
// - `--jobs N` runs N processes over the models (default: the cores, at most 4); a build takes seconds a mesh.
// - When the project has a `LICENSES.md` laid out like the tech demo's (a `## Third-party art` heading, or this tool's
//   block from an earlier run), its `<!-- mesh-fields:begin -->` block is rewritten to list the stored files, as
//   `tools/bake-lightmaps.mjs` lists the bake's.
//
// Project scripts aren't loaded. The engine's TypeScript loads through the hooks in src/server/tsLoader.mjs, as
// `npm run export` and `tools/bake-lightmaps.mjs` do.
import * as nodeModule from "node:module";
import { spawn } from "node:child_process";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hooks = new URL("../src/server/tsLoader.mjs", import.meta.url);
if (typeof nodeModule.registerHooks === "function") nodeModule.registerHooks(await import(hooks.href));
else nodeModule.register(hooks.href);
process.setSourceMapsEnabled?.(true);

const USAGE = "Usage: node tools/build-mesh-fields.mjs <projectDir> [model ...] [--check] [--jobs N]";
const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || args.filter((a) => !a.startsWith("-")).length === 0) {
  console.log(USAGE);
  process.exit(args.length ? 0 : 2);
}
const check = args.includes("--check");
/** One process of a `--jobs` run (the tool starts these itself): its share of the models, no summary of the whole. */
const share = args.includes("--share");
const jobsAt = args.indexOf("--jobs");
const jobsArg = jobsAt >= 0 ? Number(args[jobsAt + 1]) : null;
if (jobsArg !== null && !(Number.isInteger(jobsArg) && jobsArg > 0)) {
  console.error(`--jobs takes a whole number above 0.\n${USAGE}`);
  process.exit(2);
}
const [projectDir, ...only] = args.filter((a, i) => !a.startsWith("-") && !(jobsAt >= 0 && i === jobsAt + 1));

const src = (path) => import(new URL(`../src/${path}`, import.meta.url).href);
await src("myco.ts"); // registers every built-in kind's import settings section, as the editor has them
const { Assets } = await src("engine/scene/Assets.ts");
const { isModelPath, loadModel } = await src("engine/scene/models.ts");
const { DISTANCE_FIELD_SUFFIX } = await src("engine/scene/distanceField/types.ts");
const { readProject } = await src("node/projectFolder.ts");

const project = await readProject(projectDir);
const full = (path) => join(project.root, ...path.split("/"));
const all = project.files.filter((f) => isModelPath(f));
const unknown = only.filter((m) => !all.includes(m));
if (unknown.length) {
  console.error(`${project.root} has no model ${unknown.join(", ")} (paths are relative to the project, like ${all[0] ?? "models/a.glb"}).`);
  process.exit(2);
}
const models = only.length ? all.filter((m) => only.includes(m)) : all;
const sizeOf = (path) => stat(full(path)).then((s) => s.size, () => null);
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/** What the run leaves on disk: the project's stored files and their total, listed in its LICENSES.md where it keeps one. */
async function summary() {
  const stored = [];
  let total = 0;
  for (const model of all) {
    const size = await sizeOf(model + DISTANCE_FIELD_SUFFIX);
    if (size === null) continue;
    total += size;
    stored.push(model + DISTANCE_FIELD_SUFFIX);
  }
  console.log(`${stored.length} of ${all.length} models have stored fields: ${(total / (1024 * 1024)).toFixed(2)} MB`);
  await writeLicences(stored);
}

/** Rewrite the `mesh-fields` block of the project's LICENSES.md (see the head of this file) to list `stored`. */
async function writeLicences(stored) {
  const path = full("LICENSES.md");
  const text = await readFile(path, "utf8").catch(() => null);
  const begin = "<!-- mesh-fields:begin -->", end = "<!-- mesh-fields:end -->", anchor = "## Third-party art";
  const at = text?.indexOf(begin) ?? -1, to = text?.indexOf(end) ?? -1;
  if (text === null || (at < 0 && !text.includes(anchor)) || (at < 0 && !stored.length)) return;
  const rows = stored.map((f) => `| \`${f}\` | \`tools/build-mesh-fields.mjs\` | mesh distance fields of \`${f.slice(0, -DISTANCE_FIELD_SUFFIX.length)}\` (ADR 0784 §1) |`);
  const block = [begin, "### Mesh distance fields (written by `tools/build-mesh-fields.mjs`, the engine's mesh field builder, ADR 0784)", "", "| File | Made by | Notes |", "|---|---|---|", ...rows, end].join("\n");
  const next = at >= 0 && to > at ? text.slice(0, at) + block + text.slice(to + end.length) : text.replace(anchor, `${block}\n\n${anchor}`);
  if (next === text) return;
  await writeFile(path, next);
  console.log(`listed ${rows.length} files in LICENSES.md`);
}

// Several processes: each takes a share of the models, the largest files dealt out first so the shares are even.
const jobs = share ? 1 : Math.min(jobsArg ?? Math.min(availableParallelism(), 4), models.length);
if (jobs > 1) {
  const bySize = await Promise.all(models.map(async (m) => ({ m, size: (await sizeOf(m)) ?? 0 })));
  bySize.sort((a, b) => b.size - a.size);
  const shares = Array.from({ length: jobs }, () => []);
  bySize.forEach(({ m }, i) => shares[i % jobs].push(m));
  const started = performance.now();
  const codes = await Promise.all(
    shares.map((share) => new Promise((resolve) => spawn(process.execPath, [fileURLToPath(import.meta.url), projectDir, ...share, "--share", ...(check ? ["--check"] : [])], { stdio: "inherit" }).on("close", (code) => resolve(code ?? 1)))),
  );
  if (!check) await summary();
  console.log(`${((performance.now() - started) / 1000).toFixed(1)} s in ${jobs} processes`);
  process.exit(Math.max(...codes));
}

const { setLodHost, memoryLodCache } = await src("engine/models/lod/cache.ts");
const { generateLods } = await src("engine/models/lod/generate.ts");
const { setLightmapUvHost, memoryLightmapUvCache } = await src("engine/models/lightmapUv/cache.ts");
const { lightmapUvsFor } = await src("engine/models/lightmapUv/generate.ts");
const { setClusterHost, memoryClusterCache } = await src("engine/models/meshClusters.ts");
const { setDistanceFieldHost, memoryDistanceFieldCache } = await src("engine/models/distanceField/cache.ts");
const { buildMeshField } = await src("engine/models/distanceField/build.ts");
const { fieldIneligibility } = await src("engine/models/distanceField/meshFields.ts");

Assets.clearSources();
Assets.addSource(project.assets);

/** What loading the current model did: fields built (or, checking, refused), files written or removed, stale lightmap UVs. */
let run = { built: 0, stored: null, staleUvs: false };

/** The loader's store: the file beside the model, written when its bytes change and removed for null. Checking, it only notes the call. */
async function store(path, bytes) {
  run.stored = bytes ? bytes.length : 0;
  if (check) return;
  if (!bytes) return rm(full(path), { force: true });
  const old = await readFile(full(path)).catch(() => null);
  if (!old || Buffer.compare(old, Buffer.from(bytes)) !== 0) await writeFile(full(path), bytes);
}

setLodHost({ generate: generateLods, cache: memoryLodCache() });
setLightmapUvHost({ generate: (source) => ((run.staleUvs = true), lightmapUvsFor(source)), cache: memoryLightmapUvCache() });
setClusterHost({ generate: async () => null, cache: memoryClusterCache() });
setDistanceFieldHost({
  generate: (source, setting) => {
    run.built++;
    if (check) throw new Error("not built by --check");
    return buildMeshField(source, setting);
  },
  cache: memoryDistanceFieldCache(),
  store,
});

// The loader reports a build `--check` refused as a warning a mesh; the check's own line says it once.
if (check) {
  const warn = console.warn;
  console.warn = (...messages) => (/couldn't build .* distance field/.test(String(messages[0])) ? undefined : warn(...messages));
}

const started = performance.now();
let stale = 0;
for (const model of models) {
  run = { built: 0, stored: null, staleUvs: false };
  const at = performance.now();
  const stored = model + DISTANCE_FIELD_SUFFIX;
  const data = await loadModel(model);
  const skipped = new Map();
  let fields = 0;
  for (const mesh of data.meshes) {
    const why = fieldIneligibility(mesh);
    if (why) skipped.set(why, (skipped.get(why) ?? 0) + 1);
    else if (mesh.distanceField) fields++;
  }
  const left = [...skipped].map(([why, n]) => `${n} ${why}`).join(", ");
  const meshes = `${fields} of ${data.meshes.length} meshes${left ? ` (${left})` : ""}`;
  const uvs = run.staleUvs ? `; ${model}.lightmapuv is out of date (store it with tools/bake-lightmaps.mjs --uvs, then run this again)` : "";
  if (check) {
    const wrong = run.built > 0 || run.stored !== null;
    if (wrong) stale++;
    const what = run.built > 0 ? `the editor would build ${run.built} field${run.built === 1 ? "" : "s"}` : run.stored === 0 ? `the editor would remove ${stored}` : `the editor would write ${stored} again`;
    console.log(`${model}: ${wrong ? `STALE, ${what}` : `current, ${meshes}`}${uvs}`);
    continue;
  }
  const size = await sizeOf(stored);
  const did = run.built ? `built ${run.built}` : "nothing to build";
  console.log(`${model}: ${meshes}, ${did}, ${size === null ? "no file" : kb(size)}, ${((performance.now() - at) / 1000).toFixed(1)} s${uvs}`);
}
if (check) console.log(stale ? `${stale} of ${models.length} models need their fields built: node tools/build-mesh-fields.mjs ${projectDir}` : `${models.length} models: every stored field is current, the editor builds none`);
else if (!share) await summary();
if (!check) console.log(`${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(stale ? 1 : 0);
