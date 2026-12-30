// The reference harness's fixture of every special light (task H8, milestone CM4; tasks LX1 to LX3's oracle): the three
// area shapes, a cookie of each kind (a sun's, a spot's, a point light's cube, a rectangle's picture), an IES spot, a
// light that reaches one layer alone, and two suns. Eight lights in all: Babylon reads each by its place in a material's
// first 8, and drops a ninth without a word (ruling R158), so every one of these is comparable.
//
// Every file under fixtures/lightrig3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/lightrig3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; lightrig3d.test.mjs works each light's picture out.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../png.mjs";
import { cameraNode, command, differencesOf, filesOf, json, lightNode, meshNode, noEnvironment, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("lightrig3d/", import.meta.url));

/** The fixture's own tier: the harness's with area lights and cookies, which the harness's tiers have none of. No shadows. */
export const TIER = tier("LightRig", { areaLights: 8, cookieAtlas: 2048, cookieLights: 16 });

/** The project's layers; `MASKED` is the one the disc light alone reaches and the second sun leaves out. */
export const LAYERS = ["Default", "Painted"];
export const MASKED = 1;

const picture = (width, height, texel) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([...texel(x, y), 255].slice(0, 4), (y * width + x) * 4);
  return { width, height, rgba };
};
const BLACK = [0, 0, 0];
const bar = (x, y, x0, x1, y0, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

/** The cookies: a window of 2 by 2 panes with one pane red (tiled by the sun), an F, bars of colour, and six faces in a row. */
export const cookies = Object.freeze({
  window: picture(64, 64, (x, y) => (x % 32 < 6 || y % 32 < 6 ? BLACK : x < 32 && y < 32 ? [255, 60, 40] : [255, 255, 255])),
  letter: picture(64, 64, (x, y) => (bar(x, y, 18, 26, 12, 52) || bar(x, y, 18, 46, 12, 20) || bar(x, y, 18, 40, 28, 36) ? [255, 240, 180] : bar(x, y, 42, 50, 44, 52) ? [80, 255, 120] : [16, 24, 60])),
  bars: picture(64, 32, (x) => [[255, 40, 40], [255, 255, 255], [40, 60, 255], [20, 20, 20]][x >> 4]),
  // +X, -X, +Y, -Y, +Z, -Z: each a colour with a dark cross, off its middle, so a turned face shows.
  faces: picture(192, 32, (x, y) => (bar(x % 32, y, 8, 12, 0, 31) || bar(x % 32, y, 0, 31, 18, 22) ? BLACK : [[255, 90, 90], [90, 255, 90], [255, 255, 255], [255, 220, 90], [90, 120, 255], [255, 90, 255]][x >> 5])),
});

/** The IES profile's candela, a value every 5 degrees off its axis: a dim middle and a bright ring at 35. */
export const RING = [300, 290, 280, 300, 360, 520, 800, 1000, 800, 420, 200, 90, 40, 15, 5, 0, 0, 0, 0];
const iesFile = () => ["IESNA:LM-63-2002", "[TEST] a bright ring 35 degrees off the axis, the same all round", "[MANUFAC] tools/render-core-frame/fixtures/lightrig3d.mjs", "TILT=NONE", `1 1000 1 ${RING.length} 1 1 2 0.1 0.1 0`, "1 1 10", RING.map((_, i) => i * 5).join(" "), "0", RING.join(" "), ""].join("\n");

const COOKIE = (name) => `asset:textures/${name}.png`;
const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 1, 1, 1], intensity: 0.12 }, { towards: [0.3, -1, 0.5] }),
  lightNode("window-sun", { type: "directional", color: [1, 0.75, 0.45, 1], intensity: 0.8, cookie: COOKIE("window"), cookieSize: [2.2, 2.2], cookieOffset: [0.4, 0.1], cullingMask: ~(1 << MASKED) }, { towards: [-0.6, -0.8, 0.45] }),
  lightNode("panel", { type: "area", areaShape: "rectangle", color: [1, 1, 1, 1], intensity: 6, width: 1.6, height: 0.8, cookie: COOKIE("bars") }, { position: [-3, 0.75, 4.2], towards: [0, -0.35, -1] }),
  lightNode("disc", { type: "area", areaShape: "disc", color: [0.5, 1, 0.7, 1], intensity: 7, width: 1.1, height: 0.7, cullingMask: 1 << MASKED }, { position: [3.4, 2.2, 0.2], towards: [0, -1, 0.1] }),
  lightNode("tube", { type: "area", areaShape: "tube", color: [0.6, 0.75, 1, 1], intensity: 9, width: 2, height: 0.08 }, { position: [0.3, 0.3, 4.2], rotation: [0, 0] }),
  lightNode("letter-spot", { type: "spot", color: [1, 1, 1, 1], intensity: 52, range: 8, spotAngle: 52, spotSoftness: 0.1, cookie: COOKIE("letter") }, { position: [0.6, 3.6, 0.2], towards: [0, -1, 0.001] }),
  lightNode("ring-spot", { type: "spot", color: [1, 0.95, 0.85, 1], intensity: 14, range: 8, spotAngle: 100, spotSoftness: 0.2, iesProfile: "asset:lights/ring.ies" }, { position: [3.4, 3, 3.9], towards: [0, -1, 0.12] }),
  lightNode("cube-lamp", { type: "point", color: [1, 1, 1, 1], intensity: 3.5, range: 5, cookie: COOKIE("faces") }, { position: [-2.5, 0.9, 0.2] }),
];

const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [3, 1, 3] }),
  meshNode({ name: "wall", mesh: "cube", material: "stone", position: [0.4, 1.75, 5.1], scale: [11, 3.5, 0.2] }),
  // Under the disc: a mat on the layer it reaches, and twin balls, one on it, one not.
  meshNode({ name: "mat", mesh: "cube", material: "stone", position: [3.4, 0.02, -0.2], scale: [2.4, 0.04, 2], layer: MASKED }),
  meshNode({ name: "ball-painted", mesh: "sphere", material: "satin", position: [3.05, 0.5, 0.1], scale: [0.7, 0.7, 0.7], layer: MASKED }),
  meshNode({ name: "ball-default", mesh: "sphere", material: "satin", position: [3.85, 0.5, 0.1], scale: [0.7, 0.7, 0.7] }),
];

export const materials = Object.freeze({ stone: { color: "#bcbcbc", roughness: 0.4, metalness: 0 }, satin: { color: "#c8c8c8", roughness: 0.3, metalness: 0 } });

const IMPORT = json({ format: "myco.import@1", wrap: "clamp", filter: "linear", mipmaps: true });
export const files = () => filesOf({
  project: projectFile("special lights", TIER, { render: { layers: LAYERS } }),
  nodes: [cameraNode(), noEnvironment(), ...lights(), ...things()],
  materials,
  more: { "lights/ring.ies": iesFile(), ...Object.fromEntries(Object.entries(cookies).flatMap(([name, { width, height, rgba }]) => [[`textures/${name}.png`, encodePng(width, height, rgba)], [`textures/${name}.png.meta.json`, IMPORT]])) },
});

export const layoutProblems = () => outOfFrame(readScene(files()), ["ball-painted", "ball-default"]);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("lightrig3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
