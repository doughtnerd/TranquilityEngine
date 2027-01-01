// The gi3d fixture: its committed files are its script's, the engine reads them without a word, and the room shows its
// bounced light: for every 32nd pixel, 64 rays by the cosine gather one bounce of the 30 lights (with the shadows the
// distance field gives them) and the panel's own light, through the committed scene, beside the pixel's direct light.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, GATHER, INSIDE, TIER, differences, files, layoutProblems } from "./gi3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, albedo, cross, darkMap, engine, engineProblems, hexLinear, inShadow, irradiance, length, luminance, mean, mirrored, pixels, radiance, readScene, scale, sub, trace, unit } from "./lighting.mjs";

const src = await engine();
const { giCameraPlan, giRules } = await src("engine/render/gi/giRules.ts");
const scene = readScene(files());
const everything = { ...scene, objects: scene.objects.map((o) => ({ ...o, casts: true })) };
const glow = scene.objects.find((o) => o.name === "panel").material;
const glowing = scale(hexLinear(glow.emission), glow.emissionIntensity);

/** The light 64 rays from `hit` find: the 30 lights' bounce off what they meet, and the panel's own. */
function gathered(hit) {
  const n = hit.normal, x = unit(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n)), y = cross(n, x), from = add(hit.point, scale(n, 1e-3));
  let bounce = [0, 0, 0], panel = [0, 0, 0];
  for (let i = 0; i < 64; i++) {
    const r = Math.sqrt(((i % 8) + 0.5) / 8), a = (2 * Math.PI * ((i >> 3) + 0.5)) / 8;
    const met = trace(scene.objects, from, add(add(scale(x, r * Math.cos(a)), scale(y, r * Math.sin(a))), scale(n, Math.sqrt(1 - r * r))));
    if (!met) continue;
    if (met.object.name === "panel") panel = add(panel, scale(glowing, 1 / 64));
    else {
      const near = scene.lights.filter((l) => length(sub(l.position, met.point)) < l.range && !inShadow(everything, l, met));
      bounce = add(bounce, scale(radiance(scene, met, { lights: near }), 1 / 64));
    }
  }
  const own = albedo(hit);
  return { bounce: bounce.map((v, c) => v * own[c]), panel: panel.map((v, c) => v * own[c]) };
}
const seen = STATIONS.map((s) => ({ s, list: pixels(scene, s, 32, INSIDE).filter((p) => p.hit && !["panel", "mirror-ball"].includes(p.hit.object.name)).map((p) => ({ ...p, direct: radiance(scene, p.hit), ...gathered(p.hit) })) }));
const indirect = (p) => add(p.bounce, p.panel);

test("gi3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("gi3d: its script switches global illumination on again after the harness switched it off, in a paused World too", async () => {
  const kept = [];
  const problems = await engineProblems(FIXTURE_DIR, async (world, engineSource) => {
    const { Graphics, Time } = await engineSource("myco.ts");
    Time.timeScale = 0;
    try {
      Graphics.globalIllumination = false;
      kept.push(Graphics.tier.globalIllumination);
      world.step(1 / 60);
      kept.push(Graphics.tier.globalIllumination);
    } finally {
      Graphics.globalIllumination = true;
      Time.timeScale = 1;
    }
  });
  assert.deepEqual([problems, kept], [[], ["off", "low"]]);
});

test("gi3d: one tier has the world probes alone, the other the screen gather with traced reflections and the many lights", () => {
  const rules = (t) => giRules(t.globalIllumination, t.tracedReflections, { webgpu: true, manyLights: t.manyLights !== "off", indirectLighting: "auto" });
  const [low, gather] = [TIER, GATHER].map(rules);
  assert.ok(low.world && low.field && !low.gather && !low.reflections, "the default tier");
  assert.ok(gather.world && gather.gather && gather.reflections, "the other tier");
  assert.deepEqual([giCameraPlan(low, TIER.antialias, true, false), giCameraPlan(gather, GATHER.antialias, true, false)?.gather], [null, "screenProbes"]);
  assert.deepEqual([TIER.antialias, GATHER.antialias, GATHER.manyLights], ["off", "taa", "medium"]);
  assert.equal(FIXTURES.gi3d.tier, TIER.name);
  assert.deepEqual(JSON.parse(files().get("project.json")).graphics.tiers.map((t) => t.name), [TIER.name, GATHER.name]);
});

test("gi3d: its Environment gives no light, and its intensity is 1, by which Babylon multiplies global illumination (K90)", () => {
  const made = files(), nodes = JSON.parse([...made].find(([name]) => name.startsWith("scenes/"))[1]).nodes;
  const [{ map, intensity, skybox }] = nodes.flatMap((n) => n.components.filter((c) => c.type === "engine.Environment").map((c) => c.data));
  assert.deepEqual([intensity, skybox], [1, false]);
  const name = map.slice("asset:".length);
  assert.deepEqual(made.get(name), darkMap()[name]);
});

test("gi3d: 30 lights in a closed room, none of which reaches the middle of its floor", () => {
  assert.equal(scene.lights.length, 30);
  assert.ok(scene.lights.every((l) => l.type === "point" && !l.castShadows));
  for (const s of STATIONS) assert.ok(pixels(scene, s, 16, INSIDE).every((p) => p.hit), `${s.name}: a way out of the room`);
  const middle = trace(scene.objects, [0, 1, -1], [0, -1, 0]);
  assert.equal(middle.object.name, "floor");
  assert.ok(scene.lights.every((l) => luminance(irradiance(l, middle)) === 0));
});

test("gi3d: over a good part of the frame the light is indirect, and enough to see", () => {
  for (const { s, list } of seen) {
    const only = list.filter((p) => luminance(indirect(p)) > 0.02 && luminance(indirect(p)) > 2 * luminance(p.direct));
    assert.ok(only.length > list.length * 0.25, `${s.name}: ${only.length} of ${list.length}`);
    const burnt = list.filter((p) => luminance(add(p.direct, indirect(p))) > 1.5).length;
    assert.ok(burnt < list.length * 0.05, `${s.name}: ${burnt} pixels burnt out`);
  }
});

test("gi3d: the red wall reddens the white beside it, the green one greens it", () => {
  for (const { s, list } of seen) {
    const white = list.filter((p) => ["floor", "ceiling", "back"].includes(p.hit.object.name));
    const ratio = (keep) => { const side = white.filter(keep); assert.ok(side.length >= 15, `${s.name}: ${side.length} pixels`); return mean(side.map((p) => p.bounce[0])) / mean(side.map((p) => p.bounce[1])); };
    const [red, green] = [ratio((p) => p.hit.point[0] < -1.5), ratio((p) => p.hit.point[0] > 1.5)];
    assert.ok(red > 1.4 * green, `${s.name}: red to green ${red} at the left, ${green} at the right`);
  }
});

test("gi3d: the panel lights the floor and the blocks under it, which the lights leave dark, and a block shadows it", () => {
  for (const { s, list } of seen) {
    const by = list.filter((p) => luminance(p.panel) > 0.05 && luminance(p.panel) > luminance(p.direct));
    assert.ok(by.length >= 60, `${s.name}: ${by.length} sampled pixels`);
    const floor = list.filter((p) => p.hit.object.name === "floor");
    assert.ok(floor.some((p) => p.panel[0] === 0) && floor.some((p) => luminance(p.panel) > 0.1), `${s.name}: the panel's shadow on the floor`);
  }
});

test("gi3d: the ball mirrors walls the lights fall on, for the traced reflections", () => {
  for (const s of STATIONS) {
    const ball = pixels(scene, s, 8, INSIDE).filter((p) => p.hit.object.name === "mirror-ball").map((p) => trace(scene.objects, add(p.hit.point, scale(p.hit.normal, 1e-3)), mirrored(p.ray, p.hit.normal)));
    const names = new Set(ball.map((h) => h.object.name));
    assert.ok(ball.length >= 60 && ["red-wall", "green-wall", "low-block"].some((n) => names.has(n)) && names.size >= 4, `${s.name}: ${ball.length} pixels: ${[...names]}`);
  }
});
