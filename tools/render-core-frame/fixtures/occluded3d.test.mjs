// The occluded3d fixture (core-frame task F25): its committed files are what fixtures/occluded3d.mjs makes; the layout
// holds (every crate behind the wall is surely left out by the GPU's test at the scene and yaw15 stations, every other
// crate surely drawn); the check refuses a crate that is neither; the counts its README states are the script's; it
// holds nothing the core frame does not draw; the harness runs it on a tier that keeps an occlusion buffer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_TIER_VALUES, harnessProject } from "../project.mjs";
import { FIXTURES } from "./index.mjs";
import { stations, writeFiles } from "./instances3d.mjs";
import { CUBE_TRIANGLES, FIXTURE_DIR, GROUP, TIER, classes, differences, files, hiddenCount, layoutProblems, notHiddenAt, objects, trianglesLeftOut } from "./occluded3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const crates = () => objects().filter((o) => o.material === "crate");
const moved = (name, change) => objects().map((o) => (o.name === name ? { ...o, ...change } : o));

test("occluded3d: the committed files are the script's (node tools/render-core-frame/fixtures/occluded3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("occluded3d: running the generator again makes the same files (into a temporary folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "occluded3d-"));
  try {
    writeFiles(files(), dir);
    assert.deepEqual(await differences(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("occluded3d: the layout holds at the scene and yaw15 stations: 42 crates surely hidden, 15 surely seen", () => {
  assert.deepEqual(stations().map((s) => s.name), ["scene", "yaw15"]);
  assert.deepEqual(layoutProblems(), []);
  const cls = classes();
  const count = (want) => crates().filter((o) => cls.get(o.name) === want).length;
  assert.deepEqual([count("hidden"), count("seen"), count("unsure")], [42, 15, 0]);
  for (const o of crates()) assert.equal(cls.get(o.name) === "hidden", o.kind === "hidden", o.name);
  // every hidden one at each station on its own, and no seen one at either
  for (const s of stations()) {
    for (const o of crates()) assert.equal(notHiddenAt(o, s) === null, o.kind === "hidden", `${s.name}: ${o.name}`);
  }
  assert.equal(hiddenCount(), 42);
  assert.equal(trianglesLeftOut(), 2 * CUBE_TRIANGLES * 42);
  assert.equal(trianglesLeftOut(), 1008);
});

test("occluded3d: the check refuses a crate that is neither hidden nor seen, one out of its kind, and two that overlap", () => {
  // a hidden crate moved to the wall's edge: the texels its test reads look past the wall
  const edge = layoutProblems(moved("crate-000", { position: [-4.6, 0.2, 2] }));
  assert.ok(edge.some((p) => /crate-000 \(hidden\) is (seen|unsure), not hidden .*looks past the wall/.test(p)), edge.join("\n"));
  // a hidden crate moved up against the wall's back: not behind it by the test's margin
  const close = layoutProblems(moved("crate-000", { position: [0, 0.2, 0.42], rotation: [0, 0], scale: [0.4, 0.4, 0.4] }));
  assert.ok(close.some((p) => /crate-000 \(hidden\) is unsure, not hidden .*not behind what covers it/.test(p)), close.join("\n"));
  // a hidden crate out of the frame at a station: the frustum would leave it out, not the test
  const out = moved("crate-000", { position: [0, 0.2, 2] });
  assert.ok(layoutProblems(out, [{ name: "away", yaw: 60, pitch: 0 }]).some((p) => /away: its box is not wholly in the frame/.test(p)));
  // a crate meant to be seen put wholly behind the wall
  const behind = layoutProblems(moved("crate-042", { position: [0.3, 0.3, 12.7], scale: [0.3, 0.6, 0.3] }));
  assert.ok(behind.some((p) => /crate-042 \(over\) is hidden, not seen/.test(p)), behind.join("\n"));
  // two crates in one place
  const first = crates()[0];
  assert.ok(layoutProblems(moved("crate-001", { position: first.position })).some((p) => /crate-000 and crate-001 overlap/.test(p)));
  // the mirrored crate turned the right way round
  assert.ok(layoutProblems(moved("crate-mirrored", { scale: [0.7, 0.7, 0.7] })).some((p) => /not exactly one mirrored crate/.test(p)));
});

test("occluded3d: one thin-instanced opaque group; every renderer an occludee that casts and receives nothing", () => {
  const scene = json("scenes/main.scene.json");
  assert.equal(scene.format, "myco.scene@5");
  const renderers = scene.nodes.flatMap((n) => n.components.filter((c) => c.type === "engine.MeshRenderer").map((c) => ({ node: n, data: c.data })));
  assert.equal(renderers.length, objects().length);
  for (const { node, data } of renderers) {
    assert.deepEqual(Object.keys(data).sort(), ["castShadows", "material", "mesh", "occlusion", "receiveShadows"], node.name);
    assert.deepEqual([data.castShadows, data.receiveShadows, data.occlusion], [false, false, "occludee"], node.name);
  }
  const group = renderers.filter((r) => r.node.parent === GROUP);
  assert.equal(group.length, 57);
  for (const r of group) assert.deepEqual([r.data.mesh, r.data.material], ["builtin:cube", "asset:materials/crate.material.json"], r.node.name);
  const crate = json("materials/crate.material.json");
  assert.equal(crate.instancing, "thin");
  for (const name of ["crate", "wall", "floor"]) {
    const m = json(`materials/${name}.material.json`);
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque", `${name}: a material that blends is never culled on the GPU`);
    assert.ok(existsSync(join(FIXTURE_DIR, `materials/${name}.material.json`)));
  }
  assert.equal(scene.nodes.find((n) => n.name === "Camera").components.find((c) => c.type === "engine.Camera").data.occlusionCulling, undefined, "the camera asks for occlusion culling by default");
  for (const [path] of files()) assert.ok(/\.json$/.test(path), path);
});

test("occluded3d: it runs on its own tier, the harness tier with an occlusion buffer", () => {
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.deepEqual(project.graphics, { tiers: [{ ...TIER }], defaultTier: "Occluded", autoDetect: false });
  assert.equal(HARNESS_TIER_VALUES.occlusionBuffer, "off", "the harness tier keeps none: a view on it is never culled on the GPU");
  assert.equal(TIER.occlusionBuffer, "low");
  for (const [key, value] of Object.entries(HARNESS_TIER_VALUES)) {
    if (!["name", "occlusionBuffer", "occluderBudget", "occlusionViews"].includes(key)) assert.deepEqual(TIER[key], value, key);
  }
  assert.equal(FIXTURES.occluded3d.tier, TIER.name);
  assert.deepEqual(FIXTURES.occluded3d.sets, ["geometry", "colour"]);
  // the harness's reader with no tier of its own (a run on a project's tier): the World paused, the project's tiers kept
  const { project: held, held: paused } = harnessProject(project, { tier: null });
  assert.equal(paused, true);
  assert.deepEqual(held.graphics, project.graphics);
});

test("occluded3d: the README names the objects, the counts and the harness's command", () => {
  const readme = read("README.md");
  for (const name of ["floor", "wall", GROUP, "crate-mirrored", "crate-000", "crate-041", "Occluded"]) assert.ok(readme.includes(`\`${name}\``), name);
  assert.equal(crates().filter((o) => o.kind === "hidden").at(-1).name, "crate-041");
  for (const [kind, n] of [["hidden", 42], ["over", 3], ["front", 6], ["side", 6]]) {
    assert.equal(crates().filter((o) => o.kind === kind).length, n, kind);
    assert.match(readme, new RegExp(`\\| \`${kind}\` \\| ${n}\\b`), kind);
  }
  assert.ok(readme.includes(`**${trianglesLeftOut()}**`), "the triangles left out");
  assert.ok(readme.includes(`**${hiddenCount()}** culled`), "the culled instances");
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project occluded3d/);
  assert.match(readme, /F25/);
});
