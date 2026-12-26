import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PLAN, MODES, NO_CC, checkPlan, launchOrder, planFrame, slotsOf, totalFrames, unitsOf, warmSlot } from "./schedule.mjs";

const plan = { ...DEFAULT_PLAN, frames: 240, passes: 2, cold: 1, block: 60, settle: 15 };

/** A function sent to the page as source must run with no outer name. */
const standalone = (f) => new Function(`return (${f.toString()})`)();

test("the default plan is valid", () => {
  assert.equal(checkPlan({ ...DEFAULT_PLAN }).frames, 960);
});

test("a plan the schedule can't keep is refused", () => {
  assert.throws(() => checkPlan({ ...plan, settle: 60 }), /--settle must be smaller/);
  assert.throws(() => checkPlan({ ...plan, frames: 180 }), /whole number of paired units/);
  assert.throws(() => checkPlan({ ...plan, passes: 3 }), /--passes is even/);
  assert.throws(() => checkPlan({ ...plan, block: 1 }), /block is a whole number from 2/);
  assert.throws(() => checkPlan({ ...plan, warmup: 10, maxWarm: 5 }), /limit is below --warmup/);
});

test("blocks go ABBA within a pass, and each pass starts with the other slot", () => {
  const slots = (pass) => [0, 1, 2, 3].map((b) => planFrame(pass * plan.frames + b * plan.block, plan).slot);
  assert.deepEqual(slots(0), [0, 1, 1, 0]);
  assert.deepEqual(slots(1), [1, 0, 0, 1]);
  assert.deepEqual(slots(2), [0, 1, 1, 0]);
});

test("over the measured passes every path frame is drawn by both slots, as often", () => {
  const drawn = new Map();
  for (let i = plan.cold * plan.frames; i < totalFrames(plan); i++) {
    const f = planFrame(i, plan);
    const key = f.t.toFixed(6);
    const d = drawn.get(key) ?? [0, 0];
    d[f.slot]++;
    drawn.set(key, d);
  }
  assert.equal(drawn.size, plan.frames);
  for (const [, d] of drawn) assert.deepEqual(d, [plan.passes / 2, plan.passes / 2]);
});

test("cold passes are not sampled and have no unit; the settle frames after each swap are not sampled", () => {
  const cold = planFrame(5, plan);
  assert.equal(cold.measuredPass, -1);
  assert.equal(cold.unit, -1);
  assert.equal(cold.sampled, false);
  const start = plan.cold * plan.frames;
  assert.equal(planFrame(start + 14, plan).sampled, false);
  assert.equal(planFrame(start + 15, plan).sampled, true);
  assert.equal(planFrame(start + 60 + 14, plan).sampled, false);
  assert.equal(planFrame(start + 60 + 15, plan).sampled, true);
});

test("a unit is two adjacent blocks, one a slot, numbered over the measured passes", () => {
  const start = plan.cold * plan.frames;
  const units = new Map();
  for (let i = start; i < totalFrames(plan); i++) {
    const f = planFrame(i, plan);
    const s = units.get(f.unit) ?? new Set();
    s.add(f.slot);
    units.set(f.unit, s);
  }
  assert.equal(units.size, unitsOf(plan));
  for (const [, s] of units) assert.equal(s.size, 2);
  assert.equal(planFrame(start + plan.frames, plan).unit, plan.frames / (2 * plan.block));
});

test("the camera's place runs over the path once a pass", () => {
  assert.equal(planFrame(0, plan).t, 0);
  assert.equal(planFrame(plan.frames, plan).t, 0);
  assert.equal(planFrame(plan.frames / 2, plan).t, 0.5);
});

test("the warm-up swaps every block", () => {
  assert.deepEqual([0, 59, 60, 119, 120].map((k) => warmSlot(k, 60)), [0, 0, 1, 1, 0]);
});

test("planFrame and warmSlot run as source text (the page gets them so)", () => {
  assert.deepEqual(standalone(planFrame)(300, plan), planFrame(300, plan));
  assert.equal(standalone(warmSlot)(61, 60), 1);
});

test("the default launches: A/A first and last, the A/B launches balanced between", () => {
  assert.deepEqual(launchOrder({ loads: 4, control: 2 }), ["aa", "ab", "ba", "ba", "ab", "aa"]);
  assert.deepEqual(launchOrder({ loads: 4, control: 1 }), ["aa", "ab", "ba", "ba", "ab"]);
  assert.deepEqual(launchOrder({ loads: 2, control: 0 }), ["ab", "ba"]);
  assert.deepEqual(launchOrder({ loads: 4, control: 3 }), ["aa", "ab", "ba", "aa", "ba", "ab", "aa"]);
});

test("option C's launches alternate the renderers in a balanced order", () => {
  assert.deepEqual(launchOrder({ loads: 2, single: true }), ["babylon", "core", "core", "babylon"]);
});

test("each mode's slots; the core frame in both slots is refused with the reason", () => {
  assert.deepEqual(slotsOf("ab"), ["babylon", "core"]);
  assert.deepEqual(slotsOf("ba"), ["core", "babylon"]);
  assert.deepEqual(slotsOf("aa"), ["babylon", "babylon"]);
  assert.deepEqual(slotsOf("core"), ["core"]);
  assert.throws(() => slotsOf("cc"), (err) => err.message === NO_CC);
  assert.throws(() => slotsOf("xx"), /unknown launch mode/);
  assert.equal(Object.isFrozen(MODES.ab), true);
});
