// The night city's world mode (ADR 0786 §1.10): `node samples/nightcity/tools/generate.mjs --world 6 [--out DIR]`.
//
// Writes, outside the sample folder (test-results/nightcity-world/ by default, never committed, so the sample's 20 MB
// tripwire holds), a project whose main scene is an N × N grid of districts, each the sample's 8 × 8 blocks built by
// generate.mjs with a seed of its own, centred on the origin and partitioned (its `settings.partition`). A district's
// facades come from one of eight 2,048² sets (`textures/sets/<k>/`), so asset residency is exercised, not only rows.
// The sample's other files (prefabs, models, scripts, the shared textures) are copied as they are.
//
// The scene's "BenchStations" holds the partition station's views (scripts/bench/PartitionStation.ts): the drive up the
// 3 km boulevard, the teleport to the far corner, the rooftop overview at 150 m and the far corner itself. Next:
// `npm run partition -- <out>` builds the cells, and tools/nightcity-bench/run.mjs --station partition does all of it.
import { closeSync, cpSync, existsSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { REPO, SAMPLE, SCENE_FORMAT, T, lookAngles, node, r3, viewQ, world, writeTo } from "./lib.mjs";

/** The sample's seed: district k's is this plus 7,919 × (k + 1). */
const BASE_SEED = 20261216;
/** A district's width: the sample's 8 blocks of 74 m (60 m block, 14 m street). */
export const DISTRICT_SIZE = 8 * 74;
/** Facade sets the districts share (§1.10: eight 2,048² sets). */
export const FACADE_SETS = 8;
/** The world's partition settings (§1.11's budgets: 128 m cells, 256 m activation). */
export const WORLD_PARTITION = Object.freeze({ enabled: true, cellSize: 128, loadRange: 320, activateRange: 256, levels: 4, is2D: true, hlod: null });
/** The drive's speed, metres a second (§1.10 station 1). */
export const DRIVE_SPEED = 30;
/** The default output, under the repository. */
export const WORLD_OUT = join(REPO, "test-results", "nightcity-world");

/** `--world N` and `--out DIR` from a command line; null without `--world`. Throws on a bad value. */
export function worldArgs(argv) {
  const at = argv.indexOf("--world");
  if (at < 0) return null;
  const size = Number(argv[at + 1]);
  if (!Number.isInteger(size) || size < 1 || size > 16) throw new Error("--world is a whole number of districts a side, 1 to 16 (the record's world is 6)");
  const outAt = argv.indexOf("--out");
  if (outAt >= 0 && !argv[outAt + 1]) throw new Error("--out needs a folder");
  return { size, out: outAt >= 0 ? resolve(argv[outAt + 1]) : WORLD_OUT };
}

/**
 * The districts of an N × N world, row by row: each one's grid place, centre (metres; the world is centred on the
 * origin), seed and facade set. Neighbouring districts share their border street, so the street grid runs on unbroken.
 */
export function districts(size) {
  const out = [];
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      out.push({ k, i, j, centre: [(i - (size - 1) / 2) * DISTRICT_SIZE, (j - (size - 1) / 2) * DISTRICT_SIZE], seed: BASE_SEED + 7919 * (k + 1), set: k % FACADE_SETS });
    }
  return out;
}

/**
 * The partition station's views (§1.10) for an N × N world, as [name, [[from, lookAt], [to, lookAt]?]]:
 * - drive: up the boulevard (the street on x = 0, which crosses every district of the middle column) for up to 3 km,
 *   at car height in its east lane;
 * - teleport: from the drive's start to the far corner (`WorldPartition.prepare` there, with and without hold);
 * - rooftop: 150 m over the middle of the world, looking across it;
 * - corner: the far corner's last crossing, eye height (§3.6's precision captures).
 */
export function worldStations(size) {
  const half = (size * DISTRICT_SIZE) / 2;
  const reach = Math.min(1500, half - 40);
  const corner = half - 74; // the last street crossing before the world's edge
  return [
    ["drive", [[3, 1.2, -reach], [3, 1.2, -reach + 100]], [[3, 1.2, reach], [3, 1.2, reach + 100]]],
    ["teleport", [[3, 1.7, -reach], [3, 1.7, -reach + 100]], [[corner, 1.7, corner], [corner - 60, 1.7, corner - 120]]],
    ["rooftop", [[0, 150, 0], [300, 0, 300]]],
    ["corner", [[corner, 1.7, corner], [corner - 60, 1.7, corner - 120]]],
  ];
}

/** Prefix a district's node ids (and parents), and hang its top nodes under the district's own node. */
function placed(n, prefix, top) {
  return { ...n, id: prefix + n.id, parent: n.parent ? prefix + n.parent : top };
}

/** Build the world: copy the sample, generate each district, write the scene. Resolves to a summary. */
export async function buildWorld(argv, log = (line) => console.log(line)) {
  const { size, out } = worldArgs(argv);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(SAMPLE, out, { recursive: true, filter: (src) => !/[\\/](scenes|tools|\.myco|node_modules)$/.test(src) });
  writeTo(out);
  const list = districts(size);
  const scenePath = join(out, "scenes", "main.scene.json");
  mkdirSync(join(out, "scenes"), { recursive: true });
  const fd = openSync(scenePath, "w");
  let first = true, shared = null, nodeCount = 0;
  const line = (n) => {
    writeSync(fd, `${first ? "" : ",\n"}${JSON.stringify(n)}`);
    first = false;
    nodeCount++;
  };
  const totals = {};
  try {
    for (const d of list) {
      world.district = d;
      world.built = null;
      // A fresh copy of the generator for each district: a module runs once per URL, so the query makes it run again.
      await import(`./generate.mjs?district=${d.k}`);
      const built = world.built;
      if (!built) throw new Error(`district ${d.k} built nothing`);
      if (!shared) {
        shared = built;
        writeSync(fd, `${JSON.stringify({ format: SCENE_FORMAT, settings: { partition: WORLD_PARTITION } }).slice(0, -1)},"nodes":[\n`);
        for (const n of [built.camera, built.rain, built.moon, built.environment, built.fog]) line(n);
      }
      const top = `d${d.k}`;
      line(node(top, `District ${d.i},${d.j}`, null, [T([r3(d.centre[0]), 0, r3(d.centre[1])])]));
      for (const n of built.nodes) line(placed(n, `${top}/`, top));
      for (const [key, v] of Object.entries(built.counts)) if (typeof v === "number") totals[key] = (totals[key] ?? 0) + v;
      log(`[nightcity-world] district ${d.k + 1}/${list.length} (${d.i},${d.j}): ${built.nodes.length} nodes, facade set ${d.set}`);
    }
    line(node("bench-stations", "BenchStations", null, [T()]));
    for (const [name, ...poses] of worldStations(size)) {
      line(node(`station-${name}`, name, "bench-stations", [T()]));
      poses.forEach(([p, look], k) => {
        const { yaw, pitch } = lookAngles(p, look);
        line(node(`station-${name}-${k}`, k === 0 ? "From" : "To", `station-${name}`, [T(p.map(r3), viewQ(yaw, pitch))]));
      });
    }
    writeSync(fd, "\n]}\n");
  } finally {
    closeSync(fd);
    world.district = null;
    world.built = null;
  }
  // The sample's other scene and its stations don't belong to the world.
  if (existsSync(join(out, "scenes", "station.scene.json"))) rmSync(join(out, "scenes", "station.scene.json"));
  const summary = { districts: list.length, size: size * DISTRICT_SIZE, nodes: nodeCount, ...totals };
  log(`[nightcity-world] ${scenePath}: ${JSON.stringify(summary)}`);
  log(`[nightcity-world] next: npm run partition -- ${out}`);
  return summary;
}
