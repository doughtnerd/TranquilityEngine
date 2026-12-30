// What the lighting fixtures' proofs stand on (fixtures/lighting.mjs): the falloff and the cone against the engine's own
// light kernel run in JavaScript, the rays against shapes worked out by hand, pixels against the view they came from,
// and the engine's reading of a scene, which must refuse a field no component has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATIONS, add, aimAt, albedo, cameraNode, dot, engine, engineProblems, falloff, filesOf, inShadow, irradiance, length, lightNode, meshNode, outOfFrame, pixelOf, pixelRay, pixels, projectFile, radiance, random, readScene, rotate, scale, sees, sub, tier, toLinear, trace, turn, unit, view } from "./lighting.mjs";
import { transform, writeFiles } from "./clusters3d.mjs";

const near = (a, b, tolerance = 1e-6, message = "") => assert.ok(Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b)), `${message} ${a} is not ${b}`);
const nearly = (a, b, tolerance = 1e-6) => a.forEach((v, i) => near(v, b[i], tolerance, `[${i}]`));
const box = (o) => ({ axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: [1, 1, 1], position: [0, 0, 0], ...o });

test("lighting: the falloff, the cone and the angle are the engine's light kernel's (LIGHT_EVAL's own JavaScript)", async () => {
  const src = await engine();
  const terms = (await src("engine/render/manyLights/lightEval.ts")).LIGHT_EVAL.js().fn("mlPunctualTerms");
  const next = random(7);
  let lit = 0;
  for (let i = 0; i < 400; i++) {
    const at = () => [next() * 4 - 2, next() * 4 - 2, next() * 4 - 2];
    const light = { type: i % 2 ? "spot" : "point", position: at(), range: i % 5 ? 2 + next() * 4 : 0, spotAngle: 20 + next() * 120, spotSoftness: next(), intensity: 1, linear: [1, 1, 1] };
    const hit = { point: at(), normal: unit(at()) };
    light.direction = unit(add(sub(hit.point, light.position), scale(at(), 0.4)));
    // The numbers the engine hands its kernel: 1 / range², and the cone's scale and offset (none: 0 and 1).
    const half = (light.spotAngle * Math.PI) / 360, inner = Math.cos(half * (1 - light.spotSoftness)), k = 1 / Math.max(0.001, inner - Math.cos(half));
    const cone = light.type === "spot" ? [k, -Math.cos(half) * k] : [0, 1];
    const out = terms(hit.point, hit.normal, hit.normal, 0.5, light.position, light.range ? 1 / light.range ** 2 : 0, light.direction, ...cone, -1);
    near(falloff(light, hit.point), out[3], 1e-4, `light ${i}`);
    const cosine = dot(hit.normal, unit(sub(light.position, hit.point)));
    if (cosine > 0.001) near(irradiance(light, hit)[0] / Math.PI, out[0], 1e-4, `light ${i} on its surface`), (lit += out[0] > 0);
  }
  assert.ok(lit > 60, `${lit} of them lit something`);
});

test("lighting: rays meet the built-in shapes where they stand", () => {
  const cube = box({ name: "cube", shape: "cube", position: [0, 0, 5], scale: [2, 2, 2] });
  const ball = box({ name: "ball", shape: "sphere", position: [3, 0, 5], scale: [2, 2, 2] });
  const floor = box({ name: "floor", shape: "plane", position: [0, -1, 0] });
  const card = box({ name: "card", shape: "quad", position: [0, 0, 2], scale: [1, 3, 1] });
  const all = [cube, ball, floor];
  assert.equal(trace(all, [0, 0, 0], [0, 0, 1]).distance, 4);
  assert.deepEqual(trace(all, [0, 0, 0], [0, 0, 1]).normal, [0, 0, -1]);
  assert.equal(trace(all, [3, 0, 0], [0, 0, 1]).distance, 4);
  nearly(trace(all, [0, 0, 0], [0, -1, 0]).uv, [0.5, 0.5]);
  assert.equal(trace(all, [0, 0, 0], [0, 1, 0]), null);
  assert.equal(trace(all, [6, 0, 0], [0, -1, 0]), null, "a plane is 10 m wide");
  assert.equal(trace([...all, card], [0, 1.2, 0], [0, 0, 1]).object.name, "card");
  assert.equal(trace([...all, card], [0, 0, 0], [0, 0, 1], { from: 2.5 }).object.name, "cube");
  assert.equal(trace(all, [0, 0, 0], [0, 0, 1], { to: 3 }), null);
  assert.equal(trace([cube], [0, 0, 5], [0, 0, 1]).distance, 1, "from inside");
  const turned = box({ name: "turned", shape: "cube", axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => turn(a, 45, 0)), position: [0, 0, 5] });
  near(trace([turned], [0, 0, 0], [0, 0, 1]).distance, 5 - Math.SQRT1_2);
});

test("lighting: a scene is read from its files: turned nodes, colours in linear light, its shadows", () => {
  const files = filesOf({
    project: projectFile("test"),
    nodes: [cameraNode(), meshNode({ name: "floor", mesh: "plane", material: "grey" }), meshNode({ name: "block", mesh: "cube", material: "grey", position: [0, 1, 0], casts: true }), lightNode("sun", { type: "directional", color: [1, 0.5, 0, 1], intensity: 2, castShadows: true }, { towards: [0, -1, 0] }), lightNode("lamp", { type: "point", color: [1, 1, 1, 1], range: 3 }, { position: [2, 1, 0] })],
    materials: { grey: { color: "#808080" } },
  });
  const scene = readScene(files);
  assert.deepEqual(scene.lights.map((l) => l.name), ["sun", "lamp"]);
  nearly(scene.lights[0].direction, [0, -1, 0]);
  nearly(rotate(transform([0, 0, 0], [30, 20]).data.rotation, [0, 0, 1]), turn([0, 0, 1], 30, 20));
  nearly(scene.lights[0].linear, [1, toLinear(0.5), 0]);
  const hit = (p) => trace(scene.objects, p, [0, -1, 0]);
  assert.ok(inShadow(scene, scene.lights[0], hit([0, 0.4, 0])) && !inShadow(scene, scene.lights[0], hit([2, 1, 0])));
  const [open, dark] = [hit([2, 0.5, 0]), hit([0, 0.4, 0])].map((h) => radiance(scene, h, { lights: [scene.lights[0]], shadows: true }));
  near(open[0], (2 * albedo(hit([2, 0.5, 0]))[0]) / Math.PI);
  assert.deepEqual(dark, [0, 0, 0]);
});

test("lighting: a pixel's ray goes where the view shows its point, and a hidden point is not seen", () => {
  for (const s of STATIONS) {
    const v = view(s);
    for (const [x, y] of [[0, 0], [640, 360], [1279, 719], [200, 500]]) nearly(pixelOf(v, add(v.eye, scale(pixelRay(v, x, y), 7))), [x + 0.5, y + 0.5], 1e-6);
    assert.equal(pixelOf(v, sub(v.eye, v.forward)), null);
  }
  const wall = box({ name: "wall", shape: "cube", position: [0, 1, 0], scale: [3, 3, 0.2] }), ball = box({ name: "ball", shape: "sphere", position: [0, 1, 3] });
  const v = view(STATIONS[0]);
  assert.ok(sees([wall], v, [0, 1, -0.1]) && !sees([wall], v, [0, 1, 3]));
  assert.ok(outOfFrame({ objects: [wall, ball] }, ["ball"]).some((p) => /ball is hidden by wall/.test(p)));
  assert.deepEqual(outOfFrame({ objects: [ball] }, ["ball"]), []);
  assert.ok(pixels({ objects: [wall] }, STATIONS[0], 40).some((p) => p.hit?.object === wall));
  assert.ok(length(pixelRay(v, 3, 4)) - 1 < 1e-9);
});

test("lighting: the engine reads a good scene without a word, and says what is wrong with a bad one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "myco-lighting-"));
  try {
    const nodes = (data) => [cameraNode(), lightNode("lamp", data, { position: [0, 1, 0] }), meshNode({ name: "block", mesh: "cube", material: "grey" })];
    const write = (data, own, more = {}) => writeFiles(filesOf({ project: projectFile("test", own), nodes: nodes(data), materials: { grey: { color: "#808080", ...more } } }), dir);
    write({ type: "point", range: 3 }, tier("Own", { shadows: "medium" }));
    let seen = 0;
    assert.deepEqual(await engineProblems(dir, (world) => void (seen = world.activeScene.children.length)), []);
    assert.equal(seen, 3);
    write({ type: "bulb", radius: 3 }, tier("Own", { shadows: "huge" }), { metallic: 1 });
    const problems = (await engineProblems(dir)).join("\n");
    assert.match(problems, /no field "radius"/);
    assert.match(problems, /not one of its choices: "bulb"/);
    assert.match(problems, /huge|shadows/);
    assert.match(problems, /a material has no "metallic"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
