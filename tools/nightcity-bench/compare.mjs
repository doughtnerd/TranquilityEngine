#!/usr/bin/env node
// The night-city bench's gate (ADR 0780 §3.4): a report (`[nightcity-bench] {json}`, as the spec or run.mjs saved it)
// against a baseline report. Run: `node tools/nightcity-bench/compare.mjs <report.json> <baseline.json> [--update-baseline]`.
// Exits 0 when nothing regressed (or there's no baseline yet), 1 on a regression, 2 when the two can't be compared
// (another bench, size, tier or backend) or a file can't be read. `--update-baseline` writes the report as the baseline.
//
// The thresholds (ADR 0780 §3.4):
// - every run: each mode's `drawCalls` and `triangles` p50 within ±3 % (deterministic, so this catches culling, batching
//   and LOD regressions);
// - software rendering (the container's SwiftShader): `cpuMs` p50 at most ×1.25 (noisy on a shared CPU); GPU time isn't
//   gated: software rendering doesn't have it, and its frame times say nothing about GPU cost;
// - a real GPU (the owner's machine): `gpuMs` p95 at most ×1.10, when both reports have GPU time;
// - the upscaling station, per mode, at a fixed scale (`dynamic` off in both): the internal size is the baseline's and
//   the mode's ratio of the output (FSR 2's, ADR 0780 §1.2), and a mode the baseline has isn't skipped. Each fails as
//   its own mode's regression. A mode that drew every pixel on a tier that doesn't upscale gets a note instead.
// Reports of another bench, path, frame count, tier, backend, size or dynamic setting can't be compared.
//
// The cluster station (ADR 0781 §9; `bench: "clusters"`, `compareStation`) has three gates of its own, on a report whose
// `pairs` hold the same three views (path, still, turn) with clusters on and off:
// - frame time: each side that the baseline also has holds M2's frame-time limits (the two bullets above), per view;
//   without a baseline this gate is skipped, with its reason;
// - clusters on is not slower than off: per view, the paired difference (on minus off, one per pair) of CPU time p50
//   (software), GPU time p50 (a real GPU; frame time p50 where there's no GPU time) has a mean no more than its spread
//   (the sample standard deviation over the pairs; with one pair, `pairedFloor` of the off time);
// - triangles drawn stay flat: the densest frame of any view draws at most `trianglesSpread` times the cluster
//   triangles of the emptiest (`Graphics.frameStats.clusterTriangles`, ADR 0788, over the on side's frames); and the off
//   side (`Graphics.clusters` false) draws no cluster triangles at all, so the A/B really compared on with off.
// The last two need clusters: on a WebGL2 run (clusters are WebGPU's) they're skipped with a printed reason, as the
// triangles gate is for a report from a build whose frame stats carry no cluster counters (before ADR 0788). A skipped
// gate never fails.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isMainModule } from "../isMainModule.mjs";

/** The gate's limits. */
export const THRESHOLDS = Object.freeze({ counts: 0.03, cpuP50: 1.25, gpuP95: 1.1, pairedFloor: 0.03, trianglesSpread: 1.5 });

/** What must match for two reports to be compared. */
const SAME = ["bench", "path", "frames", "tier", "backend", "size", "dynamic"];

/** Output ÷ internal per axis of each upscaling mode (ADR 0780 §1.2, FSR 2's ratios; `render/upscaling.ts`). */
const RATIOS = Object.freeze({ native: 1, nativeAA: 1, quality: 1.5, balanced: 1.7, performance: 2, ultraPerformance: 3 });

/** The fixed-scale internal size along one axis (`internalSize` in `render/upscaling.ts`: even pixels below 1). */
function internalAxis(output, ratio) {
  const o = Math.max(1, Math.round(output));
  if (!(ratio > 1)) return o;
  return Math.min(o, Math.max(2, 2 * Math.round((o * (1 / ratio)) / 2)));
}

/**
 * Compare `report` with `baseline` (both parsed reports). `profile`: "software" gates CPU time, "hardware" GPU time
 * (default: the report's own `software` flag). Returns every check, the regressions among them, and why the two can't be
 * compared (empty when they can).
 */
export function compare(report, baseline, { profile, thresholds = THRESHOLDS } = {}) {
  const mismatch = [];
  for (const key of SAME) if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key])) mismatch.push(`${key}: ${JSON.stringify(baseline[key])} in the baseline, ${JSON.stringify(report[key])} now`);
  const which = profile ?? (report.software ? "software" : "hardware");
  const checks = [];
  const notes = [];
  const fixedScale = !report.dynamic && !baseline.dynamic;
  for (const [mode, base] of Object.entries(baseline.modes ?? {})) {
    const now = report.modes?.[mode];
    if (!now) {
      // Asked for but not applied (the bench skips a name that isn't an upscaling mode): the mode regressed.
      if (report.skippedModes?.includes(mode)) checks.push(same(mode, "applied", "skipped", "applied"));
      else mismatch.push(`mode ${mode} is in the baseline but not in the report`);
      continue;
    }
    // The upscaling station (ADR 0780 §1.2): at a fixed scale, each mode draws at its own internal size, the baseline's,
    // and at the mode's ratio of the output. A mode that stops upscaling, or upscales to another size, fails here.
    if (fixedScale) {
      checks.push(same(mode, "internal size", dims(now.internal), dims(base.internal)));
      const ratio = RATIOS[mode];
      const out = now.output;
      if (ratio !== undefined && Array.isArray(out)) {
        const expected = [internalAxis(out[0], ratio), internalAxis(out[1], ratio)];
        if (ratio > 1 && dims(now.internal) === dims(out)) notes.push(`mode ${mode} drew every pixel (${dims(out)}): the tier doesn't upscale (its antialias isn't "taa")`);
        else checks.push(same(mode, "internal at ratio", dims(now.internal), dims(expected)));
      }
    } else notes.push(`mode ${mode}: dynamic resolution moves the internal size, so it isn't gated`);
    for (const metric of ["drawCalls", "triangles"]) checks.push(within(mode, `${metric} p50`, now[metric].p50, base[metric].p50, thresholds.counts));
    if (which === "software") checks.push(atMost(mode, "cpuMs p50", now.cpuMs.p50, base.cpuMs.p50, thresholds.cpuP50));
    else if (now.gpuMs && base.gpuMs) checks.push(atMost(mode, "gpuMs p95", now.gpuMs.p95, base.gpuMs.p95, thresholds.gpuP95));
    else notes.push(`mode ${mode}: no GPU time in ${now.gpuMs ? "the baseline" : "the report"}, so GPU time isn't gated (a browser without timestamp-query?)`);
  }
  for (const mode of Object.keys(report.modes ?? {})) if (!baseline.modes?.[mode]) notes.push(`mode ${mode} is new: not in the baseline`);
  return { profile: which, checks, regressions: checks.filter((c) => !c.pass), mismatch, notes };
}

/** `now` within ±`tolerance` (a fraction) of `base`. */
function within(mode, metric, now, base, tolerance) {
  const ratio = base === 0 ? (now === 0 ? 1 : Infinity) : now / base;
  return { mode, metric, now, base, ratio, limit: `±${Math.round(tolerance * 100)}%`, pass: Math.abs(ratio - 1) <= tolerance + 1e-9 };
}

/** `now` equal to `base` (both strings, such as sizes). */
function same(mode, metric, now, base) {
  return { mode, metric, now, base, ratio: Number.NaN, limit: "same", pass: now === base };
}

/** A [width, height] pair as "WxH". */
const dims = (pair) => (Array.isArray(pair) ? pair.join("x") : String(pair));

/** `now` at most `factor` × `base`. */
function atMost(mode, metric, now, base, factor) {
  const ratio = base === 0 ? (now === 0 ? 1 : Infinity) : now / base;
  return { mode, metric, now, base, ratio, limit: `≤×${factor}`, pass: ratio <= factor + 1e-9 };
}

/** The comparison as lines for a terminal. */
export function formatComparison(result) {
  const lines = [`[nightcity-bench] compared with the baseline (${result.profile} gate):`];
  for (const m of result.mismatch) lines.push(`  can't compare: ${m}`);
  for (const c of result.checks) {
    const pct = typeof c.now === "string" ? "" : Number.isFinite(c.ratio) ? `${c.ratio >= 1 ? "+" : ""}${((c.ratio - 1) * 100).toFixed(1)}%, ` : "new, ";
    lines.push(`  ${c.pass ? "ok  " : "FAIL"} ${c.mode.padEnd(12)} ${c.metric.padEnd(17)} ${fmt(c.base)} -> ${fmt(c.now)} (${pct}limit ${c.limit})`);
  }
  for (const n of result.notes) lines.push(`  note: ${n}`);
  lines.push(result.mismatch.length ? "  result: not comparable" : result.regressions.length ? `  result: ${result.regressions.length} regression(s)` : "  result: no regression");
  return lines.join("\n");
}

const fmt = (v) => (typeof v === "string" || Number.isInteger(v) ? String(v) : v.toFixed(3));


// --- The cluster station (ADR 0781 §9) -----------------------------------------------------------------------------------

/** The station's views, in report order. */
export const STATION_VIEWS = Object.freeze(["path", "still", "turn"]);
/** What must match for two station reports to be compared. */
const STATION_SAME = ["bench", "path", "frames", "stillFrames", "turnFrames", "tier", "upscaling", "backend", "size", "dynamic"];

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** The sample standard deviation: 0 for fewer than two values. */
const spreadOf = (xs) => (xs.length < 2 ? 0 : Math.sqrt(xs.reduce((a, x) => a + (x - mean(xs)) ** 2, 0) / (xs.length - 1)));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** One side's runs of a view, one per pair that has it. */
const runsOf = (report, side, view) => (report.pairs ?? []).map((p) => p[side]?.[view]).filter(Boolean);

/**
 * Compare a cluster-station `report` with `baseline` (null: none). Returns the checks, the regressions among them, why
 * the two can't be compared (empty when they can), notes, and the gates skipped with their reasons.
 */
export function compareStation(report, baseline, { profile, thresholds = THRESHOLDS } = {}) {
  const which = profile ?? (report.software ? "software" : "hardware");
  const checks = [];
  const notes = [];
  const skipped = [];
  const mismatch = [];
  const pairCount = (report.pairs ?? []).length;
  if (pairCount === 0) mismatch.push("the report has no pairs");

  // Gate 1: the frame-time gate, against the baseline, per side and view.
  if (!baseline) skipped.push({ gate: "frame time", reason: "no baseline to compare with (--update-baseline records this report as one)" });
  else {
    for (const key of STATION_SAME) if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key])) mismatch.push(`${key}: ${JSON.stringify(baseline[key])} in the baseline, ${JSON.stringify(report[key])} now`);
    if (!mismatch.length) {
      let gated = 0;
      for (const side of ["on", "off"]) {
        for (const view of STATION_VIEWS) {
          const now = runsOf(report, side, view), base = runsOf(baseline, side, view);
          if (!now.length || !base.length) continue;
          const label = `${side} ${view}`;
          if (which === "software") {
            checks.push(atMost(label, "cpuMs p50", median(now.map((r) => r.cpuMs.p50)), median(base.map((r) => r.cpuMs.p50)), thresholds.cpuP50));
            gated++;
          } else if (now.every((r) => r.gpuMs) && base.every((r) => r.gpuMs)) {
            checks.push(atMost(label, "gpuMs p95", median(now.map((r) => r.gpuMs.p95)), median(base.map((r) => r.gpuMs.p95)), thresholds.gpuP95));
            gated++;
          } else notes.push(`${label}: no GPU time in ${now.every((r) => r.gpuMs) ? "the baseline" : "the report"}, so GPU time isn't gated (an adapter without timestamp-query?)`);
        }
      }
      if (!gated) skipped.push({ gate: "frame time", reason: which === "software" ? "the baseline and the report have no side and view in common" : "no GPU time on either side (an adapter without timestamp-query), and software CPU time isn't this gate's on a real GPU" });
    }
  }

  // The two cluster gates need clusters to have been possible.
  const noClusters = report.backend !== "webgpu" ? `clusters need WebGPU and this run drew with ${String(report.backend).toUpperCase()}: both sides drew the classic levels` : null;

  // Gate 2: clusters on is no slower than off, per view, allowing the paired spread.
  if (report.clusters !== undefined && report.clusters !== "ab") skipped.push({ gate: "clusters not slower", reason: `only clusters ${report.clusters} was measured: there is no other side to compare` });
  else if (noClusters) skipped.push({ gate: "clusters not slower", reason: noClusters });
  else {
    let metric = which === "software" ? "cpuMs p50" : "gpuMs p50";
    const all = (report.pairs ?? []).flatMap((p) => [p.on, p.off]).filter(Boolean).flatMap((r) => STATION_VIEWS.map((v) => r[v]));
    if (which !== "software" && !all.every((r) => r?.gpuMs)) {
      metric = "frameMs p50";
      notes.push("no GPU time on some run (an adapter without timestamp-query): clusters on vs off compares frame time instead");
    }
    const read = (r) => (metric === "cpuMs p50" ? r.cpuMs.p50 : metric === "gpuMs p50" ? r.gpuMs.p50 : r.frameMs.p50);
    for (const view of STATION_VIEWS) {
      const deltas = [], offs = [], ons = [];
      for (const p of report.pairs) {
        if (!p.on?.[view] || !p.off?.[view]) continue;
        ons.push(read(p.on[view]));
        offs.push(read(p.off[view]));
        deltas.push(ons.at(-1) - offs.at(-1));
      }
      if (!deltas.length) {
        skipped.push({ gate: `clusters not slower (${view})`, reason: "no pair has both sides" });
        continue;
      }
      const delta = mean(deltas), spread = spreadOf(deltas);
      const allowed = Math.max(spread, thresholds.pairedFloor * mean(offs));
      checks.push({ mode: view, metric: `on vs off ${metric}`, now: mean(ons), base: mean(offs), ratio: mean(ons) / mean(offs), delta, spread, pairs: deltas.length, limit: `≤ off + ${allowed.toFixed(2)} ms (spread ${spread.toFixed(2)}, floor ${Math.round(thresholds.pairedFloor * 100)}%)`, pass: delta <= allowed + 1e-9 });
    }
  }

  // Gate 3: the triangles drawn stay within `trianglesSpread` from the emptiest view to the densest.
  if (noClusters) skipped.push({ gate: "triangles flat", reason: noClusters });
  else {
    const frames = [];
    for (const p of report.pairs ?? []) for (const side of ["on"]) for (const view of STATION_VIEWS) if (p[side]?.[view]?.clusters) frames.push({ view, ...p[side][view].clusters.triangles });
    const onRuns = (report.pairs ?? []).flatMap((p) => (p.on ? [p.on] : []));
    if (!onRuns.length) skipped.push({ gate: "triangles flat", reason: "no run with clusters on" });
    else if (!frames.length) skipped.push({ gate: "triangles flat", reason: "this report's frame stats carry no cluster counters (clusterTriangles, public since ADR 0788): a build from before it, so the triangles drawn can't be read" });
    else {
      // ADR 0788: the off side is `Graphics.clusters` false, which draws no clusters; a cluster triangle there means the
      // switch didn't take and the A/B compared clusters with clusters. The renderer writes the counters as 0 while the
      // switch is off, so the readback's lag can't carry the on side's counts into it.
      let offMax = 0, offView = null;
      for (const p of report.pairs ?? []) {
        for (const view of STATION_VIEWS) {
          const t = p.off?.[view]?.clusters?.triangles;
          if (t && t.max > offMax) (offMax = t.max), (offView = view);
        }
      }
      if ((report.pairs ?? []).some((p) => p.off)) checks.push({ mode: offView ?? "all", metric: "cluster triangles with clusters off", now: offMax, base: 0, ratio: Number.NaN, limit: "0 (the switch took)", pass: offMax === 0 });
      const lo = frames.reduce((a, f) => (f.min < a.min ? f : a)), hi = frames.reduce((a, f) => (f.max > a.max ? f : a));
      if (hi.max === 0) checks.push({ mode: "all", metric: "cluster triangles", now: 0, base: 0, ratio: Number.NaN, limit: "clusters drew", pass: false });
      else {
        const ratio = lo.min > 0 ? hi.max / lo.min : Infinity;
        checks.push({ mode: "all", metric: "triangles densest/emptiest", now: hi.max, base: lo.min, ratio, limit: `≤×${thresholds.trianglesSpread} (${lo.view} to ${hi.view})`, pass: ratio <= thresholds.trianglesSpread + 1e-9 });
      }
    }
  }
  return { profile: which, checks, regressions: checks.filter((c) => !c.pass), mismatch, notes, skipped, summary: summarizeStation(report, which) };
}

/**
 * Each view's numbers per side as mean ± spread over the pairs (the sample standard deviation; 0 for one pair), and the
 * paired difference on minus off: what a run is reported with.
 */
export function summarizeStation(report, which = report.software ? "software" : "hardware") {
  const out = {};
  for (const view of STATION_VIEWS) {
    const row = {};
    for (const side of ["off", "on"]) {
      const runs = runsOf(report, side, view);
      if (!runs.length) continue;
      const stat = (read) => ({ mean: mean(runs.map(read)), spread: spreadOf(runs.map(read)) });
      row[side] = {
        pairs: runs.length,
        cpuMs: stat((r) => r.cpuMs.p50),
        gpuMs: runs.every((r) => r.gpuMs) ? stat((r) => r.gpuMs.p50) : null,
        frameMs: stat((r) => r.frameMs.p50),
        triangles: stat((r) => r.triangles.p50),
        clusterTriangles: runs.every((r) => r.clusters) ? stat((r) => r.clusters.triangles.p50) : null,
        clusterVisible: runs.every((r) => r.clusters) ? stat((r) => r.clusters.visible.p50) : null,
      };
    }
    out[view] = row;
  }
  return out;
}

/** The station's report as a few lines for a terminal: per view and side, the times as mean ± spread over the pairs. */
export function formatStationReport(report) {
  const pm = (s) => (s ? `${s.mean.toFixed(2)} ± ${s.spread.toFixed(2)}` : "n/a");
  const adapter = report.adapter?.description || [report.adapter?.vendor, report.adapter?.architecture].filter(Boolean).join(" ") || report.adapter?.webgl || "unknown";
  const lines = [`[nightcity-bench] cluster station (${report.pairs.length} pair(s), clusters ${report.clusters}), tier ${report.tier}, ${report.backend}${report.software ? " (SOFTWARE rendering)" : ""}, adapter ${adapter}`, "  view   clusters  cpu ms p50       gpu ms p50       frame ms p50     triangles p50    cluster tris p50"];
  const summary = summarizeStation(report);
  for (const view of STATION_VIEWS)
    for (const side of ["off", "on"]) {
      const r = summary[view][side];
      if (r) lines.push(`  ${view.padEnd(6)} ${side.padEnd(8)}  ${pm(r.cpuMs).padEnd(16)} ${pm(r.gpuMs).padEnd(16)} ${pm(r.frameMs).padEnd(16)} ${Math.round(r.triangles.mean).toString().padEnd(16)} ${r.clusterTriangles ? Math.round(r.clusterTriangles.mean) : "n/a"}`);
    }
  return lines.join("\n");
}

/** The station's comparison as lines for a terminal, ending with the one-line verdict `PASS` or `FAIL`. */
export function formatStationComparison(result) {
  const lines = [`[nightcity-bench] cluster station compared (${result.profile} gate):`];
  for (const m of result.mismatch) lines.push(`  can't compare: ${m}`);
  for (const c of result.checks) {
    const diff = c.delta !== undefined ? `, ${c.delta >= 0 ? "+" : ""}${c.delta.toFixed(2)} ± ${c.spread.toFixed(2)} ms over ${c.pairs} pair(s)` : Number.isFinite(c.ratio) ? `, ${c.ratio >= 1 ? "+" : ""}${((c.ratio - 1) * 100).toFixed(1)}%` : "";
    lines.push(`  ${c.pass ? "ok  " : "FAIL"} ${c.mode.padEnd(8)} ${c.metric.padEnd(26)} ${fmt(c.base)} -> ${fmt(c.now)} (limit ${c.limit}${diff})`);
  }
  for (const s of result.skipped) lines.push(`  skip ${s.gate}: ${s.reason}`);
  for (const n of result.notes) lines.push(`  note: ${n}`);
  const verdict = result.mismatch.length ? "NOT COMPARABLE" : result.regressions.length ? "FAIL" : "PASS";
  lines.push(`[nightcity-bench] ${verdict}${result.regressions.length ? ` (${result.regressions.length} gate check(s) failed)` : ""}${result.skipped.length ? ` (${result.skipped.length} gate(s) skipped, see above)` : ""}`);
  return lines.join("\n");
}

/** Read a saved report: a JSON file, or a log holding the `[nightcity-bench] {json}` line. */
export function readReport(path) {
  const text = readFileSync(path, "utf8");
  const line = text.split(/\r?\n/).find((l) => l.includes("[nightcity-bench] {"));
  return JSON.parse(line ? line.slice(line.indexOf("{")) : text);
}

/** Write `report` as the baseline at `path`. */
export function writeBaseline(path, report) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
}

/** The command: compare, print, and the exit code. */
export function main(argv) {
  const files = argv.filter((a) => !a.startsWith("--"));
  const update = argv.includes("--update-baseline");
  const profileArg = argv.find((a) => a.startsWith("--profile="))?.slice("--profile=".length);
  if (files.length !== 2) {
    console.error("Usage: node tools/nightcity-bench/compare.mjs <report.json> <baseline.json> [--update-baseline] [--profile=software|hardware]");
    return 2;
  }
  const [reportPath, baselinePath] = files;
  let report;
  try {
    report = readReport(reportPath);
  } catch (err) {
    console.error(`[nightcity-bench] couldn't read the report ${reportPath}: ${err.message}`);
    return 2;
  }
  if (update) {
    writeBaseline(baselinePath, report);
    console.log(`[nightcity-bench] baseline written: ${baselinePath}`);
    return 0;
  }
  let baseline;
  try {
    baseline = readReport(baselinePath);
  } catch {
    // The station's A/B and triangle gates need no baseline: only its frame-time gate does (skipped, with its reason).
    if (report.bench === "clusters") {
      const result = compareStation(report, null, { profile: profileArg });
      console.log(formatStationComparison(result));
      return result.regressions.length ? 1 : 0;
    }
    console.log(`[nightcity-bench] no baseline at ${baselinePath}: nothing to compare. --update-baseline records this report as the baseline.`);
    return 0;
  }
  if (report.bench === "clusters") {
    const result = compareStation(report, baseline, { profile: profileArg });
    console.log(formatStationComparison(result));
    return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
  }
  const result = compare(report, baseline, { profile: profileArg });
  console.log(formatComparison(result));
  return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
