// Stage (b)'s rows (B14, the gate run; seam T8 of docs/plans/2026-12-render-core-stages.md): which sample and tier each row
// is, what the arms differ by, what docs/design/0827-render-core/architecture.md §11.1 expected of it, and the proof's
// figures a row is judged against. Pure data and functions: no browser, no file (run.mjs reads the projects and passes them).
//
// THE ARMS (`api-and-models.md` §11.4, B14: "interleaved A/B, all samples and tiers, both arms"): the per-pass lists from the
// TypeScript builders (the `ts` arm: every switch in STAGE_B_LISTS off) against the lists from the core (the `core` arm:
// all of them on), swapped every `block` frames inside one page (CoreStation.ts), plus a control launch a row: the same
// page with the TypeScript path on both sides (`arms=aa`), whose difference is that row's noise floor. A switch in a row's
// `hold` is on on both arms: `cascades` on a row whose tier draws the sun's cascades, because §11.1's (b) column on such a
// row takes the proof's cascades as on ("seams a game frame: 1 or 2").
//
// No row lowers a quality setting: each runs its tier as the project defines it (no `--shadows`, no size below 1080p).

/**
 * THE ONE CONSTANT: the `Graphics.renderCore` switches (ADR 0829; `src/engine/render/core/flags.ts`) that move the lists to the
 * core. Today the core's lists are `extraction` (the per-pass instance lists) and `casterFeed` (the virtual shadow maps' caster
 * table), the proof's check 1 arms. If B7 (or B19's default table) names the lists' switch otherwise, change this line only:
 * the page sets whatever names it is given on `Graphics.renderCore` and refuses the load, naming them, if the build has no
 * such switch (CoreStation.ts), so a stale name fails the first row instead of measuring nothing.
 */
export const STAGE_B_LISTS = Object.freeze(["extraction", "casterFeed"]);

/** The switch held on on both arms where the tier draws the cascades (the proof's seam: §11.1's (b) column keeps it). */
export const CASCADES_SWITCH = "cascades";

/** The samples and tiers of stage (b)'s rows, in run order: every sample at every tier, the proof's rows among them. */
export const STAGE_B_SAMPLES = Object.freeze(["nightcity", "techdemo"]);
export const STAGE_B_TIERS = Object.freeze(["Low", "Medium", "High", "Ultra"]);

/** A row's id: `<sample>-<tier>`. */
export function rowId(sample, tier) {
  return `${sample}-${tier}`;
}

/** Every row: `{ id, sample, tier }`, Night City first. */
export function stageRows() {
  return STAGE_B_SAMPLES.flatMap((sample) => STAGE_B_TIERS.map((tier) => ({ id: rowId(sample, tier), sample, tier })));
}

/**
 * The rows a `--rows` value names: `all`, or a comma list of row ids (`nightcity-High`), samples (every tier of it) or tiers
 * (every sample at it), in stageRows()'s order, each once. Throws on a name that is none of those.
 */
export function selectRows(spec) {
  const all = stageRows();
  if (spec === "all") return all;
  const names = String(spec).split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error("--rows names at least one row (all, a row such as nightcity-High, a sample or a tier)");
  const bad = names.filter((n) => !all.some((r) => r.id === n || r.sample === n || r.tier === n));
  if (bad.length) throw new Error(`--rows: ${bad.join(", ")} is not a row, a sample or a tier (rows: ${all.map((r) => r.id).join(", ")})`);
  return all.filter((r) => names.some((n) => r.id === n || r.sample === n || r.tier === n));
}

/** A tier of a project's `project.json` (parsed) by name, or null. */
function tierOf(project, tier) {
  return project?.graphics?.tiers?.find((t) => t.name === tier) ?? null;
}

/**
 * What a row's tier draws, from its project (`project.json`, parsed): `cascades` (the sun's shadows are cascades: the tier
 * has `virtualShadows: false` and its shadows are not off) and `dynamicResolution`. Throws when the project has no such tier.
 */
export function tierFacts(project, tier) {
  const t = tierOf(project, tier);
  if (!t) throw new Error(`the project has no tier "${tier}" (it has ${(project?.graphics?.tiers ?? []).map((x) => x.name).join(", ") || "none"})`);
  return { cascades: t.virtualShadows === false && t.shadows !== "off", dynamicResolution: t.dynamicResolution === true };
}

/**
 * The plan for one row: the switches the core arm turns on (`lists`), those held on on both arms (`hold`), and the tier's
 * facts. `project` is the row's sample's parsed `project.json`; `lists` defaults to STAGE_B_LISTS.
 */
export function rowPlan(row, project, lists = STAGE_B_LISTS) {
  const facts = tierFacts(project, row.tier);
  return { ...row, lists: [...lists], hold: facts.cascades ? [CASCADES_SWITCH] : [], ...facts };
}

// --- What §11.1 expected ---------------------------------------------------------------------------------------------------

/** A figure of §11.1 (renderer CPU p50, bench ms): its value, its band (null where §11.1 gives none) and its basis. */
const fig = (value, low = null, high = null, basis = "est.") => Object.freeze({ value, low, high, basis });

/**
 * architecture.md §11.1, "Renderer CPU p50, bench ms, revised 2026-12 (ADR 0831)": today, the proof as measured and stage
 * (b), by row. A row §11.1 does not list (every Medium row) has none: it is measured for the first time (plan finding G3),
 * and the report says so. `basis`: "measured" (the proof's deltas on the README baseline), "est." or "model".
 */
export const EXPECTED = Object.freeze({
  "nightcity-Low": { today: 19.8, proof: fig(17.1, 16.9, 17.3, "measured"), b: fig(16.9, 16.7, 17.2) },
  "nightcity-High": { today: 18.3, proof: fig(17.2, 17.1, 17.3, "measured"), b: fig(16.9, 16.8, 17.0) },
  "nightcity-Ultra": { today: 21.2, proof: fig(19.9), b: fig(19.5) },
  "techdemo-Low": { today: 8.4, proof: fig(7.9, null, null, "model"), b: fig(7.9, null, null, "model") },
  "techdemo-High": { today: 14.7, proof: fig(14.5, null, null, "model"), b: fig(14.4, null, null, "model") },
  "techdemo-Ultra": { today: 17.2, proof: fig(17.1, null, null, "model"), b: fig(17.0, null, null, "model") },
});

/**
 * The proof's measured `coreSeamMs` p50 a frame on the rows that drew its cascades (`api-and-models.md` §11.4: "no higher than
 * the proof's on rows that draw the proof's cascades and 0 elsewhere"). Night City Low only: High draws virtual shadow maps by
 * default, and the tech demo was not measured.
 */
export const PROOF_SEAM_MS = Object.freeze({
  "nightcity-Low": Object.freeze({ p50: 0.53, source: "proof-data/check2-low-seamstat-2026-12-24.json" }),
});

/**
 * What a row is expected to measure as `core - ts`, and the figure the measured difference is carried onto (as §11.1 carried
 * the proof's deltas onto its baseline, since the station's own camera windows differ from the baseline's). The ts arm draws
 * today's lists, so the base is `today`, except on a row holding the cascades on both arms, whose ts arm is the proof's
 * cascades already on: there the base is the proof's figure. Null fields where §11.1 has no figure for the row.
 *
 * Returns `{ expected, base, baseLabel, delta: { value, low, high } | null, gate }`: `gate` is the band's upper end (each
 * stage's gate on a row, §11.1), null without a band.
 */
export function rowExpectation(id, hold = []) {
  const e = EXPECTED[id] ?? null;
  if (!e) return { expected: null, base: null, baseLabel: null, delta: null, gate: null };
  const onProof = hold.includes(CASCADES_SWITCH);
  const base = onProof ? e.proof.value : e.today;
  const baseLabel = onProof ? `the proof's ${e.proof.value} (${e.proof.basis}, the cascades on)` : `today's ${e.today}`;
  const d = (v) => (v === null ? null : Math.round((v - base) * 100) / 100);
  return { expected: e.b, base, baseLabel, delta: { value: d(e.b.value), low: d(e.b.low), high: d(e.b.high) }, gate: e.b.high };
}
