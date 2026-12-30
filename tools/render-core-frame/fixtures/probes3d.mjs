// The reference harness's reflection probe fixture (task H8, milestone CM4; task D13b's oracle): two probes whose boxes
// overlap, one in a red room and one in a blue one, with metal balls well inside each, one between them, one outside
// both, and a metal bar that runs through both boxes. One probe corrects its reflections to its box, one does not.
//
// Every file under fixtures/probes3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/probes3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; probes3d.test.mjs works out what each ball mirrors.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, command, darkEnvironment, darkMap, differencesOf, filesOf, lightNode, meshNode, node, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("probes3d/", import.meta.url));

/** The fixture's own tier: the harness's with reflection probes (128-texel faces); no shadows. */
export const TIER = tier("Probes", { reflectionProbes: "low" });

const probe = (name, position, data) => node(name, [{ type: "engine.ReflectionProbe", data: { intensity: 1, refresh: "onLoad", blendDistance: 1, ...data } }], { position });
const probes = () => [
  probe("red-probe", [-2, 1.5, 1], { size: [5, 3, 6], boxProjection: false }),
  // The smaller of the two: it wins where they overlap, and fades to the other within 1 m of its side.
  probe("blue-probe", [1.8, 1.5, 1], { size: [4.6, 3, 6], boxProjection: true }),
];

const ball = (name, material, position, size = 1) => meshNode({ name, mesh: "sphere", material, position, scale: [size, size, size] });
const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [3, 1, 3] }),
  meshNode({ name: "red-wall", mesh: "cube", material: "red", position: [-4.6, 1.5, 1], scale: [0.2, 3, 6] }),
  meshNode({ name: "blue-wall", mesh: "cube", material: "blue", position: [4.2, 1.5, 1], scale: [0.2, 3, 6] }),
  meshNode({ name: "back-left", mesh: "cube", material: "orange", position: [-2.25, 1.5, 4.1], scale: [4.5, 3, 0.2] }),
  meshNode({ name: "back-right", mesh: "cube", material: "cyan", position: [2.05, 1.5, 4.1], scale: [4.1, 3, 0.2] }),
  meshNode({ name: "post", mesh: "cube", material: "white", position: [3.4, 1, 2.9], scale: [0.3, 2, 0.3] }),
  ball("red-ball", "mirror", [-2.4, 0.7, 0.4]),
  ball("middle-ball", "mirror", [0, 0.7, 0.4]),
  ball("blue-ball", "mirror", [2.1, 0.7, 0.4]),
  ball("rough-ball", "satin", [1.5, 0.55, 2.4]),
  ball("outside-ball", "mirror", [0.9, 0.4, -3], 0.7),
  meshNode({ name: "bar", mesh: "cube", material: "mirror", position: [-0.2, 0.15, -1.3], scale: [6.4, 0.3, 0.3] }),
];

const lights = () => [
  lightNode("red-lamp", { type: "point", color: [1, 1, 1, 1], intensity: 7, range: 9 }, { position: [-2, 2.7, 0.5] }),
  lightNode("blue-lamp", { type: "point", color: [1, 1, 1, 1], intensity: 7, range: 9 }, { position: [1.8, 2.7, 0.5] }),
];

const paint = (color) => ({ color, roughness: 0.9, metalness: 0 });
export const materials = Object.freeze({ stone: paint("#808080"), red: paint("#e02818"), orange: paint("#e8a030"), blue: paint("#2048e0"), cyan: paint("#30c8c0"), white: paint("#f0f0f0"), mirror: { color: "#f0f0f0", roughness: 0.05, metalness: 1 }, satin: { color: "#f0f0f0", roughness: 0.45, metalness: 1 } });

export const files = () => filesOf({ project: projectFile("reflection probes", TIER), nodes: [cameraNode(), darkEnvironment(), ...probes(), ...lights(), ...things()], materials, more: darkMap() });

export const layoutProblems = () => outOfFrame(readScene(files()), ["red-ball", "middle-ball", "blue-ball", "rough-ball", "outside-ball", "bar"]);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("probes3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
