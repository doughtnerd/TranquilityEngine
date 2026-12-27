#!/usr/bin/env node
// The reference harness's vertex streams fixture (task D3′): models whose meshes carry what a model file can beside
// its positions, normals and first UV set, drawn with the models' own materials: vertex colours (COLOR_0, multiplied
// into the base colour, as glTF says), tangents (TANGENT) with a tangent-space normal map, a second UV set
// (TEXCOORD_1) and a cutout (alphaMode MASK). Each model is a ball, so that it looks the same whichever way the import
// turns it, drawn plain, stretched, mirrored and as a row of instances. This script makes every file of
// `fixtures/vertexcolour3d/` but its README: the project, the scene, the floor's material, three glTF files (their
// buffers embedded) and their two images.
//
//   node tools/render-core-frame/fixtures/vertexcolour3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// a ball leaves the camera's frame at a harness station or stands in another (`layoutProblems`).
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { images } from "./basic3d.mjs";
import { corners, differencesOf, json, place, projectJson, sceneHead, stations, transform, viewAt, writeFiles } from "./instances3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./vertexcolour3d/", import.meta.url));

const r5 = (v) => Math.round(v * 1e5) / 1e5;

// --- the ball -----------------------------------------------------------------------------------------------------------

/** The ball's segments round and rings down, and how often its first UV set runs round and down. */
export const BALL = Object.freeze({ round: 32, down: 16, repeat: [4, 2] });

/** The colours at the ball's four quarters round (linear rgb), blended between; white at the poles. */
export const QUARTERS = Object.freeze([[1, 0.12, 0.08], [0.1, 0.9, 0.15], [0.12, 0.2, 1], [1, 0.8, 0.05]]);

/**
 * The ball of diameter 1 in glTF's space (+Y up, counter-clockwise fronts, v down): `{ pos, nrm, uv, uv2, tan, col,
 * idx }`. The tangent runs along +u; its w is the sign for which `cross(normal, tangent) * w` runs up the texture
 * (glTF 2.0, 3.7.2.1: the bitangent; a normal map's green is up), −1 here. The second UV set is the ball's own chart,
 * once round and once down, inside a half-size corner of the square: it is told apart from the first at a glance.
 */
export function ball() {
  const { round, down, repeat } = BALL;
  const g = { pos: [], nrm: [], uv: [], uv2: [], tan: [], col: [], idx: [] };
  for (let j = 0; j <= down; j++) {
    const phi = (j / down) * Math.PI, sin = j === 0 || j === down ? 0 : Math.sin(phi), cos = Math.cos(phi);
    for (let i = 0; i <= round; i++) {
      const theta = ((i % round) / round) * 2 * Math.PI, c = Math.cos(theta), s = Math.sin(theta);
      const n = [sin * c, cos, sin * s];
      g.pos.push(...n.map((v) => r5(v / 2)));
      g.nrm.push(...n.map(r5));
      g.uv.push(r5((i / round) * repeat[0]), r5((j / down) * repeat[1]));
      g.uv2.push(r5(0.5 * (i / round)), r5(0.5 * (j / down)));
      g.tan.push(r5(-s), 0, r5(c), -1);
      const q = ((i % round) / round) * 4, a = QUARTERS[Math.floor(q) % 4], b = QUARTERS[(Math.floor(q) + 1) % 4], t = q - Math.floor(q);
      g.col.push(...a.map((v, k) => r5(1 + (v + (b[k] - v) * t - 1) * sin)), 1);
    }
  }
  const row = round + 1;
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < round; i++) {
      const p = j * row + i;
      if (j > 0) g.idx.push(p, p + 1, p + row + 1);
      if (j < down - 1) g.idx.push(p, p + row + 1, p + row);
    }
  }
  return g;
}

// --- the models ---------------------------------------------------------------------------------------------------------

/**
 * The models: which of the ball's streams beside position, normal and UV each carries, and its material (glTF's own;
 * the renderers name none, so the model's is drawn). `coloured`: colours alone, on a white base. `tangents`: a normal
 * map read in the mesh's own tangent frame, with colours. `cutout`: a two-sided masked texture, with colours.
 */
export const MODELS = Object.freeze({
  coloured: { streams: ["uv2", "col"], material: { name: "Coloured", pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.6 } }, images: [] },
  tangents: { streams: ["uv2", "tan", "col"], material: { name: "Bumped", normalTexture: { index: 0, scale: 1 }, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.45 } }, images: ["bumps"] },
  cutout: { streams: ["uv2", "col"], material: { name: "Leaf", alphaMode: "MASK", alphaCutoff: 0.5, doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.7 } }, images: ["holes"] },
});

const STREAMS = { pos: ["POSITION", 3], nrm: ["NORMAL", 3], uv: ["TEXCOORD_0", 2], uv2: ["TEXCOORD_1", 2], tan: ["TANGENT", 4], col: ["COLOR_0", 4] };

/** A model's glTF text. */
export function gltf(name) {
  const { streams, material, images: used } = MODELS[name], g = ball();
  const attributes = {}, accessors = [], bufferViews = [], chunks = [];
  let length = 0;
  const push = (data) => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes);
    length += bytes.length;
  };
  for (const key of ["pos", "nrm", "uv", ...streams]) {
    const [attribute, size] = STREAMS[key];
    attributes[attribute] = accessors.length;
    accessors.push({ bufferView: bufferViews.length, componentType: 5126, count: g[key].length / size, type: `VEC${size}`, ...(key === "pos" ? { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } : {}) });
    push(new Float32Array(g[key]));
  }
  accessors.push({ bufferView: bufferViews.length, componentType: 5123, count: g.idx.length, type: "SCALAR" });
  push(new Uint16Array(g.idx));
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/vertexcolour3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Ball", mesh: 0 }],
    meshes: [{ name: "Ball", primitives: [{ attributes, indices: accessors.length - 1, material: 0 }] }],
    materials: [material],
    ...(used.length ? { textures: used.map((_, i) => ({ source: i })), images: used.map((image) => ({ uri: `${image}.png` })) } : {}),
    accessors,
    bufferViews,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.concat(chunks).toString("base64")}`, byteLength: length }],
  });
}

/** The models' images: basic3d's domes (a normal map, green up), and a white square whose alpha is a grid of round holes. */
export function textures() {
  const size = 128, rgba = new Uint8Array(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot((x % 32) - 15.5, (y % 32) - 15.5);
      rgba[(y * size + x) * 4 + 3] = Math.max(0, Math.min(255, Math.round((r - 6) * 32))); // half at radius 10
    }
  }
  return { bumps: images().bumps, holes: { width: size, height: size, rgba } };
}

// --- the scene ----------------------------------------------------------------------------------------------------------

/**
 * The balls: `{ id, model, position, rotation (yaw, pitch), scale, tests }`. A front row of small coloured ones (one
 * mesh, many instances), and behind it each model plain, stretched and mirrored.
 */
export function objects() {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const mirrored = i === 6;
    out.push({ id: `row-${i}`, model: "coloured", position: [r5(-1.6 + 0.62 * i), 0.3, -4], rotation: [45 * i, 0], scale: [mirrored ? -0.6 : 0.6, 0.6, 0.6], tests: mirrored ? "a mirrored instance of the row" : "an instance of the row, turned" });
  }
  Object.keys(MODELS).forEach((model, k) => {
    const x = -2.2 + 3.1 * k;
    out.push({ id: `${model}-plain`, model, position: [r5(x), 0.8, -1], rotation: [30, 0], scale: [1.5, 1.5, 1.5], tests: "the model alone" });
    out.push({ id: `${model}-stretched`, model, position: [r5(x - 0.78), 0.9, 2], rotation: [-40, 20], scale: [1, 1.7, 1.2], tests: "a scale of its own on each axis, tipped" });
    out.push({ id: `${model}-mirrored`, model, position: [r5(x + 0.78), 0.7, 2], rotation: [30, 0], scale: [-1.3, 1.3, 1.3], tests: "scale x negative: the winding and the tangent frame turned round" });
  });
  return out;
}

/** The floor's material: the only one not a model's own. */
export const materials = () => ({ "materials/floor.material.json": { format: "myco.material@1", color: "#8a8a8a", roughness: 0.8 } });

/** The scene file's JSON. */
export function scene() {
  const nodes = sceneHead();
  nodes.push({ id: "floor", name: "floor", components: [transform([0, 0, 0], [0, 0], [4, 1, 4]), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false, receiveShadows: true } }] });
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.id, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: `asset:models/${o.model}.gltf`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

export const project = () => projectJson("Render core fixture: vertex colours 3D");

// --- the layout check ---------------------------------------------------------------------------------------------------

/**
 * Where the layout fails at `sts`: a ball with a pole outside the frame, two balls whose bounds meet, or a model
 * without a plain, a stretched and a mirrored one. Returns sentences.
 */
export function layoutProblems(list = objects(), sts = stations()) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s);
    for (const o of list) if (!corners("ball").every((p) => v.inFrame(place(o, p)))) problems.push(`${s.name}: ${o.id} leaves the frame`);
  }
  const reach = (o) => Math.max(...o.scale.map(Math.abs)) / 2;
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => Math.hypot(...a.position.map((c, k) => c - b.position[k])) < reach(a) + reach(b) && problems.push(`${a.id} and ${b.id} overlap`)));
  for (const model of Object.keys(MODELS)) {
    const of = list.filter((o) => o.model === model);
    if (!of.some((o) => o.scale[0] < 0) || !of.some((o) => new Set(o.scale).size === 3) || !of.some((o) => new Set(o.scale).size === 1)) problems.push(`${model} is not drawn plain, stretched and mirrored`);
  }
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  for (const name of Object.keys(MODELS)) {
    out.set(`models/${name}.gltf`, gltf(name));
    out.set(`models/${name}.gltf.meta.json`, json({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off" }));
  }
  for (const [name, image] of Object.entries(textures())) out.set(`models/${name}.png`, encodePng(image.width, image.height, image.rgba));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[vertexcolour3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[vertexcolour3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[vertexcolour3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
