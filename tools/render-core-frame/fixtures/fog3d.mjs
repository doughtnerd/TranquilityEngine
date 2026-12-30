// The reference harness's fog fixture (task H8, milestone CM4; task D12b's oracle): the same row of blocks in four
// directions round the camera, each seen through its own fog: linear, exponential (which fades the background too),
// height fog lit by the sun with two fog volumes, and the exponential one again from inside an indoor zone. A World has
// one Fog, so a script (scripts/AtYaw.ts, the one file here written by hand beside the README) turns on the one of the
// direction the camera faces, and the fixture's stations are the four directions. All of it analytic: no froxels.
//
// Every other file under fixtures/fog3d/ is this script's:
//   node tools/render-core-frame/fixtures/fog3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; fog3d.test.mjs works out each block's fog.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, deg, differencesOf, filesOf, lightNode, meshNode, node, noEnvironment, outOfFrame, projectFile, r7, readScene } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("fog3d/", import.meta.url));

/** The camera, in the middle of the four rows. */
export const EYE = Object.freeze({ ...CAMERA, position: [0, 1.8, 0], pitch: 5, far: 300 });
export const BACKGROUND = [0.05, 0.1, 0.3, 1];

/** The four directions and what each shows. */
export const ROWS = Object.freeze({ linear: 0, exponential: 90, height: 180, indoor: -90 });

const camera = () => {
  const n = cameraNode(EYE);
  n.components.find((c) => c.type === "engine.Camera").data.backgroundColor = BACKGROUND;
  return n;
};

/** A point of a row's own space (x to the right, z away from the camera) in the World. */
const place = (yaw, [x, y, z]) => [x * Math.cos(deg(yaw)) + z * Math.sin(deg(yaw)), y, z * Math.cos(deg(yaw)) - x * Math.sin(deg(yaw))].map(r7);

const atYaw = (...yaws) => ({ type: "fixture.AtYaw", data: { yaws } });
const COLOR = [0.45, 0.6, 0.85, 1];
const fogs = () => [
  node("fog-linear", [{ type: "engine.Fog", data: { mode: "linear", color: COLOR, near: 5, far: 45 } }, atYaw(ROWS.linear)]),
  node("fog-exponential", [{ type: "engine.Fog", data: { mode: "exponential", color: COLOR, density: 0.045, affectsSkybox: true, skyboxFog: 0.7 } }, atYaw(ROWS.exponential, ROWS.indoor)]),
  node("fog-height", [{ type: "engine.Fog", data: { mode: "none", color: [1, 1, 1, 1], colorMode: "lit", heightFog: true, heightFogDensity: 0.12, heightFogBase: 0, heightFogFalloff: 0.7, anisotropy: 0.5 } }, atYaw(ROWS.height)]),
  // One round and thinning outward before the second block, one flat and even over the floor beyond it.
  node("volume-round", [{ type: "engine.FogVolume", data: { density: 0.9, color: [1, 0.35, 0.25, 1], falloff: 1, radius: 1.6 } }, atYaw(ROWS.height)], { position: place(ROWS.height, [-1.4, 1.6, 7]) }),
  node("volume-flat", [{ type: "engine.FogVolume", data: { density: 0.35, color: [0.3, 1, 0.45, 1], falloff: 0, radius: 1 } }, atYaw(ROWS.height)], { position: place(ROWS.height, [4, 0.5, 14]), rotation: [30, 0], scale: [5, 1, 3] }),
  // The camera is 0.8 of the way into it, and it keeps 0.1 of the fog.
  node("indoor", [{ type: "engine.IndoorFog", data: { size: [8, 4, 8], factor: 0.1, blendDistance: 2.5 } }, atYaw(ROWS.indoor)], { position: [0, 1.8, 0] }),
];

/** The blocks of a row: x, z and size; each stands on the floor. */
export const BLOCKS = [[2.2, 5, 1], [-1.4, 10, 1.6], [1.8, 18, 2.6], [-7, 30, 5], [9, 42, 7]];
const row = ([name, yaw]) => [
  ...BLOCKS.map(([x, z, size], i) => meshNode({ name: `${name}-block-${i + 1}`, mesh: "cube", material: i % 2 ? "white" : "dark", position: place(yaw, [x, size / 2, z]), rotation: [yaw, 0], scale: [size, size, size] })),
  // A blended pane, which fogs itself, before half of the third block.
  meshNode({ name: `${name}-pane`, mesh: "quad", material: "glass", position: place(yaw, [2.6, 1.4, 12]), rotation: [yaw, 0], scale: [2.4, 1.6, 1] }),
];

const things = () => [meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [40, 1, 40] }), ...Object.entries(ROWS).flatMap(row)];

const lights = () => [lightNode("sun", { type: "directional", color: [1, 0.92, 0.8, 1], intensity: 3 }, { towards: [0.45, -0.6, 0.7] })];

const paint = (color) => ({ color, roughness: 0.9, metalness: 0 });
export const materials = Object.freeze({ stone: paint("#6a6a6a"), dark: paint("#401810"), white: paint("#e8e8e8"), glass: { color: "#2060ff90", roughness: 0.9, metalness: 0, doubleSided: true } });

export const files = () => filesOf({ project: projectFile("fog"), nodes: [camera(), noEnvironment(), ...fogs(), ...lights(), ...things()], materials });

/** The fixture's stations, one a row. */
export const VIEWS = Object.entries(ROWS).map(([row, yaw]) => ({ name: yaw ? `yaw${yaw}` : "scene", yaw, pitch: 0, row }));

export const layoutProblems = () => VIEWS.flatMap((s) => outOfFrame(readScene(files()), [`${s.row}-pane`, ...BLOCKS.map((_, i) => `${s.row}-block-${i + 1}`)], [s], EYE));

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("fog3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
