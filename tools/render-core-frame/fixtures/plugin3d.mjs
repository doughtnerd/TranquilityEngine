#!/usr/bin/env node
// The reference harness's plugin surface fixture (task X7, ruling R157): a project plugin (ADR 0139) that brings a surface
// of its own, a shader asset with a vertex displacement (ADR 0106), and puts it on a renderer through its Component,
// beside a sphere of the plain lit material, under the cascaded sun on a plain ground. This script makes the project, the
// scene and the built-in materials of `fixtures/plugin3d/`; the plugin (`plugins/foil/`) and the README are written by hand.
//
//   node tools/render-core-frame/fixtures/plugin3d.mjs [--check]
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { STATIONS, baseNodes, baseProject, boxCorners, differencesOf, inFrame, json, materialFiles, place, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./plugin3d/", import.meta.url));

/** The camera: 3 m up, 8 m before the row, looking along +Z, 15° down (+X is the screen's right). */
export const CAMERA = Object.freeze({ position: [0, 3, -8], pitch: 15, fieldOfView: 50, aspect: 16 / 9, near: 0.1 });

/** The plugin's Component, as the scene names it. */
export const FOIL = "fixture.Foil";

/** The largest `bulge` of the row: how far a vertex may leave its shape, before the scale. */
export const BULGE_MOST = 0.06;

/**
 * The spheres: `[name, position, yaw, scale, the plugin's values or null]`. Every one's renderer names the built-in
 * material `under`, so a row the plugin did not reach shows it: magenta.
 */
const ROW = [
  ["plain", [-2.5, 0.75, 0.6], 0, [1.5, 1.5, 1.5], null],
  ["smooth", [-0.8, 0.75, -0.4], 0, [1.5, 1.5, 1.5], { tint: [0.56, 0.82, 0.54, 1], bulge: 0, metal: 0 }],
  ["rippled", [0.95, 0.85, 0], 0, [1.6, 1.6, 1.6], { tint: [0.94, 0.63, 0.44, 1], bulge: BULGE_MOST, metal: 0.5 }],
  ["mirrored", [2.6, 0.75, 0.8], 35, [-1.5, 1.5, 1.5], { tint: [0.47, 0.66, 0.94, 1], bulge: BULGE_MOST, metal: 0 }],
];

export const objects = () => ROW.map(([name, position, yaw, scale, foil]) => ({ name, position, rotation: [yaw, 0], scale, foil }));

export const FLOOR = Object.freeze({ position: [0, 0, 4], scale: [4, 1, 4] });

export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  for (const o of objects()) {
    const renderer = { type: "engine.MeshRenderer", data: { mesh: "builtin:sphere", material: `asset:materials/${o.foil ? "under" : "plain"}.material.json`, castShadows: true, receiveShadows: true } };
    nodes.push({ id: o.name, name: o.name, components: [transform(o.position, o.rotation, o.scale), renderer, ...(o.foil ? [{ type: FOIL, data: o.foil }] : [])] });
  }
  return { format: "myco.scene@5", nodes };
}

export const materials = () => materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 }, plain: { color: "#d8c27a", roughness: 0.6 }, under: { color: "#ff00ff", roughness: 1 } });
export const project = () => baseProject("Render core fixture: a plugin's surface 3D");

/** Every file the script makes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

/** Where the plain layout fails: an object, with its ripples, with a corner of its box outside the frame at a station. */
export function layoutProblems(list = objects()) {
  const problems = [];
  const r = 0.5 + BULGE_MOST;
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const o of list) if (!boxCorners([-r, -r, -r, r, r, r]).every((c) => inFrame(v, place(o, c), 0.03))) problems.push(`${s.name}: ${o.name} leaves the frame`);
  }
  return problems;
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[plugin3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[plugin3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[plugin3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
