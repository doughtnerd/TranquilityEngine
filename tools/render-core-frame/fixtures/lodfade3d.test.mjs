// The lodfade3d fixture: its committed files are what fixtures/lodfade3d.mjs makes; everything is in the frame at both
// stations; the project loads as the export reads it, on a tier of its own that its registry entry names; its model bakes
// to two mesh levels; its partition builds into the three cells and their proxies, which the source's range alone holds,
// lets go or never reaches. (That its script holds both fades, and the core lists and draws both sides of each:
// src/engine/render/core/frame/harnessFixtures.test.ts, which runs the script.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CELLS, FIXTURE_DIR, GROUPS, KNOB, REACH, TIER, cellReach, differences, layoutProblems, objects, partitionBuild } from "./lodfade3d.mjs";
import { loadFixture } from "./clusters3d.mjs";
import { FIXTURES } from "./index.mjs";
import { harnessProject } from "../project.mjs";

test("lodfade3d: the committed files are the script's (node tools/render-core-frame/fixtures/lodfade3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("lodfade3d: every object and model is in the frame at scene and yaw15, the fading model past its threshold", () => {
  assert.deepEqual(layoutProblems(), []);
  assert.ok(layoutProblems(objects().map((o, i) => (i === 0 ? { ...o, position: [40, 1, 0] } : o))).some((p) => /scene: whole-box leaves the frame/.test(p)));
  assert.ok(layoutProblems([], [["fading", [7, 5, -10], -1]]).some((p) => /not well under/.test(p)));
});

test("lodfade3d: the project loads as the export reads it, on its own tier with both fades on, which its entry names", async () => {
  const { scene, project } = await loadFixture(FIXTURE_DIR);
  assert.equal(FIXTURES.lodfade3d.tier, TIER.name);
  const served = harnessProject(project.settings, { tier: null }).project;
  assert.equal(served.graphics.defaultTier, TIER.name);
  assert.equal(served.graphics.autoDetect, false);
  const tier = served.graphics.tiers.find((t) => t.name === TIER.name);
  assert.deepEqual([tier.lodCrossfade, tier.hlodFadeFrames], [true, 32]);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.LODGroup", "engine.Streaming", "engine.StreamingSource", "fixture.HoldFades"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  assert.deepEqual(components.filter((c) => c.type === "engine.LODGroup").map((c) => [c.node, c.data.forceLevel]), GROUPS.map(([name, , force]) => [name, force]));
  assert.deepEqual([...project.scripts.keys()], ["scripts/HoldFades.ts"]);
});

test("lodfade3d: the model bakes to two mesh levels, the coarser well short of the first", async () => {
  const { src, Assets } = await loadFixture(FIXTURE_DIR);
  const { bakeModelFile } = await src("engine/models/parse.ts");
  const { decodeBakedModel } = await src("engine/models/bakedModel.ts");
  const { bytes } = await bakeModelFile(KNOB.path);
  const model = decodeBakedModel(bytes.slice().buffer, Assets.importSettings(KNOB.path), (p) => p);
  assert.equal(model.meshes.length, 1);
  const levels = model.meshes[0].lods.levels;
  assert.equal(levels.length, 2);
  assert.equal(levels[0].triangles, 2 * KNOB.segments * (KNOB.rings - 1));
  assert.ok(levels[1].triangles <= levels[0].triangles / 8, `${levels[1].triangles} of ${levels[0].triangles}`);
});

test("lodfade3d: the partition builds into three cells with a proxy each; the source holds one, lets one go, never reaches one", async () => {
  const { build } = await partitionBuild();
  assert.deepEqual(build.report.problems, []);
  const keys = CELLS.map(([x]) => `0,${x},0`);
  assert.deepEqual(build.manifest.cells.map((c) => c.key).sort(), keys);
  assert.deepEqual(build.manifest.hlodCells.map((c) => c.key).sort(), keys);
  assert.deepEqual(await cellReach(), REACH);
});

test("lodfade3d: the README gives the harness's commands and says what is not seen without a GPU", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/lodfade3d --out test-results\/lodfade3d-export/);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project lodfade3d/);
  assert.match(readme, /Not verified without a GPU/);
});
