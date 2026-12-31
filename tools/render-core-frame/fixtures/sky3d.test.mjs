// The sky3d fixture: its committed files are its script's, the engine reads them (the sky too) without a word, and its
// sky shows what a wrong one would miss: worked out for every 32nd pixel by the engine's own sky shader run on the CPU
// (render/sky/cpuSky.ts), which draws everything but the marched clouds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BALLS, FIXTURE_DIR, FOG, LOOK, TIER, VIEWS, differences, files, layoutProblems } from "./sky3d.mjs";
import { FIXTURES } from "./index.mjs";
import { parseStations } from "../stations.mjs";
import { deg, dot, engine, engineProblems, length, luminance, mean, mirrored, pixelOf, pixels, readScene, scale, add, sub, view } from "./lighting.mjs";

const src = await engine();
const { parseSky } = await src("engine/sky/skyFormat.ts");
const { bodyDirections, skyLight } = await src("engine/sky/skyMath.ts");
const { cpuSky } = await src("engine/render/sky/cpuSky.ts");
const text = files().get("skies/day.sky.json"), { settings, problems } = parseSky(JSON.parse(text));
const dark = parseSky(JSON.parse(files().get("skies/night.sky.json")));
const scene = readScene(files());
/** The sky by direction, with the layers of `clouds`, at `seconds` of real time. */
const skyOf = (clouds, seconds = 0, of = settings) => cpuSky({ settings: { ...of, clouds }, time: of.sun.timeOfDay, seconds, rotation: 0, intensity: 1, fog: null, baking: false, moonTexture: false, milkyWayTexture: false, level: "high", cloudQuality: "off", clouds: null });
const [flat, volumetric] = settings.clouds;
const clear = skyOf([]), withFlat = skyOf([flat]);
const seen = VIEWS.slice(0, 3).map((s) => ({ s, list: pixels(scene, s, 32, LOOK).filter((p) => !p.hit && p.ray[1] > 0.02).map((p) => ({ ...p, clear: luminance(clear(p.ray)), clouded: luminance(withFlat(p.ray)) })) }));
const { sun } = bodyDirections(settings);

test("sky3d: the committed files are the script's, its layout holds and the engine reads them and the sky without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
  assert.deepEqual([problems, dark.problems], [[], []]);
});

test("sky3d: nothing in the sky moves with real time, and the tier marches the volumetric layer", () => {
  assert.deepEqual(settings.clouds.map((c) => [c.type, c.speed]), [["flat", 0], ["volumetric", 0]]);
  assert.ok(!settings.stars.enabled && !settings.moon.enabled);
  assert.deepEqual([dark.settings.clouds.map((c) => c.speed), dark.settings.stars.twinkle], [[0], 0]);
  const later = skyOf(settings.clouds, 1000), now = skyOf(settings.clouds);
  for (const { list } of seen) for (const p of list.slice(0, 40)) assert.deepEqual(later(p.ray), now(p.ray));
  assert.deepEqual([FIXTURES.sky3d.tier, TIER.volumetricClouds, TIER.shadows], [TIER.name, "low", "off"]);
  assert.deepEqual(parseStations(FIXTURES.sky3d.stations.join(",")).map(({ name, yaw, pitch }) => ({ name, yaw, pitch })), VIEWS.map((v) => ({ ...v })));
});

test("sky3d: of the day's stations the second has the sun's disc in the frame, the others do not", () => {
  const at = VIEWS.slice(0, 3).map((s) => pixelOf(view(s, LOOK), add(LOOK.position, scale(sun, 100))));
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

test("sky3d: each station has one sky, and the last alone the Fog, whatever came before it, in a World whose time stands still", async () => {
  const on = [];
  const said = await engineProblems(FIXTURE_DIR, async (world, engineSource) => {
    const { Camera, Environment, Fog, GameObject, Quaternion, Time } = await engineSource("myco.ts");
    const camera = GameObject.findObjectsOfType(Camera)[0].node.transform, { x, y, z, w } = camera.rotation;
    Time.timeScale = 0;
    for (const s of [...VIEWS, VIEWS[0]]) {
      // as the harness turns it (page.mjs `holdStation`)
      camera.rotation = new Quaternion(x, y, z, w);
      camera.rotateY((s.yaw * Math.PI) / 180, "parent");
      camera.rotateX((s.pitch * Math.PI) / 180, "self");
      world.step(1 / 60);
      on.push([Environment, Fog].flatMap((type) => GameObject.findObjectsOfType(type)).filter((c) => c.enabled).map((c) => c.node.name).join());
    }
    Time.timeScale = 1;
  });
  assert.deepEqual(said, []);
  const day = "environment", night = "environment-night";
  assert.deepEqual(on, [day, day, day, night, `${day},fog`, day]);
});

test("sky3d: the night has the moon in the frame, stars round it, and a darker, moonlit ground", () => {
  const night = dark.settings, { sun: under, moon } = bodyDirections(night), look = skyOf([], 0, night);
  assert.ok(under[1] < -0.3 && moon[1] > 0.3);
  const at = pixelOf(view(VIEWS[3], LOOK), add(LOOK.position, scale(moon, 100)));
  assert.ok(at && Math.abs(at[0] - 640) < 500 && Math.abs(at[1] - 360) < 300, `${at}`);
  // the disc is far brighter than the air beside it, and the air than nothing
  const beside = (degrees) => [moon[0], Math.sin(Math.asin(moon[1]) + deg(degrees)), moon[2]].map((v, i, d) => (i === 1 ? v : (v * Math.sqrt(1 - d[1] ** 2)) / Math.hypot(d[0], d[2])));
  assert.ok(luminance(look(moon)) > 5 * luminance(look(beside(12))) && luminance(look(beside(12))) > 0, `${luminance(look(moon))} over ${luminance(look(beside(12)))}`);
  const without = skyOf([], 0, { ...night, stars: { ...night.stars, enabled: false } });
  const list = pixels(scene, VIEWS[3], 4, LOOK).filter((p) => !p.hit && p.ray[1] > 0.02);
  const stars = list.filter((p) => luminance(look(p.ray)) > 1.2 * luminance(without(p.ray))).length;
  assert.ok(stars > 20 && stars < list.length / 5, `${stars} of ${list.length} sampled pixels are stars`);
  const light = skyLight(night), day = skyLight(settings);
  assert.ok(light.body === "moon" && light.intensity > 0.02 && light.intensity < day.intensity / 4, `${light.body}, ${light.intensity}`);
});

test("sky3d: the fog takes the balls one after another, and of the sky the horizon before what is above it", () => {
  const shown = pixels(scene, VIEWS[4], 8, LOOK), eye = LOOK.position;
  const left = BALLS.fog.map((name) => {
    const list = shown.filter((p) => p.hit?.object.name === name);
    assert.ok(list.length > 10, `${name}: ${list.length} pixels`);
    return mean(list.map((p) => Math.exp(-((FOG.density * length(sub(p.hit.point, eye))) ** 2))));
  });
  assert.ok(left[0] > 0.95 && left[1] < 0.95 && left[1] > left[2] + 0.2 && left[2] > 0.1, `${left}`);
  // the height fog's way to the sky at an angle, thinning by `falloff` with every metre up, by its closed form
  const over = (up) => Math.exp((-FOG.heightFogDensity * Math.exp(-FOG.heightFogFalloff * eye[1])) / (FOG.heightFogFalloff * up));
  const sky = shown.filter((p) => !p.hit && p.ray[1] > 0.02).map((p) => ({ up: p.ray[1], t: over(p.ray[1]) }));
  const [low, high] = [sky.filter((p) => p.up < 0.08), sky.filter((p) => p.up > 0.3)].map((l) => mean(l.map((p) => p.t)));
  assert.ok(low < 0.2 && high > low + 0.3, `${low} at the horizon, ${high} above`);
  assert.ok(FOG.affectsSkybox && FOG.skyboxFog < 1);
});
