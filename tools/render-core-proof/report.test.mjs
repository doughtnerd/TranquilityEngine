// Tests for tools/render-core-proof/report.mjs. The report is a stub today: these are its named cases, skipped, for leaf
// P6-L1 to fill in and un-skip. Fixtures: build a result with lib.mjs's `buildResult` (see lib.test.mjs's `report()` for a
// synthetic station report) rather than writing the schema out by hand.
// Run: node --test tools/render-core-proof/report.test.mjs (or `npm run test:tools`).
import test from "node:test";

const LATER = { skip: "leaf P6-L1 fills report.mjs" };

test("formatReport heads the report with the machine, the browser, the commit and whether the page was cross-origin isolated", LATER, () => {});
test("formatReport has a table for each check that has a result and none for one that has not", LATER, () => {});
test("formatReport lists every null field once, with its reason from `nulls`", LATER, () => {});
test("formatReport says when two results disagree on the machine or the commit", LATER, () => {});
test("formatCheckTable gives each arm's cpu p50 and p99, drawLists p50 and mean, gpu p50 and draw calls", LATER, () => {});
test("formatCheckTable gives the paired difference with its median, min, max and standard deviation over the runs", LATER, () => {});
test("formatCheckTable names the arms mode when it is not ab, and the core build", LATER, () => {});
test("formatCheckTable prints a null as n/a, numbers to two decimals", LATER, () => {});
test("verdict 1a is PASS at a median paired cpu difference of -1.0 or lower and FAIL above it", LATER, () => {});
test("verdict 1a reads the median over the runs, not the mean", LATER, () => {});
test("verdict 1b is PASS when drawLists mean is 1.8 times faster in the simd result and in the scalar one", LATER, () => {});
test("verdict 1b is n/a without a scalar result, and FAIL when either build is under 1.8", LATER, () => {});
test("verdict aa has no rule: n/a, with the median paired difference as its value", LATER, () => {});
