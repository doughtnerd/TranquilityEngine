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
  throw new Error("formatReport is a stub: leaf P6-L1 fills it (see the comments in report.mjs)");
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
  throw new Error("formatCheckTable is a stub: leaf P6-L1 fills it");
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
  throw new Error("verdict is a stub: leaf P6-L1 fills it");
}
