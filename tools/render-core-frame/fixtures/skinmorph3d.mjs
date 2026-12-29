#!/usr/bin/env node
// The reference harness's morphed-and-skinned fixture (core-frame task D14 part 1: the core's skin kernel): one mesh
// that has BOTH a skin and a morph target, drawn three times: morphed then skinned (`both-a`), skinned with its target
// at weight 0 (`both-b`), and morphed under a skeleton nothing poses (`bind`: the bind pose, an identity palette).
// skinned3d (task S0d-1) has skins and morphs on separate meshes; what it cannot show is the kernel's ORDER (the morph
// deltas are added to the rest vertex, then the joints move the sum: `skin/twin.rs`), a target with no normal deltas
// (the rest normal is kept, then turned by the joints), and three skin instances of one mesh whose runs of the morph
// weight list differ (`frame/skinDrawer.ts`). This script makes every file of `fixtures/skinmorph3d/` but its README:
// the project, the scene, the materials, the model, its import settings and the two clips that each hold one pose.
//
//   node tools/render-core-frame/fixtures/skinmorph3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// a vertex, morphed and posed by this script as the engine does (`posed`), leaves the camera's frame at a harness
// station, a caster's shadow falls outside it, or the three draws do not differ by what each is there to show
// (`layoutProblems`).
//
// The rig, its tube and its poses are skinned3d's (`RIGS.rig4`, `rigGeometry`, `POSE_A`, `POSE_B`, `poseClip`: the
// same bones under the same names, so its clips hold this model too). The small maths and the glTF buffer writer are
// written out again here, as skinned3d.mjs keeps its own to itself.
import { parseStation } from "../stations.mjs";
import { isMainModule } from "../../isMainModule.mjs";
import { SUN_TRAVELS, add, differencesOf, json, projectJson, r3, scale3, sceneHead, stations, sub, transform, turn, viewAt, writeFiles } from "./instances3d.mjs";
import { POSE_A, POSE_B, RIGS, poseClip, rigGeometry } from "./skinned3d.mjs";
import { fileURLToPath } from "node:url";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./skinmorph3d/", import.meta.url));

/** The model: skinned3d's 4-influence rig (5 bones 0.5 m apart, a tapered 2.1 m tube) with one morph target. */
export const MODEL = Object.freeze({ file: "models/both.gltf", rig: RIGS.rig4, target: "swell" });

// --- small maths: quaternions [x, y, z, w] and column-major 4 × 4 matrices ---------------------------------------------------

const DEG = Math.PI / 180;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const qAxis = (axis, deg) => {
  const s = Math.sin((deg * DEG) / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos((deg * DEG) / 2)];
};
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
/** A bone's rotation in the glTF's space from its bend about z and twist about y in the engine's (degrees): the import mirrors x. */
const boneQuat = ([bend, twist]) => {
  const q = qMul(qAxis([0, 0, 1], bend), qAxis([0, 1, 0], twist)).map(r5);
  return [q[0], -q[1], -q[2], q[3]].map(r5);
};
function matMul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function fromTrs(t, q) {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    t[0], t[1], t[2], 1,
  ];
}
const apply = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];

// --- the model ----------------------------------------------------------------------------------------------------------------

/** The target's displacement of the rest point `p` at weight 1: the tube swells about its middle (radially, nothing along y). */
export function swell(p) {
  const k = 0.9 * Math.sin((Math.PI * p[1]) / MODEL.rig.height);
  return [p[0] * k, 0, p[2] * k];
}

/** The model's geometry: skinned3d's rig4 tube and influences, and the target's position deltas (it has no normal deltas). */
export function geometry() {
  const g = rigGeometry(MODEL.rig), deltas = [];
  for (let v = 0; v < g.ys.length; v++) deltas.push(...swell(g.pos.slice(v * 3, v * 3 + 3)).map(r5));
  return { ...g, deltas };
}

/** Growing binary data and the accessors that name it (glTF 2.0: one buffer, one view an accessor, 4-byte aligned). */
class Buffers {
  accessors = [];
  views = [];
  chunks = [];
  length = 0;
  add(data, type, extra = {}) {
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.views.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.length });
    this.chunks.push(bytes);
    this.length += bytes.length;
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) (this.chunks.push(new Uint8Array(pad)), (this.length += pad));
    const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : 5121;
    this.accessors.push({ bufferView: this.views.length - 1, componentType, count: data.length / size, type, ...extra });
    return this.accessors.length - 1;
  }
  bytes() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) (out.set(c, at), (at += c.length));
    return out;
  }
}

const bounds = (pos) => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], pos[i + k]), (max[k] = Math.max(max[k], pos[i + k])));
  return { min: min.map(r5), max: max.map(r5) };
};

/** The model's glTF text: the armature, the straight chain of bones, the tube with its skin and its one target (POSITION only). */
export function modelGltf() {
  const rig = MODEL.rig, g = geometry(), b = new Buffers();
  const joints = new Uint8Array(g.ys.length * 4), weights = new Float32Array(g.ys.length * 4);
  g.influences.forEach((list, v) => list.forEach(([k, w], i) => ((joints[v * 4 + i] = k), (weights[v * 4 + i] = r5(w)))));
  const attributes = {
    POSITION: b.add(new Float32Array(g.pos), "VEC3", bounds(g.pos)),
    NORMAL: b.add(new Float32Array(g.nrm), "VEC3"),
    JOINTS_0: b.add(joints, "VEC4"),
    WEIGHTS_0: b.add(weights, "VEC4"),
  };
  const targets = [{ POSITION: b.add(new Float32Array(g.deltas), "VEC3", bounds(g.deltas)) }];
  const indices = b.add(new Uint16Array(g.idx), "SCALAR");
  const ibm = [];
  for (let k = 0; k < rig.bones; k++) ibm.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, r5(-k * rig.step), 0, 1);
  const ibms = b.add(new Float32Array(ibm), "MAT4");
  const bytes = b.bytes();
  // Nodes: 0 the armature, 1.. the bones (each the child of the one before, at rest in the bind pose), then the body.
  const nodes = [{ name: "Armature", children: [1, rig.bones + 1] }];
  for (let k = 0; k < rig.bones; k++) nodes.push({ name: `Bone${k}`, ...(k ? { translation: [0, rig.step, 0] } : {}), rotation: [0, 0, 0, 1], ...(k + 1 < rig.bones ? { children: [k + 2] } : {}) });
  nodes.push({ name: "Body", mesh: 0, skin: 0 });
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/skinmorph3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    skins: [{ joints: Array.from({ length: rig.bones }, (_, k) => k + 1), inverseBindMatrices: ibms, skeleton: 1 }],
    meshes: [{ name: "Body", primitives: [{ attributes, indices, material: 0, targets }], weights: [0], extras: { targetNames: [MODEL.target] } }],
    materials: [{ name: "Skin", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`, byteLength: bytes.length }],
  });
}

// --- posing on the CPU, as the engine and the core's kernel do ---------------------------------------------------------------

/** The rig's skin matrices in the glTF's space for `pose` (bend and twist of each bone; null: the bind pose): world pose times inverse bind. */
function skinMatrices(pose) {
  const rig = MODEL.rig, out = [];
  let world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let k = 0; k < rig.bones; k++) {
    world = matMul(world, fromTrs([0, k ? rig.step : 0, 0], pose ? boneQuat(pose[k]) : [0, 0, 0, 1]));
    out.push(matMul(world, fromTrs([0, -k * rig.step, 0], [0, 0, 0, 1])));
  }
  return out;
}

/**
 * The model's vertices in the engine's space (the import mirrors x) with its target at `weight`, held in `pose`: the
 * delta is added to the rest position first, then the joints move the sum (the kernel's order, `skin/twin.rs`).
 */
export function posed(pose, weight) {
  const g = geometry(), m = skinMatrices(pose), points = [];
  for (let v = 0; v < g.ys.length; v++) {
    const p = [0, 1, 2].map((c) => g.pos[v * 3 + c] + weight * g.deltas[v * 3 + c]), q = [0, 0, 0];
    for (const [k, w] of g.influences[v]) {
      const s = apply(m[k], p);
      for (let c = 0; c < 3; c++) q[c] += w * s[c];
    }
    points.push([-q[0], q[1], q[2]]);
  }
  return points;
}

// --- the scene --------------------------------------------------------------------------------------------------------------

/** The material files: every one the lit shader, opaque. */
export function materials() {
  const m = {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    "both-a": { color: "#d9822b", roughness: 0.5 },
    "both-b": { color: "#3d8bb0", roughness: 0.5 },
    bind: { color: "#3d8b6e", roughness: 0.55 },
  };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: "myco.material@1", ...fields }]));
}

/** The three draws of the one model: `{ id, name, material, position, yaw, pose (null: no Animator, the bind pose), clip, weight, tests }`. */
export function objects() {
  return [
    { id: "both-a", name: "both-a", material: "both-a", position: [3.4, 0.05, 1], yaw: 0, pose: POSE_A, clip: "pose-a", weight: 0.8, tests: "morphed, then skinned: the target at 0.8 swells the tube, and the bent bones move the swollen tube" },
    { id: "both-b", name: "both-b", material: "both-b", position: [0.6, 0.05, 1], yaw: 0, pose: POSE_B, clip: "pose-b", weight: 0, tests: "the same mesh in another pose with its target at 0: a skin alone on a mesh that has a target" },
    { id: "bind", name: "bind", material: "bind", position: [-2.4, 0.05, 1], yaw: 0, pose: null, clip: null, weight: 0.5, tests: "a Skeleton nothing poses (the bind pose: an identity palette) with the target at 0.5: the morph alone, through the kernel" },
  ];
}

/** The scene file's JSON. */
export function scene() {
  const nodes = sceneHead();
  nodes.push({ id: "floor", name: "floor", components: [transform([0, 0, 0], [0, 0], [4, 1, 4]), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false, receiveShadows: true } }] });
  for (const o of objects()) {
    const components = [transform(o.position, [o.yaw, 0]), { type: "engine.Skeleton", data: { skeleton: `asset:${MODEL.file}#Skeleton` } }];
    if (o.clip) components.push({ type: "engine.Animator", data: { defaultClip: `asset:clips/${o.clip}.anim.json` } });
    nodes.push({ id: o.id, name: o.name, components });
    const renderer = { type: "engine.SkinnedMeshRenderer", data: { mesh: `asset:${MODEL.file}`, material: `asset:materials/${o.material}.material.json`, morphWeights: [o.weight], castShadows: true, receiveShadows: true } };
    nodes.push({ id: `${o.id}-body`, name: `${o.name}-body`, parent: o.id, components: [transform(), renderer] });
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json. */
export const project = () => projectJson("Render core fixture: morphed and skinned 3D");

// --- the layout check ---------------------------------------------------------------------------------------------------------

/** An object's morphed and posed vertices in the world. */
export const worldPoints = (o) => posed(o.pose, o.weight).map((p) => add(turn(p, o.yaw), o.position));

/** The farthest any vertex of `a` is from the same vertex of `b`. */
const spread = (a, b) => Math.max(...a.map((p, i) => Math.hypot(...sub(p, b[i]))));

/**
 * Where the layout fails: an object with a vertex outside the frame at a station (with `margin` to spare), a caster
 * whose highest vertex's shadow on the ground falls outside the frame, two objects within 0.15 m of each other, or a
 * draw that does not show what it is there for: `both-a` must differ from its pose unmorphed and from its morph
 * unposed (so the order is seen: either alone is not it), `both-b` from the bind pose, `bind` from the rest mesh.
 */
export function layoutProblems(list = objects(), sts = [...stations(), parseStation("yaw-15")], margin = 0.03) {
  const problems = [];
  const points = new Map(list.map((o) => [o.name, worldPoints(o)]));
  for (const s of sts) {
    const v = viewAt(s);
    for (const o of list) {
      const out = points.get(o.name).filter((p) => !v.inFrame(p, margin)).length;
      if (out) problems.push(`${s.name}: ${out} of ${o.name}'s vertices are outside the frame`);
      const top = points.get(o.name).reduce((a, p) => (p[1] > a[1] ? p : a));
      if (!v.inFrame(add(top, scale3(SUN_TRAVELS, top[1] / -SUN_TRAVELS[1])), margin)) problems.push(`${s.name}: ${o.name}'s shadow (its top's) falls outside the frame`);
    }
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = points.get(list[i].name), b = points.get(list[j].name);
      const gap = Math.min(...a.flatMap((p) => b.map((q) => Math.hypot(...sub(p, q)))));
      if (gap < 0.15) problems.push(`${list[i].name} and ${list[j].name} come within ${r3(gap)} m of each other`);
    }
  }
  for (const o of list) {
    const own = posed(o.pose, o.weight);
    if (o.pose && o.weight > 0) {
      if (spread(own, posed(o.pose, 0)) < 0.08) problems.push(`${o.name}'s target moves nothing that is seen`);
      if (spread(own, posed(null, o.weight)) < 0.4) problems.push(`${o.name} is held in its bind pose`);
    } else if (o.pose) {
      if (spread(own, posed(null, 0)) < 0.4) problems.push(`${o.name} is held in its bind pose`);
    } else if (spread(own, posed(null, 0)) < 0.05) problems.push(`${o.name}'s target moves nothing that is seen`);
  }
  return problems;
}

// --- the files ----------------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  out.set(MODEL.file, modelGltf());
  out.set(`${MODEL.file}.meta.json`, json({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off" }));
  out.set("clips/pose-a.anim.json", json(poseClip(POSE_A, "Pose A")));
  out.set("clips/pose-b.anim.json", json(poseClip(POSE_B, "Pose B")));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[skinmorph3d] the layout does not hold:\n  ${problems.slice(0, 30).join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[skinmorph3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[skinmorph3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
