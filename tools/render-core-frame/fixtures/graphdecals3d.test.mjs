// The graphdecals3d fixture (task K83): its committed files are its script's, the engine reads them without a word, each
// decal is on screen at both stations, and each of its shaders compiles for both frames and is placed whole in the core's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, OPACITIES, RING, STAMP, WEAVE, differences, files, layoutProblems, materials } from "./graphdecals3d.mjs";
import { loadFixture } from "./clusters3d.mjs";
import { STATIONS, engineProblems, pixels, readScene } from "./lighting.mjs";

const scene = readScene(files());
const decals = scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.DecalProjector")).map((n) => {
  const [t, d] = ["engine.Transform", "engine.DecalProjector"].map((type) => n.components.find((c) => c.type === type).data);
  return { name: n.name, position: t.position, scale: t.scale ?? [1, 1, 1], order: 0, ...d };
});

test("graphdecals3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("graphdecals3d: every decal is on the wall at both stations, and only the stacked ones overlap", () => {
  for (const station of STATIONS) {
    const wall = pixels(scene, station, 4).filter((p) => p.hit?.object.name === "wall");
    // the boxes look straight at the wall, so x and y say who holds a point
    const on = wall.map((p) => decals.filter((d) => [0, 1].every((i) => Math.abs(p.hit.point[i] - d.position[i]) <= d.size[i] / 2)).map((d) => d.name));
    for (const d of decals) assert.ok(on.filter((names) => names.includes(d.name)).length >= 100, `${station.name}: ${d.name}`);
    const stacked = new Set(on.filter((names) => names.length > 1).flat());
    assert.deepEqual([...stacked].sort(), ["between", "over", "under"], station.name);
    assert.ok(on.some((names) => names.join() === "under,between,over"), station.name);
  }
});

test("graphdecals3d: each opacity is held back alone, a graph and a built-in decal alternate by order, one box is mirrored", () => {
  for (const [i, name] of ["colour-held", "normal-held", "mask-held"].entries()) assert.deepEqual(Object.keys(materials[name].properties), [OPACITIES[i]]);
  const stack = ["under", "between", "over"].map((n) => decals.find((d) => d.name === n));
  assert.deepEqual(stack.map((d) => d.order), [0, 1, 2]);
  assert.deepEqual(stack.map((d) => d.material ?? ""), [`asset:${STAMP}`, "", `asset:${WEAVE}`]);
  assert.deepEqual(decals.filter((d) => d.scale[0] < 0).map((d) => d.name), ["mirrored"]);
  assert.deepEqual(decals.filter((d) => d.blend === "multiply").map((d) => d.name), ["multiplied", "multiplied-held"]);
});

test("graphdecals3d: each shader compiles for both frames, and the core places all of it", async () => {
  const { src, project } = await loadFixture(FIXTURE_DIR);
  const { compileMaterialShader } = await src("engine/render/materialResolution.ts");
  const { CORE_DIALECT } = await src("engine/render/shaderGraph/coreWgsl.ts");
  const { placeGraph } = await src("engine/render/core/frame/graphPlacement.ts");
  for (const [path, asset, textures] of [[STAMP, false, 2], [WEAVE, false, 0], [RING, true, 0]]) {
    const raw = project.assets.get(path);
    assert.deepEqual(compileMaterialShader(raw, path, asset, { target: "wgsl" }).warnings, [], path);
    const { compiled, warnings } = compileMaterialShader(raw, path, asset, { target: "wgsl", dialect: CORE_DIALECT });
    assert.deepEqual([warnings, compiled.problems], [[], []], path);
    assert.equal(compiled.uniforms.filter((u) => u.type === "sampler2D").length, textures, path);
    const placed = placeGraph(compiled);
    assert.deepEqual([placed.fault, placed.refused], [null, []], path);
    // (a shader asset is handed the time; this one's code leaves it)
    assert.doesNotMatch(asset ? raw.wgsl.code : placed.code.map((c) => c.wgsl).join("\n"), /time/i, `${path} reads the time`);
  }
});
