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

test("clusters3d: the project loads as the export reads it; only a camera, lights, an environment, lit opaque meshes and the empty LOD group", async () => {
  const { scene, project, Assets } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.LODGroup"];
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

// Every condition between the ridge and Babylon drawing it through clusters that files and the engine's pure code can
// say (render/babylon/meshes.ts `syncCluster`; render/babylon/clusterDraws.ts `create` and `ready`). Not here: WebGPU
// with compute and `indirect-first-instance` (`clustersUnsupported`), the culling's shaders compiling, a pool with room.
test("clusters3d: every condition for Babylon's cluster path that Node can check", async () => {
  const { scene, project, src, Assets } = await loadFixture(FIXTURE_DIR);
  // 1. `this.perView`: the visibility service runs, and it starts only for a scene with an engine.LODGroup
  //    (render/visibility/service.ts, its `neededBy`; core/worldServices.ts `servicesNeededBy` reads the scene's
  //    component types, which SceneManager.ts `sceneComponentTypes` takes from `resolvedComponents`).
  const { resolvedComponents } = await src("engine/scene/resolvedScene.ts");
  assert.ok(resolvedComponents("scenes/main.scene.json").some((c) => c.type === "engine.LODGroup"), "no engine.LODGroup: the visibility service won't start and the ridges draw classic");
  const lodNodes = scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.LODGroup"));
  assert.deepEqual(lodNodes.map((n) => [n.name, n.components.map((c) => c.type)]), [["visibility", ["engine.Transform", "engine.LODGroup"]]], "the LODGroup governs no mesh");
  // 2. `Graphics.clusters` (the switch `ready` reads) is on by default and nothing in the project turns it off.
  const { Graphics } = await src("engine/render/Graphics.ts");
  assert.equal(Graphics.clusters, true);
  // 3. The tier the harness makes default reads a positive cluster error and pool (core/graphics.ts `parseGraphics`).
  const { harnessProject, HARNESS_TIER_VALUES, HARNESS_SHADOW_TIER_VALUES } = await import("../project.mjs");
  const { parseGraphics } = await src("engine/core/graphics.ts");
  const served = harnessProject(JSON.parse(read("project.json")), { shadowTier: HARNESS_SHADOW_TIER_VALUES }).project;
  const { graphics, problems } = parseGraphics(served.graphics);
  assert.deepEqual(problems, []);
  for (const name of [HARNESS_TIER_VALUES.name, HARNESS_SHADOW_TIER_VALUES.name]) {
    const tier = graphics.tiers.find((t) => t.name === name);
    assert.ok(tier.clusterPixelError > 0 && tier.clusterMemory > 0, `${name}: ${tier.clusterPixelError} px, ${tier.clusterMemory} MB`);
  }
  // 4. Each ridge renderer: receives decals (a refusing one draws classic), lit opaque material (`clusterMaterial`), no
  //    lightmap (none in the scene; the import makes no lightmap UVs).
  for (const n of scene.nodes.filter((x) => instances().some((o) => o.id === x.id))) {
    const r = n.components.find((c) => c.type === "engine.MeshRenderer").data;
    assert.notEqual(r.receiveDecals, false, n.name);
    const m = project.assets.get(r.material.replace(/^asset:/, ""));
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
  }
  assert.equal(Assets.importSettings(RIDGE.path).lightmapUVs, "off");
  // 5. The export bakes a cluster file for the ridge (src/export/node.ts `bake: bakeModelFile`), and the baked model
  //    read with it, as a game reads it (models/parse.ts `parseModel` → `decodeBakedModel`), carries `lods.clusters`.
  const { bakeModelFile } = await src("engine/models/parse.ts");
  const { decodeBakedModel } = await src("engine/models/bakedModel.ts");
  const baked = await bakeModelFile(RIDGE.path);
  assert.ok(baked.clusters?.byteLength > 0, "the export built no .mycoclusters for the ridge");
  const own = (u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
  const warnings = [];
  const data = decodeBakedModel(own(baked.bytes), Assets.importSettings(RIDGE.path), (p) => p, { clusters: own(baked.clusters), warn: (w) => warnings.push(w) });
  assert.deepEqual(warnings, []);
  assert.equal(data.meshes.length, 1);
  assert.ok(data.meshes[0].lods?.clusters?.mesh, "the baked ridge carries no cluster mesh");
  assert.ok(data.meshes[0].surfaces.every((s) => !s.transparent && (s.alphaMode ?? "opaque") !== "blend"));
}, 120_000);

test("clusters3d: the README names every instance and gives the harness's commands", () => {
  const readme = read("README.md");
  assert.deepEqual(instances().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/clusters3d/);
});
