// The occlusion3d fixture: its committed files are its script's, the engine reads them without a word, and a ray-marched
// reference (ruling R163's oracle, through the committed scene) finds what it must show: a dark crease and a darker gap,
// a post that darkens nothing behind it, an open floor to the horizon, and pebbles with contact shadows of both lights.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONTACT, FIXTURE_DIR, LOW, PEBBLES, RADIUS, TIER, differences, files, layoutProblems } from "./occlusion3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, dot, engineProblems, irradiance, length, luminance, mean, openness, pixelOf, pixels, readScene, scale, toLight, trace, view } from "./lighting.mjs";

const scene = readScene(files());
const postOf = (camera) => camera.components.find((c) => c.type === "engine.PostProcessing").data;
const [sun, lamp] = ["sun", "lamp"].map((n) => scene.lights.find((l) => l.name === n));
const seen = STATIONS.map((s) => ({ s, list: pixels(scene, s, 8, LOW).filter((p) => p.hit) }));

test("occlusion3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("occlusion3d: its script turns occlusion on again after the harness turned it off, in a paused World too", async () => {
  let kept = null;
  const problems = await engineProblems(FIXTURE_DIR, async (world, src) => {
    const { GameObject, PostProcessing, Time } = await src("myco.ts");
    const post = GameObject.findObjectsOfType(PostProcessing)[0];
    Time.timeScale = 0;
    post.ambientOcclusion = false;
    world.step(1 / 60);
    kept = post.ambientOcclusion;
    Time.timeScale = 1;
  });
  assert.deepEqual([problems, kept], [[], true]);
});

test("occlusion3d: the tier has occlusion and contact shadows and nothing else that darkens", () => {
  assert.deepEqual([FIXTURES.occlusion3d.tier, TIER.ambientOcclusion, TIER.contactShadows, TIER.shadows, TIER.ssr, TIER.ssgi], [TIER.name, "high", true, "off", "off", "off"]);
  const post = postOf(scene.nodes.find((n) => n.name === "camera"));
  assert.deepEqual([post.aoRadius, post.aoIntensity], [RADIUS, 1]);
  for (const l of [sun, lamp]) assert.deepEqual([l.contactShadows, l.contactShadowLength, l.castShadows ?? false], [true, CONTACT, false]);
});

test("occlusion3d: the creases and the gap are dark, the open floor and wall are not", () => {
  for (const { s, list } of seen) {
    const at = (keep) => list.filter(keep).map((p) => openness(scene.objects, p.hit, RADIUS));
    const crease = at((p) => p.hit.object.name === "wall" && p.hit.point[1] < 0.18);
    const gap = at((p) => /^block/.test(p.hit.object.name) && Math.abs(p.hit.normal[0]) > 0.9 && p.hit.point[0] > -1.95 && p.hit.point[0] < -1.8);
    const open = at((p) => (p.hit.object.name === "wall" && p.hit.point[1] > 0.8 && p.hit.point[0] > -2.4) || (p.hit.object.name === "floor" && p.hit.point[2] < -3.2));
    assert.ok(crease.length >= 40 && mean(crease) < 0.75, `${s.name}: ${crease.length} of the crease, ${mean(crease)} open`);
    assert.ok(open.length >= 200 && mean(open) > 0.98, `${s.name}: ${open.length} in the open, ${mean(open)} open`);
    const floor = at((p) => p.hit.object.name === "floor" && Math.abs(p.hit.point[0] + 1.89) < 0.06 && Math.abs(p.hit.point[2] - 1.2) < 0.35);
    const between = [...gap, ...floor];
    assert.ok(between.length >= 5 && mean(between) < 0.5, `${s.name}: ${between.length} of the gap, ${mean(between)} open`);
  }
});

test("occlusion3d: the post stands further from the wall than occlusion reaches, so any halo round it is false", () => {
  const post = scene.objects.find((o) => o.name === "post");
  for (const { s } of seen) {
    const v = view(s, LOW);
    const [x, y] = pixelOf(v, add(post.position, [0, 0.3, 0]));
    const beside = pixels(scene, s, 4, LOW).filter((p) => Math.abs(p.x - x) < 60 && Math.abs(p.y - y) < 60);
    const wall = beside.filter((p) => p.hit?.object.name === "wall");
    assert.ok(wall.length >= 200, `${s.name}: ${wall.length} pixels of wall beside the post`);
    assert.ok(beside.some((p) => p.hit?.object === post), `${s.name}: the post itself`);
    assert.ok(wall.every((p) => p.hit.point[2] - post.position[2] > 2 * RADIUS && openness(scene.objects, p.hit, RADIUS) > 0.99), s.name);
  }
});

test("occlusion3d: the floor is seen down to a grazing angle of 2 degrees, all of it open", () => {
  for (const { s, list } of seen) {
    const grazing = list.filter((p) => p.hit.object.name === "floor" && p.hit.point[2] > 6 && -dot(p.ray, p.hit.normal) < Math.sin((5 * Math.PI) / 180));
    assert.ok(grazing.length >= 100, `${s.name}: ${grazing.length}`);
    assert.ok(Math.min(...grazing.map((p) => -dot(p.ray, p.hit.normal))) < Math.sin((2 * Math.PI) / 180));
    assert.ok(grazing.every((p) => openness(scene.objects, p.hit, RADIUS, 16) === 1), s.name);
  }
});

test("occlusion3d: each light draws the pebbles' contact shadows on the floor, where it gives a good part of the light", () => {
  for (const s of STATIONS) {
    const floor = pixels(scene, s, 4, LOW).filter((p) => p.hit?.object.name === "floor");
    for (const light of [sun, lamp]) {
      // Blocked in the first 0.7 of the march: a hit at a share f of the way leaves f squared of the light (contactShadowMarch.ts).
      const dark = floor.filter((p) => { const hit = trace(scene.objects, add(p.hit.point, scale(p.hit.normal, 2e-3)), toLight(light, p.hit.point), { to: 0.7 * CONTACT }); return hit && /^pebble/.test(hit.object.name); });
      assert.ok(dark.length >= 60, `${s.name}: ${light.name} leaves ${dark.length} sampled pixels dark`);
      assert.ok(new Set(dark.map((p) => PEBBLES.findIndex(([x, z]) => length([x - p.hit.point[0], z - p.hit.point[2], 0]) < 0.45))).size >= 5, `${s.name}: ${light.name}: the shadows of 5 pebbles`);
      // The grey light gives a surface pi / 2.
      const share = mean(dark.map((p) => luminance(irradiance(light, p.hit)) / (Math.PI / 2)));
      assert.ok(share > 0.15, `${s.name}: ${light.name} gives ${share} of what the grey light does`);
    }
  }
});
