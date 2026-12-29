#!/usr/bin/env node
// The reference harness's fade fixture (task X7, ruling R157): two crossfades held part-way. A model with two mesh
// levels fading from one mesh to the other (ADR 0542 §4), beside the same model held at each level; and a streamed cell
// of static geometry fading with the HLOD proxy that stands for it (ADR 0786 §2.1), beside a cell drawn whole and a cell
// drawn by its proxy; all under the cascaded sun on a plain ground. This script makes every file of
// `fixtures/lodfade3d/` but its README and its script (`scripts/HoldFades.ts`, which holds the fades).
//
//   node tools/render-core-frame/fixtures/lodfade3d.mjs [--check]
//
// The fixture runs on a quality tier of its own (`TIER`, project.json): the harness's own tiers turn both fades off. The
// partition's build and the model's coarser level are not stored: `npm run export` makes both (static3d.mjs, and the
// model's import settings), as `partitionBuild` and the model importer do here for the tests.
//
// The layout check takes the streaming source's distance to each cell by the service's rule (scene/partition/service.ts
// `visit`, grid.ts `distanceToCell`) and the group's screen height by the selection's (render/visibility/select.ts).
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { HARNESS_SHADOW_TIER_VALUES } from "../project.mjs";
import { STATIONS, baseNodes, baseProject, boxCorners, deg, differencesOf, engine, inFrame, json, materialFiles, place, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./lodfade3d/", import.meta.url));

/** The tier every set of the fixture runs on: the harness's shadow tier with both fades on, the cells' as slow as it goes. */
export const TIER = Object.freeze({ ...HARNESS_SHADOW_TIER_VALUES, name: "Fading", lodCrossfade: true, hlodFadeFrames: 32 });

/** The camera: 5.5 m up, 16 m before the row of cells, looking along +Z, 15° down (+X is the screen's right). */
export const CAMERA = Object.freeze({ position: [7, 5.5, -13], pitch: 15, fieldOfView: 55, aspect: 16 / 9, near: 0.1 });

// --- the model --------------------------------------------------------------------------------------------------------

/** The model: a knobbly ball, `radius` and its bumps round, `segments` around and `rings` from pole to pole. */
export const KNOB = Object.freeze({ path: "models/knob.obj", radius: 0.8, bump: 0.14, segments: 48, rings: 24 });

/** The model's import settings: one coarser level (a sixteenth of the triangles), nothing else made beside it. */
export const IMPORT = Object.freeze({
  format: "myco.import@1",
  lod: { levels: [{ ratio: 0.06, error: 0.3 }], attributes: false, permissive: true, lockBorders: false, pixelError: 1 },
  occluder: "none",
  lightmapUVs: "off",
  distanceField: "off",
});

/** The model's level 0 as OBJ: positions alone, the importer makes smooth normals. */
export function knobObj() {
  const { radius, bump, segments: n, rings: m } = KNOB;
  const f6 = (v) => (Math.abs(v) < 5e-7 ? "0" : String(+v.toFixed(6)));
  const lines = ["# A knobbly ball, made by tools/render-core-frame/fixtures/lodfade3d.mjs", "s 1"];
  const vertex = (theta, phi) => {
    const r = radius * (1 + bump * Math.sin(3 * theta) * Math.sin(phi) ** 3 * Math.cos(2 * phi));
    lines.push(`v ${[r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta)].map(f6).join(" ")}`);
  };
  vertex(0, 0);
  for (let i = 1; i < m; i++) for (let k = 0; k < n; k++) vertex((k / n) * 2 * Math.PI, (i / m) * Math.PI);
  vertex(0, Math.PI);
  const at = (ring, k) => 2 + (ring - 1) * n + (k % n);
  const last = 2 + (m - 1) * n;
  for (let k = 0; k < n; k++) lines.push(`f 1 ${at(1, k + 1)} ${at(1, k)}`);
  for (let r = 1; r < m - 1; r++) for (let k = 0; k < n; k++) lines.push(`f ${at(r, k)} ${at(r, k + 1)} ${at(r + 1, k + 1)}`, `f ${at(r, k)} ${at(r + 1, k + 1)} ${at(r + 1, k)}`);
  for (let k = 0; k < n; k++) lines.push(`f ${last} ${at(m - 1, k)} ${at(m - 1, k + 1)}`);
  return `${lines.join("\n")}\n`;
}

/** Every group's levels: level 0 while its screen height is at least 0.4, level 1 below that and never culled; its size given. */
export const LEVELS = Object.freeze([0.4, 0]);
export const SIZE = 1.6;

/**
 * The models: `[name, position, forceLevel]`. `fine` and `coarse` are held at a level, whole. `fading` stands past the
 * threshold, drawing level 1, until the script forces it to level 0 and stops its crossfade.
 */
export const GROUPS = Object.freeze([
  ["fine", [3.6, 1, -4], 0],
  ["fading", [6.6, 1, -4], -1],
  ["coarse", [9.6, 1, -4], 1],
]);

// --- the partition ----------------------------------------------------------------------------------------------------

/** The partition: cells of 6 m, one level, 2D; cells activate within 7 m of the source (to the loose box: half a cell more each side). */
export const PARTITION = Object.freeze({ enabled: true, cellSize: 6, loadRange: 7, activateRange: 7, levels: 1, is2D: true, physicsOrigin: [0, 0, 0], hlod: "asset:scenes/main.hlod.json" });

/** The HLOD description: one layer of merged proxies, one partition cell each, always loaded. */
export const HLOD = Object.freeze({ layers: [{ name: "far", builder: "merged", cells: 1, loadRange: "always" }] });

/** The streaming source, left of the row: the only source, so the camera streams nothing. */
export const SOURCE = Object.freeze([-2, 0, 3]);

/** The cells: `[x, what it shows]`, z 0, from x 0 to 18. */
export const CELLS = Object.freeze([[0, "whole"], [1, "fading"], [2, "proxy"]]);

/** Each cell's objects, from its centre: `[name, mesh, position, yaw, scale, material]`. */
const CONTENT = [
  ["box", "builtin:cube", [-1.4, 1, 0.8], 20, [1.6, 2, 1.6], "block-a"],
  ["ball", "builtin:sphere", [0.9, 0.9, -0.8], 0, [1.8, 1.8, 1.8], "block-b"],
  ["mirrored", "builtin:cube", [1.2, 0.6, 1.6], 35, [-1.2, 1.2, 1.2], "block-c"],
];

/** The static objects: `{ id, name, cell, mesh, position, rotation, scale, material }`. */
export function objects() {
  return CELLS.flatMap(([x, shows]) => CONTENT.map(([name, mesh, p, yaw, scale, material]) => ({
    id: `${shows}-${name}`,
    name: `${shows}-${name}`,
    cell: `0,${x},0`,
    mesh,
    position: [(x + 0.5) * PARTITION.cellSize + p[0], p[1], 0.5 * PARTITION.cellSize + p[2]],
    rotation: [yaw, 0],
    scale,
    material,
  })));
}

/** The floor: 60 × 60 m. */
export const FLOOR = Object.freeze({ position: [8, 0, 10], scale: [6, 1, 6] });

const ALWAYS = Object.freeze({ type: "engine.Streaming", data: { mode: "always" } });
const renderer = (mesh, material) => ({ type: "engine.MeshRenderer", data: { mesh, material: `asset:materials/${material}.material.json`, castShadows: true, receiveShadows: true } });

export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  nodes.find((n) => n.id === "floor").components.push(ALWAYS);
  for (const [name, position, forceLevel] of GROUPS) {
    nodes.push({ id: name, name, components: [transform(position), renderer(`asset:${KNOB.path}`, "knob"), { type: "engine.LODGroup", data: { levels: [...LEVELS], fade: "crossfade", fadeDuration: 0.3, forceLevel, size: SIZE } }, ALWAYS] });
  }
  nodes.push({
    id: "source",
    name: "source",
    components: [transform(SOURCE), { type: "engine.StreamingSource", data: { rangeScale: 1, priority: "normal", predict: 0 } }, { type: "fixture.HoldFades", data: { model: { $node: "fading" } } }, ALWAYS],
  });
  for (const o of objects()) nodes.push({ id: o.id, name: o.name, components: [transform(o.position, o.rotation, o.scale), renderer(o.mesh, o.material)] });
  return { format: "myco.scene@5", settings: { partition: { ...PARTITION } }, nodes };
}

export const materials = () => materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 }, knob: { color: "#d8c27a", roughness: 0.5 }, "block-a": { color: "#c06a3a", roughness: 0.6 }, "block-b": { color: "#4f7fb5", roughness: 0.5 }, "block-c": { color: "#7d5ba6", roughness: 0.5 } });
/** The longest a frame may be on the World's clock, seconds: so short that every frame is, and the one frame the script runs is the same length in every load. */
export const MAX_FRAME_TIME = 0.001;

export function project() {
  const base = baseProject("Render core fixture: fades 3D");
  return { ...base, time: { ...base.time, maxFrameTime: MAX_FRAME_TIME }, graphics: { tiers: [{ ...TIER }], defaultTier: TIER.name, autoDetect: false } };
}

/** Every file the script makes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("scenes/main.hlod.json", json(HLOD));
  out.set(KNOB.path, knobObj());
  out.set(`${KNOB.path}.meta.json`, json(IMPORT));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

/** Where the build goes (scene/partition/files.ts `partitionFolderOf`). */
export const BUILD_FOLDER = "scenes/main.partition";

/** The partition build of the fixture's folder, as `npm run export` makes it (static3d.mjs `partitionBuild`). */
export async function partitionBuild(dir = FIXTURE_DIR) {
  const src = await engine();
  const { Assets } = await src("engine/scene/Assets.ts");
  const { resolveScene } = await src("engine/scene/resolvedScene.ts");
  const { readPartitionSettings } = await src("engine/scene/partition/settings.ts");
  const { readProject } = await src("node/projectFolder.ts");
  const { buildPartition, partitionFiles } = await src("editor/partition/build.ts");
  const { addHlods, inThreadHlodPorts } = await src("editor/partition/hlodBuild.ts");
  Assets.clearSources();
  Assets.addSource((await readProject(dir)).assets);
  const scenePath = "scenes/main.scene.json";
  const problems = [];
  const settings = readPartitionSettings(Assets.get(scenePath).settings.partition, problems);
  if (problems.length) throw new Error(`the partition settings: ${problems.join("; ")}`);
  const { build } = await addHlods(await buildPartition({ scenePath, scene: resolveScene(scenePath), settings, scripts: [] }), inThreadHlodPorts());
  return { files: new Map(partitionFiles(build).map((f) => [`${BUILD_FOLDER}/${f.path}`, Buffer.from(f.bytes)])), build };
}

// --- the layout check -------------------------------------------------------------------------------------------------

/** Where the plain layout fails: an object outside the frame at a station, or a group on the wrong side of its threshold. */
export function layoutProblems(list = objects(), groups = GROUPS) {
  const problems = [];
  const r = KNOB.radius * (1 + KNOB.bump);
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const o of list) if (!boxCorners([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]).every((c) => inFrame(v, place(o, c), 0.03))) problems.push(`${s.name}: ${o.name} leaves the frame`);
    for (const [name, position] of groups) if (!boxCorners([-r, -r, -r, r, r, r]).every((c) => inFrame(v, place({ position, rotation: [0, 0], scale: [1, 1, 1] }, c), 0.03))) problems.push(`${s.name}: ${name} leaves the frame`);
  }
  for (const [name, position, force] of groups) {
    const distance = Math.hypot(...position.map((p, i) => p - CAMERA.position[i]));
    const height = SIZE / (2 * Math.tan(deg(CAMERA.fieldOfView) / 2) * distance);
    if (force < 0 && height >= LEVELS[0] * 0.9) problems.push(`${name}: its screen height ${height.toFixed(3)} is not well under ${LEVELS[0]}`);
  }
  return problems;
}

/**
 * Whether each cell can be held as `CELLS` says by the source's range alone: `{ cell key: { near, far } }`, whether it is
 * active with the source at its whole range, and kept with it at none (a cell goes past its range and a quarter cell).
 */
export async function cellReach() {
  const { distanceToCell, parseCellKey } = await (await engine())("engine/scene/partition/grid.ts");
  return Object.fromEntries(CELLS.map(([x]) => {
    const key = `0,${x},0`, d = distanceToCell(PARTITION, parseCellKey(key), ...SOURCE);
    return [key, { near: d <= PARTITION.activateRange, far: d <= PARTITION.cellSize / 4 }];
  }));
}

/** What `cellReach` must say: the first cell always there, the second to be let go and taken back, the third never. */
export const REACH = Object.freeze({ "0,0,0": { near: true, far: true }, "0,1,0": { near: true, far: false }, "0,2,0": { near: false, far: false } });

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[lodfade3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[lodfade3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  const { build } = await partitionBuild();
  const r = build.report;
  console.log(`[lodfade3d] wrote ${files().size} files to ${FIXTURE_DIR}; its build: ${r.cells} cells, ${r.drawRows} draw rows, ${build.manifest.hlodCells.length} proxies; ${r.problems.map((p) => p.message).join("; ") || "no problems"}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
