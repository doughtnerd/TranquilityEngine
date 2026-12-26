#!/usr/bin/env node
// The reference harness's skinned-mesh fixture (task S0d-1; serves core-frame task D14): a project whose picture on
// Babylon's path uses only what the core frame draws at this milestone, with skinned and morphed meshes held still.
// A model enters a project as a file the engine's importer reads (ADR 0044, 0371: glTF through three.js's loader, baked
// by `models/bake.ts`, skeleton and skin by `models/rig.ts`); the importer's input here is a `.gltf` this script writes
// (JSON with its buffer as a data URI), as `samples/animation/tools/generate.mjs` writes the animation sample's sprout:
// no binary file is made by hand. In the scene a `Skeleton` node (`asset:models/rig4.gltf#Skeleton`) deforms the
// `SkinnedMeshRenderer` under it (`src/plugins/animation/runtime/components/`), which draws a mesh with a skin, morph
// targets or both. This script makes every file of `fixtures/skinned3d/` but its README: the project, the scene, the
// materials, three models, their import settings and the clip that holds one pose.
//
//   node tools/render-core-frame/fixtures/skinned3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// a skinned or morphed mesh, posed by this script as the engine poses it (`posedPoints`), leaves the camera's frame at a
// harness station, or no caster's shadow falls in view (`layoutProblems`). The README says what each object tests.
//
// HOW THE POSES ARE HELD STILL. Every rig has an Animator whose default clip (`clips/pose-*.anim.json`) is one pose at every
// time (its keys are equal), so it is the same at any frame the clock gives it. A Skeleton with no Animator draws the bind
// pose, not the file's rest rotations (`features/skinning/sync.ts` 10: "No pose yet: identities, the bind pose"; the rest
// pose is read only for bone attachments, `features/bones.ts` 85), so the file's rest pose is straight here.
import { parseStation } from "../stations.mjs";
import { isMainModule } from "../../isMainModule.mjs";
import { CAMERA, SUN_TRAVELS, add, differencesOf, json, r3, scale3, sceneHead, stations, sub, transform, turn, viewAt, writeFiles, projectJson } from "./instances3d.mjs";
import { fileURLToPath } from "node:url";


/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./skinned3d/", import.meta.url));
export { CAMERA };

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
/** A bone's rotation in the engine's space from its bend about z and twist about y (degrees). */
const boneQuat = ([bend, twist]) => qMul(qAxis([0, 0, 1], bend), qAxis([0, 1, 0], twist)).map(r5);
/** The same rotation in the glTF's space (right-handed: the import mirrors x, which turns a rotation's y and z parts round). */
const toGltf = (q) => [q[0], -q[1], -q[2], q[3]].map(r5);

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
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

// --- the models ---------------------------------------------------------------------------------------------------------------

/** The two skinned rigs: a chain of bones up +y, `step` apart, and a tube round it with soft weights over `width` metres. */
export const RIGS = Object.freeze({
  rig4: { file: "models/rig4.gltf", bones: 5, step: 0.5, height: 2.1, sides: 8, influences: 4, width: 1.1 },
  rig8: { file: "models/rig8.gltf", bones: 8, step: 0.3, height: 2.1, sides: 8, influences: 8, width: 1.3 },
});

/** The radius of the rigs' tubes at height `y` (tapering upward). */
const radiusAt = (y, height) => 0.26 - 0.13 * (y / height);

/** A tube round +y from 0 to `height` in `rings` rings of `sides` vertices, closed at both ends: positions, normals, indices and per-vertex `ys`. */
function tube({ sides, rings, height, radius }) {
  const pos = [], nrm = [], idx = [], ys = [];
  const vertex = (p, n) => (pos.push(...p.map(r5)), nrm.push(...n.map(r5)), ys.push(p[1]), pos.length / 3 - 1);
  for (let r = 0; r < rings; r++) {
    const y = (height * r) / (rings - 1), rad = radius(y), slope = (radius(Math.min(height, y + 1e-3)) - radius(Math.max(0, y - 1e-3))) / (Math.min(height, y + 1e-3) - Math.max(0, y - 1e-3));
    for (let j = 0; j < sides; j++) {
      const a = (2 * Math.PI * j) / sides, n = [Math.cos(a), -slope, Math.sin(a)], l = Math.hypot(...n);
      vertex([rad * Math.cos(a), y, rad * Math.sin(a)], n.map((c) => c / l));
    }
  }
  for (let r = 0; r + 1 < rings; r++) {
    for (let j = 0; j < sides; j++) {
      const A = r * sides + j, B = r * sides + ((j + 1) % sides), D = (r + 1) * sides + j, C = (r + 1) * sides + ((j + 1) % sides);
      idx.push(A, D, C, A, C, B);
    }
  }
  for (const [y, up] of [[height, 1], [0, -1]]) {
    const centre = vertex([0, y, 0], [0, up, 0]), first = pos.length / 3, rad = radius(y);
    for (let j = 0; j < sides; j++) {
      const a = (2 * Math.PI * j) / sides;
      vertex([rad * Math.cos(a), y, rad * Math.sin(a)], [0, up, 0]);
    }
    for (let j = 0; j < sides; j++) {
      const p = first + j, q = first + ((j + 1) % sides);
      idx.push(...(up > 0 ? [centre, q, p] : [centre, p, q]));
    }
  }
  return { pos, nrm, idx, ys };
}

/** A vertex at height `y`'s influences: the bones `step` apart whose reach `width` holds it, the heaviest `n`, normalised (heaviest first). */
function influencesAt(y, rig, n) {
  const all = [];
  for (let k = 0; k < rig.bones; k++) {
    const w = 1 - Math.abs(y - k * rig.step) / rig.width;
    if (w > 0) all.push([k, w]);
  }
  all.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const top = all.slice(0, n), sum = top.reduce((s, [, w]) => s + w, 0);
  return top.map(([k, w]) => [k, w / sum]);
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

/** The skinned tube's geometry for a rig: the tube and each vertex's influences. */
export function rigGeometry(rig) {
  const g = tube({ sides: rig.sides, rings: Math.round(rig.height / 0.1) + 1, height: rig.height, radius: (y) => radiusAt(y, rig.height) });
  g.influences = g.ys.map((y) => influencesAt(y, rig, rig.influences));
  return g;
}

/** The rest pose of a rig's bones in the file: the bind pose (straight). An unanimated skeleton draws the bind pose whatever this says (sync.ts 10), so every rig is posed by a clip. */
export const REST = Object.freeze({
  rig4: [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]],
  rig8: [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]],
});
/** The poses the clips hold, in the engine's space: bend about z and twist about y (degrees) of each bone. */
export const POSE_A = Object.freeze([[8, 0], [22, 0], [24, 25], [20, 0], [12, -20]]);
export const POSE_8 = Object.freeze([[0, 0], [24, 0], [32, 20], [24, 0], [-6, 0], [-30, 0], [-36, -20], [-22, 0]]);
export const POSE_B = Object.freeze([[-6, 0], [-24, 15], [-20, 0], [18, -20], [22, 0]]);

/** A rig's glTF text: the armature, the chain of bones at rest in `REST[name]`, the skinned tube. */
export function rigGltf(name) {
  const rig = RIGS[name], g = rigGeometry(rig), b = new Buffers();
  const joints0 = new Uint8Array(g.ys.length * 4), weights0 = new Float32Array(g.ys.length * 4);
  const joints1 = new Uint8Array(g.ys.length * 4), weights1 = new Float32Array(g.ys.length * 4);
  g.influences.forEach((list, v) => list.forEach(([k, w], i) => ((i < 4 ? joints0 : joints1)[v * 4 + (i % 4)] = k, (i < 4 ? weights0 : weights1)[v * 4 + (i % 4)] = r5(w))));
  const attributes = {
    POSITION: b.add(new Float32Array(g.pos), "VEC3", bounds(g.pos)),
    NORMAL: b.add(new Float32Array(g.nrm), "VEC3"),
    JOINTS_0: b.add(joints0, "VEC4"),
    WEIGHTS_0: b.add(weights0, "VEC4"),
    ...(rig.influences === 8 ? { JOINTS_1: b.add(joints1, "VEC4"), WEIGHTS_1: b.add(weights1, "VEC4") } : {}),
  };
  const indices = b.add(new Uint16Array(g.idx), "SCALAR");
  // The inverse bind matrices of the straight chain: bone k stands k steps up.
  const ibm = [];
  for (let k = 0; k < rig.bones; k++) ibm.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, r5(-k * rig.step), 0, 1);
  const ibms = b.add(new Float32Array(ibm), "MAT4");
  const bytes = b.bytes();
  // Nodes: 0 the armature, 1.. the bones (each the child of the one before), then the body.
  const nodes = [{ name: "Armature", children: [1, rig.bones + 1] }];
  for (let k = 0; k < rig.bones; k++) {
    nodes.push({ name: `Bone${k}`, ...(k ? { translation: [0, rig.step, 0] } : {}), rotation: toGltf(boneQuat(REST[name][k])), ...(k + 1 < rig.bones ? { children: [k + 2] } : {}) });
  }
  nodes.push({ name: "Body", mesh: 0, skin: 0 });
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/skinned3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    skins: [{ joints: Array.from({ length: rig.bones }, (_, k) => k + 1), inverseBindMatrices: ibms, skeleton: 1 }],
    meshes: [{ name: "Body", primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{ name: "Skin", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`, byteLength: bytes.length }],
  });
}

// --- the morphed mesh ---------------------------------------------------------------------------------------------------------

/** The morph mesh's tube (12 sides, 1.6 m) and its two targets: a bulge about the middle and a lean that grows with height. */
export const MORPH = Object.freeze({ height: 1.6, sides: 12, rings: 17, radius: 0.34, names: ["bulge", "lean"], weights: [0.7, 0.45] });

/** Target `t`'s displacement of the rest point `p`. */
function displacement(t, p) {
  const h = MORPH.height;
  if (t === 0) {
    const k = 0.7 * Math.sin((Math.PI * p[1]) / h);
    return [p[0] * k, 0, p[2] * k];
  }
  const u = p[1] / h;
  return [0.5 * u * u, 0.12 * u, 0];
}

/** The rest normal `n` at `p` as target `t` moves it (at weight 1): through the inverse transpose of the displacement's Jacobian, found by differences. */
function movedNormal(t, p, n) {
  const e = 1e-4, J = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let c = 0; c < 3; c++) {
    const a = [...p], b = [...p];
    a[c] += e;
    b[c] -= e;
    const da = displacement(t, a), db = displacement(t, b);
    for (let r = 0; r < 3; r++) J[r][c] += (da[r] - db[r]) / (2 * e);
  }
  // The inverse transpose by cofactors: (J⁻ᵀ)_ij = cofactor_ij / det.
  const cof = (i, j) => {
    const r = [0, 1, 2].filter((x) => x !== i), c = [0, 1, 2].filter((x) => x !== j);
    return (((i + j) % 2 ? -1 : 1) * (J[r[0]][c[0]] * J[r[1]][c[1]] - J[r[0]][c[1]] * J[r[1]][c[0]]));
  };
  const det = J[0][0] * cof(0, 0) + J[0][1] * cof(0, 1) + J[0][2] * cof(0, 2);
  const m = [0, 1, 2].map((i) => [0, 1, 2].reduce((s, j) => s + (cof(i, j) / det) * n[j], 0));
  const l = Math.hypot(...m);
  return m.map((c) => c / l);
}

/** The morph mesh: rest geometry, and per target the position and normal deltas (normals moved by the target, minus the rest). */
export function morphGeometry() {
  const g = tube({ sides: MORPH.sides, rings: MORPH.rings, height: MORPH.height, radius: () => MORPH.radius });
  g.targets = MORPH.names.map((_, t) => {
    const positions = [], normals = [];
    for (let v = 0; v < g.ys.length; v++) {
      const p = g.pos.slice(v * 3, v * 3 + 3), n = g.nrm.slice(v * 3, v * 3 + 3);
      positions.push(...displacement(t, p).map(r5));
      normals.push(...movedNormal(t, p, n).map((c, i) => r5(c - n[i])));
    }
    return { positions, normals };
  });
  return g;
}

/** The morph model's glTF text: one mesh, no skin, two targets with their default weights at 0. */
export function morphGltf() {
  const g = morphGeometry(), b = new Buffers();
  const attributes = { POSITION: b.add(new Float32Array(g.pos), "VEC3", bounds(g.pos)), NORMAL: b.add(new Float32Array(g.nrm), "VEC3") };
  const targets = g.targets.map((t) => ({ POSITION: b.add(new Float32Array(t.positions), "VEC3", bounds(t.positions)), NORMAL: b.add(new Float32Array(t.normals), "VEC3") }));
  const indices = b.add(new Uint16Array(g.idx), "SCALAR");
  const bytes = b.bytes();
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/skinned3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Column", mesh: 0 }],
    meshes: [{ name: "Column", primitives: [{ attributes, indices, material: 0, targets }], weights: [0, 0], extras: { targetNames: MORPH.names } }],
    materials: [{ name: "Skin", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`, byteLength: bytes.length }],
  });
}

/** The pose clip (`myco.anim-source@1`, `animation/animSource.ts`): every bone's rotation, the same at every key, so any time gives the pose. */
export function poseClip(pose = POSE_B, name = "Pose B") {
  const tracks = pose.map((p, k) => {
    const q = boneQuat(p);
    return { kind: "bone", target: { bone: `Bone${k}` }, rotation: [[0, ...q], [0.5, ...q], [1, ...q]] };
  });
  return { format: "myco.anim-source@1", name, duration: 1, loop: true, tracks };
}

// --- posing on the CPU, as the engine poses ------------------------------------------------------------------------------------

/** A rig's skin matrices in the glTF's space for bones with rotations `rot` (glTF quaternions): world pose times the inverse bind. */
function skinMatrices(rig, rot) {
  const out = [];
  let world = identity();
  for (let k = 0; k < rig.bones; k++) {
    world = matMul(world, fromTrs([0, k ? rig.step : 0, 0], rot[k]));
    out.push(matMul(world, fromTrs([0, -k * rig.step, 0], [0, 0, 0, 1])));
  }
  return out;
}

/** A rig's vertices posed (in the engine's space: the import mirrors x), by `pose` (bend and twist of each bone, the engine's space). */
export function posedRig(name, pose) {
  const rig = RIGS[name], g = rigGeometry(rig), m = skinMatrices(rig, pose.map((p) => toGltf(boneQuat(p))));
  const points = [];
  for (let v = 0; v < g.ys.length; v++) {
    const p = g.pos.slice(v * 3, v * 3 + 3), q = [0, 0, 0];
    for (const [k, w] of g.influences[v]) {
      const s = apply(m[k], p);
      for (let c = 0; c < 3; c++) q[c] += w * s[c];
    }
    points.push([-q[0], q[1], q[2]]);
  }
  return points;
}

/** The morph mesh's vertices at `weights` (in the engine's space). */
export function morphedPoints(weights = MORPH.weights) {
  const g = morphGeometry(), points = [];
  for (let v = 0; v < g.ys.length; v++) {
    const q = g.pos.slice(v * 3, v * 3 + 3);
    weights.forEach((w, t) => g.targets[t].positions.slice(v * 3, v * 3 + 3).forEach((d, c) => (q[c] += w * d)));
    points.push([-q[0], q[1], q[2]]);
  }
  return points;
}

// --- the scene --------------------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";

/** The material files: every one the lit shader, opaque. */
export function materials() {
  const m = {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    "rig-a": { color: "#d9822b", roughness: 0.5 },
    "rig-b": { color: "#3d8bb0", roughness: 0.5 },
    rig8: { color: "#7d5ba6", roughness: 0.45 },
    morph: { color: "#3d8b6e", roughness: 0.55 },
  };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: MATERIAL, ...fields }]));
}

/**
 * The skinned and morphed objects: `{ id, name, kind, model, material, position, yaw, pose (bends and twists of each bone),
 * clip, weights, tests }`. every rig is held by an Animator's constant-pose clip.
 */
export function objects() {
  return [
    { id: "rig4-a", name: "rig4-a", kind: "rig4", model: "rig4", material: "rig-a", position: [4.4, 0.05, 1], yaw: 0, pose: POSE_A, clip: "pose-a", tests: "a skinned mesh with 4 influences a vertex, held in a bent pose by an Animator whose clip is one pose at every time" },
    { id: "rig4-b", name: "rig4-b", kind: "rig4", model: "rig4", material: "rig-b", position: [1.9, 0.05, 1], yaw: 0, pose: POSE_B, clip: "pose-b", tests: "the same mesh and skeleton asset as rig4-a in another pose: an Animator whose clip holds one pose at every time" },
    { id: "rig8", name: "rig8", kind: "rig8", model: "rig8", material: "rig8", position: [-0.6, 0.05, 1], yaw: 0, pose: POSE_8, clip: "pose-rig8", tests: "a skinned mesh with 8 influences a vertex (JOINTS_1, WEIGHTS_1; the sidecar's `animation.influences`), in a strong S-shaped pose from a constant clip" },
    { id: "morph", name: "morph", kind: "morph", model: "morph", material: "morph", position: [-3.1, 0.05, 1], yaw: 0, weights: MORPH.weights, tests: "a mesh with two morph targets (bulge, lean) at fixed weights 0.7 and 0.45; no skin, no skeleton" },
  ];
}

/** The scene file's JSON. */
export function scene() {
  const nodes = sceneHead();
  nodes.push({ id: "floor", name: "floor", components: [transform([0, 0, 0], [0, 0], [4, 1, 4]), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false, receiveShadows: true } }] });
  for (const o of objects()) {
    const renderer = (extra) => ({ type: "engine.SkinnedMeshRenderer", data: { mesh: `asset:${RIGS[o.model]?.file ?? "models/morph.gltf"}`, material: `asset:materials/${o.material}.material.json`, ...extra, castShadows: true, receiveShadows: true } });
    if (o.kind === "morph") {
      nodes.push({ id: o.id, name: o.name, components: [transform(o.position, [o.yaw, 0]), renderer({ morphWeights: o.weights })] });
      continue;
    }
    const components = [transform(o.position, [o.yaw, 0]), { type: "engine.Skeleton", data: { skeleton: `asset:${RIGS[o.model].file}#Skeleton` } }];
    if (o.clip) components.push({ type: "engine.Animator", data: { defaultClip: `asset:clips/${o.clip}.anim.json` } });
    nodes.push({ id: o.id, name: o.name, components });
    nodes.push({ id: `${o.id}-body`, name: `${o.name}-body`, parent: o.id, components: [transform(), renderer({})] });
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json. */
export const project = () => projectJson("Render core fixture: skinned 3D");

// --- the layout check ---------------------------------------------------------------------------------------------------------

/** An object's posed vertices in the world. */
export function worldPoints(o) {
  const local = o.kind === "morph" ? morphedPoints(o.weights) : posedRig(o.model, o.pose);
  return local.map((p) => add(turn(p, o.yaw), o.position));
}

/**
 * Where the layout fails: an object with a posed vertex outside the frame at a station (with `margin` to spare), a
 * caster whose highest vertex's shadow on the ground falls outside the frame, two objects whose poses do not differ
 * (the two rigs sharing a mesh) or a pose that is the bind pose, two objects whose points come within 0.15 m of each other.
 */
export function layoutProblems(list = objects(), sts = [...stations(), parseStation("yaw-15")], margin = 0.03) {
  const problems = [];
  const points = new Map(list.map((o) => [o.name, worldPoints(o)]));
  for (const s of sts) {
    const v = viewAt(s);
    let lit = 0;
    for (const o of list) {
      const out = points.get(o.name).filter((p) => !v.inFrame(p, margin)).length;
      if (out) problems.push(`${s.name}: ${out} of ${o.name}'s vertices are outside the frame`);
      const top = points.get(o.name).reduce((a, p) => (p[1] > a[1] ? p : a));
      const tip = add(top, scale3(SUN_TRAVELS, top[1] / -SUN_TRAVELS[1]));
      if (v.inFrame(tip, margin)) lit++;
    }
    if (lit < Math.min(3, list.length)) problems.push(`${s.name}: only ${lit} casters' shadows (their tops') fall in the frame (3 wanted)`);
  }
  const spread = (a, b) => Math.max(...a.map((p, i) => Math.hypot(...sub(p, b[i]))));
  const a = list.find((o) => o.name === "rig4-a"), b = list.find((o) => o.name === "rig4-b");
  if (a && b && spread(posedRig("rig4", a.pose), posedRig("rig4", b.pose)) < 0.4) problems.push("rig4-a and rig4-b are posed alike");
  for (const o of list.filter((x) => x.kind !== "morph")) {
    const bind = REST[o.model].map(() => [0, 0]);
    if (spread(posedRig(o.model, o.pose), posedRig(o.model, bind)) < 0.4) problems.push(`${o.name} is held in its bind pose`);
  }
  const rigs = list.map((o) => points.get(o.name));
  for (let i = 0; i < rigs.length; i++) {
    for (let j = i + 1; j < rigs.length; j++) {
      const gap = Math.min(...rigs[i].flatMap((p) => rigs[j].map((q) => Math.hypot(...sub(p, q)))));
      if (gap < 0.15) problems.push(`${list[i].name} and ${list[j].name} come within ${r3(gap)} m of each other`);
    }
  }
  return problems;
}

// --- the files ----------------------------------------------------------------------------------------------------------------

/** The models' import settings: no occluder, lightmap UVs or distance field; the 8-influence rig asks for 8 influences. */
const modelMeta = (extra = {}) => json({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off", ...extra });

/** Every file the script makes: project path → its text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  out.set(RIGS.rig4.file, rigGltf("rig4"));
  out.set(`${RIGS.rig4.file}.meta.json`, modelMeta());
  out.set(RIGS.rig8.file, rigGltf("rig8"));
  out.set(`${RIGS.rig8.file}.meta.json`, modelMeta({ animation: { influences: 8 } }));
  out.set("models/morph.gltf", morphGltf());
  out.set("models/morph.gltf.meta.json", modelMeta());
  out.set("clips/pose-a.anim.json", json(poseClip(POSE_A, "Pose A")));
  out.set("clips/pose-b.anim.json", json(poseClip()));
  out.set("clips/pose-rig8.anim.json", json(poseClip(POSE_8, "Pose rig8")));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[skinned3d] the layout does not hold:\n  ${problems.slice(0, 30).join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[skinned3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[skinned3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
