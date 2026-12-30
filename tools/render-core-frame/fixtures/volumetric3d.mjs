// The reference harness's volumetric fog fixture (task H8, milestone CM4; task D12a's oracle): a slatted roof that cuts
// the sun into shafts through even fog, a spot's cone under the closed half of the roof, and a coloured fog volume in the
// shafts. No noise, no blending with the frames before, fixed sample points: a frame is the same whenever it is taken.
//
// Every file under fixtures/volumetric3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/volumetric3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; volumetric3d.test.mjs marches the fog's light.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, differencesOf, filesOf, lightNode, meshNode, node, noEnvironment, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("volumetric3d/", import.meta.url));

/** The fixture's own tier: the harness's shadow tier with volumetric fog (medium's grid). */
export const TIER = tier("Volumetric", { shadows: "medium", volumetricFog: "medium" });

/** The camera, under the closed front of the roof, so no sunlit fog stands before the shafts. */
export const UNDER = Object.freeze({ ...CAMERA, position: [0, 1.9, -3], pitch: 2 });

const fogs = () => [
  // Even fog: under its base height fog has one density (heightFog.ts), and the base is over everything here.
  node("fog", [{ type: "engine.Fog", data: { mode: "none", heightFog: true, heightFogDensity: 0.1, heightFogBase: 20, heightFogFalloff: 1, volumetric: true, volumetricDistance: 40, albedo: [1, 1, 1, 1], anisotropy: 0.3, ambient: 0, temporal: false, volumetricSampling: "stable", noise: 0, wind: [0, 0, 0] } }]),
  node("volume", [{ type: "engine.FogVolume", data: { density: 1.2, color: [0.3, 1, 0.5, 1], falloff: 1, radius: 1.1, noise: 0, wind: [0, 0, 0], volumetricOnly: true } }], { position: [-1.6, 1, 3.4] }),
];

/** The slats' middles, across x: each 0.9 m wide, 0.8 m apart; the roof is closed from x = 1.5 on. */
export const SLATS = [-6.55, -4.85, -3.15, -1.45, 0.25];

const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "dark", scale: [4, 1, 4] }),
  meshNode({ name: "back", mesh: "cube", material: "dark", position: [0, 2, 9.1], scale: [16, 4, 0.2], casts: true }),
  ...SLATS.map((x, i) => meshNode({ name: `slat-${i + 1}`, mesh: "cube", material: "dark", position: [x, 4.1, 5], scale: [0.9, 0.2, 9], casts: true })),
  meshNode({ name: "roof", mesh: "cube", material: "dark", position: [4.75, 4.1, 5], scale: [6.5, 0.2, 9], casts: true }),
  meshNode({ name: "front-roof", mesh: "cube", material: "dark", position: [0, 4.1, -5], scale: [18, 0.2, 11], casts: true }),
  meshNode({ name: "pillar", mesh: "cube", material: "pale", position: [1.9, 1.5, 6], scale: [0.4, 3, 0.4], casts: true }),
];

const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 0.9, 0.7, 1], intensity: 7, castShadows: true, shadowArea: 40 }, { towards: [-0.25, -1, 0.1] }),
  lightNode("spot", { type: "spot", color: [0.5, 0.7, 1, 1], intensity: 200, range: 7, spotAngle: 40, spotSoftness: 0.3 }, { position: [4.1, 3.8, 4.5], towards: [-0.25, -1, -0.1] }),
];

const paint = (color) => ({ color, roughness: 0.95, metalness: 0 });
export const materials = Object.freeze({ dark: paint("#3a3a3a"), pale: paint("#b0b0b0") });

export const files = () => filesOf({ project: projectFile("volumetric fog", TIER), nodes: [cameraNode(UNDER), noEnvironment(), ...fogs(), ...lights(), ...things()], materials });

export const layoutProblems = () => outOfFrame(readScene(files()), ["pillar"], undefined, UNDER);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("volumetric3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
