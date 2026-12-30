// The reference harness's many-lights fixture (task H8, milestone CM4; task LT's oracle): 200 point and spot lights with
// no shadow over a floor, a wall and posts, so every one of them is a clustered light on both sides (ADR 0079; ruling
// R161). Some stand behind the camera and shine into the frame, some stand there and reach nothing, some have range 0
// (no limit), and many overlap: a pixel is lit by more lights than the 8 a material could name.
//
// Every file under fixtures/lights3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/lights3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; lights3d.test.mjs works the light of the picture out.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, command, differencesOf, filesOf, lightNode, meshNode, noEnvironment, outOfFrame, projectFile, r3, random, readScene } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("lights3d/", import.meta.url));

/** The lights' colours: sRGB, 0 to 1. */
const COLOURS = [[1, 0.35, 0.25], [0.35, 1, 0.4], [0.35, 0.5, 1], [1, 0.8, 0.3], [0.9, 0.4, 1], [0.4, 0.95, 1], [1, 1, 1]];

/**
 * The groups of lights, by the first word of their names:
 * - `near`: small point lights over the whole floor, from beside the camera to the wall, so every depth slice holds some;
 * - `crowd`: point lights around one place, all reaching it;
 * - `cone`: spots pointing down, narrow and wide, hard and soft;
 * - `behind`: point and spot lights behind the camera that reach into the frame;
 * - `out`: lights behind the camera whose range ends there: they light nothing on screen;
 * - `endless`: range 0, no limit.
 */
export function lights() {
  const next = random(4), out = [];
  const colour = () => [...COLOURS[Math.floor(next() * COLOURS.length)], 1];
  const spread = (low, high) => r3(low + next() * (high - low));
  const point = (name, position, intensity, range) => out.push(lightNode(name, { type: "point", color: colour(), intensity, range }, { position }));
  const spot = (name, position, towards, data) => out.push(lightNode(name, { type: "spot", color: colour(), ...data }, { position, towards }));
  for (let row = 0; row < 10; row++) for (let i = 0; i < 11; i++) point(`near-${row * 11 + i}`, [r3((i - 5) * (1.1 + row * 0.22) + spread(-0.3, 0.3)), spread(0.35, 1.1), r3(-5.5 + row * 2.1 + spread(-0.5, 0.5))], spread(0.5, 1), spread(1.6, 2.6));
  for (let i = 0; i < 20; i++) point(`crowd-${i}`, [r3(2.6 + Math.sin(i * 2.4) * (0.5 + i * 0.06)), r3(1 + (i % 4) * 0.3), r3(1.5 + Math.cos(i * 2.4) * (0.5 + i * 0.06))], 0.35, 4);
  for (let i = 0; i < 40; i++) spot(`cone-${i}`, [r3(((i % 8) - 3.5) * 2.3 + spread(-0.3, 0.3)), 4, r3(-3 + Math.floor(i / 8) * 3.4 + spread(-0.4, 0.4))], [spread(-0.25, 0.25), -1, spread(-0.25, 0.25)], { intensity: spread(18, 26), range: 6, spotAngle: spread(16, 44), spotSoftness: i % 3 ? spread(0.2, 1) : 0.02 });
  for (let i = 0; i < 8; i++) point(`behind-${i}`, [r3((i - 3.5) * 1.6), 2.2, r3(-10 - (i % 3))], 6, 10);
  for (let i = 0; i < 4; i++) spot(`behind-${8 + i}`, [r3((i - 1.5) * 2.5), 3, -11], [r3((i - 1.5) * 0.12), -0.3, 1], { intensity: 30, range: 16, spotAngle: 26, spotSoftness: 0.3 });
  for (let i = 0; i < 12; i++) point(`out-${i}`, [r3((i - 5.5) * 2), 1.5, r3(-15 - (i % 4) * 3)], 4, 3);
  for (let i = 0; i < 6; i++) point(`endless-${i}`, [r3((i - 2.5) * 5), 3, 15.5], 3, 0);
  return out;
}

/** What the light falls on: a floor, a wall and posts turned every way, all rough and grey but one row that is glossy. */
const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [5, 1, 5] }),
  meshNode({ name: "wall", mesh: "cube", material: "stone", position: [0, 3, 17.5], scale: [36, 6, 0.4] }),
  ...[-1.9, -0.6, 1.4, 4].map((x, i) => meshNode({ name: `ball-${i}`, mesh: "sphere", material: i % 2 ? "gloss" : "stone", position: [x, 0.5, [-1.5, 1, 3.4, 2][i]] })),
  ...[-4.5, -1.8, 1.6, 4.8].map((x, i) => meshNode({ name: `post-${i}`, mesh: "cube", material: i % 2 ? "gloss" : "stone", position: [x, 1, 6 + i * 1.7], rotation: [i * 25, 0], scale: [0.6, 2, 0.6] })),
];

export const materials = Object.freeze({ stone: { color: "#b4b4b4", roughness: 0.9, metalness: 0 }, gloss: { color: "#b4b4b4", roughness: 0.35, metalness: 0 } });

export const files = () => filesOf({ project: projectFile("many lights"), nodes: [cameraNode(), noEnvironment(), ...lights(), ...things()], materials });

export function layoutProblems(all = files()) {
  const scene = readScene(all), problems = outOfFrame(scene, scene.objects.filter((o) => /^(ball|post)/.test(o.name)).map((o) => o.name));
  if (scene.lights.length !== 200) problems.push(`${scene.lights.length} lights, not 200`);
  return problems;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("lights3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
