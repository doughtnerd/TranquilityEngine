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
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isMainModule } from "../isMainModule.mjs";

/** The gate's limits. */
export const THRESHOLDS = Object.freeze({ counts: 0.03, cpuP50: 1.25, gpuP95: 1.1 });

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
    console.log(`[nightcity-bench] no baseline at ${baselinePath}: nothing to compare. --update-baseline records this report as the baseline.`);
    return 0;
  }
  const result = compare(report, baseline, { profile: profileArg });
  console.log(formatComparison(result));
  return result.mismatch.length ? 2 : result.regressions.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
