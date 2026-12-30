// The lights3d fixture: its committed files are its script's, the engine reads them without a word, every light is one
// both renderers cluster, and its picture shows what it is for: worked out a pixel at a time from the committed scene
// with the engine's falloff (fixtures/lighting.mjs), in linear light before the exposure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HARNESS_TIER_VALUES } from "../project.mjs";
import { FIXTURE_DIR, differences, files, layoutProblems } from "./lights3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, dot, engineProblems, falloff, irradiance, length, luminance, mean, pixels, radiance, readScene, sub, view } from "./lighting.mjs";

const scene = readScene(files());
/** Every 16th pixel of each station with a surface in it: its lights by what each gives it, brightest first. */
const seen = STATIONS.map((s) => ({ station: s, pixels: pixels(scene, s, 16).filter((p) => p.hit).map((p) => ({ ...p, given: scene.lights.map((l) => ({ light: l, value: luminance(irradiance(l, p.hit)) })).filter((g) => g.value > 0), out: radiance(scene, p.hit) })) }));
const total = (p) => p.given.reduce((s, g) => s + g.value, 0);
const share = (p, group) => p.given.filter((g) => g.light.name.startsWith(group)).reduce((s, g) => s + g.value, 0) / Math.max(1e-9, total(p));

test("lights3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("lights3d: 200 lights, all of them clustered on both sides: points and spots with no shadow, cookie, profile, layers or contact shadow", () => {
  assert.equal(scene.lights.length, 200);
  for (const l of scene.lights) assert.ok(["point", "spot"].includes(l.type) && !l.castShadows && !l.cookie && !l.iesProfile && !l.contactShadows && l.cullingMask === -1, l.name);
  assert.ok(scene.lights.filter((l) => l.type === "spot").length >= 40);
  assert.equal(HARNESS_TIER_VALUES.manyLights, "off");
  assert.deepEqual([FIXTURES.lights3d.sets, FIXTURES.lights3d.tier], [["colour"], undefined]);
});

test("lights3d: many pixels are lit by more than 8 lights, each of which matters, and the picture is neither black nor white", () => {
  for (const { station, pixels: list } of seen) {
    // A light matters where taking it away changes the pixel by a hundredth.
    const many = list.filter((p) => p.given.filter((g) => g.value >= 0.01 * total(p)).length > 8);
    assert.ok(many.length > list.length * 0.1, `${station.name}: ${many.length} of ${list.length} pixels`);
    const eight = list.map((p) => p.given.map((g) => g.value).sort((a, b) => b - a)).filter((v) => v.slice(8).reduce((s, x) => s + x, 0) > 0.05 * v.reduce((s, x) => s + x, 0));
    assert.ok(eight.length > list.length * 0.05, `${station.name}: ${eight.length} pixels lose over 5% to the brightest 8 alone`);
    const light = list.map((p) => luminance(p.out)).sort((a, b) => a - b), at = (q) => light[Math.floor(q * (light.length - 1))];
    assert.ok(at(0.5) > 0.03 && at(0.5) < 0.6, `${station.name}: the median is ${at(0.5)}`);
    assert.ok(light.filter((v) => v > 1).length < list.length * 0.05, `${station.name}: ${light.filter((v) => v > 1).length} pixels over 1`);
  }
});

test("lights3d: the lights behind the camera and the endless ones light the frame; the ones out of reach touch nothing", () => {
  for (const { station, pixels: list } of seen) {
    const v = view(station);
    for (const l of scene.lights.filter((x) => /^(behind|out)/.test(x.name))) assert.ok(dot(sub(l.position, v.eye), v.forward) < 0, `${station.name}: ${l.name} is not behind the camera`);
    for (const group of ["behind", "endless"]) assert.ok(list.filter((p) => share(p, group) > 0.25).length > 50, `${station.name}: ${group} gives a quarter of ${list.filter((p) => share(p, group) > 0.25).length} pixels`);
    assert.ok(list.every((p) => share(p, "out") === 0), station.name);
  }
  // Range 0 read as "reaches nothing", or as the default 10 m, would take its light from pixels further off than that.
  const endless = scene.lights.filter((l) => l.name.startsWith("endless"));
  assert.ok(endless.every((l) => l.range === 0));
  assert.ok(seen[0].pixels.filter((p) => endless.some((l) => length(sub(l.position, p.hit.point)) > 10 && luminance(irradiance(l, p.hit)) > 0) && share(p, "endless") > 0.03).length > 50);
});

test("lights3d: the spots draw edges, hard and soft, and lights stand at every depth from 2 m to the wall", () => {
  const cones = scene.lights.filter((l) => l.type === "spot");
  assert.ok(cones.some((l) => l.spotSoftness < 0.05) && cones.some((l) => l.spotSoftness > 0.8));
  for (const l of cones.slice(0, 3)) assert.ok(falloff(l, [l.position[0] + l.direction[0] * 4, 0, l.position[2] + l.direction[2] * 4]) > 0 && falloff(l, [l.position[0] + 3, 0, l.position[2]]) === 0, l.name);
  assert.ok(seen[0].pixels.filter((p) => share(p, "cone") > 0.5).length > 200);
  const v = view(STATIONS[0]), depths = scene.lights.map((l) => dot(sub(l.position, v.eye), v.forward)).filter((d) => d > 0);
  for (const [from, to] of [[1.5, 3], [3, 6], [6, 12], [12, 26]]) assert.ok(depths.filter((d) => d >= from && d < to).length >= 8, `${from} to ${to} m`);
  // Colours: the strongest channel is each of the three somewhere, by half again over the weakest.
  for (const c of [0, 1, 2]) assert.ok(seen[0].pixels.filter((p) => p.out[c] === Math.max(...p.out) && p.out[c] > 1.5 * Math.min(...p.out)).length > 50, `channel ${c}`);
  assert.ok(mean(seen[0].pixels.map((p) => p.given.length)) > 8);
});
