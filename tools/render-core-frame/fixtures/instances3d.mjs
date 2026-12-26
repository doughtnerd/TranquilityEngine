#!/usr/bin/env node
// The reference harness's instancing fixture (task S0d-1; serves core-frame tasks D24 and F25): a project whose picture
// on Babylon's path uses only what the core frame draws at this milestone, with two groups of MeshRenderers that share a
// mesh and a material, so the engine draws each group as instances of one source mesh (ADR 0108, `meshBatches.ts`). There
// is no instancing component: renderers of one geometry, one drawn material and one set of shadow settings ARE the
// instances, and the material's `"instancing"` field picks how the group is drawn: `thin` (one thin-instance matrix
// buffer, culled as one box, a mirrored instance in a second batch: ruling R54) or `auto` (a Babylon InstancedMesh each,
// culled each). This script makes every file of `fixtures/instances3d/` but its README: the project, the scene and the
// materials. No texture, no model.
//
//   node tools/render-core-frame/fixtures/instances3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// an instance meant to be seen leaves the camera's frame at a harness station, one meant to be out of view enters it, no
// outside caster's shadow falls into the view, or a group is not what the README says (`layoutProblems`).
//
// This module also holds the small pieces the sibling fixtures skinned3d and terrain3d share (the frame test at a station,
// the file writer and comparer, the scene's compact JSON): they import them from here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { DEFAULT_STATIONS, parseStations } from "../stations.mjs";
import { CAMERA, SUN_TRAVELS, decodeOwnPng, yawPitch } from "./basic3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./instances3d/", import.meta.url));
export { CAMERA, SUN_TRAVELS };

// --- small maths (shared with skinned3d and terrain3d) ----------------------------------------------------------------

export const deg = (d) => (d * Math.PI) / 180;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const r3 = (v) => Math.round(v * 1e3) / 1e3;
export const r7 = (v) => Math.round(v * 1e7) / 1e7;

/** `v` turned by yaw then pitch (degrees), as basic3d's `yawPitch(yaw, pitch)` turns it. */
export function turn(v, yaw, pitch = 0) {
  const p = deg(pitch), y = deg(yaw);
  const [x0, y0, z0] = v;
  const y1 = y0 * Math.cos(p) - z0 * Math.sin(p), z1 = y0 * Math.sin(p) + z0 * Math.cos(p);
  return [x0 * Math.cos(y) + z1 * Math.sin(y), y1, -x0 * Math.sin(y) + z1 * Math.cos(y)];
}

/** The yaw and pitch (degrees) that turn +Z to the unit vector `d` (a light shines along its node's +Z). */
export function aim(d) {
  return { yaw: (Math.atan2(d[0], d[2]) * 180) / Math.PI, pitch: (Math.asin(-d[1]) * 180) / Math.PI };
}

/** A seeded generator in [0, 1): mulberry32, so the same seed gives the same numbers on every machine. */
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- the frame at a station ---------------------------------------------------------------------------------------------

/** The stations the layout is checked at: the harness's defaults (`scene` and `yaw15`). */
export const stations = () => parseStations(DEFAULT_STATIONS.join(","));

/**
 * The camera at `station` (stations.mjs: the authored camera turned about the vertical by `yaw`, about its own x by
 * `pitch`; page.mjs `holdStation`) as a test: `inFrame(point, margin)` says whether a world point is inside its frame
 * (a margin is a share of the half-size; negative widens the frame). `right` is the screen's right: the camera node's
 * own +X (world +X for the unturned camera), as the engine's view takes it (`src/engine/render/visibility/views.ts`
 * `cameraView`: the node's world matrix column 0 is the view's right, and clip x is `sx · right · (q − p)`; the engine
 * is left-handed, +Y up, +Z forward, ADR 0164). A positive yaw turns the camera to its right (`Transform.rotateY`).
 * Pinned by instances3d.test.mjs against the engine's own view matrix.
 */
export function viewAt(station, camera = CAMERA) {
  const yaw = station.yaw, pitch = camera.pitch + station.pitch;
  const forward = turn([0, 0, 1], yaw, pitch), up = turn([0, 1, 0], yaw, pitch), right = turn([1, 0, 0], yaw, pitch);
  const tanV = Math.tan(deg(camera.fieldOfView) / 2), tanH = tanV * camera.aspect;
  const inFrame = (p, margin = 0.03) => {
    const v = sub(p, camera.position), z = dot(v, forward);
    return z > camera.near && Math.abs(dot(v, right)) / z <= tanH * (1 - margin) && Math.abs(dot(v, up)) / z <= tanV * (1 - margin);
  };
  return { forward, up, right, tanV, tanH, inFrame, depth: (p) => dot(sub(p, camera.position), forward) };
}

/** The unit shapes' points the layout looks at: a box's corners, a quad's, a ball's six poles. */
export function corners(shape) {
  const h = 0.5;
  if (shape === "quad") return [[-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0]];
  if (shape === "ball") return [[h, 0, 0], [-h, 0, 0], [0, h, 0], [0, -h, 0], [0, 0, h], [0, 0, -h]];
  const out = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) out.push([x, y, z]);
  return out;
}

/** An object's point `p` (its own space) in the world: scaled, turned, moved. */
export const place = (o, p) => add(turn([p[0] * o.scale[0], p[1] * o.scale[1], p[2] * o.scale[2]], o.rotation[0], o.rotation[1]), o.position);

/** Where the sun puts the shadow of an object's top centre on the ground plane. */
export function shadowTip(o) {
  const top = place(o, [0, 0.5, 0]);
  return add(top, scale3(SUN_TRAVELS, top[1] / -SUN_TRAVELS[1]));
}

// --- files (shared) -------------------------------------------------------------------------------------------------------

/**
 * JSON text, two-space indented, a list of plain numbers on one line (a scene of hundreds of nodes stays a few hundred
 * kilobytes at most) and a newline at the end.
 */
export function json(value) {
  const text = JSON.stringify(value, null, 2).replace(/\[\n\s+(-?[\d.e+-]+(?:,\n\s+-?[\d.e+-]+)*)\n\s+\]/g, (_, body) => `[${body.replace(/,\n\s+/g, ", ")}]`);
  return `${text}\n`;
}

/** A Transform component's JSON: the fields that differ from the default only. */
export function transform(position, rotation, scale) {
  const data = {};
  if (position && position.some((v) => v !== 0)) data.position = position;
  if (rotation && (rotation[0] !== 0 || rotation[1] !== 0)) data.rotation = yawPitch(rotation[0], rotation[1]);
  if (scale && scale.some((v) => v !== 1)) data.scale = scale;
  return { type: "engine.Transform", data };
}

/** The camera, the cascaded sun, the ambient light and the empty environment every fixture of this family starts its scene with. */
export function sceneHead(camera = CAMERA) {
  const sun = aim(SUN_TRAVELS);
  return [
    { id: "camera", name: "Camera", components: [transform(camera.position, [0, camera.pitch]), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: camera.fieldOfView } }, { type: "engine.PostProcessing", data: {} }] },
    { id: "sun", name: "Sun", components: [transform([0, 6, 0], [r7(sun.yaw), r7(sun.pitch)]), { type: "engine.Light", data: { type: "directional", color: [1, 0.96, 0.9, 1], intensity: 1.4, castShadows: true, shadowQuality: "pcf" } }] },
    { id: "ambient", name: "Ambient Light", components: [transform(), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }] },
    // No image-based light, as basic3d (its README cites the lines): an Environment with no map and intensity 0.
    { id: "environment", name: "Environment", components: [transform(), { type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }] },
  ];
}

/** project.json: as shadows3d's (no bootstrap and no graphics: the harness starts its World paused and adds its tiers). */
export function projectJson(name) {
  return {
    name,
    display: { width: 1280, height: 720, backgroundColor: "#6d7f94" },
    time: { fixedDeltaTime: 1 / 60 },
    render: { sortingLayers: ["Default"], pixelsPerUnit: 100 },
    autoload: [],
  };
}

/**
 * The files under `dir` that differ from what a fixture's script makes (`files`: path → text or bytes). A PNG is compared
 * by its pixels (zlib's bytes may differ between builds), `pngPixels` decoding one (basic3d's reads only its own 8-bit
 * RGBA); the rest as text with line ends made `\n`.
 */
export async function differencesOf(files, dir, pngPixels = decodeOwnPng) {
  const out = [];
  for (const [path, want] of files) {
    const full = join(dir, path);
    if (!existsSync(full)) {
      out.push(`${path}: missing`);
      continue;
    }
    const have = readFileSync(full);
    if (path.endsWith(".png")) {
      const [a, b] = [await pngPixels(have), await pngPixels(want)];
      if (a.width !== b.width || a.height !== b.height || !Buffer.from(a.rgba).equals(Buffer.from(b.rgba))) out.push(`${path}: other pixels`);
    } else if (have.toString("utf8").replaceAll("\r\n", "\n") !== String(want)) out.push(`${path}: other text`);
  }
  return out;
}

/** Writes a fixture's files under `dir`. */
export function writeFiles(files, dir) {
  for (const [path, data] of files) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
}

// --- materials ----------------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";

/** The material files: `materials/<name>.material.json` → its JSON. Every one is the lit shader, opaque. */
export function materials() {
  const m = {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    // Group A draws as one thin-instance buffer (ADR 0108: "instancing": "thin"); group B as Babylon InstancedMeshes (the default, "auto").
    crate: { color: "#c97b3a", roughness: 0.55, instancing: "thin" },
    orb: { color: "#3d8bb0", roughness: 0.35 },
  };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: MATERIAL, ...fields }]));
}

// --- the scene ----------------------------------------------------------------------------------------------------------

const CUBE = "builtin:cube", SPHERE = "builtin:sphere", PLANE = "builtin:plane";
const SHAPE = { [CUBE]: "box", [SPHERE]: "ball", [PLANE]: "plane" };

/** The groups (Transform-only parents at the origin), in the order the scene lists them. */
export const GROUPS = Object.freeze({ A: "instances-a", B: "instances-b" });

/**
 * The scene's drawn objects, in world space: `{ id, name, group, kind, mesh, material, position, rotation (yaw, pitch
 * degrees), scale, casts, receives, seen, tests }`. `kind` says what an instance is for: `field` (in view at every
 * station), `pillar` (outside the view at every station, its shadow falling in), `behind` (outside it, behind the camera),
 * `mirrored` (a negative scale, in view). Built from seeded numbers: every run gives the same list.
 */
export function objects() {
  const out = [];
  const add = (o) => out.push({ rotation: [0, 0], scale: [1, 1, 1], casts: true, receives: true, seen: true, ...o });
  add({ id: "floor", name: "floor", group: null, kind: "floor", mesh: PLANE, material: "floor", position: [0, 0, 0], scale: [8, 1, 8], casts: false, seen: true, tests: "an 80 × 80 m receiver that casts nothing" });
  const views = stations().map((s) => viewAt(s));
  const everyCornerIn = (o, margin) => views.every((v) => corners(SHAPE[o.mesh]).every((c) => v.inFrame(place(o, c), margin)));
  const anyCornerIn = (o, margin) => views.some((v) => corners(SHAPE[o.mesh]).some((c) => v.inFrame(place(o, c), margin)));
  const kept = (o) => (o.seen ? everyCornerIn(o, 0.04) : !anyCornerIn(o, -0.04));
  const rnd = random(0x1a57a9ce);
  const pick = (lo, hi) => lo + (hi - lo) * rnd();
  let a = 0, b = 0;
  const addA = (o) => {
    const n = `crate-${String(a).padStart(3, "0")}`;
    const full = { rotation: [0, 0], scale: [1, 1, 1], casts: true, receives: true, id: n, name: n, group: GROUPS.A, mesh: CUBE, material: "crate", ...o };
    if (kept(full)) (add(full), a++);
  };
  const addB = (o) => {
    const n = `orb-${String(b).padStart(3, "0")}`;
    const full = { rotation: [0, 0], scale: [1, 1, 1], casts: true, receives: true, id: n, name: n, group: GROUPS.B, mesh: SPHERE, material: "orb", ...o };
    if (kept(full)) (add(full), b++);
  };
  // Group A, the field: a jittered grid of boxes, each turned about the vertical, scaled on its own axes, a few tipped over.
  // Those not wholly inside the frame at both stations are left out (the frame is narrower than the grid).
  for (let iz = 0; iz < 16; iz++) {
    for (let ix = 0; ix < 22; ix++) {
      const x = -12 + 1.7 * ix + pick(-0.12, 0.12), z = 2.2 + 1.7 * iz + pick(-0.12, 0.12);
      const s = [r3(pick(0.4, 0.8)), r3(pick(0.4, 1.7)), r3(pick(0.4, 0.8))];
      const tipped = rnd() < 0.12;
      const yaw = r3(pick(0, 360)), pitch = tipped ? r3(pick(15, 40)) : 0;
      addA({ kind: "field", position: [r3(x), tipped ? r3(Math.max(...s) * 0.7) : r3(s[1] / 2), r3(z)], rotation: [yaw, pitch], scale: s, seen: true, tests: "a jittered-grid instance: turned, scaled on each axis" });
    }
  }
  // The mirrored one: scaled -1 in x (a thin batch holds it apart, ruling R54), in view, near the middle of the field.
  addA({ id: "crate-mirrored", name: "crate-mirrored", kind: "mirrored", position: [2.4, 0.5, 1.1], rotation: [25, 0], scale: [-0.9, 1, 0.9], seen: true, tests: "scale x negative: the winding turned round, drawn with the other face culling" });
  // The pillars: tall thin instances beyond the frame's right edge (+X) whose shadows run into the view (the sun travels to -X).
  for (let i = 0; i < 12; i++) {
    const height = r3(6.5 + (i % 4) * 0.9);
    addA({ kind: "pillar", position: [r3(20.5 + 1.8 * (i % 3)), r3(height / 2), r3(-3 + 1.5 * Math.floor(i / 3) + (i % 3) * 0.4)], rotation: [r3(pick(0, 90)), 0], scale: [0.7, height, 0.7], seen: false, tests: "outside the view, its shadow inside it" });
  }
  // Behind the camera and out at the left (-X): instances in no frame.
  for (let i = 0; i < 24; i++) {
    const behind = i < 14;
    addA({ kind: "behind", position: behind ? [r3(-6.6 + 2.2 * (i % 7)), 0.5, r3(-26 + 3 * Math.floor(i / 7))] : [r3(-24 - 2 * (i % 5)), 0.5, r3(-1 + 3 * Math.floor((i - 14) / 5))], rotation: [r3(pick(0, 360)), 0], scale: [r3(pick(0.6, 1.4)), 1, r3(pick(0.6, 1.4))], seen: false, tests: behind ? "behind the camera" : "beyond the frame's left edge" });
  }
  // Group B: spheres of another material on a looser grid in front, stretched on their own axes; and outside the frame.
  for (let iz = 0; iz < 5; iz++) {
    for (let ix = 0; ix < 14; ix++) {
      const x = -7.8 + 1.3 * ix + pick(-0.15, 0.15), z = -5.2 + 1.2 * iz + pick(-0.15, 0.15);
      const s = [r3(pick(0.45, 0.9)), r3(pick(0.4, 1.0)), r3(pick(0.45, 0.9))];
      addB({ kind: "field", position: [r3(x), r3(0.25 + s[1] / 2 + pick(0, 0.9)), r3(z)], rotation: [r3(pick(0, 180)), 0], scale: s, seen: true, tests: "a sphere of the second group, stretched on its axes" });
    }
  }
  addB({ id: "orb-mirrored", name: "orb-mirrored", kind: "mirrored", position: [-1.2, 0.6, 0.9], scale: [-0.8, 0.6, 0.8], seen: true, tests: "scale x negative, in the auto group" });
  for (let i = 0; i < 6; i++) addB({ kind: "pillar", position: [r3(27 + 2 * (i % 2)), 3, r3(-4 + 2.2 * Math.floor(i / 2))], scale: [1, 6, 1], seen: false, tests: "outside the view, an ellipsoid whose shadow runs into it" });
  for (let i = 0; i < 6; i++) addB({ kind: "behind", position: [r3(-5 + 2 * i), 0.6, -17], scale: [1.2, 1.2, 1.2], seen: false, tests: "behind the camera" });
  return out;
}

/** The scene file's JSON. */
export function scene() {
  const nodes = sceneHead();
  for (const g of Object.values(GROUPS)) nodes.push({ id: g, name: g, components: [transform()] });
  for (const o of objects()) {
    const node = { id: o.id, name: o.name };
    if (o.group) node.parent = o.group;
    node.components = [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: o.casts, receiveShadows: o.receives } }];
    nodes.push(node);
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json. */
export const project = () => projectJson("Render core fixture: instances 3D");

// --- the layout check ---------------------------------------------------------------------------------------------------

/**
 * Where the layout fails at `stations`: an instance meant to be seen with a corner outside the frame (with `margin`, a
 * share of the half-size, to spare), one meant to be out of view with a corner inside it, no pillar whose shadow tip
 * (its top's shadow on the ground) falls in the frame at every station, a group with fewer instances than the README
 * says, a group that shares a mesh or a material with the other, or without a mirrored or a seen and an unseen member.
 * The floor is left out of the frame test. Returns sentences.
 */
export function layoutProblems(list = objects(), sts = stations(), margin = 0.03) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s);
    for (const o of list) {
      if (o.kind === "floor") continue;
      const pts = corners(SHAPE[o.mesh]).map((c) => place(o, c));
      if (o.seen && !pts.every((p) => v.inFrame(p, margin))) problems.push(`${s.name}: ${o.name} leaves the frame`);
      if (!o.seen && pts.some((p) => v.inFrame(p, -margin))) problems.push(`${s.name}: ${o.name} is meant to be out of view but enters the frame`);
    }
    const lit = list.filter((o) => o.kind === "pillar" && o.casts && v.inFrame(shadowTip(o), margin));
    if (lit.length < 4) problems.push(`${s.name}: only ${lit.length} outside pillars' shadows fall in the frame (4 wanted)`);
  }
  const of = (g) => list.filter((o) => o.group === g);
  const [a, b] = [of(GROUPS.A), of(GROUPS.B)];
  if (a.length < 250) problems.push(`group A holds ${a.length} instances (250 wanted)`);
  if (b.length < 30) problems.push(`group B holds ${b.length} instances (30 wanted)`);
  for (const [name, g] of [["A", a], ["B", b]]) {
    if (new Set(g.map((o) => o.mesh)).size !== 1 || new Set(g.map((o) => o.material)).size !== 1) problems.push(`group ${name} is not one mesh and one material`);
    if (g.filter((o) => o.scale.some((c) => c < 0)).length !== 1) problems.push(`group ${name} has not exactly one mirrored instance`);
    if (!g.some((o) => o.seen) || !g.some((o) => !o.seen)) problems.push(`group ${name} lacks instances inside or outside the view`);
    if (!g.some((o) => o.scale[0] !== o.scale[2] && o.scale.every((c) => c > 0))) problems.push(`group ${name} has no non-uniformly scaled instance`);
    if (!g.some((o) => o.rotation[0] % 360 !== 0)) problems.push(`group ${name} has no turned instance`);
  }
  // No two instances interpenetrate (their bounding balls, shrunk to 70%, stay apart): every one stands in plain view.
  const reach = (o) => 0.5 * Math.max(Math.abs(o.scale[0]), Math.abs(o.scale[2])) * (SHAPE[o.mesh] === "box" ? Math.SQRT2 : 1) * 0.8;
  const solid = list.filter((o) => o.kind !== "floor");
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      if (Math.hypot(solid[i].position[0] - solid[j].position[0], solid[i].position[2] - solid[j].position[2]) < reach(solid[i]) + reach(solid[j])) problems.push(`${solid[i].name} and ${solid[j].name} overlap`);
    }
  }
  if (a[0] && b[0] && (a[0].mesh === b[0].mesh || a[0].material === b[0].material)) problems.push("the two groups share a mesh or a material");
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[instances3d] the layout does not hold:\n  ${problems.slice(0, 30).join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[instances3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[instances3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
