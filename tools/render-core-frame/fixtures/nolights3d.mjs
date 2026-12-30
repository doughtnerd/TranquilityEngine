// The reference harness's fixture of a scene with no light of its own (task H8, milestone CM4; tasks LE and LT's
// oracle): no Light and no Environment, so what is seen is the engine's one default rig (ADR 0277): the ambient light, the
// sun from above and in front, and the studio room, mirrored by smooth metal and soft on rough paint. The same rig lights
// every thumbnail and preview.
//
// Every file under fixtures/nolights3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/nolights3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; nolights3d.test.mjs works out what the rig shows.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, command, differencesOf, filesOf, meshNode, outOfFrame, projectFile, r3, readScene } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("nolights3d/", import.meta.url));

/** The roughness of the balls, from the left; the front row is metal, the back row paint. */
export const ROUGHNESS = [0.05, 0.3, 0.6, 1];

const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "floor", scale: [3, 1, 3] }),
  ...ROUGHNESS.flatMap((r, i) => ["metal", "paint"].map((kind, row) => meshNode({ name: `${kind}-r${r * 100}`, mesh: "sphere", material: `${kind}-r${r * 100}`, position: [r3(-2.25 + i * 1.5), row ? 1.9 : 0.65, row ? 1.6 : 0], scale: [1.2, 1.2, 1.2] }))),
  // A block turned so the camera sees a side the sun reaches and one it does not.
  meshNode({ name: "block", mesh: "cube", material: "paint-r60", position: [4.1, 0.8, 2.6], rotation: [-20, 0], scale: [1.4, 1.6, 1.4] }),
];

export const materials = Object.freeze({
  floor: { color: "#909090", roughness: 0.9, metalness: 0 },
  ...Object.fromEntries(ROUGHNESS.flatMap((roughness) => [[`metal-r${roughness * 100}`, { color: "#e6e6e6", roughness, metalness: 1 }], [`paint-r${roughness * 100}`, { color: "#b05a3c", roughness, metalness: 0 }]])),
});

export const files = () => filesOf({ project: projectFile("no lights"), nodes: [cameraNode(), ...things()], materials });

export const layoutProblems = () => {
  const scene = readScene(files());
  return outOfFrame(scene, scene.objects.filter((o) => o.name !== "floor").map((o) => o.name));
};

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("nolights3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
