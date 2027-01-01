// The reference harness's global illumination fixture (task H8, milestone CM4; task D8c's oracle): a closed box room with
// a red wall and a green one, 30 small lights that wash those two walls alone, and one glowing panel, which lights
// nothing without global illumination. The middle of the room has bounced light and the panel's, and little else. The
// Environment gives no light (a black map) and has an intensity of 1, which Babylon multiplies global illumination by
// (register K90) and the core does not. The harness's sets switch global illumination off; the camera's script (scripts/KeepGlobalIllumination.ts, the one file
// here written by hand beside the README) switches it on again.
//
// Every other file under fixtures/gi3d/ is this script's:
//   node tools/render-core-frame/fixtures/gi3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; gi3d.test.mjs gathers one bounce by ray.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, darkEnvironment, darkMap, differencesOf, filesOf, lightNode, meshNode, outOfFrame, projectFile, r3, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("gi3d/", import.meta.url));

/** The fixture's own tier, its default: the world's lighting and probes alone (low), with no history to wait for. */
export const TIER = tier("GI", { ambientOcclusion: "off", ssr: "off", ssgi: "off", globalIllumination: "low" });
/** The other one: the screen gather, traced reflections and the many-lights pass, all of which need TAA. */
export const GATHER = tier("GIGather", { ambientOcclusion: "off", ssr: "off", ssgi: "off", antialias: "taa", globalIllumination: "medium", tracedReflections: "medium", manyLights: "medium" });

/** The camera, inside the room. */
export const INSIDE = Object.freeze({ ...CAMERA, position: [0, 1.8, -4.4], pitch: 4 });

const camera = () => {
  const n = cameraNode(INSIDE);
  n.components.push({ type: "fixture.KeepGlobalIllumination", data: {} });
  return n;
};

/** 15 lights along each side wall, 0.4 m from it: they reach 1.5 m, so the wall and a strip beside it. */
const COLORS = [[1, 0.95, 0.85, 1], [1, 0.8, 0.6, 1], [0.8, 0.9, 1, 1]];
const lights = () => [-1, 1].flatMap((side) => Array.from({ length: 15 }, (_, i) => {
  const z = r3(-1.5 + (i % 5) * 1.3), y = [0.5, 1.5, 2.6][Math.floor(i / 5)];
  return lightNode(`${side < 0 ? "left" : "right"}-${i + 1}`, { type: "point", color: COLORS[i % 3], intensity: 1.6, range: 1.5 }, { position: [side * 2.6, y, z] });
}));

const box = (name, material, position, scale, rotation) => meshNode({ name, mesh: "cube", material, position, scale, rotation });
const things = () => [
  box("floor", "white", [0, -0.1, 0], [6.4, 0.2, 10.4]),
  box("ceiling", "white", [0, 3.6, 0], [6.4, 0.2, 10.4]),
  box("back", "white", [0, 1.75, 5.1], [6.4, 3.9, 0.2]),
  box("front", "white", [0, 1.75, -5.1], [6.4, 3.9, 0.2]),
  box("red-wall", "red", [-3.1, 1.75, 0], [0.2, 3.9, 10.4]),
  box("green-wall", "green", [3.1, 1.75, 0], [0.2, 3.9, 10.4]),
  box("panel", "glow", [0.4, 3.45, 3.2], [1.4, 0.1, 1]),
  box("tall-block", "white", [-0.8, 0.8, 2.6], [0.9, 1.6, 0.9], [20, 0]),
  box("low-block", "white", [1.1, 0.4, 1.2], [0.8, 0.8, 0.8], [-15, 0]),
  meshNode({ name: "mirror-ball", mesh: "sphere", material: "mirror", position: [1.3, 1.25, 1.2], scale: [0.9, 0.9, 0.9] }),
];

const paint = (color) => ({ color, roughness: 1, metalness: 0 });
export const materials = Object.freeze({ white: paint("#d8d8d8"), red: paint("#d02818"), green: paint("#28b030"), glow: { ...paint("#000000"), emission: "#ffe8c0", emissionIntensity: 12 }, mirror: { color: "#f0f0f0", roughness: 0.1, metalness: 1 } });

const project = () => {
  const p = projectFile("global illumination", TIER);
  p.graphics.tiers.push({ ...GATHER });
  return p;
};

export const files = () => filesOf({ project: project(), nodes: [camera(), darkEnvironment(), ...lights(), ...things()], materials, more: darkMap() });

export const layoutProblems = () => outOfFrame(readScene(files()), ["panel", "tall-block", "mirror-ball"], undefined, INSIDE);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("gi3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
