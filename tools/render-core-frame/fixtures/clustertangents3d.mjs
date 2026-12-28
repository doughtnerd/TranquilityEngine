#!/usr/bin/env node
// The reference harness's cluster tangents fixture (the vertex seam, CM3 wave 3; K18): one cluster mesh (ADR 0781) with
// a tangent stream and a tangent-space normal map, drawn plain, stretched and mirrored, under the cascaded sun, on a
// plain ground. Its stored tangent frame is NOT the one the UVs' derivatives give: it is a quarter turn about the
// normal from it, so a renderer that reads the map in the derivatives' frame (the core before K18: its clusters' pull
// handed no tangent) lights every dome from a quarter turn away, which a report shows as a difference over each whole
// ball and not at its edges. This script makes every file of `fixtures/clustertangents3d/` but its README.
//
//   node tools/render-core-frame/fixtures/clustertangents3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). The cluster pages are not
// stored here: `npm run export` builds them from the glTF through the engine's own builder into
// `models/bumped.gltf.mycoclusters` (as clusters3d's ridge). `builtBall` runs that builder in Node.
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { images } from "./basic3d.mjs";
import { loadFixture } from "./clusters3d.mjs";
import { corners, differencesOf, json, place, projectJson, sceneHead, stations, transform, viewAt, writeFiles } from "./instances3d.mjs";
import { ball } from "./vertexcolour3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./clustertangents3d/", import.meta.url));

/** The model, in the project. */
export const MODEL = "models/bumped.gltf";

/** Its import settings: clusters on for a mesh of any size, its streams kept (as clusters3d's ridge). */
export const IMPORT = Object.freeze({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off", clusters: { maxError: 0, attributes: true, minTriangles: 0 } });

const r5 = (v) => Math.round(v * 1e5) / 1e5;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * vertexcolour3d's ball (diameter 1, glTF's space, UVs 4 × 2) with its tangent frame turned a quarter about the normal:
 * the tangent is the UV frame's bitangent (`cross(normal, tangent) * w` of the ball's own, which runs up the texture),
 * the sign kept, so the bitangent is the UV frame's tangent reversed. `{ pos, nrm, uv, tan, idx }`.
 */
export function turnedBall() {
  const g = ball(), tan = [];
  for (let v = 0; v < g.pos.length / 3; v++) {
    const n = g.nrm.slice(v * 3, v * 3 + 3), t = g.tan.slice(v * 4, v * 4 + 4);
    const b = cross(n, t).map((c) => c * t[3]), k = 1 / Math.hypot(...b);
    tan.push(...b.map((c) => r5(c * k)), t[3]);
  }
  return { pos: g.pos, nrm: g.nrm, uv: g.uv, tan, idx: g.idx };
}

const STREAMS = [["pos", "POSITION", 3], ["nrm", "NORMAL", 3], ["uv", "TEXCOORD_0", 2], ["tan", "TANGENT", 4]];

/** The model's glTF text: the turned ball, a normal map of domes (basic3d's `bumps`), no metal, roughness 0.45. */
export function gltf() {
  const g = turnedBall(), attributes = {}, accessors = [], bufferViews = [], chunks = [];
  let length = 0;
  const push = (data) => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes);
    length += bytes.length;
  };
  for (const [key, attribute, size] of STREAMS) {
    attributes[attribute] = accessors.length;
    accessors.push({ bufferView: bufferViews.length, componentType: 5126, count: g[key].length / size, type: `VEC${size}`, ...(key === "pos" ? { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } : {}) });
    push(new Float32Array(g[key]));
  }
  accessors.push({ bufferView: bufferViews.length, componentType: 5123, count: g.idx.length, type: "SCALAR" });
  push(new Uint16Array(g.idx));
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/clustertangents3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Ball", mesh: 0 }],
    meshes: [{ name: "Ball", primitives: [{ attributes, indices: accessors.length - 1, material: 0 }] }],
    materials: [{ name: "Bumped", normalTexture: { index: 0, scale: 1 }, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.45 } }],
    textures: [{ source: 0 }],
    images: [{ uri: "bumps.png" }],
    accessors,
    bufferViews,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.concat(chunks).toString("base64")}`, byteLength: length }],
  });
}

/** The balls: `{ id, position, rotation (yaw, pitch), scale, tests }`, each a renderer of the one cluster mesh. */
export function objects() {
  return [
    { id: "bumped-plain", position: [-1.3, 0.8, -1], rotation: [30, 0], scale: [1.5, 1.5, 1.5], tests: "the cluster mesh alone" },
    { id: "bumped-stretched", position: [0.12, 0.9, 2], rotation: [-40, 20], scale: [1, 1.7, 1.2], tests: "a scale of its own on each axis, tipped" },
    { id: "bumped-mirrored", position: [1.68, 0.7, 2], rotation: [30, 0], scale: [-1.3, 1.3, 1.3], tests: "scale x negative: a mirrored bin, the winding and the tangent frame turned round" },
  ];
}

/** The scene file's JSON: instances3d's camera, sun and lights, a floor that casts nothing, the balls. */
export function scene() {
  const nodes = sceneHead();
  nodes.push({ id: "floor", name: "floor", components: [transform([0, 0, 0], [0, 0], [4, 1, 4]), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false, receiveShadows: true } }] });
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.id, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: `asset:${MODEL}`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

/** Where the layout fails at `sts`: a ball with a pole outside the frame, two balls whose bounds meet, or no mirrored one. */
export function layoutProblems(list = objects(), sts = stations()) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s);
    for (const o of list) if (!corners("ball").every((p) => v.inFrame(place(o, p)))) problems.push(`${s.name}: ${o.id} leaves the frame`);
  }
  const reach = (o) => Math.max(...o.scale.map(Math.abs)) / 2;
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => Math.hypot(...a.position.map((c, k) => c - b.position[k])) < reach(a) + reach(b) && problems.push(`${a.id} and ${b.id} overlap`)));
  if (!list.some((o) => o.scale[0] * o.scale[1] * o.scale[2] < 0)) problems.push("no ball is mirrored");
  return problems;
}

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map(), bumps = images().bumps;
  out.set("project.json", json(projectJson("Render core fixture: cluster tangents 3D")));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("materials/floor.material.json", json({ format: "myco.material@1", color: "#8a8a8a", roughness: 0.8 }));
  out.set(MODEL, gltf());
  out.set(`${MODEL}.meta.json`, json(IMPORT));
  out.set("models/bumps.png", encodePng(bumps.width, bumps.height, bumps.rgba));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

/** The ball's built cluster mesh, from the fixture's own files, as the export builds it (`bakeModelFile`, then the file decoded). */
export async function builtBall(dir = FIXTURE_DIR) {
  const { src } = await loadFixture(dir);
  const { bakeModelFile } = await src("engine/models/parse.ts");
  const { decodeClusterFile } = await src("engine/models/clusters/clusterFile.ts");
  const { clusters } = await bakeModelFile(MODEL);
  if (!clusters) throw new Error(`${MODEL}: the export built no cluster mesh`);
  return decodeClusterFile(clusters.slice().buffer).meshes[0].data;
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[clustertangents3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[clustertangents3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[clustertangents3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
