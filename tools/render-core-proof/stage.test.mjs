// Tests for stage.mjs: stage (b)'s row index, the loads left, and the checks on a page's report before it is kept.
// Run: node --test tools/render-core-proof/stage.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { loadsLeft, loadsPerRow, markRow, newStageIndex, reportProblem } from "./stage.mjs";
import { validateStageIndex } from "./schema.mjs";
import { stationReport } from "./fixtures.mjs";

const plans = [
  { id: "nightcity-Low", sample: "nightcity", tier: "Low", lists: ["extraction", "casterFeed"], hold: ["cascades"], cascades: true },
  { id: "nightcity-High", sample: "nightcity", tier: "High", lists: ["extraction", "casterFeed"], hold: [], cascades: false },
  { id: "techdemo-Low", sample: "techdemo", tier: "Low", hold: [], why: "the row could not be planned: no project" },
];
const facts = { generated: "2026-12-25T10:00:00.000Z", commit: { sha: "abc", dirty: false }, lists: ["extraction", "casterFeed"], runs: 5, control: 1 };

test("a new index lists every row as pending, fits the schema, and says why each null is null", () => {
  const index = newStageIndex(facts, plans);
  assert.deepEqual(validateStageIndex(index), []);
  assert.deepEqual(index.rows.map((r) => [r.id, r.status, r.hold]), [["nightcity-Low", "pending", ["cascades"]], ["nightcity-High", "pending", []], ["techdemo-Low", "pending", []]]);
  assert.equal(index.rows[2].why, "the row could not be planned: no project");
  assert.match(index.nulls["rows[].ab"], /no A\/B result/);
  assert.deepEqual(validateStageIndex({ ...index, nulls: {} }).length > 0, true);
});

test("marking a row after it ran keeps the others, and the index still fits", () => {
  let index = newStageIndex(facts, plans);
  index = markRow(index, "nightcity-Low", { status: "measured", tries: 1, seconds: 640.5, ab: "nightcity-Low/ab/result.json", aa: "nightcity-Low/aa/result.json" }, "2026-12-25T10:11:00.000Z");
  index = markRow(index, "nightcity-High", { status: "failed", why: "no report after 12 minutes", tries: 2, seconds: 1440 }, "2026-12-25T10:35:00.000Z");
  assert.deepEqual(validateStageIndex(index), []);
  assert.deepEqual(index.rows.map((r) => r.status), ["measured", "failed", "pending"]);
  assert.equal(index.generated, "2026-12-25T10:35:00.000Z");
  assert.equal(index.started, "2026-12-25T10:00:00.000Z");
  assert.throws(() => markRow(index, "nightcity-Epic", {}, "x"), /no row nightcity-Epic/);
});

test("loads left count the pending rows' control and A/B loads, less those done in the row in progress", () => {
  const o = { runs: 5, control: 1 };
  const index = markRow(newStageIndex(facts, plans), "nightcity-Low", { status: "measured" }, "t");
  assert.equal(loadsPerRow(o), 6);
  assert.equal(loadsLeft(index, o), 12);
  assert.equal(loadsLeft(index, o, 4), 8);
  assert.equal(loadsLeft(index, o, 99), 0);
});

test("a page's report is kept only when it applied the row's switches and drew the row's shadows", () => {
  const low = plans[0], high = plans[1];
  assert.equal(reportProblem(stationReport({ hold: ["cascades"], tier: "Low", virtualShadows: false }), low), null);
  assert.equal(reportProblem(stationReport(), high), null);
  assert.match(reportProblem({ ...stationReport(), refused: "Graphics.renderCore has no switch lists" }, high), /the page refused: .*no switch lists/);
  assert.match(reportProblem(stationReport({ version: 3 }), high), /from before report version 4/);
  assert.match(reportProblem(stationReport({ lists: ["extraction"] }), high), /turned on extraction, not extraction, casterFeed/);
  assert.match(reportProblem(stationReport({ hold: ["cascades"], virtualShadows: false }), high), /held cascades on both arms, not nothing/);
  assert.match(reportProblem(stationReport({ hold: ["cascades"], tier: "Low", virtualShadows: true }), low), /drew virtual shadow maps/);
  assert.match(reportProblem(stationReport({ hold: [] }), { ...low, hold: [] }), /the tier draws the cascades but the row does not hold them/);
  assert.match(reportProblem({ ...stationReport({ hold: ["cascades"], tier: "Low", virtualShadows: false }), holdAtCreation: false }, low), /not on when the World was made/);
});
