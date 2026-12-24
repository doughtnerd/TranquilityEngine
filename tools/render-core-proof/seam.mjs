// The seam station's pure parts (check 2 of docs/plans/2026-12-render-core-proof.md, PM3): from the page's raw reports
// (samples/nightcity/scripts/bench/SeamStation.ts) to the result file, the picture comparison and the criteria lines the runner
// prints. No browser, no file, no clock: seam.test.mjs drives all of it; tools/render-core-proof/run.mjs does the I/O.
//
// THE SIDES. `off` is `Graphics.renderCore.cascades` false and `on` true (the report's `slots.off`, `slots.on`); under
// `arms=aa` both ran off (the A/A run, whose paired difference is the noise floor). The result file reuses check 1's shape
// (lib.mjs `buildResult`, schema.mjs) with off in the `ts` place and on in the `core` place, so `paired.*` reads "on - off",
// and adds the `seam` section. `station` is "seam": report.mjs reads results by `armsMode` and would take a seam result for a
// check 1 one, so whoever builds the final report filters on `station`.
//
// THE PAIRING. A paired unit is two adjacent blocks of one pass, one a side (seamPlan.ts): the unit's difference of a stat is
// the p50 of its frames in the `on` block minus the p50 in the `off` block, and a load's paired difference is the p50 of its
// units' differences. A check's number is the median over the loads of that. (check 1's `paired.cpuMsP50`, the per-side p50s
// subtracted, sits in the same file.)
import { buildResult } from "./lib.mjs";
import { median, percentile, round, sortedFinite, spread } from "./stats.mjs";
import { validate } from "./schema.mjs";

/** The result's section version: bumped when a field changes meaning. */
export const SEAM_RESULT_VERSION = 1;
/** One seam may cost at most this much CPU (architecture §8 P2; a seam over 0.3 ms means fewer seams). */
export const SEAM_MAX_MS = 0.1;
/** A difference of renderer CPU smaller than this is the harness's noise: the median of five loads' paired CPU p50 is about ±0.25 ms (the A/A runs of the log's P6 entry). */
export const CPU_NOISE_MS = 0.25;
/** Tolerance of "no higher" for GPU time: one timestamp step (65.5 µs without the browser's developer flag) rounded up. */
export const GPU_TOLERANCE_MS = 0.1;
/** The picture rule's ceiling for Babylon against itself (architecture §10.2): 13 % of pixels over 8 levels. Shown beside the numbers; the rule compares with the measured baseline. */
export const PICTURE_REFERENCE_SHARE = 0.13;
/** Levels (of 255) a pixel must differ by, in some channel, to count in the share. */
export const PICTURE_LEVELS = 8;

/** The stats compared per side, in the order printed. */
export const SEAM_METRICS = ["cpuMs", "frameMs", "syncMs", "prepareMs", "passesMs", "submitMs", "drawListsMs", "gpuMs", "shadowPassMs", "passTotalMs", "drawCalls", "triangles"];

/** The core-shaped report check 1's `buildResult` reads: off is `ts`, on is `core`. */
export function toCoreShape(report) {
  return { ...report, bench: "core", slots: { ts: report.slots.off, core: report.slots.on } };
}

// --- The pairing -----------------------------------------------------------------------------------------------------------

/** The units' differences (on - off) of one stat of a load, ascending by unit; a unit with no finite value on a side is left out. */
export function unitDifferences(report, column) {
  const byUnit = (slot) => {
    const out = new Map();
    const col = slot.columns[column] ?? [];
    for (let i = 0; i < slot.frames; i++) {
      const v = col[i];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const u = slot.unit[i];
      if (!out.has(u)) out.set(u, []);
      out.get(u).push(v);
    }
    return out;
  };
  const off = byUnit(report.slots.off), on = byUnit(report.slots.on);
  const diffs = [];
  for (const u of [...off.keys()].sort((a, b) => a - b)) {
    if (!on.has(u)) continue;
    diffs.push(percentile(on.get(u), 0.5) - percentile(off.get(u), 0.5));
  }
  return diffs;
}

/** The stats a load's report has to compare: the fixed list and every core stat it found. */
export function metricsOf(report) {
  return [...SEAM_METRICS, ...(report.coreStats ?? [])];
}

/** One side's p50 and p99 of a stat over a load's sampled frames (null for none). */
function sideStat(slot, column) {
  const col = slot.columns[column] ?? [];
  return { p50: round(percentile(col, 0.5)), p99: round(percentile(col, 0.99)), n: sortedFinite(col).length };
}

/** One load's row: per side p50 and p99 of each stat, and the paired difference (p50 of the units' on - off) with its unit count. */
export function seamRow(report) {
  const sides = { off: {}, on: {} };
  const paired = {};
  for (const m of metricsOf(report)) {
    sides.off[m] = sideStat(report.slots.off, m);
    sides.on[m] = sideStat(report.slots.on, m);
    const diffs = unitDifferences(report, m);
    paired[m] = { p50: round(median(diffs)), units: diffs.length };
  }
  return { sides, paired, frames: { off: report.slots.off.frames, on: report.slots.on.frames }, excluded: { off: report.slots.off.excluded, on: report.slots.on.excluded } };
}

// --- The pictures ----------------------------------------------------------------------------------------------------------

/**
 * Two decoded images (`{ width, height, channels, data }`, 8 bits a channel, the first three channels colour) as the
 * picture rule reads them (architecture §10.2): the mean absolute error in levels (of 255) over the colour channels, and the
 * share of pixels that differ by more than PICTURE_LEVELS in some channel. Throws when the sizes differ.
 */
export function compareImages(a, b) {
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) throw new Error(`images of ${a.width}x${a.height}x${a.channels} and ${b.width}x${b.height}x${b.channels} can't be compared`);
  const pixels = a.width * a.height;
  const c = a.channels, colour = Math.min(3, c);
  let sum = 0, over = 0;
  for (let p = 0; p < pixels; p++) {
    let worst = 0;
    for (let k = 0; k < colour; k++) {
      const d = Math.abs(a.data[p * c + k] - b.data[p * c + k]);
      sum += d;
      if (d > worst) worst = d;
    }
    if (worst > PICTURE_LEVELS) over++;
  }
  return { mae: sum / (pixels * colour), share: over / pixels, pixels };
}

/** Whether an image is one flat colour (a blank canvas read after its image expired). */
export function isBlank(image) {
  const c = image.channels, n = image.width * image.height;
  for (let p = 1; p < n; p++) for (let k = 0; k < Math.min(3, c); k++) if (image.data[p * c + k] !== image.data[k]) return false;
  return true;
}

/** One load's picture numbers from its three decoded captures `{ off, on, off2 }` (each an image or null): `on` against `off`, and the baseline `off2` against `off`. */
export function pictureOf(images) {
  const missing = ["off", "on", "off2"].filter((k) => !images[k]);
  if (missing.length) return { ok: false, why: `no capture of ${missing.join(", ")}`, onVsOff: null, baseline: null };
  const blank = ["off", "on", "off2"].filter((k) => isBlank(images[k]));
  if (blank.length) return { ok: false, why: `the capture of ${blank.join(", ")} is blank`, onVsOff: null, baseline: null };
  const r = (c) => ({ mae: round(c.mae, 4), share: round(c.share, 5) });
  return { ok: true, why: null, onVsOff: r(compareImages(images.off, images.on)), baseline: r(compareImages(images.off, images.off2)) };
}

// --- The result ------------------------------------------------------------------------------------------------------------

/**
 * The result file from the loads. `ctx` is lib.mjs `buildResult`'s; `runs`: one `{ report, file, idle, busy, picture }` each
 * (`picture`: `pictureOf`'s). Returns the check-1-shaped result (it fits schema.mjs but for `station`) with the `seam` section.
 */
export function buildSeamResult(ctx, runs) {
  const base = buildResult(ctx, runs.map((r) => ({ ...r, report: toCoreShape(r.report) })));
  const problems = validate(base);
  if (problems.length) throw new Error(`the seam result's check-1 part does not fit schema.mjs:\n  ${problems.join("\n  ")}`);
  const first = runs[0].report;
  const rows = runs.map(({ report, file, busy, picture }, index) => ({
    index,
    file,
    settled: report.settled,
    warmupFrames: report.warmupFrames,
    cascadesAtCreation: report.cascadesAtCreation,
    threadBusy: busy,
    captures: report.captures,
    picture,
    ...seamRow(report),
  }));
  const metrics = metricsOf(first);
  const pairedOverRuns = Object.fromEntries(metrics.map((m) => [m, spread(rows.map((r) => r.paired[m].p50))]));
  const sidesOverRuns = Object.fromEntries(["off", "on"].map((s) => [s, Object.fromEntries(metrics.map((m) => [m, { p50: round(median(rows.map((r) => r.sides[s][m].p50))), p99: round(median(rows.map((r) => r.sides[s][m].p99))) }]))]));
  const pictures = rows.map((r) => r.picture);
  const picture = pictures.every((p) => p.ok)
    ? { loads: pictures.length, onVsOff: { mae: round(median(pictures.map((p) => p.onVsOff.mae)), 4), share: round(median(pictures.map((p) => p.onVsOff.share)), 5) }, baseline: { mae: round(median(pictures.map((p) => p.baseline.mae)), 4), share: round(median(pictures.map((p) => p.baseline.share)), 5) }, why: null }
    : { loads: pictures.length, onVsOff: null, baseline: null, why: pictures.find((p) => !p.ok).why };
  const noise = [];
  if (!first.settled) noise.push("the warm-up did not settle");
  return {
    ...base,
    station: "seam",
    seam: {
      version: SEAM_RESULT_VERSION,
      sides: { off: "Graphics.renderCore.cascades = false", on: first.arms === "aa" ? "false (an A/A run: both sides off)" : "Graphics.renderCore.cascades = true" },
      placement: { path: first.path, framesPerPass: first.framesPerPair, pathFrames: first.pathFrames, note: "seamPlan.ts SEAM_WINDOW: path fractions 0.05 to 0.30, the boulevard and the wet street, camera moving" },
      thresholds: { cpuNoiseMs: CPU_NOISE_MS, gpuToleranceMs: GPU_TOLERANCE_MS, seamMaxMs: SEAM_MAX_MS, pictureReferenceShare: PICTURE_REFERENCE_SHARE, pictureLevels: PICTURE_LEVELS },
      shadowPasses: [...new Set(runs.flatMap((r) => r.report.shadowPasses))].sort(),
      statKeys: first.statKeys,
      coreStats: first.coreStats ?? [],
      missing: first.missing,
      warnings: noise,
      perRun: rows,
      sides: sidesOverRuns,
      paired: pairedOverRuns,
      picture,
    },
  };
}

/** The problems of a seam result's own section (check 1's part is `validate`'s). */
export function validateSeam(result) {
  const problems = [];
  const s = result.seam;
  if (result.station !== "seam") problems.push(`station is "${result.station}", not "seam"`);
  if (!s || typeof s !== "object") return [...problems, "seam is missing"];
  if (s.version !== SEAM_RESULT_VERSION) problems.push(`seam.version is ${s.version}, not ${SEAM_RESULT_VERSION}`);
  if (!Array.isArray(s.perRun) || s.perRun.length !== result.runs) problems.push(`seam.perRun has ${s.perRun?.length} rows, runs says ${result.runs}`);
  for (const key of ["sides", "paired", "picture", "missing", "thresholds", "placement"]) if (!s[key] || typeof s[key] !== "object") problems.push(`seam.${key} is missing`);
  for (const [i, r] of (s.perRun ?? []).entries()) {
    for (const key of ["sides", "paired", "frames", "excluded", "picture", "captures"]) if (r[key] === undefined) problems.push(`seam.perRun[${i}].${key} is missing`);
  }
  return problems;
}

// --- The criteria ----------------------------------------------------------------------------------------------------------

const NOT_YET = "not measurable yet";

/** The paired median over the loads of `metric`, or null. */
function pairedMedian(seam, metric) {
  return seam.paired[metric]?.median ?? null;
}

/**
 * Whether the switch has had an effect a reader can see: the paired renderer CPU beyond the noise, or the draw calls, the
 * triangles or the GPU time of the passes changed. With none of those the run is an A/A measurement whatever `arms` says.
 */
export function effectSeen(seam) {
  const d = (m) => pairedMedian(seam, m);
  const big = (v, floor) => v !== null && Math.abs(v) > floor;
  return big(d("cpuMs"), CPU_NOISE_MS) || big(d("drawCalls"), 0.5) || big(d("triangles"), 0.5) || big(d("shadowPassMs"), GPU_TOLERANCE_MS) || big(d("passTotalMs"), GPU_TOLERANCE_MS) || big(d("gpuMs"), GPU_TOLERANCE_MS);
}

/**
 * The check's criteria as the plan states them (PM3: renderer CPU lower; `passMs` and GPU time no higher; one seam at most
 * 0.1 ms; the picture within §10.2), each `{ id, rule, verdict: "PASS" | "FAIL" | "not measurable yet", value, text }`.
 * A criterion is "not measurable yet" where the stat it needs is missing or null, in an A/A run, and where the switch has
 * had no effect (so "lower" and "no higher" would say nothing).
 */
export function criteria(result) {
  const seam = result.seam;
  const aa = result.armsMode === "aa";
  const effect = effectSeen(seam);
  const f = (v) => (v === null || v === undefined ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(3)}`);
  const base = (id, rule, value, evaluate, needs) => {
    if (value === null) return { id, rule, verdict: NOT_YET, value, text: `${needs} (the stat is missing or null)` };
    if (aa) return { id, rule, verdict: NOT_YET, value, text: `${f(value)} ms: an A/A run, both sides off: this is the noise floor` };
    if (!effect) return { id, rule, verdict: NOT_YET, value, text: `${f(value)} ms: the switch has no visible effect yet (CPU within ±${CPU_NOISE_MS} ms, draw calls, triangles and pass times unchanged)` };
    const v = evaluate(value);
    return { id, rule, verdict: v.pass ? "PASS" : "FAIL", value, text: `${f(value)} ms (${v.detail})` };
  };
  const out = [];
  const cpu = pairedMedian(seam, "cpuMs");
  out.push(base("cpu", "renderer CPU lower (on - off, cpuMs p50)", cpu, (v) => ({ pass: v <= -CPU_NOISE_MS, detail: `lower than the ±${CPU_NOISE_MS} ms noise floor needed; the model's estimate is -0.5 to -0.9` }), "no renderer CPU number"));
  const shadowNames = seam.shadowPasses.length;
  const shadow = shadowNames ? pairedMedian(seam, "shadowPassMs") : null;
  out.push(base("passMsShadow", "passMs of the shadow pass no higher", shadow, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms (one timestamp step); passes: ${seam.shadowPasses.join(", ")}` }), shadowNames ? "no shadow pass time" : "no shadow pass in passMs (no GPU timestamps, or none matches shadow|cascade)"));
  const total = pairedMedian(seam, "passTotalMs");
  out.push(base("passMsTotal", "passMs in total no higher", total, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms` }), "no passMs (no GPU timestamps)"));
  const gpu = pairedMedian(seam, "gpuMs");
  out.push(base("gpu", "GPU time no higher (gpuMs p50)", gpu, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms` }), "no GPU time (no timestamp queries)"));
  const seamStat = seam.coreStats.find((k) => /seam/i.test(k));
  const seamMs = seamStat ? seam.sides.on[seamStat]?.p50 ?? null : null;
  out.push(
    seamStat && seamMs !== null && !aa
      ? { id: "seam", rule: `one seam at most ${SEAM_MAX_MS} ms (${seamStat})`, verdict: seamMs <= SEAM_MAX_MS ? "PASS" : "FAIL", value: seamMs, text: `${seamMs.toFixed(3)} ms (${seamStat}, on side p50; at most ${SEAM_MAX_MS})` }
      : { id: "seam", rule: `one seam at most ${SEAM_MAX_MS} ms`, verdict: NOT_YET, value: null, text: seam.missing.coreSeamMs ?? "no seam time" },
  );
  const p = seam.picture;
  if (!p.onVsOff) out.push({ id: "picture", rule: "the picture within §10.2", verdict: NOT_YET, value: null, text: p.why ?? "no capture" });
  else {
    const within = p.onVsOff.mae <= p.baseline.mae + 1e-9 && p.onVsOff.share <= p.baseline.share + 1e-9;
    const text = `on vs off: MAE ${p.onVsOff.mae.toFixed(3)} levels, ${(p.onVsOff.share * 100).toFixed(2)} % of pixels over ${PICTURE_LEVELS}; Babylon against itself (off vs off again): MAE ${p.baseline.mae.toFixed(3)}, ${(p.baseline.share * 100).toFixed(2)} % (§10.2's reference ceiling ${PICTURE_REFERENCE_SHARE * 100} %)`;
    out.push(aa || !effect ? { id: "picture", rule: "the picture within §10.2", verdict: NOT_YET, value: p.onVsOff.mae, text: `${text}; ${aa ? "an A/A run" : "the switch has no visible effect yet"}` } : { id: "picture", rule: "the picture within §10.2 (MAE and share over 8 levels no higher than Babylon against itself)", verdict: within ? "PASS" : "FAIL", value: p.onVsOff.mae, text });
  }
  return out;
}

/** The criteria as terminal lines, with the check's header and the A/A note. */
export function criteriaLines(result) {
  const lines = [`check 2, the seam: ${result.label}, ${result.runs} load(s), arms ${result.armsMode}, tier ${result.tier}${result.fixed.shadows ? `, shadows=${result.fixed.shadows}` : ""}`];
  for (const c of criteria(result)) lines.push(`  ${c.verdict.toUpperCase().padEnd(18)} ${c.rule}: ${c.text}`);
  const s = result.seam;
  const ex = s.perRun.map((r) => `${r.excluded.off}/${r.excluded.on}`).join(" ");
  lines.push(`  frames per side per load: ${s.perRun.map((r) => `${r.frames.off}/${r.frames.on}`).join(" ")}; excluded for a shader or pipeline made (off/on): ${ex}; warm-up settled: ${s.perRun.map((r) => (r.settled ? "yes" : "NO")).join(" ")}`);
  const kinds = s.missing.casterKinds;
  if (kinds) lines.push(`  caster kinds each side drew: not readable. ${kinds}. Draw calls p50 off/on: ${s.sides.off.drawCalls?.p50}/${s.sides.on.drawCalls?.p50}; triangles p50 off/on: ${s.sides.off.triangles?.p50}/${s.sides.on.triangles?.p50}.`);
  return lines;
}
