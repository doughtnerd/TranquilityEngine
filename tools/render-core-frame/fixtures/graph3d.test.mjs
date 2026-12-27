// The graph3d fixture: its committed files are what fixtures/graph3d.mjs makes; the project loads as the export reads
// it, with nothing in it but meshes, the sun and the ambient light; its graph compiles without a problem, for Babylon's
// frame and for the core's, reads its texture and its three properties, and displaces by the object's own position and
// normal alone (no time, no texture coordinate: what a caster lacks); every object is in the frame at both stations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BULGE_MOST, FIXTURE_DIR, GRAPH, TEXTURE, differences, layoutProblems, objects } from "./graph3d.mjs";
import { loadFixture } from "./clusters3d.mjs";

test("graph3d: the committed files are the script's (node tools/render-core-frame/fixtures/graph3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("graph3d: every object, its ripples with it, is in the frame at scene and yaw15", () => {
  assert.deepEqual(layoutProblems(), []);
  assert.ok(layoutProblems(objects().map((o, i) => (i === 0 ? { ...o, position: [30, 1, 0] } : o))).some((p) => /scene: plain leaves the frame/.test(p)));
});

test("graph3d: the project loads as the export reads it: one graph under three materials that differ in their properties", async () => {
  const { scene, project } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const drawn = new Map();
  for (const c of components.filter((x) => x.type === "engine.MeshRenderer")) drawn.set(c.node, project.assets.get(c.data.material.replace(/^asset:/, "")));
  assert.deepEqual([...drawn].filter(([, m]) => m.shader === GRAPH).map(([n]) => n), ["still", "ripple", "mirrored", "high"]);
  assert.equal(new Set([...drawn.values()].filter((m) => m.shader === GRAPH).map((m) => JSON.stringify(m.properties))).size, 3);
  assert.equal(Math.max(...[...drawn.values()].map((m) => m.properties?.Bulge ?? 0)), BULGE_MOST);
});

test("graph3d: the graph compiles for both frames; its displacement reads neither the time nor a texture coordinate", async () => {
  const { src, project } = await loadFixture(FIXTURE_DIR);
  const { parseShaderGraph } = await src("engine/scene/shaderGraph.ts");
  const { compileShaderGraph } = await src("engine/render/shaderGraph/compile.ts");
  const { CORE_DIALECT } = await src("engine/render/shaderGraph/coreWgsl.ts");
  const { placeGraph } = await src("engine/render/core/frame/graphPlacement.ts");
  const parsed = parseShaderGraph(project.assets.get(GRAPH), GRAPH);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(compileShaderGraph(parsed.graph).problems, []);
  const compiled = compileShaderGraph(parsed.graph, { dialect: CORE_DIALECT });
  assert.deepEqual(compiled.problems, []);
  assert.deepEqual(compiled.uniforms.map((u) => [u.property, u.type]).sort(), [["Bulge", "float"], ["Map", "sampler2D"], ["Tint", "vec4"]]);
  assert.equal(compiled.uniforms.find((u) => u.property === "Map").value, TEXTURE);
  const placed = placeGraph(compiled);
  assert.equal(placed.fault, null);
  assert.deepEqual(placed.refused, []);
  const moved = placed.code.filter((c) => c.slot === "vertex.position").map((c) => c.wgsl);
  assert.equal(moved.length, 1);
  assert.match(moved[0], /sin\(/);
  assert.doesNotMatch(moved[0], /time|uv\b/i);
});

test("graph3d: the README gives the harness's commands and says what is not seen without a GPU", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/graph3d --out test-results\/graph3d-export/);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project graph3d/);
  assert.match(readme, /Not verified without a GPU/);
});
