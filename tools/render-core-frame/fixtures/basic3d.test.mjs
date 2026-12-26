// The basic3d fixture: its committed files are what fixtures/basic3d.mjs makes, every object is in the frame at the
// harness's stations and in plain view, it holds nothing the core frame does not draw at CM1, every asset it names is
// there, the textures come in pairs that differ only in their mips, and the README names every object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, decodeOwnPng, differences, layoutProblems, objects } from "./basic3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "");

test("basic3d: the committed files are the script's (node tools/render-core-frame/fixtures/basic3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("basic3d: every object is inside the frame at the scene and yaw15 stations, and none hides another", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("basic3d: only what the core frame draws at CM1", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  // One perspective camera on the canvas; post-processing at its defaults (the tone map alone).
  assert.equal(of("engine.Camera").length, 1);
  assert.equal(of("engine.Camera")[0].data.projection, "perspective");
  assert.equal(of("engine.Camera")[0].data.targetTexture ?? "", "");
  assert.deepEqual(of("engine.PostProcessing").map((c) => c.data), [{}]);
  // One directional light without shadows, ambient light; nothing else.
  const lights = of("engine.Light").map((c) => c.data);
  assert.deepEqual(lights.map((l) => l.type).sort(), ["ambient", "directional"]);
  assert.equal(lights.find((l) => l.type === "directional").castShadows, false);
  assert.ok(lights.every((l) => !l.cookie && !l.iesProfile && !l.contactShadows));
  // No image-based light: an Environment with no map and intensity 0 (render/babylon/environmentRig.ts 110).
  assert.deepEqual(of("engine.Environment").map((c) => c.data), [{ map: "", intensity: 0, skybox: false }]);
  // Built-in meshes and the generated quad; lit materials, opaque or cutout, no overrides.
  const meshes = new Set(["builtin:cube", "builtin:sphere", "builtin:quad", "builtin:plane", "asset:models/wide-uv-quad.obj"]);
  for (const c of of("engine.MeshRenderer")) {
    assert.ok(meshes.has(c.data.mesh), `${c.node}: ${c.data.mesh}`);
    assert.deepEqual(Object.keys(c.data).sort(), ["castShadows", "material", "mesh", "receiveShadows"], c.node);
    const m = json(assetPath(c.data.material));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit", c.node);
    assert.ok(["opaque", "cutout"].includes(m.alphaMode ?? "opaque"), c.node);
    assert.ok(!/^#[0-9a-f]{6}[0-9a-e][0-9a-f]$/i.test(m.color ?? "#ffffff"), `${c.node}: a see-through colour`);
    const keys = ["format", "color", "texture", "tiling", "normalMap", "metalRoughMap", "emissionMap", "emission", "metalness", "roughness", "alphaMode", "alphaCutoff", "doubleSided"];
    assert.deepEqual(Object.keys(m).filter((k) => !keys.includes(k)), [], c.node);
  }
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tier");
});

test("basic3d: every asset the scene and its materials name is there, each image with its import settings", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of [...refs]) if (r.endsWith(".material.json")) walk(json(r));
  for (const r of refs) {
    assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
    if (r.endsWith(".png")) assert.equal(json(`${r}.meta.json`).format, "myco.import@1", r);
  }
});

test("basic3d: each image comes with mips on and off, the same pixels, the same settings but the mips", async () => {
  const meta = (name, k) => json(`textures/${name}-${k}.png.meta.json`);
  const names = ["checker", "bumps", "metalrough", "rings", "glyph", "pixels-point", "disc", "ramp-repeat", "ramp-clamp", "ramp-mirror"];
  for (const name of names) {
    const [on, off] = [meta(name, "mips"), meta(name, "nomips")];
    assert.equal(on.mipmaps, true, name);
    assert.equal(off.mipmaps, false, name);
    assert.deepEqual({ ...on, mipmaps: null }, { ...off, mipmaps: null }, name);
    const [a, b] = await Promise.all(["mips", "nomips"].map((k) => decodeOwnPng(readFileSync(join(FIXTURE_DIR, `textures/${name}-${k}.png`)))));
    assert.deepEqual([a.width, a.height], [b.width, b.height], name);
    assert.ok(Buffer.from(a.rgba).equals(Buffer.from(b.rgba)), name);
  }
  // The cutout's colour channels are 0 or 255 (exact through a premultiply and back); its alpha is soft.
  const disc = await decodeOwnPng(readFileSync(join(FIXTURE_DIR, "textures/disc-nomips.png")));
  const alphas = new Set();
  for (let i = 0; i < disc.rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) assert.ok(disc.rgba[i + c] === 0 || disc.rgba[i + c] === 255);
    alphas.add(disc.rgba[i + 3]);
  }
  assert.ok(alphas.size > 100, "soft alpha");
});

test("basic3d: the README names every object", () => {
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
});
