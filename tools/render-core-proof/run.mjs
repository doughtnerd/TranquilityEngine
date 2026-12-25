#!/usr/bin/env node
// The render core proof's runner (seam S5, S7): `node tools/render-core-proof/run.mjs [options]`.
//
// It measures the proof's first check in the way the project trusts: the two paths (the TypeScript renderer's extraction
// and caster feed, and the core's) INSIDE ONE PAGE, interleaved every --block frames by scripts/bench/CoreStation.ts
// through the public `Graphics.renderCore` switches, because separate page loads differ by 0.4 to 0.6 ms at the median on
// the reference machine and the pass rule is 1.0 ms. It calls into tools/nightcity-bench/run.mjs (export, server, browser,
// flags) and adds what that does not do: N page loads, an idle check before each, the page served cross-origin isolated,
// the result file of schema.mjs, a profiled run, a trace, and the scalar export.
//
// HEADLINE RUN (default): --runs N (5) page loads of the built player in a fresh browser each, one report each, written
// with their raw columns to <out>/raw/run-<k>.json and summarised into <out>/result.json (validated against schema.mjs).
// The profiler is off. --arms aa is the A/A run: both sides run the TypeScript path through exactly the same code, so the
// paired difference is the harness's noise floor (and, today, while the core does nothing, so is the ab run's).
//
//   node tools/render-core-proof/run.mjs --tier High --size 1920x1080 --browser msedge --arms aa
//   node tools/render-core-proof/run.mjs --tier High --size 1920x1080 --browser msedge --arms aa --shadows cascades
//   node tools/render-core-proof/run.mjs --tier High --size 1920x1080 --browser msedge --core-build scalar
//
// PROFILED RUN: --profile [ts|core|both] (default both): one page load per arm, the arm on both sides (arms=aa for ts,
// cc for core), with the CPU profiler on (a player built unminified with source maps, in its own export folder), writing
// <out>/profile-<arm>.json (PROFILE_SCHEMA: renderer CPU per frame-graph task, from the call tree) and the .cpuprofile
// beside it. The profiler's cost is in those numbers: they say where renderer CPU goes, never how much. It rebuilds
// dist/player/ as a profiling player (the next headline run rebuilds it back).
//
// TRACE: --trace records one page load's measured window as a Chromium trace (<out>/trace.json, open in Perfetto or
// chrome://tracing). The existing bench could not record one; this uses Playwright's own browser tracing, started at the
// first measured frame and stopped at the report. It covers the whole window, not just the p99 frame: the p99 frames are
// the longest main-thread tasks in it. Tracing changes the timing: its numbers are never used.
//
// SCALAR AGAINST SIMD (S7): --core-build scalar exports the player a second time into its own folder and replaces the
// core's wasm in it with test-results/render-core/scalar/ (built by `node native/render/build.mjs --scalar`). The result
// records which module the player carried (coreBuild) and its hash. Nothing loads the core's module today, so the export
// has none to replace: a scalar run then stops with that message.
//
// COLD PASSES: the first pass of the path is cold (first visits compile pipelines and stream assets: its p99 is 74 to 86 ms
// against about 30 ms later), and its slow frames land on whichever arm it started on, which showed in the A/A run as a p99
// difference of 2 to 14 ms and a p50 bias up to 0.3 ms. So the page runs --cold N whole passes (default 1) first, exactly
// as a measured pass runs and recorded by nobody, then the --pairs measured ones. The raw report says how many ran (`cold`);
// its columns and the result's per-pass numbers cover the measured passes only, and so do the CPU profile, the trace and the
// thread-busy window: they start at the page's line `core: frame 0 / N`, the first measured frame.
//
// The idle check (idle.mjs) refuses a busy machine (exit 3). Isolation (--isolation auto): COOP same-origin + COEP
// require-corp from this server, falling back to none, recorded in the result, when the page can't load with it.
//
// SEAM STATION (check 2): --station seam runs --runs N page loads of scripts/bench/SeamStation.ts, which alternates
// `Graphics.renderCore.cascades` off and on in balanced blocks inside the page (same options as above: --tier Low, or High
// with --shadows cascades; --arms aa pairs off against off, the A/A run), reads the three captures of each load, writes
// <out>/result.json (seam.mjs) and prints a line per criterion of check 2 with its number (PASS, FAIL or "not measurable yet").
//
//   node tools/render-core-proof/run.mjs --station seam --tier Low --size 1920x1080 --browser msedge --arms aa --runs 2
//   node tools/render-core-proof/run.mjs --station seam --tier Low --size 1920x1080 --browser msedge
//   node tools/render-core-proof/run.mjs --station seam --tier High --shadows cascades --size 1920x1080 --browser msedge
//
// WHICH SWITCHES (seam station): --flip names the switches the sides differ by (default cascades, check 2 as the plan states
// it; `all` is extraction, casterFeed and cascades together: the product's case, all on against all off, whose CPU line is
// labelled the combined case), --hold the switches held on on both sides (`--hold extraction,casterFeed` while cascades flips).
// Every switch neither names is off on both sides. The label, the result (`seam.switches`, `seam.sides`) and the printed
// header say which.
//
//   node tools/render-core-proof/run.mjs --station seam --tier High --shadows cascades --flip all
//   node tools/render-core-proof/run.mjs --station seam --tier High --shadows cascades --hold extraction,casterFeed
//
// CHECK 1'S PICTURE: a headline run of the core station asks the page for captures (`pictures=1`; --no-pictures to skip):
// after the measured passes, four fixed views of the path each captured with the ts arm, the core's and the ts arm again,
// saved as <out>/raw/run-<k>-v<i>-{ts,core,ts2}.png and compared with the seam's picture measure (picture.mjs): core against
// ts no worse than ts against itself. The result's `picture` and the summary's PASS/FAIL line say it.
//
// STAGE (B)'S GATE RUN (B14; rows.mjs, stage.mjs): --stage b runs every row, each sample at Low, Medium, High and Ultra
// (Night City and the tech demo), or those --rows names (a row such as nightcity-High, a sample, a tier, a comma list). A
// row is --control N control launches (1: the TypeScript path on both sides, the row's noise floor) then --runs N A/B page
// loads (5): the TypeScript builders' lists against the core's (`Graphics.renderCore`'s rows.mjs STAGE_B_LISTS, or --lists),
// interleaved every --block frames inside each page, `cascades` held on both arms where the tier draws them, the tier as the
// project defines it (nothing lowered). Every load has a time limit (--timeout, 12 minutes here); a row that fails is recorded
// with its reason and skipped (--retries N tries it again, at most 3). Before each load it prints where it is and about how
// long the rest will take. It writes <out>/<row>/<aa|ab>/result.json as each series ends, <out>/rows.json after every row
// (a stopped run keeps what it measured) and <out>/report.md at the end (report.mjs; `node tools/render-core-proof/report.mjs
// <out>` writes it again from what is there). Exit 0 when every row measured, 1 otherwise.
//
//   node tools/render-core-proof/run.mjs --stage b --browser msedge
//   node tools/render-core-proof/run.mjs --stage b --rows nightcity-High --browser msedge
//
// Options: --runs N (5), --station core|seam, --tier NAME (High), --size WxH (1920x1080), --browser msedge|chrome|chromium
// (msedge), --headless, --shadows vsm|cascades, --arms ab|aa, --core-build simd|scalar, --frames N (900: a pass of the
// path), --warmup N (120), --pairs N (4: measured passes of the path a page; even, so every frame is drawn by both arms), --cold N (1: unrecorded passes
// run first), --block N (30), --settle N (5), --label NAME, --out DIR, --reuse (keep the export), --port N, --isolation on|off|auto,
// --idle-warn / --idle-refuse BUSY_CORES, --no-idle-check, --profile, --trace, --timeout MIN, --scalar-dir DIR,
// --flip SWITCHES|all, --hold SWITCHES (seam station; on the core station, switches on on both arms), --no-pictures (core
// station), --sample NAME (core station: nightcity, techdemo), --lists SWITCHES (core station: what its core arm turns on),
// --stage proof|b, --rows ROWS, --control N, --retries N (stage b).
import { spawnSync } from "node:child_process";
import { cpus, platform, release, totalmem } from "node:os";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { benchQuery, contextOptions, exportBuild, launchBrowser, parseArgs, serve, stageProject } from "../nightcity-bench/run.mjs";
import { PROFILE_ENV, isMeasureStart, isReport, recordCpuProfile } from "../nightcity-bench/profile.mjs";
import { DEFAULT_SAMPLE, ISOLATION_HEADERS, benchArgv, buildResult, coreQuery, parseProofArgs, rowOptions, seamQuery, summaryLines, threadBusy, windowFrames } from "./lib.mjs";
import { rowPlan, selectRows } from "./rows.mjs";
import { loadsLeft, markRow, newStageIndex, reportProblem } from "./stage.mjs";
import { loadGuessSeconds, progressLine, remaining } from "./progress.mjs";
import { formatStageReport, readStageRun } from "./report.mjs";
import { buildSeamResult, criteriaLines, validateSeam } from "./seam.mjs";
import { coreCaptureLabels, coreView, pictureOf } from "./picture.mjs";
import { idleCheck } from "./idle.mjs";
import { PASS_METHOD, attributePasses } from "./passProfile.mjs";
import { validate, validateProfile, validateStageIndex } from "./schema.mjs";
import { applyScalarSwap, shippedCoreModule } from "./scalarSwap.mjs";
import { renderSourceHash } from "./sourceHash.mjs";
import { coreFallbackProblem } from "./coreGuard.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[render-core-proof]";
const BENCH_PREFIX = "[nightcity-bench]";
/** The seam station sends each capture as `[nightcity-capture] <label> <PNG data URL>` (SeamStation.ts). */
const CAPTURE_PREFIX = "[nightcity-capture]";
/** Chromium trace categories: the main thread's tasks and V8, the GPU process's work. */
const TRACE_CATEGORIES = ["-*", "devtools.timeline", "disabled-by-default-devtools.timeline", "v8", "blink.user_timing", "gpu"];
/** The isolation fallback: no report line at all after this long means the page never started. */
const FIRST_LINE_MS = 120_000;

class IsolationError extends Error {}

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The commit the run measured. */
function commitFacts() {
  const sha = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  return { sha, dirty: status === null ? null : status.length > 0 };
}

function machineFacts() {
  return { os: platform(), osRelease: release(), cpu: cpus()[0]?.model ?? "unknown", logicalCores: cpus().length, memoryGB: Math.round((totalmem() / 2 ** 30) * 10) / 10, node: process.version };
}

/** Export the player for this run into its own folder, with the scalar module swapped in for `--core-build scalar`. */
function prepareExport(o, kind) {
  const sample = o.sample ?? DEFAULT_SAMPLE;
  const { dir: project } = stageProject(sample);
  const out = join(root, "test-results/render-core", sample === DEFAULT_SAMPLE ? `player-${kind}` : `player-${sample}-${kind}`);
  exportBuild(project, out, o.reuse);
  let swap = null;
  if (kind === "scalar") {
    swap = applyScalarSwap(out, o.scalarDir, { sourceHash: renderSourceHash(join(root, "native/render")) });
    if (swap.problems.length) throw new Error(`the scalar export can't be made: ${swap.problems.join("; ")}`);
    console.log(`${PREFIX} scalar: replaced ${swap.replaced.map((r) => r.file).join(", ")} with ${o.scalarDir}'s module`);
  }
  return { out, project, coreModule: shippedCoreModule(out), swap };
}

function coreModuleFacts(found) {
  return found ? { shipped: true, file: found.file, sha256: found.sha256, bytes: found.bytes } : { shipped: false, file: null, sha256: null, bytes: null };
}

/**
 * One page load: open the bench page in a fresh browser, wait for the station's report. Returns the report and, for a
 * headline run, the main thread's busy time over the measured window (Performance.getMetrics, no profiler).
 * `extras`: `{ profile: file | null, trace: file | null, mapDirs }`.
 */
async function runPage(o, url, { profile = null, trace = null, mapDirs = [], isolated, lines = null }) {
  const bench = parseArgs(benchArgv(o)); // for the browser and the context's size
  const browser = await launchBrowser(bench);
  try {
    const context = await browser.newContext(contextOptions(bench));
    const page = await context.newPage();
    const cdp = profile || trace ? null : await context.newCDPSession(page);
    if (cdp) await cdp.send("Performance.enable");
    const rec = profile ? recordCpuProfile(page, profile, { mapDirs, log: (line) => console.log(line.replace(/^/gm, "  ")) }) : null;
    let startMetrics = null, endMetrics = null, tracing = null;
    let blocked = null;
    let sawLine = false;
    // A page that says the render core could not run for a renderer fails the load (coreGuard.mjs): both arms drew with the
    // TypeScript path, and a result from it would be a measurement of nothing.
    let failCore;
    const coreFailed = new Promise((_, fail) => (failCore = fail));
    coreFailed.catch(() => {});
    const report = new Promise((ok) => {
      page.on("console", (msg) => {
        const text = msg.text();
        const coreProblem = coreFallbackProblem(text);
        if (coreProblem) failCore(new Error(coreProblem));
        if (text.startsWith(BENCH_PREFIX)) sawLine = true;
        // The seam path (`lines`): its own console lines (the captures) and its own end of the measured window.
        if (lines) {
          if (lines.onLine(text)) sawLine = true;
          if (cdp && !endMetrics && lines.isEnd(text)) endMetrics = cdp.send("Performance.getMetrics").then((r) => r.metrics, () => null);
        }
        if (text.startsWith(`${BENCH_PREFIX} {`)) {
          if (cdp && !endMetrics) endMetrics = cdp.send("Performance.getMetrics").then((r) => r.metrics, () => null);
          const r = JSON.parse(text.slice(BENCH_PREFIX.length + 1));
          if (trace && tracing) tracing = tracing.then(() => browser.stopTracing());
          ok(r);
        } else if (text.startsWith(BENCH_PREFIX) || msg.type() === "error") console.log(`  page: ${text}`);
        if (isMeasureStart(text)) {
          if (cdp && !startMetrics) startMetrics = cdp.send("Performance.getMetrics").then((r) => r.metrics, () => null);
          if (trace && !tracing) tracing = browser.startTracing(page, { path: trace, categories: TRACE_CATEGORIES });
        }
      });
    });
    page.on("pageerror", (err) => console.log(`  page error: ${err.message}`));
    const failed = new Promise((_, fail) => {
      page.on("requestfailed", (req) => {
        const why = req.failure()?.errorText ?? "";
        if (isolated && /BLOCKED_BY_RESPONSE|COEP|CORP|CROSS_ORIGIN/i.test(why)) fail(new IsolationError(`${req.url()} was blocked: ${why}`));
      });
    });
    failed.catch(() => {}); // the race below handles it; keep Node from calling an early failure unhandled
    const hearing = new Promise((_, fail) => setTimeout(() => !sawLine && fail(new IsolationError(`no line from the bench page in ${FIRST_LINE_MS / 1000} s`)), FIRST_LINE_MS).unref());
    hearing.catch(() => {});
    const timeout = new Promise((_, fail) => setTimeout(() => fail(new Error(`no report after ${o.timeoutMin} minutes`)), o.timeoutMin * 60_000).unref());
    console.log(`${PREFIX} opening ${url.replace(/\?.*/, "")}?… ${isolated ? "(cross-origin isolated)" : "(not isolated)"}`);
    await page.goto(url);
    const r = await Promise.race([report, failed, coreFailed, timeout, isolated ? hearing : new Promise(() => {})]);
    let profiled = null;
    if (rec) profiled = await rec.finish({ modes: { core: { samples: windowFrames(r) } } });
    if (tracing) await tracing;
    const busy = cdp ? threadBusy(await startMetrics, await endMetrics, windowFrames(r)) : { msPerFrame: null, fraction: null };
    return { report: r, busy, profiled, version: browser.version() };
  } finally {
    await browser.close();
  }
}

class IdleRefused extends Error {}

/** The idle check before a run; exits the process (3) on a refusal, or, with `exit: false` (stage (b): the row fails and the run goes on), throws IdleRefused. */
async function checkIdle(o, { exit = true } = {}) {
  if (!o.idleCheck) return { level: "skipped", busyCores: null, message: "the idle check was skipped (--no-idle-check)" };
  const idle = await idleCheck({ warnAt: o.idleWarn, refuseAt: o.idleRefuse });
  console.log(`${PREFIX} ${idle.message}`);
  if (idle.level === "refuse") {
    if (!exit) throw new IdleRefused(`the idle check refused: ${idle.message}`);
    console.error(`${PREFIX} not starting: ${idle.message}`);
    process.exit(3);
  }
  return { level: idle.level, busyCores: idle.busyCores, message: idle.message };
}

/** The served bench page for these options. */
function pageUrl(base, o, arms) {
  return `${base}index.html?${benchQuery(parseArgs(benchArgv(o, arms)).page)}`;
}

async function headline(o) {
  const { out, coreModule } = prepareExport(o, o.coreBuild === "scalar" ? "scalar" : "simd");
  mkdirSync(join(o.out, "raw"), { recursive: true });
  let isolated = o.isolation !== "off";
  let fellBack = false, fallbackReason = null;
  let server = await serve(out, o.port, null, null, isolated ? ISOLATION_HEADERS : null);
  const runs = [];
  let version = "unknown";
  try {
    for (let k = 0; k < o.runs; k++) {
      const idle = await checkIdle(o);
      console.log(`${PREFIX} run ${k + 1} / ${o.runs} (arms ${o.arms}, core build ${o.coreBuild})`);
      let page, pictures;
      for (;;) {
        try {
          ({ page, pictures } = await coreLoad(o, k, `${pageUrl(server.url, o, o.arms)}${coreQuery(o)}`, isolated));
          break;
        } catch (err) {
          // Isolation broke the page on the very first load: say so, and measure without it, for every run.
          if (!(err instanceof IsolationError) || !isolated || o.isolation !== "auto" || k > 0) throw err;
          fellBack = true;
          fallbackReason = err.message;
          isolated = false;
          console.warn(`${PREFIX} cross-origin isolation broke the page (${err.message}): measuring without it`);
          await server.close();
          server = await serve(out, o.port, null, null, null);
        }
      }
      version = page.version;
      const file = `raw/run-${k}.json`;
      writeFileSync(join(o.out, file), JSON.stringify(page.report));
      if (page.report.software) console.warn(`${PREFIX} warning: the browser drew in SOFTWARE: these are not the GPU's numbers`);
      if (o.pictures && !pictures) console.warn(`${PREFIX} warning: the page took no captures (a station from before check 1's pictures?)`);
      runs.push({ report: page.report, file, idle, busy: page.busy, pictures });
    }
  } finally {
    await server.close().catch(() => {});
  }
  return finishHeadline(o, runs, version, coreModule, { requested: o.isolation, fellBack, reason: fallbackReason });
}

function finishHeadline(o, runs, version, found, isolation) {
  const result = buildResult(
    {
      label: o.label,
      generated: new Date().toISOString(),
      commit: commitFacts(),
      machine: machineFacts(),
      browser: { name: o.browser, version, headless: o.headless },
      options: o,
      coreBuild: o.coreBuild,
      coreModule: coreModuleFacts(found),
      isolation,
    },
    runs,
  );
  const file = join(o.out, "result.json");
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  console.log(`\n${summaryLines(result).join("\n")}\n${PREFIX} result written: ${file}`);
  const problems = validate(result);
  if (problems.length) {
    console.error(`${PREFIX} the result does not fit schema.mjs:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (o.arms === "aa") console.log(`${PREFIX} A/A run: the paired difference above is the harness's noise floor (both sides ran the TypeScript path).`);
  return 0;
}

/** The profiled run(s): one page load per arm with the profiler on; writes profile-<arm>.json and the .cpuprofile. */
async function profiled(o) {
  process.env[PROFILE_ENV] = "1"; // an unminified player with source maps (profile.mjs), exported to its own folder
  const { out } = prepareExport(o, o.coreBuild === "scalar" ? "scalar" : "profile");
  mkdirSync(o.out, { recursive: true });
  const arms = o.profile === "both" ? ["ts", "core"] : [o.profile];
  const server = await serve(out, o.port, null, null, o.isolation !== "off" ? ISOLATION_HEADERS : null);
  try {
    for (const arm of arms) {
      await checkIdle(o);
      const armsMode = arm === "ts" ? "aa" : "cc";
      const cpuprofile = `profile-${arm}.cpuprofile`;
      console.log(`${PREFIX} profiled run: the ${arm} arm on both sides (arms=${armsMode}), profiler ON: these numbers are not headline numbers`);
      const page = await runPage(o, pageUrl(server.url, o, armsMode), { profile: join(o.out, cpuprofile), mapDirs: [out, join(root, "dist/player")], isolated: o.isolation !== "off" });
      const profile = JSON.parse(readFileSync(join(o.out, cpuprofile), "utf8"));
      const frames = windowFrames(page.report);
      const attributed = attributePasses(profile, frames);
      const nulls = {};
      if (!attributed.roots) nulls.frameGraphMsPerFrame = nulls.outsideMsPerFrame = "FrameGraph.execute was not found in the profile: the player was not built with source maps, or the frame graph's loop moved";
      const file = {
        schema: "render-core-proof-profile",
        version: 1,
        generated: new Date().toISOString(),
        label: o.label,
        profiler: "on",
        armsMode,
        tier: page.report.tier,
        frames,
        commit: commitFacts(),
        cpuprofile,
        method: PASS_METHOD,
        perPass: attributed.perPass,
        frameGraphMsPerFrame: attributed.frameGraphMsPerFrame,
        outsideMsPerFrame: attributed.outsideMsPerFrame,
        nulls,
      };
      const problems = validateProfile(file);
      writeFileSync(join(o.out, `profile-${arm}.json`), JSON.stringify(file, null, 2) + "\n");
      console.log(`${PREFIX} profile written: ${join(o.out, `profile-${arm}.json`)}${problems.length ? `\n  does not fit PROFILE_SCHEMA: ${problems.join("; ")}` : ""}`);
      for (const p of attributed.perPass.slice(0, 12)) console.log(`  ${p.msPerFrame.toFixed(3).padStart(8)} ms/frame  ${(p.share * 100).toFixed(1).padStart(5)} %  ${p.task}`);
      if (problems.length) return 1;
    }
  } finally {
    await server.close();
  }
  return 0;
}

/** The trace run: one page load with the browser's own tracing on the measured window. */
async function traced(o) {
  const { out } = prepareExport(o, o.coreBuild === "scalar" ? "scalar" : "simd");
  mkdirSync(o.out, { recursive: true });
  const server = await serve(out, o.port, null, null, o.isolation !== "off" ? ISOLATION_HEADERS : null);
  try {
    await checkIdle(o);
    const trace = join(o.out, "trace.json");
    console.log(`${PREFIX} trace run (the browser's tracing is on: not a headline run)`);
    const page = await runPage(o, pageUrl(server.url, o, o.arms), { trace, isolated: o.isolation !== "off" });
    writeFileSync(join(o.out, "trace-run-report.json"), JSON.stringify(page.report));
    console.log(`${PREFIX} trace written: ${trace} (open in Perfetto or chrome://tracing; the long main-thread tasks in it are the p99 frames)`);
  } finally {
    await server.close();
  }
  return 0;
}

/** Decode a PNG file to raw 8-bit colour pixels for picture.mjs's comparison (sharp, a dev dependency the repository already has). */
async function decodePng(file) {
  const { default: sharp } = await import("sharp");
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels: info.channels, data };
}

/**
 * The page's capture lines (`[nightcity-capture] <label> <PNG data URL>`, benchCapture.ts), collected by label, and the end
 * of its measured window (`endLine`: the thread-busy reading is taken there, before the captures' frames).
 */
function captureLines(endLine) {
  const shots = new Map();
  const lines = {
    onLine(text) {
      if (!text.startsWith(`${CAPTURE_PREFIX} `)) return false;
      const rest = text.slice(CAPTURE_PREFIX.length + 1);
      const at = rest.indexOf(" ");
      shots.set(rest.slice(0, at), rest.slice(at + 1));
      return true;
    },
    isEnd: (text) => text === endLine,
  };
  return { shots, lines };
}

/**
 * One view's picture: its three captures (`labels`: `{ off, on, off2 }` → the page's labels) saved as
 * <out>/raw/run-<k>-<label>.png, decoded and compared (picture.mjs `pictureOf`).
 */
async function pictureFrom(o, k, shots, labels) {
  const images = {};
  for (const [key, label] of Object.entries(labels)) {
    const data = shots.get(label);
    if (!data?.startsWith("data:image/png;base64,")) {
      images[key] = null;
      continue;
    }
    const file = join(o.out, "raw", `run-${k}-${label}.png`);
    writeFileSync(file, Buffer.from(data.split(",")[1], "base64"));
    images[key] = await decodePng(file).catch((err) => {
      console.warn(`${PREFIX} ${file} could not be decoded: ${err.message}`);
      return null;
    });
  }
  try {
    return pictureOf(images);
  } catch (err) {
    return { ok: false, why: err.message, onVsOff: null, baseline: null };
  }
}

/** One seam page load: the report, the captures it sent saved as <out>/raw/run-<k>-<label>.png, and the picture numbers. */
async function seamLoad(o, k, url, isolated) {
  const { shots, lines } = captureLines(`${BENCH_PREFIX} seam: measured`);
  const page = await runPage(o, url, { isolated, lines });
  const picture = await pictureFrom(o, k, shots, { off: "off", on: "on", off2: "off2" });
  return { page, picture };
}

/** One check 1 page load: the report and, when the station took them, each view's picture (`coreView`s), the PNGs under raw/. */
async function coreLoad(o, k, url, isolated) {
  const { shots, lines } = captureLines(`${BENCH_PREFIX} core: measured`);
  const page = await runPage(o, url, { isolated, lines });
  const views = page.report.captureViews ?? [];
  const pictures = [];
  for (const [i, at] of views.entries()) pictures.push(coreView(at, await pictureFrom(o, k, shots, coreCaptureLabels(i))));
  for (const c of page.report.captures ?? []) if (!c.ok) console.warn(`${PREFIX} the capture ${c.label} was blank after ${c.tries} tries`);
  const calls = (page.report.captures ?? []).map((c) => `${c.label} ${c.drawCalls}`).join(", ");
  if (calls) console.log(`${PREFIX} draw calls in the captured frames: ${calls}`);
  return { page, pictures: views.length ? pictures : null };
}

/**
 * The seam station (check 2): --runs page loads of the built player, each running SeamStation.ts's schedule (the switch
 * `Graphics.renderCore.cascades` off and on in balanced blocks inside the page), the raw reports and the three captures of
 * each saved under <out>/raw/, the result in <out>/result.json (seam.mjs: check 1's shape with a `seam` section), and a
 * line a criterion on the terminal. `--arms aa` runs off against off (the A/A run: the noise floor).
 */
async function seam(o) {
  const { out, coreModule } = prepareExport(o, "simd");
  mkdirSync(join(o.out, "raw"), { recursive: true });
  let isolated = o.isolation !== "off";
  let fellBack = false, fallbackReason = null;
  let server = await serve(out, o.port, null, null, isolated ? ISOLATION_HEADERS : null);
  const runs = [];
  let version = "unknown";
  try {
    for (let k = 0; k < o.runs; k++) {
      const idle = await checkIdle(o);
      console.log(`${PREFIX} seam load ${k + 1} / ${o.runs} (arms ${o.arms}, tier ${o.tier}${o.shadows ? `, shadows=${o.shadows}` : ""}, flip ${o.flip.join(",")}${o.hold.length ? `, hold ${o.hold.join(",")}` : ""})`);
      let loaded;
      for (;;) {
        try {
          loaded = await seamLoad(o, k, `${pageUrl(server.url, o, "ab")}${seamQuery(o)}`, isolated);
          break;
        } catch (err) {
          if (!(err instanceof IsolationError) || !isolated || o.isolation !== "auto" || k > 0) throw err;
          fellBack = true;
          fallbackReason = err.message;
          isolated = false;
          console.warn(`${PREFIX} cross-origin isolation broke the page (${err.message}): measuring without it`);
          await server.close();
          server = await serve(out, o.port, null, null, null);
        }
      }
      const { page, picture } = loaded;
      version = page.version;
      const file = `raw/run-${k}.json`;
      writeFileSync(join(o.out, file), JSON.stringify(page.report));
      if (page.report.implemented === false) throw new Error(`the page ran an old seam station: ${page.report.reason}`);
      if (page.report.software) console.warn(`${PREFIX} warning: the browser drew in SOFTWARE: these are not the GPU's numbers`);
      if (JSON.stringify([page.report.flip ?? ["cascades"], page.report.hold ?? []]) !== JSON.stringify([o.flip, o.hold])) throw new Error(`the page flipped ${page.report.flip ?? "cascades (an old station)"} and held ${page.report.hold ?? "nothing"}, not --flip ${o.flip} --hold ${o.hold.join(",") || "none"}`);
      if (!page.report.cascadesAtCreation) console.warn(`${PREFIX} warning: the page did not turn the cascades switch on before the World was made: the on side may be off`);
      runs.push({ report: page.report, file, idle, busy: page.busy, picture });
    }
  } finally {
    await server.close().catch(() => {});
  }
  const result = buildSeamResult(
    {
      label: o.label,
      generated: new Date().toISOString(),
      commit: commitFacts(),
      machine: machineFacts(),
      browser: { name: o.browser, version, headless: o.headless },
      options: o,
      coreBuild: o.coreBuild,
      coreModule: coreModuleFacts(coreModule),
      isolation: { requested: o.isolation, fellBack, reason: fallbackReason },
    },
    runs,
  );
  const file = join(o.out, "result.json");
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  console.log(`\n${criteriaLines(result).join("\n")}\n${PREFIX} result written: ${file}`);
  if (o.arms === "aa") console.log(`${PREFIX} A/A run: the differences above are the harness's noise floor (both sides ran with the switch off).`);
  const problems = [...validateSeam(result)];
  if (problems.length) {
    console.error(`${PREFIX} the result does not fit seam.mjs:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  return 0;
}

/**
 * Stage (b)'s rows (B14's gate run; stage.mjs has the plan and the rules): a row at a time, its control launch(es) and its
 * A/B loads, each series' result written as it ends and the index (`<out>/rows.json`) after every row, then the report
 * (`<out>/report.md`, report.mjs). A row that fails is recorded with its reason and skipped. Returns 0 when every row
 * measured, 1 otherwise.
 */
async function stageB(o) {
  mkdirSync(o.out, { recursive: true });
  const started = Date.now();
  const rows = selectRows(o.rows);
  // Each row's plan from its sample's project (rows.mjs: the tier's cascades decide the held switch; the page checks it drew them).
  const plans = rows.map((row) => {
    try {
      return rowPlan(row, JSON.parse(readFileSync(join(root, "samples", row.sample, "project.json"), "utf8")), o.lists);
    } catch (err) {
      return { ...row, hold: [], why: `the row could not be planned: ${err.message}` };
    }
  });
  let index = newStageIndex({ generated: new Date().toISOString(), commit: commitFacts(), lists: o.lists, runs: o.runs, control: o.control }, plans);
  const writeIndex = () => {
    const problems = validateStageIndex(index);
    if (problems.length) console.error(`${PREFIX} the index does not fit schema.mjs:\n  ${problems.join("\n  ")}`);
    writeFileSync(join(o.out, "rows.json"), JSON.stringify(index, null, 2) + "\n");
  };
  const unplanned = plans.filter((p) => p.why);
  for (const p of unplanned) index = markRow(index, p.id, { status: "failed" }, new Date().toISOString());
  writeIndex();
  const loadSeconds = [];
  const guess = loadGuessSeconds(o);
  console.log(`${PREFIX} stage (b): ${plans.length} row(s), ${o.control} control and ${o.runs} A/B page load(s) a row; the core arm turns on ${o.lists.join(", ")}; results in ${o.out}`);
  console.log(`${PREFIX} ${progressLine({ row: 0, rows: plans.length, id: "(start)", what: "exporting", load: 0, loads: 0 }, 0, remaining([], loadsLeft(index, o), guess))}`);
  const exports = new Map(); // sample → { out, coreModule } or { error }
  const planned = plans.filter((p) => !p.why);
  for (const [i, plan] of planned.entries()) {
    const rowStart = Date.now();
    let tries = 0, why = null, files = { ab: null, aa: null };
    if (!exports.has(plan.sample)) {
      try {
        exports.set(plan.sample, prepareExport({ ...o, sample: plan.sample }, o.coreBuild === "scalar" ? "scalar" : "simd"));
      } catch (err) {
        exports.set(plan.sample, { error: err.message });
      }
    }
    const made = exports.get(plan.sample);
    while (made.error === undefined && tries <= o.retries) {
      tries++;
      why = null;
      files = { ab: null, aa: null };
      try {
        let doneHere = 0;
        const progress = (what, load, loads) => {
          const left = remaining(loadSeconds, loadsLeft(index, o, doneHere), guess);
          console.log(`${PREFIX} ${progressLine({ row: i + 1 + unplanned.length, rows: plans.length, id: plan.id, what, load, loads }, (Date.now() - started) / 1000, left)}${tries > 1 ? ` (try ${tries} of ${o.retries + 1})` : ""}`);
        };
        const count = () => doneHere++;
        if (o.control > 0) files.aa = await stageSeries(rowOptions(o, plan, "aa"), plan, made, { progress, count, loadSeconds, what: "control (A/A)" });
        files.ab = await stageSeries(rowOptions(o, plan, "ab"), plan, made, { progress, count, loadSeconds, what: "A/B" });
      } catch (err) {
        why = err.message;
        console.warn(`${PREFIX} row ${plan.id} failed (try ${tries} of ${o.retries + 1}): ${why}`);
      }
      if (!why) break;
    }
    if (made.error !== undefined) why = `the ${plan.sample} player could not be exported: ${made.error}`;
    const rel = (file) => (file ? relative(o.out, file).replace(/\\/g, "/") : null);
    index = markRow(index, plan.id, { status: why ? "failed" : "measured", why, tries, seconds: Math.round((Date.now() - rowStart) / 100) / 10, ab: rel(files.ab), aa: rel(files.aa) }, new Date().toISOString());
    writeIndex(); // after every row: a stopped run keeps what it measured
  }
  const report = formatStageReport(readStageRun(o.out));
  writeFileSync(join(o.out, "report.md"), report);
  const failed = index.rows.filter((r) => r.status !== "measured");
  console.log(`${PREFIX} stage (b) done in ${Math.round((Date.now() - started) / 60000)} min: ${index.rows.length - failed.length} row(s) measured, ${failed.length} not${failed.length ? ` (${failed.map((r) => r.id).join(", ")})` : ""}. Index ${join(o.out, "rows.json")}, report ${join(o.out, "report.md")}`);
  return failed.length ? 1 : 0;
}

/**
 * One series of a stage (b) row (its control or its A/B loads, `ro` from lib.mjs `rowOptions`): `ro.runs` page loads on the
 * sample's export, each checked against the row (stage.mjs `reportProblem`) before it is kept, the raw reports under
 * `ro.out/raw/`, the result (schema.mjs, version 5) in `ro.out/result.json`. Returns the result's path; throws on a failed,
 * refused or timed-out load (the row fails).
 */
async function stageSeries(ro, plan, made, { progress, count, loadSeconds, what }) {
  mkdirSync(join(ro.out, "raw"), { recursive: true });
  rmSync(join(ro.out, "result.json"), { force: true });
  let isolated = ro.isolation !== "off";
  let fellBack = false, fallbackReason = null;
  let server = await serve(made.out, ro.port, null, null, isolated ? ISOLATION_HEADERS : null);
  const runs = [];
  let version = "unknown";
  try {
    for (let k = 0; k < ro.runs; k++) {
      progress(what, k + 1, ro.runs);
      const t0 = Date.now();
      const idle = await checkIdle(ro, { exit: false });
      let page, pictures;
      try {
        ({ page, pictures } = await coreLoad(ro, k, `${pageUrl(server.url, ro, ro.arms)}${coreQuery(ro)}`, isolated));
      } catch (err) {
        // Isolation broke the page on the series' first load: measure without it, once (a second failure fails the row).
        if (!(err instanceof IsolationError) || !isolated || ro.isolation !== "auto" || k > 0) throw err;
        fellBack = true;
        fallbackReason = err.message;
        isolated = false;
        console.warn(`${PREFIX} cross-origin isolation broke the page (${err.message}): measuring without it`);
        await server.close();
        server = await serve(made.out, ro.port, null, null, null);
        ({ page, pictures } = await coreLoad(ro, k, `${pageUrl(server.url, ro, ro.arms)}${coreQuery(ro)}`, isolated));
      } finally {
        loadSeconds.push((Date.now() - t0) / 1000);
        count();
      }
      const file = `raw/run-${k}.json`;
      writeFileSync(join(ro.out, file), JSON.stringify(page.report));
      const problem = reportProblem(page.report, plan);
      if (problem) throw new Error(problem);
      if (page.report.software) throw new Error("the browser drew in SOFTWARE: these would not be the GPU's numbers");
      version = page.version;
      runs.push({ report: page.report, file, idle, busy: page.busy, pictures });
    }
  } finally {
    await server.close().catch(() => {});
  }
  const result = buildResult({ label: ro.label, generated: new Date().toISOString(), commit: commitFacts(), machine: machineFacts(), browser: { name: ro.browser, version, headless: ro.headless }, options: ro, coreBuild: ro.coreBuild, coreModule: coreModuleFacts(made.coreModule), isolation: { requested: ro.isolation, fellBack, reason: fallbackReason } }, runs);
  const file = join(ro.out, "result.json");
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  console.log(`\n${summaryLines(result).join("\n")}\n${PREFIX} result written: ${file}`);
  const problems = validate(result);
  if (problems.length) throw new Error(`the result does not fit schema.mjs: ${problems.join("; ")}`);
  return file;
}

export async function main(argv) {
  let o;
  try {
    o = parseProofArgs(argv, root);
    parseArgs(benchArgv(o)); // the bench's own check of the page flags
  } catch (err) {
    console.error(`${PREFIX} ${err.message} (--help lists the options)`);
    return 2;
  }
  if (o.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\nimport ")[0].replace(/^#!.*\n/, "").replace(/^\/\/ ?/gm, ""));
    return 0;
  }
  if (o.stage === "b") return stageB(o);
  rmSync(join(o.out, "result.json"), { force: true });
  if (o.station === "seam") return seam(o);
  if (o.mode === "profile") return profiled(o);
  if (o.mode === "trace") return traced(o);
  return headline(o);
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
