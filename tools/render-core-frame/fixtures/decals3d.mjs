// The reference harness's decal fixture (task H8, milestone CM4; task D15a's oracle): boxes that stamp a mark over a
// surface before it is lit (ADR 0785 §6), one a kind: over the colour, colour and gloss, multiplied, the normal alone,
// two stacked, and a stripe over the floor and two blocks, one of which takes no decals.
//
// Every file under fixtures/decals3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/decals3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; decals3d.test.mjs finds each decal on screen and
// works out what it changes.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../png.mjs";
import { cameraNode, command, differencesOf, filesOf, json, lightNode, meshNode, noEnvironment, node, outOfFrame, projectFile, readScene, unit } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("decals3d/", import.meta.url));

const SIZE = 64;
const picture = (texel) => {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) rgba.set(texel(x, y).map((v) => Math.round(Math.min(255, Math.max(0, v)))), (y * SIZE + x) * 4);
  return { width: SIZE, height: SIZE, rgba };
};

/** The decals' pictures. `mark`: a round sign, an F and a dot on blue with a soft edge, which shows a turn or a mirror. `ridges`: a normal map of slopes along u, steep to one side only. */
export const images = Object.freeze({
  mark: picture((x, y) => {
    const alpha = 255 * Math.min(1, Math.max(0, (32 - Math.hypot(x - 31.5, y - 31.5)) / 4));
    const bar = (x0, x1, y0, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    if (bar(44, 50, 40, 46)) return [230, 40, 40, alpha];
    return bar(20, 26, 12, 50) || bar(20, 44, 12, 18) || bar(20, 38, 28, 34) ? [250, 240, 210, alpha] : [30, 70, 190, alpha];
  }),
  ridges: picture((x) => {
    const n = unit([x % 16 < 12 ? 0.9 : 0, 0, 1]);
    return [(n[0] * 0.5 + 0.5) * 255, 127.5, (n[2] * 0.5 + 0.5) * 255, 255];
  }),
});

const TEXTURE = (name) => `asset:textures/${name}.png`;
/** A projector: `at` the middle of the box, `way` its yaw and pitch (it looks along +Z), `size` the box. */
const decal = (name, at, way, size, data) => node(name, [{ type: "engine.DecalProjector", data: { size, pivot: [0, 0, 0], ...data } }], { position: at, rotation: way });
const DOWN = [0, 90], AHEAD = [0, 0];

const decals = () => [
  // Over the colour and the gloss: it lies where the lamp's highlight falls, so its low roughness shows.
  decal("gloss-decal", [-1.35, 0, -1.9], DOWN, [2, 2, 0.5], { texture: TEXTURE("mark"), blend: "alpha", roughness: 0.2, metallic: 0 }),
  // Over the colour alone: the wall keeps its own gloss.
  decal("alpha-decal", [-3.4, 2, 4], AHEAD, [1.7, 1.7, 0.5], { texture: TEXTURE("mark"), blend: "alpha", affectsNormal: false, affectsMask: false, opacity: 0.8 }),
  decal("multiply-decal", [-1.2, 2, 4], AHEAD, [1.7, 1.7, 0.5], { texture: TEXTURE("mark"), blend: "multiply" }),
  decal("normal-decal", [1, 2, 4], AHEAD, [1.7, 1.7, 0.5], { normalMap: TEXTURE("ridges"), blend: "alpha", affectsAlbedo: false, affectsMask: false }),
  decal("under-decal", [2.9, 1.8, 4], AHEAD, [1.3, 1.3, 0.5], { color: [0.9, 0.15, 0.1, 1], blend: "alpha", order: 0, opacity: 0.8 }),
  decal("over-decal", [3.5, 2.3, 4], AHEAD, [1.3, 1.3, 0.5], { color: [0.1, 0.8, 0.25, 1], blend: "alpha", order: 1, opacity: 0.6 }),
  // Down over the floor and both blocks; the blocks' sides stand along it, where the angle fade ends.
  decal("stripe-decal", [2.2, 0.45, 0], DOWN, [4, 0.5, 1.1], { color: [0.95, 0.75, 0.05, 1], blend: "alpha", affectsNormal: false }),
];

const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [3, 1, 3] }),
  meshNode({ name: "wall", mesh: "cube", material: "stone", position: [0.2, 1.75, 4.1], scale: [11, 3.5, 0.2] }),
  meshNode({ name: "receiver", mesh: "cube", material: "stone", position: [1.4, 0.4, 0], scale: [0.8, 0.8, 0.8] }),
  meshNode({ name: "refuser", mesh: "cube", material: "stone", position: [3, 0.4, 0], scale: [0.8, 0.8, 0.8], more: { receiveDecals: false } }),
];

const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 1, 1, 1], intensity: 1.6 }, { towards: [-0.75, -0.55, 0.6] }),
  lightNode("lamp", { type: "point", color: [1, 1, 1, 1], intensity: 4, range: 14 }, { position: [-2.4, 2, 3] }),
];

export const materials = Object.freeze({ stone: { color: "#a8a49c", roughness: 0.85, metalness: 0 } });

const IMPORT = json({ format: "myco.import@1", wrap: "clamp", filter: "linear", mipmaps: true });
export const files = () => filesOf({
  project: projectFile("decals"),
  nodes: [cameraNode(), noEnvironment(), ...lights(), ...things(), ...decals()],
  materials,
  more: Object.fromEntries(Object.entries(images).flatMap(([name, { width, height, rgba }]) => [[`textures/${name}.png`, encodePng(width, height, rgba)], [`textures/${name}.png.meta.json`, IMPORT]])),
});

export const layoutProblems = () => outOfFrame(readScene(files()), ["receiver", "refuser"]);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("decals3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
