// The proof's report, as Markdown, from the result files (schema.mjs). A STUB: the signatures and what each must do are
// below; leaf P6-L1 fills the bodies from schema.mjs's description and the doc comments here, and un-skips the cases of
// report.test.mjs. Nothing else in this folder calls it.
//
// The pass rules (docs/plans/2026-12-render-core-proof.md, milestone PM2 and §1):
//   check 1a  renderer CPU lower by at least 1.0 ms: the paired difference `core - ts` of `cpuMs` p50 (`paired.cpuMsP50`)
//             is -1.0 or lower. PASS/FAIL is on its `median` over the runs; the table also prints `min`, `max` and `sd`
//             so a reader sees the worst run (a stricter reading is shown, not applied).
//   check 1b  the moved code at least 1.8 times faster than TypeScript's: `arms.ts.drawListsMs.mean / arms.core.drawListsMs.mean`
//             is 1.8 or more, in the SIMD result AND in the scalar one (two results, `coreBuild`: "simd" and "scalar").
//   noise     an A/A result (`armsMode: "aa"`) has no pass rule: its table shows the paired difference as the harness's
//             noise floor, labelled so, and says whether the A/A median is within 0.1 ms of zero.
//
// `results` below is a list of parsed result files (RESULT_SCHEMA objects), in any order; the report groups them by
// `armsMode`, `coreBuild`, `tier`, `fixed.shadows` and `size`.
//
// STAGE (B) (B14): `formatStageReport` reads a stage run (`readStageRun`: run.mjs `--stage b`'s `rows.json` and its rows'
// result files) and reports every row in `api-and-models.md` §11.4's words. As a command:
//   node tools/render-core-proof/report.mjs <stage run folder>      writes <folder>/report.md and prints it
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainModule } from "../isMainModule.mjs";
import { CASCADES_SWITCH, EXPECTED, PROOF_SEAM_MS, rowExpectation } from "./rows.mjs";

/** The checks a report has a table for, in order. */
export const CHECKS = [
  { id: "1a", title: "Renderer CPU (check 1)", rule: "paired difference of cpuMs p50 (core - ts) is -1.0 ms or lower", threshold: -1.0 },
  { id: "1b", title: "The moved code (check 1)", rule: "drawListsMs mean, ts over core, is 1.8 or more, scalar and SIMD", threshold: 1.8 },
  { id: "aa", title: "A/A run (the noise floor)", rule: "none: shows the harness's noise", threshold: null },
];

/**
 * The whole report: a heading with the machine, browser, commit and whether the page was cross-origin isolated (from the
 * first result; a note when results disagree), one `formatCheckTable` section per check that has a result, then the
 * nulls: every field a result left null with its reason (`nulls`), listed once. Markdown, ending in a newline.
 *
 * @param {object[]} results parsed result files (schema.mjs RESULT_SCHEMA)
 * @returns {string}
 */
export function formatReport(results) {
  if (!results.length) throw new Error("formatReport: no result to report");
  const sections = [reportHeading(results)];
  for (const check of CHECKS) {
    const read = readsOf(check, results);
    if (read.length) sections.push(formatCheckTable(check, read));
  }
  const unread = results.filter((r) => !CHECKS.some((c) => readsOf(c, [r]).length));
  if (unread.length) sections.push(`Read by no check (arms ${[...new Set(unread.map((r) => r.armsMode))].join(", ")}): ${unread.map((r) => r.label).join(", ")}.`);
  sections.push(nullsSection(results));
  return `${sections.join("\n\n")}\n`;
}

/**
 * One check's table: a row per (result, arm) with the arms (`ts`, `core`), `cpuMs` p50 and p99, `drawListsMs` p50 and
 * mean, GPU p50 and draw calls (medians over the runs: `arms.<arm>`), then a row for the paired difference with its
 * spread over the runs (`paired.*`: median, min, max, sd), the check's rule, and PASS or FAIL (`verdict`). Numbers to two
 * decimals, null as "n/a". Names the `armsMode` when it is not "ab", and `coreBuild`.
 *
 * @param {{ id: string, title: string, rule: string, threshold: number | null }} check one of CHECKS
 * @param {object[]} results the results the check reads (check 1b: the simd and scalar ones)
 * @returns {string} a Markdown section (a `###` heading and a table)
 */
export function formatCheckTable(check, results) {
  const read = readsOf(check, results);
  if (!read.length) throw new Error(`formatCheckTable: no result for check ${check.id}`);
  const paired = check.id === "1b" ? { key: "drawListsMsMean", label: "drawLists mean (ms)" } : { key: "cpuMsP50", label: "cpu p50 (ms)" };
  const armRows = [];
  const pairedRows = [];
  for (const r of read) {
    const build = r.armsMode === "ab" ? r.coreBuild : `${r.coreBuild}, arms ${r.armsMode}`;
    for (const arm of ["ts", "core"]) {
      const a = r.arms[arm];
      armRows.push(`| ${r.label} | ${build} | ${arm} | ${r.perRun.length} | ${fmt(a.cpuMs.p50)} | ${fmt(a.cpuMs.p99)} | ${fmt(a.drawListsMs.p50)} | ${fmt(a.drawListsMs.mean)} | ${fmt(a.gpuMs?.p50)} | ${fmt(a.drawCalls.p50)} |`);
    }
    const e = r.paired[paired.key];
    pairedRows.push(`| ${r.label} | ${build} | ${fmt(e.median)} | ${fmt(e.min)} | ${fmt(e.max)} | ${fmt(e.sd)} |`);
  }
  const v = verdict(check, read);
  const blocks = [`### ${check.title}`];
  if (check.id === "aa") blocks.push("The harness's noise floor: this run has no pass rule.");
  blocks.push(
    ["| Result | Build | Arm | Runs | cpu p50 (ms) | cpu p99 (ms) | drawLists p50 (ms) | drawLists mean (ms) | GPU p50 (ms) | draw calls p50 |", "|---|---|---|---|---|---|---|---|---|---|", ...armRows].join("\n"),
    [`Paired difference core - ts, ${paired.label}, over the runs:`, "", "| Result | Build | median | min | max | sd |", "|---|---|---|---|---|---|", ...pairedRows].join("\n"),
    `**Rule:** ${check.rule}.`,
    `**Verdict: ${v.verdict}.** ${v.why}`,
  );
  return blocks.join("\n\n");
}

/**
 * PASS or FAIL for a check from its results, by the rules at the top of this file: `{ verdict: "PASS" | "FAIL" | "n/a",
 * value, threshold, why }`. "n/a" when a result the check needs is missing (1b without a scalar result) or the check has
 * no rule (aa). `value` is the number compared (the median paired difference, or the speed-up).
 *
 * @param {{ id: string }} check one of CHECKS
 * @param {object[]} results
 * @returns {{ verdict: "PASS" | "FAIL" | "n/a", value: number | null, threshold: number | null, why: string }}
 */
export function verdict(check, results) {
  const read = readsOf(check, results);
  const na = (threshold, why) => ({ verdict: "n/a", value: null, threshold, why });
  if (check.id === "1a") {
    if (!read.length) return na(check.threshold, "no A/B result");
    const medians = read.map((r) => r.paired.cpuMsP50.median);
    if (medians.some(isMissing)) return na(check.threshold, "an A/B result has no median paired cpu difference");
    const value = Math.max(...medians);
    const of = read.length > 1 ? ` (the highest of ${read.length} results)` : "";
    return { verdict: value <= check.threshold ? "PASS" : "FAIL", value, threshold: check.threshold, why: `median core - ts, cpu p50 over the runs is ${fixed(value)} ms${of}; PASS at ${check.threshold.toFixed(1)} ms or lower.` };
  }
  if (check.id === "1b") {
    const speedup = (r) => {
      const t = r.arms.ts.drawListsMs.mean, c = r.arms.core.drawListsMs.mean;
      return isMissing(t) || isMissing(c) || c <= 0 ? null : t / c;
    };
    const per = {};
    for (const build of ["simd", "scalar"]) {
      const mine = read.filter((r) => r.coreBuild === build);
      if (!mine.length) return na(check.threshold, `no ${build} A/B result`);
      const ratios = mine.map(speedup);
      if (ratios.some(isMissing)) return na(check.threshold, `a ${build} result has no drawLists mean for an arm`);
      per[build] = Math.min(...ratios);
    }
    const value = Math.min(per.simd, per.scalar);
    return { verdict: value >= check.threshold ? "PASS" : "FAIL", value, threshold: check.threshold, why: `drawLists mean, ts over core: simd ${fixed(per.simd)}, scalar ${fixed(per.scalar)}; each must be ${check.threshold.toFixed(1)} or more.` };
  }
  if (check.id === "aa") {
    if (!read.length) return na(null, "no A/A result");
    const medians = read.map((r) => r.paired.cpuMsP50.median);
    if (medians.some(isMissing)) return na(null, "an A/A result has no median paired cpu difference");
    const value = medians.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
    const near = Math.abs(value) <= 0.1 ? "within" : "outside";
    return { verdict: "n/a", value, threshold: null, why: `no rule. The noise floor (median core - ts, cpu p50) is ${fixed(value)} ms, ${near} 0.1 ms of zero.` };
  }
  throw new Error(`verdict: unknown check "${check.id}"`);
}

// --- Stage (b)'s report (B14) ------------------------------------------------------------------------------------------------
//
// In `api-and-models.md` §11.4's words: B14's acceptance is the stage gate, **no row slower** in `architecture.md` §11's
// three measures (renderer CPU p50; GPU p50 no higher than +0.1 ms on a row whose GPU p50 is within 1 ms of the page thread's
// busy time or above it; the median drawn scale no lower on a dynamic-resolution row), and, as §11's (b) row adds, GPU time no
// higher (+0.1 ms) on every row, because (b) adds no hand-over; `coreSeamMs` no higher than the proof's on rows that draw the
// proof's cascades and 0 elsewhere; the picture rule on every view; and §11.1's per-row CPU table filled with what was measured
// beside what was expected. A row that is slower on any of them ships switched off on that row (ADR 0832 item 3).

/** GPU time may rise by at most this much on a row (ms; §11.4, every row in (b)). */
export const GPU_ALLOWANCE_MS = 0.1;
/** A row is GPU-limited when its GPU p50 is within this much of the page thread's busy time, or above it (ms; §11.4). */
const GPU_LIMITED_MARGIN_MS = 1;

/**
 * A stage run as report.mjs reads it: `<dir>/rows.json` (schema.mjs STAGE_INDEX_SCHEMA) and each row's result files.
 * Returns `{ index, results: { [rowId]: { ab, aa } } }` (a result null where the row has none or it cannot be read).
 */
export function readStageRun(dir) {
  const index = JSON.parse(readFileSync(join(dir, "rows.json"), "utf8"));
  const results = {};
  const read = (file) => {
    if (!file) return null;
    try {
      return JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      return null;
    }
  };
  for (const row of index.rows) results[row.id] = { ab: read(row.ab), aa: read(row.aa) };
  return { index, results };
}

/**
 * One row's measures and its mark: `{ label: "on" | "off (slower)" | "not measured", why, measures }`, never blank. `measures`
 * is each of §11.4's measures as `{ name, verdict: "pass" | "fail" | "not measured" | "shown", text }`.
 *
 * @param {object} row the index's row (`status`, `why`, `hold`, `id`)
 * @param {object | null} ab its A/B result (schema.mjs, version 5)
 * @param {object | null} aa its control (A/A) result
 */
export function rowVerdict(row, ab, aa) {
  if (row.status !== "measured" || !ab) {
    const why = row.status === "pending" ? "the run stopped before this row" : (row.why ?? "no A/B result was written");
    return { label: "not measured", why, measures: [] };
  }
  const measures = [];
  const floor = aa?.paired?.cpuMsP50?.median ?? null;
  const cpu = ab.paired.cpuMsP50.median;
  if (isMissing(cpu)) measures.push({ name: "renderer CPU", verdict: "not measured", text: "no paired CPU difference" });
  else {
    const noise = !isMissing(floor) && Math.abs(cpu) <= Math.abs(floor) ? `, within the control's noise floor (${fixed(floor)})` : "";
    measures.push({ name: "renderer CPU", verdict: cpu < 0 ? "pass" : "fail", text: `core − ts ${signed(cpu)} ms${noise}` });
  }
  const gpu = ab.paired.gpuMsP50?.median ?? null;
  if (isMissing(gpu)) measures.push({ name: "GPU time", verdict: "not measured", text: "no GPU time (no timestamp queries)" });
  else measures.push({ name: "GPU time", verdict: gpu <= GPU_ALLOWANCE_MS ? "pass" : "fail", text: `core − ts ${signed(gpu)} ms (at most +${GPU_ALLOWANCE_MS})` });
  const scale = ab.paired.scaleP50?.median ?? null;
  if (isMissing(scale)) measures.push({ name: "drawn scale", verdict: "not measured", text: "no drawn scale column" });
  else measures.push({ name: "drawn scale", verdict: scale >= 0 ? "pass" : "fail", text: `core − ts ${signed(scale, 4)}` });
  measures.push(seamMeasure(row, ab));
  const picture = ab.picture?.verdict ?? null;
  if (picture === "PASS") measures.push({ name: "picture", verdict: "pass", text: "every view as the TypeScript path's" });
  else if (picture === "FAIL") measures.push({ name: "picture", verdict: "fail", text: "a view differs more than the TypeScript path from itself" });
  else measures.push({ name: "picture", verdict: "not measured", text: picture ? "a capture was lost" : "no captures were taken" });
  const failed = measures.filter((m) => m.verdict === "fail");
  const unknown = measures.filter((m) => m.verdict === "not measured");
  if (failed.length) return { label: "off (slower)", why: failed.map((m) => `${m.name}: ${m.text}`).join("; "), measures };
  if (unknown.length) return { label: "not measured", why: unknown.map((m) => `${m.name}: ${m.text}`).join("; "), measures };
  return { label: "on", why: measures.map((m) => `${m.name} ${m.text}`).join("; "), measures };
}

/** The seam's measure: on a row holding the cascades, the core arm's `coreSeamMs` p50 against the proof's; elsewhere 0 on both arms. */
function seamMeasure(row, ab) {
  const ts = ab.arms.ts.coreSeamMs?.p50 ?? null, core = ab.arms.core.coreSeamMs?.p50 ?? null;
  if (isMissing(ts) || isMissing(core)) return { name: "coreSeamMs", verdict: "not measured", text: "no coreSeamMs column" };
  if (!row.hold.includes(CASCADES_SWITCH)) {
    const zero = ts === 0 && core === 0;
    return { name: "coreSeamMs", verdict: zero ? "pass" : "fail", text: `ts ${fixed(ts)} / core ${fixed(core)} ms (0 on a row without the cascades)` };
  }
  const proof = PROOF_SEAM_MS[row.id] ?? null;
  if (!proof) return { name: "coreSeamMs", verdict: "shown", text: `core ${fixed(core)} ms (the proof measured no seam on this row: shown, not judged)` };
  return { name: "coreSeamMs", verdict: core <= proof.p50 ? "pass" : "fail", text: `core ${fixed(core)} ms against the proof's ${fixed(proof.p50)}` };
}

/** A row's CPU line of §11.1's table: expected beside measured. */
function cpuRow(row, ab, aa, mark) {
  const e = EXPECTED[row.id] ?? null;
  const x = rowExpectation(row.id, row.hold);
  const name = `${SAMPLE_NAMES[row.sample] ?? row.sample}, ${row.tier}`;
  const none = "none in §11.1";
  const figure = (f) => (f ? `${f.value.toFixed(1)}${f.low !== null ? ` (${f.low.toFixed(1)}–${f.high.toFixed(1)})` : ""} ${f.basis}` : none);
  const expDelta = x.delta ? `${signed(x.delta.value)}${x.delta.low !== null ? ` (${signed(x.delta.high)} to ${signed(x.delta.low)})` : ""} vs ${x.baseLabel}` : "none (first measurement)";
  const p = ab?.paired?.cpuMsP50 ?? null;
  const measured = ab && !isMissing(p?.median) ? `${signed(p.median)} (runs ${signed(p.min)} to ${signed(p.max)}, ${p.n})` : `not measured`;
  const floor = aa && !isMissing(aa.paired?.cpuMsP50?.median) ? signed(aa.paired.cpuMsP50.median) : "no control";
  const carried = x.base !== null && ab && !isMissing(p?.median) ? x.base + p.median : null;
  const asMeasured = carried === null ? (x.base === null ? "no base in §11.1" : "not measured") : carried.toFixed(1);
  const gate = x.gate === null ? (e ? "no band in §11.1" : "none") : carried === null ? `≤ ${x.gate.toFixed(1)}, not measured` : `≤ ${x.gate.toFixed(1)}: ${carried <= x.gate ? "met" : "not met"}`;
  return `| ${name} | ${e ? e.today.toFixed(1) : none} | ${figure(e?.proof ?? null)} | ${figure(e?.b ?? null)} | ${expDelta} | ${measured} | ${floor} | ${asMeasured} | ${gate} | **${mark.label}** |`;
}

/** A row's line of the other measures. */
function measuresRow(row, ab, mark) {
  const name = `${SAMPLE_NAMES[row.sample] ?? row.sample}, ${row.tier}`;
  if (!ab) return `| ${name} | not measured | not measured | not measured | not measured | not measured | not measured | ${mark.why} |`;
  const by = Object.fromEntries(mark.measures.map((m) => [m.name, m]));
  const cell = (m) => (m ? `${m.text} (${m.verdict})` : "not measured");
  const busy = median(ab.perRun.map((r) => r.threadBusy?.msPerFrame ?? null));
  const tsGpu = ab.arms.ts.gpuMs?.p50 ?? null;
  const limited = isMissing(busy) || isMissing(tsGpu) ? "not known (no busy time or GPU time)" : tsGpu >= busy - GPU_LIMITED_MARGIN_MS ? `yes (GPU ${fixed(tsGpu)}, busy ${fixed(busy)})` : `no (GPU ${fixed(tsGpu)}, busy ${fixed(busy)})`;
  const lists = `${fmt(ab.arms.ts.drawListsMs.p50)} / ${fmt(ab.arms.core.drawListsMs.p50)}`;
  return `| ${name} | ${cell(by["GPU time"])} | ${limited} | ${cell(by["drawn scale"])} | ${cell(by.coreSeamMs)} | ${cell(by.picture)} | ${lists} | ${mark.label === "on" ? "every measure passes" : mark.why} |`;
}

/** The samples' names in the report, as §11.1 writes them. */
const SAMPLE_NAMES = { nightcity: "Night City", techdemo: "Tech demo" };

/**
 * Stage (b)'s whole report (B14), Markdown: the heading (machine, browser, commit, what the arms differed by, the loads), the
 * rule in §11.4's words, §11.1's per-row CPU table with what was measured beside what was expected, the other measures by
 * row, and why each row that is not "on" is not. Every row of the index has a line in each table and a mark: "on",
 * "off (slower)" or "not measured", never blank.
 *
 * @param {{ index: object, results: Record<string, { ab: object | null, aa: object | null }> }} run readStageRun's
 * @returns {string}
 */
export function formatStageReport({ index, results }) {
  const all = index.rows.map((row) => ({ row, ...(results[row.id] ?? { ab: null, aa: null }) }));
  const marks = all.map(({ row, ab, aa }) => rowVerdict(row, ab, aa));
  const first = all.find((r) => r.ab)?.ab ?? null;
  const count = (label) => marks.filter((m) => m.label === label).length;
  const head = [
    "# Stage (b) gate report (B14)",
    "",
    first ? `- **Machine:** ${machineText(first)}` : "- **Machine:** no row measured",
    first ? `- **Browser:** ${first.browser.name} ${first.browser.version}, ${first.browser.headless ? "headless" : "headed"}; GPU ${first.gpu.adapter.description || first.gpu.adapter.vendor || "unknown"} (${first.gpu.backend})` : "- **Browser:** no row measured",
    `- **Commit:** ${textOf(index.commit.sha, index.nulls?.["commit.sha"])}${index.commit.dirty ? " (uncommitted changes)" : index.commit.dirty === false ? " (clean)" : ""}`,
    `- **The arms:** the TypeScript builders' lists (ts) against the core's (core): \`Graphics.renderCore.${index.lists.join("`, `.")}\` off and on, swapped every ${first ? first.fixed.block : "n"} frames inside one page; ${index.control} control launch(es) a row with the TypeScript path on both sides (the row's noise floor) and ${index.runs} A/B load(s). A row whose tier draws the sun's cascades holds \`cascades\` on both arms.`,
    `- **Rows:** ${index.rows.length}: ${count("on")} on, ${count("off (slower)")} off (slower), ${count("not measured")} not measured. Started ${index.started}, last written ${index.generated}.`,
  ];
  const rule = [
    "## The rule",
    "",
    "No row slower (`api-and-models.md` §11.4, `architecture.md` §11): renderer CPU p50 lower with the core's lists; GPU p50 no more than +0.1 ms higher, on every row because (b) adds no hand-over (the table says where a row is GPU-limited, the case §11's rule names); the median drawn scale no lower; `coreSeamMs` no higher than the proof's on a row that draws the proof's cascades and 0 elsewhere; the picture the same on every view. A row slower on any measure is **off (slower)**: it ships with the TypeScript lists. A row with a measure that could not be read is **not measured**. Differences are `core − ts`, the median over the A/B loads of each load's paired difference; negative is the core faster.",
  ];
  const cpu = [
    "## Renderer CPU p50 by row, bench ms (`architecture.md` §11.1: expected beside measured)",
    "",
    "Expected figures are §11.1's (bands in brackets; `measured`, `est.` or `model` as it says). §11.1 carried the proof's deltas onto its baseline because a station's camera differs from the baseline's: \"(b) as measured\" does the same with this run's difference, onto today's figure, or onto the proof's on a row that holds the cascades. A row §11.1 does not list is measured for the first time and has no expected figure (plan finding G3).",
    "",
    "| Sample, tier | Today | Proof | (b) expected | Expected core − ts | Measured core − ts | Control (A/A) | (b) as measured | Gate (band's upper end) | Row |",
    "|---|---:|---|---|---|---|---:|---:|---|---|",
    ...all.map(({ row, ab, aa }, i) => cpuRow(row, ab, aa, marks[i])),
  ];
  const other = [
    "## The other measures by row",
    "",
    "| Sample, tier | GPU p50, core − ts | GPU-limited (ts GPU p50 within 1 ms of the page's busy time) | Drawn scale p50, core − ts | `coreSeamMs` p50 | Picture | `drawListsMs` p50, ts / core | Why |",
    "|---|---|---|---|---|---|---|---|",
    ...all.map(({ row, ab }, i) => measuresRow(row, ab, marks[i])),
  ];
  const notOn = all.map(({ row }, i) => ({ row, mark: marks[i] })).filter(({ mark }) => mark.label !== "on");
  const whys = ["## Rows that are not on", "", ...(notOn.length ? notOn.map(({ row, mark }) => `- **${row.id}** (${mark.label}): ${mark.why}`) : ["Every row is on."])];
  return `${[head.join("\n"), rule.join("\n"), cpu.join("\n"), other.join("\n"), whys.join("\n")].join("\n\n")}\n`;
}

// --- private helpers (not exported: the tests reach them through the exports above) ---------------------------------

/** A signed number to `digits` decimals ("+0.12", "-0.40", "0.00"). */
function signed(v, digits = 2) {
  if (isMissing(v)) return "n/a";
  const s = v.toFixed(digits);
  if (/^-0\.0*$/.test(s) || /^0\.0*$/.test(s)) return (0).toFixed(digits);
  return v > 0 ? `+${s}` : s;
}

function median(values) {
  const s = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** The results a check reads: the two pass rules read the A/B runs (both builds), the noise floor reads the A/A run. */
function readsOf(check, results) {
  if (!CHECKS.some((c) => c.id === check.id)) throw new Error(`unknown check "${check.id}"`);
  const mode = check.id === "aa" ? "aa" : "ab";
  return results.filter((r) => r.armsMode === mode);
}

function isMissing(v) {
  return v === null || v === undefined || !Number.isFinite(v);
}

/** Two decimals, with a negative zero shown as zero. */
function fixed(v) {
  const s = v.toFixed(2);
  return s === "-0.00" ? "0.00" : s;
}

function fmt(v) {
  return isMissing(v) ? "n/a" : fixed(v);
}

function textOf(value, reason) {
  if (value === null || value === undefined) return reason ? `n/a (${reason})` : "n/a";
  return String(value);
}

function machineText(r) {
  const m = r.machine;
  return `${m.os} ${m.osRelease}, ${m.cpu}, ${m.logicalCores} logical cores, ${m.memoryGB} GB, Node ${m.node}`;
}

function commitText(r) {
  const sha = textOf(r.commit.sha, r.nulls?.["commit.sha"]);
  const dirty = r.commit.dirty === null ? textOf(null, r.nulls?.["commit.dirty"]) : r.commit.dirty ? "uncommitted changes" : "clean";
  return `${sha} (${dirty})`;
}

function reportHeading(results) {
  const first = results[0];
  const b = first.browser;
  const lines = [
    "# Render core proof report",
    "",
    `- **Machine:** ${machineText(first)}`,
    `- **Browser:** ${b.name} ${b.version}, ${b.headless ? "headless" : "headed"}`,
    `- **Commit:** ${commitText(first)}`,
    `- **Cross-origin isolated:** ${first.crossOriginIsolated ? "yes" : "no"} (the first result)`,
    `- **Results:** ${results.length} (${results.map((r) => r.label).join(", ")})`,
  ];
  const differ = [];
  const sets = [
    ["the machine", results.map(machineText)],
    ["the commit", results.map(commitText)],
    ["cross-origin isolation", results.map((r) => (r.crossOriginIsolated ? "yes" : "no"))],
  ];
  for (const [what, texts] of sets) {
    const distinct = [...new Set(texts)];
    if (distinct.length > 1) differ.push(`${what} (${distinct.join("; ")})`);
  }
  if (differ.length) lines.push("", `> **Note:** the results disagree on ${differ.join(" and ")}. The values above are the first result's.`);
  return lines.join("\n");
}

/** Every null field of any result, once, with the reason its result gives (the first one that has it). */
function nullsSection(results) {
  const reasons = new Map();
  for (const r of results) for (const [path, reason] of Object.entries(r.nulls ?? {})) if (!reasons.has(path)) reasons.set(path, reason);
  if (!reasons.size) return "## Null fields\n\nNo field is null.";
  const lines = [...reasons.keys()].sort().map((p) => `- \`${p}\`: ${reasons.get(p)}`);
  return `## Null fields\n\n${lines.join("\n")}`;
}

/** The command: a stage run's folder → its report.md (written and printed). Returns the exit code. */
export function main(argv) {
  const dir = argv[0];
  if (!dir || dir.startsWith("-")) {
    console.error("usage: node tools/render-core-proof/report.mjs <stage run folder (holds rows.json)>");
    return 2;
  }
  const text = formatStageReport(readStageRun(dir));
  writeFileSync(join(dir, "report.md"), text);
  console.log(text);
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
