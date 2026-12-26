// The static3d fixture: its committed files are what fixtures/static3d.mjs makes; the project loads as the export
// reads it, with nothing the core frame cannot draw; the export's partition build of it (the editor's build, run in
// Node) puts every box in a cell, 2 × 3 cells, a merged proxy for each; every box is in the frame at both stations; and
// with the camera as the streaming source the near row's cells are active (static blocks) and the far rows' proxies
// draw (service.ts's activation distance, selection.ts's draw rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CELLS, FIXTURE_DIR, HLOD, PARTITION, WANTED, differences, expectedDraws, layoutProblems, objects, partitionBuild } from "./static3d.mjs";
import { loadFixture } from "./clusters3d.mjs";

function size(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".myco") continue; // the export's build cache (ignored by git): not the fixture's
    total += e.isDirectory() ? size(join(dir, e.name)) : statSync(join(dir, e.name)).size;
  }
  return total;
}

test("static3d: the committed files are the script's (node tools/render-core-frame/fixtures/static3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
  assert.ok(size(FIXTURE_DIR) < 1024 * 1024, `${size(FIXTURE_DIR)} bytes`);
});

test("static3d: every box is in the frame at scene and yaw15", () => {
  assert.deepEqual(layoutProblems(), []);
  const moved = objects().map((o, i) => (i === 0 ? { ...o, position: [30, 1, 0] } : o));
  assert.ok(layoutProblems(moved).some((p) => /scene: cell-1_0-low leaves the frame/.test(p)));
});

test("static3d: the project loads as the export reads it; lit opaque cubes, the sun and the ambient light, a floor kept persistent", async () => {
  const { scene, project } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.Streaming"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  assert.deepEqual(components.filter((c) => c.type === "engine.Streaming").map((c) => [c.node, c.data.mode]), [["floor", "always"]]);
  assert.deepEqual(components.filter((c) => c.type === "engine.Light").map((c) => [c.data.type, !!c.data.castShadows]), [["directional", true], ["ambient", false]]);
  for (const c of components.filter((x) => x.type === "engine.MeshRenderer")) {
    const m = project.assets.get(c.data.material.replace(/^asset:/, ""));
    assert.equal(m.shader ?? "lit", "lit", c.node);
    assert.equal(m.alphaMode ?? "opaque", "opaque", c.node);
  }
  assert.deepEqual(scene.raw.get("scenes/main.scene.json").settings.partition, PARTITION);
  assert.deepEqual(project.assets.get("scenes/main.hlod.json"), HLOD);
  const mirrored = objects().filter((o) => o.scale.some((v) => v < 0));
  assert.equal(mirrored.length, CELLS.length, "one mirrored cube a cell");
});

test("static3d: the export's build: 24 static boxes in 2 × 3 cells, a merged proxy a cell; near row blocks, far rows proxies", async () => {
  const { build } = await partitionBuild(FIXTURE_DIR);
  const r = build.report;
  assert.deepEqual(r.problems, []);
  assert.equal(r.staticNodes.length, objects().length);
  assert.equal(r.drawRows, objects().length);
  const keys = build.manifest.cells.map((c) => c.key).sort();
  assert.deepEqual(keys, CELLS.map(([x, z]) => `0,${x},${z}`).sort());
  assert.deepEqual(build.manifest.hlodCells.map((h) => h.key).sort(), keys);
  // Every box went to the cell holding its centre (grid.ts `assignCell`).
  for (const o of objects()) assert.equal(`0,${Math.floor(o.position[0] / PARTITION.cellSize)},${Math.floor(o.position[2] / PARTITION.cellSize)}`, o.cell, o.name);
  assert.deepEqual(await expectedDraws(build.manifest), WANTED);
}, 120_000);

test("static3d: the README gives the harness's commands and names the selection's sources", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/static3d/);
  assert.match(readme, /selection\.ts/);
  assert.match(readme, /service\.ts/);
});
