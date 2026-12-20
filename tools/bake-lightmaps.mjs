#!/usr/bin/env node
// Bake a scene's lightmaps (ADR 0690) headless in Node, through the editor's own orchestration
// (`src/plugins/lightmaps/editor/bake.ts`, what the Lighting panel's Bake runs) and the committed wasm bake core.
//
//   node tools/bake-lightmaps.mjs <projectDir> [scene] [--status | --licences | --uvs] [--threads N]
//
// - Reads the project folder as the Node commands do (`readProject`), instantiates the scene into an Editor World where
//   nothing runs (as the editor's scene tab and `npm run nav:bake` do). The bake first stores the lightmap UVs of every
//   model it bakes whose sidecar says `lightmapUVs: "auto"` (`<model>.lightmapuv` beside the model, ADR 0695 as amended;
//   generated inline with the xatlas the editor's import worker runs, only where missing or stale), as the editor does.
// - The tracing runs on a pool of worker threads (ADR 0790, `bakePool.ts`, `bake-lightmaps-worker.mjs`): one per core
//   (`os.availableParallelism()`) while half the free memory holds their scene copies (ADR 0808); `--threads N` sets it.
//   The texels are the ones one thread bakes.
// - `--uvs` only stores those lightmap UVs (no bake), so a project can commit them before or without a bake.
// - The settings are the scene file's `settings.lightmapping` (the Lighting panel's), and a mesh's data version for the
//   input hash is its file's size, as the panel's is, so the editor reads the bake as current.
// - Writes `<scene>.lightmaps/` and each `refresh: "baked"` light probe volume's `.lpv`. A volume whose `bakedData`
//   doesn't name its new file is listed: point it there in its scene or prefab file (this tool doesn't edit scenes).
// - `--status` only prints whether the committed bake matches the scene (the panel's "Lighting is out of date").
// - When the project has a `LICENSES.md` laid out like the tech demo's (a `## Third-party art` heading, or this tool's
//   block from an earlier run), its `<!-- lightmaps:begin -->` block is rewritten to list the bake's files.
//   `--licences` only does that, from the files on disk (after a bake made in the editor, say).
//
// Project scripts aren't loaded: the bake reads engine components only. The engine's TypeScript loads through the
// hooks in src/server/tsLoader.mjs, as `npm run export` and `npm run nav:bake` do.
import * as nodeModule from "node:module";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, freemem } from "node:os";
import { Worker } from "node:worker_threads";
import { dirname, join } from "node:path";

const hooks = new URL("../src/server/tsLoader.mjs", import.meta.url);
if (typeof nodeModule.registerHooks === "function") nodeModule.registerHooks(await import(hooks.href));
else nodeModule.register(hooks.href);
process.setSourceMapsEnabled?.(true);

const USAGE = "Usage: node tools/bake-lightmaps.mjs <projectDir> [scene, default scenes/main.scene.json] [--status | --licences | --uvs] [--threads N]";
const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || args.filter((a) => !a.startsWith("-")).length === 0) {
  console.log(USAGE);
  process.exit(args.length ? 0 : 2);
}
const statusOnly = args.includes("--status");
const licencesOnly = args.includes("--licences");
const uvsOnly = args.includes("--uvs");
const threadsAt = args.indexOf("--threads");
const threadsArg = threadsAt >= 0 ? Number(args[threadsAt + 1]) : null;
if (threadsArg !== null && !(Number.isInteger(threadsArg) && threadsArg > 0)) {
  console.error(`--threads takes a whole number above 0.\n${USAGE}`);
  process.exit(1);
}
const [projectDir, scenePath = "scenes/main.scene.json"] = args.filter((a, i) => !a.startsWith("-") && !(threadsAt >= 0 && i === threadsAt + 1));

const src = (path) => import(new URL(`../src/${path}`, import.meta.url).href);
await src("myco.ts"); // registers every built-in Component, the plugins' too
const { World } = await src("engine/core/World.ts");
const { instantiateDocument } = await src("engine/editor/index.ts");
const { Assets } = await src("engine/scene/Assets.ts");
const { readProject } = await src("node/projectFolder.ts");
const { setLightmapUvHost, memoryLightmapUvCache } = await src("engine/models/lightmapUv/cache.ts");
const { lightmapUvsFor } = await src("engine/models/lightmapUv/generate.ts");
const { sceneLightmapSettings } = await src("engine/render/lightmaps/settings.ts");
const { assetRefPath } = await src("editor/assetRefValues.ts");
const { bakeLightmaps, lightmapStatus } = await src("plugins/lightmaps/editor/bake.ts");
const { bakeThreads, pooledBakeCore } = await src("plugins/lightmaps/editor/bakePool.ts");
const { sceneInputs, staticSurfacesReady } = await src("plugins/lightmaps/editor/sceneInputs.ts");
const { lightmapsFolderOf } = await src("engine/scene/scenePath.ts");
const { probeVolumeBakePath } = await src("engine/render/probeVolume/files.ts");
const { normalizeAssetPath } = await src("engine/scene/assetPath.ts");
const { splitSpriteRef } = await src("engine/scene/importSettings.ts");
const { BUILTIN_PREFIX, storeLightmapUvs } = await src("engine/scene/models.ts");

const project = await readProject(projectDir);
const full = (path) => join(project.root, ...path.split("/"));
const sizes = new Map();
for (const f of project.files) sizes.set(f, (await stat(full(f))).size);
/** The panel's mesh version: the file's size in bytes ("" for built-in shapes). */
const meshVersion = (mesh) => String(sizes.get(assetRefPath(mesh)) ?? "");

Assets.clearSources();
Assets.addSource(project.assets);
/**
 * Writes a file, trying again for a few seconds while Windows holds it (a virus scanner or the search indexer opening
 * the files just written: EBUSY, EPERM or UNKNOWN), so a finished bake isn't lost to a moment's lock.
 */
async function writeHeld(path, data) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await writeFile(path, data);
    } catch (err) {
      if (attempt >= 20 || !["EBUSY", "EPERM", "UNKNOWN", "EACCES"].includes(err?.code)) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/** Stored lightmap UVs go to disk, and are served from then on (the model loads again with them). */
async function storeUvs(path, bytes) {
  if (!bytes) return rm(full(path), { force: true });
  const old = await readFile(full(path)).catch(() => null);
  if (!old || Buffer.compare(old, Buffer.from(bytes)) !== 0) {
    await writeFile(full(path), bytes);
    console.log(`  stored ${path} (${(bytes.length / 1024).toFixed(0)} KB)`);
  }
  Assets.addSource(Assets.fromObject({ [path]: `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}` }));
}
setLightmapUvHost({ generate: (source) => lightmapUvsFor(source), cache: memoryLightmapUvCache(), store: storeUvs });

const file = project.assets.get(scenePath);
if (!file) throw new Error(`No scene ${scenePath} in ${project.root}.`);
const problems = [];
const settings = sceneLightmapSettings(file.settings, problems);
for (const p of problems) console.warn(`warning: ${p}`);
const world = new World("editor", { ...project.settings, autoload: [] });
const sceneNode = World._runIn(world, () => instantiateDocument(world, file, scenePath, { onProblem: () => {} }));
await staticSurfacesReady(world, sceneNode); // a terrain's heights, which the input hash reads

if (statusOnly) {
  const inputs = sceneInputs(world, sceneNode, settings, meshVersion);
  const status = lightmapStatus(project.assets, scenePath, inputs.inputHash);
  console.log(`${scenePath}: ${status.state} (${inputs.renderers.length} static renderers, ${inputs.lights.length} baked/mixed lights, ${inputs.probeVolumes.length} baked probe volumes; hash ${inputs.inputHash})`);
  process.exit(status.state === "current" ? 0 : 1);
}

/** The model files the scene's lightmapped renderers use (what the bake stores lightmap UVs for). */
const bakedModels = () => [...new Set(sceneInputs(world, sceneNode, settings, meshVersion).renderers.filter((s) => s.renderer.receiveGI !== "lightProbes").map((s) => splitSpriteRef(normalizeAssetPath(s.renderer.mesh)).path).filter((m) => m && !m.startsWith(BUILTIN_PREFIX)))].sort();

/** Rewrite the `lightmaps` block of the project's LICENSES.md (see the head of this file) to list the bake's files. */
async function writeLicences() {
  const path = full("LICENSES.md");
  const text = await readFile(path, "utf8").catch(() => null);
  const begin = "<!-- lightmaps:begin -->", end = "<!-- lightmaps:end -->", anchor = "## Third-party art";
  const at = text?.indexOf(begin) ?? -1, to = text?.indexOf(end) ?? -1;
  if (text === null || (at < 0 && !text.includes(anchor))) return;
  const folder = lightmapsFolderOf(scenePath);
  const baked = (await readdir(full(folder)).catch(() => [])).sort().map((name) => `${folder}/${name}`);
  const volumes = sceneInputs(world, sceneNode, settings, meshVersion).probeVolumes.map((v) => probeVolumeBakePath(scenePath, v.node, v.bakedData));
  const uvs = [];
  for (const m of bakedModels()) if (await stat(full(m + ".lightmapuv")).catch(() => null)) uvs.push(m + ".lightmapuv");
  const note = (f) => (f.endsWith(".lightmapuv") ? `lightmap UVs of \`${f.slice(0, -".lightmapuv".length)}\` (xatlas, ADR 0695)` : f.endsWith(".json") ? "which atlas and where each lightmapped renderer samples, the settings and input hash" : f.endsWith(".lpv") ? "light probe volume traced by the lightmap baker (L1 SH, validity)" : /\/dir-\d+\.png$/.test(f) ? "lightmap atlas: dominant light direction" : "lightmap atlas: irradiance, RGBD");
  const rows = [...baked, ...new Set(volumes), ...uvs].map((f) => `| \`${f}\` | \`tools/bake-lightmaps.mjs\` | ${note(f)} |`);
  const block = [begin, `### Baked lighting (written by \`tools/bake-lightmaps.mjs\`, the engine's lightmap baker, ADR 0690)`, "", "| File | Made by | Notes |", "|---|---|---|", ...rows, end].join("\n");
  await writeFile(path, at >= 0 && to > at ? text.slice(0, at) + block + text.slice(to + end.length) : text.replace(anchor, `${block}\n\n${anchor}`));
  console.log(`  listed ${rows.length} files in LICENSES.md`);
}

if (uvsOnly) {
  for (const m of bakedModels()) console.log(`${m}: ${(await storeLightmapUvs(m)) ? "lightmap UVs stored" : "already current (or not auto)"}`);
  await writeLicences();
  process.exit(0);
}

if (licencesOnly) {
  await writeLicences();
  process.exit(0);
}

const lightmapProject = {
  name: project.root,
  canSave: true,
  files: project.files,
  folders: [...new Set(project.files.flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))))],
  assets: project.assets,
  async writeBinary(path, bytes) {
    await mkdir(dirname(full(path)), { recursive: true });
    await writeHeld(full(path), bytes);
  },
  async writeFile(path, text) {
    await mkdir(dirname(full(path)), { recursive: true });
    await writeHeld(full(path), text);
  },
  deleteFile: (path) => rm(full(path), { force: true }),
  deleteFolder: (path) => rm(full(path), { recursive: true, force: true }),
};

/** A worker thread of the pool, its port as `bakePool.ts`'s `BakePort` reads it (Node hands listeners the data). */
function startWorker() {
  const worker = new Worker(new URL("./bake-lightmaps-worker.mjs", import.meta.url));
  return {
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    addEventListener: (type, listener) => {
      if (type === "message") worker.on("message", (data) => listener({ data }));
      else if (type === "error") worker.on("error", (err) => listener({ type, message: err?.message ?? String(err) }));
      else worker.on("messageerror", () => listener({ type }));
    },
    terminate: () => void worker.terminate(),
  };
}
let threadsUsed = 0;
const core = pooledBakeCore(startWorker, (sceneBytes) => (threadsUsed = threadsArg ?? bakeThreads(availableParallelism(), sceneBytes, freemem())));

// The meta pass reads the surfaces' textures (JPEG and WebP too): sharp decodes them, no larger than the bake keeps them.
const { MAX_IMAGE_SIDE } = await src("plugins/lightmaps/editor/surfaceImages.ts");
const { default: sharp } = await import("sharp");
const decodeImage = async (bytes) => {
  const { data, info } = await sharp(bytes).resize(MAX_IMAGE_SIDE, MAX_IMAGE_SIDE, { fit: "inside", withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
};

const pointAt = [];
let last = 0;
const started = Date.now();
console.log(`Baking ${scenePath} with ${JSON.stringify(settings)}`);
const result = await bakeLightmaps({
  world,
  sceneNode,
  scenePath,
  settings,
  project: lightmapProject,
  meshVersion,
  core,
  decodeImage,
  onProgress: (p) => {
    const now = Date.now();
    if (now - last < 15000 && p.done !== p.total) return;
    last = now;
    console.log(`  ${p.stage} ${p.item + 1}/${p.items}: tile ${p.done}/${p.total}, ${(p.elapsedMs / 1000).toFixed(0)} s`);
  },
  useProbeBake: (volume, ref) => {
    if (normalizeAssetPath(String(volume.bakedData)) !== normalizeAssetPath(ref)) pointAt.push(`${volume.node.name} (${volume.node.id}): set bakedData to "${ref}" and refresh "baked"`);
    return null;
  },
});

const seconds = (Date.now() - started) / 1000;
console.log(`Baked ${result.lightmapped} renderers into ${result.file.atlases.length} atlases (${result.file.atlases.map((a) => `${a.width}×${a.height}`).join(", ")}): ${(result.rays / 1e6).toFixed(0)} M rays in ${seconds.toFixed(0)} s (${(result.rays / 1e6 / seconds).toFixed(2)} M rays/s, ${threadsUsed} threads).`);
for (const path of result.written) console.log(`  wrote ${path} (${((await stat(full(path))).size / 1024).toFixed(0)} KB)`);
for (const p of result.problems) console.log(`  note: ${p}`);
for (const p of pointAt) console.log(`  to do: ${p}`);
await writeLicences();
