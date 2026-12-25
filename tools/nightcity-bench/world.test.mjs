// Tests for the night city's world mode and crowd lanes (ADR 0786 §1.10, §4.10): samples/nightcity/tools/world.mjs and
// lanes.mjs. Run: node --test tools/nightcity-bench/world.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CROSSING, sidewalkLanes, lanesText } from "../../samples/nightcity/tools/lanes.mjs";
import { DISTRICT_SIZE, FACADE_SETS, WORLD_PARTITION, districts, worldArgs, worldStations } from "../../samples/nightcity/tools/world.mjs";

const generator = fileURLToPath(new URL("../../samples/nightcity/tools/generate.mjs", import.meta.url));
const SAMPLE_LANES = fileURLToPath(new URL("../../samples/nightcity/crowd/sidewalks.crowdlanes.json", import.meta.url));

test("the lanes loop round each block down its sidewalk and cross every street between two blocks", () => {
  const lanes = sidewalkLanes({ blocks: 8, block: 60, pitch: 74, sidewalk: 4, curb: 0.18, agents: 250 });
  assert.equal(lanes.format, "myco.crowdlanes@1");
  assert.equal(lanes.nodes.length, 8 * 8 * 4);
  const loops = lanes.edges.filter((e) => !(e[3] & CROSSING)), crossings = lanes.edges.filter((e) => e[3] & CROSSING);
  assert.equal(loops.length, 8 * 8 * 4);
  assert.equal(crossings.length, 2 * 2 * 7 * 8); // two a street, 7 streets between blocks a row, 8 rows, both ways
  const len = ([a, b]) => Math.hypot(lanes.nodes[a][0] - lanes.nodes[b][0], lanes.nodes[a][2] - lanes.nodes[b][2]);
  for (const e of loops) assert.equal(len(e), 56); // 60 m block less a 2 m half-sidewalk each side
  for (const e of crossings) assert.equal(len(e), 18); // the 14 m street and the two half-sidewalks
  for (const [x, y, z] of lanes.nodes) {
    assert.equal(y, 0.18);
    // 2 m in from the curb: |x| mod 74 is 28 or 46 off a block centre (blocks centre on ±37, ±111, …).
    assert.ok([9, 65].includes(((x % 74) + 74) % 74), `x ${x}`);
    assert.ok([9, 65].includes(((z % 74) + 74) % 74), `z ${z}`);
  }
  // Density 1 asks for the 250 walkers over every lane metre.
  const metres = lanes.edges.reduce((s, e) => s + len(e), 0);
  assert.ok(Math.abs(lanes.agentsPerMetre * metres - 250) < 0.1);
  assert.deepEqual(JSON.parse(lanesText(lanes)), lanes);
});

test("the sample's lanes file is the generator's", () => {
  const lanes = sidewalkLanes({ blocks: 8, block: 60, pitch: 74, sidewalk: 4, curb: 0.18, agents: 250 });
  assert.equal(readFileSync(SAMPLE_LANES, "utf8"), lanesText(lanes));
});

test("--world takes a size and an output folder", () => {
  assert.equal(worldArgs(["node", "generate.mjs"]), null);
  assert.equal(worldArgs(["--world", "6"]).size, 6);
  assert.match(worldArgs(["--world", "6"]).out, /test-results[\\/]nightcity-world$/);
  assert.equal(worldArgs(["--world", "2", "--out", "/tmp/w"]).out, resolve("/tmp/w"));
  assert.throws(() => worldArgs(["--world", "0"]), /--world is a whole number/);
  assert.throws(() => worldArgs(["--world", "six"]), /--world is a whole number/);
});

test("a 6 × 6 world: centred districts with seeds of their own, eight facade sets, 3.6 km across", () => {
  const list = districts(6);
  assert.equal(list.length, 36);
  assert.equal(new Set(list.map((d) => d.seed)).size, 36);
  assert.deepEqual([...new Set(list.map((d) => d.set))].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(list.every((d) => d.set < FACADE_SETS));
  const xs = list.map((d) => d.centre[0]);
  assert.equal(Math.min(...xs) + Math.max(...xs), 0);
  assert.equal(Math.max(...xs) - Math.min(...xs) + DISTRICT_SIZE, 6 * 592); // 3,552 m
  // Every district's streets fall on the one grid: a centre is a whole number of 74 m pitches from the origin.
  for (const d of list) for (const c of d.centre) assert.equal(((c % 74) + 74) % 74, 0);
  assert.equal(WORLD_PARTITION.enabled, true);
});

test("the partition station's views lie in the world: a 3 km drive on the boulevard, the far corner 2.4 km out", () => {
  const views = Object.fromEntries(worldStations(6).map(([name, ...poses]) => [name, poses]));
  assert.deepEqual(Object.keys(views), ["drive", "teleport", "rooftop", "corner"]);
  const [[from], [to]] = views.drive;
  assert.equal(from[0], to[0]); // straight up the boulevard
  assert.equal(Math.hypot(to[2] - from[2]), 3000);
  const [[corner]] = views.corner;
  assert.ok(Math.hypot(corner[0], corner[2]) > 2400);
  const half = (6 * DISTRICT_SIZE) / 2;
  for (const poses of Object.values(views)) for (const [p] of poses) assert.ok(Math.abs(p[0]) < half && Math.abs(p[2]) < half, `${p} outside ±${half}`);
  assert.equal(views.rooftop[0][0][1], 150);
  // A small world shortens the drive to fit.
  const smallStart = worldStations(1)[0][1][0];
  assert.ok(Math.abs(smallStart[2]) < DISTRICT_SIZE / 2);
});

test("generate.mjs --world 1 writes a partitioned project outside the sample, leaving the sample alone", () => {
  const out = mkdtempSync(join(tmpdir(), "nightcity-world-"));
  const sampleScene = fileURLToPath(new URL("../../samples/nightcity/scenes/main.scene.json", import.meta.url));
  const before = statSync(sampleScene).mtimeMs;
  try {
    const r = spawnSync(process.execPath, [generator, "--world", "1", "--out", out], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const scene = JSON.parse(readFileSync(join(out, "scenes/main.scene.json"), "utf8"));
    assert.deepEqual(scene.settings.partition, WORLD_PARTITION);
    const ids = scene.nodes.map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    for (const n of scene.nodes) if (n.parent) assert.ok(byId.has(n.parent), `${n.id}'s parent ${n.parent}`);
    // One district node, its city under it; the world's stations, not the sample's.
    assert.equal(scene.nodes.filter((n) => /^District /.test(n.name)).length, 1);
    const stations = scene.nodes.filter((n) => n.parent === "bench-stations").map((n) => n.name);
    assert.deepEqual(stations, ["drive", "teleport", "rooftop", "corner"]);
    assert.equal(scene.nodes.filter((n) => n.name === "BenchPath").length, 0);
    // Its facades are its set's: 2,048² maps, a material per set.
    const buildings = scene.nodes.filter((n) => /^Building /.test(n.name));
    assert.ok(buildings.length > 500);
    const material = buildings[0].components.find((c) => c.type === "engine.MeshRenderer").data.material;
    assert.match(material, /facade_\w+_s0\.material\.json$/);
    const png = readFileSync(join(out, "textures/sets/0/facade_office_albedo.png"));
    assert.equal(png.readUInt32BE(16), 2048);
    assert.ok(existsSync(join(out, "scripts/bench/PartitionStation.ts")));
    assert.ok(!existsSync(join(out, "scenes/station.scene.json")));
    assert.equal(statSync(sampleScene).mtimeMs, before);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
