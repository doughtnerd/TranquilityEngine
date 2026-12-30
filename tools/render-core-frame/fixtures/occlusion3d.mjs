// The reference harness's occlusion fixture (task H8, milestone CM4; task D11c's oracle): ambient occlusion and contact
// shadows, on the shapes that catch a wrong one out: a crease, a gap, a thin post well before a wall, a floor seen at a
// grazing angle, and pebbles whose shadows only a contact shadow draws. The same grey light comes from everywhere, so what
// is darker in it is darker by occlusion alone. The harness's colour set turns occlusion off; the camera's script
// (scripts/KeepOcclusion.ts, the one file here written by hand beside the README) turns it on again every frame.
//
// Every other file under fixtures/occlusion3d/ is this script's:
//   node tools/render-core-frame/fixtures/occlusion3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; occlusion3d.test.mjs marches the rays.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, differencesOf, filesOf, hdrFile, lightNode, meshNode, node, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("occlusion3d/", import.meta.url));

/** The fixture's own tier: the harness's with contact shadows, its occlusion (high) kept; no reflections, no bounce, no shadow maps. */
export const TIER = tier("Occlusion", { ambientOcclusion: "high", contactShadows: true, ssr: "off", ssgi: "off" });

/** A camera near the floor, so the floor runs away from it at a grazing angle. */
export const LOW = Object.freeze({ ...CAMERA, position: [0, 0.9, -6], pitch: 4 });

/** How far occlusion reaches, metres (`PostProcessing.aoRadius`), and the contact shadows' length. */
export const RADIUS = 0.6;
export const CONTACT = 0.4;

const camera = () => {
  const n = cameraNode(LOW, { ambientOcclusion: true, aoRadius: RADIUS, aoIntensity: 1 });
  n.components.push({ type: "fixture.KeepOcclusion", data: {} });
  return n;
};

/** Light of one brightness from everywhere: a map whose every texel is a half. */
const GREY = "env/grey.hdr";
const grey = () => hdrFile(Uint8Array.from({ length: 16 * 8 * 4 }, (_, i) => 128), { width: 16, height: 8 });
const environment = () => node("environment", [{ type: "engine.Environment", data: { map: `asset:${GREY}`, intensity: 1, skybox: false } }]);

const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 0.9, 0.75, 1], intensity: 1.6, contactShadows: true, contactShadowLength: CONTACT }, { towards: [0.75, -0.55, 0.3] }),
  lightNode("lamp", { type: "point", color: [0.6, 0.75, 1, 1], intensity: 14, range: 8, contactShadows: true, contactShadowLength: CONTACT }, { position: [2.6, 0.9, -1.2] }),
];

/** The pebbles, small enough that no shadow map would show them: where each stands, and its size. */
export const PEBBLES = [[-1.6, -2.6, 0.14], [-0.7, -2.9, 0.1], [0.2, -2.4, 0.16], [0.9, -2.8, 0.12], [1.5, -1.9, 0.18], [-0.2, -1.4, 0.2], [0.9, -0.9, 0.2]];

const things = () => [
  // The floor runs 50 m each way: beside the wall it is seen out to a degree of the horizon.
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [10, 1, 10] }),
  meshNode({ name: "wall", mesh: "cube", material: "stone", position: [-3, 1.5, 4.1], scale: [9, 3, 0.2] }),
  meshNode({ name: "side", mesh: "cube", material: "stone", position: [-3.4, 1.5, 2.5], scale: [0.2, 3, 3] }),
  meshNode({ name: "post", mesh: "cube", material: "stone", position: [-0.2, 1, 2.2], scale: [0.05, 2, 0.05] }),
  // Two blocks 12 cm apart: the gap between them is nearly shut.
  meshNode({ name: "block-left", mesh: "cube", material: "stone", position: [-2.3, 0.35, 1.2], scale: [0.7, 0.7, 0.7] }),
  meshNode({ name: "block-right", mesh: "cube", material: "stone", position: [-1.48, 0.35, 1.2], scale: [0.7, 0.7, 0.7] }),
  ...PEBBLES.map(([x, z, size], i) => meshNode({ name: `pebble-${i + 1}`, mesh: "sphere", material: "stone", position: [x, size / 2, z], scale: [size, size, size] })),
];

export const materials = Object.freeze({ stone: { color: "#c0c0c0", roughness: 1, metalness: 0 } });

export const files = () => filesOf({ project: projectFile("occlusion", TIER), nodes: [camera(), environment(), ...lights(), ...things()], materials, more: { [GREY]: grey() } });

export const layoutProblems = () => outOfFrame(readScene(files()), ["block-left", "block-right", ...PEBBLES.map((_, i) => `pebble-${i + 1}`)], undefined, LOW);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("occlusion3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
