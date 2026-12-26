// The clusters3d fixture: its committed files are what fixtures/clusters3d.mjs makes; the project loads as the export
// reads it; the export's own cluster build of the ridge has several pages and levels; at both harness stations the
// near instance draws level 0 and a coarser level from several pages and culls its start, the far one draws coarser
// levels only (the cluster pass's rule, render/clusters/kernels/clusters.ts); nothing the core frame cannot draw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, RIDGE, builtRidge, clusterProblems, cuts, differences, instances, layoutProblems, loadFixture } from "./clusters3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");

/** Every file under `dir`'s total size in bytes. */
function size(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) total += e.isDirectory() ? size(join(dir, e.name)) : statSync(join(dir, e.name)).size;
  return total;
}

test("clusters3d: the committed files are the script's (node tools/render-core-frame/fixtures/clusters3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
  assert.ok(size(FIXTURE_DIR) < 1024 * 1024, `${size(FIXTURE_DIR)} bytes`);
});

test("clusters3d: the strip's far end and the far instance are in the frame at scene and yaw15, the near instance's start out of it", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("clusters3d: the project loads as the export reads it; only a camera, lights, an environment and lit opaque meshes", async () => {
  const { scene, project, Assets } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const lights = components.filter((c) => c.type === "engine.Light").map((c) => c.data);
  assert.deepEqual(lights.map((l) => [l.type, !!l.castShadows]), [["directional", true], ["ambient", false]]);
  const meshes = components.filter((c) => c.type === "engine.MeshRenderer");
  assert.deepEqual(meshes.map((c) => [c.node, c.data.mesh]), [["floor", "builtin:plane"], ...instances().map((o) => [o.name, `asset:${RIDGE.path}`])]);
  for (const c of meshes) {
    const m = project.assets.get(c.data.material.replace(/^asset:/, ""));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
  }
  assert.equal(Assets.importSettings(RIDGE.path).clusters.minTriangles, 0);
});

test("clusters3d: the export's cluster build of the ridge, and the cut each station draws by the cluster pass's rule", async () => {
  const mesh = await builtRidge();
  assert.equal(mesh.sourceTriangles, 2 * RIDGE.grid * RIDGE.grid);
  assert.deepEqual(clusterProblems(mesh), []);
  const all = cuts(mesh);
  for (const station of ["scene", "yaw15"]) {
    const near = all[station]["ridge-near"], far = all[station]["ridge-far"];
    // Near: level 0 up close, level 1 beyond (about 30 m and more), its first metres culled.
    assert.ok(near.byLevel[0] > 50 && near.byLevel[1] > 0, JSON.stringify(near));
    assert.ok(near.culled > 0, JSON.stringify(near));
    // Far: levels 1 and 2, none finer.
    assert.deepEqual(Object.keys(far.byLevel).sort(), ["1", "2"], JSON.stringify(far));
  }
}, 120_000);

test("clusters3d: the README names every instance and gives the harness's commands", () => {
  const readme = read("README.md");
  assert.deepEqual(instances().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/clusters3d/);
});
