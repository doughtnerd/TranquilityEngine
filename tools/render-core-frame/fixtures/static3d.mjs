#!/usr/bin/env node
// The reference harness's static-block fixture (task S0d-2, for D24; core-frame.md §3 f3): a World partition (ADR 0786
// §1) of 2 × 3 cells of static geometry, the near row's cells active (drawn as their static blocks) and the far rows'
// drawn as HLOD proxies (§2), under the cascaded sun on a plain ground. This script makes every file of
// `fixtures/static3d/` but its README: the project, the scene (with its `settings.partition`), the HLOD description
// and the materials.
//
//   node tools/render-core-frame/fixtures/static3d.mjs [--check]
//
// The partition build (`scenes/main.partition/`: `partition.json`, `cells.mycocells`, `persistent.scene.json`,
// `hlod.mycocells`) is not stored here: `npm run export` makes it in Node through the editor's own build
// (src/export/partitionNode.ts: `buildPartition`, then `addHlods` with `inThreadHlodPorts`; src/editor/partition/
// build.ts, hlodBuild.ts) and ships it beside the scene, which is what the player streams. Stored, it would be 2.7 MB,
// nearly all the proxies' mesh distance fields (`hlod/feeds.ts`). `partitionBuild` runs that same build here over the
// script's files held in memory, as `npm run partition` runs it (tools/partition.mjs), for the layout check and the
// test. The engine's TypeScript loads through src/server/tsLoader.mjs's hooks (clusters3d.mjs `engine`).
//
// The layout check (`expectedDraws`) takes the camera's distance to each cell by the streaming service's rule
// (scene/partition/service.ts `visit`, grid.ts `distanceToCell`: the loose box, horizontal in 2D) and runs the HLOD
// selection itself (render/hlod/selection.ts `HlodSelection`) over the build's manifest.
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { STATIONS, baseNodes, baseProject, boxCorners, differencesOf, engine, inFrame, json, materialFiles, place, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./static3d/", import.meta.url));

/** The camera: 7 m up, 15 m before the grid and 1.5 m to the right of its middle, looking along +Z, 20° down (+X is the screen's left). */
export const CAMERA = Object.freeze({ position: [-1.5, 7, -15], pitch: 20, fieldOfView: 55, aspect: 16 / 9, near: 0.1 });

/**
 * The partition (`settings.partition`, scene/partition/types.ts): cells of 10 m, one level, 2D; cells activate within
 * 12 m of the camera (its distance to the cell's loose box, the cell grown by half a cell each side) and load no further
 * (the far rows stay unloaded: their proxies stand in); the HLOD description beside the scene.
 */
export const PARTITION = Object.freeze({ enabled: true, cellSize: 10, loadRange: 12, activateRange: 12, levels: 1, is2D: true, physicsOrigin: [0, 0, 0], hlod: "asset:scenes/main.hlod.json" });

/** The HLOD description: one layer of merged proxies, one partition cell each, always loaded (hlod/types.ts). */
export const HLOD = Object.freeze({ layers: [{ name: "far", builder: "merged", cells: 1, loadRange: "always" }] });

/** The cells with content: x −1 and 0 (x −10 to 10), z 0 to 2 (z 0 to 30). */
export const CELLS = Object.freeze([0, 1, 2].flatMap((z) => [-1, 0].map((x) => [x, z])));

/** Each cell's objects, from its centre: three boxes and one mirrored cube (`[name, position, yaw, scale, material]`). */
const CONTENT = [
  ["low", [-2.5, 1, -2], 0, [2.5, 2, 2.5], "block-a"],
  ["long", [2.5, 0.75, 1.5], 25, [1.5, 1.5, 3], "block-b"],
  ["tower", [-1, 1.75, 2.8], 0, [1.2, 3.5, 1.2], "block-c"],
  ["mirrored", [2.5, 1, -2.6], 35, [-1.8, 1.8, 1.8], "block-d"],
];

/** The static objects: `{ id, name, cell, position, rotation, scale, material }` (every one a `builtin:cube`). */
export function objects() {
  const out = [];
  for (const [x, z] of CELLS) {
    const centre = [(x + 0.5) * PARTITION.cellSize, 0, (z + 0.5) * PARTITION.cellSize];
    for (const [name, p, yaw, scl, material] of CONTENT) {
      const id = `cell${x}_${z}-${name}`;
      out.push({ id, name: id, cell: `0,${x},${z}`, position: [centre[0] + p[0], p[1], centre[2] + p[2]], rotation: [yaw, 0], scale: scl, material });
    }
  }
  return out;
}

/** The floor: 60 × 60 m, kept with the persistent part (`engine.Streaming` `always`: it is larger than any cell). */
export const FLOOR = Object.freeze({ position: [0, 0, 10], scale: [6, 1, 6] });

export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  nodes.find((n) => n.id === "floor").components.push({ type: "engine.Streaming", data: { mode: "always" } });
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: `asset:materials/${o.material}.material.json`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", settings: { partition: { ...PARTITION } }, nodes };
}

export const materials = () => materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 }, "block-a": { color: "#c06a3a", roughness: 0.6 }, "block-b": { color: "#4f7fb5", roughness: 0.5 }, "block-c": { color: "#d8c27a", roughness: 0.7 }, "block-d": { color: "#7d5ba6", roughness: 0.5 } });
export const project = () => baseProject("Render core fixture: static blocks 3D");

/** Where the build goes (scene/partition/files.ts `partitionFolderOf`). */
export const BUILD_FOLDER = "scenes/main.partition";

// --- the files --------------------------------------------------------------------------------------------------------

/** The files that need no engine. */
export function plainFiles() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("scenes/main.hlod.json", json(HLOD));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

/**
 * The partition build, as `npm run export` makes it: of the fixture folder `dir` read as the export reads it
 * (`readProject`), or, without one, of the script's files held in memory. `{ files: Map(path under the scene's build
 * folder → bytes), build }`.
 */
export async function partitionBuild(dir = null) {
  const src = await engine();
  const { Assets } = await src("engine/scene/Assets.ts");
  const { resolveScene } = await src("engine/scene/resolvedScene.ts");
  const { readPartitionSettings } = await src("engine/scene/partition/settings.ts");
  const { readProject } = await src("node/projectFolder.ts");
  const { buildPartition, partitionFiles } = await src("editor/partition/build.ts");
  const { addHlods, inThreadHlodPorts } = await src("editor/partition/hlodBuild.ts");
  Assets.clearSources();
  if (dir) Assets.addSource((await readProject(dir)).assets);
  else Assets.addSource(Assets.fromObject(Object.fromEntries([...plainFiles()].map(([path, text]) => [path, JSON.parse(text)]))));
  const scenePath = "scenes/main.scene.json";
  const problems = [];
  const settings = readPartitionSettings(Assets.get(scenePath).settings.partition, problems);
  if (problems.length) throw new Error(`the partition settings: ${problems.join("; ")}`);
  const { build } = await addHlods(await buildPartition({ scenePath, scene: resolveScene(scenePath), settings, scripts: [] }), inThreadHlodPorts());
  return { files: new Map(partitionFiles(build).map((f) => [`${BUILD_FOLDER}/${f.path}`, Buffer.from(f.bytes)])), build };
}

/** Every file the script makes. */
export const files = plainFiles;

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

// --- the layout check -------------------------------------------------------------------------------------------------

/** Where the plain layout fails: an object with a corner outside the frame at a station (3 % of the half-size to spare). */
export function layoutProblems(list = objects()) {
  const problems = [];
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const o of list) if (!boxCorners([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]).every((c) => inFrame(v, place(o, c), 0.03))) problems.push(`${s.name}: ${o.name} leaves the frame`);
  }
  return problems;
}

/**
 * What each cell draws as the World settles with the camera at a station (the camera is the streaming source; a
 * station only turns it, so both draw alike): `{ cell key: "block" | "proxy" | "nothing" }`. A cell is active, its
 * static block shown, when its loose box is within `activateRange` of the camera (service.ts `visit`, grid.ts
 * `distanceToCell`); the HLOD selection (`HlodSelection.select`, every proxy loaded and ready, `hlodFadeFrames` 0 as the
 * harness's tiers set it) then says which proxies draw. `manifest`: the build's `partition.json`.
 */
export async function expectedDraws(manifest) {
  const src = await engine();
  const { distanceToCell, parseCellKey } = await src("engine/scene/partition/grid.ts");
  const { HlodSelection } = await src("engine/render/hlod/selection.ts");
  const settings = manifest.settings;
  const [x, y, z] = CAMERA.position;
  const active = manifest.cells.map((c) => distanceToCell(settings, parseCellKey(c.key), x, y, z) <= settings.activateRange);
  const selection = new HlodSelection({ settings, cells: manifest.cells, hlodCells: manifest.hlodCells, layers: HLOD.layers });
  selection.select({ cellShown: (i) => active[i], proxyReady: () => true }, 0);
  const out = {};
  manifest.cells.forEach((c, i) => (out[c.key] = active[i] ? "block" : "nothing"));
  manifest.hlodCells.forEach((h, i) => {
    if (selection.drawing(i)) out[h.key] = out[h.key] === "block" ? "block and proxy" : "proxy";
  });
  return out;
}

/** The draws the fixture is for: the near row (z 0) as static blocks, the far rows as proxies. */
export const WANTED = Object.freeze({ "0,-1,0": "block", "0,0,0": "block", "0,-1,1": "proxy", "0,0,1": "proxy", "0,-1,2": "proxy", "0,0,2": "proxy" });

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[static3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[static3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  const { build } = await partitionBuild();
  const r = build.report;
  console.log(`[static3d] wrote ${files().size} files to ${FIXTURE_DIR}; its build: ${r.cells} cells, ${r.drawRows} draw rows, ${r.staticNodes.length} static nodes, ${build.manifest.hlodCells.length} proxies; ${r.problems.map((p) => p.message).join("; ") || "no problems"}`);
  const draws = await expectedDraws(build.manifest);
  const wrong = Object.entries(WANTED).filter(([k, v]) => draws[k] !== v);
  for (const [k, v] of wrong) console.error(`[static3d] cell ${k} draws ${draws[k] ?? "nothing"}, not ${v}`);
  return wrong.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
