// The probes3d fixture: its committed files are its script's, the engine reads them without a word, and the metal shows
// which probe it takes: what a ball mirrors is what stands around the probe's place, followed by ray from there. Which
// probe a point takes is the engine's own rule (render/probeBoxes.ts `blendProbes`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RGBE_ReadHeader, RGBE_ReadPixels } from "@babylonjs/core/Misc/HighDynamicRange/hdr.js";
import { FIXTURE_DIR, TIER, differences, files, layoutProblems } from "./probes3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, engine, engineProblems, mean, mirrored, pixels, radiance, readScene, scale, sub, trace } from "./lighting.mjs";

const { blendProbes } = await (await engine())("engine/render/probeBoxes.ts");
const scene = readScene(files());
const probes = scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.ReflectionProbe")).map((n, id) => {
  const [t, d] = ["engine.Transform", "engine.ReflectionProbe"].map((type) => n.components.find((c) => c.type === type).data);
  const [xyz, size] = [t.position, d.size].map(([x, y, z]) => ({ x, y, z }));
  return { id, name: n.name, position: t.position, center: xyz, size, extent: d.size, blendDistance: d.blendDistance, boxProjection: d.boxProjection };
});
const [red, blue] = probes;
const taken = ([x, y, z]) => blendProbes({ x, y, z }, probes);
const object = (name) => scene.objects.find((o) => o.name === name);

/** What `probe` holds for a reflection leaving `from` along `way`: read as it is, or corrected to its box. */
function held(probe, from, way, box = probe.boxProjection) {
  let d = way;
  if (box) {
    const reach = Math.min(...way.map((w, i) => (Math.abs(w) < 1e-9 ? Infinity : (probe.position[i] + (Math.sign(w) * probe.extent[i]) / 2 - from[i]) / w)));
    d = sub(add(from, scale(way, reach)), probe.position);
  }
  const hit = trace(scene.objects, probe.position, d);
  return hit ? radiance(scene, hit) : [0, 0, 0];
}
const on = (station, name) => pixels(scene, station, 8).filter((p) => p.hit?.object.name === name).map((p) => ({ ...p, way: mirrored(p.ray, p.hit.normal) }));
const average = (list) => [0, 1, 2].map((c) => mean(list.map((v) => v[c])));

test("probes3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("probes3d: the boxes overlap, and a ball lies in each, between them and outside both", () => {
  assert.deepEqual([FIXTURES.probes3d.tier, TIER.reflectionProbes, red.boxProjection, blue.boxProjection], [TIER.name, "low", false, true]);
  for (const [ball, primary, weight] of [["red-ball", red, 1], ["blue-ball", blue, 1], ["rough-ball", blue, 1]]) {
    const t = taken(object(ball).position);
    assert.deepEqual([t.primary.name, t.weight], [primary.name, weight], ball);
  }
  const middle = taken(object("middle-ball").position);
  assert.deepEqual([middle.primary.name, middle.secondary?.name], ["blue-probe", "red-probe"]);
  assert.ok(middle.weight > 0.2 && middle.weight < 0.8, `the middle ball takes ${middle.weight} of the blue probe`);
  assert.equal(taken(object("outside-ball").position), null);
  for (const p of probes) assert.ok(!scene.objects.some((o) => o.position.every((c, i) => Math.abs(c - p.position[i]) < o.scale[i] / 2)), `${p.name} stands inside something`);
});

test("probes3d: the Environment is black but at full intensity, which Babylon multiplies a probe's picture by", () => {
  const { map, intensity, skybox } = scene.nodes.find((n) => n.name === "environment").components.find((c) => c.type === "engine.Environment").data;
  assert.deepEqual([intensity, skybox], [1, false]);
  const bytes = new Uint8Array(files().get(map.replace("asset:", "")));
  assert.ok(RGBE_ReadPixels(bytes, RGBE_ReadHeader(bytes)).every((v) => v === 0));
});

test("probes3d: the ball in the red room mirrors red and orange, the one in the blue room blue and cyan", () => {
  for (const s of STATIONS) {
    const [r, b] = [["red-ball", red], ["blue-ball", blue]].map(([name, p]) => average(on(s, name).map((x) => held(p, x.hit.point, x.way))));
    assert.ok(r[0] > 1.5 * r[2] && r[0] > 0.03, `${s.name}: the red ball shows ${r}`);
    assert.ok(b[2] > 1.5 * b[0] && b[2] > 0.03, `${s.name}: the blue ball shows ${b}`);
  }
});

test("probes3d: the wrong probe on the middle ball, and no correction to the box on the blue one, are other pictures", () => {
  const apart = (list, a, b) => list.filter((p) => a(p).some((v, c) => Math.abs(v - b(p)[c]) > 0.03)).length / list.length;
  for (const s of STATIONS) {
    const middle = on(s, "middle-ball"), inBlue = on(s, "blue-ball");
    assert.ok(apart(middle, (p) => held(red, p.hit.point, p.way), (p) => held(blue, p.hit.point, p.way)) > 0.4, `${s.name}: the two probes on the middle ball`);
    const share = apart(inBlue, (p) => held(blue, p.hit.point, p.way, true), (p) => held(blue, p.hit.point, p.way, false));
    assert.ok(share > 0.15, `${s.name}: the box correction changes ${share} of the blue ball`);
  }
});

test("probes3d: along the bar a probe chosen by pixel differs from one chosen for the mesh, which is ruling R164's difference", () => {
  const bar = on(STATIONS[0], "bar").map((p) => taken(p.hit.point)), whole = taken(object("bar").position);
  const own = new Set(bar.map((t) => (t.weight < 1 ? "both" : t.primary.name)));
  assert.deepEqual([...own].sort(), ["blue-probe", "both", "red-probe"]);
  assert.ok(bar.filter((t) => t.primary !== whole.primary || Math.abs(t.weight - whole.weight) > 0.1).length > bar.length / 3);
});
