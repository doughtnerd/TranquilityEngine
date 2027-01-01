// The reference harness's fixture of decals drawn by shader graphs and a shader asset (task K83): one decal graph with a
// texture, a normal map, an occlusion and its three opacities, whole and with each opacity held back alone, multiplied,
// under the decal's own colour and on a mirrored box; a second graph and a built-in decal stacked with the first by
// order; a shader asset.
//
// Every file under fixtures/graphdecals3d/ but its README.md is this script's:
//   node tools/render-core-frame/fixtures/graphdecals3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; graphdecals3d.test.mjs finds each decal on screen
// and compiles and places each shader. Nothing reads the time: two runs make one picture.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../png.mjs";
import { images } from "./decals3d.mjs";
import { cameraNode, command, differencesOf, filesOf, json, lightNode, meshNode, noEnvironment, node, outOfFrame, projectFile, readScene } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("graphdecals3d/", import.meta.url));

export const STAMP = "shaders/stamp.shadergraph.json";
export const WEAVE = "shaders/weave.shadergraph.json";
export const RING = "shaders/ring.shader.json";

const part = (id, type, position, extra = {}) => ({ id, type, position, ...extra });
const property = (name, position) => part(name.toLowerCase(), "property", position, { settings: { property: name } });
const edge = (from, to) => ({ from, to });
const TEXTURE = (name) => `textures/${name}.png`;

/** The properties of {@link STAMP} that hold a part of it back: the opacities of the colour, the normal and the mask. */
export const OPACITIES = Object.freeze(["ColourOpacity", "NormalOpacity", "MaskOpacity"]);

/** The mark over ridges, glossy and a little occluded, each part with an opacity of its own. */
export const stamp = () => ({
  format: "myco.shadergraph@1",
  target: "decal",
  properties: [{ name: "Map", type: "texture", value: TEXTURE("mark") }, { name: "Ridges", type: "texture", value: TEXTURE("ridges") }, { name: "Tint", type: "color", value: "#ffffff" }, ...OPACITIES.map((name) => ({ name, type: "float", value: 1 }))],
  nodes: [
    part("output", "output", [900, 0], { inputs: { metalness: 0, roughness: 0.25, decalAo: 0.6 } }),
    property("Map", [0, 0]),
    part("texel", "sampleTexture", [200, 0]),
    property("Tint", [200, 160]),
    part("colour", "multiply", [500, 0]),
    property("Ridges", [0, 320]),
    part("slope", "sampleTexture", [200, 320], { settings: { type: "normal" } }),
    ...OPACITIES.map((name, i) => property(name, [500, 440 + 80 * i])),
  ],
  edges: [
    edge("map.out", "texel.texture"), edge("texel.rgb", "colour.a"), edge("tint.out", "colour.b"), edge("colour.out", "output.baseColor"), edge("texel.a", "output.alpha"),
    edge("ridges.out", "slope.texture"), edge("slope.rgb", "output.normal"),
    edge("colouropacity.out", "output.baseColorOpacity"), edge("normalopacity.out", "output.normalOpacity"), edge("maskopacity.out", "output.maskOpacity"),
  ],
});

/** Bands across the decal, by its UV alone: no texture, no normal of its own. */
export const weave = () => ({
  format: "myco.shadergraph@1",
  target: "decal",
  properties: [{ name: "Tint", type: "color", value: "#2fb3a0" }],
  nodes: [
    part("output", "output", [900, 0], { inputs: { roughness: 0.9 } }),
    property("Tint", [200, 0]),
    part("uv", "uv", [0, 160]),
    part("parts", "split", [160, 160]),
    part("turns", "multiply", [320, 160], { inputs: { b: 25.13274 } }),
    part("wave", "sine", [480, 160]),
    part("band", "smoothstep", [640, 160], { inputs: { edge1: -0.2, edge2: 0.2 } }),
  ],
  edges: [edge("tint.out", "output.baseColor"), edge("uv.out", "parts.in"), edge("parts.r", "turns.a"), edge("turns.out", "wave.in"), edge("wave.out", "band.in"), edge("band.out", "output.alpha")],
});

/** A ring, by a shader asset. */
export const ring = () => ({
  format: "myco.shader@1",
  target: "lit",
  properties: [{ name: "Tint", type: "color", value: "#e0a020" }, { name: "Radius", type: "float", value: 0.33 }],
  wgsl: {
    code: [
      "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {",
      "  let away = abs(length(s.uv - vec2f(0.5)) - uniforms.Radius);",
      "  (*out).baseColor = uniforms.Tint.rgb;",
      "  (*out).alpha = 1.0 - smoothstep(0.08, 0.1, away);",
      "  (*out).roughness = 0.3;",
      "}",
    ].join("\n"),
  },
});

const SIZE = [1.35, 1.35, 0.5];
/** A projector on the wall, `at` its middle there. */
const decal = (name, [x, y], data, scale) => node(name, [{ type: "engine.DecalProjector", data: { size: SIZE, pivot: [0, 0, 0], blend: "alpha", ...data } }], { position: [x, y, 4], rotation: [0, 0], ...(scale ? { scale } : {}) });
const held = (name) => `asset:materials/${name}.material.json`;
const HIGH = 2.65, LOW = 1.1;

const decals = () => [
  decal("whole", [-3.6, HIGH], { material: `asset:${STAMP}` }),
  decal("colour-held", [-2.1, HIGH], { material: held("colour-held") }),
  decal("normal-held", [-0.6, HIGH], { material: held("normal-held") }),
  decal("mask-held", [0.9, HIGH], { material: held("mask-held") }),
  decal("multiplied", [2.4, HIGH], { material: `asset:${STAMP}`, blend: "multiply" }),
  decal("multiplied-held", [3.9, HIGH], { material: held("colour-held"), blend: "multiply" }),
  decal("tinted", [-3.6, LOW], { material: `asset:${STAMP}`, color: [1, 0.5, 0.5, 1], opacity: 0.5 }),
  decal("mirrored", [-2.1, LOW], { material: `asset:${STAMP}` }, [-1, 1, 1]),
  decal("ring", [-0.6, LOW], { material: `asset:${RING}` }),
  // a graph's, a built-in one and another graph's, drawn in that order
  decal("under", [1.3, LOW], { material: `asset:${STAMP}`, order: 0 }),
  decal("between", [1.9, LOW], { color: [0.9, 0.15, 0.1, 1], opacity: 0.8, order: 1 }),
  decal("over", [2.5, LOW], { material: `asset:${WEAVE}`, order: 2 }),
];

const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "stone", scale: [3, 1, 3] }),
  meshNode({ name: "wall", mesh: "cube", material: "stone", position: [0.2, 1.75, 4.1], scale: [11, 3.5, 0.2] }),
];

const lights = () => [
  lightNode("sun", { type: "directional", color: [1, 1, 1, 1], intensity: 1.6 }, { towards: [-0.75, -0.55, 0.6] }),
  lightNode("lamp", { type: "point", color: [1, 1, 1, 1], intensity: 4, range: 14 }, { position: [-0.6, 2.2, 1.6] }),
];

const HELD = 0.25;
export const materials = Object.freeze({
  stone: { color: "#a8a49c", roughness: 0.85, metalness: 0 },
  "colour-held": { shader: STAMP, properties: { ColourOpacity: HELD } },
  "normal-held": { shader: STAMP, properties: { NormalOpacity: HELD } },
  "mask-held": { shader: STAMP, properties: { MaskOpacity: HELD } },
});

const IMPORT = json({ format: "myco.import@1", wrap: "clamp", filter: "linear", mipmaps: true });
export const files = () => filesOf({
  project: projectFile("decals by shader graphs"),
  nodes: [cameraNode(), noEnvironment(), ...lights(), ...things(), ...decals()],
  materials,
  more: {
    [STAMP]: json(stamp()),
    [WEAVE]: json(weave()),
    [RING]: json(ring()),
    ...Object.fromEntries(Object.entries(images).flatMap(([name, { width, height, rgba }]) => [[TEXTURE(name), encodePng(width, height, rgba)], [`${TEXTURE(name)}.meta.json`, IMPORT]])),
  },
});

export const layoutProblems = () => outOfFrame(readScene(files()), []);

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("graphdecals3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
