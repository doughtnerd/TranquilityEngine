// The lightmap3d fixture (task D5a): its committed files are the script's, its layout holds, its atlases hold the bytes
// the engine's own encoders give, and the engine's reader takes the bake with no complaint and finds each object's chart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { engine, loadFixture } from "./clusters3d.mjs";
import { ATLASES, BAKE, FIXTURE_DIR, differences, layoutProblems, lightTexels, objects, rectangle } from "./lightmap3d.mjs";

const bytes = (path) => readFileSync(join(FIXTURE_DIR, path));

test("lightmap3d: the committed files are the script's (node tools/render-core-frame/fixtures/lightmap3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("lightmap3d: the layout holds; an object out of the frame and a shared chart are named", () => {
  assert.deepEqual(layoutProblems(), []);
  const list = objects().map((o) => (o.id === "plain-cube" ? { ...o, position: [40, 0.5, 0] } : o.id === "green-cube" ? { ...o, chart: { ...o.chart, cell: [0, 0] } } : o));
  const problems = layoutProblems(list);
  assert.ok(problems.some((p) => /plain-cube leaves the frame/.test(p)), problems.join("; "));
  assert.ok(problems.includes("green-cube and red-cube share a chart"), problems.join("; "));
});

test("lightmap3d: the project loads as the export reads it; every renderer takes part in baked lighting", async () => {
  const { scene } = await loadFixture(FIXTURE_DIR);
  const renderers = scene.nodes.flatMap((n) => n.components.filter((c) => c.type === "engine.MeshRenderer").map((c) => [n.id, c.data.contributeGI]));
  assert.deepEqual(renderers, objects().map((o) => [o.id, true]));
});

test("lightmap3d: the engine reads the bake with no complaint and finds each object's chart; plain-cube has none", async () => {
  const src = await engine();
  const { parseLightmaps, placementOf } = await src("engine/render/lightmaps/format.ts");
  const { file, problems } = parseLightmaps(JSON.parse(bytes(`${BAKE}/lightmaps.json`).toString("utf8")), "lightmaps.json");
  assert.deepEqual(problems, []);
  for (const o of objects()) assert.deepEqual(placementOf(file.renderers[o.id], 0), o.chart && { atlas: o.chart.atlas, scaleOffset: rectangle(o.chart) }, o.id);
  assert.deepEqual(file.atlases.map((a) => [a.width, a.scale ?? 1, !!a.direction]), ATLASES.map((a) => [a.size, a.scale, a.directional]));
});

test("lightmap3d: the atlases are the RGBD light and the directions the engine's encoders write", async () => {
  const src = await engine();
  const { decodePng } = await src("engine/core/png.ts");
  const { encodeRGBD, decodeRGBD } = await src("engine/render/lightmaps/rgbd.ts");
  const { encodeDirections } = await src("engine/render/lightmaps/directional.ts");
  for (const [i, atlas] of ATLASES.entries()) {
    const light = await decodePng(bytes(`${BAKE}/light-${i}.png`));
    assert.deepEqual([light.width, light.height, light.channels, light.depth], [atlas.size, atlas.size, 4, 8]);
    assert.deepEqual([...light.data], [...lightTexels(i)]);
    for (const o of objects()) {
      if (o.chart?.atlas !== i) continue;
      const side = atlas.size / atlas.cells, at = (o.chart.cell[1] * side * atlas.size + o.chart.cell[0] * side) * 4;
      const texel = light.data.subarray(at, at + 4);
      assert.deepEqual([...texel], [...encodeRGBD(o.chart.light.map((c) => c / atlas.scale))], o.id);
      const back = [0, 0, 0];
      decodeRGBD(texel, 0, back, atlas.scale);
      o.chart.light.forEach((c, k) => assert.ok(Math.abs(back[k] - c) < 0.03 * Math.max(...o.chart.light), `${o.id}: ${back[k]} against ${c}`));
    }
    if (!atlas.directional) continue;
    const direction = await decodePng(bytes(`${BAKE}/dir-${i}.png`));
    const up = [...encodeDirections([0, 1, 0], [0, 1, 0])];
    for (let t = 0; t < direction.data.length; t += 4) assert.deepEqual([...direction.data.subarray(t, t + 4)], up);
  }
});
