// The localshadows3d fixture: its committed files are its script's, the engine reads them without a word, and its
// shadows are on screen: each pixel of both stations is followed to its surface and from there to each light, through
// the committed scene (fixtures/lighting.mjs). The scene reference (reference/scene.mjs) reads the same file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, TIER, differences, files, layoutProblems } from "./localshadows3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, dot, engine, engineProblems, inShadow, irradiance, length, luminance, pixels, radiance, readScene, scale, sub, trace } from "./lighting.mjs";
import { loadScene } from "../reference/scene.mjs";
import { MOVERS } from "../shadows/lib.mjs";

const scene = readScene(files());
const light = (name) => scene.lights.find((l) => l.name === name);
/** The cube face a point light's map draws a direction in: +x, -x, +y, -y, +z or -z. */
const faceOf = (d) => {
  const axis = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a), 0);
  return `${d[axis] > 0 ? "+" : "-"}${"xyz"[axis]}`;
};
/** Every 4th pixel of a station, with what each light would give it and whether something stands between. */
const seen = STATIONS.map((station) => ({
  station,
  pixels: pixels(scene, station, 4).filter((p) => p.hit).map((p) => ({ ...p, given: Object.fromEntries(scene.lights.map((l) => [l.name, { open: luminance(irradiance(l, p.hit)), dark: inShadow(scene, l, p.hit) }])) })),
}));
/** The pixels a light's shadow is plain in: the light would be over half of what the pixel gets, and is blocked. */
const shadowed = (list, name) => list.filter((p) => {
  const rest = Object.entries(p.given).filter(([n]) => n !== name).reduce((s, [, g]) => s + (g.dark ? 0 : g.open), 0);
  return p.given[name].dark && p.given[name].open > 0.02 && p.given[name].open > rest;
});

test("localshadows3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("localshadows3d: its tier filters one spot softly and one hard, and nothing but its three lights lights it", async () => {
  assert.deepEqual([FIXTURES.localshadows3d.tier, TIER.shadows, TIER.softShadows, TIER.virtualShadows, TIER.contactShadows, TIER.manyLights], [TIER.name, "medium", true, false, false, "off"]);
  assert.deepEqual(scene.lights.map((l) => [l.name, l.type, l.castShadows, l.shadowQuality]), [["Bulb", "point", true, "pcf"], ["Hard", "spot", true, "pcf"], ["Soft", "spot", true, "pcss"]]);
  const { shadowFilterFor, pcssLightSizeUV } = await (await engine())("engine/render/lights/lightRules.ts");
  assert.deepEqual(scene.lights.map((l) => shadowFilterFor(l.shadowQuality, l.type, TIER.softShadows)), ["pcf", "pcf", "pcss"]);
  assert.ok(pcssLightSizeUV({ lightSize: 0.53, shadowSoftness: 0.3, ...light("Soft") }) > 0.05);
});

test("localshadows3d: the point light's shadows show in four or more of its faces, the spots' on the floor", () => {
  for (const { station, pixels: list } of seen) {
    const faces = new Map();
    for (const p of shadowed(list, "Bulb")) {
      const f = faceOf(sub(p.hit.point, light("Bulb").position));
      faces.set(f, (faces.get(f) ?? 0) + 1);
    }
    const shown = [...faces].filter(([, n]) => n >= 60).map(([f]) => f).sort();
    for (const f of ["+x", "-x", "+z", "-y"]) assert.ok(shown.includes(f), `${station.name}: ${JSON.stringify([...faces])}`);
    for (const name of ["Hard", "Soft"]) assert.ok(shadowed(list, name).filter((p) => p.hit.object.name === "floor").length >= 70, `${station.name}: ${name} ${shadowed(list, name).length}`);
  }
});

test("localshadows3d: every caster and mover throws a shadow that is seen", () => {
  for (const { station, pixels: list } of seen) {
    const by = new Map();
    for (const l of scene.lights) for (const p of shadowed(list, l.name)) {
      const d = sub(l.position, p.hit.point);
      const o = trace(scene.objects.filter((x) => x.casts), add(p.hit.point, scale(p.hit.normal, 2e-3)), scale(d, 1 / length(d)), { to: length(d) }).object.name;
      if (o !== p.hit.object.name) by.set(o, (by.get(o) ?? 0) + 1);
    }
    for (const o of scene.objects.filter((x) => x.casts && x.name !== "partition")) assert.ok((by.get(o.name) ?? 0) >= 20, `${station.name}: ${o.name} shadows ${by.get(o.name) ?? 0} pixels`);
  }
  assert.equal(scene.objects.filter((o) => o.name.startsWith(MOVERS)).length, 2);
});

test("localshadows3d: the back wall is lit near the end of the point light's range, with a shadow on it", () => {
  const wall = seen[0].pixels.filter((p) => p.hit.object.name === "back-wall" && length(sub(p.hit.point, light("Bulb").position)) > 0.72 * light("Bulb").range);
  const lit = wall.filter((p) => !p.given.Bulb.dark && p.given.Bulb.open > 0.03), dark = shadowed(wall, "Bulb");
  assert.ok(lit.length > 800 && dark.length > 60, `${lit.length} lit, ${dark.length} dark`);
  // An 8-bit screen shows it: the lit part is at least 13 % grey after the sRGB curve, the shadow black.
  const out = lit.map((p) => luminance(radiance(scene, p.hit, { shadows: true }))).sort((a, b) => a - b);
  assert.ok(out[out.length >> 1] > 0.012, `the middle of the lit wall is ${out[out.length >> 1]}`);
});

test("localshadows3d: the soft spot's shadow of the post widens from its foot to its top", () => {
  // Percentage closer soft shadows: the penumbra is the emitter's size times the way from caster to receiver over the
  // way from light to caster, both along the light's axis.
  const soft = light("Soft"), post = scene.objects.find((o) => o.name === "soft-post"), floor = [scene.objects.find((o) => o.name === "floor")];
  const width = (y) => {
    const top = [post.position[0], y, post.position[2]], d = sub(top, soft.position), way = scale(d, 1 / length(d));
    const hit = trace(floor, top, way), along = (p) => dot(sub(p, soft.position), soft.direction);
    return (2 * soft.sourceRadius * (along(hit.point) - along(top))) / along(top);
  };
  assert.ok(width(0.1) < 0.03 && width(1.7) > 0.15, `${width(0.1)} m at the foot, ${width(1.7)} m at the top`);
});

test("localshadows3d: the scene reference reads the scene: its casters and its three lights", async () => {
  assert.equal(FIXTURES.localshadows3d.reference, "scenes/main.scene.json");
  const read = await loadScene(FIXTURE_DIR, "scenes/main.scene.json");
  assert.deepEqual(read.lights.map((l) => [l.name, l.type, l.range]), [["Bulb", "point", 5.5], ["Hard", "spot", 6], ["Soft", "spot", 6]]);
  assert.deepEqual(read.casters.map((c) => c.name).sort(), scene.objects.filter((o) => o.casts).map((o) => o.name).sort());
});
