// Tests for stats.mjs: the percentile rule, the per-arm summary of raw columns, the paired difference and its spread.
// Run: node --test tools/render-core-proof/stats.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { slot } from "./fixtures.mjs";
import { PAIRED_KEYS, aggregateArm, aggregatePaired, median, pairedDifference, percentile, spread, summarizeArm } from "./stats.mjs";

test("percentile is the nearest rank, as the bench's own reports take it", () => {
  const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentile(v, 0.5), 50);
  assert.equal(percentile(v, 0.99), 100);
  assert.equal(percentile(v, 0.01), 10);
  assert.equal(percentile([3, 1, 2], 0.5), 2); // unsorted input
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([null, NaN, 4], 0.5), 4); // nulls and NaN are not values
});

test("median averages the middle pair of an even count", () => {
  assert.equal(median([1, 2, 3, 10]), 2.5);
  assert.equal(median([4, 1, 9]), 4);
  assert.equal(median([]), null);
});

test("spread gives the count, extremes, mean, median and sample standard deviation", () => {
  const s = spread([1, 2, 3, 4, 5]);
  assert.deepEqual({ n: s.n, min: s.min, max: s.max, mean: s.mean, median: s.median }, { n: 5, min: 1, max: 5, mean: 3, median: 3 });
  assert.equal(s.sd, 1.581); // sqrt(10 / 4)
  assert.equal(spread([7]).sd, null);
  assert.equal(spread([]).n, 0);
});

test("summarizeArm takes the percentiles of the raw columns and the per-pass p50", () => {
  const cpu = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100: p50 is 50, p99 is 99
  const s = summarizeArm(slot(100, { cpuMs: cpu, drawListsMs: Array.from({ length: 100 }, (_, i) => (i % 2 ? 4 : 2)) }, { shadow: Array.from({ length: 100 }, () => 1.5), gi: Array.from({ length: 100 }, () => null) }));
  assert.equal(s.frames, 100);
  assert.deepEqual(s.cpuMs, { p50: 50, p99: 99 });
  assert.equal(s.drawListsMs.mean, 3);
  assert.deepEqual(s.parts, { syncMs: 1, prepareMs: 1.5, passesMs: 2.5, submitMs: 0.5 });
  assert.deepEqual(s.gpuMs, { p50: 8, samples: 100 });
  assert.equal(s.passMs.shadow, 1.5);
  assert.equal(s.passMs.gi, null); // a pass with no time
  assert.equal(s.drawCalls.p50, 1200);
  assert.equal(s.threadBusyMsPerFrame, null);
});

test("summarizeArm has no GPU time when no frame had one", () => {
  assert.equal(summarizeArm(slot(10, { gpuMs: Array.from({ length: 10 }, () => null) })).gpuMs, null);
});

test("the paired difference is core minus ts, so a faster core is negative, and per pass of the path", () => {
  const ts = slot(100, { cpuMs: Array.from({ length: 100 }, () => 6), drawListsMs: Array.from({ length: 100 }, () => 3) });
  // The core: 1.5 ms lower in pass 0, 0.5 ms lower in pass 1.
  const core = slot(100, { cpuMs: Array.from({ length: 100 }, (_, i) => (i < 50 ? 4.5 : 5.5)), drawListsMs: Array.from({ length: 100 }, () => 1) });
  const d = pairedDifference(summarizeArm(ts), summarizeArm(core), { ts, core });
  assert.equal(d.cpuMsP50, -1.5); // nearest rank 50 of 100 is the last 4.5; the ts side is 6 throughout
  assert.deepEqual(d.perPairCpuMsP50, [-1.5, -0.5]);
  assert.equal(d.drawListsMsMean, -2);
  assert.equal(d.drawListsMsP50, -2);
});

test("aggregatePaired and aggregateArm give the medians over the runs and the spread across them", () => {
  const runs = [-1.2, -1.0, -0.8].map((cpu, k) => ({ diff: { cpuMsP50: cpu, cpuMsP99: null, drawListsMsP50: -2, drawListsMsP99: -2, drawListsMsMean: -2.5, perPairCpuMsP50: [] }, k }));
  const p = aggregatePaired(runs);
  assert.deepEqual(p.cpuMsP50.perRun, [-1.2, -1.0, -0.8]);
  assert.equal(p.cpuMsP50.median, -1);
  assert.equal(p.cpuMsP50.min, -1.2);
  assert.equal(p.cpuMsP50.max, -0.8);
  assert.equal(p.cpuMsP50.sd, 0.2);
  assert.equal(p.cpuMsP99.n, 0); // all null
  const arms = [5, 6, 7].map((cpu) => summarizeArm(slot(10, { cpuMs: Array.from({ length: 10 }, () => cpu) })));
  const a = aggregateArm(arms);
  assert.equal(a.frames, 30);
  assert.equal(a.cpuMs.p50, 6);
  assert.deepEqual([a.spread.cpuMsP50.min, a.spread.cpuMsP50.max], [5, 7]);
});

test("stage (b)'s columns: each arm's coreSeamMs and drawn scale, and the paired GPU, scale and seam differences", () => {
  const n = 20;
  const col = (v) => Array.from({ length: n }, () => v);
  const ts = summarizeArm(slot(n, { coreSeamMs: col(0.5), scale: col(1), gpuMs: col(8) }));
  const core = summarizeArm(slot(n, { coreSeamMs: col(0.45), scale: col(0.9), gpuMs: col(8.25) }));
  assert.deepEqual([core.coreSeamMs, core.scale], [{ p50: 0.45, p99: 0.45 }, { p50: 0.9 }]);
  const d = pairedDifference(ts, core, null);
  assert.deepEqual([d.gpuMsP50, d.scaleP50, d.coreSeamMsP50], [0.25, -0.1, -0.05]);
  // A station report without the columns (before its version 4) gives nulls, and no GPU time gives no GPU difference.
  const old = { ...slot(n), columns: Object.fromEntries(Object.entries(slot(n).columns).filter(([k]) => k !== "coreSeamMs" && k !== "scale")) };
  const o = summarizeArm(old);
  assert.deepEqual([o.coreSeamMs, o.scale], [{ p50: null, p99: null }, { p50: null }]);
  assert.deepEqual(Object.values(pairedDifference(o, summarizeArm(slot(n, { gpuMs: col(null) })), null)).slice(-3), [null, null, null]);
  const a = aggregateArm([ts, core, ts]);
  assert.deepEqual([a.coreSeamMs.p50, a.scale.p50], [0.5, 1]);
  assert.ok(PAIRED_KEYS.includes("gpuMsP50") && PAIRED_KEYS.includes("scaleP50") && PAIRED_KEYS.includes("coreSeamMsP50"));
});
