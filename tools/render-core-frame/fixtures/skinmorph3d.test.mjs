// The skinmorph3d fixture: its committed files are what fixtures/skinmorph3d.mjs makes; the layout holds (every morphed
// and posed vertex is in the frame at the scene and yaw15 stations, the shadows fall in view, each draw shows what it
// is there for); the one model has a skin of 4 influences AND one morph target with position deltas only; this
// script's posing with the target at 0 is skinned3d's posing of the same rig; it holds nothing the core frame does not
// draw; the harness's project reader takes it; the README names every object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, harnessProject } from "../project.mjs";
import { writeFiles } from "./instances3d.mjs";
import { POSE_A, POSE_B, REST, posedRig } from "./skinned3d.mjs";
import { FIXTURE_DIR, MODEL, differences, files, geometry, layoutProblems, objects, posed, swell } from "./skinmorph3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "").replace(/#.*$/, "");
const sizeOf = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : statSync(join(dir, e.name)).size), 0);
const far = (p, q) => Math.max(...p.map((x, i) => Math.hypot(x[0] - q[i][0], x[1] - q[i][1], x[2] - q[i][2])));

/** The model read as a loader reads it: its accessors as arrays of rows. */
function gltf(path) {
  const doc = json(path);
  const buffer = Buffer.from(doc.buffers[0].uri.split(",")[1], "base64");
  assert.equal(buffer.length, doc.buffers[0].byteLength, `${path}: the buffer's length`);
  const accessor = (i) => {
    const a = doc.accessors[i], v = doc.bufferViews[a.bufferView];
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type], bytes = { 5126: 4, 5123: 2, 5121: 1 }[a.componentType];
    const at = { 5126: (o) => buffer.readFloatLE(o), 5123: (o) => buffer.readUInt16LE(o), 5121: (o) => buffer.readUInt8(o) }[a.componentType];
    assert.equal(v.byteOffset % 4, 0, `${path}: view ${a.bufferView} aligned`);
    return Array.from({ length: a.count }, (_, r) => Array.from({ length: size }, (_, c) => at(v.byteOffset + (r * size + c) * bytes)));
  };
  return { doc, accessor };
}

test("skinmorph3d: the committed files are the script's (node tools/render-core-frame/fixtures/skinmorph3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("skinmorph3d: running the generator again makes the same files (into a temporary folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skinmorph3d-"));
  try {
    writeFiles(files(), dir);
    assert.deepEqual(await differences(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skinmorph3d: the layout holds at the scene and yaw15 stations", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("skinmorph3d: the layout check refuses a mesh out of frame, a morph that moves nothing, a pose that is the bind pose", () => {
  const list = objects();
  const out = layoutProblems(list.map((o) => (o.name === "bind" ? { ...o, position: [-9, 0, 1] } : o)));
  assert.ok(out.some((p) => /scene: \d+ of bind's vertices are outside the frame/.test(p)), out.join("\n"));
  assert.ok(layoutProblems(list.map((o) => (o.name === "both-a" ? { ...o, weight: 0.01 } : o))).some((p) => /both-a's target moves nothing/.test(p)));
  assert.ok(layoutProblems(list.map((o) => (o.name === "bind" ? { ...o, weight: 0 } : o))).some((p) => /bind's target moves nothing/.test(p)));
  assert.ok(layoutProblems(list.map((o) => (o.name === "both-b" ? { ...o, pose: o.pose.map(() => [0, 0]) } : o))).some((p) => /both-b is held in its bind pose/.test(p)));
});

test("skinmorph3d: the one model has a skin of 4 influences and one target of position deltas alone; weights sum to 1, joints in range", () => {
  const { doc, accessor } = gltf(MODEL.file);
  const prim = doc.meshes[0].primitives[0], a = prim.attributes;
  assert.equal(doc.skins[0].joints.length, MODEL.rig.bones);
  assert.equal(a.JOINTS_1, undefined, "4 influences");
  const joints = accessor(a.JOINTS_0), weights = accessor(a.WEIGHTS_0);
  weights.forEach((w, v) => {
    assert.ok(Math.abs(w.reduce((s, x) => s + x, 0) - 1) < 1e-3, `vertex ${v}'s weights`);
    w.forEach((x, i) => x > 0 && assert.ok(joints[v][i] < MODEL.rig.bones, "joint in range"));
  });
  assert.equal(prim.targets.length, 1);
  assert.deepEqual(Object.keys(prim.targets[0]), ["POSITION"], "no normal deltas: the kernel keeps the rest normal, then turns it by the joints");
  assert.deepEqual(doc.meshes[0].extras.targetNames, [MODEL.target]);
  const deltas = accessor(prim.targets[0].POSITION), pos = accessor(a.POSITION);
  assert.equal(deltas.length, pos.length);
  assert.ok(Math.max(...deltas.map((d) => Math.hypot(...d))) > 0.1, "the target moves the tube");
  pos.forEach((p, v) => swell(p).forEach((c, k) => assert.ok(Math.abs(c - deltas[v][k]) < 1e-4, `vertex ${v}'s delta`)));
  assert.ok(deltas.every((d) => d[1] === 0), "radial: nothing along the bones");
  // the file's rest pose is the bind pose (an unanimated skeleton draws that), and the import settings ask for nothing
  assert.ok(doc.nodes.filter((n) => /^Bone/.test(n.name)).every((n) => n.rotation.join() === "0,0,0,1"));
  assert.deepEqual(json(`${MODEL.file}.meta.json`), { format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off" });
});

test("skinmorph3d: posing here with the target at 0 is skinned3d's posing of the rig; morphing first is neither the pose alone nor the morph alone", () => {
  assert.ok(far(posed(POSE_A, 0), posedRig("rig4", POSE_A)) < 1e-9);
  assert.ok(far(posed(POSE_B, 0), posedRig("rig4", POSE_B)) < 1e-9);
  assert.ok(far(posed(null, 0), posedRig("rig4", REST.rig4)) < 1e-9);
  const a = objects().find((o) => o.name === "both-a");
  const own = posed(a.pose, a.weight);
  assert.ok(far(own, posed(a.pose, 0)) > 0.08, "the morph is seen under the pose");
  assert.ok(far(own, posed(null, a.weight)) > 0.4, "the pose is seen over the morph");
  // The order matters where the pose turns: adding the rest-space delta AFTER the joints (the wrong order) lands elsewhere.
  const g = geometry(), skinned = posed(a.pose, 0);
  const after = skinned.map((p, v) => [p[0] - a.weight * g.deltas[v * 3], p[1] + a.weight * g.deltas[v * 3 + 1], p[2] + a.weight * g.deltas[v * 3 + 2]]);
  assert.ok(far(own, after) > 0.05, `the wrong order differs by ${far(own, after)} m`);
});

test("skinmorph3d: the scene: three Skeletons of one asset, two posed by a clip and one by nothing, each body with its own morph weight", () => {
  const nodes = json("scenes/main.scene.json").nodes, by = (n) => nodes.find((x) => x.name === n);
  const of = (n, type) => by(n).components.find((c) => c.type === type);
  for (const o of objects()) {
    assert.deepEqual(of(o.name, "engine.Skeleton").data, { skeleton: `asset:${MODEL.file}#Skeleton` });
    assert.deepEqual(of(o.name, "engine.Animator")?.data, o.clip ? { defaultClip: `asset:clips/${o.clip}.anim.json` } : undefined, o.name);
    const r = of(`${o.name}-body`, "engine.SkinnedMeshRenderer").data;
    assert.equal(r.mesh, `asset:${MODEL.file}`);
    assert.deepEqual(r.morphWeights, [o.weight]);
    assert.equal(by(`${o.name}-body`).parent, o.id);
  }
  assert.deepEqual(objects().map((o) => o.weight), [0.8, 0, 0.5]);
  for (const name of ["pose-a", "pose-b"]) {
    const clip = json(`clips/${name}.anim.json`);
    assert.equal(clip.format, "myco.anim-source@1");
    assert.deepEqual(clip.tracks.map((t) => t.target.bone), json(MODEL.file).nodes.filter((n) => /^Bone/.test(n.name)).map((n) => n.name));
    for (const t of clip.tracks) for (const key of t.rotation) assert.deepEqual(key.slice(1), t.rotation[0].slice(1), "every key holds the same rotation");
  }
});

test("skinmorph3d: only what the core frame draws: one cascaded sun, opaque lit materials, no post effects, no sky", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.Skeleton", "engine.SkinnedMeshRenderer", "engine.Animator"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  assert.deepEqual(of("engine.Light").map((c) => c.data.type), ["directional", "ambient"]);
  assert.equal(of("engine.Animator").length, 2);
  assert.equal(of("engine.SkinnedMeshRenderer").length, 3);
  assert.deepEqual(of("engine.MeshRenderer").map((c) => [c.node, c.data.mesh, c.data.castShadows]), [["floor", "builtin:plane", false]]);
  for (const c of of("engine.SkinnedMeshRenderer")) {
    assert.ok(c.data.castShadows && c.data.receiveShadows);
    const m = json(assetPath(c.data.material));
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
  }
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tiers");
  assert.equal(harnessProject(project, { shadowTier: HARNESS_SHADOW_TIER_VALUES }).project.graphics.defaultTier, HARNESS_TIER);
});

test("skinmorph3d: every asset the scene names is there; the fixture is small; the README names every object and the command", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of refs) assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
  assert.ok(sizeOf(FIXTURE_DIR) < 150 * 1024, `${sizeOf(FIXTURE_DIR)} bytes`);
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project skinmorph3d/);
  assert.match(readme, /D14/);
});
