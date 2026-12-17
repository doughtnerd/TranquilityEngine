// Tests for tools/nightcity-bench/compare.mjs (ADR 0780 §3.4's gate). Run: node --test tools/nightcity-bench/compare.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compare, compareCrowdStation, compareFeatureStation, comparePartitionStation, compareStation, formatComparison, formatCrowdReport, formatPartitionReport, formatStreamingComparison, formatFeatureStationComparison, formatFeatureStationReport, formatStationComparison, formatStationReport, framesToReference, main, readReport, summarizeStation, THRESHOLDS } from "./compare.mjs";

/** A report with one mode, `over` replacing any of its numbers. */
function report({ software = true, gpu = null, cpu = 10, draws = 400, tris = 100_000, modes, ...rest } = {}) {
  const mode = (over = {}) => ({
    samples: 120,
    cpuMs: { p50: cpu, p95: cpu * 1.5, p99: cpu * 2 },
    gpuMs: gpu === null ? null : { p50: gpu * 0.8, p95: gpu, p99: gpu * 1.2 },
    gpuSamples: gpu === null ? 0 : 120,
    frameMs: { p50: 16, p95: 18, p99: 20 },
    drawCalls: { p50: draws, max: draws + 10 },
    triangles: { p50: tris, max: tris + 100 },
    internal: [640, 360],
    output: [640, 360],
    scale: 1,
    ...over,
  });
  return {
    version: 1,
    bench: "poses",
    path: "BenchPath",
    scene: "Main",
    frames: 120,
    warmup: 60,
    tier: "Ultra",
    dynamic: false,
    size: [640, 360],
    backend: "webgl2",
    adapter: { vendor: "", architecture: "", description: "", webgl: "SwiftShader", fallback: false },
    software,
    modes: modes ?? { native: mode() },
    skippedModes: [],
    ...rest,
  };
}

test("the same numbers pass every check", () => {
  const r = compare(report(), report());
  assert.equal(r.profile, "software");
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions, []);
  assert.deepEqual(r.checks.map((c) => c.metric), ["internal size", "internal at ratio", "drawCalls p50", "triangles p50", "cpuMs p50"]);
});

test("draw calls and triangles may move 3 % either way, not more", () => {
  assert.equal(THRESHOLDS.counts, 0.03);
  assert.deepEqual(compare(report({ draws: 412, tris: 97_000 }), report()).regressions, []); // +3 %, -3 %
  const more = compare(report({ draws: 413 }), report()).regressions;
  assert.deepEqual(more.map((c) => c.metric), ["drawCalls p50"]);
  const fewer = compare(report({ tris: 96_900 }), report()).regressions;
  assert.deepEqual(fewer.map((c) => c.metric), ["triangles p50"]); // fewer counts too: culling changed what's drawn
});

test("software: CPU p50 may grow to x1.25 of the baseline; GPU time isn't gated", () => {
  assert.deepEqual(compare(report({ cpu: 12.5 }), report({ cpu: 10 })).regressions, []);
  assert.deepEqual(
    compare(report({ cpu: 12.6 }), report({ cpu: 10 })).regressions.map((c) => c.metric),
    ["cpuMs p50"],
  );
  assert.deepEqual(compare(report({ cpu: 5 }), report({ cpu: 10 })).regressions, []); // faster is fine
  assert.ok(!compare(report({ gpu: 50 }), report({ gpu: 5 })).checks.some((c) => c.metric.startsWith("gpu")));
});

test("a real GPU: GPU p95 may grow to x1.10; CPU time isn't gated", () => {
  const hw = (o) => report({ software: false, backend: "webgpu", ...o });
  assert.deepEqual(compare(hw({ gpu: 11, cpu: 30 }), hw({ gpu: 10, cpu: 10 })).regressions, []);
  assert.deepEqual(
    compare(hw({ gpu: 11.2 }), hw({ gpu: 10 })).regressions.map((c) => c.metric),
    ["gpuMs p95"],
  );
});

test("a real GPU without GPU time on either side gates the counts only, with a note", () => {
  const hw = (o) => report({ software: false, backend: "webgpu", ...o });
  const r = compare(hw({ gpu: null }), hw({ gpu: 10 }));
  assert.deepEqual(r.checks.map((c) => c.metric), ["internal size", "internal at ratio", "drawCalls p50", "triangles p50"]);
  assert.match(r.notes.join("\n"), /no GPU time in the report/);
});

test("the profile can be forced either way", () => {
  assert.equal(compare(report({ software: false, gpu: 10 }), report({ software: false, gpu: 10 }), { profile: "software" }).checks.at(-1).metric, "cpuMs p50");
  assert.equal(compare(report({ gpu: 10 }), report({ gpu: 10 }), { profile: "hardware" }).checks.at(-1).metric, "gpuMs p95");
});

test("reports of another bench, path, frame count, tier, backend, size or mode set can't be compared", () => {
  for (const [key, value] of [["bench", "path"], ["path", "orbit"], ["frames", 1800], ["tier", "Low"], ["backend", "webgpu"], ["size", [1280, 720]], ["dynamic", true]]) {
    assert.match(compare(report({ [key]: value }), report()).mismatch.join("\n"), new RegExp(`^${key}:`), key);
  }
  const missing = report({ modes: {} });
  assert.match(compare(missing, report()).mismatch.join("\n"), /mode native is in the baseline but not in the report/);
  const extra = report();
  extra.modes.quality = extra.modes.native;
  assert.match(compare(extra, report()).notes.join("\n"), /mode quality is new/);
});

// The upscaling station (ADR 0780 §1.2): per mode, at a fixed scale, the internal size is the baseline's and the mode's
// ratio of the output.
/** A mode's numbers at `internal` of a 640x360 output, as the bench reports them. */
function upscaled(internal, over = {}) {
  return { ...report().modes.native, internal, output: [640, 360], scale: internal[0] / 640, ...over };
}
const station = (modes, o = {}) => report({ modes, ...o });
const STATION = { nativeAA: upscaled([640, 360]), quality: upscaled([426, 240]), performance: upscaled([320, 180]), ultraPerformance: upscaled([214, 120]) };

test("upscaling station: every mode at its own ratio passes", () => {
  const r = compare(station(STATION), station(STATION));
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions, []);
  for (const mode of Object.keys(STATION)) {
    assert.deepEqual(r.checks.filter((c) => c.mode === mode).map((c) => c.metric), ["internal size", "internal at ratio", "drawCalls p50", "triangles p50", "cpuMs p50"], mode);
  }
});

test("upscaling station: a mode that stops upscaling fails as that mode's regression", () => {
  const now = { ...STATION, performance: upscaled([640, 360]) };
  const r = compare(station(now), station(STATION));
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions.map((c) => `${c.mode} ${c.metric}`), ["performance internal size"]);
  assert.match(r.notes.join("\n"), /mode performance drew every pixel \(640x360\)/);
  assert.match(formatComparison(r), /FAIL performance\s+internal size\s+320x180 -> 640x360 \(limit same\)/);
});

test("upscaling station: a mode at another ratio fails both size checks; the other modes pass", () => {
  const wrong = { ...STATION, quality: upscaled([384, 216]) }; // 1.67 instead of 1.5
  const r = compare(station(wrong), station(STATION));
  assert.deepEqual(r.regressions.map((c) => `${c.mode} ${c.metric}`), ["quality internal size", "quality internal at ratio"]);
  // A baseline recorded wrong is caught too, against the mode's own ratio.
  const both = compare(station(wrong), station(wrong));
  assert.deepEqual(both.regressions.map((c) => `${c.mode} ${c.metric}`), ["quality internal at ratio"]);
});

test("upscaling station: counts and CPU time are gated per mode", () => {
  const now = { ...STATION, performance: upscaled([320, 180], { cpuMs: { p50: 20, p95: 30, p99: 40 } }) };
  const r = compare(station(now), station(STATION));
  assert.deepEqual(r.regressions.map((c) => `${c.mode} ${c.metric}`), ["performance cpuMs p50"]);
});

test("upscaling station: a baseline mode the bench skipped is a regression, not a mismatch", () => {
  const { performance: _, ...rest } = STATION;
  const r = compare(station(rest, { skippedModes: ["performance"] }), station(STATION));
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions.map((c) => `${c.mode} ${c.metric}`), ["performance applied"]);
});

test("upscaling station: on a tier that doesn't upscale, every mode draws every pixel with a note, and passes", () => {
  const flat = Object.fromEntries(Object.keys(STATION).map((m) => [m, upscaled([640, 360])]));
  const r = compare(station(flat), station(flat));
  assert.deepEqual(r.regressions, []);
  assert.equal(r.notes.filter((n) => /drew every pixel/.test(n)).length, 3); // quality, performance, ultraPerformance
});

test("upscaling station: with dynamic resolution the internal size isn't gated", () => {
  const moving = { ...STATION, performance: upscaled([300, 168]) };
  const r = compare(station(moving, { dynamic: true }), station(STATION, { dynamic: true }));
  assert.deepEqual(r.regressions, []);
  assert.ok(!r.checks.some((c) => c.metric.startsWith("internal")));
  assert.match(r.notes.join("\n"), /dynamic resolution moves the internal size/);
});

test("the command: exit 0 without a baseline, 1 on a regression, 2 when not comparable; --update-baseline writes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-compare-"));
  const now = join(dir, "now.json");
  const base = join(dir, "base", "baseline.json");
  // The report as the console line, inside a log, reads too.
  writeFileSync(now, `noise\n[nightcity-bench] ${JSON.stringify(report({ draws: 500 }))}\nmore noise\n`);
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(" "));
  try {
    assert.equal(main([now, base]), 0);
    assert.match(lines.join("\n"), /no baseline/);
    assert.equal(main([now, base, "--update-baseline"]), 0);
    assert.deepEqual(readReport(base), readReport(now));
    assert.equal(main([now, base]), 0);
    writeFileSync(now, JSON.stringify(report({ draws: 600 })));
    assert.equal(main([now, base]), 1);
    assert.match(lines.at(-1), /1 regression/);
    writeFileSync(now, JSON.stringify(report({ draws: 500, tier: "Low" })));
    assert.equal(main([now, base]), 2);
  } finally {
    console.log = log;
  }
});

test("formatComparison names each check with its change and limit", () => {
  const text = formatComparison(compare(report({ draws: 440 }), report()));
  assert.match(text, /FAIL native\s+drawCalls p50\s+400 -> 440 \(\+10\.0%, limit ±3%\)/);
  assert.match(text, /ok {3}native\s+cpuMs p50/);
  assert.match(text, /result: 1 regression/);
});

// --- The cluster station (ADR 0781 §9): its three gates ----------------------------------------------------------------

/** One view's numbers: CPU p50 `cpu`, GPU p50/p95 from `gpu` (null: no timestamp-query), cluster triangles `[min, p50, max]` (null: no counters). */
function view(cpu, { gpu = null, tris = null, frame = 16 } = {}) {
  return {
    samples: 90,
    cpuMs: { p50: cpu, p95: cpu * 1.5, p99: cpu * 2 },
    gpuMs: gpu === null ? null : { p50: gpu, p95: gpu * 1.25, p99: gpu * 1.5 },
    gpuSamples: gpu === null ? 0 : 90,
    frameMs: { p50: frame, p95: frame * 1.1, p99: frame * 1.2 },
    drawCalls: { p50: 300, max: 320 },
    triangles: { p50: 200_000, max: 250_000 },
    internal: [1920, 1080],
    output: [1920, 1080],
    scale: 1,
    clusters: tris === null ? null : { samples: 90, instances: { min: 80, p50: 90, max: 100 }, visible: { min: 10_000, p50: 12_000, max: 14_000 }, triangles: { min: tris[0], p50: tris[1], max: tris[2] } },
    passMs: null,
  };
}
/** A run of the three views, each from `v(viewIndex)`. */
const runOf = (v) => ({ path: v(0), still: v(1), turn: v(2) });
/**
 * A cluster-station report: a pair per entry of `on` and `off` (CPU p50 in ms for every view, or a function of the view
 * index), on WebGPU on a real GPU unless `over` says otherwise.
 */
function stationReport({ on = [8, 8, 8], off = [10, 10, 10], gpu = false, tris = [3_000_000, 3_300_000, 3_600_000], offTris = tris && [0, 0, 0], over = {} } = {}) {
  const side = (cpu, t) => runOf(() => view(cpu, { gpu: gpu ? cpu * 0.5 : null, tris: t }));
  return {
    version: 1,
    bench: "clusters",
    path: "ClusterPath",
    scene: "Main",
    frames: 600,
    stillFrames: 120,
    turnFrames: 90,
    warmup: 60,
    tier: "Ultra",
    upscaling: "nativeAA",
    dynamic: false,
    size: [1920, 1080],
    backend: "webgpu",
    adapter: { vendor: "x", architecture: "y", description: "A GPU", webgl: "", fallback: false },
    software: false,
    clusters: "ab",
    pairs: on.map((cpu, k) => ({ order: k % 2 ? ["off", "on"] : ["on", "off"], on: side(cpu, tris), off: side(off[k], offTris) })),
    ...over,
  };
}
const failed = (r) => r.regressions.map((c) => `${c.mode} ${c.metric}`);
const skippedGates = (r) => r.skipped.map((s) => s.gate);

test("station: clusters faster than off, triangles flat, and no baseline: passes, the frame-time gate skipped with its reason", () => {
  const r = compareStation(stationReport({ gpu: true }), null);
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions, []);
  assert.deepEqual(r.checks.map((c) => `${c.mode} ${c.metric}`), ["path on vs off gpuMs p50", "still on vs off gpuMs p50", "turn on vs off gpuMs p50", "all cluster triangles with clusters off", "all triangles densest/emptiest"]);
  assert.deepEqual(skippedGates(r), ["frame time"]);
  assert.match(r.skipped[0].reason, /no baseline/);
  const text = formatStationComparison(r);
  assert.match(text, /skip frame time: no baseline/);
  assert.match(text, /\n\[nightcity-bench\] PASS/);
});

test("station: clusters on slower than off by more than the spread fails that view", () => {
  // Every pair 20 % slower with clusters on: the spread is 0, so the 3 % floor is what's allowed.
  const r = compareStation(stationReport({ on: [12, 12, 12], off: [10, 10, 10] }), null, { profile: "software" });
  assert.deepEqual(failed(r), ["path on vs off cpuMs p50", "still on vs off cpuMs p50", "turn on vs off cpuMs p50"]);
  const c = r.checks[0];
  assert.equal(c.delta, 2);
  assert.equal(c.pairs, 3);
  assert.match(formatStationComparison(r), /FAIL path\s+on vs off cpuMs p50\s+10 -> 12 .*\+2\.00 ± 0\.00 ms over 3 pair/);
  assert.match(formatStationComparison(r), /\n\[nightcity-bench\] FAIL \(3 gate check\(s\) failed\)/);
});

test("station: a difference inside the paired spread is allowed, one outside it is not", () => {
  // Deltas +1.5, -2.5, +3.5: mean +0.833, spread (sd) 3.05: inside.
  const noisy = stationReport({ on: [11.5, 7.5, 13.5], off: [10, 10, 10] });
  assert.deepEqual(failed(compareStation(noisy, null, { profile: "software" })), []);
  // Deltas +3, +3.2, +2.8: mean +3, spread 0.2: outside.
  const steady = stationReport({ on: [13, 13.2, 12.8], off: [10, 10, 10] });
  assert.equal(failed(compareStation(steady, null, { profile: "software" })).length, 3);
  // The allowance is the spread, not a looser threshold: the same mean with the spread of the first passes only through it.
  const [path] = compareStation(noisy, null, { profile: "software" }).checks;
  assert.ok(path.delta > 0 && path.delta <= path.spread);
});

test("station: with one pair there is no spread: the 3 % floor of the off time is allowed", () => {
  assert.deepEqual(failed(compareStation(stationReport({ on: [10.3], off: [10] }), null, { profile: "software" })), []);
  assert.equal(failed(compareStation(stationReport({ on: [10.5], off: [10] }), null, { profile: "software" })).length, 3);
});

test("station: a real GPU compares GPU time; without GPU time it compares frame time and says so", () => {
  const withGpu = compareStation(stationReport({ gpu: true, on: [12, 12, 12] }), null);
  assert.deepEqual(failed(withGpu), ["path on vs off gpuMs p50", "still on vs off gpuMs p50", "turn on vs off gpuMs p50"]);
  // An adapter without timestamp-query: no GPU time, so the frame time (equal on both sides here) is what's compared; no failure.
  const noGpu = compareStation(stationReport({ gpu: false, on: [12, 12, 12] }), null);
  assert.deepEqual(failed(noGpu), []);
  assert.ok(noGpu.checks.every((c) => !c.metric.includes("gpuMs")));
  assert.deepEqual(noGpu.checks.slice(0, 3).map((c) => c.metric), ["on vs off frameMs p50", "on vs off frameMs p50", "on vs off frameMs p50"]);
  assert.match(noGpu.notes.join("\n"), /no GPU time on some run \(an adapter without timestamp-query\)/);
});

test("station: the triangles drawn may differ x1.5 from the emptiest frame to the densest, not more", () => {
  assert.equal(THRESHOLDS.trianglesSpread, 1.5);
  const at = (hi) => compareStation(stationReport({ tris: [2_000_000, 2_500_000, hi] }), null);
  assert.deepEqual(failed(at(3_000_000)), []); // exactly x1.5
  const over = at(3_100_000);
  assert.deepEqual(failed(over), ["all triangles densest/emptiest"]);
  assert.match(formatStationComparison(over), /FAIL all\s+triangles densest\/emptiest\s+2000000 -> 3100000 \(limit ≤×1\.5 \(path to path\)/);
});

test("station: the emptiest and densest views are found across views and pairs", () => {
  const report = stationReport();
  report.pairs[1].on.still = view(8, { gpu: 4, tris: [1_000_000, 1_500_000, 2_000_000] }); // one view of one pair draws far less
  const r = compareStation(report, null);
  assert.deepEqual(failed(r), ["all triangles densest/emptiest"]);
  assert.match(r.checks.at(-1).limit, /still to path/);
});

test("station: a view that drew no cluster triangle fails the triangles gate instead of passing on zeros", () => {
  const dead = compareStation(stationReport({ tris: [0, 0, 0] }), null);
  assert.deepEqual(failed(dead), ["all cluster triangles"]);
  const hole = stationReport();
  hole.pairs[0].on.turn = view(8, { gpu: 4, tris: [0, 3_000_000, 3_300_000] }); // a frame that drew nothing, between full ones
  assert.deepEqual(failed(compareStation(hole, null)), ["all triangles densest/emptiest"]);
  assert.equal(compareStation(hole, null).checks.at(-1).ratio, Infinity);
});

test("station: a cluster triangle with clusters off (Graphics.clusters false, ADR 0788) fails: the switch didn't take", () => {
  const report = stationReport();
  report.pairs[1].off.turn = view(10, { tris: [0, 0, 1_200] });
  const r = compareStation(report, null);
  assert.deepEqual(failed(r), ["turn cluster triangles with clusters off"]);
  assert.match(formatStationComparison(r), /FAIL turn\s+cluster triangles with clusters off/);
  // Only one side measured (clusters=on): nothing to check on the off side.
  const onOnly = stationReport({ over: { clusters: "on" } });
  for (const p of onOnly.pairs) delete p.off;
  assert.ok(!compareStation(onOnly, null).checks.some((c) => c.metric === "cluster triangles with clusters off"));
});

test("station: no cluster counters in the build's frame stats skips the triangles gate, with its reason", () => {
  const r = compareStation(stationReport({ tris: null }), null);
  assert.deepEqual(r.regressions, []);
  assert.deepEqual(skippedGates(r), ["frame time", "triangles flat"]);
  assert.match(r.skipped[1].reason, /no cluster counters/);
  assert.match(formatStationComparison(r), /skip triangles flat: this report's frame stats carry no cluster counters \(clusterTriangles, public since ADR 0788\)/);
  // The A/B gate doesn't need them.
  assert.equal(r.checks.filter((c) => c.metric.startsWith("on vs off")).length, 3);
});

test("station: a WebGL2 run, where clusters are unavailable, skips both cluster gates with a printed reason and doesn't fail", () => {
  // Both sides draw the classic levels, so the 'on' side is not slower by any measure: 20 % slower here must not even be looked at.
  const r = compareStation(stationReport({ on: [12, 12, 12], tris: null, over: { backend: "webgl2" } }), null, { profile: "software" });
  assert.deepEqual(r.regressions, []);
  assert.deepEqual(r.checks, []);
  assert.deepEqual(skippedGates(r), ["frame time", "clusters not slower", "triangles flat"]);
  assert.match(r.skipped[1].reason, /clusters need WebGPU and this run drew with WEBGL2/);
  const text = formatStationComparison(r);
  assert.match(text, /skip clusters not slower: clusters need WebGPU and this run drew with WEBGL2: both sides drew the classic levels/);
  assert.match(text, /skip triangles flat: clusters need WebGPU/);
  assert.match(text, /\n\[nightcity-bench\] PASS \(3 gate\(s\) skipped, see above\)/);
});

test("station: only one side measured (clusters=on) skips the A/B gate, still gating the triangles", () => {
  const report = stationReport({ over: { clusters: "on" } });
  report.pairs = report.pairs.map((p) => ({ ...p, order: ["on"], off: null }));
  const r = compareStation(report, null);
  assert.deepEqual(r.regressions, []);
  assert.match(r.skipped.find((s) => s.gate === "clusters not slower").reason, /only clusters on was measured/);
  assert.deepEqual(r.checks.map((c) => c.metric), ["triangles densest/emptiest"]);
});

test("station: the frame-time gate holds M2's limits per side and view: software CPU p50 x1.25, a real GPU's GPU p95 x1.10", () => {
  const soft = (o) => stationReport({ ...o, over: { software: true, backend: "webgl2", tris: null } });
  const base = soft();
  assert.deepEqual(failed(compareStation(soft({ on: [10, 10, 10], off: [12.5, 12.5, 12.5] }), base)), []); // off x1.25 of 10, on faster
  const slow = compareStation(soft({ on: [8, 8, 8], off: [12.6, 12.6, 12.6] }), base);
  assert.deepEqual(failed(slow), ["off path cpuMs p50", "off still cpuMs p50", "off turn cpuMs p50"]);
  // The on side too (on a real GPU, GPU p95, x1.10).
  const hw = (o) => stationReport({ gpu: true, ...o });
  const hwBase = hw();
  assert.deepEqual(failed(compareStation(hw({ on: [8.8, 8.8, 8.8] }), hwBase)), []); // 8 -> 8.8 is x1.10
  assert.deepEqual(failed(compareStation(hw({ on: [8.9, 8.9, 8.9] }), hwBase)), ["on path gpuMs p95", "on still gpuMs p95", "on turn gpuMs p95"]);
  assert.deepEqual(compareStation(hw({ on: [8.9, 8.9, 8.9] }), hwBase).checks.filter((c) => c.metric === "gpuMs p95").map((c) => c.mode), ["on path", "on still", "on turn", "off path", "off still", "off turn"]);
});

test("station: the frame-time gate with a missing GPU timing (no timestamp-query) is skipped with a reason, not failed", () => {
  const hwBase = stationReport({ gpu: true });
  const noGpu = compareStation(stationReport({ gpu: false, on: [9, 9, 9] }), hwBase);
  assert.deepEqual(noGpu.regressions, []);
  assert.ok(!noGpu.checks.some((c) => c.metric === "gpuMs p95"));
  assert.match(noGpu.notes.join("\n"), /on path: no GPU time in the report, so GPU time isn't gated \(an adapter without timestamp-query\?\)/);
  assert.match(noGpu.skipped.find((s) => s.gate === "frame time").reason, /no GPU time on either side/);
  // The baseline without it is the same, the other way round.
  assert.match(compareStation(stationReport({ gpu: true }), stationReport({ gpu: false })).notes.join("\n"), /no GPU time in the baseline/);
});

test("station: reports of another size, tier, backend, upscaling mode or frame count can't be compared", () => {
  for (const [key, value] of [["size", [1280, 720]], ["tier", "Low"], ["backend", "webgl2"], ["upscaling", "performance"], ["frames", 300], ["stillFrames", 60], ["dynamic", true]]) {
    const r = compareStation(stationReport({ over: { [key]: value } }), stationReport());
    assert.match(r.mismatch.join("\n"), new RegExp(`^${key}:`), key);
  }
  assert.match(compareStation(stationReport({ on: [], off: [] }), null).mismatch.join("\n"), /no pairs/);
});

test("station: the summary and the report's lines give each view's time as mean ± spread over the pairs", () => {
  const report = stationReport({ on: [8, 9, 10], off: [10, 10, 10] });
  const s = summarizeStation(report);
  assert.equal(s.path.on.pairs, 3);
  assert.equal(s.path.on.cpuMs.mean, 9);
  assert.equal(s.path.on.cpuMs.spread, 1);
  assert.equal(s.path.off.cpuMs.spread, 0);
  assert.equal(s.path.on.gpuMs, null);
  assert.match(formatStationReport(report), /path\s+on\s+9\.00 ± 1\.00\s+n\/a/);
});

test("the command on a station report: PASS exits 0, FAIL exits 1, a different size 2; without a baseline the A/B gates still run", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-station-"));
  const now = join(dir, "now.json");
  const base = join(dir, "baseline.json");
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(" "));
  try {
    writeFileSync(now, `[nightcity-bench] ${JSON.stringify(stationReport({ gpu: true }))}\n`);
    assert.equal(main([now, base]), 0); // no baseline file
    assert.match(lines.join("\n"), /skip frame time: no baseline/);
    assert.match(lines.at(-1), /\[nightcity-bench\] PASS/);
    writeFileSync(now, JSON.stringify(stationReport({ gpu: true, on: [14, 14, 14] })));
    assert.equal(main([now, base]), 1); // no baseline file, A/B fails
    assert.match(lines.at(-1), /\[nightcity-bench\] FAIL/);
    writeFileSync(now, JSON.stringify(stationReport({ gpu: true })));
    assert.equal(main([now, base, "--update-baseline"]), 0);
    assert.equal(main([now, base]), 0);
    assert.match(lines.join("\n"), /ok\s+on path\s+gpuMs p95/);
    writeFileSync(now, JSON.stringify(stationReport({ gpu: true, over: { size: [1280, 720] } })));
    assert.equal(main([now, base]), 2);
    assert.match(lines.at(-1), /NOT COMPARABLE/);
  } finally {
    console.log = log;
  }
});

// --- The `shadows=` and `lights=` flags on the path (ADR 0782 §10, 0783 §11) ------------------------------------------

test("a path run with shadows= or lights= compares only with a baseline of the same setting", () => {
  assert.deepEqual(compare(report({ shadows: "vsm" }), report({ shadows: "vsm" })).mismatch, []);
  assert.match(compare(report({ shadows: "vsm" }), report({ shadows: "cascades" })).mismatch.join(), /shadows: "cascades" in the baseline, "vsm" now/);
  assert.match(compare(report({ lights: "sampled" }), report()).mismatch.join(), /lights: undefined in the baseline, "sampled" now/);
  assert.deepEqual(compare(report(), report()).mismatch, []); // reports from before the flags
});

test("a path run with ADR 0785's planar=, cookies=, tubes= or decals= compares only with a baseline of the same setting", () => {
  for (const flag of ["planar", "cookies", "tubes", "decals"]) {
    assert.deepEqual(compare(report({ [flag]: "off" }), report({ [flag]: "off" })).mismatch, []);
    assert.match(compare(report({ [flag]: "off" }), report()).mismatch.join(), new RegExp(`${flag}: undefined in the baseline, "off" now`));
  }
});

// --- The shadow and many-lights stations (ADR 0782 §10, 0783 §11) -------------------------------------------------------

const SHADOW_VIEWS = ["plaza", "walk", "car", "turn", "cut", "moon", "spots"];
const LIGHT_VIEWS = ["plaza", "walk", "car", "turn", "neon", "avenue", "fog"];
/** ADR 0784 §12's stations 8–17. */
const GI_VIEWS = ["signs", "plaza", "walk", "car", "turn", "neon", "wet", "garage", "cut", "fog"];
/**
 * A feature-station report: a pair per entry of `on` and `off`, each a GPU p50 in ms for every view (or a function of the
 * view's name); CPU time is the same on both sides. On WebGPU on a real GPU unless `over` says otherwise.
 */
function featureReport(bench, { on = [8, 8, 8], off = [10, 10, 10], gpu = true, passMs = null, over = {} } = {}) {
  const views = bench === "shadows" ? SHADOW_VIEWS : bench === "gi" ? GI_VIEWS : LIGHT_VIEWS;
  const at = (ms, name) => (typeof ms === "function" ? ms(name) : ms);
  const side = (ms) => Object.fromEntries(views.map((name) => [name, { ...view(5, { gpu: gpu ? at(ms, name) : null }), passMs }]));
  return {
    version: 1,
    bench,
    path: "BenchStations",
    scene: "Main",
    views: views.map((name) => ({ name, motion: "still", frames: 120 })),
    warmup: 60,
    settle: 8,
    tier: "High",
    upscaling: "quality",
    dynamic: false,
    size: [1920, 1080],
    backend: "webgpu",
    adapter: { vendor: "x", architecture: "y", description: "A GPU", webgl: "", fallback: false },
    software: false,
    sides: "ab",
    labels: bench === "shadows" ? { on: "vsm", off: "cascades" } : bench === "gi" ? { on: "medium", off: "off" } : { on: "sampled", off: "clustered" },
    pairs: on.map((ms, k) => ({ order: k % 2 ? ["off", "on"] : ["on", "off"], on: side(ms), off: side(off[k]) })),
    ...over,
  };
}

test("shadow station: vsm no worse than cascades at every view passes; the counters and step gates are skipped with their reasons", () => {
  const r = compareFeatureStation(featureReport("shadows"), null);
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.regressions, []);
  assert.deepEqual(r.checks.map((c) => `${c.mode} ${c.metric}`), SHADOW_VIEWS.map((v) => `${v} vsm vs cascades gpuMs p95`));
  assert.deepEqual(skippedGates(r), ["frame time", "counters", "steps within budget"]);
  assert.match(r.skipped[1].reason, /no page counters yet \(ADR 0782 §8\)/);
  assert.match(formatFeatureStationComparison(r, "shadows"), /shadows station compared[\s\S]*\n\[nightcity-bench\] PASS/);
});

test("shadow station: vsm worse than cascades at one view by more than the pairs' spread fails that view", () => {
  const r = compareFeatureStation(featureReport("shadows", { on: [(v) => (v === "cut" ? 14 : 8), (v) => (v === "cut" ? 14.5 : 8), (v) => (v === "cut" ? 13.5 : 8)] }), null);
  assert.deepEqual(failed(r), ["cut vsm vs cascades gpuMs p95"]);
});

test("lights station: sampled no slower than clustered at the avenue, the avenue within 15 % of the plaza", () => {
  const ok = compareFeatureStation(featureReport("lights", { on: [(v) => (v === "avenue" ? 9 : 8), 8.9, 8.9] }), null);
  assert.deepEqual(ok.regressions, []);
  assert.deepEqual(ok.checks.map((c) => `${c.mode} ${c.metric}`), ["avenue sampled vs clustered gpuMs p50", "avenue sampled gpuMs p50 vs plaza"]);
  assert.deepEqual(skippedGates(ok), ["frame time", "counters", "turn convergence", "steps within budget"]);
  // The avenue 50 % dearer than the plaza (still cheaper than clustered): not flat.
  const steep = (v) => (v === "avenue" ? 9 : 6);
  assert.deepEqual(failed(compareFeatureStation(featureReport("lights", { on: [steep, steep, steep] }), null)), ["avenue sampled gpuMs p50 vs plaza"]);
  // Sampled slower than clustered at the avenue.
  const slow = (v) => (v === "avenue" ? 11 : 10);
  assert.deepEqual(failed(compareFeatureStation(featureReport("lights", { on: [slow, slow, slow] }), null)), ["avenue sampled vs clustered gpuMs p50"]);
});

/** `report` with every run of `side` changed by `edit(run, viewName)` (in place; returns the report). */
function editRuns(report, side, edit) {
  for (const p of report.pairs) if (p[side]) for (const [name, run] of Object.entries(p[side])) edit(run, name);
  return report;
}
const lightCounts = (rows, grid, pages) => ({ samples: 90, rows: { min: rows, p50: rows, max: rows }, gridIndices: { min: grid, p50: grid, max: grid }, pagesRequested: { min: pages, p50: pages, max: pages } });

test("lights station: the counters at each sampled view within ±3 % of the baseline's (ADR 0783 §11)", () => {
  const counted = (scale = 1) => editRuns(featureReport("lights"), "on", (run) => (run.lights = lightCounts(520, Math.round(9000 * scale), 40)));
  const same = compareFeatureStation(counted(), counted());
  assert.deepEqual(same.regressions, []);
  assert.equal(same.checks.filter((c) => c.metric.endsWith("p50") && c.limit === "±3%").length, LIGHT_VIEWS.length * 3);
  assert.ok(!skippedGates(same).includes("counters"));
  assert.deepEqual(failed(compareFeatureStation(counted(1.05), counted())), LIGHT_VIEWS.map((v) => `sampled ${v} gridIndices p50`));
  // A baseline from a build without the counters, or none: skipped with the reason.
  assert.match(compareFeatureStation(counted(), featureReport("lights")).skipped.find((s) => s.gate === "counters").reason, /no many-lights counters/);
  assert.match(compareFeatureStation(counted(), null).skipped.find((s) => s.gate === "counters").reason, /no baseline/);
});

test("lights station: at most 8 frames after the turn to 90 % of the reference's energy, the worst sampled run counting", () => {
  assert.equal(framesToReference({ energy: [null, 0.5, 0.8, 0.95, 1], reference: 1 }, 0.9), 3);
  assert.equal(framesToReference({ energy: [0.1, 0.2], reference: 1 }, 0.9), 3); // never: its frames plus one
  assert.equal(framesToReference({ energy: [1], reference: 0 }, 0.9), null);
  const turning = (frames) => editRuns(featureReport("lights"), "on", (run, view) => view === "turn" && (run.convergence = { energy: Array.from({ length: 24 }, (_, k) => (k >= frames ? 1 : 0.5)), reference: 1, referenceFrames: 64 }));
  const fast = compareFeatureStation(turning(6), null);
  assert.deepEqual(fast.regressions, []);
  assert.deepEqual(fast.checks.filter((c) => c.mode === "turn").map((c) => [c.metric, c.now]), [["sampled frames to 90 % of the reference", 6]]);
  assert.ok(!skippedGates(fast).includes("turn convergence"));
  assert.deepEqual(failed(compareFeatureStation(turning(12), null)), ["turn sampled frames to 90 % of the reference"]);
  // Without the record (no route to reference mode) or off a real GPU: skipped, with the reason.
  assert.match(compareFeatureStation(featureReport("lights"), null).skipped.find((s) => s.gate === "turn convergence").reason, /no route to reference mode/);
  assert.match(compareFeatureStation(turning(6).software ? turning(6) : { ...turning(6), software: true }, null).skipped.find((s) => s.gate === "turn convergence").reason, /software rendering/);
});

test("feature stations: the steps' GPU time per pass is held to the record's budget at the first three views", () => {
  const within = compareFeatureStation(featureReport("lights", { passMs: { "manyLights.sampling": { p50: 0.7, p95: 0.8, p99: 0.9 }, "manyLights.denoise": { p50: 1, p95: 1.1, p99: 1.2 }, bloom: { p50: 3, p95: 3, p99: 3 } } }), null);
  assert.deepEqual(within.regressions, []);
  assert.deepEqual(within.checks.filter((c) => c.metric.startsWith("manyLights")).map((c) => [c.mode, c.now]), [["plaza", 1.7], ["walk", 1.7], ["car", 1.7]]);
  const over = compareFeatureStation(featureReport("shadows", { passMs: { "virtualShadows.raster": { p50: 2.5, p95: 3, p99: 3 } } }), null);
  assert.deepEqual(failed(over), ["plaza virtualShadows* GPU ms p50", "walk virtualShadows* GPU ms p50", "car virtualShadows* GPU ms p50"]);
});

test("GI station: the steps' GPU total within ADR 0784 §10 at the plaza, walk and car; no paired race; follow gates skipped", () => {
  const within = compareFeatureStation(featureReport("gi", { on: [12, 12, 12], passMs: { "gi.voxelLight": { p50: 0.5, p95: 0.6, p99: 0.7 }, "gi.probes": { p50: 0.5, p95: 0.6, p99: 0.7 }, "gi.screen": { p50: 2, p95: 2.4, p99: 2.5 }, bloom: { p50: 3, p95: 3, p99: 3 } } }), null);
  assert.deepEqual(within.regressions, []);
  assert.deepEqual(within.checks.map((c) => [c.mode, c.metric, c.now]), [["plaza", "gi* GPU ms p50", 3], ["walk", "gi* GPU ms p50", 3], ["car", "gi* GPU ms p50", 3]]);
  assert.deepEqual(skippedGates(within), ["frame time", "counters", "no pending bricks in clipmap 0 (car)", "turn: ≤ 16 frames to 90 % of the reference", "neon: ≤ 20 frames for the street to follow a sign"]);
  assert.match(within.skipped[1].reason, /no field instance, merged brick or traced probe counters yet \(ADR 0784 §11\)/);
  const over = compareFeatureStation(featureReport("gi", { passMs: { "gi.screen": { p50: 3.8, p95: 4, p99: 4 } } }), null);
  assert.deepEqual(failed(over), ["plaza gi* GPU ms p50", "walk gi* GPU ms p50", "car gi* GPU ms p50"]);
  const webgl = compareFeatureStation(featureReport("gi", { over: { backend: "webgl2" } }), null);
  assert.match(webgl.skipped.find((s) => s.gate === "steps within budget").reason, /global illumination needs WebGPU and this run drew with WEBGL2/);
});

test("feature stations: on WebGL2, in software, or with one side only, the A/B gates are skipped, not failed", () => {
  const webgl = compareFeatureStation(featureReport("shadows", { on: [20, 20, 20], over: { backend: "webgl2" } }), null);
  assert.deepEqual(webgl.regressions, []);
  assert.match(webgl.skipped.find((s) => s.gate.startsWith("vsm")).reason, /need WebGPU and this run drew with WEBGL2/);
  const software = compareFeatureStation(featureReport("lights", { on: [20, 20, 20], over: { software: true } }), null);
  assert.deepEqual(software.regressions, []);
  assert.match(software.skipped.find((s) => s.gate === "avenue flat").reason, /software rendering/);
  const one = featureReport("shadows", { over: { sides: "on" } });
  assert.match(compareFeatureStation(one, null).skipped.find((s) => s.gate.startsWith("vsm")).reason, /only vsm was measured/);
});

test("feature stations: the frame-time gate against a baseline, per side and view, and another view list can't compare", () => {
  const base = featureReport("lights");
  const same = compareFeatureStation(featureReport("lights"), base);
  assert.deepEqual(same.mismatch, []);
  assert.equal(same.checks.filter((c) => c.metric === "gpuMs p95").length, 14);
  const slower = compareFeatureStation(featureReport("lights", { on: [9.5, 9.5, 9.5], off: [11, 11, 11] }), base);
  assert.ok(failed(slower).includes("sampled plaza gpuMs p95"));
  const other = compareFeatureStation(featureReport("lights", { over: { views: [{ name: "plaza", motion: "still", frames: 60 }] } }), base);
  assert.match(other.mismatch.join(), /views:/);
});

test("GI station: a run with other traced reflections than its baseline can't compare (ADR 0784 §12, reflections=)", () => {
  const base = featureReport("gi", { over: { reflections: "medium" } });
  assert.deepEqual(compareFeatureStation(featureReport("gi", { over: { reflections: "medium" } }), base).mismatch, []);
  assert.match(compareFeatureStation(featureReport("gi", { over: { reflections: "off" } }), base).mismatch.join(), /reflections:/);
});

test("the command on a feature-station report prints its table's gates and PASS or FAIL", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-feature-"));
  const now = join(dir, "now.json");
  const base = join(dir, "baseline.json");
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(" "));
  try {
    writeFileSync(now, JSON.stringify(featureReport("lights")));
    assert.equal(main([now, base]), 0);
    assert.match(lines.at(-1), /\[nightcity-bench\] PASS/);
    writeFileSync(now, JSON.stringify(featureReport("shadows", { on: [14, 14, 14] })));
    assert.equal(main([now, base]), 1);
    assert.match(lines.at(-1), /\[nightcity-bench\] FAIL/);
  } finally {
    console.log = log;
  }
  assert.match(formatFeatureStationReport(featureReport("shadows")), /moon\s+cascades\s+5\.00 ± 0\.00\s+10\.00 ± 0\.00/);
});

// --- The partition and crowd stations (ADR 0786 §1.10, §4.10) ----------------------------------------------------------

/** A partition station view: frame ms p50/p99, spikes, pool misses and counts. */
function partitionView({ p50 = 10, p99 = 11, gpu = null, spikes = 0, poolMisses = 0, active = 16, triangles = 2_000_000 } = {}) {
  return {
    frames: { samples: 100, cpuMs: { p50: 5, p95: 6, p99: 7 }, gpuMs: gpu, frameMs: { p50, p95: p99, p99 }, drawCalls: { p50: 900, max: 950 }, triangles: { p50: triangles, max: triangles } },
    frameMax: p99 + 1,
    streamingMs: { p50: 0.4, max: 1.8 },
    cellsPending: { p50: 0, max: 3 },
    overBudget: spikes,
    spikes,
    poolMisses,
    counts: { active, loaded: 24, loading: 0, hlodDrawn: 120, assetsInUse: 300, drawCalls: 900, triangles },
  };
}
function partitionReport({ software = false, laps = [partitionView({ poolMisses: 40 }), partitionView()], streams = true, ...rest } = {}) {
  return { version: 1, bench: "partition", path: "BenchStations", scene: "main", streams, world: 3000, speed: 30, laps, teleport: { free: { ms: 800, frames: 48, counts: partitionView().counts }, hold: { ms: 350, frames: 21, counts: partitionView().counts } }, rooftop: partitionView({ gpu: { p50: 6, p95: 7, p99: 8 } }), corner: partitionView({ gpu: { p50: 5, p95: 6, p99: 7 } }), warmup: 60, settle: 8, tier: "High", upscaling: "nativeAA", dynamic: false, size: [1920, 1080], backend: "webgpu", adapter: { description: "GPU" }, software, ...rest };
}

test("partition station: a warm drive passes; the first lap's pool misses don't count", () => {
  const r = comparePartitionStation(partitionReport(), null);
  assert.deepEqual(r.regressions, []);
  assert.ok(r.checks.some((c) => c.metric === "pool misses, laps 2+" && c.pass));
  assert.ok(r.checks.some((c) => c.metric === "frame ms p99/p50" && c.pass));
  // Without a baseline, the counts and GPU-time gates are skipped with their reason.
  assert.deepEqual(r.skipped.map((s) => s.gate), ["counts within ±3 %", "GPU time at the rooftop and the corner"]);
  assert.match(formatStreamingComparison(r, "partition"), /partition station compared[\s\S]*PASS/);
  assert.match(formatPartitionReport(partitionReport()), /drive lap 2[\s\S]*teleport \(hold\): ready in 350 ms/);
});

test("partition station: pool misses after the first lap, a hitchy warm lap, a streaming spike and a whole load each fail", () => {
  const failing = (over) => comparePartitionStation(partitionReport(over), null).regressions.map((c) => `${c.mode} ${c.metric}`);
  assert.deepEqual(failing({ laps: [partitionView(), partitionView({ poolMisses: 2 })] }), ["drive pool misses, laps 2+"]);
  assert.deepEqual(failing({ laps: [partitionView(), partitionView({ p99: 13 })] }), ["drive lap 2 frame ms p99/p50"]);
  assert.deepEqual(failing({ laps: [partitionView(), partitionView({ spikes: 1 })] }), ["drive lap 2 streaming spikes"]);
  assert.deepEqual(failing({ streams: false }), ["world streams"]);
  // The first lap's hitches warm the pool: not gated.
  assert.deepEqual(failing({ laps: [partitionView({ p99: 40, spikes: 9 }), partitionView()] }), []);
});

test("partition station: software rendering skips the timing gates but keeps the counters'", () => {
  const r = comparePartitionStation(partitionReport({ software: true, laps: [partitionView(), partitionView({ p99: 50, spikes: 4, poolMisses: 1 })] }), partitionReport({ software: true }));
  assert.deepEqual(r.regressions.map((c) => c.metric), ["pool misses, laps 2+"]);
  assert.ok(r.skipped.some((s) => s.gate.startsWith("drive p99") && /software rendering/.test(s.reason)));
  assert.ok(r.skipped.some((s) => s.gate === "GPU time at the rooftop and the corner"));
});

test("partition station: counts within ±3 % per station, GPU time at the rooftop and corner, against the baseline", () => {
  const base = partitionReport();
  assert.deepEqual(comparePartitionStation(partitionReport(), base).regressions, []);
  const fewer = partitionReport({ corner: partitionView({ active: 12, gpu: { p50: 5, p95: 6, p99: 7 } }) });
  assert.deepEqual(comparePartitionStation(fewer, base).regressions.map((c) => `${c.mode} ${c.metric}`), ["corner active"]);
  const slower = partitionReport({ rooftop: partitionView({ gpu: { p50: 9, p95: 9, p99: 9 } }) });
  assert.deepEqual(comparePartitionStation(slower, base).regressions.map((c) => `${c.mode} ${c.metric}`), ["rooftop gpuMs p95"]);
  // Another world (drive length) or tier can't be compared.
  assert.deepEqual(comparePartitionStation(partitionReport({ world: 500 }), base).mismatch, ["world: 3000 in the baseline, 500 now"]);
  // One lap: no warm lap to gate.
  const one = comparePartitionStation(partitionReport({ laps: [partitionView()] }), null);
  assert.ok(one.skipped.some((s) => s.gate === "no pool misses after the first lap"));
});

/** A crowd station report: the 5,000 view, the 250 A/B and the 60 s run's counters. */
function crowdReport({ software = false, gpu5000 = { p50: 9, p95: 10, p99: 11 }, crowd = { p50: 4, p95: 5, p99: 6 }, walkers = { p50: 4, p95: 5, p99: 6 }, allocations = { seconds: 60, poolMisses: 0, heroRefusals: 0 }, ...rest } = {}) {
  const view = (gpuMs) => ({ samples: 100, cpuMs: { p50: 6, p95: 7, p99: 8 }, gpuMs, frameMs: { p50: 16, p95: 17, p99: 18 }, drawCalls: { p50: 900, max: 950 }, triangles: { p50: 1e6, max: 1e6 } });
  return { version: 1, bench: "crowds", path: "BenchStations", tier: "High", upscaling: "nativeAA", dynamic: false, size: [1920, 1080], backend: "webgpu", software, views: { crowd1000: view(gpu5000), crowd2500: view(gpu5000), crowd5000: view(gpu5000) }, ab: { crowd: view(crowd), walkers: view(walkers) }, allocations, ...rest };
}

test("crowd station: 5,000 agents against the baseline, 250 agents against 250 walkers, no allocation in 60 s", () => {
  const ok = compareCrowdStation(crowdReport(), crowdReport());
  assert.deepEqual(ok.regressions, []);
  assert.equal(ok.checks.length, 4);
  const failing = (over, base = crowdReport()) => compareCrowdStation(crowdReport(over), base).regressions.map((c) => `${c.mode} ${c.metric}`);
  assert.deepEqual(failing({ gpu5000: { p50: 12, p95: 12, p99: 13 } }), ["crowd5000 gpuMs p95"]);
  assert.deepEqual(failing({ crowd: { p50: 5, p95: 6, p99: 7 } }), ["250 agents gpuMs p95 / walkers"]);
  assert.deepEqual(failing({ allocations: { seconds: 60, poolMisses: 1, heroRefusals: 2 } }), ["60 s run pool misses", "60 s run hero refusals"]);
  // Without a baseline, in software, or a short run: skipped with their reason, never failed.
  const soft = compareCrowdStation(crowdReport({ software: true, crowd: { p50: 9, p95: 9, p99: 9 }, allocations: { seconds: 20, poolMisses: 5, heroRefusals: 0 } }), null);
  assert.deepEqual(soft.regressions, []);
  assert.deepEqual(soft.skipped.map((s) => s.gate), ["5,000 agents hold the frame-time gate", "250 agents no slower than 250 walkers", "zero allocations in 60 s"]);
});

test("crowd station: the report prints each view's agents and the 60 s run's counters", () => {
  const counts = { agents: 5000, target: 5000, byTier: [3, 40, 900, 2000, 1500, 557], visible: 4443, simMs: { p50: 1.2, max: 2.5 }, promotions: 7, demotions: 6, refusals: 0 };
  const r = crowdReport({ allocations: { seconds: 60, poolMisses: 0, heroRefusals: 0, agents: 5000 } });
  r.views.crowd5000 = { ...r.views.crowd5000, mode: "crowd", asked: 5000, crowd: counts };
  r.ab.walkers = { ...r.ab.walkers, mode: "walkers", asked: 250, crowd: null };
  const text = formatCrowdReport(r);
  assert.match(text, /crowd station, tier High, webgpu/);
  assert.match(text, /crowd5000 .* 5000 \(4443\) +1\.20 \(2\.50\) +7 \/ 6 \/ 0/);
  assert.match(text, /a\/b walkers .* 250 walkers/);
  assert.match(text, /60 s at 5000 agents: 0 pool misses, 0 hero refusals/);
  assert.match(formatCrowdReport({ ...r, crowdRan: false }), /THE CROWD NEVER RAN/);
});

test("the command gates a partition report without a baseline (its counter gates need none)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-partition-"));
  const file = join(dir, "report.json");
  writeFileSync(file, JSON.stringify(partitionReport({ laps: [partitionView(), partitionView({ poolMisses: 3 })] })));
  const log = console.log;
  const lines = [];
  console.log = (line) => lines.push(line);
  try {
    assert.equal(main([file, join(dir, "missing.json")]), 1);
  } finally {
    console.log = log;
  }
  assert.match(lines.join("\n"), /FAIL drive\s+pool misses, laps 2\+/);
});
