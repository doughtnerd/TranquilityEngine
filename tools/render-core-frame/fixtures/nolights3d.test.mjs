// The nolights3d fixture: its committed files are its script's, the engine reads them without a word, the World has no
// Light and no Environment, and each part of the default rig is seen: its sun, its ambient light and the studio room,
// whose radiance is the engine's own function (render/studioRoom.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FIXTURE_DIR, ROUGHNESS, differences, files, layoutProblems } from "./nolights3d.mjs";
import { STATIONS, add, albedo, dot, engine, engineProblems, luminance, pixels, readScene, scale, trace, unit } from "./lighting.mjs";

const scene = readScene(files());
const { studioRadiance } = await (await engine())("engine/render/studioRoom.ts");
/** The default rig as the engine states it (babylon/defaultRig.ts, a Babylon module: its numbers are read from its text). */
const RIG = (() => {
  const text = readFileSync(fileURLToPath(new URL("../../../src/engine/render/babylon/defaultRig.ts", import.meta.url)), "utf8");
  const n = (key) => Number(text.match(new RegExp(`\\b${key}: ([\\d.]+),`))[1]);
  return { ambient: n("ambient"), sun: n("sun"), studio: n("studio"), travels: unit(text.match(/DEFAULT_SUN[^=]*= new Vector3\(([^)]*)\)/)[1].split(",").map(Number)) };
})();
const seen = STATIONS.map((station) => ({ station, pixels: pixels(scene, station, 8).filter((p) => p.hit) }));
const mirror = (p) => add(p.ray, scale(p.hit.normal, -2 * dot(p.ray, p.hit.normal)));

test("nolights3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("nolights3d: the World has no Light and no Environment, so the default rig and the studio room light it", () => {
  const types = new Set(scene.nodes.flatMap((n) => n.components.map((c) => c.type)));
  assert.deepEqual([...types].sort(), ["engine.Camera", "engine.MeshRenderer", "engine.PostProcessing", "engine.Transform"]);
  assert.deepEqual([RIG.ambient, RIG.sun, RIG.studio], [0.35, 1, 0.4]);
});

test("nolights3d: the smoothest metal ball mirrors the studio room's lamps and its grey walls", () => {
  for (const { station, pixels: list } of seen) {
    const room = list.filter((p) => p.hit.object.name === `metal-r${ROUGHNESS[0] * 100}` && !trace(scene.objects, add(p.hit.point, scale(p.hit.normal, 1e-3)), mirror(p))).map((p) => RIG.studio * luminance(studioRadiance(...mirror(p))));
    assert.ok(room.filter((v) => v > 0.8).length >= 5, `${station.name}: ${room.filter((v) => v > 0.8).length} pixels of a lamp, the most ${Math.max(...room)}`);
    assert.ok(room.filter((v) => v < 0.2).length >= 5 && Math.max(...room) > 10 * Math.min(...room), `${station.name}: from ${Math.min(...room)}, the walls, to ${Math.max(...room)}`);
  }
});

test("nolights3d: the sun gives the painted things a bright side, and the ambient light keeps the other from black", () => {
  for (const { station, pixels: list } of seen) {
    const paint = list.filter((p) => /^(paint|block)/.test(p.hit.object.name)).map((p) => ({ sun: (RIG.sun * Math.max(0, -dot(p.hit.normal, RIG.travels)) * luminance(albedo(p.hit))) / Math.PI, albedo: luminance(albedo(p.hit)) }));
    const lit = paint.filter((p) => p.sun > 0.7 * (p.albedo / Math.PI)), dark = paint.filter((p) => p.sun === 0);
    assert.ok(lit.length > 100 && dark.length > 50, `${station.name}: ${lit.length} lit, ${dark.length} turned from the sun`);
  }
  // The block shows both at once: one side the sun reaches, one it does not.
  const sides = new Set(seen[0].pixels.filter((p) => p.hit.object.name === "block").map((p) => dot(p.hit.normal, RIG.travels) < 0));
  assert.equal(sides.size, 2);
});
