// The reference harness's second lightmap scene (task H8, milestone CM4; task LM's oracle): baked light with a direction
// of its own on every object, a normal map that turns against it, a `baked` light, which must light nothing once the bake
// is there, and a `mixed` one, which must still. lightmap3d stays as it is: its directions all point up, and its present
// pictures are compared with earlier runs. Nothing is baked: the atlases are painted here with the engine's encoding.
//
// Every file under fixtures/lightmapdir3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/lightmapdir3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; lightmapdir3d.test.mjs works the light out.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../png.mjs";
import { images } from "./decals3d.mjs";
import { cameraNode, command, differencesOf, filesOf, json, lightNode, meshNode, noEnvironment, outOfFrame, projectFile, readScene, scale, unit } from "./lighting.mjs";
import { rgbd } from "./lightmap3d.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("lightmapdir3d/", import.meta.url));

/** The bake's folder: `<scene>.lightmaps`. */
export const BAKE = "scenes/main.lightmaps";

/** The atlas: 64 texels a side in 2 by 2 charts, its light divided by its scale. */
export const ATLAS = Object.freeze({ size: 64, cells: 2, scale: 2 });

/**
 * The lightmapped objects: `cell` their chart, `light` their irradiance, `from` the way their light comes from (its
 * length how much of it does; every other 4 by 4 square of the floor's chart takes `other`). `normal`: the one the
 * weight is baked for.
 */
export const CHARTS = Object.freeze({
  floor: { cell: [0, 0], light: [1.2, 1.2, 1.2], from: [0, 0.9, 0], other: [0.6, 0.3, 0], normal: [0, 1, 0] },
  "left-ball": { cell: [1, 0], light: [2.4, 1.4, 0.8], from: scale(unit([-1, 0.3, -0.2]), 0.95), normal: [0, 1, 0] },
  "front-ball": { cell: [0, 1], light: [0.8, 1.4, 2.4], from: scale(unit([0.2, 0.2, -1]), 0.95), normal: [0, 1, 0] },
  "ridged-ball": { cell: [1, 1], light: [1.6, 1.6, 1.6], from: scale(unit([0.8, 0.5, -0.8]), 0.95), normal: [0, 1, 0] },
});

const toByte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
/** One direction as `render/lightmaps/directional.ts` `encodeDirections` stores it. */
export function directionBytes(d, n) {
  const rgb = d.map((v) => toByte(v * 0.5 + 0.5)), stored = rgb.map((b) => b / 127.5 - 1);
  return [...rgb, Math.max(1, toByte(stored.reduce((s, v, i) => s + v * n[i], 0) * 0.5 + 0.5))];
}

/** The two atlases' texels, RGBA8, the top row first: `[light, directions]`. */
export function texels() {
  const { size, cells, scale: by } = ATLAS, side = size / cells, light = new Uint8Array(size * size * 4), direction = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const chart = Object.values(CHARTS).find((c) => c.cell[0] === Math.floor(x / side) && c.cell[1] === Math.floor(y / side)), odd = ((x >> 2) + (y >> 2)) % 2 === 1;
      light.set(rgbd(chart.light.map((v) => v / by)), (y * size + x) * 4);
      direction.set(directionBytes(odd && chart.other ? chart.other : chart.from, chart.normal), (y * size + x) * 4);
    }
  }
  return [light, direction];
}

/** `lightmaps.json` (`myco.lightmaps@1`). Its input hash is no bake's: the editor calls the bake out of date. */
const bake = () => ({
  format: "myco.lightmaps@1",
  settings: { directional: true, filtering: "bilinear" },
  inputHash: "0000000000000000",
  atlases: [{ width: ATLAS.size, height: ATLAS.size, light: "light-0.png", direction: "dir-0.png", scale: ATLAS.scale }],
  renderers: Object.fromEntries(Object.entries(CHARTS).map(([name, c]) => [name, { atlas: 0, scaleOffset: [1 / ATLAS.cells, 1 / ATLAS.cells, c.cell[0] / ATLAS.cells, c.cell[1] / ATLAS.cells] }])),
});

const more = { contributeGI: true };
const ball = (name, material, x) => meshNode({ name, mesh: "sphere", material, position: [x, 0.8, 0], scale: [1.6, 1.6, 1.6], more });
const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "grey", scale: [1.2, 1, 1.2], more }),
  ball("left-ball", "grey", -2.8),
  ball("front-ball", "grey", -0.8),
  ball("ridged-ball", "ridged", 1.2),
  // Not in the bake: what the live light alone gives.
  ball("plain-ball", "grey", 3.2),
];

const lights = () => [
  // Baked: strong and close, so that a renderer that draws it live shows it on every ball.
  lightNode("baked-lamp", { type: "point", color: [1, 0.2, 0.2, 1], intensity: 40, range: 12, bakeMode: "baked" }, { position: [0, 3, -3] }),
  lightNode("mixed-lamp", { type: "point", color: [0.3, 1, 0.4, 1], intensity: 6, range: 8, bakeMode: "mixed" }, { position: [3.6, 2.6, -1.8] }),
];

export const materials = Object.freeze({ grey: { color: "#c0c0c0", roughness: 0.9, metalness: 0 }, ridged: { color: "#c0c0c0", roughness: 0.9, metalness: 0, normalMap: "asset:textures/ridges.png" } });

export const files = () => {
  const [light, direction] = texels(), { width, height, rgba } = images.ridges;
  return filesOf({
    project: projectFile("directional lightmap"),
    nodes: [cameraNode(), noEnvironment(), ...lights(), ...things()],
    materials,
    more: {
      [`${BAKE}/lightmaps.json`]: json(bake()),
      [`${BAKE}/light-0.png`]: encodePng(ATLAS.size, ATLAS.size, light),
      [`${BAKE}/dir-0.png`]: encodePng(ATLAS.size, ATLAS.size, direction),
      "textures/ridges.png": encodePng(width, height, rgba),
      "textures/ridges.png.meta.json": json({ format: "myco.import@1", wrap: "repeat", filter: "linear", mipmaps: true }),
    },
  });
};

export const layoutProblems = () => outOfFrame(readScene(files()), ["left-ball", "front-ball", "ridged-ball", "plain-ball"]);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("lightmapdir3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
