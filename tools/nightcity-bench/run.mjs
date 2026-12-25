#!/usr/bin/env node
// The night-city benchmark (ADR 0780 §3.4), one command: `node tools/nightcity-bench/run.mjs [options]`
// (suggested script: `npm run bench:nightcity -- [options]`).
//
// 1. Exports the sample's player build (`npm run export`, web target) into test-results/nightcity-player (another
//    sample: test-results/<sample>-bench-player). The player, not the editor, so the editor's own cost stays out. The
//    prebuilt player (dist/player/) is rebuilt first when it is missing or older than the engine's sources.
//    `--sample techdemo` (or any sample folder) benches that sample with the night city's bench scripts
//    (samples/nightcity/scripts/bench/), copied into a staged copy of it: a scene without a `BenchPath` node gets the
//    bench's fixed orbit.
// 2. Serves it (a small static server here, on --port, default a free one).
// 3. Runs the bench in one of three ways:
//    - default: the e2e spec, tests/e2e/nightcity-bench.spec.ts (@slow, chromium-slow), which opens the player with the
//      flags, reads the report line from the console and writes the report. The container's gate (SwiftShader):
//      bench=poses, size=640x360, modes=nativeAA,performance, dynamic=0 by default (the upscaling station: give a tier
//      whose antialias is "taa" and whose dynamic resolution is off, or the modes draw every pixel; compare.mjs notes it).
//    - `--open`: a real browser on this machine's GPU, launched through Playwright: the installed Chrome (or Edge,
//      `--browser msedge`; `--browser chromium` is Playwright's own), in a window, with the GPU blocklist ignored.
//      bench=path, size=2560x1440 by default (ADR 0780's owner setup). `--headless` runs it without a window;
//      `--software` draws with SwiftShader's WebGL2 instead of the GPU (the container's gate without the spec).
//    - `--serve`: only serves, and prints the address to open in any browser. The page shows the report when it is done
//      and sends it back here, which prints it, compares it and exits. bench=path, the window's own size by default.
// 4. Writes the report (test-results/nightcity-bench.json, `--out`), prints it, and compares it with the baseline
//    (compare.mjs; `--baseline`, default bench/<sample>/baseline-software.json for software rendering, else
//    bench/<sample>/baseline-<adapter>.json). Exits 1 on a regression. `--update-baseline` writes the report as the
//    baseline instead; `--no-compare` skips it.
//
// The cluster station (ADR 0781 §9), one command with a printed PASS or FAIL: `node tools/nightcity-bench/run.mjs --station
// clusters` (suggested script: `npm run bench:nightcity -- --station clusters`). It runs the night-city sample's dense
// district (a camera path through it, a still camera, a fast turn) in pairs, with clusters on and with them off, in a
// real browser on this machine's GPU (`--open`, the default for a station; `--serve` to open it yourself, `--headless
// --software` for the container's SwiftShader: WebGL2, where the two cluster gates are skipped with a printed reason).
// It prints each view's times as mean ± spread over the pairs, then the gates (compare.mjs): the frame-time gate against
// the baseline (bench/nightcity/baseline-clusters-<machine>.json, when there is one), clusters on not slower than off, and
// the triangles drawn flat from the emptiest view to the densest. Exit 0 on PASS, 1 on FAIL, 2 when the report can't be
// compared with the baseline. `--update-baseline` records the run as the baseline. Station flags: --pairs N (default 3),
// --clusters ab|on|off (default ab), --still N, --turn N; --frames, --warmup, --settle, --size (default 1920x1080) and
// --tier as below.
//
// The shadow and many-lights stations (ADR 0782 §10, 0783 §11): `--station shadows` and `--station lights` run the
// city's seven views of each (scripts/bench/FeatureStation.ts: plaza, walk, car, turn, then cut, moon and spots for
// shadows; neon, the 1,000-light avenue and fog for lights) in pairs, with the feature on and off through its public
// switch (`Graphics.virtualShadows`: vsm and cascades; `Graphics.manyLights`: sampled and clustered), in a real browser
// as the cluster station does, then prints each view's times as mean ± spread and the gates (compare.mjs,
// `compareFeatureStation`): frame time against bench/nightcity/baseline-<station>-<machine>.json; on a GPU, vsm no worse
// than cascades at every view (GPU p95), or sampled no slower than clustered at the avenue and the avenue within 15 %
// of the plaza; the steps within budget where the frame stats carry per-pass GPU times; the counters' gates, skipped
// with their reason until the frame stats carry them. One side only: --shadows vsm|cascades, --lights sampled|clustered.
// On the path or the poses, `--shadows vsm|cascades` and `--lights sampled|clustered` set the run's (same tier), with
// a baseline of their own: run each setting in turn, alternating, to pair them (ADR 0740's method).
//
// Bench flags (passed to the page; see samples/nightcity/scripts/bench/benchFlags.ts): --bench path|poses,
// --modes native[,…], --size WxH, --tier NAME, --dynamic 0|1, --warmup N, --frames N, --settle N, --samples N,
// --station clusters|shadows|lights, --pairs N, --clusters ab|on|off, --shadows ab|vsm|cascades,
// --lights ab|sampled|clustered, --gi ab|off|low|medium|high, --reflections off|medium|high, --still N, --turn N.
//
// The GI station (ADR 0784 §12): `--station gi` runs stations 8–17 (signs, plaza, walk, car, turn, neon, wet, garage,
// cut, fog) with GI at a level and off (`--gi ab`: medium and off; one side: --gi off|low|medium|high), and gates the GI
// steps' GPU total within §10's 3.5 ms at the plaza, the walk and the car; its counters, the car's pending bricks and the
// turn's and the neon block's frames to 90 % of the reference are skipped with their reason until the frame stats and
// reference mode carry them. The page side is FeatureStation.ts over the public switches `Graphics.globalIllumination`
// and `Graphics.tracedReflections` (a level names the tier's: choose it with --tier; `--reflections` holds for both sides).
// The partition station (ADR 0786 §1.10): `--station partition [--world N]` generates the bench world (generate.mjs
// --world N, default 6, into test-results/nightcity-world/; `--reuse` keeps one already there), builds its partition
// (tools/partition.mjs), exports it (with its <scene>.partition/ folder) to test-results/nightcity-world-player and serves
// it with range reads, then runs scripts/bench/PartitionStation.ts: the drive up the 3 km boulevard at 30 m/s, there and
// back (--laps N, default 2), the teleport to the far corner without and with hold, the rooftop overview and the far
// corner. It prints each view's times and streaming counters, then the gates (compare.mjs, `comparePartitionStation`):
// the world streamed; zero pool misses after the first lap; the content counts within ±3 % of
// bench/nightcity/baseline-partition-<machine>.json; on a GPU, p99 within 1.25 × p50 and no streaming spike on the warm
// laps, and GPU time at the rooftop and the corner (skipped with their reason in software rendering).
// The crowd station (ADR 0786 §4.10): `--station crowds` runs scripts/bench/CrowdStation.ts on the city: the walkers as a
// Crowd at 1,000, 2,500 and 5,000 agents at pose 3, 60 s at 5,000, the plaza from above, the street walk, then the 250
// walker entities against 250 agents. It prints each view's times and agents, then the gates (compare.mjs,
// `compareCrowdStation`): 5,000 agents against bench/nightcity/baseline-crowds-<machine>.json; on a GPU, 250 agents no
// slower than the walkers; no pool misses or hero refusals in the 60 s.
//
// The render core's proof stage (ADR 0827, 0829): `--station core` (scripts/bench/CoreStation.ts) draws the camera path
// with the TypeScript path and with the core's extraction and caster feed (`Graphics.renderCore`), swapping sides every
// `--block` frames (default 30) inside one page; `--arms ab|aa|cc` (ab; aa: the TypeScript path on both sides, the
// harness's A/A run; cc: the core's on both), `--shadows vsm|cascades` a fixed setting for both sides, `--pairs N` passes of
// the path after `--cold N` (default 1) unrecorded ones; `--sample techdemo` runs it on the tech demo (stage (b)'s rows), the
// only station that takes another sample. `--station seam` is registered and says "not implemented" until the seam check fills it. Neither compares with
// a baseline; run them through tools/render-core-proof/run.mjs, which makes N page loads, the idle check, the result
// file, the profiled run and the scalar export.
//
// Capture mode (images for correctness, never timing; capture.mjs): `--capture DIR` writes PNGs of the path at fixed
// frames, a pair each (frame F and F + 1), in a browser on this machine's GPU as --open does, with features turned off one
// at a time: --at F1,F2,… (path frames of --frames, default 1800), --warm N (frames driven along the path before each,
// default 30), --settle N (frames held at the start while pipelines compile, default 120), --ssr-off, --shadows-off,
// --planar-off, --fog-off, --mip-bias0, --set key=value,… (tier fields); --modes (default native,quality), --tier
// (default High), --size (default 2560x1440). Example: `npm run bench:nightcity -- --capture captures/base`, then
// `npm run bench:nightcity -- --capture captures/ssr-off --ssr-off --reuse`.
// Other options: --sample NAME|DIR (default nightcity), --reuse (keep an existing export), --port N
// (NIGHTCITY_BENCH_PORT), --timeout MINUTES (default 60), --cpu-profile FILE (with --open: the measured
// frames' CPU profile written to FILE, e.g. bench.cpuprofile, with its top functions and files printed; profile.mjs).
//
// The dirty counter (CPU pass 3), `--dirty-counts` (with or without `--open`; e.g. `--open --tier Ultra --dirty-counts`):
// the night city held still in a real browser, its per-frame marks that make Babylon work defines out again counted by
// light, mesh or material name and by caller (source-mapped), printed as tables and written to
// test-results/nightcity-dirty-counts.json (`--out`), PASS or FAIL against a limit (dirtyCounts.mjs, whose header has
// its options: --count, --steady, --max-light-rebuilds, --max-marks, --stack, --wait-warm).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { FEATURE_BENCHES, STREAMING_BENCHES, compare, compareCrowdStation, compareFeatureStation, comparePartitionStation, compareStation, formatComparison, formatFeatureStationComparison, formatFeatureStationReport, formatCrowdReport, formatPartitionReport, formatStationComparison, formatStationReport, formatStreamingComparison, writeBaseline } from "./compare.mjs";
import { DEFAULT_AT, TOGGLES, parseSet, patchProject, runCapture } from "./capture.mjs";
import { PROFILE_ENV, builtPlayerKind, markPlayerKind, recordCpuProfile, wantedPlayerKind } from "./profile.mjs";
import { countDirty, dirtyOptions } from "./dirtyCounts.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[nightcity-bench]";

// --- Options ----------------------------------------------------------------------------------------------------------

const DIRTY_FLAGS = ["--count", "--steady", "--max-light-rebuilds", "--max-marks", "--max-define-work", "--stack", "--wait-warm", "--quiet"];
const PAGE_FLAGS = ["bench", "modes", "size", "tier", "dynamic", "warmup", "frames", "settle", "samples", "station", "pairs", "clusters", "still", "turn", "shadows", "lights", "gi", "reflections", "laps", "block", "arms", "cold"];
/**
 * The stations (`--station`): the cluster station (ADR 0781 §9), the shadow (0782 §10), many-lights (0783 §11), GI (0784 §12),
 * partition (0786 §1.10) and crowd (0786 §4.10) ones, and the render core's proof stage's two (ADR 0827, ADR 0829): `core`
 * (the core's extraction and caster feed against the TypeScript path, CoreStation.ts) and `seam` (SeamStation.ts). Their
 * runs and result files are tools/render-core-proof/'s.
 */
const STATIONS = ["clusters", "shadows", "lights", "gi", "partition", "crowds", "core", "seam"];
/** The proof stage's stations: `--shadows vsm|cascades` is a fixed setting for both sides there, not a side flag. */
const PROOF_STATIONS = ["core", "seam"];
/** `--arms` on the core station: the TypeScript path on both sides (A/A, the harness's noise floor), or the core's on both (cc, the profiled run's), or ab (ts against core). */
const ARMS = ["ab", "aa", "cc"];
/** The partition station's world: districts a side (ADR 0786 §1.10). */
const WORLD_SIZE = 6;
/** Each feature station's side flag and its values (`ab`: both, on its station only). */
const SIDE_FLAGS = { shadows: ["vsm", "cascades"], lights: ["sampled", "clustered"], gi: ["off", "low", "medium", "high"] };

/** The command line as options. Throws on a bad one. */
export function parseArgs(argv) {
  const o = { sample: "nightcity", how: "spec", page: {}, reuse: false, port: Number(process.env.NIGHTCITY_BENCH_PORT ?? 0), browser: null, headless: false, software: false, out: join(root, "test-results/nightcity-bench.json"), baseline: null, update: false, compare: true, timeoutMin: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    const name = a.replace(/^--/, "");
    if (a === "--open") o.how = "open";
    else if (a === "--serve") o.how = "serve";
    else if (a === "--sample") o.sample = value();
    else if (a === "--reuse") o.reuse = true;
    else if (a === "--port") o.port = Number(value());
    else if (a === "--browser") o.browser = value();
    else if (a === "--headless") o.headless = true;
    else if (a === "--software") o.software = true;
    else if (a === "--out") o.out = resolve(value());
    else if (a === "--baseline") o.baseline = resolve(value());
    else if (a === "--update-baseline") o.update = true;
    else if (a === "--no-compare") o.compare = false;
    else if (a === "--timeout") o.timeoutMin = Number(value());
    else if (a === "--world") o.world = Number(value());
    else if (a === "--cpu-profile") o.cpuProfile = resolve(value()); // profile.mjs
    else if (a === "--capture") o.capture = { ...(o.capture ?? {}), dir: resolve(value()) }; // capture.mjs
    else if (a === "--at") o.captureAt = value();
    else if (a === "--warm") o.captureWarm = Number(value());
    else if (a === "--set") o.captureSet = { ...(o.captureSet ?? {}), ...parseSet(value()) };
    else if (a === "--mip-bias0") o.captureMipBias0 = true;
    else if (name in TOGGLES) (o.captureToggles ??= []).push(name);
    else if (a === "--dirty-counts") o.dirtyCounts = true; // dirtyCounts.mjs
    else if (DIRTY_FLAGS.includes(a)) (o.dirtyArgs ??= []).push(a, value());
    else if (PAGE_FLAGS.includes(name)) o.page[name] = value();
    else if (a === "-h" || a === "--help") o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  // The dirty counter runs in a browser this tool opens (`--open`, the default for it).
  if (o.dirtyCounts) {
    if (o.how === "serve") throw new Error("--dirty-counts opens its own browser: drop --serve");
    if (o.cpuProfile) throw new Error("--dirty-counts and --cpu-profile are separate runs");
    o.how = "dirty";
    o.dirty = dirtyOptions(o.dirtyArgs ?? []);
    if (!argv.includes("--out")) o.out = join(root, "test-results/nightcity-dirty-counts.json");
  } else if (o.dirtyArgs) throw new Error(`${o.dirtyArgs[0]} belongs to --dirty-counts`);
  const captureOnly = ["captureAt", "captureWarm", "captureSet", "captureMipBias0", "captureToggles"].filter((k) => o[k] !== undefined);
  if (!o.capture && captureOnly.length) throw new Error("--at, --warm, --set, --mip-bias0 and the --…-off toggles belong to --capture DIR");
  if (o.capture) {
    const at = o.captureAt === undefined ? DEFAULT_AT : String(o.captureAt).split(",").map(Number);
    if (!at.length || at.some((f) => !Number.isInteger(f) || f < 0)) throw new Error("--at is a list of whole path frames, such as 300,900");
    const count = (v, d, what) => {
      if (v === undefined) return d;
      if (!Number.isInteger(v) || v < 0) throw new Error(`${what} is a whole number`);
      return v;
    };
    o.capture = { dir: o.capture.dir, at, warm: count(o.captureWarm, 30, "--warm"), settle: count(o.page.settle === undefined ? undefined : Number(o.page.settle), 120, "--settle"), set: o.captureSet ?? {}, mipBias0: !!o.captureMipBias0, toggles: o.captureToggles ?? [] };
    if (o.page.station !== undefined || o.page.bench !== undefined) throw new Error("--capture drives the path itself: drop --bench and --station");
    o.how = "capture";
    o.page = { tier: "High", modes: "native,quality", size: "2560x1440", frames: "1800", ...o.page };
    return o;
  }
  if (o.cpuProfile && o.how !== "open") throw new Error("--cpu-profile needs --open (the browser is driven over the DevTools protocol)");
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new Error("--port is a whole number from 0 to 65535");
  if (o.page.bench && o.page.bench !== "path" && o.page.bench !== "poses") throw new Error("--bench is path or poses");
  if (o.page.size && !/^\d+x\d+$/i.test(o.page.size)) throw new Error("--size is WxH, such as 2560x1440");
  if (o.page.station !== undefined && !STATIONS.includes(o.page.station)) throw new Error("--station is clusters, shadows, lights, gi, partition, crowds, core or seam");
  if (o.page.arms !== undefined && (o.page.station !== "core" || !ARMS.includes(o.page.arms))) throw new Error(`--arms is ${ARMS.join(", ")} and belongs to --station core`);
  if (o.page.block !== undefined && (o.page.station !== "core" || !(Number.isInteger(Number(o.page.block)) && Number(o.page.block) >= 2))) throw new Error("--block is a whole number from 2 (frames an arm holds before the sides swap) and belongs to --station core");
  if (o.page.cold !== undefined && (o.page.station !== "core" || !(Number.isInteger(Number(o.page.cold)) && Number(o.page.cold) >= 0))) throw new Error("--cold is a whole number from 0 (passes of the path run first and not recorded) and belongs to --station core");
  if (PROOF_STATIONS.includes(o.page.station) && o.page.shadows === "ab") throw new Error(`--station ${o.page.station} takes --shadows vsm or cascades as a fixed setting for both sides (ab compares them, on --station shadows)`);
  if (o.world !== undefined && o.page.station !== "partition") throw new Error("--world belongs to --station partition");
  if (o.page.laps !== undefined && o.page.station !== "partition") throw new Error("--laps belongs to --station partition");
  if (o.page.station === "partition") {
    o.world ??= WORLD_SIZE;
    if (!Number.isInteger(o.world) || o.world < 1 || o.world > 16) throw new Error("--world is a whole number of districts a side, 1 to 16");
    if (["pairs", "clusters", "turn"].some((k) => o.page[k] !== undefined)) throw new Error("--pairs, --clusters and --turn aren't the partition station's (it has --laps and --still)");
  }
  if (o.page.station === "crowds" && ["pairs", "clusters", "turn"].some((k) => o.page[k] !== undefined)) throw new Error("--pairs, --clusters and --turn aren't the crowd station's (it has --still)");
  if (o.page.clusters !== undefined && !["ab", "on", "off"].includes(o.page.clusters)) throw new Error("--clusters is ab, on or off");
  if (o.page.shadows !== undefined && !["ab", "vsm", "cascades"].includes(o.page.shadows)) throw new Error("--shadows is vsm or cascades (ab: both, on --station shadows)");
  if (o.page.lights !== undefined && !["ab", "sampled", "clustered"].includes(o.page.lights)) throw new Error("--lights is sampled or clustered (ab: both, on --station lights)");
  if (o.page.gi !== undefined && !["ab", ...SIDE_FLAGS.gi].includes(o.page.gi)) throw new Error("--gi is off, low, medium or high (ab: medium and off, on --station gi)");
  if (o.page.reflections !== undefined && !["off", "medium", "high"].includes(o.page.reflections)) throw new Error("--reflections is off, medium or high");
  if (o.page.station === undefined && ["pairs", "clusters", "still", "turn"].some((k) => o.page[k] !== undefined)) throw new Error("--pairs, --clusters, --still and --turn belong to a --station");
  if (o.page.station !== "clusters" && o.page.clusters !== undefined) throw new Error("--clusters belongs to --station clusters");
  if (o.page.station === undefined && (o.page.shadows === "ab" || o.page.lights === "ab" || o.page.gi === "ab")) throw new Error("--shadows ab, --lights ab and --gi ab belong to --station shadows, lights and gi (on the path, run each setting and compare)");
  if (o.page.station !== undefined) {
    const fixed = PROOF_STATIONS.includes(o.page.station);
    const others = Object.keys(SIDE_FLAGS).filter((k) => k !== o.page.station && !(fixed && k === "shadows") && o.page[k] !== undefined);
    if (others.length) throw new Error(`--station ${o.page.station} compares ${o.page.station}: drop ${others.map((k) => `--${k}`).join(" and ")}`);
  }
  if (o.page.reflections !== undefined && o.page.station !== undefined && o.page.station !== "gi") throw new Error("--reflections belongs to the path, the poses or --station gi");
  // The core station runs any sample (stage (b)'s rows include the tech demo, staged with the bench scripts: a scene without
  // a BenchPath gets the fixed orbit); the other stations' views are the night city's.
  if (o.page.station !== undefined && o.page.station !== "core" && o.sample !== "nightcity") throw new Error(`--station ${o.page.station} is the night-city sample's: drop --sample`);
  for (const k of ["pairs", "still", "turn", "laps"]) if (o.page[k] !== undefined && !(Number.isInteger(Number(o.page[k])) && Number(o.page[k]) >= 1)) throw new Error(`--${k} is a whole number from 1`);
  // A station runs on a real GPU unless told how (the spec's report shape is the upscaling station's).
  if (o.page.station !== undefined && o.how === "spec") o.how = "open";
  // Defaults per way of running (ADR 0780 §3.4): the container's gate, or the owner's machine.
  // The container's gate measures the upscaling station: Native AA and Performance at a fixed scale (ADR 0780 §3.4).
  if (o.how === "spec") o.page = { bench: "poses", size: "640x360", modes: "nativeAA,performance", dynamic: "0", ...o.page };
  else if (o.how === "open") o.page = { bench: "path", size: o.page.station !== undefined ? "1920x1080" : "2560x1440", ...o.page };
  // The dirty counter holds the first pose (a still camera) for as long as it counts.
  else if (o.how === "dirty") o.page = { bench: "poses", modes: "native", size: "1280x720", warmup: "0", settle: "100000", samples: "1", ...o.page };
  else o.page = { bench: "path", ...o.page };
  return o;
}

/** The page's query string for these bench flags (`report=post` sends the report back to this server). */
export function benchQuery(page, { post = false } = {}) {
  const q = new URLSearchParams();
  for (const k of PAGE_FLAGS) if (page[k] !== undefined) q.set(k, String(page[k]));
  if (post) q.set("report", "post");
  return q.toString();
}

// --- Build -------------------------------------------------------------------------------------------------------------

/** Run a Node script from the repository root; throws when it fails. */
function node(args, what) {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status ?? r.signal})`);
}

/** The newest modification time under `dir` (build output and dependencies left out). */
function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name === "target" || e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return newest;
}

/** The prebuilt player (dist/player/), rebuilt when it's missing or older than the engine's sources: the bench measures it. */
function ensurePlayer() {
  const page = join(root, "dist/player/player.html");
  const built = existsSync(page) ? statSync(page).mtimeMs : 0;
  const sources = Math.max(newestMtime(join(root, "src")), ...["vite.player.config.ts", "vite.shared.ts", "package.json"].map((f) => (existsSync(join(root, f)) ? statSync(join(root, f)).mtimeMs : 0)));
  if (built && sources <= built && builtPlayerKind(join(root, "dist")) === wantedPlayerKind()) return;
  console.log(`${PREFIX} ${built ? "the player is older than the sources: rebuilding" : "building"} dist/player/...`);
  node([join(root, "node_modules/vite/bin/vite.js"), "build", "--config", "vite.player.config.ts"], "building the player");
  markPlayerKind(join(root, "dist"), wantedPlayerKind());
}

/** The sample's folder: a name under samples/, or a path. */
function sampleDir(sample) {
  const named = join(root, "samples", sample);
  const dir = existsSync(named) ? named : resolve(sample);
  if (!existsSync(join(dir, "project.json"))) {
    const hint = sample === "nightcity" ? " The night-city sample isn't built yet: bench the tech demo meanwhile with --sample techdemo." : "";
    throw new Error(`${dir} has no project.json: it isn't a project.${hint}`);
  }
  return dir;
}

/**
 * The project to export: the night city as it is (its bench scripts are its own), or a staged copy of another sample with
 * the bench scripts added (test-results/nightcity-bench-stage/<name>).
 */
export function stageProject(sample) {
  const dir = sampleDir(sample);
  const bench = join(root, "samples/nightcity/scripts/bench");
  if (existsSync(join(dir, "scripts/bench/BenchPath.ts"))) return { dir, name: basename(dir) };
  const name = basename(dir);
  const stage = join(root, "test-results/nightcity-bench-stage", name);
  rmSync(stage, { recursive: true, force: true });
  console.log(`${PREFIX} staging ${name} with the bench scripts in ${stage}`);
  cpSync(dir, stage, { recursive: true, filter: (src) => !/[\\/](dist|node_modules|\.myco)$/.test(src) });
  cpSync(bench, join(stage, "scripts/bench"), { recursive: true });
  return { dir: stage, name };
}

/** Export the player build of `project` into `out` (kept as it is with --reuse when it's there). */
export function exportBuild(project, out, reuse) {
  if (reuse && existsSync(join(out, "index.html"))) {
    console.log(`${PREFIX} reusing the export in ${out}`);
    return;
  }
  ensurePlayer();
  rmSync(out, { recursive: true, force: true });
  console.log(`${PREFIX} exporting ${project} to ${out}...`);
  node([join(root, "src/export/cli.mjs"), project, "--out", out, "--target", "web", "--no-audio-convert"], "the export");
}

// --- Serve -------------------------------------------------------------------------------------------------------------

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ktx2": "image/ktx2",
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/**
 * Serve `dir` on `port` (0: a free one), on this machine only. A POST of a report to /nightcity-bench/report calls
 * `onReport` with it (the page's `report=post`). Resolves to the server's base URL and a close function. `headers`: sent
 * with every file (tools/render-core-proof/ serves its bench page cross-origin isolated, `ISOLATION_HEADERS`).
 */
export function serve(dir, port, onReport, rewrite = null, headers = null) {
  const base = normalize(dir.endsWith(sep) ? dir : dir + sep);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "POST" && url.pathname === "/nightcity-bench/report") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(204).end();
        onReport?.(JSON.parse(body));
        return;
      }
      let path = decodeURIComponent(url.pathname);
      if (path.endsWith("/")) path += "index.html";
      const file = normalize(join(base, path));
      const info = file.startsWith(base) ? statSync(file) : null;
      if (!info?.isFile()) throw new Error("not found");
      const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
      if (rewrite) {
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache", ...headers });
        res.end(rewrite(path, readFileSync(file))); // --capture's project patch (capture.mjs)
        return;
      }
      // Read from disk, whole or by range: a partitioned world's cells are read by range from its archive (ADR 0786 §1.3).
      const range = byteRange(req.headers.range, info.size);
      if (range === "unsatisfiable") {
        res.writeHead(416, { "Content-Range": `bytes */${info.size}` }).end();
        return;
      }
      const [start, end] = range ?? [0, info.size - 1];
      res.writeHead(range ? 206 : 200, { "Content-Type": type, "Cache-Control": "no-cache", ...headers, "Accept-Ranges": "bytes", "Content-Length": String(Math.max(0, end - start + 1)), ...(range ? { "Content-Range": `bytes ${start}-${end}/${info.size}` } : {}) });
      if (req.method === "HEAD" || end < start) res.end();
      else createReadStream(file, { start, end }).pipe(res);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    }
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((done) => server.close(() => done())) }));
  });
}

/**
 * A request's `Range` header against a file of `size` bytes: [start, end] (inclusive), null for the whole file (no
 * header, or one this server doesn't serve, such as several ranges), or "unsatisfiable" when it starts past the end.
 */
export function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const n = Number(m[2]);
    return n === 0 ? "unsatisfiable" : [Math.max(0, size - n), size - 1];
  }
  const start = Number(m[1]);
  if (start >= size) return "unsatisfiable";
  return [start, m[2] === "" ? size - 1 : Math.min(size - 1, Number(m[2]))];
}

// --- The partition station's world --------------------------------------------------------------------------------------

/** The bench world's project, generated (generate.mjs --world N) and partitioned (tools/partition.mjs) unless --reuse finds it. */
function worldProject(o) {
  const dir = join(root, "test-results", "nightcity-world");
  const scene = join(dir, "scenes", "main.scene.json");
  if (o.reuse && existsSync(scene)) console.log(`${PREFIX} reusing the bench world in ${dir}`);
  else {
    console.log(`${PREFIX} generating the bench world (${o.world} × ${o.world} districts) in ${dir}...`);
    node([join(root, "samples/nightcity/tools/generate.mjs"), "--world", String(o.world), "--out", dir], "generating the bench world");
  }
  console.log(`${PREFIX} building its partition...`);
  node([join(root, "tools/partition.mjs"), dir], "the partition build");
  return dir;
}

// --- Run ---------------------------------------------------------------------------------------------------------------

/** The e2e spec, against the served build; resolves to the report it wrote. */
async function runSpec(url, o) {
  const cli = join(root, "node_modules/@playwright/test/cli.js");
  // Its own output folder: Playwright empties its output folder first, and test-results/ holds the build being served.
  const args = [cli, "test", "--project=chromium-slow", "nightcity-bench", "--output", join(root, "test-results/nightcity-bench-playwright")];
  const env = { ...process.env, NIGHTCITY_BENCH_URL: url, NIGHTCITY_BENCH_REPORT: o.out, NIGHTCITY_BENCH_TIMEOUT_MIN: String(o.timeoutMin) };
  // The config's editor server needs a port of its own when another run (or a checkout) has the default.
  env.E2E_PORT ??= String(4300 + Math.floor(Math.random() * 600));
  await prebuildEditor(env);
  const status = await new Promise((done) => spawn(process.execPath, args, { cwd: root, env, stdio: "inherit" }).on("exit", (code) => done(code)));
  if (status !== 0) throw new Error(`the bench spec failed (exit ${status})`);
  return JSON.parse(readFileSync(o.out, "utf8"));
}

/**
 * The Playwright config starts the editor's e2e server for every run, and gives it 2 minutes to start; when the editor's
 * sources changed it builds the editor first, which can take longer. So that server is run here once first, without a
 * limit: it builds when it needs to and is stopped once it serves. The config's own start then only serves.
 */
async function prebuildEditor(env) {
  const child = spawn(process.execPath, [join(root, "scripts/e2e-server.mjs")], { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] });
  const exited = new Promise((done) => child.once("exit", (code) => done(code)));
  try {
    for (;;) {
      const done = await Promise.race([exited, new Promise((r) => setTimeout(() => r("wait"), 2000))]);
      if (done !== "wait") throw new Error(`the editor's e2e server stopped (exit ${done})`);
      const ok = await fetch(`http://localhost:${env.E2E_PORT}/editor.html`).then((r) => r.ok, () => false);
      if (ok) return;
    }
  } finally {
    child.kill();
    await exited;
  }
}

/** GPU flags for a real browser on this machine (`software`: SwiftShader's WebGL2 instead, as the container's gate draws). */
function gpuArgs(software) {
  if (software) return ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"];
  const args = ["--ignore-gpu-blocklist", "--enable-gpu", "--enable-webgpu-developer-features", "--autoplay-policy=no-user-gesture-required"];
  // Linux: WebGPU is behind a flag in Chrome, and wants Vulkan.
  if (process.platform === "linux") args.push("--enable-unsafe-webgpu", "--enable-features=Vulkan", "--disable-gpu-watchdog");
  return args;
}

/** A browser on this machine's GPU (Playwright's `channel`: the installed Chrome or Edge, or Playwright's Chromium). */
export async function launchBrowser(o, extraArgs = []) {
  const { chromium } = await import("playwright");
  const channels = o.browser ? [o.browser] : ["chrome", "msedge", "chromium"];
  const tried = [];
  for (const ch of channels) {
    try {
      const own = ch === "chromium";
      const executablePath = own && !existsSync(chromium.executablePath()) && existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
      const browser = await chromium.launch({ ...(own ? (executablePath ? { executablePath } : {}) : { channel: ch }), headless: o.headless, args: [...gpuArgs(o.software), ...extraArgs] });
      console.log(`${PREFIX} browser: ${ch} ${browser.version()}${o.headless ? " (headless)" : ""}`);
      return browser;
    } catch (err) {
      tried.push(`${ch}: ${String(err.message).split("\n")[0]}`);
    }
  }
  throw new Error(`no browser could start:\n  ${tried.join("\n  ")}\nInstall Chrome or Edge, or run with --serve and open the address in any browser.`);
}

/** The dirty counter (dirtyCounts.mjs) in a browser on this machine's GPU; resolves to its exit code. */
async function runDirty(url, o, served) {
  // Software WebGPU takes seconds a frame: without this the GPU process restarts and the device is lost.
  const browser = await launchBrowser(o, process.platform === "linux" || o.software ? ["--disable-gpu-watchdog"] : []);
  try {
    return await countDirty(browser, url, o.dirty, o.page.size.split("x").map(Number), { out: o.out, mapDirs: [served, join(root, "dist/player")] });
  } finally {
    await browser.close();
  }
}

/** The page's context options for `--size` (its drawing buffer in device pixels), or the window's own size. */
export function contextOptions(o) {
  const size = /^(\d+)x(\d+)$/i.exec(o.page.size ?? "");
  return size ? { viewport: { width: Number(size[1]), height: Number(size[2]) }, deviceScaleFactor: 1 } : { viewport: null };
}

/** --capture (capture.mjs): PNGs of the path's frames, in a browser on this machine's GPU. Resolves to the files written. */
async function runCaptureMode(baseUrl, setPatch, sceneFile, o) {
  const browser = await launchBrowser(o);
  try {
    const context = await browser.newContext(contextOptions(o));
    const openPage = async () => {
      const page = await context.newPage();
      page.on("pageerror", (err) => console.log(`  page error: ${err.message}`));
      page.on("console", (msg) => msg.type() === "error" && console.log(`  page: ${msg.text()}`));
      return page;
    };
    return await runCapture({ openPage, baseUrl, setPatch, sceneFile, o, log: (line) => console.log(`${PREFIX} ${line}`) });
  } finally {
    await browser.close();
  }
}

/** A browser on this machine's GPU, opened on the bench; resolves to the report. */
async function runOpen(url, o) {
  const browser = await launchBrowser(o);
  const context = await browser.newContext(contextOptions(o));
  const page = await context.newPage();
  const profile = o.cpuProfile ? recordCpuProfile(page, o.cpuProfile, { mapDirs: [join(root, "dist/player")] }) : null;
  const report = new Promise((ok) => {
    page.on("console", (msg) => {
      const text = msg.text();
      if (text.startsWith(`${PREFIX} {`)) ok(JSON.parse(text.slice(PREFIX.length + 1)));
      else if (text.startsWith(PREFIX) || msg.type() === "error") console.log(`  page: ${text}`);
    });
    page.on("pageerror", (err) => console.log(`  page error: ${err.message}`));
  });
  console.log(`${PREFIX} opening ${url}`);
  await page.goto(url);
  const timeout = new Promise((_, fail) => setTimeout(() => fail(new Error(`no report after ${o.timeoutMin} minutes`)), o.timeoutMin * 60_000).unref());
  try {
    const r = await Promise.race([report, timeout]);
    await profile?.finish(r);
    return r;
  } finally {
    await browser.close();
  }
}

/** Only serve: a person opens the address; resolves to the report the page sends back. */
function waitForPosted(url, onReport, o) {
  console.log(`\n${PREFIX} serving the bench. Open this address in Chrome or Edge (a window you leave in front, at the size you want to measure):\n\n  ${url}\n`);
  console.log(`${PREFIX} the page shows progress in its corner and the report there when it's done (also on its console as a "${PREFIX} {…}" line), and sends it back here. Ctrl+C stops.\n`);
  return new Promise((ok, fail) => {
    onReport.current = ok;
    setTimeout(() => fail(new Error(`no report after ${o.timeoutMin} minutes`)), o.timeoutMin * 60_000).unref();
  });
}

/** The report as a few lines for a terminal. */
export function formatReport(r) {
  if (r.bench === "clusters") return formatStationReport(r);
  if (r.bench === "partition") return formatPartitionReport(r);
  if (r.bench === "crowds") return formatCrowdReport(r);
  if (PROOF_STATIONS.includes(r.bench)) return formatProofReport(r);
  if (FEATURE_BENCHES.includes(r.bench)) return formatFeatureStationReport(r);
  const ms = (p) => (p ? `${p.p50.toFixed(2)} / ${p.p95.toFixed(2)} / ${p.p99.toFixed(2)}` : "n/a");
  const adapter = r.adapter.description || [r.adapter.vendor, r.adapter.architecture].filter(Boolean).join(" ") || r.adapter.webgl || "unknown";
  const lines = [`${PREFIX} ${r.bench} (${r.path}), tier ${r.tier}, ${r.backend}${r.software ? " (SOFTWARE rendering)" : ""}, adapter ${adapter}`, "  mode         size        cpu ms p50/p95/p99     gpu ms p50/p95/p99     frame ms p50/p95/p99   draws p50 (max)   triangles p50 (max)"];
  for (const [name, m] of Object.entries(r.modes)) {
    lines.push(`  ${name.padEnd(12)} ${`${m.internal[0]}x${m.internal[1]}`.padEnd(11)} ${ms(m.cpuMs).padEnd(22)} ${ms(m.gpuMs).padEnd(22)} ${ms(m.frameMs).padEnd(22)} ${`${m.drawCalls.p50} (${m.drawCalls.max})`.padEnd(17)} ${m.triangles.p50} (${m.triangles.max})`);
  }
  if (r.skippedModes.length) lines.push(`  skipped (not in this build yet): ${r.skippedModes.join(", ")}`);
  return lines.join("\n");
}

/**
 * The proof stage's stations (`core`, `seam`) as a line or two: their numbers, paired runs and result file are
 * tools/render-core-proof/'s, so this only says what the page reported.
 */
export function formatProofReport(r) {
  if (r.bench === "seam") return `${PREFIX} seam station: ${r.implemented ? "ran" : `not implemented${r.reason ? ` (${r.reason})` : ""}`}`;
  const frames = Object.entries(r.slots ?? {}).map(([arm, s]) => `${arm} ${s.frames}`).join(", ");
  return `${PREFIX} core station (${r.arms}), tier ${r.tier}${r.shadows ? `, shadows=${r.shadows}` : ""}: sampled frames ${frames || "none"}, ${r.pairs} pair(s) of ${r.framesPerPair} frames, cross-origin isolated ${r.crossOriginIsolated}. The result file is tools/render-core-proof/run.mjs's.`;
}

/** The default baseline for a report: bench/<sample>/baseline-software.json, or baseline-<adapter>.json on a real GPU. */
export function defaultBaseline(sample, r) {
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "gpu";
  const machine = r.software ? "software" : slug(r.adapter.description || `${r.adapter.vendor} ${r.adapter.architecture}` || r.adapter.webgl);
  const station = r.bench === "clusters" || FEATURE_BENCHES.includes(r.bench) || STREAMING_BENCHES.includes(r.bench) ? `${r.bench}-` : "";
  // A path run with `shadows=`, `lights=`, `gi=` or `reflections=` keeps its own baseline beside the tier's (ADR 0782
  // §10, 0783 §11, 0784 §12).
  const setting = [r.shadows, r.lights, r.gi && `gi-${r.gi}`, r.reflections && `reflections-${r.reflections}`].filter(Boolean).map((s) => `${s}-`).join("");
  return join(root, "bench", sample, `baseline-${station}${setting}${machine}.json`);
}

export async function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    console.error(`${PREFIX} ${err.message} (--help lists the options)`);
    return 2;
  }
  if (o.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\nimport ")[0].replace(/^#!.*\n/, "").replace(/^\/\/ ?/gm, ""));
    return 0;
  }
  // An unminified player with source maps (profile.mjs): the profile's and the dirty counter's function names.
  if (o.cpuProfile || o.how === "dirty") process.env[PROFILE_ENV] = "1";
  const world = o.page.station === "partition";
  const { dir: project, name } = world ? { dir: worldProject(o), name: "nightcity" } : stageProject(o.sample);
  const out = join(root, "test-results", world ? "nightcity-world-player" : name === "nightcity" ? "nightcity-player" : `${name}-bench-player`);
  exportBuild(project, out, o.reuse);

  if (o.how === "dirty") {
    const server = await serve(out, o.port);
    try {
      return await runDirty(`${server.url}index.html?${benchQuery(o.page)}`, o, out);
    } finally {
      await server.close();
    }
  }
  if (o.how === "capture") {
    let patch = { tier: {}, graphics: {} };
    const rewrite = (path, body) => (path === "/project/project.json" ? Buffer.from(patchProject(body.toString("utf8"), patch)) : body);
    const server = await serve(out, o.port, null, rewrite);
    try {
      const game = JSON.parse(readFileSync(join(out, "game.json"), "utf8"));
      const files = await runCaptureMode(`${server.url}index.html`, (p) => (patch = p), join(out, "project", game.mainScene), o);
      console.log(`${PREFIX} ${files.length} images written to ${o.capture.dir}`);
      return 0;
    } finally {
      await server.close();
    }
  }
  const posted = { current: null };
  const server = await serve(out, o.port, (r) => posted.current?.(r));
  const url = `${server.url}index.html?${benchQuery(o.page, { post: o.how === "serve" })}`;
  let report;
  try {
    if (o.how === "spec") report = await runSpec(url, o);
    else if (o.how === "open") report = await runOpen(url, o);
    else report = await waitForPosted(url, posted, o);
  } finally {
    await server.close();
  }
  mkdirSync(join(o.out, ".."), { recursive: true });
  writeFileSync(o.out, JSON.stringify(report, null, 2) + "\n");
  console.log(`\n${formatReport(report)}\n${PREFIX} report written: ${o.out}`);
  if (o.how === "open" && report.software) console.warn(`${PREFIX} warning: the browser drew in SOFTWARE, so these aren't the GPU's numbers. Check chrome://gpu, update the GPU driver, or try --browser msedge.`);
  if (!o.compare || PROOF_STATIONS.includes(report.bench)) return 0; // the proof's stations have no baseline: tools/render-core-proof/ compares their two sides
  const baseline = o.baseline ?? defaultBaseline(name, report);
  if (o.update) {
    writeBaseline(baseline, report);
    console.log(`${PREFIX} baseline written: ${baseline}`);
    return 0;
  }
  if (STREAMING_BENCHES.includes(report.bench)) {
    // As the cluster station: the counter gates need no baseline, the counts and GPU-time gates do.
    const base = existsSync(baseline) ? JSON.parse(readFileSync(baseline, "utf8")) : null;
    const station = (report.bench === "partition" ? comparePartitionStation : compareCrowdStation)(report, base);
    console.log(formatStreamingComparison(station, report.bench));
    if (!base) console.log(`${PREFIX} no baseline at ${baseline} yet: add --update-baseline to record this run as it.`);
    return station.mismatch.length ? 2 : station.regressions.length ? 1 : 0;
  }
  if (FEATURE_BENCHES.includes(report.bench)) {
    // As the cluster station: the A/B gates need no baseline, the frame-time gate does.
    const base = existsSync(baseline) ? JSON.parse(readFileSync(baseline, "utf8")) : null;
    const station = compareFeatureStation(report, base);
    console.log(formatFeatureStationComparison(station, report.bench));
    if (!base) console.log(`${PREFIX} no baseline at ${baseline} yet: add --update-baseline to record this run as it.`);
    return station.mismatch.length ? 2 : station.regressions.length ? 1 : 0;
  }
  if (report.bench === "clusters") {
    // The station's A/B and triangle gates need no baseline; its frame-time gate does (skipped, with its reason, without).
    const base = existsSync(baseline) ? JSON.parse(readFileSync(baseline, "utf8")) : null;
    const station = compareStation(report, base);
    console.log(formatStationComparison(station));
    if (!base) console.log(`${PREFIX} no baseline at ${baseline} yet: add --update-baseline to record this run as it.`);
    return station.mismatch.length ? 2 : station.regressions.length ? 1 : 0;
  }
  if (!existsSync(baseline)) {
    console.log(`${PREFIX} no baseline at ${baseline} yet: add --update-baseline to record this run as it.`);
    return 0;
  }
  const result = compare(report, JSON.parse(readFileSync(baseline, "utf8")));
  console.log(formatComparison(result));
  return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(`${PREFIX} ${err.message}`);
      process.exitCode = 1;
    },
  );
}
