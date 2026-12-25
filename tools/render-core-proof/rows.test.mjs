// Tests for rows.mjs: stage (b)'s rows, the plan of each from its project, and architecture.md §11.1's expectations.
// Run: node --test tools/render-core-proof/rows.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXPECTED, PROOF_SEAM_MS, STAGE_B_LISTS, rowExpectation, rowPlan, selectRows, stageRows, tierFacts } from "./rows.mjs";

const project = (sample) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../samples/${sample}/project.json`, import.meta.url)), "utf8"));

test("stage (b) has a row for every sample at every tier: the proof's rows, the Ultra tier and the tech demo among them", () => {
  const ids = stageRows().map((r) => r.id);
  assert.deepEqual(ids, ["nightcity-Low", "nightcity-Medium", "nightcity-High", "nightcity-Ultra", "techdemo-Low", "techdemo-Medium", "techdemo-High", "techdemo-Ultra"]);
  // Every row §11.1 lists is a row here.
  for (const id of Object.keys(EXPECTED)) assert.ok(ids.includes(id), id);
});

test("--rows picks rows by id, sample or tier, in run order, each once; an unknown name is refused", () => {
  assert.equal(selectRows("all").length, 8);
  assert.deepEqual(selectRows("techdemo-High,nightcity-Low").map((r) => r.id), ["nightcity-Low", "techdemo-High"]);
  assert.deepEqual(selectRows("Ultra").map((r) => r.id), ["nightcity-Ultra", "techdemo-Ultra"]);
  assert.deepEqual(selectRows("techdemo,techdemo-Low").map((r) => r.id), ["techdemo-Low", "techdemo-Medium", "techdemo-High", "techdemo-Ultra"]);
  assert.throws(() => selectRows("nightcity-Epic"), /nightcity-Epic is not a row, a sample or a tier/);
  assert.throws(() => selectRows(","), /names at least one row/);
});

test("a row holds the cascades on both arms where its tier draws them, and lowers no setting", () => {
  // Both samples' Low tiers draw cascades (virtualShadows false); every other tier draws virtual shadow maps.
  for (const sample of ["nightcity", "techdemo"]) {
    const p = project(sample);
    const plans = ["Low", "Medium", "High", "Ultra"].map((tier) => rowPlan({ id: `${sample}-${tier}`, sample, tier }, p));
    assert.deepEqual(plans.map((x) => x.hold), [["cascades"], [], [], []], sample);
    for (const x of plans) assert.deepEqual(x.lists, [...STAGE_B_LISTS]);
  }
  // The tech demo's High and Ultra lower their resolution themselves: the drawn scale is a measure there.
  assert.deepEqual(["Low", "Medium", "High", "Ultra"].map((t) => tierFacts(project("techdemo"), t).dynamicResolution), [false, false, true, true]);
  assert.throws(() => tierFacts(project("nightcity"), "Epic"), /no tier "Epic" \(it has Low, Medium, High, Ultra\)/);
  // A tier whose shadows are off draws no cascades to hold.
  assert.equal(tierFacts({ graphics: { tiers: [{ name: "Low", virtualShadows: false, shadows: "off" }] } }, "Low").cascades, false);
});

test("the lists' switch names come from the one constant unless --lists names others", () => {
  const p = project("nightcity");
  assert.deepEqual(rowPlan({ id: "nightcity-High", sample: "nightcity", tier: "High" }, p).lists, ["extraction", "casterFeed"]);
  assert.deepEqual(rowPlan({ id: "nightcity-High", sample: "nightcity", tier: "High" }, p, ["mainViewLists"]).lists, ["mainViewLists"]);
  assert.ok(Object.isFrozen(STAGE_B_LISTS));
});

test("the expectation is §11.1's (b) figure against today's, or against the proof's on a row holding the cascades", () => {
  // Night City High: (b) 16.9 (16.8–17.0) against today's 18.3; the gate is the band's upper end.
  const high = rowExpectation("nightcity-High", []);
  assert.deepEqual([high.base, high.delta, high.gate], [18.3, { value: -1.4, low: -1.5, high: -1.3 }, 17.0]);
  // Night City Low holds the cascades: its ts arm is the proof's 17.1 already.
  const low = rowExpectation("nightcity-Low", ["cascades"]);
  assert.deepEqual([low.base, low.delta, low.gate], [17.1, { value: -0.2, low: -0.4, high: 0.1 }, 17.2]);
  assert.match(low.baseLabel, /the proof's 17\.1 \(measured, the cascades on\)/);
  // A row §11.1 gives a central figure only has no gate; a Medium row has nothing.
  assert.deepEqual([rowExpectation("techdemo-Ultra").delta, rowExpectation("techdemo-Ultra").gate], [{ value: -0.2, low: null, high: null }, null]);
  assert.deepEqual(rowExpectation("nightcity-Medium"), { expected: null, base: null, baseLabel: null, delta: null, gate: null });
});

test("the proof's seam figure is Night City Low's measured 0.53 ms", () => {
  assert.deepEqual(Object.keys(PROOF_SEAM_MS), ["nightcity-Low"]);
  assert.equal(PROOF_SEAM_MS["nightcity-Low"].p50, 0.53);
});
