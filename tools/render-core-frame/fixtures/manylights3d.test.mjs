// The manylights3d fixture: its committed files are its script's, the engine reads them without a word, and the room
// asks of the many lights what it is for: the lights each 16th pixel's surface point has, by the committed scene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, INSIDE, LOOP, PAGES, TIER, differences, files, layoutProblems, materials } from "./manylights3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, engine, engineProblems, inShadow, irradiance, luminance, pixels, radiance, readScene, scale, trace } from "./lighting.mjs";

const src = await engine();
const { holdsLight, manyLightsLevel } = await src("engine/render/lights/manyLightRules.ts");
const scene = readScene(files());
// (the glass is looked through: the surface behind it is what the pass lights)
const solid = { ...scene, objects: scene.objects.filter((o) => o.name !== "glass") };
const reaches = (hit) => scene.lights.filter((l) => luminance(irradiance(l, hit)) > 1e-4);
const seen = STATIONS.map((s) => ({ s, list: pixels(solid, s, 16, INSIDE).map((p) => ({ ...p, by: reaches(p.hit) })) }));

test("manylights3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("manylights3d: 64 lights, each one the pass's, on a tier that has it; the others differ in one thing each", () => {
  assert.equal(scene.lights.length, 64);
  assert.deepEqual(scene.lights.filter((l) => !holdsLight({ type: l.type, enabled: true, cullingMask: l.cullingMask ?? -1, bakeMode: l.bakeMode ?? "realtime", lightmapsActive: false })).map((l) => l.name), []);
  const level = (t) => manyLightsLevel({ quality: t.manyLights, antialias: t.antialias, webgpu: true, eligibleCamera: true });
  assert.deepEqual([level(TIER), level(LOOP)], ["medium", null]);
  assert.deepEqual({ ...LOOP, name: TIER.name, manyLights: TIER.manyLights }, { ...TIER });
  assert.deepEqual([TIER.virtualShadows, { ...PAGES, name: TIER.name }], [false, { ...TIER, virtualShadows: true }]);
  assert.equal(FIXTURES.manylights3d.tier, TIER.name);
  assert.deepEqual(JSON.parse(files().get("project.json")).graphics.tiers.map((t) => t.name), [TIER.name, LOOP.name, PAGES.name]);
  for (const r of FIXTURES.manylights3d.kind.idle.require) assert.equal(r.tier, TIER.name, r.key);
  assert.equal(FIXTURES.manylights3d.kind.idle.require[0].value, scene.lights.length);
});

test("manylights3d: most of the back wall has more lights than the pass shades a pixel, and is neither dark nor burnt out", () => {
  for (const { s, list } of seen) {
    const wall = list.filter((p) => p.hit.object.name === "back");
    assert.ok(wall.length >= 200, `${s.name}: ${wall.length} pixels of the wall`);
    const several = wall.filter((p) => p.by.length > 4).length;
    assert.ok(several > wall.length * 0.6, `${s.name}: over 4 lights on ${several} of ${wall.length}`);
    const lit = list.map((p) => luminance(radiance(solid, p.hit, { shadows: true })));
    assert.ok(lit.filter((l) => l > 1.5).length < lit.length * 0.05, `${s.name}: burnt out`);
    assert.ok(lit.filter((l) => l > 0.01).length > lit.length * 0.5, `${s.name}: dark`);
  }
});

test("manylights3d: shadows of the ceiling's lights lie on the floor, and the ball and the glass are lit", () => {
  for (const { s, list } of seen) {
    const shadowed = list.filter((p) => p.hit.object.name === "floor" && p.by.some((l) => l.castShadows && inShadow(solid, l, p.hit)));
    assert.ok(shadowed.length >= 20, `${s.name}: ${shadowed.length} shadowed pixels of the floor`);
    const ball = list.filter((p) => p.hit.object.name === "coated-ball" && p.by.length > 0);
    assert.ok(ball.length >= 20, `${s.name}: ${ball.length} lit pixels of the ball`);
  }
  const at = scene.objects.find((o) => o.name === "glass");
  const before = { point: at.position, normal: scale(at.axes[2], -1), object: at };
  assert.ok(reaches(before).length >= 1, "a light on the glass, on the camera's side");
  assert.deepEqual([materials.coat.clearcoat, materials.glass.alphaMode], [1, "blend"]);
});

test("manylights3d: the room has no way out, and fog that goes on from frame to frame fills it", () => {
  for (const { s, list } of seen) assert.ok(list.every((p) => p.hit), s.name);
  const fog = scene.nodes.find((n) => n.name === "fog").components.find((c) => c.type === "engine.Fog").data;
  assert.deepEqual([fog.volumetric, fog.temporal, TIER.volumetricFog], [true, true, "medium"]);
  assert.ok(trace(solid.objects, add(INSIDE.position, [0, 0, 0]), [0, 0, 1]), "the camera is inside");
});
