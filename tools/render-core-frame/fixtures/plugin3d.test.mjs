// The plugin3d fixture: its committed files are what fixtures/plugin3d.mjs makes; every object is in the frame at both
// stations; the project loads as the export reads it, its plugin found and loaded as every host loads it, and nothing in
// it but meshes, the sun, the ambient light and the plugin's own behaviour; the plugin's shader compiles for Babylon's
// frame and the core's and is placed with nothing refused, displacing by the object's own position and normal alone.
// (That the core draws it: src/engine/render/core/frame/harnessFixtures.test.ts, which runs the plugin.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BULGE_MOST, FIXTURE_DIR, FOIL, differences, layoutProblems, objects } from "./plugin3d.mjs";
import { loadFixture } from "./clusters3d.mjs";

const SHADER = "plugins/foil/foil.shader.json";

test("plugin3d: the committed files are the script's (node tools/render-core-frame/fixtures/plugin3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("plugin3d: every sphere, its ripples with it, is in the frame at scene and yaw15", () => {
  assert.deepEqual(layoutProblems(), []);
  assert.ok(layoutProblems(objects().map((o, i) => (i === 0 ? { ...o, position: [30, 1, 0] } : o))).some((p) => /scene: plain leaves the frame/.test(p)));
});

test("plugin3d: the project loads as the export reads it: its plugin is found and loaded, and three spheres carry its behaviour", async () => {
  const { scene, project, src } = await loadFixture(FIXTURE_DIR);
  const { planPluginCode } = await src("plugins/thirdParty.ts");
  const plan = await planPluginCode({ json: project.json, code: project.scripts }, { editor: false });
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.runtime.map((p) => [p.manifest.name, p.runtime]), [["fixture.foil", "plugins/foil/runtime/index.ts"]]);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", FOIL];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const foils = components.filter((c) => c.type === FOIL);
  assert.deepEqual(foils.map((c) => c.node), ["smooth", "rippled", "mirrored"]);
  assert.equal(new Set(foils.map((c) => JSON.stringify(c.data))).size, 3);
  assert.equal(Math.max(...foils.map((c) => c.data.bulge)), BULGE_MOST);
  // a renderer the plugin does not reach draws the material the scene gives it: magenta
  for (const c of components.filter((x) => x.type === "engine.MeshRenderer" && foils.some((f) => f.node === x.node))) assert.equal(c.data.material.replace(/^asset:/, ""), "materials/under.material.json");
});

test("plugin3d: the plugin's shader compiles for both frames; its displacement reads neither the time nor a texture coordinate", async () => {
  const { src, project } = await loadFixture(FIXTURE_DIR);
  const { parseShaderAsset } = await src("engine/scene/shaderAsset.ts");
  const { compileShaderAsset } = await src("engine/render/shaderGraph/shaderAsset.ts");
  const { CORE_DIALECT } = await src("engine/render/shaderGraph/coreWgsl.ts");
  const { placeGraph } = await src("engine/render/core/frame/graphPlacement.ts");
  assert.equal(project.assets.get("plugins/foil/foil.material.json").shader.replace(/^asset:/, ""), SHADER);
  const { shader, problems } = parseShaderAsset(project.assets.get(SHADER), SHADER);
  assert.deepEqual(problems, []);
  const wgsl = readFileSync(join(FIXTURE_DIR, "plugins/foil/foil.wgsl"), "utf8");
  assert.deepEqual(compileShaderAsset(shader, { wgsl }).problems, []);
  const compiled = compileShaderAsset(shader, { wgsl }, [], CORE_DIALECT);
  assert.deepEqual(compiled.problems, []);
  assert.deepEqual(compiled.uniforms.map((u) => [u.property, u.type]).sort(), [["Bulge", "float"], ["Metal", "float"], ["Tint", "vec4"]]);
  const placed = placeGraph(compiled);
  assert.equal(placed.fault, null);
  assert.deepEqual(placed.refused, []);
  assert.ok(placed.code.some((c) => c.slot === "vertex.position"), "it displaces");
  const displacement = /fn vertexOffset[^]*?\n}/.exec(wgsl)[0];
  assert.match(displacement, /sin\(/);
  assert.doesNotMatch(displacement, /time|uv\b/i);
});

test("plugin3d: the README gives the harness's commands and says what is not seen without a GPU", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/plugin3d --out test-results\/plugin3d-export/);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project plugin3d/);
  assert.match(readme, /Not verified without a GPU/);
});
