// The hairskineye3d fixture: its committed files are what fixtures/hairskineye3d.mjs makes; every object is in the frame
// at both stations and no two overlap; each of the three shaders is drawn with every map it has and with none; the
// models, read by the engine's own importer, are what the shaders need (cards facing the camera with tangents along the
// strands, an eyeball whose pupil is the UV centre); and the flow map says where the wavy strands run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadFixture } from "./clusters3d.mjs";
import { CARDS, EYEBALL, FIXTURE_DIR, WAVE, differences, images, layoutProblems, materials, objects, waveDirection } from "./hairskineye3d.mjs";

const size = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.name === ".myco" ? 0 : e.isDirectory() ? size(join(dir, e.name)) : statSync(join(dir, e.name)).size), 0);
const near = (a, b, within, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= within, `${what}: ${a} is not ${b}`));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);

test("hairskineye3d: the committed files are the script's (node tools/render-core-frame/fixtures/hairskineye3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
  assert.ok(size(FIXTURE_DIR) < 1024 * 1024, `${size(FIXTURE_DIR)} bytes`);
});

test("hairskineye3d: every object is in the frame at scene and yaw15, clear of the floor and of the others", () => {
  assert.deepEqual(layoutProblems(), []);
  const moved = objects().map((o, i) => (i === 0 ? { ...o, position: [-9, 1.85, 1] } : i === 4 ? { ...o, rotation: [120, 0] } : o));
  const problems = layoutProblems(moved);
  assert.ok(problems.some((p) => /scene: hair-flow leaves the frame/.test(p)));
  assert.ok(problems.some((p) => /eye-maps looks away/.test(p)));
});

test("hairskineye3d: each shader with every map of its own and with none; nothing else the core frame does not draw", async () => {
  const { scene, project, src } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  assert.deepEqual(components.filter((c) => c.type === "engine.Light").map((c) => [c.data.type, !!c.data.castShadows]), [["directional", true], ["ambient", false]]);
  const { MATERIAL_MAPS, parseMaterial } = await src("engine/scene/material.ts");
  const seen = {};
  for (const c of components.filter((x) => x.type === "engine.MeshRenderer" && x.node !== "floor")) {
    const path = c.data.material.replace(/^asset:/, "");
    const { settings, problems } = parseMaterial(project.assets.get(path), path);
    assert.deepEqual(problems, [], path);
    const maps = MATERIAL_MAPS.filter((m) => m.shader === settings.shader).map((m) => m.key);
    assert.ok(maps.length > 0, settings.shader);
    (seen[settings.shader] ??= []).push(maps.filter((m) => settings[m]).length / maps.length);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.sort()])), { hair: [0, 1], skin: [0, 1], eye: [0, 1] });
});

/** A model's one mesh as the engine's importer gives it, in rows. */
async function imported(path) {
  const { src, Assets } = await loadFixture(FIXTURE_DIR);
  const { parseModel } = await src("engine/models/parse.ts");
  const url = `data:application/octet-stream;base64,${readFileSync(join(FIXTURE_DIR, path)).toString("base64")}`;
  const model = await parseModel(path, url, Assets.importSettings(path), false, null, null, false, null, null);
  assert.equal(model.meshes.length, 1, path);
  const m = model.meshes[0], data = m.data ?? m;
  const rows = (a, n) => Array.from({ length: a.length / n }, (_, i) => Array.from(a.slice(i * n, i * n + n)));
  return { positions: rows(data.positions, 3), normals: rows(data.normals, 3), uvs: rows(data.uvs, 2), indices: rows(data.indices, 3), tangents: m.tangents ? rows(m.tangents, 4) : null };
}

/** The change of position with v over a triangle (dP/dv), from its corners. */
function alongV(g, [a, b, c]) {
  const e1 = sub(g.positions[b], g.positions[a]), e2 = sub(g.positions[c], g.positions[a]), t1 = sub(g.uvs[b], g.uvs[a]), t2 = sub(g.uvs[c], g.uvs[a]);
  const det = t1[0] * t2[1] - t2[0] * t1[1];
  return e1.map((_, i) => (e2[i] * t1[0] - e1[i] * t2[0]) / det);
}
const alongU = (g, [a, b, c]) => alongV({ positions: g.positions, uvs: g.uvs.map(([u, v]) => [v, u]) }, [a, b, c]);

test("hairskineye3d: the cards come through the importer facing the camera, their tangents down the strands, v by the tangent's sign", async () => {
  const g = await imported(CARDS.path);
  assert.equal(g.positions.length, CARDS.count * (CARDS.segments + 1) * 2);
  assert.ok(g.tangents, "the importer keeps the tangents");
  for (const t of g.indices) {
    const [n, tangent] = [g.normals[t[0]], g.tangents[t[0]]];
    assert.ok(n[2] < -0.5, `a card faces ${n}`);
    assert.ok(dot(tangent, alongU(g, t)) > 0, "the tangent runs along u");
    const side = cross(n, tangent).map((c) => c * tangent[3]);
    assert.ok(dot(side, alongV(g, t)) > 0, "cross(normal, tangent) * w runs along v");
    assert.ok(Math.abs(dot(n, tangent)) < 1e-4);
  }
});

test("hairskineye3d: the eyeball's pupil looks along -Z at the UV centre, its iris a circle, its faces outward", async () => {
  const g = await imported(EYEBALL.path);
  for (const [i, uv] of g.uvs.entries()) {
    const r = Math.hypot(uv[0] - 0.5, uv[1] - 0.5), n = g.normals[i];
    near([-n[2]], [Math.cos(r * 2 * Math.PI)], 2e-3, "the angle from the pupil by the distance from the UV centre");
    if (r > 0.02 && r < 0.45) near([n[0], n[1]], [((uv[0] - 0.5) / r) * Math.sin(r * 2 * Math.PI), ((uv[1] - 0.5) / r) * Math.sin(r * 2 * Math.PI)], 2e-3, "u to +X, v up");
    near(g.positions[i], n.map((c) => c * EYEBALL.radius), 1e-3, "a ball");
  }
  // every triangle turns the same way round as the cards' (the importer's front), seen from outside
  const cards = await imported(CARDS.path);
  const turn = (m, [a, b, c]) => Math.sign(dot(cross(sub(m.positions[b], m.positions[a]), sub(m.positions[c], m.positions[a])), m.normals[b]));
  assert.deepEqual([...new Set([...g.indices.map((t) => turn(g, t)), ...cards.indices.map((t) => turn(cards, t))])].length, 1);
});

test("hairskineye3d: the flow map holds the direction of the strands drawn in the wavy texture", () => {
  const { waves, "waves-flow": flow } = images();
  assert.equal(flow.width, waves.width);
  const metres = (u) => CARDS.width * WAVE.swing * Math.sin(2 * Math.PI * WAVE.times * u); // how far a strand stands across the card
  for (let x = 0; x < flow.width; x += 7) {
    const u = (x + 0.5) / flow.width, d = [flow.rgba[x * 4] / 127.5 - 1, flow.rgba[x * 4 + 1] / 127.5 - 1];
    near(d, waveDirection(u), 0.01, `u ${u}`);
    const slope = (metres(u + 1e-4) - metres(u - 1e-4)) / (2e-4 * CARDS.length);
    near([d[1] / d[0]], [slope], 0.02, `u ${u}: across over along`);
  }
});

test("hairskineye3d: the README names every object", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  for (const o of objects()) assert.ok(readme.includes(`\`${o.name}\``), o.name);
  assert.equal(Object.keys(materials()).length, objects().length + 1);
});
