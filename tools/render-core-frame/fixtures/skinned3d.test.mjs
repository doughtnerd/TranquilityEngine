// The skinned3d fixture: its committed files are what fixtures/skinned3d.mjs makes; the layout holds (every posed vertex
// of every skinned and morphed mesh is in the frame at the scene and yaw15 stations, the shadows fall in view); the
// glTF models are well formed (4 and 8 influences a vertex, weights that sum to 1, joints in range, outward winding, two
// morph targets with position and normal deltas); the poses are not the bind pose and the two rigs' differ; it holds
// nothing the core frame does not draw; the harness's project reader takes it; the README names every object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, harnessProject } from "../project.mjs";
import { parseStation } from "../stations.mjs";
import { CAMERA, add, dot, sub, turn, viewAt, writeFiles } from "./instances3d.mjs";
import { FIXTURE_DIR, MORPH, POSE_8, POSE_A, POSE_B, REST, RIGS, differences, files, layoutProblems, morphedPoints, objects, posedRig, rigGeometry, worldPoints } from "./skinned3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "").replace(/#.*$/, "");
const sizeOf = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : statSync(join(dir, e.name)).size), 0);

/** A glTF read as a loader reads it: its accessors as arrays of rows. */
function gltf(path) {
  const doc = json(path);
  const buffer = Buffer.from(doc.buffers[0].uri.split(",")[1], "base64");
  assert.equal(buffer.length, doc.buffers[0].byteLength, `${path}: the buffer's length`);
  const accessor = (i) => {
    const a = doc.accessors[i], v = doc.bufferViews[a.bufferView];
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type], bytes = { 5126: 4, 5123: 2, 5121: 1 }[a.componentType];
    const read = { 5126: (o) => buffer.readFloatLE(o), 5123: (o) => buffer.readUInt16LE(o), 5121: (o) => buffer.readUInt8(o) }[a.componentType];
    assert.ok(v.byteOffset + a.count * size * bytes <= v.byteOffset + v.byteLength, `${path}: accessor ${i} fits its view`);
    assert.equal(v.byteOffset % 4, 0, `${path}: view ${a.bufferView} aligned`);
    return Array.from({ length: a.count }, (_, r) => Array.from({ length: size }, (_, c) => read(v.byteOffset + (r * size + c) * bytes)));
  };
  return { doc, accessor };
}

test("skinned3d: the committed files are the script's (node tools/render-core-frame/fixtures/skinned3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("skinned3d: running the generator again makes the same files (into a temporary folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skinned3d-"));
  try {
    writeFiles(files(), dir);
    assert.deepEqual(await differences(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skinned3d: the layout holds at the scene and yaw15 stations", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("skinned3d: the layout check refuses a mesh out of frame, two rigs posed alike, a rig held in its bind pose", () => {
  const list = objects();
  const out = layoutProblems(list.map((o) => (o.name === "morph" ? { ...o, position: [-9, 0, 1] } : o)));
  assert.ok(out.some((p) => /scene: \d+ of morph's vertices are outside the frame/.test(p)), out.join("\n"));
  assert.ok(layoutProblems(list.map((o) => (o.name === "rig4-b" ? { ...o, pose: POSE_A } : o))).some((p) => /rig4-a and rig4-b are posed alike/.test(p)));
  assert.ok(layoutProblems(list.map((o) => (o.name === "rig8" ? { ...o, pose: o.pose.map(() => [0, 0]) } : o))).some((p) => /rig8 is held in its bind pose/.test(p)));
});

test("skinned3d: the rigs: 4 influences a vertex, and 8 in the second model; joints in range, weights sum to 1, outward winding", () => {
  for (const [name, want, bones] of [["rig4", 4, 5], ["rig8", 8, 8]]) {
    const { doc, accessor } = gltf(`models/${name}.gltf`);
    const prim = doc.meshes[0].primitives[0], a = prim.attributes;
    assert.equal(doc.skins[0].joints.length, bones, name);
    assert.equal(!!a.JOINTS_1, want === 8, `${name}: JOINTS_1 only for 8 influences`);
    const joints = [accessor(a.JOINTS_0), a.JOINTS_1 ? accessor(a.JOINTS_1) : null], weights = [accessor(a.WEIGHTS_0), a.WEIGHTS_1 ? accessor(a.WEIGHTS_1) : null];
    const counts = new Map();
    weights[0].forEach((_, v) => {
      let sum = 0, live = 0;
      for (let s = 0; s < (want === 8 ? 2 : 1); s++) {
        for (let i = 0; i < 4; i++) {
          const w = weights[s][v][i];
          sum += w;
          if (w > 0) (live++, assert.ok(joints[s][v][i] < bones, `${name}: joint in range`));
        }
      }
      assert.ok(Math.abs(sum - 1) < 1e-3, `${name}: vertex ${v} weights sum to ${sum}`);
      counts.set(live, (counts.get(live) ?? 0) + 1);
    });
    const most = Math.max(...counts.keys());
    const heavy = [...counts].filter(([live]) => live >= (want === 8 ? 6 : 4)).reduce((n, [, c]) => n + c, 0);
    assert.ok(heavy > weights[0].length / 3, `${name}: many vertices with ${want === 8 ? "6 to 8" : 4} live influences: ${[...counts]}`);
    assert.equal(most, want, `${name}: at most ${want} influences`);
    // Winding: the mesh encloses a positive volume (outward front faces).
    const pos = accessor(a.POSITION), idx = accessor(prim.indices).flat();
    let volume = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const [p, q, r] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => pos[i]);
      volume += (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
    }
    assert.ok(volume > 0.05, `${name}: volume ${volume}`);
    // The bind: inverse bind matrices of the straight chain; the rest pose turns every bone but the first away from it.
    const ibm = accessor(doc.skins[0].inverseBindMatrices);
    ibm.forEach((m, k) => assert.ok(Math.abs(m[13] + k * (name === "rig4" ? 0.5 : 0.3)) < 1e-4 && m[0] === 1 && m[5] === 1, `${name}: bone ${k}'s inverse bind`));
    const bones0 = doc.nodes.filter((n) => /^Bone/.test(n.name));
    assert.equal(bones0.filter((n) => n.rotation.some((c, i) => (i === 3 ? c !== 1 : c !== 0))).length, 0, `${name}: the file's rest pose is the bind pose (an unanimated skeleton draws that, sync.ts 10)`);
  }
  // The importer reads the sidecar's `animation.influences` (animation/import/clips.ts 135-138: 4 or 8) and passes it to meshSkin as
  // `settings.animation?.influences ?? 4` (models/bake.ts 197); meshSkin then reads JOINTS_1 and WEIGHTS_1 beside JOINTS_0 and
  // WEIGHTS_0 whenever the file has them (models/rig.ts 90-93), and limitInfluences keeps `influences` of them (skinWeights.ts 33).
  const meta8 = json("models/rig8.gltf.meta.json");
  assert.equal(meta8.format, "myco.import@1");
  assert.deepEqual(meta8.animation, { influences: 8 }, "the field the importer reads, and nothing else under it");
  assert.ok([4, 8].includes(meta8.animation.influences));
  assert.equal(json("models/rig4.gltf.meta.json").animation, undefined, "4 is the default");
});

test("skinned3d: the morph model has two targets, each with position and normal deltas, and the scene sets both weights above zero", () => {
  const { doc, accessor } = gltf("models/morph.gltf");
  const prim = doc.meshes[0].primitives[0];
  assert.equal(prim.targets.length, 2);
  assert.equal(prim.attributes.JOINTS_0, undefined);
  assert.equal(doc.skins, undefined);
  const count = doc.accessors[prim.attributes.POSITION].count;
  for (const t of prim.targets) {
    for (const key of ["POSITION", "NORMAL"]) {
      const rows = accessor(t[key]);
      assert.equal(rows.length, count);
      assert.ok(rows.some((r) => r.some((c) => Math.abs(c) > 0.01)), `a ${key} delta`);
    }
  }
  const node = JSON.parse(read("scenes/main.scene.json")).nodes.find((n) => n.name === "morph");
  const weights = node.components.find((c) => c.type === "engine.SkinnedMeshRenderer").data.morphWeights;
  assert.deepEqual(weights, MORPH.weights);
  assert.ok(weights.length === 2 && weights.every((w) => w > 0 && w < 1));
  // The two targets move the mesh apart from its rest, and from each other.
  const rest = morphedPoints([0, 0]), a = morphedPoints([1, 0]), b = morphedPoints([0, 1]);
  const far = (p, q) => Math.max(...p.map((x, i) => Math.hypot(x[0] - q[i][0], x[1] - q[i][1], x[2] - q[i][2])));
  assert.ok(far(rest, a) > 0.2 && far(rest, b) > 0.2 && far(a, b) > 0.2);
});

test("skinned3d: the rigs are held in poses that are not the bind pose; each rig's clip is one pose at every key, bound to its bones", () => {
  const list = objects();
  for (const [name, model] of [["pose-a", "rig4"], ["pose-b", "rig4"], ["pose-rig8", "rig8"]]) {
    const clip = json(`clips/${name}.anim.json`);
    assert.equal(clip.format, "myco.anim-source@1");
    assert.equal(clip.additive, undefined);
    const bones = json(`models/${model}.gltf`).nodes.filter((n) => /^Bone/.test(n.name)).map((n) => n.name);
    assert.deepEqual(clip.tracks.map((t) => t.target.bone), bones, name);
    for (const t of clip.tracks) {
      assert.ok(t.rotation.length >= 2);
      for (const key of t.rotation) assert.deepEqual(key.slice(1), t.rotation[0].slice(1), "every key holds the same rotation");
      assert.ok(Math.abs(Math.hypot(...t.rotation[0].slice(1)) - 1) < 1e-3, "unit quaternion");
    }
  }
  const bind = posedRig("rig4", REST.rig4);
  const bind8 = posedRig("rig8", REST.rig8);
  const dist = (p, q) => Math.max(...p.map((x, i) => Math.hypot(x[0] - q[i][0], x[1] - q[i][1], x[2] - q[i][2])));
  assert.ok(dist(posedRig("rig4", POSE_A), bind) > 0.4, "rig4-a is not in the bind pose");
  assert.ok(dist(posedRig("rig4", POSE_B), bind) > 0.4, "rig4-b is not in the bind pose");
  assert.ok(dist(posedRig("rig4", POSE_A), posedRig("rig4", POSE_B)) > 0.4, "the two poses differ");
  assert.ok(dist(posedRig("rig8", POSE_8), bind8) > 0.6, "rig8 bends enough that its far influences matter");
  const nodes = JSON.parse(read("scenes/main.scene.json")).nodes;
  const by = (n) => nodes.find((x) => x.name === n);
  const meshOf = (n) => by(`${n}-body`).components.find((c) => c.type === "engine.SkinnedMeshRenderer").data.mesh;
  const skelOf = (n) => by(n).components.find((c) => c.type === "engine.Skeleton").data.skeleton;
  assert.equal(meshOf("rig4-a"), meshOf("rig4-b"), "the second rig shares the first's mesh");
  assert.equal(skelOf("rig4-a"), skelOf("rig4-b"));
  // No rig is left without an Animator: a Skeleton alone draws the bind pose.
  for (const [n, clip] of [["rig4-a", "pose-a"], ["rig8", "pose-rig8"]]) assert.deepEqual(by(n).components.find((c) => c.type === "engine.Animator").data, { defaultClip: `asset:clips/${clip}.anim.json` });
  assert.deepEqual(by("rig4-b").components.find((c) => c.type === "engine.Animator").data, { defaultClip: "asset:clips/pose-b.anim.json" });
  assert.notEqual(list.find((o) => o.name === "rig8").model, "rig4");
});

test("skinned3d: only what the core frame draws: one cascaded sun, opaque lit materials, skinned and morphed meshes, no post effects, no sky", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.Skeleton", "engine.SkinnedMeshRenderer", "engine.Animator"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  assert.equal(of("engine.Camera").length, 1);
  assert.deepEqual(of("engine.PostProcessing").map((c) => c.data), [{}]);
  const lights = of("engine.Light").map((c) => c.data);
  assert.deepEqual(lights.map((l) => l.type), ["directional", "ambient"]);
  assert.equal(lights[0].castShadows, true);
  assert.deepEqual(of("engine.Environment").map((c) => c.data), [{ map: "", intensity: 0, skybox: false }]);
  assert.equal(of("engine.Animator").length, 3);
  assert.equal(of("engine.SkinnedMeshRenderer").length, 4);
  const floor = of("engine.MeshRenderer");
  assert.deepEqual(floor.map((c) => [c.node, c.data.mesh, c.data.castShadows, c.data.receiveShadows]), [["floor", "builtin:plane", false, true]]);
  for (const c of of("engine.SkinnedMeshRenderer")) {
    assert.equal(c.data.castShadows, true);
    assert.equal(c.data.receiveShadows, true);
    const m = json(assetPath(c.data.material));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
  }
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tiers");
  assert.equal(harnessProject(project, { shadowTier: HARNESS_SHADOW_TIER_VALUES }).project.graphics.defaultTier, HARNESS_TIER);
});

test("skinned3d: every asset the scene names is there; the fixture is small; every file is text the script wrote", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of refs) {
    assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
    if (r.endsWith(".gltf")) assert.equal(json(`${r}.meta.json`).format, "myco.import@1", r);
  }
  assert.ok(sizeOf(FIXTURE_DIR) < 300 * 1024, `${sizeOf(FIXTURE_DIR)} bytes`);
  for (const [path] of files()) assert.ok(/\.json$|\.gltf$/.test(path), path);
});

test("skinned3d: the README names every object and gives the harness's command", () => {
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project skinned3d/);
  assert.match(readme, /D14/);
});

test("skinned3d: the posed-bounds stations (D14b, K40) see a rig's pose and not its rest box", () => {
  // What the README's second command asks the laptop for: at each station the rig's rest box (what the core culled
  // a skinned drawable by before K40) is wholly outside one side of the camera's frame, by 10 cm at least, and a
  // good part of the posed tube is inside it. A core that still culls by the rest box draws nothing of the rig there.
  const readme = read("README.md");
  for (const [name, station, least] of [["rig4-a", "yaw-19pitch-16", 60], ["rig8", "yaw-49pitch-12", 90]]) {
    assert.ok(readme.includes(station), `the README gives ${station}`);
    const o = objects().find((x) => x.name === name), v = viewAt(parseStation(station));
    const rest = rigGeometry(RIGS[o.model]).pos, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < rest.length; i += 3) [-rest[i], rest[i + 1], rest[i + 2]].forEach((c, k) => ((min[k] = Math.min(min[k], c)), (max[k] = Math.max(max[k], c))));
    const corners = [];
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) corners.push(add(turn([x, y, z], o.yaw), o.position));
    // metres outside each side of the frame (right, left, top, bottom), at the point's depth
    const outside = (p) => {
      const d = sub(p, CAMERA.position), z = dot(d, v.forward), x = dot(d, v.right), y = dot(d, v.up);
      return [x - z * v.tanH, -x - z * v.tanH, y - z * v.tanV, -y - z * v.tanV];
    };
    const sides = corners.map(outside);
    assert.ok([0, 1, 2, 3].some((side) => sides.every((s) => s[side] > 0.1)), `${station}: ${name}'s rest box is out of the frame`);
    const seen = worldPoints(o).filter((p) => v.inFrame(p, 0.03)).length;
    assert.ok(seen >= least, `${station}: ${seen} of ${name}'s posed vertices are in the frame (${least} at least)`);
  }
});

test("skinned3d: left to right on the screen the objects stand morph, rig8, rig4-b, rig4-a (the camera's right is +X: up × forward, left-handed)", () => {
  const cam = objects().length && JSON.parse(read("scenes/main.scene.json")).nodes.find((n) => n.name === "Camera");
  assert.ok(cam);
  const forward = [0, 0, 1], up = [0, 1, 0];
  const right = [up[1] * forward[2] - up[2] * forward[1], up[2] * forward[0] - up[0] * forward[2], up[0] * forward[1] - up[1] * forward[0]];
  assert.deepEqual(right, [1, 0, 0]);
  // The shared helper agrees (instances3d.test.mjs pins it against the engine's view matrix).
  assert.deepEqual(viewAt({ name: "scene", yaw: 0, pitch: 0 }).right.map((c) => Math.round(c * 1e9) / 1e9 + 0), [1, 0, 0]);
  const order = objects().map((o) => [o.name, o.position[0] * right[0] + o.position[2] * right[2]]).sort((a, b) => a[1] - b[1]).map(([n]) => n);
  assert.deepEqual(order, ["morph", "rig8", "rig4-b", "rig4-a"]);
  const readme = read("README.md");
  assert.ok(readme.indexOf("`morph` (x") < readme.indexOf("`rig8` (") && readme.indexOf("`rig8` (") < readme.indexOf("`rig4-b` (") && readme.indexOf("`rig4-b` (") < readme.indexOf("`rig4-a` ("), "the README lists them in that order");
});
