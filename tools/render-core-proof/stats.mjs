// The proof harness's arithmetic: percentiles, the per-arm summary of a station's raw columns, and the paired difference
// `core - ts` with its spread. Pure functions over plain arrays, so the unit tests drive them directly.
//
// Percentiles are nearest-rank, as samples/nightcity/scripts/bench/benchReport.ts takes them (the bench's other reports
// and wave 0's baseline use the same rule): the value at rank ceil(q * n) of the sorted values.

/** The finite numbers of `values` (nulls, NaN and infinities dropped), ascending. */
export function sortedFinite(values) {
  return values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
}

/** Percentile `q` (0..1) of `values` by nearest rank, or null when there is no finite value. */
export function percentile(values, q) {
  const s = sortedFinite(values);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

/** The mean of the finite values, or null for none. */
export function mean(values) {
  const s = sortedFinite(values);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
}

/** The median: the mean of the two middle values for an even count (the paired differences use it across runs), or null. */
export function median(values) {
  const s = sortedFinite(values);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** The sample standard deviation (n - 1), or null for fewer than two values. */
export function stdev(values) {
  const s = sortedFinite(values);
  if (s.length < 2) return null;
  const m = mean(s);
  return Math.sqrt(s.reduce((a, v) => a + (v - m) ** 2, 0) / (s.length - 1));
}

/** Round to `digits` decimals; null stays null. */
export function round(v, digits = 3) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

/** `a - b`, or null when either is missing. */
export function minus(a, b) {
  return a === null || a === undefined || b === null || b === undefined ? null : a - b;
}

/** The spread of a list of values (one per run): count, min, max, mean, median and standard deviation (null for none). */
export function spread(values) {
  const s = sortedFinite(values);
  return { n: s.length, min: round(s[0] ?? null), max: round(s[s.length - 1] ?? null), mean: round(mean(s)), median: round(median(s)), sd: round(stdev(s)) };
}

/** The CPU parts besides the moved code's, in the result file. */
export const CPU_PARTS = ["syncMs", "prepareMs", "passesMs", "submitMs"];

/**
 * One arm's summary over one run, from the station's raw columns (`slots.ts` or `slots.core` of a CoreStationReport):
 * the schema's `ArmSummary`. `threadBusy` is not here: the page cannot see it (the runner fills the run's).
 */
export function summarizeArm(slot) {
  const col = (name) => slot.columns[name] ?? [];
  const passMs = {};
  for (const [name, values] of Object.entries(slot.passMs ?? {})) passMs[name] = round(percentile(values, 0.5));
  const gpu = sortedFinite(col("gpuMs"));
  return {
    frames: slot.frames,
    cpuMs: { p50: round(percentile(col("cpuMs"), 0.5)), p99: round(percentile(col("cpuMs"), 0.99)) },
    drawListsMs: { p50: round(percentile(col("drawListsMs"), 0.5)), p99: round(percentile(col("drawListsMs"), 0.99)), mean: round(mean(col("drawListsMs"))) },
    parts: Object.fromEntries(CPU_PARTS.map((p) => [p, round(percentile(col(p), 0.5))])),
    frameMs: { p50: round(percentile(col("frameMs"), 0.5)), p99: round(percentile(col("frameMs"), 0.99)) },
    gpuMs: gpu.length ? { p50: round(percentile(gpu, 0.5)), samples: gpu.length } : null,
    passMs,
    drawCalls: { p50: round(percentile(col("drawCalls"), 0.5), 1) },
    threadBusyMsPerFrame: null,
    // Stage (b) (result version 5): the seam's time and the drawn scale; null for a station report without the columns.
    coreSeamMs: { p50: round(percentile(col("coreSeamMs"), 0.5)), p99: round(percentile(col("coreSeamMs"), 0.99)) },
    scale: { p50: round(percentile(col("scale"), 0.5), 4) },
  };
}

/**
 * The paired difference `core - ts` of one run: the arms of one page, interleaved, so the machine's state is shared.
 * `cpuMsP50` and `drawListsMsP50` are what the pass rules read (renderer CPU lower by at least 1.0 ms at the median; the
 * moved code's own time); the p99 and mean differences are beside them. `perPairCpuMsP50`: the same difference over
 * each pass of the path alone (a spread within the page).
 */
export function pairedDifference(ts, core, slots) {
  const perPair = [];
  if (slots) {
    const passes = [...new Set([...slots.ts.pair, ...slots.core.pair])].sort((a, b) => a - b);
    for (const p of passes) {
      const pick = (slot) => slot.columns.cpuMs.filter((_, i) => slot.pair[i] === p);
      perPair.push(round(minus(percentile(pick(slots.core), 0.5), percentile(pick(slots.ts), 0.5))));
    }
  }
  return {
    cpuMsP50: round(minus(core.cpuMs.p50, ts.cpuMs.p50)),
    cpuMsP99: round(minus(core.cpuMs.p99, ts.cpuMs.p99)),
    drawListsMsP50: round(minus(core.drawListsMs.p50, ts.drawListsMs.p50)),
    drawListsMsP99: round(minus(core.drawListsMs.p99, ts.drawListsMs.p99)),
    drawListsMsMean: round(minus(core.drawListsMs.mean, ts.drawListsMs.mean)),
    perPairCpuMsP50: perPair,
    // Stage (b)'s other measures of "no row slower" (GPU time, the drawn scale) and the seam's time.
    gpuMsP50: round(minus(core.gpuMs?.p50 ?? null, ts.gpuMs?.p50 ?? null)),
    scaleP50: round(minus(core.scale?.p50 ?? null, ts.scale?.p50 ?? null), 4),
    coreSeamMsP50: round(minus(core.coreSeamMs?.p50 ?? null, ts.coreSeamMs?.p50 ?? null)),
  };
}

/** The paired-difference keys the result's `paired` section aggregates over the runs (the last three joined in result version 5). */
export const PAIRED_KEYS = ["cpuMsP50", "cpuMsP99", "drawListsMsP50", "drawListsMsP99", "drawListsMsMean", "gpuMsP50", "scaleP50", "coreSeamMsP50"];

/** Each paired key over the runs: the per-run values and their spread. */
export function aggregatePaired(runs) {
  return Object.fromEntries(PAIRED_KEYS.map((k) => [k, { perRun: runs.map((r) => r.diff[k]), ...spread(runs.map((r) => r.diff[k])) }]));
}

/**
 * The runs' summaries of one arm as one: every number is its median over the runs (a null where no run had it), `frames`
 * sums, and `spread` holds the headline values' min and max over the runs.
 */
export function aggregateArm(summaries) {
  const med = (pick) => round(median(summaries.map(pick)));
  const names = [...new Set(summaries.flatMap((s) => Object.keys(s.passMs)))].sort();
  const gpuRuns = summaries.filter((s) => s.gpuMs);
  return {
    frames: summaries.reduce((n, s) => n + s.frames, 0),
    cpuMs: { p50: med((s) => s.cpuMs.p50), p99: med((s) => s.cpuMs.p99) },
    drawListsMs: { p50: med((s) => s.drawListsMs.p50), p99: med((s) => s.drawListsMs.p99), mean: med((s) => s.drawListsMs.mean) },
    parts: Object.fromEntries(CPU_PARTS.map((p) => [p, med((s) => s.parts[p])])),
    frameMs: { p50: med((s) => s.frameMs.p50), p99: med((s) => s.frameMs.p99) },
    gpuMs: gpuRuns.length ? { p50: round(median(gpuRuns.map((s) => s.gpuMs.p50))), samples: gpuRuns.reduce((n, s) => n + s.gpuMs.samples, 0) } : null,
    passMs: Object.fromEntries(names.map((n) => [n, round(median(summaries.map((s) => s.passMs[n] ?? null)))])),
    drawCalls: { p50: round(median(summaries.map((s) => s.drawCalls.p50)), 1) },
    threadBusyMsPerFrame: null,
    coreSeamMs: { p50: med((s) => s.coreSeamMs?.p50 ?? null), p99: med((s) => s.coreSeamMs?.p99 ?? null) },
    scale: { p50: round(median(summaries.map((s) => s.scale?.p50 ?? null)), 4) },
    spread: { cpuMsP50: spread(summaries.map((s) => s.cpuMs.p50)), cpuMsP99: spread(summaries.map((s) => s.cpuMs.p99)), drawListsMsP50: spread(summaries.map((s) => s.drawListsMs.p50)), drawListsMsMean: spread(summaries.map((s) => s.drawListsMs.mean)) },
  };
}
