// Tests for tools/render-core-proof/report.mjs: the report's headings and tables, and the pass rules' verdicts.
// Inputs are built with lib.mjs's `buildResult` (fixtures.mjs has the station reports and run entries it takes).
// Run: node --test tools/render-core-proof/report.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildResult } from "./lib.mjs";
import { context, runEntries, stageContext, stageEntries } from "./fixtures.mjs";
import { CHECKS, formatCheckTable, formatReport, formatStageReport, main, readStageRun, rowVerdict, verdict } from "./report.mjs";
import { markRow, newStageIndex } from "./stage.mjs";

const [CHECK_1A, CHECK_1B, CHECK_AA] = CHECKS;
const abResult = (ctx = {}, options = {}, runs = 2) => buildResult({ ...context(runs), ...ctx }, runEntries(runs, options));

test("formatReport heads the report with the machine, the browser, the commit and whether the page was cross-origin isolated", () => {
  const text = formatReport([abResult()]);
  assert.match(text, /^# Render core proof report/);
  assert.match(text, /AMD Ryzen AI Max\+ 395, 32 logical cores, 64 GB, Node v26\.13\.1/);
  assert.match(text, /msedge 140\.0, headed/);
  assert.match(text, /abc123 \(clean\)/);
  assert.match(text, /Cross-origin isolated:\*\* yes/);
  const isolated = buildResult(context(2), runEntries(2).map((e, i) => (i === 1 ? { ...e, report: { ...e.report, crossOriginIsolated: false } } : e)));
  assert.match(formatReport([isolated]), /Cross-origin isolated:\*\* no/);
});

test("formatReport says a single run has no spread, and keeps the old reason for a spread of values that were all null", () => {
  const sdLines = (text) => nullsOf(text).split("\n").filter((l) => l.includes(".sd`"));
  const nullsOf = (text) => text.slice(text.indexOf("## Null fields"));
  const single = sdLines(formatReport([abResult({}, {}, 1)]));
  assert.ok(single.length > 0);
  for (const line of single) assert.match(line, /a single run has no spread/);
  // Two runs have a spread; a field that is null for want of values keeps the old reason.
  assert.deepEqual(sdLines(formatReport([abResult({}, {}, 2)])), []);
  assert.match(nullsOf(formatReport([abResult({}, { gpu: false }, 2)])), /arms\.<arm>\.gpuMs`: the adapter gave no GPU timestamps/);
});

test("formatReport has a table for each check that has a result and none for one that has not", () => {
  const text = formatReport([abResult()]);
  assert.match(text, /### Renderer CPU \(check 1\)/);
  assert.match(text, /### The moved code \(check 1\)/);
  assert.doesNotMatch(text, /### A\/A run/);
  const withAa = formatReport([abResult(), buildResult(context(2), runEntries(2, { arms: "aa" }))]);
  assert.match(withAa, /### A\/A run \(the noise floor\)/);
});

test("formatReport lists every null field once, with its reason from `nulls`", () => {
  const nullsOf = (text) => text.slice(text.indexOf("## Null fields"));
  const one = nullsOf(formatReport([abResult({}, { gpu: false })]));
  const two = nullsOf(formatReport([abResult({}, { gpu: false }), abResult({}, { gpu: false })]));
  assert.equal(two, one, "two results with the same nulls list each null once");
  const gpuLines = one.split("\n").filter((line) => line.includes("gpuMs`:"));
  assert.equal(gpuLines.length, 2); // the arm's gpuMs and the per-run one: two paths, one reason each
  assert.ok(gpuLines.every((line) => line.includes("the adapter gave no GPU timestamps")));
});

test("formatReport says when two results disagree on the machine or the commit", () => {
  const other = buildResult({ ...context(2), commit: { sha: "def456", dirty: false } }, runEntries(2));
  const text = formatReport([abResult(), other]);
  assert.match(text, /disagree on the commit/);
  assert.match(text, /abc123 \(clean\); def456 \(clean\)/);
  assert.doesNotMatch(formatReport([abResult(), abResult()]), /disagree/);
});

test("formatCheckTable gives each arm's cpu p50 and p99, drawLists p50 and mean, gpu p50 and draw calls", () => {
  const text = formatCheckTable(CHECK_1A, [abResult()]);
  // The ts arm: cpuMs 6, drawListsMs 3, gpuMs 8, 1200 draw calls in every run.
  assert.ok(text.includes("| aa-High-simd-1920x1080 | simd | ts | 2 | 6.00 | 6.00 | 3.00 | 3.00 | 8.00 | 1200.00 |"), text);
  // The core arm's drawListsMs is 1 in every run.
  assert.match(text, /\| core \| 2 \| [\d.-]+ \| [\d.-]+ \| 1\.00 \| 1\.00 \| 8\.00 \| 1200\.00 \|/);
});

test("formatCheckTable gives the paired difference with its median, min, max and standard deviation over the runs", () => {
  // Three runs with the core's cpu lower by 1.0, 1.1 and 1.2 ms: median -1.10, min -1.20, max -1.00, sd 0.10.
  const text = formatCheckTable(CHECK_1A, [abResult({}, {}, 3)]);
  assert.ok(text.includes("| -1.10 | -1.20 | -1.00 | 0.10 |"), text);
});

test("formatCheckTable names the arms mode when it is not ab, and the core build", () => {
  const scalarAb = formatCheckTable(CHECK_1B, [abResult({ coreBuild: "scalar" })]);
  assert.match(scalarAb, /\| scalar \|/);
  assert.doesNotMatch(scalarAb, /arms /);
  const scalarAa = formatCheckTable(CHECK_AA, [abResult({ coreBuild: "scalar" }, { arms: "aa" })]);
  assert.match(scalarAa, /\| scalar, arms aa \|/);
});

test("formatCheckTable prints a null as n/a, numbers to two decimals", () => {
  const text = formatCheckTable(CHECK_1A, [abResult({}, { gpu: false })]);
  assert.match(text, /\| 3\.00 \| 3\.00 \| n\/a \| 1200\.00 \|/);
  assert.doesNotMatch(text, /NaN|null|undefined/);
});

test("verdict 1a is PASS at a median paired cpu difference of -1.0 or lower and FAIL above it", () => {
  assert.equal(verdict(CHECK_1A, [buildResult(context(1), runEntries(1, { delta: 1 }))]).verdict, "PASS");
  const fail = verdict(CHECK_1A, [buildResult(context(1), runEntries(1, { delta: 0.9 }))]);
  assert.equal(fail.verdict, "FAIL");
  assert.equal(fail.value, -0.9);
});

test("verdict 1a reads the median over the runs, not the mean", () => {
  const r = abResult({}, {}, 3);
  // The median is -0.5 (above the threshold) while the mean would pass at -1.5.
  r.paired.cpuMsP50 = { ...r.paired.cpuMsP50, median: -0.5, mean: -1.5 };
  assert.equal(verdict(CHECK_1A, [r]).verdict, "FAIL");
  assert.equal(verdict(CHECK_1A, [r]).value, -0.5);
});

// The core's drawLists column set to `value` in every run of a result (so its mean is `value`), ts left at 3.
function withCoreDrawLists(value, ctx) {
  const entries = runEntries(2).map((e) => ({ ...e, report: { ...e.report, slots: { ...e.report.slots, core: { ...e.report.slots.core, columns: { ...e.report.slots.core.columns, drawListsMs: e.report.slots.core.columns.drawListsMs.map(() => value) } } } } }));
  return buildResult({ ...context(2), ...ctx }, entries);
}

test("verdict 1b is PASS when drawLists mean is 1.8 times faster in the simd result and in the scalar one", () => {
  const simd = abResult();
  const scalar = withCoreDrawLists(1.5, { coreBuild: "scalar" });
  const v = verdict(CHECK_1B, [simd, scalar]);
  assert.equal(v.verdict, "PASS");
  assert.equal(v.value, 2);
});

test("verdict 1b is n/a without a scalar result, and FAIL when either build is under 1.8", () => {
  assert.equal(verdict(CHECK_1B, [abResult()]).verdict, "n/a");
  const slow = verdict(CHECK_1B, [abResult(), withCoreDrawLists(2, { coreBuild: "scalar" })]);
  assert.equal(slow.verdict, "FAIL");
  assert.equal(slow.value, 1.5);
});

test("verdict aa has no rule: n/a, with the median paired difference as its value", () => {
  const v = verdict(CHECK_AA, [buildResult(context(2), runEntries(2, { arms: "aa" }))]);
  assert.equal(v.verdict, "n/a");
  assert.equal(v.threshold, null);
  assert.equal(v.value, -1.05);
});

// --- Stage (b) ---------------------------------------------------------------------------------------------------------------

/** A stage (b) series' result for row `id` (its picture's verdict set as the captures would have). */
function stageResult(id, options = {}, picture = "PASS") {
  const r = buildResult(stageContext(id, options.arms ?? "ab"), stageEntries(3, { tier: id.split("-")[1], ...options }));
  r.picture = picture === null ? null : { views: [], verdict: picture };
  return r;
}
const measuredRow = (id, hold = []) => ({ id, sample: id.split("-")[0], tier: id.split("-")[1], status: "measured", why: null, hold });

test("a row is on when the core's lists are faster and no other measure is worse", () => {
  // delta 0.3, 0.4, 0.5: the core's cpu lower by 0.4 at the median; GPU, scale and seam unchanged; the picture the same.
  const v = rowVerdict(measuredRow("nightcity-High"), stageResult("nightcity-High"), stageResult("nightcity-High", { arms: "aa", delta: 0.05 }));
  assert.equal(v.label, "on");
  assert.deepEqual(v.measures.map((m) => [m.name, m.verdict]), [["renderer CPU", "pass"], ["GPU time", "pass"], ["drawn scale", "pass"], ["coreSeamMs", "pass"], ["picture", "pass"]]);
  assert.match(v.why, /renderer CPU core − ts -0\.40 ms/);
});

test("a row slower on any measure is off (slower), and says which", () => {
  const off = (id, options, hold = [], picture = "PASS") => rowVerdict(measuredRow(id, hold), stageResult(id, { hold, ...options }, picture), null);
  const cpu = off("nightcity-High", { delta: -0.3 });
  assert.equal(cpu.label, "off (slower)");
  assert.match(cpu.why, /renderer CPU: core − ts \+0\.20 ms/);
  assert.match(off("nightcity-High", { gpuDelta: 0.15 }).why, /GPU time: core − ts \+0\.15 ms \(at most \+0\.1\)/);
  assert.equal(off("nightcity-High", { gpuDelta: 0.1 }).label, "on"); // +0.1 is allowed
  assert.match(off("techdemo-Ultra", { scaleDrop: 0.05 }).why, /drawn scale: core − ts -0\.0500/);
  assert.match(off("nightcity-High", { seam: 0.2 }).why, /coreSeamMs: ts 0\.20 \/ core 0\.20 ms \(0 on a row without the cascades\)/);
  assert.match(off("nightcity-High", {}, [], "FAIL").why, /picture: a view differs/);
});

test("on a row holding the cascades the seam is judged against the proof's, where the proof measured one", () => {
  const held = (id, seam) => rowVerdict(measuredRow(id, ["cascades"]), stageResult(id, { hold: ["cascades"], seam }), null);
  assert.equal(held("nightcity-Low", 0.5).label, "on");
  const over = held("nightcity-Low", 0.6);
  assert.equal(over.label, "off (slower)");
  assert.match(over.why, /coreSeamMs: core 0\.60 ms against the proof's 0\.53/);
  const td = held("techdemo-Low", 0.6);
  assert.equal(td.label, "on");
  assert.match(td.why, /the proof measured no seam on this row: shown, not judged/);
});

test("a row that did not run, failed, or lacks a measure is not measured, with the reason", () => {
  assert.deepEqual(rowVerdict({ ...measuredRow("techdemo-Medium"), status: "pending" }, null, null), { label: "not measured", why: "the run stopped before this row", measures: [] });
  assert.equal(rowVerdict({ ...measuredRow("nightcity-Ultra"), status: "failed", why: "no report after 12 minutes" }, null, null).why, "no report after 12 minutes");
  const noPicture = rowVerdict(measuredRow("nightcity-High"), stageResult("nightcity-High", {}, null), null);
  assert.deepEqual([noPicture.label, noPicture.why], ["not measured", "picture: no captures were taken"]);
  // A slower row is off even when another measure is missing.
  assert.equal(rowVerdict(measuredRow("nightcity-High"), stageResult("nightcity-High", { delta: -0.5 }, null), null).label, "off (slower)");
});

/** A stage run of three rows: Night City High measured, Night City Ultra failed, the tech demo's Medium not reached. */
function stageRun() {
  const plan = (id, hold = []) => ({ id, sample: id.split("-")[0], tier: id.split("-")[1], lists: ["extraction", "casterFeed"], hold });
  let index = newStageIndex({ generated: "2026-12-25T10:00:00.000Z", commit: { sha: "abc123", dirty: false }, lists: ["extraction", "casterFeed"], runs: 3, control: 1 }, [plan("nightcity-High"), plan("nightcity-Ultra"), plan("techdemo-Medium")]);
  index = markRow(index, "nightcity-High", { status: "measured", tries: 1, seconds: 700, ab: "nightcity-High/ab/result.json", aa: "nightcity-High/aa/result.json" }, "2026-12-25T10:12:00.000Z");
  index = markRow(index, "nightcity-Ultra", { status: "failed", why: "the page refused: Graphics.renderCore has no switch lists", tries: 1, seconds: 60 }, "2026-12-25T10:13:00.000Z");
  return { index, results: { "nightcity-High": { ab: stageResult("nightcity-High"), aa: stageResult("nightcity-High", { arms: "aa", delta: 0.05 }) } } };
}

test("the stage report fills §11.1's per-row CPU table, expected beside measured, with a mark on every row and no blank cell", () => {
  const text = formatStageReport(stageRun());
  assert.match(text, /^# Stage \(b\) gate report \(B14\)/);
  assert.match(text, /Rows:\*\* 3: 1 on, 0 off \(slower\), 2 not measured/);
  assert.match(text, /`Graphics\.renderCore\.extraction`, `\.casterFeed` off and on/);
  const cpuTable = text.slice(text.indexOf("## Renderer CPU"), text.indexOf("## The other measures"));
  // Night City High: §11.1's figures, the expected difference against today's 18.3, the measured one and its carried figure.
  const high = cpuTable.split("\n").find((l) => l.startsWith("| Night City, High"));
  assert.equal(high, "| Night City, High | 18.3 | 17.2 (17.1–17.3) measured | 16.9 (16.8–17.0) est. | -1.40 (-1.30 to -1.50) vs today's 18.3 | -0.40 (runs -0.50 to -0.30, 3) | -0.15 | 17.9 | ≤ 17.0: not met | **on** |");
  assert.match(cpuTable, /\| Night City, Ultra \| 21\.2 \| 19\.9 est\. \| 19\.5 est\. \| -1\.70 vs today's 21\.2 \| not measured \| no control \| not measured \| no band in §11\.1 \| \*\*not measured\*\* \|/);
  assert.match(cpuTable, /\| Tech demo, Medium \| none in §11\.1 \| none in §11\.1 \| none in §11\.1 \| none \(first measurement\) \| not measured \| no control \| no base in §11\.1 \| none \| \*\*not measured\*\* \|/);
  for (const line of text.split("\n").filter((l) => l.startsWith("|"))) assert.doesNotMatch(line, /\|\s*\|/, `a blank cell: ${line}`);
  assert.doesNotMatch(text, /NaN|undefined|null/);
  // Why each row that is not on is not.
  assert.match(text, /- \*\*nightcity-Ultra\*\* \(not measured\): the page refused: Graphics\.renderCore has no switch lists/);
  assert.match(text, /- \*\*techdemo-Medium\*\* \(not measured\): the run stopped before this row/);
});

test("the stage report's other measures name GPU time, whether the row is GPU-limited, the scale, the seam and the picture", () => {
  const text = formatStageReport(stageRun());
  const high = text.split("\n").find((l) => l.startsWith("| Night City, High") && l.includes("GPU"));
  assert.ok(high, text);
  assert.match(high, /core − ts 0\.00 ms \(at most \+0\.1\) \(pass\) \| no \(GPU 8\.00, busy 12\.50\) \| core − ts 0\.0000 \(pass\)/);
  assert.match(high, /every view as the TypeScript path's \(pass\) \| 3\.00 \/ 1\.00 \| every measure passes \|/);
});

test("the report command reads a stage run's folder and writes its report.md", () => {
  const dir = mkdtempSync(join(tmpdir(), "stage-b-"));
  const { index, results } = stageRun();
  writeFileSync(join(dir, "rows.json"), JSON.stringify(index));
  for (const arms of ["ab", "aa"]) {
    mkdirSync(join(dir, "nightcity-High", arms), { recursive: true });
    writeFileSync(join(dir, "nightcity-High", arms, "result.json"), JSON.stringify(results["nightcity-High"][arms]));
  }
  const run = readStageRun(dir);
  assert.equal(run.results["nightcity-High"].ab.label, "ab-nightcity-High");
  assert.deepEqual(run.results["nightcity-Ultra"], { ab: null, aa: null });
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(main([dir]), 0);
  } finally {
    console.log = log;
  }
  assert.equal(readFileSync(join(dir, "report.md"), "utf8"), formatStageReport(run));
  assert.equal(main([]), 2);
});
