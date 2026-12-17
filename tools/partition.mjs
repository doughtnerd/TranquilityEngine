#!/usr/bin/env node
// Build a scene's world partition (ADR 0786 §1.3, T12) headless in Node, through the editor's own build
// (`src/editor/partition/build.ts`, what the World Partition panel's Build runs), for CI and the night-city bench.
//
//   node tools/partition.mjs <projectDir> [scene] [--out DIR] [--status]
//
// - Reads the project folder as the Node commands do (`readProject`), resolves the scene (prefab instances expanded,
//   overrides applied) and loads its models for their bounds; nothing is instantiated and no script runs. The
//   project's script sources are read only for the node names they spell (a `find("Lamp 12")` keeps that node an actor).
// - The settings are the scene's `settings.partition` (§1.1); a scene without them is refused.
// - Writes `partition.json`, `cells.mycocells` and `persistent.scene.json` to `<projectDir>/.myco/partition/<hash>/`
//   (the editor's cache, §1.3), or to `--out DIR`. Prints the report: cells, rows, actors, problems, and how many nodes
//   went static.
// - `--status` only prints whether the build in the output folder is of the scene as it is now (exit 1 when stale).
//
// The engine's TypeScript loads through the hooks in src/server/tsLoader.mjs, as `npm run export` and
// `tools/bake-lightmaps.mjs` do.
import * as nodeModule from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const hooks = new URL("../src/server/tsLoader.mjs", import.meta.url);
if (typeof nodeModule.registerHooks === "function") nodeModule.registerHooks(await import(hooks.href));
else nodeModule.register(hooks.href);
process.setSourceMapsEnabled?.(true);

const USAGE = "Usage: node tools/partition.mjs <projectDir> [scene, default scenes/main.scene.json] [--out DIR] [--status]";
const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || args.filter((a) => !a.startsWith("-")).length === 0) {
  console.log(USAGE);
  process.exit(args.length ? 0 : 2);
}
const statusOnly = args.includes("--status");
const outAt = args.indexOf("--out");
const outArg = outAt >= 0 ? args[outAt + 1] : undefined;
if (outAt >= 0 && !outArg) {
  console.error(USAGE);
  process.exit(2);
}
const [projectDir, scenePath = "scenes/main.scene.json"] = args.filter((a, i) => !a.startsWith("-") && !(outAt >= 0 && i === outAt + 1));

const src = (path) => import(new URL(`../src/${path}`, import.meta.url).href);
await src("myco.ts"); // registers every built-in Component, the plugins' too
await src("engine/models/install.ts"); // the model importer, for the meshes' bounds
const { Assets } = await src("engine/scene/Assets.ts");
const { readProject } = await src("node/projectFolder.ts");
const { resolveScene } = await src("engine/scene/resolvedScene.ts");
const { readPartitionSettings } = await src("engine/scene/partition/settings.ts");
const { buildPartition, partitionCacheFolder, partitionFiles, partitionHash, partitionStale, PARTITION_FILES } = await src("editor/partition/build.ts");
const { addHlods, inThreadHlodPorts } = await src("editor/partition/hlodBuild.ts");

const project = await readProject(projectDir);
Assets.clearSources();
Assets.addSource(project.assets);

const file = project.assets.get(scenePath);
if (!file) throw new Error(`No scene ${scenePath} in ${project.root}.`);
const problems = [];
const settings = readPartitionSettings(file.settings?.partition, problems);
for (const p of problems) console.warn(`warning: ${p}`);
if (!settings) {
  console.error(`${scenePath} has no partition settings (settings.partition, ADR 0786 §1.1).`);
  process.exit(2);
}
const scripts = [...project.scripts.values()];
const scene = resolveScene(scenePath);
const hash = partitionHash(scene, settings, scripts);
const out = outArg ? resolve(outArg) : join(project.root, ...partitionCacheFolder(hash).split("/"));

if (statusOnly) {
  const existing = await readFile(join(out, PARTITION_FILES.manifest), "utf8").then(JSON.parse, () => null);
  const stale = partitionStale(existing, hash);
  console.log(`${scenePath}: ${stale ? "stale" : "current"} (hash ${hash}, ${out})`);
  process.exit(stale ? 1 : 0);
}

const started = performance.now();
// HLOD proxies too when the settings name a description (ADR 0786 §2.2), built in this thread.
const { build, report: hlodReport } = await addHlods(await buildPartition({ scenePath, scene, settings, scripts }), inThreadHlodPorts());
for (const f of partitionFiles(build)) {
  const path = join(out, f.path);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, f.bytes);
}
const r = build.report;
console.log(`${scenePath}: ${r.cells} cells, ${r.drawRows} draw rows, ${r.colliderRows} collider rows, ${r.actorNodes} actor nodes, ${r.persistentNodes} persistent nodes, ${r.staticNodes.length} nodes went static`);
console.log(`  ${(build.archive.byteLength / 1024).toFixed(1)} KB of cells, layers: ${build.manifest.layers.map((l) => l || "(default)").join(", ")}; ${((performance.now() - started) / 1000).toFixed(1)} s`);
for (const l of hlodReport ?? []) console.log(`  HLOD ${l.layer} (${l.builder}): ${l.skipped ?? `${l.proxies} proxies, ${l.triangles} of ${l.sourceTriangles} triangles, ${(l.textureBytes / 1024).toFixed(1)} KB of atlases, ${(l.ms / 1000).toFixed(1)} s`}`);
for (const p of r.problems) console.log(`  problem: ${p.message}`);
console.log(`  wrote ${out}`);
