// The instances3d fixture: its committed files are what fixtures/instances3d.mjs makes; the layout holds (the instances
// meant to be seen are in the frame at the scene and yaw15 stations, the ones meant to be outside are out of it, and
// the outside pillars' shadows fall in); each group is one mesh, one material and one set of shadow settings, so the
// engine batches it (ADR 0108), the first group thin and the second auto; it holds nothing the core frame does not draw;
// the harness's project reader takes it; the fixture is small; the README names the groups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, harnessProject } from "../project.mjs";
import { FIXTURE_DIR, GROUPS, differences, files, layoutProblems, objects, shadowTip, stations, viewAt, writeFiles } from "./instances3d.mjs";
import { CAMERA, yawPitch } from "./basic3d.mjs";
import { engine } from "./clusters3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "");
const sizeOf = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : statSync(join(dir, e.name)).size), 0);

test("instances3d: the committed files are the script's (node tools/render-core-frame/fixtures/instances3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("instances3d: running the generator again makes the same bytes (into a temporary folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "instances3d-"));
  try {
    writeFiles(files(), dir);
    assert.deepEqual(await differences(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("instances3d: the layout holds at the scene and yaw15 stations", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("instances3d: the layout check refuses a seen instance out of frame, a hidden one in it, a group that is not one mesh", () => {
  const list = objects();
  const seen = list.find((o) => o.group === GROUPS.A && o.seen && o.kind === "field");
  const hidden = list.find((o) => o.group === GROUPS.A && !o.seen && o.kind === "behind");
  const moved = list.map((o) => (o === seen ? { ...o, position: [60, 1, 3] } : o === hidden ? { ...o, position: [0, 1, 6] } : o));
  const problems = layoutProblems(moved);
  assert.ok(problems.some((p) => new RegExp(`scene: ${seen.name} leaves the frame`).test(p)), problems.join("\n"));
  assert.ok(problems.some((p) => new RegExp(`${hidden.name} is meant to be out of view but enters the frame`).test(p)));
  assert.ok(layoutProblems(list.filter((o) => o.kind !== "pillar")).some((p) => /pillars' shadows fall in the frame/.test(p)));
  assert.ok(layoutProblems(list.map((o) => (o === seen ? { ...o, mesh: "builtin:sphere" } : o))).some((p) => /not one mesh and one material/.test(p)));
});

test("instances3d: instances inside and outside the view, turned, scaled on each axis and mirrored, in two groups of one mesh and one material each", () => {
  const list = objects();
  const a = list.filter((o) => o.group === GROUPS.A), b = list.filter((o) => o.group === GROUPS.B);
  assert.ok(a.length >= 250 && a.length < 400, `group A: ${a.length}`);
  assert.ok(b.length >= 30, `group B: ${b.length}`);
  for (const g of [a, b]) {
    assert.ok(g.filter((o) => o.seen).length >= 20 && g.filter((o) => !o.seen).length >= 10);
    assert.equal(g.filter((o) => o.scale.some((c) => c < 0)).length, 1, "one mirrored instance");
    assert.ok(g.filter((o) => o.scale[0] !== o.scale[2]).length >= 10, "non-uniform scales");
    assert.ok(g.filter((o) => o.rotation[0] !== 0).length >= 10, "turned instances");
  }
  assert.ok(a.filter((o) => o.rotation[1] !== 0).length >= 5, "some of group A tipped over");
  // The mirrored instance is one the camera sees, at both stations.
  for (const s of stations()) {
    const v = viewAt(s);
    for (const g of [a, b]) assert.ok(v.inFrame(g.find((o) => o.scale.some((c) => c < 0)).position, 0.03), `${s.name}: mirrored instance`);
  }
  // A caster outside the view throws a shadow into it at both stations.
  for (const s of stations()) assert.ok(list.filter((o) => !o.seen && o.casts && viewAt(s).inFrame(shadowTip(o), 0.03)).length >= 4, s.name);
});

test("instances3d: each group draws as one batch: one mesh, one material, the same shadow settings; group A thin, group B auto", () => {
  const scene = json("scenes/main.scene.json");
  const byParent = (parent) => scene.nodes.filter((n) => n.parent === parent);
  const settings = (n) => JSON.stringify(n.components.find((c) => c.type === "engine.MeshRenderer").data);
  for (const [parent, instancing] of [[GROUPS.A, "thin"], [GROUPS.B, undefined]]) {
    const nodes = byParent(parent);
    assert.ok(nodes.length > 30, parent);
    assert.equal(new Set(nodes.map(settings)).size, 1, `${parent}: every instance has the same mesh, material and shadow settings`);
    const data = JSON.parse(settings(nodes[0]));
    assert.equal(json(assetPath(data.material)).instancing, instancing, parent);
    assert.equal(data.castShadows, true);
    assert.equal(data.receiveShadows, true);
  }
  const [a, b] = [GROUPS.A, GROUPS.B].map((g) => JSON.parse(settings(byParent(g)[0])));
  assert.notEqual(a.mesh, b.mesh);
  assert.notEqual(a.material, b.material);
  assert.equal(new Set(scene.nodes.map((n) => n.id)).size, scene.nodes.length, "node ids are unique");
  for (const n of scene.nodes) if (n.parent) assert.ok(scene.nodes.some((p) => p.id === n.parent), n.id);
});

test("instances3d: only what the core frame draws: one cascaded sun, built-in meshes, lit opaque materials, no post effects, no sky", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  assert.equal(of("engine.Camera").length, 1);
  assert.equal(of("engine.Camera")[0].data.projection, "perspective");
  assert.deepEqual(of("engine.PostProcessing").map((c) => c.data), [{}]);
  const lights = of("engine.Light").map((c) => c.data);
  assert.deepEqual(lights.map((l) => l.type), ["directional", "ambient"]);
  assert.equal(lights[0].castShadows, true);
  assert.ok(lights.every((l) => (l.shadowQuality ?? "pcf") === "pcf" && !l.cookie && !l.iesProfile && !l.contactShadows));
  assert.deepEqual(of("engine.Environment").map((c) => c.data), [{ map: "", intensity: 0, skybox: false }]);
  const meshes = new Set(["builtin:cube", "builtin:sphere", "builtin:plane"]);
  const keys = ["format", "color", "roughness", "metalness", "instancing"];
  for (const c of of("engine.MeshRenderer")) {
    assert.ok(meshes.has(c.data.mesh), `${c.node}: ${c.data.mesh}`);
    assert.deepEqual(Object.keys(c.data).sort(), ["castShadows", "material", "mesh", "receiveShadows"], c.node);
    const m = json(assetPath(c.data.material));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
    assert.deepEqual(Object.keys(m).filter((k) => !keys.includes(k)), [], c.node);
  }
  const floor = scene.nodes.find((n) => n.name === "floor").components[1].data;
  assert.deepEqual([floor.castShadows, floor.receiveShadows], [false, true]);
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tiers");
});

test("instances3d: the harness's project reader takes it, and the shadow tier covers its far casters", () => {
  const { project, held } = harnessProject(json("project.json"), { shadowTier: HARNESS_SHADOW_TIER_VALUES });
  assert.equal(held, true);
  assert.equal(project.graphics.defaultTier, HARNESS_TIER);
  const far = Math.max(...objects().filter((o) => o.seen && o.casts).map((o) => viewAt(stations()[0]).depth(o.position)));
  assert.ok(far < HARNESS_SHADOW_TIER_VALUES.shadowDistance, `the farthest seen caster is ${far} m out, the shadow distance ${HARNESS_SHADOW_TIER_VALUES.shadowDistance} m`);
});

test("instances3d: every asset the scene and its materials name is there; the fixture is small and has no binary", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of refs) assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
  assert.ok(sizeOf(FIXTURE_DIR) < 400 * 1024, `${sizeOf(FIXTURE_DIR)} bytes`);
  for (const [path] of files()) assert.ok(/\.json$/.test(path), path);
});

test("instances3d: the README names the groups and the special instances and gives the harness's command", () => {
  const readme = read("README.md");
  for (const name of [GROUPS.A, GROUPS.B, "floor", "crate", "orb"]) assert.ok(readme.includes(`\`${name}\``), name);
  for (const o of objects().filter((x) => x.kind === "mirrored")) assert.ok(readme.includes(`\`${o.name}\``), o.name);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --build test-results\/instances3d-export --project tools\/render-core-frame\/fixtures\/instances3d/);
  assert.match(readme, /D24/);
  assert.match(readme, /F25/);
});

test("viewAt: the screen's right and a positive yaw are the engine's, by its own quaternion and view matrix (views.ts makeView)", async () => {
  const src = await engine();
  const { Quaternion } = await src("engine/core/quaternion.ts");
  const { makeView } = await src("engine/render/visibility/views.ts");
  const rad = (d) => (d * Math.PI) / 180;
  for (const s of [{ name: "scene", yaw: 0, pitch: 0 }, { name: "yaw15", yaw: 15, pitch: 0 }, { name: "yaw-30pitch5", yaw: -30, pitch: 5 }]) {
    // The camera node as the scene authors it (basic3d.mjs `yawPitch`), turned as page.mjs `holdStation` turns it:
    // `rotateY(yaw, "parent")` premultiplies, `rotateX(pitch, "self")` multiplies (Transform.ts `rotate`).
    let q = new Quaternion(...yawPitch(0, CAMERA.pitch));
    q = Quaternion.mul(Quaternion.rotateY(rad(s.yaw)), q);
    q = Quaternion.mul(q, Quaternion.rotateX(rad(s.pitch)));
    const axis = (v) => {
      const r = Quaternion.rotate(q, v);
      return [r.x, r.y, r.z];
    };
    // The engine's view of that node (views.ts `cameraView` takes the world matrix's columns 0, 1, 2 as right, up, forward).
    const view = makeView({ key: "pin", kind: "camera", position: CAMERA.position, right: axis([1, 0, 0]), up: axis([0, 1, 0]), forward: axis([0, 0, 1]), projection: "perspective", fovY: rad(CAMERA.fieldOfView), orthoHalfHeight: 0, near: CAMERA.near, far: 500, widthPx: 1280, heightPx: 720, persistent: false, occlusion: false });
    const m = view.viewProjection;
    const v = viewAt(s);
    for (const [k, want] of [["right", axis([1, 0, 0])], ["up", axis([0, 1, 0])], ["forward", axis([0, 0, 1])]]) {
      v[k].forEach((c, i) => assert.ok(Math.abs(c - want[i]) < 1e-6, `${s.name}: viewAt's ${k} [${v[k]}] is not the engine's [${want}]`));
    }
    // Points ahead of the camera: clip x (column-major) has the sign of the point's offset along viewAt's right, and the
    // engine's frame and viewAt's agree on which are inside it.
    for (const dx of [-6, -2, -0.5, 0.5, 2, 6]) {
      for (const dy of [-1.5, 0.3, 2]) {
        const p = [CAMERA.position[0] + dx, CAMERA.position[1] + dy, CAMERA.position[2] + 10];
        const clip = [0, 1, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
        const x = clip[0] / clip[2], y = clip[1] / clip[2];
        const along = (p[0] - CAMERA.position[0]) * v.right[0] + (p[1] - CAMERA.position[1]) * v.right[1] + (p[2] - CAMERA.position[2]) * v.right[2];
        assert.equal(Math.sign(x), Math.sign(along), `${s.name}: ${p} is on the screen's ${x > 0 ? "right" : "left"} by the engine`);
        if (Math.abs(Math.abs(x) - 1) > 0.02 && Math.abs(Math.abs(y) - 1) > 0.02) assert.equal(v.inFrame(p, 0), Math.abs(x) <= 1 && Math.abs(y) <= 1, `${s.name}: ${p} in the frame`);
      }
    }
  }
  // A positive yaw turns the view toward world +X, the screen's right: the camera turns right (Transform.ts: "positive yaws right").
  assert.ok(viewAt({ name: "yaw15", yaw: 15, pitch: 0 }).forward[0] > 0);
});
