#!/usr/bin/env node
// The lightmap fixture (task D5a): a scene with a bake beside it (`scenes/main.lightmaps/`, ADR 0690 §6), so its
// lightmapped renderers draw from batches that bind an atlas and carry a rectangle. Nothing was baked: the atlases are
// painted here, each chart's square in the colour of its object with a darker check, as the RGBD bytes and directions the
// engine's own encoders give (`render/lightmaps/rgbd.ts`, `directional.ts`). This script makes every file of
// `fixtures/lightmap3d/` but its README.
//
//   node tools/render-core-frame/fixtures/lightmap3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1).
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { CAMERA, corners, differencesOf, json, place, projectJson, sceneHead, stations, transform, viewAt, writeFiles } from "./instances3d.mjs";
import { decodeSamples, encodeSamples } from "./terrain3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./lightmap3d/", import.meta.url));

/** The bake's folder: `<scene>.lightmaps`. */
export const BAKE = "scenes/main.lightmaps";

/**
 * The atlases: a directional one whose light is stored divided by its scale, and a flat one. `cells` squares a side,
 * one a chart.
 */
export const ATLASES = Object.freeze([
  Object.freeze({ size: 64, cells: 2, directional: true, scale: 4 }),
  Object.freeze({ size: 32, cells: 1, directional: false, scale: 1 }),
]);

/**
 * The objects. `chart`: its atlas, its cell and its light (linear, in the material's units); null: not lightmapped,
 * though it stands beside the others with their material and mesh.
 */
export function objects() {
  const o = (id, mesh, position, chart, scale = [1, 1, 1]) => ({ id, name: id, mesh, position, rotation: [0, 0], scale, chart });
  return [
    o("floor", "plane", [0, 0, 0], { atlas: 1, cell: [0, 0], light: [0.6, 0.6, 0.6] }, [2, 1, 2]),
    o("red-cube", "cube", [-3, 0.5, 0], { atlas: 0, cell: [0, 0], light: [6, 0.5, 0.5] }),
    o("green-cube", "cube", [-1, 0.5, 0], { atlas: 0, cell: [1, 0], light: [0.5, 6, 0.5] }),
    o("blue-sphere", "sphere", [1, 0.5, 0], { atlas: 0, cell: [0, 1], light: [0.5, 0.5, 6] }),
    o("plain-cube", "cube", [3, 0.5, 0], null),
  ];
}

// --- the bake --------------------------------------------------------------------------------------------------------

/** A chart's `[sx, sy, ox, oy]`: atlas UV = second UV × s + o; v 0 is the atlas's top row. */
export function rectangle(chart) {
  const s = 1 / ATLASES[chart.atlas].cells;
  return [s, s, chart.cell[0] * s, chart.cell[1] * s];
}

/** One linear colour as RGBD bytes (`rgbd.ts` `encodeRGBD`). */
export function rgbd(rgb) {
  const d = Math.min(255, Math.floor(Math.max(255 / Math.max(...rgb, 1e-7), 1))) / 255;
  return [...rgb.map((c) => Math.round(Math.min(1, (c * d) ** (1 / 2.2)) * 255)), Math.round(d * 255)];
}

/** Light from straight above (`directional.ts` `encodeDirections`, its normals up): x, y, z and the weight 1. */
const UP = [128, 255, 128, 255];

/** The chart that covers texel (x, y) of atlas `a`, or null. */
const chartAt = (a, x, y) => {
  const side = ATLASES[a].size / ATLASES[a].cells;
  return objects().find((o) => o.chart?.atlas === a && o.chart.cell[0] === Math.floor(x / side) && o.chart.cell[1] === Math.floor(y / side))?.chart ?? null;
};

/** Atlas `a`'s light texels (RGBA8, top row first): each chart's colour, every other 4 × 4 square at half of it. */
export function lightTexels(a) {
  const { size, scale } = ATLASES[a], out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const chart = chartAt(a, x, y), dim = ((x >> 2) + (y >> 2)) % 2 ? 0.5 : 1;
      out.set(rgbd(chart ? chart.light.map((c) => (c * dim) / scale) : [0, 0, 0]), (y * size + x) * 4);
    }
  }
  return out;
}

const png = (a, texels) => encodeSamples(ATLASES[a].size, ATLASES[a].size, 4, 8, texels);
const upTexels = (a) => Uint8Array.from({ length: ATLASES[a].size ** 2 * 4 }, (_, i) => UP[i % 4]);

/** `lightmaps.json` (`myco.lightmaps@1`). Its input hash is no bake's: the editor calls the bake out of date. */
export function bake() {
  return {
    format: "myco.lightmaps@1",
    settings: { directional: true, filtering: "bilinear" },
    inputHash: "0000000000000000",
    atlases: ATLASES.map((a, i) => ({ width: a.size, height: a.size, light: `light-${i}.png`, ...(a.directional ? { direction: `dir-${i}.png` } : {}), ...(a.scale !== 1 ? { scale: a.scale } : {}) })),
    renderers: Object.fromEntries(objects().filter((o) => o.chart).map((o) => [o.id, { atlas: o.chart.atlas, scaleOffset: rectangle(o.chart) }])),
  };
}

// --- the scene -------------------------------------------------------------------------------------------------------

/** The scene file's JSON. Every renderer takes part in baked lighting; the plain one alone has no entry in the bake. */
export function scene() {
  const nodes = sceneHead();
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.name, components: [transform(o.position, null, o.scale), { type: "engine.MeshRenderer", data: { mesh: `builtin:${o.mesh}`, material: "asset:materials/grey.material.json", castShadows: true, receiveShadows: true, contributeGI: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

/** Where the layout fails: an object that leaves the frame at a station, or two charts in one square. Returns sentences. */
export function layoutProblems(list = objects(), sts = stations()) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s, CAMERA);
    for (const o of list) if (o.mesh !== "plane" && !corners(o.mesh === "sphere" ? "ball" : "box").every((c) => v.inFrame(place(o, c)))) problems.push(`${s.name}: ${o.name} leaves the frame`);
  }
  const taken = new Map();
  for (const o of list) {
    if (!o.chart) continue;
    const key = `${o.chart.atlas}:${o.chart.cell}`;
    if (taken.has(key)) problems.push(`${o.name} and ${taken.get(key)} share a chart`);
    taken.set(key, o.name);
    if (o.chart.cell.some((c) => c >= ATLASES[o.chart.atlas].cells)) problems.push(`${o.name}'s chart is outside its atlas`);
  }
  return problems;
}

// --- the files -------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(projectJson("Render core fixture: lightmap 3D")));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("materials/grey.material.json", json({ format: "myco.material@1", color: "#b0b0b0", roughness: 0.8 }));
  out.set(`${BAKE}/lightmaps.json`, json(bake()));
  ATLASES.forEach((a, i) => {
    out.set(`${BAKE}/light-${i}.png`, png(i, lightTexels(i)));
    if (a.directional) out.set(`${BAKE}/dir-${i}.png`, png(i, upTexels(i)));
  });
  return out;
}

/** The files under `dir` that differ from what the script makes (a PNG is compared by its pixels). */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir, decodeSamples);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[lightmap3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[lightmap3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[lightmap3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
