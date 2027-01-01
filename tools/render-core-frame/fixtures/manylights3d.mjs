// The reference harness's many lights fixture (task D8c2, milestone CM4): a closed room of 64 lights on a tier that
// samples them. 48 small ones stand before the back wall, so most pixels of it have several; 12 spots of the ceiling cast
// shadows and shine through even fog; 4 more points stand by the ball and the glass. What the sampled lights' pass does
// not shade itself is in the frame too: a ball with a clear coat, and a sheet of glass before the wall.
//
// Every file under fixtures/manylights3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/manylights3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; manylights3d.test.mjs counts the lights a pixel has.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, differencesOf, filesOf, lightNode, meshNode, node, noEnvironment, outOfFrame, projectFile, r3, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("manylights3d/", import.meta.url));

/** The fixture's own tier: the many lights and what they need (TAA), the fog's grid, shadow maps for the loop's lights. */
export const TIER = tier("ManyLights", { ambientOcclusion: "off", ssr: "off", ssgi: "off", antialias: "taa", shadows: "medium", volumetricFog: "medium", manyLights: "medium" });
/** The same without the pass: each light in the colour pass's own loop, so its picture is what the sampled one tends to. */
export const LOOP = tier("EveryLight", { ...TIER, manyLights: "off" });
/** With the pass, whose rays read the virtual shadow maps of the ceiling's lamps (K120, K133). */
export const PAGES = tier("ManyLightsPages", { ...TIER, virtualShadows: true });

/** The camera, inside the room. */
export const INSIDE = Object.freeze({ ...CAMERA, position: [0, 1.8, -4.4], pitch: 4 });

const COLORS = [[1, 0.95, 0.85, 1], [1, 0.55, 0.3, 1], [0.45, 0.7, 1, 1], [0.6, 1, 0.6, 1], [1, 0.45, 0.7, 1]];

/** 8 by 6 small lights 0.5 m before the back wall: each reaches 1.4 m, so a pixel of the wall has several. */
const wall = () => Array.from({ length: 48 }, (_, i) => lightNode(`wall-${i + 1}`, { type: "point", color: COLORS[(i * 3 + (i >> 3)) % COLORS.length], intensity: 0.7, range: 1.4 }, { position: [r3(-2.625 + (i % 8) * 0.75), r3(0.35 + (i >> 3) * 0.55), 4.5] }));
/** 3 by 4 spots under the ceiling, straight down, that cast shadows. */
const ceiling = () => Array.from({ length: 12 }, (_, i) => lightNode(`ceiling-${i + 1}`, { type: "spot", color: COLORS[i % 3], intensity: 9, range: 5, spotAngle: 46, spotSoftness: 0.4, castShadows: true }, { position: [r3(-1.9 + (i % 3) * 1.9), 3.4, r3(-1.5 + Math.floor(i / 3) * 1.6)], towards: [0, -1, 0.05] }));
/** Two on each side, by the ball and the glass. */
const sides = () => [[-2.4, 1.2, 0.6], [-1.9, 2.2, 1.6], [2.4, 1.2, 0.4], [1.9, 2.2, 1.6]].map((position, i) => lightNode(`side-${i + 1}`, { type: "point", color: COLORS[i], intensity: 2.5, range: 3 }, { position }));

const box = (name, material, position, scale, rotation) => meshNode({ name, mesh: "cube", material, position, scale, rotation, casts: true });
const things = () => [
  box("floor", "white", [0, -0.1, 0], [6.4, 0.2, 10.4]),
  box("ceiling", "white", [0, 3.6, 0], [6.4, 0.2, 10.4]),
  box("back", "white", [0, 1.75, 5.1], [6.4, 3.9, 0.2]),
  box("front", "white", [0, 1.75, -5.1], [6.4, 3.9, 0.2]),
  box("left", "white", [-3.1, 1.75, 0], [0.2, 3.9, 10.4]),
  box("right", "white", [3.1, 1.75, 0], [0.2, 3.9, 10.4]),
  box("block", "white", [-0.6, 0.45, 2.2], [0.7, 0.9, 0.7], [25, 0]),
  box("post", "gloss", [0.55, 0.7, 2.9], [0.18, 1.4, 0.18]),
  meshNode({ name: "coated-ball", mesh: "sphere", material: "coat", position: [-1.6, 0.75, 0.9], scale: [1.2, 1.2, 1.2], casts: true }),
  meshNode({ name: "glass", mesh: "quad", material: "glass", position: [1.65, 1.1, 1.5], scale: [1.5, 1.9, 1], rotation: [-20, 0] }),
];

/** Even fog: under its base height fog has one density (heightFog.ts), and the base is over the room. */
const fog = () => node("fog", [{ type: "engine.Fog", data: { mode: "none", heightFog: true, heightFogDensity: 0.05, heightFogBase: 20, heightFogFalloff: 1, volumetric: true, volumetricDistance: 20, albedo: [1, 1, 1, 1], anisotropy: 0.2, ambient: 0, temporal: true, noise: 0, wind: [0, 0, 0] } }]);

export const materials = Object.freeze({
  white: { color: "#d8d8d8", roughness: 0.9, metalness: 0 },
  gloss: { color: "#404040", roughness: 0.25, metalness: 0 },
  coat: { shader: "physical", color: "#a01818", roughness: 0.6, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08 },
  glass: { color: "#a8d8ff40", roughness: 0.15, metalness: 0, alphaMode: "blend", doubleSided: true },
});

const project = () => {
  const p = projectFile("many lights", TIER);
  p.graphics.tiers.push({ ...LOOP }, { ...PAGES });
  return p;
};

export const files = () => filesOf({ project: project(), nodes: [cameraNode(INSIDE), noEnvironment(), fog(), ...wall(), ...ceiling(), ...sides(), ...things()], materials });

export const layoutProblems = () => outOfFrame(readScene(files()), ["block", "post", "coated-ball", "glass"], undefined, INSIDE);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("manylights3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
