// The impostor3d fixture: its committed files are what fixtures/impostor3d.mjs makes; the project loads as the export
// reads it, with nothing the core frame cannot draw; the model loads through the engine with its impostor as level 1
// (the description agreeing with the import settings, models/impostor.ts); the atlases are the baker's format (sizes,
// frame (i, j)'s coverage where its direction says, depth 0.5 at the centre plane); every group is in the frame at both
// stations, and the selection's formula (render/visibility/select.ts) puts `mesh` on its mesh and `fade` and `card` on
// the impostor, `fade` within reach of the threshold for the harness's crossfade step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAMERA, CAPSULE, FIXTURE_DIR, GROUPS, IMPOSTOR, LEVELS, SIZE, WANTED, differences, layoutProblems, selections } from "./impostor3d.mjs";
import { deg, engine, loadFixture } from "./clusters3d.mjs";

test("impostor3d: the committed files are the script's (node tools/render-core-frame/fixtures/impostor3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("impostor3d: every group is in the frame at scene and yaw15; mesh on its mesh, fade and card on the impostor", () => {
  assert.deepEqual(layoutProblems(), []);
  const sel = selections();
  assert.deepEqual(Object.fromEntries(Object.entries(sel).map(([n, s]) => [n, s.level])), WANTED);
  // `fade` is within 6 % of the threshold's distance: 4 % nearer (the hysteresis, select.ts HYSTERESIS) takes it to the mesh.
  const threshold = SIZE / (2 * Math.tan(deg(CAMERA.fieldOfView) / 2) * LEVELS[0]);
  assert.ok(sel.fade.distance > threshold && sel.fade.distance < threshold * 1.06, `${sel.fade.distance} against ${threshold}`);
  const moved = GROUPS.map((g) => (g[0] === "card" ? ["card", [0.8, 0, 3], g[2]] : g));
  assert.ok(layoutProblems(moved).includes("card draws mesh, not impostor"));
});

test("impostor3d: the project loads as the export reads it; lit opaque capsules in LOD groups, the sun, a floor", async () => {
  const { scene, project } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.LODGroup"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const groups = components.filter((c) => c.type === "engine.LODGroup");
  assert.deepEqual(groups.map((c) => [c.node, c.data.levels, c.data.fade]), GROUPS.map(([n]) => [n, [...LEVELS], "crossfade"]));
  for (const c of components.filter((x) => x.type === "engine.MeshRenderer")) {
    const m = project.assets.get(c.data.material.replace(/^asset:/, ""));
    assert.equal(m.shader ?? "lit", "lit", c.node);
    assert.equal(m.alphaMode ?? "opaque", "opaque", c.node);
  }
});

test("impostor3d: the model loads with its impostor as level 1, the description the import settings'", async () => {
  await loadFixture(FIXTURE_DIR);
  const src = await engine();
  const { loadMeshes } = await src("engine/scene/models.ts");
  const warnings = [];
  const warn = console.warn;
  console.warn = (...a) => warnings.push(a.join(" "));
  let meshes;
  try {
    meshes = await loadMeshes(`asset:${CAPSULE.path}`);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warnings, []);
  assert.equal(meshes.length, 1);
  const lods = meshes[0].lods;
  assert.equal(lods.levels.length, 1);
  assert.equal(lods.impostor.level, 1);
  assert.equal(lods.impostor.layout, IMPOSTOR.layout);
  assert.equal(lods.impostor.frames, IMPOSTOR.frames);
  assert.deepEqual(lods.impostor.center, [0, CAPSULE.height / 2, 0]);
  assert.equal(lods.impostor.radius, CAPSULE.height / 2);
});

test("impostor3d: the atlases are the baker's format: size, coverage where the frame's direction says, depth about the centre plane", async () => {
  const src = await engine();
  const { decodePng } = await src("engine/core/png.ts");
  const { impostorFrame } = await src("engine/render/impostorShading.ts");
  const dir = join(FIXTURE_DIR, "models");
  const color = await decodePng(readFileSync(join(dir, "capsule.obj.impostor.color.png")));
  const normal = await decodePng(readFileSync(join(dir, "capsule.obj.impostor.normal.png")));
  const side = Math.floor(IMPOSTOR.resolution / IMPOSTOR.frames) * IMPOSTOR.frames;
  for (const img of [color, normal]) assert.deepEqual([img.width, img.height, img.channels], [side, side, 4]);
  const px = side / IMPOSTOR.frames;
  // Frame (i, j)'s texel at local (u, v), v up; PNG rows run top down.
  const at = (img, i, j, u, v) => {
    const x = Math.floor((i + u) * px), y = side - 1 - Math.floor((j + v) * px);
    return Array.from(img.data.subarray((y * side + x) * 4, (y * side + x) * 4 + 4));
  };
  const r = CAPSULE.height / 2;
  for (let j = 0; j < IMPOSTOR.frames; j++) {
    for (let i = 0; i < IMPOSTOR.frames; i++) {
      const f = impostorFrame(i, j, IMPOSTOR.frames, IMPOSTOR.layout);
      // The centre always covers; its depth: the capsule's surface toward the viewer, h > 0, the normal facing it.
      const c = at(color, i, j, 0.5, 0.5);
      assert.equal(c[3], 255, `frame ${i},${j} centre covered`);
      const n = at(normal, i, j, 0.5, 0.5);
      assert.ok(n[3] > 128, `frame ${i},${j} centre depth ${n[3]} in front of the centre plane`);
      const nv = n.slice(0, 3).map((b) => b / 127.5 - 1);
      assert.ok(nv[0] * f.dir[0] + nv[1] * f.dir[1] + nv[2] * f.dir[2] > 0.5, `frame ${i},${j} normal faces the viewer`);
      // The corners of the sphere's square are past the capsule (0.5 m round in a 1.25 m sphere): empty.
      assert.ok(at(color, i, j, 0.03, 0.03)[3] < 16, `frame ${i},${j} corner empty`);
      // A side view (direction near the horizon) covers 1.25 m up the frame's middle but not 0.6 m out to the side.
      if (Math.abs(f.dir[1]) < 0.2) {
        assert.equal(at(color, i, j, 0.5, 0.5 + 1.1 / (2 * r))[3], 255, `frame ${i},${j} covers the capsule's height`);
        assert.ok(at(color, i, j, 0.5 + 0.62 / (2 * r), 0.5)[3] < 16, `frame ${i},${j} is 1 m wide`);
      }
    }
  }
}, 60_000);

test("impostor3d: the README says the atlases are procedural and gives the crossfade step", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /procedural/);
  assert.match(readme, /lodCrossfade/);
  assert.match(readme, /select\.ts/);
});
