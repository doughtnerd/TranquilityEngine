// Stage (b)'s run, its pure parts (run.mjs `--stage b` does the I/O): the row index it rewrites after every row
// (`rows.json`, schema.mjs STAGE_INDEX_SCHEMA), what it checks on each page's report before it keeps it, and how many loads
// are left for the estimate. No browser, no file, no clock: stage.test.mjs drives all of it.
//
// THE RUN, a row at a time (rows.mjs `selectRows`, in its order), the samples' players exported once each:
//   1. the control launch(es): `control` page loads with the TypeScript path on both sides (arms=aa), the row's noise floor;
//   2. the A/B loads: `runs` page loads, the TypeScript builders' lists against the core's interleaved every `block` frames
//      inside each page (CoreStation.ts), with check 1's captures;
//   3. each series' result file (schema.mjs, version 5) under <out>/<row id>/<aa|ab>/result.json, then the index.
// Every page load has a time limit (`--timeout`, minutes); a row whose load fails, times out, is refused by the page or by the
// idle check is recorded as failed with the reason and the run goes on to the next row. `--retries N` (at most
// lib.mjs STAGE_MAX_RETRIES) tries a failed row again that many times, never more.
import { CASCADES_SWITCH } from "./rows.mjs";

/** The index for a run that has not measured anything yet: every row `pending`. `plans`: rows.mjs `rowPlan`s, or `{ id, sample, tier, hold: [], why }` for a row that could not be planned. */
export function newStageIndex({ generated, commit, lists, runs, control }, plans) {
  const index = {
    schema: "render-core-stage-index",
    version: 1,
    stage: "b",
    generated,
    started: generated,
    commit,
    lists: [...lists],
    runs,
    control,
    rows: plans.map((p) => ({ id: p.id, sample: p.sample, tier: p.tier, status: "pending", why: p.why ?? null, hold: [...(p.hold ?? [])], tries: 0, seconds: null, ab: null, aa: null })),
    nulls: {},
  };
  return withNulls(index);
}

/** The index with row `id` changed by `patch` (status, why, tries, seconds, ab, aa) and `generated` set: a new object. */
export function markRow(index, id, patch, generated) {
  if (!index.rows.some((r) => r.id === id)) throw new Error(`markRow: the index has no row ${id}`);
  return withNulls({ ...index, generated, rows: index.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}

const NULL_REASONS = {
  "rows[].why": "the row measured, or has not run yet: nothing to explain",
  "rows[].seconds": "the row has not run yet",
  "rows[].ab": "no A/B result was written for the row (it failed before the A/B loads finished, or has not run yet)",
  "rows[].aa": "no control result was written for the row (it failed before its control load finished, it has not run yet, or --control 0)",
  "commit.sha": "git did not answer in the working directory",
  "commit.dirty": "git did not answer in the working directory",
};

/** `nulls` filled for every null field of the index (schema.mjs's rule: a null says why). */
function withNulls(index) {
  const nulls = {};
  if (index.commit?.sha === null) nulls["commit.sha"] = NULL_REASONS["commit.sha"];
  if (index.commit?.dirty === null) nulls["commit.dirty"] = NULL_REASONS["commit.dirty"];
  for (const key of ["why", "seconds", "ab", "aa"]) if (index.rows.some((r) => r[key] === null)) nulls[`rows[].${key}`] = NULL_REASONS[`rows[].${key}`];
  return { ...index, nulls };
}

/** Page loads a row takes (its control and A/B loads). */
export function loadsPerRow(o) {
  return o.control + o.runs;
}

/** Loads still to run: every pending row's, less those of the row in progress already done. */
export function loadsLeft(index, o, doneInCurrentRow = 0) {
  return Math.max(0, index.rows.filter((r) => r.status === "pending").length * loadsPerRow(o) - doneInCurrentRow);
}

/**
 * What is wrong with a page's report for this row, or null to keep it: the page refused (a switch the build lacks); it applied
 * other switches than the row asked for (an old station ignores `lists=` and `hold=`); it held the cascades but drew virtual
 * shadow maps, or did not hold them where the tier draws cascades; or the held switches were not on when the World was made.
 * `plan`: rows.mjs `rowPlan`'s (`lists`, `hold`, `cascades`).
 */
export function reportProblem(report, plan) {
  if (report.refused) return `the page refused: ${report.refused}`;
  if (report.lists === undefined) return `the page's core station is from before report version 4 (it reported version ${report.version}): it cannot take the row's switches`;
  const same = (a, b) => a.length === b.length && a.every((n) => b.includes(n));
  if (!same(report.lists, plan.lists)) return `the page's core arm turned on ${report.lists.join(", ") || "nothing"}, not ${plan.lists.join(", ")}`;
  if (!same(report.hold, plan.hold)) return `the page held ${report.hold.join(", ") || "nothing"} on both arms, not ${plan.hold.join(", ") || "nothing"}`;
  const held = plan.hold.includes(CASCADES_SWITCH);
  if (held && report.virtualShadows) return `the row holds the cascades on both arms, but the page drew virtual shadow maps (tier ${report.tier}): the project and the page disagree about the tier`;
  if (!held && plan.cascades) return `the tier draws the cascades but the row does not hold them`;
  if (plan.hold.length && !report.holdAtCreation) return `the held switches (${plan.hold.join(", ")}) were not on when the World was made, so cascades may not have been the core's on either arm`;
  return null;
}
