// The timing station's statistics (task F9): from each launch's raw per-frame columns to per-arm medians and p95, the
// paired-block differences with confidence intervals, and the slot bias that bounds what a run can claim. Pure functions
// over plain values; stats.test.mjs drives them. Percentiles, medians and the rest are the proof's (render-core-proof/
// stats.mjs: nearest-rank percentiles, as the bench takes them).
//
// THE PAIRING (option A, in-page). A paired unit is two adjacent blocks of one pass, one a slot (schedule.mjs). A unit's
// difference of a column is the p50 of its slot-1 frames minus the p50 of its slot-0 frames; a launch's difference is
// the median of its units' differences, with a distribution-free 95 % interval (binomial order statistics). Across
// launches: in an `ab` launch the core frame is slot 1, so slot 1 − slot 0 is core − Babylon plus the slot bias β; in a
// `ba` launch it is −(core − Babylon) plus β; in an `aa` launch (Babylon in both slots) it is β alone. So, with s the
// launches' slot readings,
//   core − Babylon  = (mean s of ab − mean s of ba) / 2: β cancels, and stays out of the interval (Welch's, over the two
//                     groups of launches; with fewer than two of either, Student's t over the launches' core − Babylon)
//   β from A/B      = (mean s of ab + mean s of ba) / 2, with Welch's interval: the core's slot bias, as near as one page
//                     can read it (the core frame cannot be in both slots of a page)
//   β from A/A      = the mean slot difference of the aa launches, with its t interval (one launch: its own interval)
// and the A/A floor is |β_AA| + its interval's half-width: a core − Babylon difference whose interval excludes 0 is
// claimed only when its size is above that floor ("resolved"); inside it, it is "within the slot bias".
//
// THE LOADS (option C, the fallback: one renderer a page). A launch's reading of a column is its p50; core − Babylon is
// the difference of the arms' mean launch readings with Welch's interval; the A/A floor is the split-half difference
// of each arm's launches (odd against even, which ran interleaved) plus its half-width, the larger of the two arms'.
import { mean, median, percentile, round, sortedFinite, stdev } from "../render-core-proof/stats.mjs";

export { median, percentile, round } from "../render-core-proof/stats.mjs";

/** The columns the report leads with, in order (Graphics.frameStats names, then the page's own). */
export const MAIN_COLUMNS = Object.freeze(["frameMs", "pageMs", "stepMs", "cpuMs", "gpuMs", "syncMs", "prepareMs", "passesMs", "submitMs", "drawListsMs", "drawCalls", "triangles", "scale"]);
/** A per-pass GPU time column is named `pass:<the pass's name in Graphics.frameStats.passMs>`. */
export const PASS_PREFIX = "pass:";

/** Two-sided 95 % Student's t quantiles by degrees of freedom (1–30); 1.96 beyond. */
const T975 = [NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];

/** The two-sided 95 % t quantile for `df` degrees of freedom (a fractional df rounds down, the wider interval). */
export function t975(df) {
  if (!(df >= 1)) return null;
  const d = Math.floor(df);
  return d < T975.length ? T975[d] : 1.96;
}

/** The mean of the finite `values` with its 95 % t interval: `{ n, estimate, lo, hi, half }` (nulls for fewer than two). */
export function meanCI(values) {
  const s = sortedFinite(values);
  const m = mean(s);
  if (s.length < 2) return { n: s.length, estimate: round(m), lo: null, hi: null, half: null };
  const half = (t975(s.length - 1) * stdev(s)) / Math.sqrt(s.length);
  return { n: s.length, estimate: round(m), lo: round(m - half), hi: round(m + half), half: round(half) };
}

/** P(X ≤ k) for X ~ Binomial(n, 1/2). */
function binomialCdfHalf(k, n) {
  let term = 0.5 ** n, sum = 0;
  for (let i = 0; i <= k; i++) {
    sum += term;
    term = (term * (n - i)) / (i + 1);
  }
  return sum;
}

/**
 * The median of the finite `values` with its distribution-free 95 % interval (the order statistics a sign test puts
 * around it): `{ n, estimate, lo, hi, half }`; no interval for fewer than 6 values (none reaches 95 % coverage).
 */
export function medianCI(values) {
  const s = sortedFinite(values);
  const m = median(s);
  const n = s.length;
  let k = -1;
  // The largest k with P(X ≤ k - 1) ≤ 2.5 %: the interval is [x(k), x(n - k + 1)] (1-based).
  for (let j = 1; j <= n >> 1; j++) if (binomialCdfHalf(j - 1, n) <= 0.025) k = j;
  if (k < 1) return { n, estimate: round(m), lo: null, hi: null, half: null };
  const lo = s[k - 1], hi = s[n - k];
  return { n, estimate: round(m), lo: round(lo), hi: round(hi), half: round(Math.max(m - lo, hi - m)) };
}

/**
 * `(mean(a) + sign · mean(b)) · scale` with Welch's 95 % interval (the same standard error for a sum or a difference
 * of two independent means, scaled): `{ n: [n1, n2], estimate, lo, hi, half }`; no interval unless each side has two.
 */
function welchCombination(a, b, sign, scale) {
  const x = sortedFinite(a), y = sortedFinite(b);
  const est = x.length && y.length ? (mean(x) + sign * mean(y)) * scale : null;
  if (x.length < 2 || y.length < 2) return { n: [x.length, y.length], estimate: round(est), lo: null, hi: null, half: null };
  const va = stdev(x) ** 2 / x.length, vb = stdev(y) ** 2 / y.length;
  const se = Math.sqrt(va + vb);
  const df = se > 0 ? (va + vb) ** 2 / (va ** 2 / (x.length - 1) + vb ** 2 / (y.length - 1)) : x.length + y.length - 2;
  const half = t975(df) * se * scale;
  return { n: [x.length, y.length], estimate: round(est), lo: round(est - half), hi: round(est + half), half: round(half) };
}

/** The difference of two means with Welch's 95 % interval: `{ n: [n1, n2], estimate, lo, hi, half }` (a − b). */
export function welchCI(a, b) {
  return welchCombination(a, b, -1, 1);
}

/** Half the difference of two means, (a − b) / 2, with Welch's interval: core − Babylon from ab's and ba's slot readings. */
export function halfDifferenceCI(a, b) {
  return welchCombination(a, b, -1, 0.5);
}

/** Half the sum of two means, (a + b) / 2, with Welch's interval: the slot bias from ab's and ba's slot readings. */
export function halfSumCI(a, b) {
  return welchCombination(a, b, 1, 0.5);
}

// --- One launch ----------------------------------------------------------------------------------------------------------

/** A slot's values of `column` (a frameStats or page column, or `pass:<name>`), as recorded (nulls kept, in frame order). */
export function columnOf(slot, column) {
  if (column.startsWith(PASS_PREFIX)) return slot.passMs?.[column.slice(PASS_PREFIX.length)] ?? [];
  return slot.columns?.[column] ?? [];
}

/** Every column a launch recorded, the main ones first, then the passes by name. */
export function columnsOf(launches) {
  const own = new Set(), passes = new Set();
  for (const l of launches) {
    for (const s of l.slots) {
      for (const c of Object.keys(s.columns ?? {})) own.add(c);
      for (const p of Object.keys(s.passMs ?? {})) passes.add(p);
    }
  }
  return [...MAIN_COLUMNS.filter((c) => own.has(c)), ...[...own].filter((c) => !MAIN_COLUMNS.includes(c)).sort(), ...[...passes].sort().map((p) => PASS_PREFIX + p)];
}

/** A slot's p50 and p95 of `column` over its sampled frames: `{ n, p50, p95 }`. */
export function slotSummary(slot, column) {
  const v = sortedFinite(columnOf(slot, column));
  return { n: v.length, p50: round(percentile(v, 0.5)), p95: round(percentile(v, 0.95)) };
}

/** The units' differences of `column` (slot 1 − slot 0, each the unit's p50 on a side), ascending by unit; a unit with no finite value on a side is left out. */
export function unitDifferences(launch, column) {
  const byUnit = (slot) => {
    const out = new Map();
    const col = columnOf(slot, column);
    for (let i = 0; i < col.length; i++) {
      const v = col[i];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const u = slot.unit[i];
      if (!out.has(u)) out.set(u, []);
      out.get(u).push(v);
    }
    return out;
  };
  const [s0, s1] = launch.slots;
  if (!s1) return [];
  const a = byUnit(s0), b = byUnit(s1);
  const diffs = [];
  for (const u of [...a.keys()].sort((x, y) => x - y)) if (b.has(u)) diffs.push(percentile(b.get(u), 0.5) - percentile(a.get(u), 0.5));
  return diffs;
}

/** A launch's slot difference of `column`: the median of its units' differences (slot 1 − slot 0) with its interval. */
export function launchDifference(launch, column) {
  return medianCI(unitDifferences(launch, column));
}

// --- Option A: the launches together ---------------------------------------------------------------------------------------

/** +1 when slot 1 − slot 0 reads core − Babylon (`ab`), −1 when it reads Babylon − core (`ba`), 0 for `aa`. */
export function coreSign(mode) {
  return mode === "ab" ? 1 : mode === "ba" ? -1 : 0;
}

/**
 * What a difference may claim against the A/A floor: "resolved" (its interval excludes 0 and its size is above the
 * floor), "within the slot bias" (its interval excludes 0, its size is not above the floor), "not resolved" (its
 * interval holds 0, or there is none). With no floor (no A/A launch) a difference is at most "resolved, no A/A floor".
 */
export function claimOf(diff, floor) {
  if (diff.estimate === null) return "not measured";
  if (diff.lo === null || diff.hi === null) return "not resolved (no interval)";
  if (diff.lo <= 0 && diff.hi >= 0) return "not resolved (the interval holds 0)";
  if (floor === null) return "resolved, no A/A floor";
  return Math.abs(diff.estimate) > floor ? "resolved" : "within the slot bias";
}

/** The A/A floor from a slot-bias reading: |β| plus its interval's half-width (null without an interval). */
export function floorOf(bias) {
  if (bias.estimate === null || bias.half === null) return null;
  return round(Math.abs(bias.estimate) + bias.half);
}

/** One column over a run's launches (option A): arms, core − Babylon, the slot biases, the floor and the claim. */
export function analyseColumn(launches, column) {
  const ab = launches.filter((l) => l.mode === "ab" || l.mode === "ba");
  const aa = launches.filter((l) => l.mode === "aa");
  const perLaunch = launches.map((l) => ({ index: l.index, mode: l.mode, slots: l.slots.map((s) => ({ arm: s.arm, ...slotSummary(s, column) })), slotDiff: launchDifference(l, column) }));
  const reading = (l) => perLaunch.find((p) => p.index === l.index);
  // The arms' medians and p95 over the A/B launches (each launch's slot of that arm), Babylon's in A/A beside them.
  const armOf = (arm, from) => {
    const sums = from.flatMap((l) => reading(l).slots.filter((s) => s.arm === arm));
    return { readings: sums.length, p50: round(median(sums.map((s) => s.p50))), p95: round(median(sums.map((s) => s.p95))), frames: sums.reduce((n, s) => n + s.n, 0) };
  };
  const slotOf = (mode) => ab.filter((l) => l.mode === mode).map((l) => reading(l).slotDiff.estimate).filter((v) => v !== null);
  const sAb = slotOf("ab"), sBa = slotOf("ba");
  const coreReadings = ab.map((l) => coreSign(l.mode) * (reading(l).slotDiff.estimate ?? NaN)).filter(Number.isFinite);
  let coreMinusBabylon;
  if (sAb.length >= 2 && sBa.length >= 2) {
    const h = halfDifferenceCI(sAb, sBa);
    coreMinusBabylon = { n: sAb.length + sBa.length, estimate: h.estimate, lo: h.lo, hi: h.hi, half: h.half, basis: "(ab − ba) / 2 over the launches' slot readings (Welch): the slot bias removed" };
  } else if (coreReadings.length >= 2) coreMinusBabylon = { ...meanCI(coreReadings), basis: "across A/B launches (t); too few of ab or ba to remove the slot bias from the interval" };
  else if (ab.length === 1) {
    const d = reading(ab[0]).slotDiff, s = coreSign(ab[0].mode);
    const flip = (v) => (v === null ? null : round(s * v));
    coreMinusBabylon = { n: d.n, estimate: flip(d.estimate), lo: s > 0 ? d.lo : flip(d.hi), hi: s > 0 ? d.hi : flip(d.lo), half: d.half, basis: "within one launch (units, sign test): the slot bias is not cancelled" };
  } else coreMinusBabylon = { n: 0, estimate: null, lo: null, hi: null, half: null, basis: "no A/B launch" };
  const slotBiasAB = { ...halfSumCI(sAb, sBa), basis: "(ab + ba) / 2 over the launches' slot readings (Welch)" };
  const sAa = aa.map((l) => reading(l).slotDiff.estimate).filter((v) => v !== null);
  let slotBiasAA;
  if (sAa.length >= 2) slotBiasAA = { ...meanCI(sAa), basis: "across A/A launches (t)" };
  else if (aa.length === 1) slotBiasAA = { ...reading(aa[0]).slotDiff, basis: "within one A/A launch (units, sign test)" };
  else slotBiasAA = { n: 0, estimate: null, lo: null, hi: null, half: null, basis: "no A/A launch" };
  const floor = floorOf(slotBiasAA);
  return {
    column,
    arms: { babylon: armOf("babylon", ab), core: armOf("core", ab), babylonAA: armOf("babylon", aa) },
    coreMinusBabylon,
    balanced: sAb.length === sBa.length,
    slotBiasAB,
    slotBiasAA,
    floor,
    claim: claimOf(coreMinusBabylon, floor),
    perLaunch,
  };
}

// --- Option C: one renderer a page -------------------------------------------------------------------------------------

/** One column over a run of single-World launches (option C): arms, core − Babylon (Welch), the split-half A/A floor. */
export function analyseLoadsColumn(launches, column) {
  const perLaunch = launches.map((l) => ({ index: l.index, mode: l.mode, ...slotSummary(l.slots[0], column) }));
  const of = (arm) => perLaunch.filter((p) => p.mode === arm);
  const arm = (a) => {
    const r = of(a);
    return { launches: r.length, p50: round(median(r.map((p) => p.p50))), p95: round(median(r.map((p) => p.p95))), frames: r.reduce((n, p) => n + p.n, 0), launchSd: round(stdev(r.map((p) => p.p50))) };
  };
  const half = (a) => {
    const r = of(a).map((p) => p.p50);
    return welchCI(r.filter((_, i) => i % 2 === 0), r.filter((_, i) => i % 2 === 1));
  };
  const coreMinusBabylon = { ...welchCI(of("core").map((p) => p.p50), of("babylon").map((p) => p.p50)), basis: "launch p50s, Welch" };
  const aaBabylon = half("babylon"), aaCore = half("core");
  const floors = [floorOf(aaBabylon), floorOf(aaCore)].filter((f) => f !== null);
  const floor = floors.length ? Math.max(...floors) : null;
  return { column, arms: { babylon: arm("babylon"), core: arm("core") }, coreMinusBabylon, splitHalf: { babylon: aaBabylon, core: aaCore }, floor, claim: claimOf(coreMinusBabylon, floor), perLaunch };
}
