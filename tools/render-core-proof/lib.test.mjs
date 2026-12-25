// Tests for lib.mjs: the runner's command line, the bench flags it builds (checked by tools/nightcity-bench/run.mjs's own
// parseArgs, so the two tools agree), the thread-busy arithmetic and the result's assembly.
// Run: node --test tools/render-core-proof/lib.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { benchQuery, parseArgs } from "../nightcity-bench/run.mjs";
import { ISOLATION_HEADERS, STAGE_LOAD_TIMEOUT_MIN, STAGE_MAX_RETRIES, benchArgv, buildResult, coreQuery, parseProofArgs, rowOptions, summaryLines, threadBusy, windowFrames } from "./lib.mjs";
import { STAGE_B_LISTS } from "./rows.mjs";
import { validate } from "./schema.mjs";
import { context, runEntries, stageContext, stageEntries, stationReport } from "./fixtures.mjs";

test("the defaults are 5 runs of 4 passes of 900 frames, Night City High at 1920x1080 in Edge, the A/B arms and a SIMD core", () => {
  const o = parseProofArgs([], "/repo");
  assert.deepEqual({ runs: o.runs, tier: o.tier, size: o.size, browser: o.browser, frames: o.frames, pairs: o.pairs, cold: o.cold, block: o.block, settle: o.settle, arms: o.arms, coreBuild: o.coreBuild, isolation: o.isolation, mode: o.mode }, { runs: 5, tier: "High", size: "1920x1080", browser: "msedge", frames: 900, pairs: 4, cold: 1, block: 30, settle: 5, arms: "ab", coreBuild: "simd", isolation: "auto", mode: "headline" });
  assert.equal(o.label, "ab-High-simd-1920x1080");
  assert.match(o.out.replace(/\\/g, "/"), /\/repo\/test-results\/render-core\/p6\/ab-High-simd-1920x1080$/);
});

test("the A/A run, a fixed shadows setting and the scalar build name the label and reach the page's flags", () => {
  const o = parseProofArgs(["--arms", "aa", "--shadows", "cascades", "--core-build", "scalar", "--runs", "3"], "/repo");
  assert.equal(o.label, "aa-High-cascades-scalar-1920x1080");
  assert.equal(o.runs, 3);
  const bench = parseArgs(benchArgv(o));
  assert.equal(bench.how, "open");
  assert.equal(bench.browser, "msedge");
  assert.equal(bench.page.station, "core");
  assert.equal(bench.page.shadows, "cascades"); // the bench's own check lets a fixed shadows setting through on the core station
  assert.match(benchQuery(bench.page), /station=core&.*arms=aa/);
  assert.match(benchQuery(bench.page), /block=30/);
  assert.match(benchQuery(bench.page), /pairs=4/);
  assert.match(benchQuery(bench.page), /size=1920x1080/);
});

test("the profiled run puts the arm on both sides: ts is arms=aa, core is arms=cc", () => {
  const o = parseProofArgs(["--profile"], "/repo");
  assert.equal(o.profile, "both");
  assert.equal(o.mode, "profile");
  assert.equal(parseArgs(benchArgv(o, "cc")).page.arms, "cc");
  assert.equal(parseProofArgs(["--profile", "core", "--runs", "2"], "/repo").profile, "core");
});

test("the seam station takes no core flags", () => {
  const o = parseProofArgs(["--station", "seam", "--shadows", "vsm"], "/repo");
  const bench = parseArgs(benchArgv(o));
  assert.equal(bench.page.station, "seam");
  assert.equal(bench.page.arms, undefined);
  assert.equal(bench.page.shadows, "vsm");
});

test("--flip and --hold name the seam's switches: cascades alone by default, all three, or held on both sides", () => {
  const plain = parseProofArgs(["--station", "seam", "--tier", "High", "--shadows", "cascades"], "/repo");
  assert.deepEqual([plain.flip, plain.hold], [["cascades"], []]);
  assert.equal(plain.label, "seam-ab-High-cascades-simd-1920x1080"); // unchanged
  const all = parseProofArgs(["--station", "seam", "--tier", "High", "--shadows", "cascades", "--flip", "all"], "/repo");
  assert.deepEqual(all.flip, ["extraction", "casterFeed", "cascades"]);
  assert.equal(all.label, "seam-ab-High-cascades-flip-all-simd-1920x1080");
  const held = parseProofArgs(["--station", "seam", "--hold", "casterFeed,extraction"], "/repo");
  assert.deepEqual([held.flip, held.hold], [["cascades"], ["extraction", "casterFeed"]]); // in the switches' own order
  assert.equal(held.label, "seam-ab-High-flip-cascades-hold-extraction+casterFeed-simd-1920x1080");
  assert.deepEqual(parseProofArgs(["--station", "seam", "--flip", "extraction"], "/repo").flip, ["extraction"]);
  assert.deepEqual(parseProofArgs(["--station", "seam", "--hold", "none"], "/repo").hold, []);
});

test("check 1's headline run asks the page for its captures; --no-pictures, a profile and a trace do not", () => {
  assert.equal(coreQuery(parseProofArgs([], "/repo")), "&pictures=1");
  assert.equal(coreQuery(parseProofArgs(["--no-pictures"], "/repo")), "");
  assert.equal(coreQuery(parseProofArgs(["--profile"], "/repo")), "");
  assert.equal(coreQuery(parseProofArgs(["--trace"], "/repo")), "");
});

test("bad options are named", () => {
  const bad = (args, re) => assert.throws(() => parseProofArgs(args, "/repo"), re);
  bad(["--flip", "all"], /--flip belongs to --station seam/);
  bad(["--station", "seam", "--flip", "shadows"], /--flip names switches of extraction, casterFeed, cascades .*not shadows/);
  bad(["--station", "seam", "--flip", ","], /--flip names at least one switch/);
  bad(["--station", "seam", "--flip", "all", "--hold", "extraction"], /both flip and be held: extraction/);
  bad(["--runs", "0"], /--runs is a whole number from 1/);
  bad(["--arms", "cc"], /--arms is ab .* or aa/);
  bad(["--core-build", "avx"], /--core-build is simd or scalar/);
  bad(["--isolation", "maybe"], /--isolation is on, off or auto/);
  bad(["--shadows", "ab"], /--shadows is vsm or cascades/);
  bad(["--size", "big"], /--size is WxH/);
  bad(["--profile", "both", "--trace"], /separate runs/);
  bad(["--profile", "--arms", "aa"], /--profile picks the arm itself/);
  bad(["--block", "5", "--settle", "5"], /--block must be larger than --settle/);
  bad(["--frames", "10"], /--frames .* at least --block/);
  bad(["--idle-warn", "2", "--idle-refuse", "1"], /refusal at least the warning/);
  bad(["--bogus"], /unknown option --bogus/);
  bad(["--out"], /--out needs a value/);
});

test("the nightcity bench's own parseArgs takes the proof stage's stations and flags, and refuses them elsewhere", () => {
  const core = parseArgs(["--station", "core", "--arms", "aa", "--block", "20", "--shadows", "vsm"]);
  assert.equal(core.how, "open");
  assert.deepEqual(core.page, { bench: "path", size: "1920x1080", station: "core", arms: "aa", block: "20", shadows: "vsm" });
  assert.throws(() => parseArgs(["--station", "core", "--shadows", "ab"]), /fixed setting for both sides/);
  assert.throws(() => parseArgs(["--station", "core", "--lights", "sampled"]), /drop --lights/);
  assert.throws(() => parseArgs(["--station", "core", "--arms", "bb"]), /--arms is ab, aa, cc/);
  assert.throws(() => parseArgs(["--station", "shadows", "--arms", "aa"]), /belongs to --station core/);
  assert.throws(() => parseArgs(["--arms", "aa"]), /belongs to --station core/);
  assert.throws(() => parseArgs(["--station", "core", "--block", "1"]), /--block is a whole number from 2/);
  assert.equal(parseArgs(["--station", "seam", "--shadows", "cascades"]).page.shadows, "cascades");
});

test("the isolation headers are COOP same-origin and COEP require-corp", () => {
  assert.equal(ISOLATION_HEADERS["Cross-Origin-Opener-Policy"], "same-origin");
  assert.equal(ISOLATION_HEADERS["Cross-Origin-Embedder-Policy"], "require-corp");
});

test("threadBusy is the main thread's task time over the window, per frame and as a share of the wall clock", () => {
  const start = [{ name: "TaskDuration", value: 10 }, { name: "Timestamp", value: 100 }];
  const end = [{ name: "TaskDuration", value: 40 }, { name: "Timestamp", value: 140 }];
  const b = threadBusy(start, end, 3000);
  assert.equal(b.msPerFrame, 10); // 30 s of tasks over 3000 frames
  assert.equal(b.fraction, 0.75);
  assert.deepEqual(threadBusy(null, end, 3000), { msPerFrame: null, fraction: null });
  assert.deepEqual(threadBusy(start, end, 0), { msPerFrame: null, fraction: null });
});

test("--cold reaches the page as a flag, is a whole number from 0, and the result records it", () => {
  const o = parseProofArgs(["--cold", "2"], "/repo");
  assert.equal(o.cold, 2);
  assert.match(benchQuery(parseArgs(benchArgv(o)).page), /cold=2/);
  assert.match(benchQuery(parseArgs(benchArgv(parseProofArgs(["--cold", "0"], "/repo"))).page), /cold=0/);
  assert.throws(() => parseProofArgs(["--cold", "-1"], "/repo"), /--cold is a whole number from 0/);
  assert.throws(() => parseProofArgs(["--cold", "1.5"], "/repo"), /--cold is a whole number from 0/);
  assert.throws(() => parseArgs(["--open", "--station", "clusters", "--cold", "1"]), /--cold .*belongs to --station core/);
  const entries = runEntries(2);
  assert.equal(buildResult(context(2), entries).fixed.cold, entries[0].report.cold);
  assert.equal(windowFrames({ cold: 1, pairs: 4, framesPerPair: 900 }), 3600);
});

test("buildResult makes the schema's result: the arms' medians, the paired difference and its spread, and the nulls explained", () => {
  const r = buildResult(context(3), runEntries(3));
  assert.deepEqual(validate(r), []);
  assert.equal(r.perRun.length, 3);
  assert.equal(r.armsMode, "ab");
  assert.equal(r.profiler, "off");
  assert.equal(r.crossOriginIsolated, true);
  assert.equal(r.arms.ts.cpuMs.p50, 6);
  assert.equal(r.arms.core.cpuMs.p50, 4.9); // the middle run's: 6 - 1.1
  assert.deepEqual(r.paired.cpuMsP50.perRun, [-1, -1.1, -1.2]);
  assert.equal(r.paired.cpuMsP50.median, -1.1);
  assert.equal(r.paired.cpuMsP50.min, -1.2);
  assert.equal(r.paired.cpuMsP50.max, -1);
  assert.equal(r.paired.drawListsMsMean.median, -2);
  assert.deepEqual(r.arms.ts.passMs, { main: 4, shadow: 1.2 });
  assert.equal(r.coreModule.shipped, false);
  assert.match(r.nulls["coreModule.file"], /nothing loads the core's module/);
  assert.match(r.nulls["arms.<arm>.threadBusyMsPerFrame"], /share one page/);
  assert.equal(r.perRun[0].threadBusy.msPerFrame, 12.5);
});

test("--stage b runs every row by default, with a control launch a row, a bounded load and its own folder", () => {
  const o = parseProofArgs(["--stage", "b"], "/repo");
  assert.deepEqual({ stage: o.stage, rows: o.rows, runs: o.runs, control: o.control, retries: o.retries, timeoutMin: o.timeoutMin, lists: o.lists, station: o.station }, { stage: "b", rows: "all", runs: 5, control: 1, retries: 0, timeoutMin: STAGE_LOAD_TIMEOUT_MIN, lists: [...STAGE_B_LISTS], station: "core" });
  assert.equal(o.label, "stage-b-simd-1920x1080");
  assert.match(o.out.replace(/\\/g, "/"), /\/repo\/test-results\/render-core\/stage-b\/stage-b-simd-1920x1080$/);
  assert.equal(parseProofArgs(["--stage", "b", "--timeout", "20", "--rows", "Ultra", "--control", "2", "--retries", "1"], "/repo").timeoutMin, 20);
});

test("--stage b takes each row's sample, tier, arms and switches from rows.mjs: fixing one by hand is refused, and retries are bounded", () => {
  const bad = (args, re) => assert.throws(() => parseProofArgs(args, "/repo"), re);
  bad(["--stage", "b", "--tier", "Low"], /drop --tier/);
  bad(["--stage", "b", "--shadows", "vsm", "--arms", "aa"], /drop --arms --shadows/);
  bad(["--stage", "b", "--hold", "cascades"], /drop --hold/);
  bad(["--stage", "b", "--retries", String(STAGE_MAX_RETRIES + 1)], /--retries is at most 3: a failed row is recorded and skipped, never tried without bound/);
  bad(["--rows", "all"], /belong to --stage b/);
  bad(["--control", "2"], /belong to --stage b/);
  bad(["--stage", "c"], /--stage is proof .* or b/);
});

test("rowOptions makes a row's series: the A/B loads with captures, the control launch without, each in its own folder", () => {
  const o = parseProofArgs(["--stage", "b", "--runs", "4", "--control", "2"], "/repo");
  const plan = { id: "techdemo-Low", sample: "techdemo", tier: "Low", lists: ["extraction", "casterFeed"], hold: ["cascades"] };
  const ab = rowOptions(o, plan, "ab"), aa = rowOptions(o, plan, "aa");
  assert.deepEqual([ab.runs, ab.pictures, ab.arms, ab.tier, ab.sample, ab.label, ab.shadows], [4, true, "ab", "Low", "techdemo", "ab-techdemo-Low", null]);
  assert.deepEqual([aa.runs, aa.pictures, aa.arms, aa.label], [2, false, "aa", "aa-techdemo-Low"]);
  assert.match(aa.out.replace(/\\/g, "/"), /stage-b-simd-1920x1080\/techdemo-Low\/aa$/);
  // The page gets the sample, the tier and the held switch; the bench runner's own check takes the core station on the tech demo.
  const bench = parseArgs(benchArgv(ab, "ab"));
  assert.equal(bench.sample, "techdemo");
  assert.equal(bench.page.tier, "Low");
  assert.equal(coreQuery(ab), "&pictures=1&hold=cascades");
  assert.equal(coreQuery(aa), "&hold=cascades");
});

test("the core station's --lists and --hold reach the page and the label; check 1's own lists add nothing", () => {
  const plain = parseProofArgs([], "/repo");
  assert.equal(coreQuery(plain), "&pictures=1");
  assert.equal(plain.label, "ab-High-simd-1920x1080");
  const o = parseProofArgs(["--lists", "extraction,lights", "--hold", "cascades", "--sample", "techdemo", "--tier", "Low"], "/repo");
  assert.equal(coreQuery(o), "&pictures=1&lists=extraction,lights&hold=cascades");
  assert.equal(o.label, "ab-techdemo-Low-lists-extraction+lights-hold-cascades-simd-1920x1080");
  assert.throws(() => parseProofArgs(["--lists", "extraction", "--hold", "extraction"], "/repo"), /can't both be a list switch and be held: extraction/);
  assert.throws(() => parseProofArgs(["--lists", "a-b"], "/repo"), /--lists is a comma list of Graphics.renderCore switch names: not a-b/);
  assert.throws(() => parseProofArgs(["--station", "seam", "--lists", "extraction"], "/repo"), /--lists belongs to --station core/);
  assert.throws(() => parseProofArgs(["--station", "seam", "--sample", "techdemo"], "/repo"), /--sample belongs to --station core/);
});

test("a result says its sample, its stage and what the arms differed by, from the page or, for an older page, check 1's arms", () => {
  const r = buildResult(stageContext("nightcity-Low"), stageEntries(2, { hold: ["cascades"], tier: "Low", seam: 0.5 }));
  assert.deepEqual([r.version, r.sample, r.stage, r.switches], [5, "nightcity", "b", { lists: ["extraction", "casterFeed"], hold: ["cascades"], holdAtCreation: true }]);
  assert.deepEqual(validate(r), []);
  const old = buildResult(context(2), runEntries(2).map((e) => ({ ...e, report: stationReport({ version: 3 }) })));
  assert.deepEqual([old.sample, old.stage, old.switches], ["nightcity", "proof", { lists: ["extraction", "casterFeed"], hold: [], holdAtCreation: false }]);
  assert.equal(old.arms.ts.coreSeamMs.p50, null);
  assert.match(old.nulls["arms.<arm>.coreSeamMs.p50"], /no coreSeamMs column/);
  assert.match(old.nulls["paired.scaleP50.median"], /no scale column/);
  assert.deepEqual(validate(old), []);
  // Runs that applied other switches are another configuration.
  const mixed = stageEntries(2);
  mixed[1].report.hold = ["cascades"];
  assert.throws(() => buildResult(stageContext("nightcity-High"), mixed), /run 1 ran another configuration/);
});

test("a run that was not cross-origin isolated makes the result say so", () => {
  const runs = runEntries(2);
  runs[1].report.crossOriginIsolated = false;
  assert.equal(buildResult(context(2), runs).crossOriginIsolated, false);
});

test("summaryLines names the arms mode, the build and the paired difference", () => {
  const text = summaryLines(buildResult(context(2), runEntries(2, { arms: "aa" }))).join("\n");
  assert.match(text, /arms aa, core build simd, cross-origin isolated true/);
  assert.match(text, /core - ts, cpu p50: median -1\.05 ms/);
});

test("the schedule's options keep the arms on equal halves of the path", () => {
  assert.throws(() => parseProofArgs(["--pairs", "3"], "/repo"), /--pairs is even/);
  assert.throws(() => parseProofArgs(["--frames", "100", "--block", "30"], "/repo"), /--frames is a whole number of --block/);
  assert.equal(parseProofArgs(["--frames", "120", "--block", "30", "--pairs", "2"], "/repo").pairs, 2);
});

test("a result is one configuration: a run on another adapter or schedule is refused, and runs counts the runs made", () => {
  const made = buildResult({ ...context(5), options: { ...context(5).options, runs: 5 } }, runEntries(2));
  assert.equal(made.runs, 2);
  const other = runEntries(3);
  other[2].report.adapter = { ...other[2].report.adapter, description: "another adapter" };
  assert.throws(() => buildResult(context(3), other), /run 2 ran another configuration than run 0/);
  const shorter = runEntries(2);
  shorter[1].report.framesPerPair = shorter[1].report.framesPerPair + 30;
  assert.throws(() => buildResult(context(2), shorter), /run 1 ran another configuration/);
});
