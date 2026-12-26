import assert from "node:assert/strict";
import { test } from "node:test";
import { launch } from "./fixtures.mjs";
import { analyseColumn, analyseLoadsColumn, claimOf, columnsOf, coreSign, floorOf, launchDifference, meanCI, medianCI, slotSummary, t975, unitDifferences, welchCI } from "./stats.mjs";
import { usableLaunches } from "./report.mjs";

const close = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

test("t quantiles: the table, rounding down, and the normal beyond 30", () => {
  assert.equal(t975(1), 12.706);
  assert.equal(t975(4.7), 2.776);
  assert.equal(t975(30), 2.042);
  assert.equal(t975(200), 1.96);
  assert.equal(t975(0), null);
});

test("the mean's interval", () => {
  const r = meanCI([1, 2, 3, 4, 5]);
  assert.equal(r.estimate, 3);
  close(r.half, (2.776 * Math.sqrt(2.5)) / Math.sqrt(5), 1e-3);
  assert.deepEqual(meanCI([4]), { n: 1, estimate: 4, lo: null, hi: null, half: null });
});

test("the median's distribution-free interval: order statistics of a sign test", () => {
  // n = 10: k = 2 (P(X ≤ 1) = 0.0107 ≤ 2.5 %, P(X ≤ 2) = 0.0547 > 2.5 %), so [x(2), x(9)].
  const r = medianCI([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(r.estimate, 5.5);
  assert.equal(r.lo, 2);
  assert.equal(r.hi, 9);
  // Five values never reach 95 % coverage.
  assert.equal(medianCI([1, 2, 3, 4, 5]).lo, null);
  assert.equal(medianCI([1, 2, 3, 4, 5, 6]).lo, 1);
  assert.equal(medianCI([null, NaN, 3]).n, 1);
});

test("Welch's interval for a difference of means", () => {
  const r = welchCI([10, 11, 12, 11, 10], [9, 9.5, 10, 9, 9.5]);
  close(r.estimate, 1.4, 1e-9);
  assert.ok(r.lo > 0 && r.hi > r.lo);
  assert.equal(welchCI([1], [2]).half, null);
});

test("a slot's p50 and p95 by nearest rank, over finite values", () => {
  const s = { columns: { cpuMs: [1, 2, 3, 4, null, 5, 6, 7, 8, 9, 10] } };
  assert.deepEqual(slotSummary(s, "cpuMs"), { n: 10, p50: 5, p95: 10 });
  assert.deepEqual(slotSummary({ passMs: { geometry: [2, 4] } }, "pass:geometry"), { n: 2, p50: 2, p95: 4 });
});

test("unit differences: slot 1's block p50 minus slot 0's, unit by unit", () => {
  const l = launch("ab", { units: 6, jitter: 0, delta: 1, bias: 0.25 });
  const d = unitDifferences(l.station, "cpuMs");
  assert.equal(d.length, 6);
  for (const v of d) close(v, 1.25, 1e-9);
  // A unit with no value on one side is left out.
  l.station.slots[1].columns.cpuMs = l.station.slots[1].columns.cpuMs.map((v, i) => (l.station.slots[1].unit[i] === 2 ? null : v));
  assert.equal(unitDifferences(l.station, "cpuMs").length, 5);
});

test("a launch's slot difference is the median of its units' with an interval", () => {
  const l = launch("ab", { units: 16, jitter: 0.2 });
  const d = launchDifference(l.station, "cpuMs");
  assert.equal(d.n, 16);
  close(d.estimate, 1.3, 0.1);
  assert.ok(d.lo <= d.estimate && d.estimate <= d.hi);
});

test("the core's sign by mode", () => {
  assert.deepEqual(["ab", "ba", "aa"].map(coreSign), [1, -1, 0]);
});

test("core − Babylon cancels the slot bias over balanced ab and ba launches; β is read from both sides", () => {
  const launches = usableLaunches([
    launch("aa", { index: 1, bias: 0.3 }),
    launch("ab", { index: 2, delta: 1, bias: 0.3 }),
    launch("ba", { index: 3, delta: 1, bias: 0.3 }),
    launch("ba", { index: 4, delta: 1, bias: 0.3 }),
    launch("ab", { index: 5, delta: 1, bias: 0.3 }),
    launch("aa", { index: 6, bias: 0.3 }),
  ]);
  const r = analyseColumn(launches, "cpuMs");
  close(r.coreMinusBabylon.estimate, 1, 0.08);
  assert.equal(r.coreMinusBabylon.n, 4);
  assert.match(r.coreMinusBabylon.basis, /slot bias removed/);
  assert.ok(r.coreMinusBabylon.half < 0.2, `the slot bias stays out of the interval: half-width ${r.coreMinusBabylon.half}`);
  close(r.slotBiasAB.estimate, 0.3, 0.08);
  assert.ok(r.slotBiasAB.lo !== null);
  close(r.slotBiasAA.estimate, 0.3, 0.08);
  assert.equal(r.balanced, true);
  close(r.arms.babylon.p50, 10.15, 0.2);
  close(r.arms.core.p50, 11.15, 0.2);
  assert.equal(r.arms.babylonAA.readings, 4, "two A/A launches, Babylon in both slots of each");
  close(r.floor, Math.abs(r.slotBiasAA.estimate) + r.slotBiasAA.half, 1e-3);
  assert.equal(r.claim, "resolved");
  assert.equal(r.perLaunch.length, 6);
});

test("a difference smaller than the A/A floor is within the slot bias", () => {
  const launches = usableLaunches([launch("aa", { index: 1, bias: 0.5 }), launch("ab", { index: 2, delta: 0.3, bias: 0.5 }), launch("ba", { index: 3, delta: 0.3, bias: 0.5 }), launch("ab", { index: 4, delta: 0.3, bias: 0.5, seed: 3 }), launch("ba", { index: 5, delta: 0.3, bias: 0.5, seed: 5 }), launch("aa", { index: 6, bias: 0.5, seed: 9 })]);
  const r = analyseColumn(launches, "cpuMs");
  close(r.coreMinusBabylon.estimate, 0.3, 0.08);
  assert.ok(r.floor > 0.45);
  assert.equal(r.claim, "within the slot bias");
});

test("one A/B launch: its own interval, the bias not cancelled; no A/A launch: no floor", () => {
  const r = analyseColumn(usableLaunches([launch("ba", { index: 1, delta: 1, bias: 0.2 })]), "cpuMs");
  close(r.coreMinusBabylon.estimate, 0.8, 0.1);
  assert.ok(r.coreMinusBabylon.lo <= r.coreMinusBabylon.estimate && r.coreMinusBabylon.estimate <= r.coreMinusBabylon.hi);
  assert.match(r.coreMinusBabylon.basis, /not cancelled/);
  assert.equal(r.slotBiasAA.estimate, null);
  assert.equal(r.floor, null);
  assert.equal(r.claim, "resolved, no A/A floor");
});

test("claims", () => {
  assert.equal(claimOf({ estimate: null }, 0.1), "not measured");
  assert.equal(claimOf({ estimate: 1, lo: null, hi: null }, 0.1), "not resolved (no interval)");
  assert.equal(claimOf({ estimate: 0.1, lo: -0.1, hi: 0.3 }, 0.1), "not resolved (the interval holds 0)");
  assert.equal(claimOf({ estimate: -0.5, lo: -0.7, hi: -0.3 }, 0.2), "resolved");
  assert.equal(claimOf({ estimate: -0.15, lo: -0.2, hi: -0.1 }, 0.2), "within the slot bias");
  assert.equal(floorOf({ estimate: -0.1, half: 0.05 }), 0.15);
  assert.equal(floorOf({ estimate: 0.1, half: null }), null);
});

test("columns: the main ones in order, then the rest, then the passes", () => {
  const cols = columnsOf(usableLaunches([launch("ab")]));
  assert.deepEqual(cols.slice(0, 5), ["pageMs", "stepMs", "cpuMs", "gpuMs", "drawCalls"]);
  assert.equal(cols.at(-1), "pass:geometry");
  assert.ok(cols.includes("outputWidth"));
});

test("option C: core − Babylon over launch p50s (Welch), the split-half A/A floor", () => {
  const launches = [];
  for (let i = 0; i < 20; i++) launches.push(launch(i % 2 ? "core" : "babylon", { index: i + 1, delta: 1, bias: 0, seed: i * 13 + 1, jitter: 0.4 }));
  const r = analyseLoadsColumn(usableLaunches(launches), "cpuMs");
  close(r.coreMinusBabylon.estimate, 1, 0.1);
  assert.deepEqual(r.coreMinusBabylon.n, [10, 10]);
  assert.equal(r.arms.babylon.launches, 10);
  assert.ok(r.floor !== null && r.floor < 0.5);
  assert.equal(r.claim, "resolved");
});
