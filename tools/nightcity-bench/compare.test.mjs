// Tests for tools/nightcity-bench/compare.mjs (ADR 0780 §3.4's gate). Run: node --test tools/nightcity-bench/compare.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compare, formatComparison, main, readReport, THRESHOLDS } from "./compare.mjs";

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
  assert.deepEqual(r.checks.map((c) => c.metric), ["drawCalls p50", "triangles p50", "cpuMs p50"]);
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
  assert.deepEqual(r.checks.map((c) => c.metric), ["drawCalls p50", "triangles p50"]);
  assert.match(r.notes.join("\n"), /no GPU time in the report/);
});

test("the profile can be forced either way", () => {
  assert.equal(compare(report({ software: false, gpu: 10 }), report({ software: false, gpu: 10 }), { profile: "software" }).checks.at(-1).metric, "cpuMs p50");
  assert.equal(compare(report({ gpu: 10 }), report({ gpu: 10 }), { profile: "hardware" }).checks.at(-1).metric, "gpuMs p95");
});

test("reports of another bench, path, frame count, tier, backend, size or mode set can't be compared", () => {
  for (const [key, value] of [["bench", "path"], ["path", "orbit"], ["frames", 1800], ["tier", "Low"], ["backend", "webgpu"]]) {
    assert.match(compare(report({ [key]: value }), report()).mismatch.join("\n"), new RegExp(`^${key}:`), key);
  }
  const bigger = report();
  bigger.modes.native.internal = [1280, 720];
  assert.match(compare(bigger, report()).mismatch.join("\n"), /internal size 640x360 in the baseline, 1280x720 now/);
  const missing = report({ modes: {} });
  assert.match(compare(missing, report()).mismatch.join("\n"), /mode native is in the baseline but not in the report/);
  const extra = report();
  extra.modes.quality = extra.modes.native;
  assert.match(compare(extra, report()).notes.join("\n"), /mode quality is new/);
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
