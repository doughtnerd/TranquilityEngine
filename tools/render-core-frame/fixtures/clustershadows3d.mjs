#!/usr/bin/env node
// The reference harness's cluster shadows fixture (CM3 task D8b4; rulings R133 and R137): one cluster mesh (ADR 0781),
// a finely tessellated ball, drawn three times under the cascaded sun on a plain ground: in view, mirrored in view, and
// **out of every station's frame with its shadow in it**. A cascade is a view of the clusters' own cull, with an error
// of one shadow texel, so a ball no camera sees is refined by its shadow alone and its shadow's edge is round; a
// renderer that casts a cluster mesh by a coarse stand-in, or that refines only what a camera sees, shows an edge of
// straight runs there. This script makes every file of `fixtures/clustershadows3d/` but its README.
//
//   node tools/render-core-frame/fixtures/clustershadows3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). The cluster pages are not
// stored here: `npm run export` builds them from the glTF through the engine's own builder into
// `models/ball.gltf.mycoclusters` (as clusters3d's ridge). `builtBall` runs that builder in Node.
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { loadFixture } from "./clusters3d.mjs";
import { SUN_TRAVELS, corners, differencesOf, json, place, projectJson, sceneHead, shadowTip, stations, transform, viewAt, writeFiles } from "./instances3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./clustershadows3d/", import.meta.url));

/** The model, in the project. */
export const MODEL = "models/ball.gltf";

/** Its import settings: clusters on for a mesh of any size, its streams kept (as clusters3d's ridge). */
export const IMPORT = Object.freeze({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off", clusters: { maxError: 0, attributes: true, minTriangles: 0 } });

/** The ball's tessellation: quads round and down. 3,968 triangles: several levels of clusters. */
export const BALL = Object.freeze({ round: 64, down: 32 });

const r5 = (v) => Math.round(v * 1e5) / 1e5;
const r3 = (v) => Math.round(v * 1e3) / 1e3;

/** The ball of diameter 1 in glTF's space (+Y up, counter-clockwise fronts, v down): `{ pos, nrm, uv, idx }`. */
export function ball() {
  const { round, down } = BALL;
  const g = { pos: [], nrm: [], uv: [], idx: [] };
  for (let j = 0; j <= down; j++) {
    const phi = (j / down) * Math.PI, sin = j === 0 || j === down ? 0 : Math.sin(phi), cos = Math.cos(phi);
    for (let i = 0; i <= round; i++) {
      const theta = ((i % round) / round) * 2 * Math.PI, n = [sin * Math.cos(theta), cos, sin * Math.sin(theta)];
      g.pos.push(...n.map((v) => r5(v / 2)));
      g.nrm.push(...n.map(r5));
      g.uv.push(r5(i / round), r5(j / down));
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

const STREAMS = [["pos", "POSITION", 3], ["nrm", "NORMAL", 3], ["uv", "TEXCOORD_0", 2]];

/** The model's glTF text: the ball, a plain material (no metal, roughness 0.6). */
export function gltf() {
  const g = ball(), attributes = {}, accessors = [], bufferViews = [], chunks = [];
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
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/clustershadows3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Ball", mesh: 0 }],
    meshes: [{ name: "Ball", primitives: [{ attributes, indices: accessors.length - 1, material: 0 }] }],
    materials: [{ name: "Plain", pbrMetallicRoughness: { baseColorFactor: [0.82, 0.8, 0.76, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    accessors,
    bufferViews,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.concat(chunks).toString("base64")}`, byteLength: length }],
  });
}

/** Where a ball of `size` stands, `height` up (its centre), for the sun to put the shadow of its top on `target` (on the ground). */
export function above(target, height, size) {
  const top = height + size / 2, k = top / -SUN_TRAVELS[1];
  return [r3(target[0] - SUN_TRAVELS[0] * k), height, r3(target[2] - SUN_TRAVELS[2] * k)];
}

/** Where the unseen ball's shadow falls: on the ground, in every station's frame, clear of the other two shadows. */
export const UNSEEN_SHADOW = Object.freeze([-1, 0, 4.5]);

/**
 * The balls: `{ id, position, rotation (yaw, pitch), scale, seen, tests }`, each a renderer of the one cluster mesh.
 * `seen` false: out of every station's frame, its shadow in it.
 */
export function objects() {
  return [
    { id: "ball-seen", position: [-1.6, 0.8, -1.2], rotation: [0, 0], scale: [1.5, 1.5, 1.5], seen: true, tests: "a cluster mesh that casts by its clusters, in view" },
    { id: "ball-mirrored", position: [1.9, 0.75, 1.6], rotation: [30, 0], scale: [-1.4, 1.4, 1.4], seen: true, tests: "scale x negative: a mirrored shadow bin, culled by the other winding" },
    { id: "ball-unseen", position: above(UNSEEN_SHADOW, 8, 1.5), rotation: [0, 0], scale: [1.5, 1.5, 1.5], seen: false, tests: "above the frame at every station: no camera's cut refines it, its shadow's does (R137)" },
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

/**
 * Where the layout fails at `sts`: a seen ball with a pole outside the frame, the unseen ball with any pole inside a
 * frame a third wider than the station's, a shadow's tip outside the frame, two shadows whose tips are closer than the
 * balls are wide, or no mirrored ball.
 */
export function layoutProblems(list = objects(), sts = stations()) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s);
    for (const o of list) {
      const poles = corners("ball").map((p) => place(o, p));
      if (o.seen && !poles.every((p) => v.inFrame(p))) problems.push(`${s.name}: ${o.id} leaves the frame`);
      if (!o.seen && poles.some((p) => v.inFrame(p, -0.33))) problems.push(`${s.name}: ${o.id} is in the frame`);
      if (!v.inFrame(shadowTip(o))) problems.push(`${s.name}: ${o.id}'s shadow leaves the frame`);
    }
  }
  const reach = (o) => Math.max(...o.scale.map(Math.abs));
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => Math.hypot(...shadowTip(a).map((c, k) => c - shadowTip(b)[k])) < (reach(a) + reach(b)) / 2 && problems.push(`${a.id}'s and ${b.id}'s shadows overlap`)));
  if (!list.some((o) => o.scale[0] * o.scale[1] * o.scale[2] < 0)) problems.push("no ball is mirrored");
  if (!list.some((o) => !o.seen)) problems.push("no ball is out of the frame");
  return problems;
}

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(projectJson("Render core fixture: cluster shadows 3D")));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("materials/floor.material.json", json({ format: "myco.material@1", color: "#8a8a8a", roughness: 0.8 }));
  out.set(MODEL, gltf());
  out.set(`${MODEL}.meta.json`, json(IMPORT));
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
    console.error(`[clustershadows3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[clustershadows3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[clustershadows3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
