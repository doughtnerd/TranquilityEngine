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
// Reports of another bench, path, frame count, tier, backend, size or dynamic setting can't be compared, nor a run with
// `shadows=` or `lights=` (ADR 0782 §10, 0783 §11) against one with the other setting or without it.
//
// The shadow and many-lights stations (ADR 0782 §10, 0783 §11; `bench: "shadows"` or `"lights"`,
// `compareFeatureStation`): seven views each with the feature on and off, in pairs; their gates are listed there.
//
// The partition and crowd stations (ADR 0786 §1.10, §4.10; `bench: "partition"` or `"crowds"`,
// `comparePartitionStation` and `compareCrowdStation`): the bench world's drive, teleport, rooftop and far corner, and
// the crowd at 1,000 to 5,000 agents; their gates are listed there, the GPU-timing ones skipped with their reason in
// software rendering.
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

/**
 * What must match for two reports to be compared (`shadows`, `lights`, `gi`, `reflections`: a run that set them, ADR 0782
 * §10, 0783 §11, 0784 §12; `planar`, `cookies`, `tubes`, `decals`: the ADR 0785 features a run turned off or kept, §8).
 */
const SAME = ["bench", "path", "frames", "tier", "backend", "size", "dynamic", "shadows", "lights", "gi", "reflections", "planar", "cookies", "tubes", "decals"];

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

// --- The shadow and many-lights stations (ADR 0782 §10, 0783 §11) ------------------------------------------------------

/** The benches that are feature stations (`FeatureStation.ts`): seven views, the feature on and off, in pairs. */
export const FEATURE_BENCHES = Object.freeze(["shadows", "lights", "gi"]);
/** What must match for two feature-station reports to be compared. */
const FEATURE_SAME = ["bench", "path", "views", "tier", "upscaling", "backend", "size", "dynamic", "reflections"];
/**
 * The owner-machine limits of the two records: the steps' GPU total at the first three stations (0782 §9 "walking"
 * 2.2 ms; 0783 §9 opaque total before M6, 4.0 ms), read from the frame stats' per-pass GPU times whose names start with
 * `passPrefix`; the avenue within `flatness` of the plaza (0783 §11).
 */
export const FEATURE_LIMITS = Object.freeze({
  shadows: Object.freeze({ passPrefix: "virtualShadows", stepsMs: 2.2, stepViews: Object.freeze(["plaza", "walk", "car"]) }),
  lights: Object.freeze({ passPrefix: "manyLights", stepsMs: 4.0, stepViews: Object.freeze(["plaza", "walk", "car"]), flatness: 0.15, turnFrames: 8, turnShare: 0.9 }),
  // ADR 0784 §10's diffuse total (field, voxel lighting, world probes, screen probes, gather, filter), §12's stations 9–11.
  gi: Object.freeze({ passPrefix: "gi", stepsMs: 3.5, stepViews: Object.freeze(["plaza", "walk", "car"]), turnFrames: 16, followFrames: 20 }),
});

/** Each feature's sides when the report names none, what it needs, and which counters its container gate holds. */
const FEATURE_TEXT = Object.freeze({
  shadows: { labels: { on: "vsm", off: "cascades" }, needs: "virtual shadow maps need", counters: "page", adr: "0782 §8" },
  lights: { labels: { on: "sampled", off: "clustered" }, needs: "the many-lights pass needs", counters: "light table, grid or page", adr: "0783 §10" },
  gi: { labels: { on: "gi", off: "off" }, needs: "global illumination needs", counters: "field instance, merged brick or traced probe", adr: "0784 §11" },
});

/** The many-lights counters the container gate holds, as the runs carry them (`ModeReport.lights`, benchReport.ts). */
const LIGHT_COUNTERS = ["rows", "gridIndices", "pagesRequested"];

/**
 * Frames after the turn until the lighting's energy reaches `share` of the reference's (`convergence.energy`: per frame
 * after the turn, null where no counters described it; `convergence.reference`), or null without a reference. A run that
 * never gets there counts its held frames plus one.
 */
export function framesToReference(convergence, share) {
  const ref = convergence?.reference;
  if (!(ref > 0)) return null;
  const energy = convergence.energy ?? [];
  for (let k = 0; k < energy.length; k++) if (energy[k] !== null && energy[k] >= share * ref) return k;
  return energy.length + 1;
}

/** The turn gate (ADR 0783 §11, station 4): each sampled run's turn view, the worst run's frames to the reference. */
function turnConvergence(report, views, limit, label, blocked, checks, skipped) {
  const gate = "turn convergence";
  if (!views.includes("turn")) return skipped.push({ gate, reason: "the report has no turn view" });
  if (blocked) return skipped.push({ gate, reason: blocked });
  const runs = runsOf(report, "on", "turn");
  if (!runs.length) return skipped.push({ gate, reason: `no ${label.on} run of the turn` });
  const frames = runs.map((r) => framesToReference(r.convergence, limit.turnShare));
  if (frames.some((f) => f === null)) {
    const reason = runs.some((r) => r.convergence) ? "reference mode gave no energy at the turn's end (the pass didn't run, or the lighting is black there)" : "the turn view has no convergence record: the player had no route to reference mode (a page without `?bench=`, or a build from before ADR 0783's waves 3–5)";
    return skipped.push({ gate, reason });
  }
  const worst = Math.max(...frames);
  checks.push({ mode: "turn", metric: `${label.on} frames to ${Math.round(limit.turnShare * 100)} % of the reference`, now: worst, base: limit.turnFrames, ratio: worst / limit.turnFrames, limit: `≤ ${limit.turnFrames} frames`, pass: worst <= limit.turnFrames });
}

/** A feature station's views by name, in order (the report's `views`, or none). */
const viewNames = (report) => (report.views ?? []).map((v) => v.name);

/** Mean ± spread of `read` over one side's runs of a view; null without runs. */
function sideStat(report, side, view, read) {
  const runs = runsOf(report, side, view);
  if (!runs.length || !runs.every((r) => read(r) !== null)) return null;
  const xs = runs.map(read);
  return { mean: mean(xs), spread: spreadOf(xs), pairs: xs.length };
}

/**
 * Compare a shadow- or many-lights-station `report` with `baseline` (null: none), as `compareStation` does the cluster
 * station's. Gates:
 * - frame time against the baseline, per side and view (M2's limits, as the cluster station);
 * - counters (container): lights, table rows, grid indices and requested pages (`Graphics.frameStats`' `sampledLights`,
 *   `lightGridIndices`, `lightPagesRequested`; the run's `lights` per view) at each view of the sampled side within ±3 %
 *   of the baseline's (p50 over the samples, median over the pairs); shadows, pages requested and drawn: the frame stats
 *   carry none yet, so skipped with its reason until they do;
 * - on a real GPU: shadows, `vsm` GPU p95 no worse than `cascades` at every view (paired, within the pairs' spread);
 *   lights, `sampled` no slower than `clustered` at the avenue (paired, GPU p50), and the avenue's GPU p50 within 15 % of
 *   the plaza's with the lights sampled; both, the feature's steps (per-pass GPU times) within the record's budget at
 *   the first three views, skipped where the frame stats carry no per-pass times;
 * - lights, on a real GPU: at most `turnFrames` frames after the turn until the lighting's energy reaches `turnShare` of
 *   reference mode's at the same pose (the turn view's `convergence`, per sampled run; the worst run counts).
 * Both features are WebGPU's: on WebGL2 the two sides draw alike, so the A/B gates are skipped with that reason. Software
 * rendering's times say nothing of GPU cost, so there the A/B gates are skipped too (the container's gates are the
 * counters and CPU time).
 */
export function compareFeatureStation(report, baseline, { profile, thresholds = THRESHOLDS, limits = FEATURE_LIMITS } = {}) {
  const which = profile ?? (report.software ? "software" : "hardware");
  const feature = report.bench;
  const text = FEATURE_TEXT[feature];
  const label = report.labels ?? text.labels;
  const views = viewNames(report);
  const checks = [];
  const notes = [];
  const skipped = [];
  const mismatch = [];
  if (!(report.pairs ?? []).length) mismatch.push("the report has no pairs");

  // Gate 1: frame time against the baseline, per side and view.
  if (!baseline) skipped.push({ gate: "frame time", reason: "no baseline to compare with (--update-baseline records this report as one)" });
  else {
    for (const key of FEATURE_SAME) if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key])) mismatch.push(`${key}: ${JSON.stringify(baseline[key])} in the baseline, ${JSON.stringify(report[key])} now`);
    if (!mismatch.length) {
      for (const side of ["on", "off"])
        for (const view of views) {
          const now = runsOf(report, side, view), base = runsOf(baseline, side, view);
          if (!now.length || !base.length) continue;
          const name = `${label[side]} ${view}`;
          if (which === "software") checks.push(atMost(name, "cpuMs p50", median(now.map((r) => r.cpuMs.p50)), median(base.map((r) => r.cpuMs.p50)), thresholds.cpuP50));
          else if (now.every((r) => r.gpuMs) && base.every((r) => r.gpuMs)) checks.push(atMost(name, "gpuMs p95", median(now.map((r) => r.gpuMs.p95)), median(base.map((r) => r.gpuMs.p95)), thresholds.gpuP95));
          else notes.push(`${name}: no GPU time in ${now.every((r) => r.gpuMs) ? "the baseline" : "the report"}, so GPU time isn't gated`);
        }
    }
  }

  // Gate 2 (container): the feature's counters at fixed poses. Many lights' are in the frame stats (ADR 0783 §10); the
  // shadows' and GI's not yet (ADR 0782 §8, 0784 §11).
  if (feature !== "lights") skipped.push({ gate: "counters", reason: `the frame stats carry no ${text.counters} counters yet (ADR ${text.adr}), so they can't be held within ±${Math.round(thresholds.counts * 100)}%` });
  else if (!baseline) skipped.push({ gate: "counters", reason: "no baseline to compare with (--update-baseline records this report as one)" });
  else if (mismatch.length) skipped.push({ gate: "counters", reason: "the report and the baseline can't be compared (see above)" });
  else {
    let gated = 0, missing = false;
    for (const view of views) {
      const now = runsOf(report, "on", view), base = runsOf(baseline, "on", view);
      if (!now.length || !base.length) continue;
      if (!now.every((r) => r.lights) || !base.every((r) => r.lights)) {
        missing = true;
        continue;
      }
      for (const key of LIGHT_COUNTERS) checks.push(within(`${label.on} ${view}`, `${key} p50`, median(now.map((r) => r.lights[key].p50)), median(base.map((r) => r.lights[key].p50)), thresholds.counts));
      gated++;
    }
    if (!gated) skipped.push({ gate: "counters", reason: missing ? "a run's frame stats carry no many-lights counters (sampledLights, public since ADR 0783's waves 3–5): a build from before them" : `the report and the baseline have no ${label.on} view in common` });
  }

  // The owner's gates need both features able to run, and GPU time.
  const blocked =
    report.backend !== "webgpu"
      ? `${text.needs} WebGPU and this run drew with ${String(report.backend).toUpperCase()}: both sides drew alike`
      : which === "software"
        ? "software rendering: its times say nothing of GPU cost (the container's gates are the counters and CPU time)"
        : null;
  const both = report.sides === undefined || report.sides === "ab";
  const all = (report.pairs ?? []).flatMap((p) => [p.on, p.off]).filter(Boolean).flatMap((r) => views.map((v) => r[v]).filter(Boolean));
  let metric = "gpuMs";
  if (!blocked && !all.every((r) => r.gpuMs)) {
    metric = "frameMs";
    notes.push("no GPU time on some run (an adapter without timestamp-query): the A/B gates compare frame time instead");
  }
  /** One paired gate: per view, the mean of (on − off) at most the pairs' spread (or the floor). */
  const paired = (gate, gateViews, stat) => {
    if (blocked) return skipped.push({ gate, reason: blocked });
    if (!both) return skipped.push({ gate, reason: `only ${label[report.sides]} was measured: there is no other side to compare` });
    const read = (r) => r[metric]?.[stat] ?? null;
    for (const view of gateViews) {
      const deltas = [], offs = [], ons = [];
      for (const p of report.pairs) {
        const on = p.on?.[view], off = p.off?.[view];
        if (!on || !off || read(on) === null || read(off) === null) continue;
        ons.push(read(on));
        offs.push(read(off));
        deltas.push(ons.at(-1) - offs.at(-1));
      }
      if (!deltas.length) {
        skipped.push({ gate: `${gate} (${view})`, reason: "no pair has both sides" });
        continue;
      }
      const delta = mean(deltas), spread = spreadOf(deltas), allowed = Math.max(spread, thresholds.pairedFloor * mean(offs));
      checks.push({ mode: view, metric: `${label.on} vs ${label.off} ${metric} ${stat}`, now: mean(ons), base: mean(offs), ratio: mean(ons) / mean(offs), delta, spread, pairs: deltas.length, limit: `≤ ${label.off} + ${allowed.toFixed(2)} ms (spread ${spread.toFixed(2)}, floor ${Math.round(thresholds.pairedFloor * 100)}%)`, pass: delta <= allowed + 1e-9 });
    }
  };
  const limit = limits[feature];
  if (feature === "shadows") paired(`${label.on} no worse than ${label.off}`, views, "p95");
  else if (feature === "gi") {
    // GI costs what it costs: its gates are its budget and how fast it follows (ADR 0784 §12), not a paired race.
    const counters = `the frame stats carry no pending-brick counter yet (ADR 0784 §11)`;
    skipped.push({ gate: "no pending bricks in clipmap 0 (car)", reason: counters });
    const reference = "it needs reference mode (ADR 0784 §12), which isn't built yet";
    if (views.includes("turn")) skipped.push({ gate: `turn: ≤ ${limit.turnFrames} frames to 90 % of the reference`, reason: reference });
    if (views.includes("neon")) skipped.push({ gate: `neon: ≤ ${limit.followFrames} frames for the street to follow a sign`, reason: reference });
  } else {
    paired(`${label.on} no slower than ${label.off}`, views.includes("avenue") ? ["avenue"] : [], "p50");
    // Flatness: the avenue's cost with the lights sampled against the plaza's.
    if (blocked) skipped.push({ gate: "avenue flat", reason: blocked });
    else {
      const avenue = sideStat(report, "on", "avenue", (r) => r[metric]?.p50 ?? null), plaza = sideStat(report, "on", "plaza", (r) => r[metric]?.p50 ?? null);
      if (!avenue || !plaza) skipped.push({ gate: "avenue flat", reason: `no ${label.on} run of the avenue and the plaza` });
      else checks.push({ mode: "avenue", metric: `${label.on} ${metric} p50 vs plaza`, now: avenue.mean, base: plaza.mean, ratio: avenue.mean / plaza.mean, limit: `≤×${1 + limit.flatness}`, pass: avenue.mean <= plaza.mean * (1 + limit.flatness) + 1e-9 });
    }
    turnConvergence(report, views, limit, label, blocked, checks, skipped);
  }
  // The feature's steps within budget at the first three views.
  if (blocked) skipped.push({ gate: "steps within budget", reason: blocked });
  else {
    let gated = 0;
    for (const view of limit.stepViews) {
      const runs = runsOf(report, "on", view).filter((r) => r.passMs && Object.keys(r.passMs).some((k) => k.startsWith(limit.passPrefix)));
      if (!runs.length) continue;
      const total = mean(runs.map((r) => Object.entries(r.passMs).reduce((s, [k, v]) => (k.startsWith(limit.passPrefix) ? s + v.p50 : s), 0)));
      checks.push({ mode: view, metric: `${limit.passPrefix}* GPU ms p50`, now: total, base: limit.stepsMs, ratio: total / limit.stepsMs, limit: `≤ ${limit.stepsMs} ms`, pass: total <= limit.stepsMs + 1e-9 });
      gated++;
    }
    if (!gated) skipped.push({ gate: "steps within budget", reason: `the frame stats carry no per-pass GPU times named ${limit.passPrefix}… (passMs)` });
  }
  return { profile: which, checks, regressions: checks.filter((c) => !c.pass), mismatch, notes, skipped, summary: summarizeFeatureStation(report) };
}

/** Each view's numbers per side as mean ± spread over the pairs: what a run is reported with. */
export function summarizeFeatureStation(report) {
  const out = {};
  for (const view of viewNames(report)) {
    const row = {};
    for (const side of ["off", "on"]) {
      const cpu = sideStat(report, side, view, (r) => r.cpuMs.p50);
      if (!cpu) continue;
      row[side] = { cpuMs: cpu, gpuMs: sideStat(report, side, view, (r) => r.gpuMs?.p50 ?? null), gpuP95: sideStat(report, side, view, (r) => r.gpuMs?.p95 ?? null), frameMs: sideStat(report, side, view, (r) => r.frameMs.p50), drawCalls: sideStat(report, side, view, (r) => r.drawCalls.p50) };
    }
    out[view] = row;
  }
  return out;
}

/** A feature station's report as a few lines for a terminal: per view and side, the times as mean ± spread over the pairs. */
export function formatFeatureStationReport(report) {
  const pm = (s) => (s ? `${s.mean.toFixed(2)} ± ${s.spread.toFixed(2)}` : "n/a");
  const adapter = report.adapter?.description || [report.adapter?.vendor, report.adapter?.architecture].filter(Boolean).join(" ") || report.adapter?.webgl || "unknown";
  const label = report.labels ?? { on: "on", off: "off" };
  const lines = [`[nightcity-bench] ${report.bench} station (${report.pairs.length} pair(s), ${report.sides === "ab" || report.sides === undefined ? `${label.on} and ${label.off}` : label[report.sides]}), tier ${report.tier}, ${report.backend}${report.software ? " (SOFTWARE rendering)" : ""}, adapter ${adapter}`, "  view     side       cpu ms p50       gpu ms p50       gpu ms p95       frame ms p50     draws p50"];
  const summary = summarizeFeatureStation(report);
  for (const view of viewNames(report))
    for (const side of ["off", "on"]) {
      const r = summary[view][side];
      if (r) lines.push(`  ${view.padEnd(8)} ${label[side].padEnd(10)} ${pm(r.cpuMs).padEnd(16)} ${pm(r.gpuMs).padEnd(16)} ${pm(r.gpuP95).padEnd(16)} ${pm(r.frameMs).padEnd(16)} ${Math.round(r.drawCalls.mean)}`);
    }
  return lines.join("\n");
}

/** A feature station's comparison as lines for a terminal, ending with `PASS` or `FAIL` (the cluster station's format). */
export function formatFeatureStationComparison(result, bench) {
  return formatStationComparison(result).replace("cluster station compared", `${bench} station compared`);
}

// --- The partition and crowd stations (ADR 0786 §1.10, §4.10) ----------------------------------------------------------

/** The streaming stations: `bench: "partition"` (`comparePartitionStation`) and `bench: "crowds"` (`compareCrowdStation`). */
export const STREAMING_BENCHES = Object.freeze(["partition", "crowds"]);

/** §1.10's and §4.10's limits: p99 within 1.25 × p50 on the drive, a streaming spike at 2 × p50, 60 s without allocating. */
export const STREAMING_LIMITS = Object.freeze({ p99OverP50: 1.25, spikeOverP50: 2, allocationSeconds: 60 });

/** What must match for two streaming-station reports to be compared. */
const STREAMING_SAME = ["bench", "path", "tier", "upscaling", "backend", "size", "dynamic", "world", "speed"];

/** The content counts held within ±3 % per station (0780 §3.4's container gate, §1.10). */
const PARTITION_COUNTS = ["active", "loaded", "hlodDrawn", "drawCalls", "triangles"];

const SOFTWARE_TIMES = "software rendering's frame times are the rasteriser's: they say nothing of streaming hitches or GPU cost";

/** A streaming station's views with their counts: each lap's end, the rooftop, the far corner, each teleport's arrival. */
function partitionStations(report) {
  const out = [];
  (report.laps ?? []).forEach((lap, k) => out.push([`drive lap ${k + 1}`, lap.counts]));
  for (const name of ["rooftop", "corner"]) if (report[name]) out.push([name, report[name].counts]);
  for (const side of ["free", "hold"]) if (report.teleport?.[side]) out.push([`teleport ${side === "hold" ? "held" : "free"}`, report.teleport[side].counts]);
  return out.filter(([, counts]) => counts);
}

/**
 * The partition station (§1.10; `bench: "partition"`): the drive (laps of the 3 km boulevard, there and back), the
 * teleport, the rooftop overview and the far corner of the bench world (`--world`). Its gates:
 * - the world streamed (`streams`: the scene loaded from its partition build, not whole), else nothing else means much;
 * - zero pool misses after the first lap (the service's own counter, so on any renderer);
 * - the content counts at each station (active and loaded cells, HLOD proxies drawn, draws, triangles) within ±3 % of
 *   the baseline's, per station (needs a baseline);
 * - on a real GPU, during the drive's warm laps (after the first), p99 frame time at most 1.25 × p50, and no frame over
 *   2 × p50 that the service counted over its streaming budget (`spikes`);
 * - on a real GPU, GPU time p95 at the rooftop and the corner at most ×1.10 the baseline's.
 * The timing gates are skipped with their reason in software rendering, and the GPU-time gate where there's no GPU time
 * (an adapter without timestamp queries) or no baseline. The teleport's times to ready, with and without hold, are
 * recorded and printed, not gated (§1.10 sets no limit).
 */
export function comparePartitionStation(report, baseline, { profile, thresholds = THRESHOLDS, limits = STREAMING_LIMITS } = {}) {
  const which = profile ?? (report.software ? "software" : "hardware");
  const checks = [], notes = [], skipped = [], mismatch = [];
  const laps = report.laps ?? [];
  if (!laps.length) mismatch.push("the report has no lap of the drive");
  checks.push(same("world", "streams", report.streams ? "yes" : "no", "yes"));
  if (laps.length < 2) skipped.push({ gate: "no pool misses after the first lap", reason: "the drive ran one lap: there is no warm lap (laps=2 or more)" });
  else checks.push(atMost("drive", "pool misses, laps 2+", laps.slice(1).reduce((sum, lap) => sum + lap.poolMisses, 0), 0, 1));

  if (which === "software") {
    skipped.push({ gate: `drive p99 ≤ ${limits.p99OverP50} × p50`, reason: SOFTWARE_TIMES });
    skipped.push({ gate: "no streaming spike over 2 × p50", reason: SOFTWARE_TIMES });
  } else if (laps.length < 2) {
    for (const gate of [`drive p99 ≤ ${limits.p99OverP50} × p50`, "no streaming spike over 2 × p50"]) skipped.push({ gate, reason: "the drive ran one lap, and the first lap warms the pool" });
  } else
    laps.slice(1).forEach((lap, k) => {
      const name = `drive lap ${k + 2}`;
      checks.push(atMost(name, "frame ms p99/p50", lap.frames.frameMs.p99, lap.frames.frameMs.p50, limits.p99OverP50));
      checks.push(atMost(name, "streaming spikes", lap.spikes, 0, 1));
    });

  if (!baseline) {
    skipped.push({ gate: "counts within ±3 %", reason: "no baseline to compare with (--update-baseline records this report as one)" });
    skipped.push({ gate: "GPU time at the rooftop and the corner", reason: "no baseline to compare with" });
  } else {
    for (const key of STREAMING_SAME) if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key])) mismatch.push(`${key}: ${JSON.stringify(baseline[key])} in the baseline, ${JSON.stringify(report[key])} now`);
    if ((baseline.laps ?? []).length !== laps.length) mismatch.push(`laps: ${(baseline.laps ?? []).length} in the baseline, ${laps.length} now`);
    if (!mismatch.length) {
      const base = new Map(partitionStations(baseline));
      for (const [station, counts] of partitionStations(report)) {
        const was = base.get(station);
        if (!was) {
          notes.push(`${station}: not in the baseline, so its counts aren't gated`);
          continue;
        }
        for (const key of PARTITION_COUNTS) if (typeof counts[key] === "number" && typeof was[key] === "number") checks.push(within(station, key, counts[key], was[key], thresholds.counts));
      }
      if (which === "software") skipped.push({ gate: "GPU time at the rooftop and the corner", reason: SOFTWARE_TIMES });
      else
        for (const name of ["rooftop", "corner"]) {
          const now = report[name]?.frames.gpuMs, was = baseline[name]?.frames.gpuMs;
          if (now && was) checks.push(atMost(name, "gpuMs p95", now.p95, was.p95, thresholds.gpuP95));
          else skipped.push({ gate: `GPU time at the ${name}`, reason: `no GPU time in ${now ? "the baseline" : "the report"} (an adapter without timestamp queries)` });
        }
    }
  }
  for (const side of ["free", "hold"]) {
    const t = report.teleport?.[side];
    if (t) notes.push(`teleport ${side === "hold" ? "with hold" : "without hold"}: ready in ${t.ms.toFixed(0)} ms (${t.frames} frames)`);
  }
  return { profile: which, checks, regressions: checks.filter((c) => !c.pass), mismatch, notes, skipped };
}

/**
 * The crowd station (§4.10; `bench: "crowds"`): the crowd at 1,000, 2,500 and 5,000 agents at 0780's pose 3, the plaza
 * from above, a street walk, the 250-agent crowd against the 250 walker entities, and a 60 s run after warm-up. Its gates:
 * - 5,000 agents hold 0780's frame-time gate against the baseline (GPU p95 ×1.10 on a real GPU; CPU p50 ×1.25 in
 *   software), so it needs a baseline;
 * - with 250 agents the crowd is no slower than the 250 walkers (GPU p95 on a real GPU, within `pairedFloor`; skipped in
 *   software rendering, whose times say nothing of GPU cost);
 * - zero allocations in the 60 s run: the crowd's pool misses and the hero pool's refusals, both 0 (any renderer).
 */
export function compareCrowdStation(report, baseline, { profile, thresholds = THRESHOLDS, limits = STREAMING_LIMITS } = {}) {
  const which = profile ?? (report.software ? "software" : "hardware");
  const checks = [], notes = [], skipped = [], mismatch = [];
  const views = report.views ?? {};
  const top = views.crowd5000;
  if (!top) mismatch.push("the report has no 5,000-agent view (crowd5000)");
  if (!baseline) skipped.push({ gate: "5,000 agents hold the frame-time gate", reason: "no baseline to compare with (--update-baseline records this report as one)" });
  else {
    for (const key of STREAMING_SAME) if (JSON.stringify(report[key]) !== JSON.stringify(baseline[key])) mismatch.push(`${key}: ${JSON.stringify(baseline[key])} in the baseline, ${JSON.stringify(report[key])} now`);
    const was = baseline.views?.crowd5000;
    if (!mismatch.length && top && was) {
      if (which === "software") checks.push(atMost("crowd5000", "cpuMs p50", top.cpuMs.p50, was.cpuMs.p50, thresholds.cpuP50));
      else if (top.gpuMs && was.gpuMs) checks.push(atMost("crowd5000", "gpuMs p95", top.gpuMs.p95, was.gpuMs.p95, thresholds.gpuP95));
      else skipped.push({ gate: "5,000 agents hold the frame-time gate", reason: `no GPU time in ${top.gpuMs ? "the baseline" : "the report"} (an adapter without timestamp queries)` });
    }
  }
  const crowd = report.ab?.crowd, walkers = report.ab?.walkers;
  if (which === "software") skipped.push({ gate: "250 agents no slower than 250 walkers", reason: SOFTWARE_TIMES });
  else if (!crowd || !walkers) skipped.push({ gate: "250 agents no slower than 250 walkers", reason: "the report has no 250-agent A/B (ab.crowd and ab.walkers)" });
  else if (!crowd.gpuMs || !walkers.gpuMs) skipped.push({ gate: "250 agents no slower than 250 walkers", reason: "no GPU time on both sides (an adapter without timestamp queries)" });
  else checks.push(atMost("250 agents", "gpuMs p95 / walkers", crowd.gpuMs.p95, walkers.gpuMs.p95, 1 + thresholds.pairedFloor));
  const a = report.allocations;
  if (!a) skipped.push({ gate: "zero allocations in 60 s", reason: "the report has no allocation counters (allocations)" });
  else if (a.seconds < limits.allocationSeconds) skipped.push({ gate: "zero allocations in 60 s", reason: `the run lasted ${a.seconds} s, under ${limits.allocationSeconds} s` });
  else {
    checks.push(atMost("60 s run", "pool misses", a.poolMisses, 0, 1));
    checks.push(atMost("60 s run", "hero refusals", a.heroRefusals, 0, 1));
  }
  return { profile: which, checks, regressions: checks.filter((c) => !c.pass), mismatch, notes, skipped };
}

/** A streaming station's comparison as lines for a terminal, ending with PASS or FAIL. */
export function formatStreamingComparison(result, bench) {
  return formatStationComparison(result).replace("cluster station compared", `${bench} station compared`);
}

/** A partition station's report as a few lines for a terminal. */
export function formatPartitionReport(report) {
  const lines = [`[nightcity-bench] partition station, world ${report.world ?? "?"}, tier ${report.tier}, ${report.backend}${report.software ? " (SOFTWARE rendering)" : ""}${report.streams ? "" : ", NOT STREAMING"}`, "  view          frame ms p50/p95/p99/max     streaming ms p50 (max)   pending max   over budget   spikes   pool misses"];
  const row = (name, v) => `  ${name.padEnd(13)} ${`${v.frames.frameMs.p50.toFixed(2)} / ${v.frames.frameMs.p95.toFixed(2)} / ${v.frames.frameMs.p99.toFixed(2)} / ${v.frameMax.toFixed(2)}`.padEnd(28)} ${`${v.streamingMs.p50.toFixed(2)} (${v.streamingMs.max.toFixed(2)})`.padEnd(24)} ${String(v.cellsPending.max).padEnd(13)} ${String(v.overBudget).padEnd(13)} ${String(v.spikes).padEnd(8)} ${v.poolMisses}`;
  (report.laps ?? []).forEach((lap, k) => lines.push(row(`drive lap ${k + 1}`, lap)));
  for (const name of ["rooftop", "corner"]) if (report[name]) lines.push(row(name, report[name]));
  for (const side of ["free", "hold"]) if (report.teleport?.[side]) lines.push(`  teleport ${side === "hold" ? "(hold)" : "(free)"}: ready in ${report.teleport[side].ms.toFixed(0)} ms, ${report.teleport[side].frames} frames`);
  return lines.join("\n");
}

/** A crowd station's report as a few lines for a terminal. */
export function formatCrowdReport(report) {
  const ms = (p) => (p ? `${p.p50.toFixed(2)} / ${p.p95.toFixed(2)} / ${p.p99.toFixed(2)}` : "n/a");
  const lines = [`[nightcity-bench] crowd station, tier ${report.tier}, ${report.backend}${report.software ? " (SOFTWARE rendering)" : ""}${report.crowdRan === false ? ", THE CROWD NEVER RAN" : ""}`, "  view          cpu ms p50/p95/p99     gpu ms p50/p95/p99     agents (visible)   sim ms p50 (max)   promoted / demoted / refused"];
  const row = (name, v) => {
    const c = v.crowd;
    const agents = c ? `${c.agents} (${c.visible})` : v.mode === "walkers" ? "250 walkers" : "none";
    return `  ${name.padEnd(13)} ${ms(v.cpuMs).padEnd(22)} ${ms(v.gpuMs).padEnd(22)} ${agents.padEnd(18)} ${(c ? `${c.simMs.p50.toFixed(2)} (${c.simMs.max.toFixed(2)})` : "").padEnd(18)} ${c ? `${c.promotions} / ${c.demotions} / ${c.refusals}` : ""}`;
  };
  for (const [name, v] of Object.entries(report.views ?? {})) lines.push(row(name, v));
  for (const side of ["walkers", "crowd"]) if (report.ab?.[side]) lines.push(row(`a/b ${side}`, report.ab[side]));
  const a = report.allocations;
  if (a) lines.push(`  ${a.seconds} s at ${a.agents} agents: ${a.poolMisses} pool misses, ${a.heroRefusals} hero refusals`);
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
    // The stations' A/B gates need no baseline: only their frame-time gate does (skipped, with its reason).
    if (STREAMING_BENCHES.includes(report.bench)) {
      const result = (report.bench === "partition" ? comparePartitionStation : compareCrowdStation)(report, null, { profile: profileArg });
      console.log(formatStreamingComparison(result, report.bench));
      return result.regressions.length ? 1 : 0;
    }
    if (FEATURE_BENCHES.includes(report.bench)) {
      const result = compareFeatureStation(report, null, { profile: profileArg });
      console.log(formatFeatureStationComparison(result, report.bench));
      return result.regressions.length ? 1 : 0;
    }
    if (report.bench === "clusters") {
      const result = compareStation(report, null, { profile: profileArg });
      console.log(formatStationComparison(result));
      return result.regressions.length ? 1 : 0;
    }
    console.log(`[nightcity-bench] no baseline at ${baselinePath}: nothing to compare. --update-baseline records this report as the baseline.`);
    return 0;
  }
  if (STREAMING_BENCHES.includes(report.bench)) {
    const result = (report.bench === "partition" ? comparePartitionStation : compareCrowdStation)(report, baseline, { profile: profileArg });
    console.log(formatStreamingComparison(result, report.bench));
    return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
  }
  if (FEATURE_BENCHES.includes(report.bench)) {
    const result = compareFeatureStation(report, baseline, { profile: profileArg });
    console.log(formatFeatureStationComparison(result, report.bench));
    return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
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
