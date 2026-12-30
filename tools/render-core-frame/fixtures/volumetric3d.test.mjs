// The volumetric3d fixture: its committed files are its script's, the engine reads them without a word, and the fog's own
// light shows shafts, a cone and a coloured cloud: single scattering is marched along every 16th pixel's ray through the
// committed scene, with volumetricFog.ts's terms (extinction, Henyey-Greenstein, the sun's shadow, a spot's falloff).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_DIR, SLATS, TIER, UNDER, differences, files, layoutProblems } from "./volumetric3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, dot, engineProblems, falloff, inShadow, length, luminance, pixels, readScene, scale, sub, toLight, toLinear } from "./lighting.mjs";

const scene = readScene(files());
const nodeOf = (name) => scene.nodes.find((n) => n.name === name).components;
const fog = nodeOf("fog").find((c) => c.type === "engine.Fog").data;
const [at, volume] = ["engine.Transform", "engine.FogVolume"].map((t) => nodeOf("volume").find((c) => c.type === t).data);
const tint = volume.color.slice(0, 3).map(toLinear);
const [sun, spot] = ["sun", "spot"].map((n) => scene.lights.find((l) => l.name === n));
const phase = (mu, g = fog.anisotropy) => (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * mu) ** 1.5);

/** The light the fog sends along a pixel's ray: the sun's, the sun's as if nothing cast, the spot's; and what it lets through, with and without the volume. */
function marched(p) {
  const far = Math.min(fog.volumetricDistance, p.hit?.distance ?? Infinity), steps = 48, step = far / steps;
  const out = { sun: [0, 0, 0], open: [0, 0, 0], spot: [0, 0, 0], through: 1, even: 1 };
  for (let i = 0; i < steps; i++) {
    const point = add(UNDER.position, scale(p.ray, (i + 0.5) * step)), r2 = (length(sub(point, at.position)) / volume.radius) ** 2;
    const cloud = r2 < 1 ? volume.density * (1 - volume.falloff * r2) : 0, sigma = fog.heightFogDensity + cloud;
    const kept = Math.exp(-sigma * step), add3 = (to, l, k) => { for (let c = 0; c < 3; c++) out[to][c] += ((out.through * (1 - kept)) / sigma) * k * l.linear[c] * l.intensity * (fog.heightFogDensity + cloud * tint[c]); };
    // The angle is between the light's way and the way to the eye.
    const bySun = phase(-dot(toLight(sun, point), scale(p.ray, -1)));
    add3("open", sun, bySun);
    if (!inShadow(scene, sun, { point, normal: [0, 0, 0] })) add3("sun", sun, bySun);
    add3("spot", spot, phase(-dot(toLight(spot, point), scale(p.ray, -1))) * falloff(spot, point));
    out.through *= kept;
    out.even *= Math.exp(-fog.heightFogDensity * step);
  }
  return out;
}
const seen = STATIONS.map((s) => ({ s, list: pixels(scene, s, 16, UNDER).map((p) => ({ ...p, ...marched(p) })) }));

test("volumetric3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("volumetric3d: a frame is the same whenever it is taken, on a tier with froxels and the sun's shadows", () => {
  assert.deepEqual([fog.volumetric, fog.temporal, fog.volumetricSampling, fog.noise, volume.noise, fog.ambient], [true, false, "stable", 0, 0, 0]);
  assert.deepEqual([FIXTURES.volumetric3d.tier, TIER.volumetricFog, TIER.shadows], [TIER.name, "medium", "medium"]);
  assert.ok(sun.castShadows && !spot.castShadows);
});

test("volumetric3d: the slats cut the sun's light in the fog into shafts, bright beside dark across the frame", () => {
  for (const { s, list } of seen) {
    const cut = list.filter((p) => luminance(p.sun) < 0.6 * luminance(p.open)).length;
    assert.ok(cut > list.length * 0.25, `${s.name}: shadow takes over 0.4 of the fog's light on ${cut} of ${list.length}`);
    // Along rows of pixels before the shafts: the turns from brighter to darker.
    const rows = Map.groupBy(list, (p) => p.y), most = Math.max(...[...rows.values()].map((row) => {
      const v = row.map((p) => luminance(p.sun));
      return v.filter((x, i) => i > 1 && i < v.length - 2 && x > v[i - 1] && x >= v[i + 1] && x > 1.12 * Math.min(v[i - 2], v[i + 2])).length;
    }));
    assert.ok(most >= 3, `${s.name}: ${most} shafts of ${SLATS.length} in the best row`);
    assert.ok(Math.max(...list.map((p) => luminance(p.sun))) > 0.1, `${s.name}: bright enough to see`);
  }
});

test("volumetric3d: the spot's cone stands out under the closed roof", () => {
  for (const { s, list } of seen) {
    const cone = list.filter((p) => luminance(p.spot) > 0.04 && luminance(p.spot) > luminance(p.sun));
    assert.ok(cone.length >= 40, `${s.name}: ${cone.length} sampled pixels`);
  }
});

test("volumetric3d: the volume hides what is behind it and is green", () => {
  assert.ok(volume.volumetricOnly);
  for (const { s, list } of seen) {
    const cloud = list.filter((p) => p.through < 0.5 * p.even);
    assert.ok(cloud.length >= 40, `${s.name}: ${cloud.length} sampled pixels`);
    const green = cloud.filter((p) => p.sun[1] > 1.3 * p.sun[0] && p.sun[1] > 0.05);
    assert.ok(green.length >= cloud.length / 2, `${s.name}: green on ${green.length} of ${cloud.length}`);
  }
});
