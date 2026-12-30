// The decals3d fixture: its committed files are its script's, the engine reads them without a word, and each decal is on
// screen and changes what it is for: the boxes are met by every 4th pixel's surface point, through the committed scene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, differences, files, images, layoutProblems } from "./decals3d.mjs";
import { STATIONS, add, albedo, dot, engineProblems, length, luminance, mean, pixels, radiance, readScene, rotate, scale, sub, unit } from "./lighting.mjs";

const scene = readScene(files());
/** The projectors as the committed scene has them: the box's middle, its axes and its fields. */
const decals = scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.DecalProjector")).map((n) => {
  const [t, d] = ["engine.Transform", "engine.DecalProjector"].map((type) => n.components.find((c) => c.type === type).data);
  return { name: n.name, position: t.position, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => rotate(t.rotation ?? [0, 0, 0, 1], a)), ...d };
});
/** The decals a surface point takes, lowest first: inside the box, on a mesh that receives, turned less than the angle fade's end. */
const taken = (hit) => decals.filter((d) => {
  const o = sub(hit.point, d.position);
  return hit.object.data.receiveDecals !== false && d.axes.every((a, i) => Math.abs(dot(o, a)) <= d.size[i] / 2) && -dot(hit.normal, d.axes[2]) > Math.cos(Math.PI / 3);
}).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const seen = STATIONS.map((station) => ({ station, pixels: pixels(scene, station, 4).filter((p) => p.hit).map((p) => ({ ...p, decals: taken(p.hit).map((d) => d.name) })) }));
const under = (list, name) => list.filter((p) => p.decals.includes(name));

test("decals3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("decals3d: every kind of decal the task names is on screen at both stations", () => {
  assert.deepEqual(decals.map((d) => [d.name, d.blend]), [["gloss-decal", "alpha"], ["alpha-decal", "alpha"], ["multiply-decal", "multiply"], ["normal-decal", "alpha"], ["under-decal", "alpha"], ["over-decal", "alpha"], ["stripe-decal", "alpha"]]);
  const normal = decals.find((d) => d.name === "normal-decal");
  assert.deepEqual([normal.affectsAlbedo, normal.affectsNormal ?? true, normal.affectsMask, !!normal.normalMap], [false, true, false, true]);
  for (const { station, pixels: list } of seen) for (const d of decals) assert.ok(under(list, d.name).length >= 150, `${station.name}: ${d.name} covers ${under(list, d.name).length} sampled pixels`);
});

test("decals3d: every decal lies on a surface that is lit, so what it changes shows", () => {
  for (const { station, pixels: list } of seen) for (const d of decals) {
    const light = mean(under(list, d.name).map((p) => luminance(radiance(scene, p.hit)) / luminance(albedo(p.hit))));
    assert.ok(light > 0.08, `${station.name}: ${d.name} is lit by ${light}`);
  }
});

test("decals3d: the gloss decal lies where the lamp's highlight falls", () => {
  const lamp = scene.lights.find((l) => l.name === "lamp"), a2 = (r) => r ** 4;
  const lobe = (nh, r) => a2(r) / (Math.PI * (nh * nh * (a2(r) - 1) + 1) ** 2);
  for (const { station, pixels: list } of seen) {
    const best = Math.max(...under(list, "gloss-decal").map((p) => dot(p.hit.normal, unit(add(unit(sub(lamp.position, p.hit.point)), scale(p.ray, -1))))));
    // The microfacet lobe at the best pixel: gloss 0.2 against the floor's 0.85.
    assert.ok(lobe(best, 0.2) > 20 * lobe(best, 0.85), `${station.name}: N.H ${best}`);
  }
});

test("decals3d: the stacked decals overlap, and the order changes what shows there", () => {
  const [low, high] = ["under-decal", "over-decal"].map((n) => decals.find((d) => d.name === n));
  for (const { station, pixels: list } of seen) {
    const both = list.filter((p) => p.decals.includes(low.name) && p.decals.includes(high.name));
    assert.ok(both.length >= 40, `${station.name}: ${both.length} pixels under both`);
    assert.deepEqual(both[0].decals, [low.name, high.name]);
  }
  const mix = (a, b) => high.color.slice(0, 3).map((_, i) => b.color[i] * b.opacity + a.color[i] * a.opacity * (1 - b.opacity));
  assert.ok(length(sub(mix(low, high), mix(high, low))) > 0.4);
});

test("decals3d: the stripe is on the floor and on one block; the other lies in its box and takes none of it", () => {
  const stripe = decals.find((d) => d.name === "stripe-decal");
  const inside = (p) => stripe.axes.every((a, i) => Math.abs(dot(sub(p.hit.point, stripe.position), a)) <= stripe.size[i] / 2);
  for (const { station, pixels: list } of seen) {
    const on = (name) => under(list, "stripe-decal").filter((p) => p.hit.object.name === name).length;
    assert.ok(on("floor") >= 40 && on("receiver") >= 20, `${station.name}: ${on("floor")} on the floor, ${on("receiver")} on the block`);
    assert.equal(on("refuser"), 0);
    assert.ok(list.filter((p) => p.hit.object.name === "refuser" && p.hit.normal[1] > 0.9 && inside(p)).length >= 20, `${station.name}: the refuser's top lies in the box`);
    // A side stands along the projection, at 90 degrees to it: the angle fade's end, so no stripe runs down it.
    assert.ok(list.some((p) => p.hit.object.name === "receiver" && p.hit.normal[1] < 0.1 && inside(p) && !p.decals.length), `${station.name}: a side in the box`);
  }
});

test("decals3d: the normal map's slope turns the wall toward the sun or away by a third or more; the mark's alpha is soft at its edge", () => {
  const { rgba, width } = images.ridges, sun = scene.lights.find((l) => l.name === "sun");
  const normals = [0, 14].map((x) => unit([0, 1, 2].map((c) => rgba[(width * 8 + x) * 4 + c] / 127.5 - 1)));
  // The wall faces -Z; its tangent is the world's X, either way round.
  for (const side of [1, -1]) {
    const lit = normals.map((n) => Math.max(0, -dot([n[0] * side, n[1], -n[2]], sun.direction)));
    assert.ok(Math.abs(lit[0] - lit[1]) > lit[1] / 3, `side ${side}: ${lit}`);
  }
  const alpha = new Set(Array.from({ length: 64 }, (_, x) => images.mark.rgba[(32 * 64 + x) * 4 + 3]));
  assert.ok(alpha.has(255) && [...alpha].some((a) => a > 20 && a < 235));
});
