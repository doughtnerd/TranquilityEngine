// The reference harness's local shadows fixture (task H8, milestone CM4; tasks LP1 to LP4's oracle): a point light with
// a caster toward five of its six faces, a spot with hard shadows and one with soft ones (PCSS), a mover for each kind,
// and a back wall near the end of the point light's range, where a depth map has the least precision left. All three
// lights and every shadow they throw are in the frame, which shadows3d's local lights are not (ruling R78 held then).
//
// Every file under fixtures/localshadows3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/localshadows3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; localshadows3d.test.mjs finds the shadows on screen.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, command, differencesOf, filesOf, lightNode, meshNode, noEnvironment, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("localshadows3d/", import.meta.url));

/** The fixture's own tier: the harness's shadow tier with soft shadows, which the PCSS spot needs. */
export const TIER = tier("LocalShadows", { shadows: "medium", softShadows: true });

const WHITE = [1, 1, 1, 1];
const lights = () => [
  lightNode("Bulb", { type: "point", color: WHITE, intensity: 14, range: 5.5, castShadows: true, shadowQuality: "pcf" }, { position: [-1, 1.6, 2] }),
  lightNode("Hard", { type: "spot", color: [1, 0.85, 0.7, 1], intensity: 22, range: 6, spotAngle: 62, spotSoftness: 0.3, castShadows: true, shadowQuality: "pcf" }, { position: [3.1, 3.8, 0.6], towards: [0.05, -1, 0.1] }),
  lightNode("Soft", { type: "spot", color: [0.7, 0.85, 1, 1], intensity: 26, range: 6, spotAngle: 70, spotSoftness: 0.3, castShadows: true, shadowQuality: "pcss", sourceRadius: 0.12 }, { position: [5.6, 3.6, 4.4], towards: [-0.35, -1, 0] }),
];

/** What stands still and only receives: the floor and the room's walls. The partition also casts: Bulb stays in its bay. */
const room = () => [
  meshNode({ name: "floor", mesh: "plane", material: "plaster", scale: [3, 1, 3] }),
  meshNode({ name: "left-wall", mesh: "cube", material: "plaster", position: [-4.25, 1.5, 3], scale: [0.1, 3, 6] }),
  meshNode({ name: "back-wall", mesh: "cube", material: "plaster", position: [1.2, 1.5, 6.05], scale: [11, 3, 0.1] }),
  meshNode({ name: "partition", mesh: "cube", material: "plaster", position: [1.65, 1.5, 3], scale: [0.1, 3, 6], casts: true }),
];

const casters = () => [
  meshNode({ name: "caster-px", mesh: "cube", material: "paint", position: [0.3, 1.8, 2.3], rotation: [20, 0], scale: [0.35, 0.35, 0.35], casts: true }),
  meshNode({ name: "caster-nx", mesh: "sphere", material: "paint", position: [-2.4, 1.5, 2.3], scale: [0.6, 0.6, 0.6], casts: true }),
  meshNode({ name: "caster-pz", mesh: "cube", material: "paint", position: [-1.5, 1.7, 3.6], rotation: [30, 15], scale: [0.45, 0.45, 0.45], casts: true }),
  meshNode({ name: "caster-ny", mesh: "cube", material: "paint", position: [-0.7, 0.85, 1.8], rotation: [15, 0], scale: [0.42, 0.3, 0.42], casts: true }),
  meshNode({ name: "caster-nz", mesh: "sphere", material: "paint", position: [-1.3, 1.05, 0.95], scale: [0.35, 0.35, 0.35], casts: true }),
  meshNode({ name: "mover-point", mesh: "cube", material: "paint", position: [0.4, 1, 1.2], scale: [0.3, 0.3, 0.3], casts: true }),
  meshNode({ name: "hard-caster", mesh: "cube", material: "paint", position: [2.7, 1, 0.9], rotation: [35, 0], scale: [0.6, 0.6, 0.6], casts: true }),
  meshNode({ name: "mover-hard", mesh: "sphere", material: "paint", position: [3.7, 0.9, 0.4], scale: [0.5, 0.5, 0.5], casts: true }),
  meshNode({ name: "soft-post", mesh: "cube", material: "paint", position: [4.3, 0.9, 3.9], scale: [0.25, 1.8, 0.25], casts: true }),
  meshNode({ name: "soft-caster", mesh: "sphere", material: "paint", position: [5.3, 1.5, 3.4], scale: [0.7, 0.7, 0.7], casts: true }),
];

export const materials = Object.freeze({ plaster: { color: "#c8c8c8", roughness: 0.95, metalness: 0 }, paint: { color: "#c08050", roughness: 0.8, metalness: 0 } });

export const files = () => filesOf({ project: projectFile("local shadows", TIER), nodes: [cameraNode(), noEnvironment(), ...lights(), ...room(), ...casters()], materials });

export const layoutProblems = (all = files()) => {
  const scene = readScene(all);
  return outOfFrame(scene, scene.objects.filter((o) => /caster|mover|post/.test(o.name)).map((o) => o.name));
};

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("localshadows3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
