// The terrain3d fixture: its committed files are what fixtures/terrain3d.mjs makes (the PNGs by their samples); the layout
// holds (every object in the frame at the scene and yaw15 stations, a shadow in view, the camera above the ground, levels
// of detail that differ near and far and between neighbours, estimated by the script's port of the quadtree's split rule);
// the terrain files follow the format `plugins/terrain/runtime/format.ts` reads (a 2ⁿ+1 heightmap, splat maps of the same
// size, two layers, a grass detail, tiles that meet edge to edge, each node at its key × the size); it holds nothing the
// core frame does not draw; the README names every tile and object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, harnessProject } from "../project.mjs";
import { writeFiles } from "./instances3d.mjs";
import { CAMERA, FIXTURE_DIR, GRASS, OUTCROP, STONES, TILE, WIND, WINDY, decodeSamples, differences, files, grassWeight, groundAt, groundHeight, layoutProblems, lodLevels, lodMap, objects, outcropAt, outcropNode, outcropProblems, outcropSummit, tileName } from "./terrain3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "");
const sizeOf = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : statSync(join(dir, e.name)).size), 0);
const png = (path) => decodeSamples(readFileSync(join(FIXTURE_DIR, path)));
const KEYS = [[0, 0], [1, 0], [0, 1], [1, 1]];

test("terrain3d: the committed files are the script's (node tools/render-core-frame/fixtures/terrain3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("terrain3d: running the generator again makes the same bytes (into a temporary folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "terrain3d-"));
  try {
    writeFiles(files(), dir);
    assert.deepEqual(await differences(dir), []);
    const again = files();
    for (const [path, data] of files()) assert.ok(Buffer.from(data).equals(Buffer.from(again.get(path))), path);
    for (const [path] of files()) assert.ok(readFileSync(join(dir, path)).equals(Buffer.from(files().get(path))), path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terrain3d: the layout holds at the scene and yaw15 stations", () => {
  assert.deepEqual(layoutProblems(), []);
});

test("terrain3d: the layout check refuses an object out of frame, a block off the ground, a flat set of levels", () => {
  const list = objects();
  const moved = list.map((o) => (o.name === "near-block" ? { ...o, position: [160, o.position[1], 15] } : o.name === "post" ? { ...o, position: [o.position[0], o.position[1] + 9, o.position[2]] } : o));
  const problems = layoutProblems(moved);
  assert.ok(problems.some((p) => /scene: near-block leaves the frame/.test(p)), problems.join("\n"));
  assert.ok(problems.some((p) => /post stands .* m off the ground/.test(p)), problems.join("\n"));
  assert.ok(layoutProblems(list.map((o) => (o.name === "far-post" ? { ...o, position: [20, o.position[1], o.position[2]] } : o))).some((p) => /far-post/.test(p)));
  // From high above and far away every tile is one coarse patch: nothing to differ.
  const { grid, seams } = lodMap([128, 800, -900]);
  assert.equal(new Set(grid).size, 1);
  assert.equal(seams.length, 0);
});

test("terrain3d: the camera is low and the levels of detail differ near and far: the nearest tile has the finest patches, the farthest the coarsest, across a tile's edge too", () => {
  assert.ok(CAMERA.position[1] - groundAt(CAMERA.position[0], CAMERA.position[2]) < 3.5, "low over the ground");
  const near = lodLevels(0, 0), far = lodLevels(1, 1);
  assert.equal(Math.max(...near), 2);
  assert.equal(Math.max(...far), 0);
  const { grid, seams } = lodMap();
  assert.deepEqual([...new Set(grid)].sort(), [0, 1, 2]);
  assert.ok(seams.some((s) => s.betweenTiles), "neighbouring patches differ across a tile's edge");
  assert.ok(seams.length >= 8);
});

test("terrain3d: four tiles of 129 samples a side meet edge to edge: the node at its key × the size, equal sizes and resolutions, shared edge samples", async () => {
  const scene = json("scenes/main.scene.json");
  const terrains = scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.Terrain"));
  // (the fifth terrain, the outcrop, is no tile: it has no key)
  const tiles = terrains.filter((n) => n.components.find((c) => c.type === "engine.Terrain").data.tile !== undefined);
  assert.deepEqual(terrains.filter((n) => !tiles.includes(n)).map((n) => n.name), [OUTCROP.name]);
  assert.equal(tiles.length, 4);
  const seen = new Set();
  const heights = new Map();
  for (const n of tiles) {
    const data = n.components.find((c) => c.type === "engine.Terrain").data, [ix, iz] = data.tile;
    assert.ok(Number.isInteger(ix) && Number.isInteger(iz), "a whole-number key");
    assert.ok(!seen.has(`${ix},${iz}`), "a key used once");
    seen.add(`${ix},${iz}`);
    assert.deepEqual(n.components[0].data.position ?? [0, 0, 0], [ix * TILE.size, 0, iz * TILE.size], `${n.name} at its key's corner`);
    const t = json(assetPath(data.terrain));
    assert.deepEqual(t.size, [TILE.size, TILE.size]);
    const h = await png(assetPath(t.heightmap));
    assert.deepEqual([h.width, h.height, h.channels, h.depth], [TILE.resolution, TILE.resolution, 1, 16]);
    heights.set(`${ix},${iz}`, h.samples);
  }
  assert.equal(seen.size, 4);
  const R = TILE.resolution;
  for (let k = 0; k < R; k++) {
    assert.equal(heights.get("0,0")[k * R + R - 1], heights.get("1,0")[k * R], `x edge sample ${k}`);
    assert.equal(heights.get("0,0")[(R - 1) * R + k], heights.get("0,1")[k], `z edge sample ${k}`);
    assert.equal(heights.get("1,0")[(R - 1) * R + k], heights.get("1,1")[k], `z edge sample ${k}, right column`);
    assert.equal(heights.get("0,1")[k * R + R - 1], heights.get("1,1")[k * R], `x edge sample ${k}, back row`);
  }
});

test("terrain3d: each terrain file is what the loader reads: myco.terrain@1, 2ⁿ+1 heights, splat maps of the same size, two layers, a grass detail on the first", async () => {
  for (const [ix, iz] of KEYS) {
    const name = tileName(ix, iz), t = json(`terrain/${name}.terrain.json`);
    assert.deepEqual(Object.keys(t), ["format", "size", "height", "heightmap", "splat", "layers", "triplanarAngle"], "the key order formatTerrain writes");
    assert.equal(t.format, "myco.terrain@1");
    assert.ok(t.height > 0 && t.size.every((s) => s > 0));
    const h = await png(assetPath(t.heightmap));
    const cells = h.width - 1;
    assert.ok(h.width === h.height && Number.isInteger(Math.log2(cells)) && h.width >= 33 && h.width <= 4097, "2ⁿ+1 samples, 33 to 4097");
    assert.equal(t.splat.length, 1);
    const s = await png(assetPath(t.splat[0]));
    assert.deepEqual([s.width, s.height, s.channels, s.depth], [h.width, h.height, 4, 8], "the splat map as many texels as the heightmap, RGBA8");
    assert.equal(t.layers.length, 2);
    for (const l of t.layers) {
      assert.ok(l.tiling > 0 && /^#[0-9a-f]{6}$/i.test(l.tint));
      assert.ok(existsSync(join(FIXTURE_DIR, assetPath(l.albedo))));
    }
    // The details: grass on the first layer of every tile. On the windy tile it sways and casts, and stones stand on
    // the second layer; on the others it is still, casts nothing, and the second layer grows nothing.
    const windy = ix === WINDY[0] && iz === WINDY[1];
    assert.equal(t.layers[0].details.length, 1);
    const d = t.layers[0].details[0];
    assert.deepEqual(d, windy ? { ...GRASS, castShadows: true, wind: 1 } : { ...GRASS });
    assert.equal(d.mesh, "builtin:grass");
    assert.deepEqual([GRASS.wind, GRASS.castShadows], [0, false]);
    if (windy) assert.deepEqual(t.layers[1].details, [{ ...STONES }]);
    else assert.equal(t.layers[1].details, undefined);
    for (const k of t.layers.flatMap((l) => l.details ?? [])) {
      assert.deepEqual(Object.keys(k), ["mesh", "material", "density", "minWeight", "scale", "maxSlope", "alignToGround", "distance", "colors", "castShadows", "wind"]);
      assert.ok(k.density > 0 && k.density <= 1000 && k.minWeight >= 0 && k.minWeight <= 1 && k.scale[0] > 0 && k.scale[0] <= k.scale[1] && k.maxSlope <= 90 && k.distance > 0 && k.wind >= 0 && k.wind <= 1);
    }
    // The splat: grass and rock weigh to 255 at every texel; both layers hold ground; blue and alpha (layers 2 and 3) hold none.
    let grass = 0, rock = 0;
    for (let i = 0; i < s.samples.length; i += 4) {
      assert.equal(s.samples[i] + s.samples[i + 1], 255);
      assert.equal(s.samples[i + 2] + s.samples[i + 3], 0);
      if (s.samples[i] >= 0.35 * 255) grass++;
      if (s.samples[i + 1] > 0.5 * 255) rock++;
    }
    const texels = s.samples.length / 4;
    assert.ok(grass > texels * 0.15 && rock > texels * 0.05, `${name}: grass at ${grass}, rock at ${rock} of ${texels} texels`);
  }
  // The relief: a range of heights, with the ripples a coarse patch loses, and every sample inside the file's height range.
  const spread = [];
  for (let x = 0; x < 256; x += 3) for (let z = 0; z < 256; z += 3) spread.push(groundHeight(x, z));
  assert.ok(Math.max(...spread) - Math.min(...spread) > 15 && Math.min(...spread) > 0 && Math.max(...spread) < TILE.height);
  assert.ok(grassWeight(0, 0) >= 0 && grassWeight(128, 128) <= 1);
});

test("terrain3d: the outcrop is a terrain on its own that its node turns about two axes and scales by axis, in the frame, clear of the ground and inside the shadows' reach, growing grass that sways and casts (CM3 seam S0j)", async () => {
  const scene = json("scenes/main.scene.json");
  const node = scene.nodes.find((n) => n.name === OUTCROP.name);
  const [transform, terrain] = node.components;
  assert.equal(terrain.type, "engine.Terrain");
  assert.equal(terrain.data.tile, undefined, "no tile: a terrain on its own");
  assert.equal(terrain.data.castShadows, true);
  // The node: a place, a turn that is about no single axis of the world, and three scales that all differ.
  const expected = outcropNode();
  assert.deepEqual(transform.data.position, expected.position);
  assert.deepEqual(transform.data.scale, [...OUTCROP.scale]);
  assert.equal(new Set(transform.data.scale).size, 3);
  const [qx, qy, qz, qw] = transform.data.rotation;
  assert.ok(Math.abs(Math.hypot(qx, qy, qz, qw) - 1) < 1e-6, "a unit quaternion");
  assert.ok(Math.abs(qx) > 0.05 && Math.abs(qy) > 0.2, `turned about the up axis and tipped: ${transform.data.rotation}`);
  // Its file: what the loader reads, 65 samples a side (2 × 2 leaf patches), a splat map as large, two layers.
  const t = json(assetPath(terrain.data.terrain));
  assert.deepEqual(Object.keys(t), ["format", "size", "height", "heightmap", "splat", "layers", "triplanarAngle"]);
  assert.deepEqual([t.format, t.size, t.height], ["myco.terrain@1", [OUTCROP.size, OUTCROP.size], OUTCROP.height]);
  const h = await png(assetPath(t.heightmap)), s = await png(assetPath(t.splat[0]));
  assert.deepEqual([h.width, h.height, h.channels, h.depth], [OUTCROP.resolution, OUTCROP.resolution, 1, 16]);
  assert.deepEqual([s.width, s.height, s.channels, s.depth], [OUTCROP.resolution, OUTCROP.resolution, 4, 8]);
  assert.ok(Math.max(...h.samples) > 0.85 * 65535 && Math.min(...h.samples) < 0.2 * 65535, "a mound over a low sheet");
  let grass = 0, rock = 0;
  for (let i = 0; i < s.samples.length; i += 4) {
    assert.equal(s.samples[i] + s.samples[i + 1], 255);
    if (s.samples[i] > 128) grass++;
    else rock++;
  }
  assert.ok(grass > rock && rock > s.samples.length / 4 / 20, `grass at ${grass} texels, rock at ${rock}`);
  // Its grass: the tiles' clump, swaying and casting, to a distance none of it fades at.
  assert.deepEqual(t.layers[0].details, [{ ...GRASS, distance: OUTCROP.grassDistance, castShadows: true, wind: 1 }]);
  assert.equal(t.layers[1].details, undefined);
  const far = Math.max(...[[0, 0], [OUTCROP.size, 0], [0, OUTCROP.size], [OUTCROP.size, OUTCROP.size]].map(([u, v]) => Math.hypot(...outcropAt(u, v).map((x, k) => x - CAMERA.position[k]))));
  // (the plugin hands the kind's distance over the node's up scale, and the shader fades over its last fifth)
  assert.ok(far < 0.8 * (OUTCROP.grassDistance / OUTCROP.scale[1]), `its farthest corner is ${far} m from the camera`);
  // Where it stands: its summit in the frame and clear of the ground, and its middle inside the harness's shadow distance.
  assert.deepEqual(outcropProblems(), []);
  const [su, sv] = outcropSummit(), summit = outcropAt(su, sv);
  assert.ok(summit[1] - groundAt(summit[0], summit[2]) > 2, "its summit stands over the ground");
  const middle = outcropAt(OUTCROP.size / 2, OUTCROP.size / 2);
  assert.ok(Math.hypot(middle[0] - CAMERA.position[0], middle[2] - CAMERA.position[2]) < HARNESS_SHADOW_TIER_VALUES.shadowDistance, "inside the shadows' reach");
  // The check refuses an outcrop that is not turned, one scaled alike along two axes, and one moved out of the frame.
  const at = outcropNode();
  assert.ok(outcropProblems(undefined, 0.03, OUTCROP, { ...at, rotation: [0, 0] }).some((p) => /not turned about two axes/.test(p)));
  assert.ok(outcropProblems(undefined, 0.03, OUTCROP, { ...at, scale: [1.5, 1.5, 0.75] }).some((p) => /not each scaled apart/.test(p)));
  assert.ok(outcropProblems(undefined, 0.03, OUTCROP, { ...at, position: [at.position[0] + 60, at.position[1], at.position[2]] }).some((p) => /leaves the frame/.test(p)));
});

test("terrain3d: only what the core frame draws: one cascaded sun, terrain tiles with a grass cutout detail, built-in lit opaque blocks, no post effects, no sky, no water", () => {
  const scene = json("scenes/main.scene.json");
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.Terrain", "engine.WindZone"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  const of = (type) => components.filter((c) => c.type === type);
  // One wind zone (nothing drawn: what the windy tile's grass sways in), blowing, with gusts: without gusts the grass
  // leans and nothing of it depends on the time.
  assert.deepEqual(of("engine.WindZone").map((c) => c.data), [{ strength: WIND.strength, turbulence: WIND.turbulence, pulseFrequency: WIND.pulseFrequency }]);
  assert.ok(WIND.strength > 0 && WIND.turbulence > 0 && WIND.pulseFrequency > 0);
  // The windy tile is in the frame within its grass's distance: the near tile at the camera's right.
  assert.deepEqual([...WINDY], [1, 0]);
  assert.ok(CAMERA.position[0] >= WINDY[0] * TILE.size && CAMERA.position[2] < GRASS.distance);
  assert.equal(of("engine.Camera").length, 1);
  assert.deepEqual(of("engine.PostProcessing").map((c) => c.data), [{}]);
  const lights = of("engine.Light").map((c) => c.data);
  assert.deepEqual(lights.map((l) => l.type), ["directional", "ambient"]);
  assert.equal(lights[0].castShadows, true);
  assert.deepEqual(of("engine.Environment").map((c) => c.data), [{ map: "", intensity: 0, skybox: false }]);
  for (const c of of("engine.Terrain")) {
    assert.equal(c.data.castShadows, true);
    assert.equal(c.data.contributeGI, false, "no baked lighting");
    assert.deepEqual(Object.keys(c.data).sort(), c.node === OUTCROP.name ? ["castShadows", "contributeGI", "lodBias", "terrain"] : ["castShadows", "contributeGI", "lodBias", "terrain", "tile"]);
  }
  for (const c of of("engine.MeshRenderer")) {
    assert.ok(["builtin:cube", "builtin:sphere"].includes(c.data.mesh), c.node);
    const m = json(assetPath(c.data.material));
    assert.equal(m.format, "myco.material@1");
    assert.equal(m.shader ?? "lit", "lit");
    assert.equal(m.alphaMode ?? "opaque", "opaque");
    assert.equal(c.data.castShadows, true);
  }
  const project = json("project.json");
  assert.equal(project.bootstrap, undefined, "the harness starts the default World paused");
  assert.equal(project.graphics, undefined, "the harness sets its own tiers");
  assert.equal(harnessProject(project, { shadowTier: HARNESS_SHADOW_TIER_VALUES }).project.graphics.defaultTier, HARNESS_TIER);
});

test("terrain3d: every asset the scene and the terrain files name is there; the fixture is small", () => {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(json("scenes/main.scene.json"));
  for (const r of [...refs]) if (r.endsWith(".terrain.json") || r.endsWith(".material.json")) walk(json(r));
  for (const r of refs) {
    assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
    if (r.startsWith("textures/")) assert.equal(json(`${r}.meta.json`).format, "myco.import@1", r);
  }
  assert.ok(refs.size >= 4 * 3 + 2 + 2);
  assert.ok(sizeOf(FIXTURE_DIR) < 400 * 1024, `${sizeOf(FIXTURE_DIR)} bytes`);
});

test("terrain3d: the README names every tile and object and gives the harness's command", () => {
  const readme = read("README.md");
  for (const [ix, iz] of KEYS) assert.ok(readme.includes(`\`${tileName(ix, iz)}\``), tileName(ix, iz));
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.name}\``)).map((o) => o.name), []);
  assert.match(readme, /node tools\/render-core-frame\/run\.mjs --project terrain3d/);
  assert.match(readme, /D17a/);
  // and what a report must show of the details (task D17a part 2), with the run whose clock is not 0
  assert.match(readme, /## What a report must show of the details/);
  assert.match(readme, /--no-pause/);
  // and the outcrop, with what a report must show of a terrain's matrix (CM3 seam S0j)
  assert.ok(readme.includes(`\`${OUTCROP.name}\``));
  assert.match(readme, /## What a report must show of the matrix/);
});
