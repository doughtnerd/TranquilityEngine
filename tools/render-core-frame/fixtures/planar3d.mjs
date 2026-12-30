// The reference harness's planar reflection fixture (task H8, milestone CM4; task D13c's oracle): a mirror floor and a
// mirror on the wall, with things that show what a mirrored view must get right: one standing on the floor, one leaning
// over it, one under it that the view must clip, one on a layer the view leaves out, and a patch of rougher metal.
//
// Every file under fixtures/planar3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/planar3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; planar3d.test.mjs follows every mirrored ray.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, command, darkEnvironment, darkMap, differencesOf, filesOf, lightNode, meshNode, node, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("planar3d/", import.meta.url));

/** The fixture's own tier: the harness's with two planar views; each probe asks for the camera's full size itself. */
export const TIER = tier("Planar", { planarReflections: 2, planarResolution: 1 });

/** The project's layers; the floor's mirrored view leaves `UNMIRRORED` out. */
export const LAYERS = ["Default", "Unmirrored"];
export const UNMIRRORED = 1;

const mirror = (name, position, rotation, data) => node(name, [{ type: "engine.PlanarReflectionProbe", data: { intensity: 1, refresh: "everyFrame", resolution: "full", influenceDepth: 0.05, ...data } }], { position, rotation });
const probes = () => [
  // A probe mirrors toward its node's +Z: up for the floor, toward the camera for the wall.
  mirror("floor-probe", [0, 0, 1], [0, -90], { size: [8, 8], cullingMask: ~(1 << UNMIRRORED) }),
  mirror("wall-probe", [2.5, 1.7, 4.2], [180, 0], { size: [2.4, 2.2] }),
];

const things = () => [
  meshNode({ name: "mirror-floor", mesh: "plane", material: "mirror", position: [0, 0, 1], scale: [0.8, 1, 0.8] }),
  // Its top face lies 1 cm over the floor's mirror, inside the probe's depth of 5 cm.
  meshNode({ name: "satin-patch", mesh: "cube", material: "satin", position: [-2.3, 0, 0], scale: [1.8, 0.02, 2] }),
  meshNode({ name: "wall", mesh: "cube", material: "wall", position: [0, 1.75, 5], scale: [9, 3.5, 0.2] }),
  meshNode({ name: "wall-mirror", mesh: "quad", material: "mirror", position: [2.5, 1.7, 4.2], scale: [2.4, 2.2, 1] }),
  meshNode({ name: "standing-box", mesh: "cube", material: "red", position: [-0.6, 0.6, 2.2], rotation: [25, 0], scale: [0.8, 1.2, 0.8] }),
  meshNode({ name: "floating-ball", mesh: "sphere", material: "yellow", position: [2.1, 1.1, 1.2], scale: [0.9, 0.9, 0.9] }),
  meshNode({ name: "tall-post", mesh: "cube", material: "green", position: [-2.6, 1.4, 2.6], scale: [0.25, 2.8, 0.25] }),
  meshNode({ name: "unmirrored-ball", mesh: "sphere", material: "blue", position: [0.4, 0.7, 0], scale: [0.7, 0.7, 0.7], layer: UNMIRRORED }),
  // Under the floor and out of the camera's view, between the mirrored eye and the mirror: a view with no clip shows it.
  meshNode({ name: "buried", mesh: "cube", material: "magenta", position: [0, -1.4, -4.1], scale: [2, 0.5, 0.5] }),
];

const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 1, 1, 1], intensity: 1.8 }, { towards: [-0.35, -0.7, 0.65] }),
  lightNode("lamp", { type: "point", color: [1, 1, 1, 1], intensity: 6, range: 10 }, { position: [0.5, 2.8, 3.4] }),
];

const paint = (color) => ({ color, roughness: 0.9, metalness: 0 });
export const materials = Object.freeze({
  mirror: { color: "#e0e0e0", roughness: 0.05, metalness: 1 }, satin: { color: "#e0e0e0", roughness: 0.35, metalness: 1 },
  wall: paint("#9aa4b4"), red: paint("#d83020"), yellow: paint("#f0c020"), green: paint("#30b050"), blue: paint("#2850e0"), magenta: paint("#ff20ff"),
});

export const files = () => filesOf({ project: projectFile("planar reflections", TIER, { render: { layers: LAYERS } }), nodes: [cameraNode(), darkEnvironment(), ...probes(), ...lights(), ...things()], materials, more: darkMap() });

export const layoutProblems = () => outOfFrame(readScene(files()), ["wall-mirror", "standing-box", "floating-ball", "tall-post", "unmirrored-ball", "satin-patch"]);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("planar3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
