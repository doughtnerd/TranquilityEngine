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

// --- private helpers (not exported: the tests reach them through the exports above) ---------------------------------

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
