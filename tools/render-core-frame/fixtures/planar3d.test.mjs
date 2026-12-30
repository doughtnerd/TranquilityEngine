// The planar3d fixture: its committed files are its script's, the engine reads them without a word, and its mirrors
// show each case: every 4th pixel on a mirror is followed to what it reflects, through the committed scene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, TIER, UNMIRRORED, differences, files, layoutProblems } from "./planar3d.mjs";
import { FIXTURES } from "./index.mjs";
import { CAMERA, STATIONS, add, dot, engineProblems, length, luminance, mirrored, pixelOf, pixels, radiance, readScene, rotate, scale, sub, trace, unit, view } from "./lighting.mjs";

const scene = readScene(files());
/** The probes as the committed scene has them: the mirror's middle, its axes (it faces +Z) and its fields. */
const probes = Object.fromEntries(scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.PlanarReflectionProbe")).map((n) => {
  const [t, d] = ["engine.Transform", "engine.PlanarReflectionProbe"].map((type) => n.components.find((c) => c.type === type).data);
  return [n.name, { ...d, position: t.position, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => rotate(t.rotation, a)) }];
}));
const inside = (probe, p) => { const d = probe.axes.map((a) => dot(sub(p, probe.position), a)); return Math.abs(d[0]) <= probe.size[0] / 2 + 1e-6 && Math.abs(d[1]) <= probe.size[1] / 2 + 1e-6 && Math.abs(d[2]) <= probe.influenceDepth; };
const drawn = (probe) => scene.objects.filter((o) => probe.cullingMask === undefined || probe.cullingMask & (1 << o.layer));
/** The pixels of a station on `surface`, each with what the probe's view shows there (`all`: with every layer in it). */
const reflected = (station, surface, probe, all = false) => pixels(scene, station, 4).filter((p) => p.hit?.object.name === surface && inside(probe, p.hit.point) && dot(p.hit.normal, probe.axes[2]) > 0.99)
  .map((p) => ({ ...p, seen: trace(all ? scene.objects : drawn(probe), add(p.hit.point, scale(p.hit.normal, 0.03)), mirrored(p.ray, p.hit.normal)) }));
const count = (list, name) => list.filter((p) => p.seen?.object.name === name).length;

test("planar3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("planar3d: two mirrors that face the camera, on a tier that draws both; the Environment that scales them is at 1", () => {
  assert.deepEqual([FIXTURES.planar3d.tier, TIER.planarReflections], [TIER.name, 2]);
  assert.ok(probes["floor-probe"].axes[2][1] > 0.999 && probes["wall-probe"].axes[2][2] < -0.999);
  for (const p of Object.values(probes)) assert.ok(dot(sub(CAMERA.position, p.position), p.axes[2]) > 1);
  const env = scene.nodes.find((n) => n.name === "environment").components.at(-1).data;
  assert.ok(env.intensity === 1 && env.map);
  for (const [surface, probe] of [["mirror-floor", "floor-probe"], ["satin-patch", "floor-probe"], ["wall-mirror", "wall-probe"]]) {
    assert.ok(scene.objects.find((o) => o.name === surface).material.roughness < (probes[probe].maxRoughness ?? 0.5), surface);
  }
});

test("planar3d: the floor shows the box from its foot up, the ball, the post and the wall, and all are lit", () => {
  for (const s of STATIONS) {
    const list = reflected(s, "mirror-floor", probes["floor-probe"]);
    for (const name of ["standing-box", "floating-ball", "tall-post", "wall"]) assert.ok(count(list, name) >= 60, `${s.name}: ${name} on ${count(list, name)} sampled pixels`);
    const box = list.filter((p) => p.seen?.object.name === "standing-box");
    assert.ok(Math.min(...box.map((p) => p.seen.point[1])) < 0.12, `${s.name}: the seam at the box's foot`);
    const light = list.filter((p) => p.seen).map((p) => luminance(radiance(scene, p.seen)));
    assert.ok(light.filter((v) => v > 0.03).length > light.length * 0.6, `${s.name}: most of what it shows is lit`);
  }
});

test("planar3d: the ball on the other layer is seen itself and is not in the floor, where it would be", () => {
  assert.equal(scene.objects.find((o) => o.name === "unmirrored-ball").layer, UNMIRRORED);
  for (const s of STATIONS) {
    assert.ok(count(reflected(s, "mirror-floor", probes["floor-probe"], true), "unmirrored-ball") >= 60, `${s.name}: it stands where the floor would show it`);
    assert.equal(count(reflected(s, "mirror-floor", probes["floor-probe"]), "unmirrored-ball"), 0);
  }
});

test("planar3d: the block under the floor is out of the camera's view, and between the mirrored eye and the mirror", () => {
  const buried = scene.objects.find((o) => o.name === "buried"), eye = [CAMERA.position[0], -CAMERA.position[1], CAMERA.position[2]];
  for (const s of STATIONS) {
    assert.equal(pixels(scene, s, 4).filter((p) => p.hit?.object === buried).length, 0, `${s.name}: seen by the camera`);
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => add(buried.position, [x, y, z].map((k, i) => (k * buried.scale[i]) / 2)))));
    assert.ok(corners.every((c) => !pixelOf(view(s), c)), `${s.name}: a corner in the frame`);
    const hidden = reflected(s, "mirror-floor", probes["floor-probe"]).filter((p) => { const d = sub(p.hit.point, eye); return trace([buried], eye, unit(d), { to: length(d) }); });
    assert.ok(hidden.length >= 60, `${s.name}: without the clip it would cover ${hidden.length} sampled pixels of the mirror`);
  }
});

test("planar3d: the wall mirror shows the room behind the camera's side of it, the satin patch the post", () => {
  for (const s of STATIONS) {
    const wall = reflected(s, "wall-mirror", probes["wall-probe"]);
    assert.ok(wall.length >= 200 && count(wall, "floating-ball") >= 40, `${s.name}: ${wall.length} pixels, ${count(wall, "floating-ball")} of the ball`);
    const patch = reflected(s, "satin-patch", probes["floor-probe"]);
    assert.ok(patch.length >= 100 && new Set(patch.map((p) => p.seen?.object.name)).size >= 2, `${s.name}: ${patch.length} pixels of the patch`);
  }
});
