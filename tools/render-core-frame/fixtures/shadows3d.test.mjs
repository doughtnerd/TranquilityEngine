// The shadows3d fixture: its committed files are what fixtures/shadows3d.mjs makes, the layout holds (objects in or out
// of the frame as meant, every cascade and boundary covered, the local lights out of view), it holds nothing the core
// frame does not draw at CM2, every asset it names is there, the cache sequence finds its movers, and the README names
// every object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES } from "../project.mjs";
import { MOVERS } from "../shadows/lib.mjs";
import { BULB, CASCADES, FIXTURE_DIR, SPOT, cascadeSplits, differences, layoutProblems, objects, viewDepths } from "./shadows3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "");

test("shadows3d: the committed files are the script's (node tools/render-core-frame/fixtures/shadows3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("shadows3d: the layout holds at the scene and yaw15 stations", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("shadows3d: the layout check refuses a seen object out of frame, a hidden one in it, a light whose reach enters the view, an empty cascade", () => {
  const list = objects();
  const moved = list.map((o) => (o.id === "near-caster" ? { ...o, position: [6, 1.9, -6.7] } : o.id === "spot-caster" ? { ...o, position: [0, 0.5, 2] } : o));
  const problems = layoutProblems(moved);
  assert.ok(problems.some((p) => /scene: near-caster leaves the frame/.test(p)));
  assert.ok(problems.some((p) => /spot-caster is meant to be out of view but enters the frame/.test(p)));
  assert.ok(layoutProblems(list.filter((o) => !["near-caster", "straddle-0-1"].includes(o.id))).some((p) => /cascade 0 .* holds no sun caster/.test(p)));
  assert.ok(layoutProblems(list.filter((o) => o.id !== "straddle-2-3")).some((p) => /straddles the boundary of cascades 2 and 3/.test(p)));
});

test("shadows3d: Babylon's cascade splits on the shadow tier; every cascade holds a sun caster", () => {
  assert.equal(CASCADES.count, HARNESS_SHADOW_TIER_VALUES.shadowCascades);
  assert.equal(CASCADES.distance, HARNESS_SHADOW_TIER_VALUES.shadowDistance);
  const splits = cascadeSplits();
  assert.deepEqual(splits.map((d) => Math.round(d * 100) / 100), [2.37, 5.61, 13.16, 40]);
  const casters = objects().filter((o) => o.sun && o.casts && o.seen);
  const inCascade = (k) => casters.filter((o) => { const d = viewDepths(o); return d.max > (k ? splits[k - 1] : 0.1) && d.min < splits[k]; }).map((o) => o.name);
  for (let k = 0; k < 4; k++) assert.ok(inCascade(k).length >= 2, `cascade ${k}: ${inCascade(k)}`);
});

test("shadows3d: only what the core frame draws at CM2: one cascaded sun, a spot and a point light that cast, lit opaque and cutout materials", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  assert.equal(of("engine.Camera").length, 1);
  assert.equal(of("engine.Camera")[0].data.projection, "perspective");
  assert.deepEqual(of("engine.PostProcessing").map((c) => c.data), [{}]);
  const lights = of("engine.Light").map((c) => ({ node: c.node, ...c.data }));
  assert.deepEqual(lights.map((l) => l.type), ["directional", "spot", "point", "ambient"]);
  assert.deepEqual(lights.filter((l) => l.castShadows).map((l) => l.node), ["Sun", SPOT.name, BULB.name]);
  assert.ok(lights.every((l) => (l.shadowQuality ?? "pcf") === "pcf" && !l.cookie && !l.iesProfile && !l.contactShadows));
  assert.deepEqual([lights[1].range, lights[2].range], [SPOT.range, BULB.range]);
  assert.deepEqual(of("engine.Environment").map((c) => c.data), [{ map: "", intensity: 0, skybox: false }]);
  const meshes = new Set(["builtin:cube", "builtin:sphere", "builtin:quad", "builtin:plane"]);
  for (const c of of("engine.MeshRenderer")) {
    assert.ok(meshes.has(c.data.mesh), `${c.node}: ${c.data.mesh}`);
    assert.deepEqual(Object.keys(c.data).sort(), ["castShadows", "material", "mesh", "receiveShadows"], c.node);
    const m = json(assetPath(c.data.material));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit", c.node);
    assert.ok(["opaque", "cutout"].includes(m.alphaMode ?? "opaque"), c.node);
  }
  const renderers = Object.fromEntries(of("engine.MeshRenderer").map((c) => [c.node, c.data]));
  assert.equal(renderers.floor.castShadows, false);
  assert.deepEqual([renderers["non-caster"].castShadows, renderers["non-caster"].receiveShadows], [false, false]);
  assert.deepEqual([renderers["receiver-wall"].castShadows, renderers["receiver-wall"].receiveShadows], [false, true]);
  assert.equal(json("materials/two-sided.material.json").doubleSided, true);
  assert.equal(json("materials/cutout.material.json").alphaMode, "cutout");
  const mirrored = scene.nodes.find((n) => n.name === "mirrored-caster").components[0].data.scale;
  assert.ok(mirrored[0] < 0 && mirrored[1] > 0 && mirrored[2] > 0, "mirrored in one axis");
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tiers");
});

test("shadows3d: the cache sequence moves one caster in view and one in the local bay", () => {
  const movers = objects().filter((o) => o.name.startsWith(MOVERS));
  assert.deepEqual(movers.map((o) => [o.name, o.seen]), [["mover-sun", true], ["mover-local", false]]);
  assert.ok(movers.every((o) => o.casts));
});

test("shadows3d: every asset the scene and its materials name is there, each image with its import settings", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of [...refs]) if (r.endsWith(".material.json")) walk(json(r));
  for (const r of refs) {
    assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
    if (r.endsWith(".png")) assert.equal(json(`${r}.meta.json`).format, "myco.import@1", r);
  }
});

test("shadows3d: the README names every object and gives the harness's command", () => {
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --build test-results\/shadows3d-export --project tools\/render-core-frame\/fixtures\/shadows3d --sets shadows/);
});
