// The sky3d fixture: its committed files are its script's, the engine reads them (the sky too) without a word, and its
// sky shows what a wrong one would miss: worked out for every 32nd pixel by the engine's own sky shader run on the CPU
// (render/sky/cpuSky.ts), which draws everything but the marched clouds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, LOOK, TIER, VIEWS, differences, files, layoutProblems } from "./sky3d.mjs";
import { FIXTURES } from "./index.mjs";
import { parseStations } from "../stations.mjs";
import { deg, dot, engine, engineProblems, length, luminance, mean, mirrored, pixelOf, pixels, readScene, scale, add, sub, view } from "./lighting.mjs";

const src = await engine();
const { parseSky } = await src("engine/sky/skyFormat.ts");
const { bodyDirections, skyLight } = await src("engine/sky/skyMath.ts");
const { cpuSky } = await src("engine/render/sky/cpuSky.ts");
const text = files().get("skies/day.sky.json"), { settings, problems } = parseSky(JSON.parse(text));
const scene = readScene(files());
/** The sky by direction, with the layers of `clouds`, at `seconds` of real time. */
const skyOf = (clouds, seconds = 0) => cpuSky({ settings: { ...settings, clouds }, time: settings.sun.timeOfDay, seconds, rotation: 0, intensity: 1, fog: null, baking: false, moonTexture: false, milkyWayTexture: false, level: "high", cloudQuality: "off", clouds: null });
const [flat, volumetric] = settings.clouds;
const clear = skyOf([]), withFlat = skyOf([flat]);
const seen = VIEWS.map((s) => ({ s, list: pixels(scene, s, 32, LOOK).filter((p) => !p.hit && p.ray[1] > 0.02).map((p) => ({ ...p, clear: luminance(clear(p.ray)), clouded: luminance(withFlat(p.ray)) })) }));
const { sun } = bodyDirections(settings);

test("sky3d: the committed files are the script's, its layout holds and the engine reads them and the sky without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
  assert.deepEqual(problems, []);
});

test("sky3d: nothing in the sky moves with real time, and the tier marches the volumetric layer", () => {
  assert.deepEqual(settings.clouds.map((c) => [c.type, c.speed]), [["flat", 0], ["volumetric", 0]]);
  assert.ok(!settings.stars.enabled && !settings.moon.enabled);
  const later = skyOf(settings.clouds, 1000), now = skyOf(settings.clouds);
  for (const { list } of seen) for (const p of list.slice(0, 40)) assert.deepEqual(later(p.ray), now(p.ray));
  assert.deepEqual([FIXTURES.sky3d.tier, TIER.volumetricClouds, TIER.shadows], [TIER.name, "low", "off"]);
  assert.deepEqual(parseStations(FIXTURES.sky3d.stations.join(",")).map(({ name, yaw, pitch }) => ({ name, yaw, pitch })), VIEWS.map((v) => ({ ...v })));
});

test("sky3d: the second station has the sun's disc in the frame, the others do not", () => {
  const at = VIEWS.map((s) => pixelOf(view(s, LOOK), add(LOOK.position, scale(sun, 100))));
  assert.deepEqual(at.map(Boolean), [false, true, false]);
  assert.ok(Math.abs(at[1][0] - 640) < 400 && Math.abs(at[1][1] - 360) < 300, `${at[1]}`);
  const glow = (degrees) => luminance(clear([sun[0], Math.sin(Math.asin(sun[1]) + deg(degrees)), sun[2]].map((v, i, d) => (i === 1 ? v : (v * Math.sqrt(1 - d[1] ** 2)) / Math.hypot(d[0], d[2])))));
  assert.ok(glow(0) > 5 * glow(6) && glow(6) > 1.2 * glow(30), `${glow(0)}, ${glow(6)}, ${glow(30)}`);
});

test("sky3d: the sky runs from a bright horizon to a blue zenith, and the last station looks up at it", () => {
  const blue = (d) => { const c = clear(d); return c[2] / c[0]; };
  assert.ok(luminance(clear([0, 0.05, 0.99875])) > 1.5 * luminance(clear([0, 1, 0])), "brighter at the horizon");
  assert.ok(blue([0, 1, 0]) > 1.5 * blue([0, 0.05, 0.99875]), "bluer above");
  assert.ok(Math.max(...seen[2].list.map((p) => p.ray[1])) > 0.98);
  assert.ok(seen[2].list.length > 800, "nothing but sky");
});

test("sky3d: the flat clouds cover a part of each station and leave a part clear", () => {
  for (const { s, list } of seen) {
    const covered = list.filter((p) => Math.abs(p.clouded - p.clear) > 0.05 * p.clear).length / list.length;
    assert.ok(covered > 0.15 && covered < 0.95, `${s.name}: ${covered}`);
  }
  assert.ok(volumetric.enabled && volumetric.coverage > 0.2 && volumetric.coverage < 0.6 && volumetric.top - volumetric.bottom >= 1000);
});

test("sky3d: the sun it drives lights the balls from the side, and the mirror shows the sky", () => {
  const light = skyLight(settings), side = ["chalk", "mirror"].map((name) => pixels(scene, VIEWS[0], 8, LOOK).filter((p) => p.hit?.object.name === name));
  assert.ok(settings.lighting.driveSunLight && settings.lighting.bake && light.intensity > 0.5 && light.body === "sun", `${light.intensity}`);
  assert.ok(length(sub(light.direction, sun)) < 1e-6);
  const lit = side[0].filter((p) => dot(p.hit.normal, sun) > 0.1).length / side[0].length;
  assert.ok(lit > 0.2 && lit < 0.9, `${lit} of the chalk ball in the sun`);
  const up = side[1].map((p) => mirrored(p.ray, p.hit.normal)).filter((d) => d[1] > 0.05).map((d) => luminance(clear(d)));
  assert.ok(up.length > 100 && Math.max(...up) > 1.5 * mean(up), `${up.length} pixels, ${Math.max(...up)} over ${mean(up)}`);
});
