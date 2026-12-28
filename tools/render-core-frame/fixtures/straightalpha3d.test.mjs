// The straightalpha3d fixture: its committed files are what fixtures/straightalpha3d.mjs makes; every card is in the
// frame at both stations; the project loads as the export reads it, each card an opaque material with one texture; and a
// card's texture and its twin's, read by the engine's own decoder, have one colour, under an alpha of 0 and of 255.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadFixture } from "./clusters3d.mjs";
import { COLOUR, COLUMNS, FIXTURE_DIR, differences, layoutProblems, objects } from "./straightalpha3d.mjs";

test("straightalpha3d: the committed files are the script's (node tools/render-core-frame/fixtures/straightalpha3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("straightalpha3d: every card is in the frame at scene and yaw15", () => {
  assert.deepEqual(layoutProblems(), []);
  assert.ok(layoutProblems(objects().map((o, i) => (i === 0 ? { ...o, position: [30, 1, 0] } : o))).some((p) => /scene: unlit-hidden leaves the frame/.test(p)));
});

test("straightalpha3d: the project loads as the export reads it: opaque materials that differ from their twins in the texture alone", async () => {
  const { scene, project, src } = await loadFixture(FIXTURE_DIR);
  const { parseMaterial } = await src("engine/scene/material.ts");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  assert.deepEqual(components.filter((c) => c.type === "engine.PostProcessing").map((c) => c.data), [{ toneMapping: "none" }]);
  const drawn = components.filter((c) => c.type === "engine.MeshRenderer" && c.node !== "floor");
  assert.equal(drawn.length, 2 * COLUMNS.length);
  const written = (name) => project.assets.get(`materials/${name}.material.json`);
  for (const c of drawn) {
    const { settings, problems } = parseMaterial(project.assets.get(c.data.material.replace(/^asset:/, "")), c.node);
    assert.deepEqual(problems, [], c.node);
    assert.equal(settings.alphaMode, "opaque", c.node);
  }
  for (const { name } of COLUMNS) assert.equal(JSON.stringify(written(`${name}-hidden`)).replaceAll("-hidden", "-shown"), JSON.stringify(written(`${name}-shown`)), name);
});

test("straightalpha3d: a card's texture has its twin's colour, under an alpha of 0", async () => {
  const { src } = await loadFixture(FIXTURE_DIR);
  const { decodePng } = await src("engine/core/png.ts");
  for (const { name, colour } of COLUMNS) {
    for (const [row, alpha] of [["hidden", 0], ["shown", 255]]) {
      const image = await decodePng(new Uint8Array(readFileSync(join(FIXTURE_DIR, "textures", `${name}-${row}.png`))));
      assert.equal(image.channels, 4);
      for (let i = 0; i < image.data.length; i += 4) assert.deepEqual([...image.data.subarray(i, i + 4)], [...colour, alpha], `${name}-${row}`);
    }
  }
  assert.deepEqual([...COLOUR], [200, 100, 50], "the register's");
});

test("straightalpha3d: the README gives the harness's commands and says what is not seen without a GPU", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/straightalpha3d --out test-results\/straightalpha3d-export/);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project straightalpha3d/);
  assert.match(readme, /Not verified without a GPU/);
});
