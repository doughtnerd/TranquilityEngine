// The seam station's pure parts (check 2 of docs/plans/2026-12-render-core-proof.md, PM3): from the page's raw reports
// (samples/nightcity/scripts/bench/SeamStation.ts) to the result file, the picture comparison and the criteria lines the runner
// prints. No browser, no file, no clock: seam.test.mjs drives all of it; tools/render-core-proof/run.mjs does the I/O.
//
// THE SIDES. `off` is the flipped switches false and `on` true (by default `cascades` alone, see THE SWITCHES below; the
// report's `slots.off`, `slots.on`); under
// `arms=aa` both ran off (the A/A run, whose paired difference is the noise floor). The result file reuses check 1's shape
// (lib.mjs `buildResult`, schema.mjs) with off in the `ts` place and on in the `core` place, so `paired.*` reads "on - off",
// and adds the `seam` section. `station` is "seam": report.mjs reads results by `armsMode` and would take a seam result for a
// check 1 one, so whoever builds the final report filters on `station`.
//
// THE PAIRING. A paired unit is two adjacent blocks of one pass, one a side (seamPlan.ts): the unit's difference of a stat is
// the p50 of its frames in the `on` block minus the p50 in the `off` block, and a load's paired difference is the p50 of its
// units' differences. A check's number is the median over the loads of that. (check 1's `paired.cpuMsP50`, the per-side p50s
// subtracted, sits in the same file.)
//
// THE SWITCHES. By default only `cascades` flips (check 2 as the plan states it). `--flip all` flips all three switches
// together (the product's case: the core's frame is paid for by `extraction` and replaces the TypeScript lists, so the
// cascades' CPU is read in the case the product runs); `--hold extraction,casterFeed` keeps those on on both sides while
// `cascades` flips. The page reports what it flipped and held (`flip`, `hold`) and the result's `seam.switches` says it.
import { RENDER_CORE_SWITCHES, buildResult } from "./lib.mjs";
import { PICTURE_LEVELS, PICTURE_REFERENCE_SHARE, withinBaseline } from "./picture.mjs";
import { median, percentile, round, sortedFinite, spread } from "./stats.mjs";
import { validate } from "./schema.mjs";

export { PICTURE_LEVELS, PICTURE_REFERENCE_SHARE, compareImages, isBlank, pictureOf } from "./picture.mjs";

/**
 * The result's section version: bumped when a field changes meaning. 2: `switches` (what flipped, what was held, each side's
 * switches in words). 3: `seamTime` (the seams' CPU time from `frameStats.coreSeamMs`, ADR 0831), which the seam line reads.
 */
export const SEAM_RESULT_VERSION = 3;
/** One seam may cost at most this much CPU (architecture §8 P2; a seam over 0.3 ms means fewer seams). */
export const SEAM_MAX_MS = 0.1;
/** The design's fail rule for a seam: over this much CPU, the core's passes must move in groups (fewer seams). */
export const SEAM_FAIL_MS = 0.3;
/** The public frame stat that times the render core's seams, summed over a frame's seams (ADR 0831). */
export const SEAM_STAT = "coreSeamMs";
/** A difference of renderer CPU smaller than this is the harness's noise: the median of five loads' paired CPU p50 is about ±0.25 ms (the A/A runs of the log's P6 entry). */
export const CPU_NOISE_MS = 0.25;
/** Tolerance of "no higher" for GPU time: one timestamp step (65.5 µs without the browser's developer flag) rounded up. */
export const GPU_TOLERANCE_MS = 0.1;
/** The stats compared per side, in the order printed. */
export const SEAM_METRICS = ["cpuMs", "frameMs", "syncMs", "prepareMs", "passesMs", "submitMs", "drawListsMs", "gpuMs", "shadowPassMs", "passTotalMs", "drawCalls", "triangles"];

/** The core-shaped report check 1's `buildResult` reads: off is `ts`, on is `core`. */
export function toCoreShape(report) {
  // The seam's `flip` and `hold` are its own section's (checked there); the result's `switches` come from the context.
  return { ...report, bench: "core", flip: undefined, hold: undefined, slots: { ts: report.slots.off, core: report.slots.on } };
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

// --- The seams' time -------------------------------------------------------------------------------------------------------

/**
 * One load's seam time, from the `coreSeamMs` column (ADR 0831): the on side's sampled frames, those in which a seam ran
 * (the stat above 0: a frame whose seams were decided against reads 0 and is left out, not counted as a free seam), the
 * off side's frames that read above 0 (none expected), and the stat's p50 and p99 over the frames that ran a seam. Null
 * when the report has no such column (an engine before the stat).
 */
export function seamTimeOfLoad(report) {
  const on = report.slots.on.columns[SEAM_STAT];
  if (!on) return null;
  const ran = sortedFinite(on).filter((v) => v > 0);
  const offWithSeam = sortedFinite(report.slots.off.columns[SEAM_STAT] ?? []).filter((v) => v > 0).length;
  return { frames: sortedFinite(on).length, withSeam: ran.length, offWithSeam, perFrame: { p50: round(percentile(ran, 0.5)), p99: round(percentile(ran, 0.99)) } };
}

/**
 * The seam time over the loads (the medians of the loads' p50 and p99; frames summed), or null when no load has the stat.
 * `perSeam` is one seam's: the stat is the frame's seams summed, and how many ran in a frame (seam 0, and seam 1 when the
 * core drew movers) no public stat says (both seams' core passes are `cascades/casters` in `passMs`, summed by name), so
 * the frame's figure is the upper bound for one seam (`bound: "upper"`), and half of it the lower.
 */
export function seamTimeOf(loads) {
  const have = loads.filter((l) => l !== null);
  if (!have.length) return null;
  const sum = (k) => have.reduce((a, l) => a + l[k], 0);
  const p50 = round(median(have.map((l) => l.perFrame.p50))), p99 = round(median(have.map((l) => l.perFrame.p99)));
  return { stat: SEAM_STAT, frames: sum("frames"), withSeam: sum("withSeam"), offWithSeam: sum("offWithSeam"), perFrame: { p50, p99 }, perSeam: { p50, p99, bound: "upper" } };
}

// --- The switches ----------------------------------------------------------------------------------------------------------

/**
 * What a seam result's two sides were, from the page's report (`flip`, `hold`; a report from before they existed flipped
 * `cascades` alone): `{ flip, hold, combined, off, on }`, `combined` when all three switches flip (the product's case: all on
 * against all off), `off` and `on` each side's switches in words.
 */
export function switchesOf(report) {
  const flip = report.flip ?? ["cascades"], hold = report.hold ?? [];
  const combined = RENDER_CORE_SWITCHES.every((s) => flip.includes(s));
  const aa = report.arms === "aa";
  const side = (on) => RENDER_CORE_SWITCHES.map((s) => `${s} ${hold.includes(s) || (flip.includes(s) && on)}`).join(", ");
  return { flip: [...flip], hold: [...hold], combined, off: side(false), on: aa ? `${side(false)} (an A/A run: both sides as off)` : side(true) };
}

/** The switches' part of a criterion's rule: what flipped, and what was held on both sides. */
function flipWords(sw) {
  if (sw.combined) return "the combined case: all three switches on - all off";
  const held = sw.hold.length ? `, ${sw.hold.join(" and ")} held on` : "";
  return `${sw.flip.join(" and ")} on - off${held}`;
}

// --- The result ------------------------------------------------------------------------------------------------------------

/**
 * The result file from the loads. `ctx` is lib.mjs `buildResult`'s; `runs`: one `{ report, file, idle, busy, picture }` each
 * (`picture`: `pictureOf`'s). Returns the check-1-shaped result (it fits schema.mjs but for `station`) with the `seam` section.
 */
export function buildSeamResult(ctx, runs) {
  // The check-1 part's `switches`: what the sides differed by (the flipped switches are the "core" arm's) and what was held.
  const switches = { lists: [...(runs[0].report.flip ?? ctx.options?.flip ?? ["cascades"])], hold: [...(runs[0].report.hold ?? ctx.options?.hold ?? [])], holdAtCreation: runs[0].report.cascadesAtCreation === true };
  const base = buildResult({ ...ctx, switches }, runs.map((r) => ({ ...r, report: toCoreShape(r.report) })));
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
    seamTime: seamTimeOfLoad(report),
    ...seamRow(report),
  }));
  const metrics = metricsOf(first);
  const pairedOverRuns = Object.fromEntries(metrics.map((m) => [m, spread(rows.map((r) => r.paired[m].p50))]));
  const sidesOverRuns = Object.fromEntries(["off", "on"].map((s) => [s, Object.fromEntries(metrics.map((m) => [m, { p50: round(median(rows.map((r) => r.sides[s][m].p50))), p99: round(median(rows.map((r) => r.sides[s][m].p99))) }]))]));
  const pictures = rows.map((r) => r.picture);
  const picture = pictures.every((p) => p.ok)
    ? { loads: pictures.length, onVsOff: { mae: round(median(pictures.map((p) => p.onVsOff.mae)), 4), share: round(median(pictures.map((p) => p.onVsOff.share)), 5) }, baseline: { mae: round(median(pictures.map((p) => p.baseline.mae)), 4), share: round(median(pictures.map((p) => p.baseline.share)), 5) }, baselineMax: { mae: Math.max(...pictures.map((p) => p.baseline.mae)), share: Math.max(...pictures.map((p) => p.baseline.share)) }, why: null }
    : { loads: pictures.length, onVsOff: null, baseline: null, baselineMax: null, why: pictures.find((p) => !p.ok).why };
  const noise = [];
  if (!first.settled) noise.push("the warm-up did not settle");
  const sw = switchesOf(first);
  const odd = runs.findIndex(({ report }) => JSON.stringify(switchesOf(report)) !== JSON.stringify(sw));
  if (odd > 0) throw new Error(`load ${odd} flipped or held other switches than load 0`);
  return {
    ...base,
    station: "seam",
    seam: {
      version: SEAM_RESULT_VERSION,
      // (Version 1 wrote these words as `sides`, which the per-side numbers below overwrote.)
      switches: { flip: sw.flip, hold: sw.hold, combined: sw.combined, off: `Graphics.renderCore: ${sw.off}`, on: `Graphics.renderCore: ${sw.on}` },
      placement: { path: first.path, framesPerPass: first.framesPerPair, pathFrames: first.pathFrames, note: "seamPlan.ts SEAM_WINDOW: path fractions 0.05 to 0.30, the boulevard and the wet street, camera moving" },
      thresholds: { cpuNoiseMs: CPU_NOISE_MS, gpuToleranceMs: GPU_TOLERANCE_MS, seamMaxMs: SEAM_MAX_MS, seamFailMs: SEAM_FAIL_MS, pictureReferenceShare: PICTURE_REFERENCE_SHARE, pictureLevels: PICTURE_LEVELS },
      shadowPasses: [...new Set(runs.flatMap((r) => r.report.shadowPasses))].sort(),
      statKeys: first.statKeys,
      coreStats: first.coreStats ?? [],
      missing: first.missing,
      warnings: noise,
      perRun: rows,
      sides: sidesOverRuns,
      paired: pairedOverRuns,
      seamTime: seamTimeOf(rows.map((r) => r.seamTime)),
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
  for (const key of ["switches", "sides", "paired", "picture", "missing", "thresholds", "placement"]) if (!s[key] || typeof s[key] !== "object") problems.push(`seam.${key} is missing`);
  if (s.seamTime === undefined) problems.push("seam.seamTime is missing (null when no load has coreSeamMs)");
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
  const sw = seam.switches ?? { flip: ["cascades"], hold: [], combined: false };
  const alone = !sw.combined && !sw.hold.length && sw.flip.length === 1 && sw.flip[0] === "cascades";
  const cpuRule = alone ? "renderer CPU lower (on - off, cpuMs p50)" : `renderer CPU lower, ${flipWords(sw)} (cpuMs p50)`;
  out.push(base("cpu", cpuRule, cpu, (v) => ({ pass: v <= -CPU_NOISE_MS, detail: `lower than the ±${CPU_NOISE_MS} ms noise floor needed${alone ? "; the model's estimate is -0.5 to -0.9" : ""}` }), "no renderer CPU number"));
  const shadowNames = seam.shadowPasses.length;
  const shadow = shadowNames ? pairedMedian(seam, "shadowPassMs") : null;
  out.push(base("passMsShadow", "passMs of the shadow pass no higher", shadow, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms (one timestamp step); passes: ${seam.shadowPasses.join(", ")}` }), shadowNames ? "no shadow pass time" : "no shadow pass in passMs (no GPU timestamps, or none matches shadow|cascade)"));
  const total = pairedMedian(seam, "passTotalMs");
  out.push(base("passMsTotal", "passMs in total no higher", total, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms` }), "no passMs (no GPU timestamps)"));
  const gpu = pairedMedian(seam, "gpuMs");
  out.push(base("gpu", "GPU time no higher (gpuMs p50)", gpu, (v) => ({ pass: v <= GPU_TOLERANCE_MS, detail: `no higher than +${GPU_TOLERANCE_MS} ms` }), "no GPU time (no timestamp queries)"));
  out.push(seamCriterion(seam, aa));
  const p = seam.picture;
  if (!p.onVsOff) out.push({ id: "picture", rule: "the picture within §10.2", verdict: NOT_YET, value: null, text: p.why ?? "no capture" });
  else {
    const largest = p.baselineMax ?? p.baseline; // older result files have the median only
    const within = withinBaseline(p.onVsOff, largest);
    const text = `on vs off (median over the loads): MAE ${p.onVsOff.mae.toFixed(3)} levels, ${(p.onVsOff.share * 100).toFixed(2)} % of pixels over ${PICTURE_LEVELS}; Babylon against itself (off vs off again): median MAE ${p.baseline.mae.toFixed(3)}, ${(p.baseline.share * 100).toFixed(2)} %, largest MAE ${largest.mae.toFixed(3)}, ${(largest.share * 100).toFixed(2)} % (the verdict used the largest; §10.2's reference ceiling ${PICTURE_REFERENCE_SHARE * 100} %)`;
    out.push(aa || !effect ? { id: "picture", rule: "the picture within §10.2", verdict: NOT_YET, value: p.onVsOff.mae, text: `${text}; ${aa ? "an A/A run" : "the switch has no visible effect yet"}` } : { id: "picture", rule: "the picture within §10.2 (MAE and share over 8 levels no higher than Babylon against itself, its largest over the loads)", verdict: within ? "PASS" : "FAIL", value: p.onVsOff.mae, text });
  }
  return out;
}

/**
 * The seam rule (architecture §8 P2): one seam at most `SEAM_MAX_MS` of CPU, from `seamTime` (ADR 0831's `coreSeamMs` on
 * the on side, over the frames that ran a seam). The figure is the frame's seams summed, the upper bound for one seam
 * (`seamTimeOf`): the verdict is taken on it, so a FAIL may be two seams within the limit each, and the line gives the
 * lower bound (half) beside it, with the design's fail rule (over `SEAM_FAIL_MS`: passes must move in groups).
 */
function seamCriterion(seam, aa) {
  const rule = `one seam at most ${SEAM_MAX_MS} ms of CPU (${SEAM_STAT}, on side p50 over the frames that ran a seam)`;
  const t = seam.seamTime;
  if (!t) return { id: "seam", rule, verdict: NOT_YET, value: null, text: seam.missing?.coreSeamMs ?? `no ${SEAM_STAT} column` };
  if (aa) return { id: "seam", rule, verdict: NOT_YET, value: null, text: "an A/A run, both sides off: no seam runs" };
  if (!t.withSeam || t.perSeam.p50 === null) return { id: "seam", rule, verdict: NOT_YET, value: null, text: `no frame on the on side ran a seam (${t.frames} sampled): the core never drew the cascades (not ready, or the fallback rule chose Babylon every frame)` };
  const v = t.perSeam.p50, ms = (x) => x.toFixed(3);
  const fail = v / 2 > SEAM_FAIL_MS ? `; over the fail rule even if two seams ran: passes must move in groups` : v > SEAM_FAIL_MS ? `; over the fail rule if one seam ran in those frames` : "";
  const off = t.offWithSeam ? `; ${t.offWithSeam} frame(s) on the off side read above 0, which should not happen` : "";
  const text =
    `per frame with a seam p50 ${ms(v)} ms, p99 ${ms(t.perFrame.p99)} ms (${t.withSeam} of ${t.frames} frames on the on side ran one); ` +
    `per seam this is an upper bound, the frame's seams summed (how many ran in a frame, one or two, is not public), so one seam is between ${ms(v / 2)} and ${ms(v)} ms; ` +
    `pass at most ${SEAM_MAX_MS} ms; the design's fail rule: over ${SEAM_FAIL_MS} ms a seam, passes must move in groups${fail}${off}`;
  return { id: "seam", rule, verdict: v <= SEAM_MAX_MS ? "PASS" : "FAIL", value: v, text };
}

/** The criteria as terminal lines, with the check's header and the A/A note. */
export function criteriaLines(result) {
  const sw = result.seam.switches ?? { flip: ["cascades"], hold: [] };
  const lines = [`check 2, the seam: ${result.label}, ${result.runs} load(s), arms ${result.armsMode}, tier ${result.tier}${result.fixed.shadows ? `, shadows=${result.fixed.shadows}` : ""}; flip ${sw.combined ? "all" : sw.flip.join(",")}${sw.hold.length ? `, held on both sides ${sw.hold.join(",")}` : ""}`];
  for (const c of criteria(result)) lines.push(`  ${c.verdict.toUpperCase().padEnd(18)} ${c.rule}: ${c.text}`);
  const s = result.seam;
  const ex = s.perRun.map((r) => `${r.excluded.off}/${r.excluded.on}`).join(" ");
  lines.push(`  frames per side per load: ${s.perRun.map((r) => `${r.frames.off}/${r.frames.on}`).join(" ")}; excluded for a shader or pipeline made (off/on): ${ex}; warm-up settled: ${s.perRun.map((r) => (r.settled ? "yes" : "NO")).join(" ")}`);
  const kinds = s.missing.casterKinds;
  if (kinds) lines.push(`  caster kinds each side drew: not readable. ${kinds}. Draw calls p50 off/on: ${s.sides.off.drawCalls?.p50}/${s.sides.on.drawCalls?.p50}; triangles p50 off/on: ${s.sides.off.triangles?.p50}/${s.sides.on.triangles?.p50}.`);
  return lines;
}
