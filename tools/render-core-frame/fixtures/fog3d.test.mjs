// The fog3d fixture: its committed files are its script's, the engine reads them without a word, its script turns on one
// kind of fog at each station, and each kind shows: the fog on every 8th pixel is worked out from the committed scene by
// the formulas of render/babylon/fog.ts and heightFog.ts, with the engine's own shape of a volume and of an indoor zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCKS, EYE, FIXTURE_DIR, ROWS, VIEWS, differences, files, layoutProblems } from "./fog3d.mjs";
import { FIXTURES } from "./index.mjs";
import { parseStations } from "../stations.mjs";
import { add, clamp01, dot, engine, engineProblems, length, mean, pixels, radiance, readScene, rotate, scale, sub, toLinear } from "./lighting.mjs";

const src = await engine();
const { fogVolumeShape } = await src("engine/render/fogVolumes.ts");
const { indoorFogShare, indoorFogWeight } = await src("engine/render/indoorFog.ts");
const scene = readScene(files());
/** A fog node: its component's data and its world matrix, column by column. */
const part = (name, type) => {
  const n = scene.nodes.find((x) => x.name === name), t = n.components.find((c) => c.type === "engine.Transform").data;
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a, i) => scale(rotate(t.rotation ?? [0, 0, 0, 1], a), (t.scale ?? [1, 1, 1])[i]));
  return { data: n.components.find((c) => c.type === type).data, matrix: [...axes.flatMap((a) => [...a, 0]), ...(t.position ?? [0, 0, 0]), 1] };
};
const eye = EYE.position;
const [linear, exponential, height] = ["linear", "exponential", "height"].map((k) => part(`fog-${k}`, "engine.Fog").data);
const volumes = ["volume-round", "volume-flat"].map((name) => {
  const { data, matrix } = part(name, "engine.FogVolume"), rows = [];
  assert.ok(fogVolumeShape(matrix, 0, data.radius, rows, 0), name);
  return { name, data, unit: (p) => [0, 1, 2].map((i) => dot(rows.slice(i * 4, i * 4 + 3), p) + rows[i * 4 + 3]) };
});
const zone = part("indoor", "engine.IndoorFog");
const share = indoorFogShare(indoorFogWeight(zone.matrix, 0, ...zone.data.size, zone.data.blendDistance, ...eye), zone.data.factor);

/** The share of a point's own light that each fog lets through, and what the volumes alone do. */
const through = {
  linear: (p) => clamp01((linear.far - length(sub(p, eye))) / (linear.far - linear.near)),
  exponential: (p, k = 1) => Math.exp(-((length(sub(p, eye)) * exponential.density * k) ** 2)),
  indoor: (p) => through.exponential(p, share),
  heightAlone: (p) => {
    const f = height.heightFogFalloff, fd = f * (p[1] - eye[1]), at = height.heightFogDensity * Math.exp(-f * Math.max(0, eye[1] - height.heightFogBase));
    return Math.exp(-at * length(sub(p, eye)) * (Math.abs(fd) > 1e-4 ? (1 - Math.exp(-fd)) / fd : 1));
  },
  volume: (v, p) => {
    const d = sub(p, eye), steps = 200;
    let depth = 0;
    for (let i = 0; i < steps; i++) {
      const q = v.unit(add(eye, scale(d, (i + 0.5) / steps))), r2 = dot(q, q);
      if (r2 < 1) depth += (v.data.density * (1 - v.data.falloff * r2) * length(d)) / steps;
    }
    return Math.exp(-depth);
  },
  height: (p) => volumes.reduce((t, v) => t * through.volume(v, p), through.heightAlone(p)),
};
const seen = Object.fromEntries(VIEWS.map((s) => [s.row, pixels(scene, s, 8, EYE)]));
const of = (row, name) => seen[row].filter((p) => p.hit?.object.name === `${row}-${name}`);
const left = (row, name) => mean(of(row, name).map((p) => through[row](p.hit.point)));

test("fog3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("fog3d: its stations are the four rows, and at each the script leaves that row's fog alone on, in a World whose time stands still", async () => {
  const stations = parseStations(FIXTURES.fog3d.stations.join(","));
  assert.deepEqual(stations.map(({ name, yaw, pitch }) => ({ name, yaw, pitch })), VIEWS.map(({ name, yaw, pitch }) => ({ name, yaw, pitch })));
  const on = {};
  const problems = await engineProblems(FIXTURE_DIR, async (world, engineSource) => {
    const { Camera, Fog, FogVolume, GameObject, IndoorFog, Time } = await engineSource("myco.ts");
    const turned = GameObject.findObjectsOfType(Camera)[0].node.transform;
    Time.timeScale = 0;
    let yaw = 0;
    for (const s of [...VIEWS, VIEWS[0]]) {
      turned.rotateY(((s.yaw - yaw) * Math.PI) / 180, "parent"); // as the harness turns it (page.mjs `holdStation`)
      yaw = s.yaw;
      world.step(1 / 60);
      on[s.row] = [Fog, FogVolume, IndoorFog].flatMap((type) => GameObject.findObjectsOfType(type)).filter((c) => c.enabled).map((c) => c.node.name).sort();
    }
    Time.timeScale = 1;
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(on, { linear: ["fog-linear"], exponential: ["fog-exponential"], height: ["fog-height", "volume-flat", "volume-round"], indoor: ["fog-exponential", "indoor"] });
});

test("fog3d: linear and exponential fog take the blocks one by one, from nearly clear to nearly gone", () => {
  for (const row of ["linear", "exponential"]) {
    const list = BLOCKS.map((_, i) => left(row, `block-${i + 1}`));
    list.forEach((v, i) => assert.ok(!i || v < list[i - 1] - 0.03, `${row}: ${list}`));
    assert.ok(list[0] > 0.93 && list.at(-1) < 0.2, `${row}: ${list}`);
  }
  // The two are not each other's: the curves part by over 0.05 somewhere.
  assert.ok(BLOCKS.some((_, i) => Math.abs(left("linear", `block-${i + 1}`) - left("exponential", `block-${i + 1}`)) > 0.05));
  const { affectsSkybox, skyboxFog } = exponential;
  assert.ok(affectsSkybox && skyboxFog < 1 && !linear.affectsSkybox);
  for (const row of Object.keys(ROWS)) assert.ok(seen[row].filter((p) => !p.hit).length > 1000, `${row}: background`);
});

test("fog3d: the indoor zone leaves a part of the same fog, and neither all of it nor its factor", () => {
  assert.ok(share > zone.data.factor + 0.1 && share < 0.5, `it leaves ${share}`);
  const [out, inside] = ["exponential", "indoor"].map((row) => left(row, "block-4"));
  assert.ok(inside > out + 0.4, `${inside} inside, ${out} outside`);
  assert.ok(left("indoor", "block-5") < 0.9, "and it still shows");
});

test("fog3d: height fog thins upward on the far blocks, and is lit by the sun, brighter toward it", () => {
  const block = of("height", "block-4").map((p) => ({ y: p.hit.point[1], t: through.heightAlone(p.hit.point) }));
  const [low, high] = [block.filter((p) => p.y < 1), block.filter((p) => p.y > 4)].map((l) => mean(l.map((p) => p.t)));
  assert.ok(high > low + 0.25, `${low} low, ${high} high`);
  const sun = scene.lights.find((l) => l.name === "sun"), g = height.anisotropy;
  assert.equal(height.colorMode, "lit");
  const glow = seen.height.map((p) => (((1 - g * g) / (1 + g * g + 2 * g * dot(p.ray, sun.direction)) ** 1.5) * sun.intensity) / (4 * Math.PI));
  assert.ok(Math.max(...glow) > 1.5 * Math.min(...glow) && Math.max(...glow) > 0.2, `${Math.min(...glow)} to ${Math.max(...glow)}`);
});

test("fog3d: each fog volume covers a good part of the frame, the round one thinning to its edge, the flat one even", () => {
  const [round, flat] = volumes.map((v) => seen.height.map((p) => 1 - through.volume(v, p.hit ? p.hit.point : add(eye, scale(p.ray, 200)))));
  for (const [name, list] of [["round", round], ["flat", flat]]) {
    assert.ok(list.filter((a) => a > 0.3).length >= 100, `${name}: thick on ${list.filter((a) => a > 0.3).length} sampled pixels`);
    assert.ok(list.filter((a) => a > 0.01 && a < 0.2).length >= 20, `${name}: thin on ${list.filter((a) => a > 0.01 && a < 0.2).length}`);
  }
  assert.ok(round.some((a, i) => a > 0.05 && flat[i] > 0.05), "somewhere one stands before the other");
});

test("fog3d: the pane fogs by its own place, not by what is behind it", () => {
  assert.match(scene.objects.find((o) => o.name === "linear-pane").material.color, /^#[0-9a-f]{8}$/);
  for (const row of ["linear", "exponential"]) {
    const pane = of(row, "pane"), without = { objects: scene.objects.filter((o) => !o.name.endsWith("-pane")) };
    const behind = pixels(without, VIEWS.find((s) => s.row === row), 8, EYE);
    const gap = mean(pane.map((p) => { const b = behind.find((x) => x.x === p.x && x.y === p.y); return through[row](p.hit.point) - (b.hit ? through[row](b.hit.point) : 0); }));
    assert.ok(pane.length >= 60 && gap > 0.1, `${row}: ${pane.length} pixels, ${gap} apart`);
  }
});

test("fog3d: the fog's colour is not the blocks' own, dark or white", () => {
  const colour = linear.color.slice(0, 3).map(toLinear);
  for (const name of ["block-2", "block-3"]) {
    const own = [0, 1, 2].map((c) => mean(of("linear", name).map((p) => radiance(scene, p.hit)[c])));
    assert.ok(Math.max(...own.map((v, c) => Math.abs(v - colour[c]))) > 0.1, `${name}: ${own} and ${colour}`);
  }
});
