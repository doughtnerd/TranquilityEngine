// Tests for tools/render-core-proof/report.mjs: the report's headings and tables, and the pass rules' verdicts.
// Inputs are built with lib.mjs's `buildResult` (fixtures.mjs has the station reports and run entries it takes).
// Run: node --test tools/render-core-proof/report.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { buildResult } from "./lib.mjs";
import { context, runEntries } from "./fixtures.mjs";
import { CHECKS, formatCheckTable, formatReport, verdict } from "./report.mjs";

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
