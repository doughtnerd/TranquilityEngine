// The proof harness's pure parts: its command line, the page's flags it builds, the thread-busy arithmetic, and the
// assembly of the result file (schema.mjs) from the station's raw reports. No browser, no file, no clock here, so the
// unit tests (lib.test.mjs) drive all of it. tools/render-core-proof/run.mjs does the I/O.
import { join } from "node:path";
import { IDLE_REFUSE_CORES, IDLE_WARN_CORES } from "./idle.mjs";
import { corePictureLines, summarizeCorePictures } from "./picture.mjs";
import { nullPaths } from "./schema.mjs";
import { aggregateArm, aggregatePaired, pairedDifference, summarizeArm } from "./stats.mjs";

/** `Graphics.renderCore`'s three developer switches (ADR 0829), in the order they are named. */
export const RENDER_CORE_SWITCHES = ["extraction", "casterFeed", "cascades"];

/** A `--flip` or `--hold` value as switch names: `all` is the three, `none` (hold only) none, else a comma list. Throws on an unknown name. */
export function switchList(flag, value) {
  if (value === "all") return [...RENDER_CORE_SWITCHES];
  if (value === "none") return [];
  const names = value.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = names.filter((n) => !RENDER_CORE_SWITCHES.includes(n));
  if (bad.length) throw new Error(`${flag} names switches of ${RENDER_CORE_SWITCHES.join(", ")} (or all): not ${bad.join(", ")}`);
  return RENDER_CORE_SWITCHES.filter((s) => names.includes(s));
}

/** The headers that make a page cross-origin isolated (`performance.now()` is then fine-grained): the bench's own server sends them. */
export const ISOLATION_HEADERS = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" };

/** Runs a headline result is made of by default (one page load, both arms inside, is one run of each arm). */
export const DEFAULT_RUNS = 5;

/**
 * The runner's command line. Throws on a bad one. `root`: the repository root (the output folders are under it).
 * Returns the options and `benchArgv`: the arguments for tools/nightcity-bench/run.mjs's own `parseArgs`, which checks
 * the page's flags and gives the query (so the two tools can't disagree about a flag).
 */
export function parseProofArgs(argv, root = ".") {
  const o = {
    runs: DEFAULT_RUNS, station: "core", tier: "High", size: "1920x1080", browser: "msedge", headless: false, shadows: null, arms: "ab", coreBuild: "simd",
    frames: 900, warmup: 120, pairs: 4, cold: 1, block: 30, settle: 5, label: null, out: null, reuse: false, port: 0, isolation: "auto",
    idleWarn: IDLE_WARN_CORES, idleRefuse: IDLE_REFUSE_CORES, idleCheck: true, profile: null, trace: false, timeoutMin: 30, scalarDir: join(root, "test-results/render-core/scalar"), help: false,
    flip: null, hold: null, pictures: true,
  };
  const whole = (a, v, min) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`${a} is a whole number from ${min}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--runs") o.runs = whole(a, value(), 1);
    else if (a === "--station") o.station = value();
    else if (a === "--tier") o.tier = value();
    else if (a === "--size") o.size = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--headless") o.headless = true;
    else if (a === "--shadows") o.shadows = value();
    else if (a === "--arms") o.arms = value();
    else if (a === "--core-build") o.coreBuild = value();
    else if (a === "--frames") o.frames = whole(a, value(), 2);
    else if (a === "--warmup") o.warmup = whole(a, value(), 0);
    else if (a === "--pairs") o.pairs = whole(a, value(), 1);
    else if (a === "--cold") o.cold = whole(a, value(), 0);
    else if (a === "--block") o.block = whole(a, value(), 2);
    else if (a === "--settle") o.settle = whole(a, value(), 0);
    else if (a === "--label") o.label = value();
    else if (a === "--out") o.out = value();
    else if (a === "--reuse") o.reuse = true;
    else if (a === "--port") o.port = whole(a, value(), 0);
    else if (a === "--isolation") o.isolation = value();
    else if (a === "--idle-warn") o.idleWarn = Number(value());
    else if (a === "--idle-refuse") o.idleRefuse = Number(value());
    else if (a === "--no-idle-check") o.idleCheck = false;
    else if (a === "--profile") o.profile = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "both";
    else if (a === "--trace") o.trace = true;
    else if (a === "--timeout") o.timeoutMin = whole(a, value(), 1);
    else if (a === "--scalar-dir") o.scalarDir = value();
    else if (a === "--flip") o.flip = switchList(a, value());
    else if (a === "--hold") o.hold = switchList(a, value());
    else if (a === "--no-pictures") o.pictures = false;
    else if (a === "-h" || a === "--help") o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!["core", "seam"].includes(o.station)) throw new Error("--station is core or seam");
  if (!["ab", "aa"].includes(o.arms)) throw new Error("--arms is ab (ts against core) or aa (the TypeScript path on both sides: the A/A run)");
  if (!["simd", "scalar"].includes(o.coreBuild)) throw new Error("--core-build is simd or scalar");
  if (!["on", "off", "auto"].includes(o.isolation)) throw new Error("--isolation is on, off or auto (on, falling back to off when it breaks the page)");
  if (o.shadows !== null && !["vsm", "cascades"].includes(o.shadows)) throw new Error("--shadows is vsm or cascades (a fixed setting for both arms)");
  if (!/^\d+x\d+$/i.test(o.size)) throw new Error("--size is WxH, such as 1920x1080");
  if (o.profile !== null && !["ts", "core", "both"].includes(o.profile)) throw new Error("--profile is ts, core or both (the arm to profile; default both)");
  if (o.profile !== null && o.trace) throw new Error("--profile and --trace are separate runs: the profiler and the trace each change the timing");
  if ((o.profile !== null || o.trace) && o.arms === "aa") throw new Error("--arms aa belongs to the headline run: --profile picks the arm itself");
  if (!(o.idleWarn > 0) || !(o.idleRefuse >= o.idleWarn)) throw new Error("--idle-warn and --idle-refuse are busy cores, the refusal at least the warning");
  if (o.block <= o.settle) throw new Error("--block must be larger than --settle: every block would be discarded");
  if (o.pairs % 2 !== 0) throw new Error("--pairs is even: the arms swap halves of the path each pass, so an odd count leaves one arm a half more");
  if (o.station === "core" && o.frames < o.block) throw new Error("--frames (a pass of the path) must be at least --block");
  if (o.frames % o.block !== 0) throw new Error("--frames is a whole number of --block: a short last block would give one arm more of the path's end");
  if ((o.flip !== null || o.hold !== null) && o.station !== "seam") throw new Error("--flip and --hold belong to --station seam (check 1's station flips extraction and casterFeed together)");
  if (o.flip !== null && !o.flip.length) throw new Error("--flip names at least one switch");
  o.flip ??= ["cascades"];
  o.hold ??= [];
  const both = o.flip.filter((s) => o.hold.includes(s));
  if (both.length) throw new Error(`a switch can't both flip and be held: ${both.join(", ")}`);
  o.mode = o.profile !== null ? "profile" : o.trace ? "trace" : "headline";
  // The seam's switches name the label only when they are not check 2's own (cascades alone), so the default label is unchanged.
  const defaultFlip = o.flip.length === 1 && o.flip[0] === "cascades" && !o.hold.length;
  const switches = o.station !== "seam" || defaultFlip ? [] : [`flip-${o.flip.length === 3 ? "all" : o.flip.join("+")}`, ...(o.hold.length ? [`hold-${o.hold.join("+")}`] : [])];
  o.label ??= [o.station === "seam" ? `seam-${o.arms}` : o.arms, o.tier, ...(o.shadows ? [o.shadows] : []), ...switches, o.coreBuild, o.size].join("-");
  o.out = o.out ?? join(root, "test-results/render-core/p6", o.label);
  return o;
}

/** The frames of a page's measured window (every measured pass; the cold passes come before it): what the profile, the trace and the thread-busy time cover. */
export function windowFrames(report) {
  return report.pairs * report.framesPerPair;
}

/** The arguments for tools/nightcity-bench/run.mjs's `parseArgs` for one page of the run (`arms`: ab, aa or cc). */
export function benchArgv(o, arms = o.arms) {
  const args = ["--open", "--browser", o.browser, "--station", o.station, "--tier", o.tier, "--size", o.size, "--modes", "native", "--no-compare", "--port", String(o.port), "--timeout", String(o.timeoutMin)];
  if (o.headless) args.push("--headless");
  if (o.shadows) args.push("--shadows", o.shadows);
  if (o.station === "core") args.push("--frames", String(o.frames), "--warmup", String(o.warmup), "--pairs", String(o.pairs), "--cold", String(o.cold), "--block", String(o.block), "--settle", String(o.settle), "--arms", arms);
  // The seam station's `block`, `cold` and `arms` are not the bench runner's flags for it (they belong to --station core there):
  // run.mjs's seam path appends them to the page's query itself (`seamQuery`).
  else if (o.station === "seam") args.push("--frames", String(o.frames), "--warmup", String(o.warmup), "--pairs", String(o.pairs), "--settle", String(o.settle));
  return args;
}

/** The seam station's page flags the bench runner's own `parseArgs` does not take: appended to the query it builds. */
export function seamQuery(o) {
  const flip = o.flip ?? ["cascades"], hold = o.hold ?? [];
  const switches = flip.length === 1 && flip[0] === "cascades" && !hold.length ? "" : `&flip=${flip.join(",")}${hold.length ? `&hold=${hold.join(",")}` : ""}`;
  return `&block=${o.block}&cold=${o.cold}&arms=${o.arms}${switches}`;
}

/** The core station's page flags the bench runner's own `parseArgs` does not take: `pictures=1` asks for check 1's captures (a headline run only: the profile and the trace stop at the report, which follows the captures). */
export function coreQuery(o) {
  return o.pictures && o.mode === "headline" ? "&pictures=1" : "";
}

// --- Thread-busy time ------------------------------------------------------------------------------------------------------

/** A CDP `Performance.getMetrics` list (`[{ name, value }]`, seconds) as an object. */
function metricMap(metrics) {
  return Object.fromEntries((metrics ?? []).map((m) => [m.name, m.value]));
}

/**
 * The page's main thread's busy time over the measured window, from two `Performance.getMetrics` readings (CDP, no
 * profiler): TaskDuration is the cumulative time of the main thread's tasks. Per measured frame (`frames`: the window's
 * frames, both arms) and as a share of the window's wall clock. Nulls when either reading is missing.
 */
export function threadBusy(start, end, frames) {
  const a = metricMap(start), b = metricMap(end);
  const task = b.TaskDuration - a.TaskDuration, wall = b.Timestamp - a.Timestamp;
  if (!(Number.isFinite(task) && task >= 0) || !(frames > 0)) return { msPerFrame: null, fraction: null };
  return { msPerFrame: (task * 1000) / frames, fraction: Number.isFinite(wall) && wall > 0 ? task / wall : null };
}

// --- The result ------------------------------------------------------------------------------------------------------------

const NO_PICTURES = "no captures of check 1's arms were taken (--no-pictures, a profiled or traced run, a station from before them, or a seam result: its pictures are in seam.picture)";
const BUSY_REASON ="the two arms share one page, so the main thread's busy time is the page's (perRun[].threadBusy), not an arm's";
/** Why a field is null, by schema path (schema.mjs); a null path not listed here gets `NO_VALUE`. */
const NULL_REASONS = {
  "perRun[].arms.<arm>.threadBusyMsPerFrame": BUSY_REASON,
  "arms.<arm>.threadBusyMsPerFrame": BUSY_REASON,
  "perRun[].arms.<arm>.gpuMs": "the adapter gave no GPU timestamps (software rendering, WebGL2, or a browser without timestamp queries)",
  "arms.<arm>.gpuMs": "the adapter gave no GPU timestamps (software rendering, WebGL2, or a browser without timestamp queries)",
  "perRun[].threadBusy.msPerFrame": "the browser gave no Performance.getMetrics TaskDuration for the measured window",
  "perRun[].threadBusy.fraction": "the browser gave no Performance.getMetrics TaskDuration for the measured window",
  "perRun[].idle.busyCores": "the idle check was skipped (--no-idle-check) or could not read the CPU",
  "fixed.shadows": "no --shadows: both arms followed the tier's setting",
  size: "no --size: the page's own size",
  scene: "the page did not report a scene name",
  "commit.sha": "git did not answer in the working directory",
  "commit.dirty": "git did not answer in the working directory",
  "coreModule.file": "the export carries no myco_render*.wasm: nothing loads the core's module yet",
  "coreModule.sha256": "the export carries no myco_render*.wasm: nothing loads the core's module yet",
  "coreModule.bytes": "the export carries no myco_render*.wasm: nothing loads the core's module yet",
  "isolation.reason": "isolation held: there was nothing to explain",
  "perRun[].pictures": NO_PICTURES,
  picture: NO_PICTURES,
  "perRun[].pictures[].why": "the view's three captures were read and compared: nothing to explain",
  "perRun[].pictures[].coreVsTs": "a capture of the view was missing or blank (its `why` says which)",
  "perRun[].pictures[].baseline": "a capture of the view was missing or blank (its `why` says which)",
  "picture.views[].why": "every load compared the view under arms ab: nothing to explain",
  "picture.views[].coreVsTs": "a load lost a capture of the view (its `why` says which)",
  "picture.views[].baseline": "a load lost a capture of the view (its `why` says which)",
  "picture.views[].baselineMax": "a load lost a capture of the view (its `why` says which)",
};
const NO_VALUE = "no sampled frame carried a value";
/** The reason of a spread's standard deviation when the result has one run: one value has no spread. */
const SINGLE_RUN = "a single run has no spread (--runs 1): a standard deviation needs at least two runs";

/**
 * The result file from the runs. `ctx`: `{ label, generated (ISO), commit: { sha, dirty }, machine, browser, options (the
 * parsed command line), coreBuild, coreModule: { shipped, file, sha256, bytes }, isolation: { requested, fellBack,
 * reason } }` and `runs`: one `{ report (the station's CoreStationReport), file (its path relative to the result), idle, busy
 * (threadBusy's) }` each. Returns the object schema.mjs describes (the caller validates it).
 */
export function buildResult(ctx, runs) {
  if (!runs.length) throw new Error("no run to make a result of");
  const first = runs[0].report;
  // One result is one configuration: a page that came up on another adapter, tier, size or schedule is another result.
  const same = (r) => JSON.stringify([r.backend, r.adapter, r.software, r.tier, r.size ?? null, r.scene ?? null, r.shadows ?? null, r.upscaling, r.dynamic, r.path, r.warmup, r.settle, r.block, r.cold, r.pairs, r.framesPerPair, r.arms]);
  const odd = runs.findIndex(({ report }) => same(report) !== same(first));
  if (odd > 0) throw new Error(`run ${odd} ran another configuration than run 0 (adapter, tier, size, fixed settings or schedule): ${same(runs[odd].report)} against ${same(first)}`);
  const perRun = runs.map(({ report, file, idle, busy, pictures }, index) => {
    const ts = summarizeArm(report.slots.ts);
    const core = summarizeArm(report.slots.core);
    return { index, file, crossOriginIsolated: report.crossOriginIsolated === true, idle, threadBusy: busy, arms: { ts, core }, diff: pairedDifference(ts, core, report.slots), pictures: pictures ?? null };
  });
  const result = {
    schema: "render-core-proof-result",
    version: 4,
    generated: ctx.generated,
    label: ctx.label,
    station: "core",
    commit: ctx.commit,
    machine: ctx.machine,
    browser: ctx.browser,
    gpu: { backend: first.backend, adapter: first.adapter, software: first.software },
    tier: first.tier,
    size: first.size ?? null,
    scene: first.scene ?? null,
    fixed: { shadows: first.shadows ?? null, upscaling: first.upscaling, dynamic: first.dynamic, path: first.path, warmup: first.warmup, settle: first.settle, block: first.block, cold: first.cold, pairs: first.pairs, framesPerPair: first.framesPerPair },
    armsMode: first.arms,
    coreBuild: ctx.coreBuild,
    coreModule: ctx.coreModule,
    crossOriginIsolated: perRun.every((r) => r.crossOriginIsolated),
    isolation: ctx.isolation,
    profiler: "off",
    runs: perRun.length,
    perRun,
    arms: { ts: aggregateArm(perRun.map((r) => r.arms.ts)), core: aggregateArm(perRun.map((r) => r.arms.core)) },
    paired: aggregatePaired(perRun),
    picture: summarizeCorePictures(perRun.map((r) => r.pictures), first.arms),
    nulls: {},
  };
  for (const path of nullPaths(result)) result.nulls[path] = NULL_REASONS[path] ?? (path.endsWith(".sd") && runs.length === 1 ? SINGLE_RUN : NO_VALUE);
  return result;
}

/** The result as a few terminal lines: the arms' medians over the runs and the paired difference with its spread. */
export function summaryLines(r) {
  const f = (v) => (v === null || v === undefined ? "n/a" : v.toFixed(2));
  const lines = [`render-core proof, ${r.label}: ${r.perRun.length} run(s) of ${r.fixed.pairs} pass(es) x ${r.fixed.framesPerPair} frames, arms ${r.armsMode}, core build ${r.coreBuild}, cross-origin isolated ${r.crossOriginIsolated}`, "  arm    frames   cpu p50 / p99      drawLists p50 / mean   gpu p50   draws"];
  for (const arm of ["ts", "core"]) {
    const a = r.arms[arm];
    lines.push(`  ${arm.padEnd(6)} ${String(a.frames).padStart(6)}   ${`${f(a.cpuMs.p50)} / ${f(a.cpuMs.p99)}`.padEnd(17)}  ${`${f(a.drawListsMs.p50)} / ${f(a.drawListsMs.mean)}`.padEnd(20)}  ${f(a.gpuMs?.p50).padEnd(8)}  ${f(a.drawCalls.p50)}`);
  }
  const p = r.paired;
  lines.push(`  core - ts, cpu p50: median ${f(p.cpuMsP50.median)} ms, runs ${f(p.cpuMsP50.min)} to ${f(p.cpuMsP50.max)} (sd ${f(p.cpuMsP50.sd)}); drawLists p50: median ${f(p.drawListsMsP50.median)}, mean-time ${f(p.drawListsMsMean.median)} ms`);
  lines.push(...corePictureLines(r.picture ?? null));
  return lines;
}
