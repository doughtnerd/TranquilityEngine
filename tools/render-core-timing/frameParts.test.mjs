import assert from "node:assert/strict";
import { test } from "node:test";
import { frameParts } from "./frameParts.mjs";

// The render phase ran from 100 to 110: the sync to 101, the plan to 104, the passes to 110.
const stats = { syncMs: 1, prepareMs: 3, passesMs: 6 };
const anchor = { renderEnd: 110, renderMs: 10 };
const raw = (encoders, submits) => ({ encoders: encoders.map(([label, from, to]) => ({ label, from, to })), submits: submits.map(([from, to]) => ({ from, to })), draws: 7, indirect: 2, dispatches: 1 });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("the passes: setup, encoding by label, submits, and the gaps between", () => {
  const p = frameParts(raw([["gbuffer/draw/scene", 105, 106], ["shadows/a", 106.5, 107], ["shadows/a", 107.5, 108]], [[106, 106.25], [107, 107.25], [108, 108.5]]), stats, anchor);
  near(p["profile.setup"], 1);
  near(p["profile.encode:gbuffer/draw/scene"], 1);
  near(p["profile.encode:shadows/a"], 1);
  near(p["profile.submit"], 1);
  near(p["profile.between"], 108.5 - 105 - 2 - 1);
  assert.equal(p["profile.early"], 0);
  assert.deepEqual([p["profile.encoders"], p["profile.submits"], p["profile.draws"], p["profile.indirect"], p["profile.dispatches"]], [3, 3, 7, 2, 1]);
});

test("an encoder of the sync's or the plan's is not the passes' first, and its time is counted apart", () => {
  const p = frameParts(raw([["frame/mips/downsample", 100.5, 101], ["gbuffer/draw/scene", 105, 106]], [[101, 101.25], [106, 106.5]]), stats, anchor);
  near(p["profile.setup"], 1);
  near(p["profile.early"], 0.75);
  near(p["profile.submit"], 0.5);
  assert.ok(!("profile.encode:frame/mips/downsample" in p));
});

test("a frame that cannot be cut has counts and no part", () => {
  for (const p of [frameParts(raw([], []), stats, anchor), frameParts(raw([["a", 101, 102]], []), stats, anchor), frameParts(raw([["a", 105, null]], []), stats, anchor), frameParts(raw([["a", 105, 106]], []), stats, { renderEnd: NaN, renderMs: NaN })]) {
    assert.ok(!("profile.setup" in p));
    assert.equal(p["profile.draws"], 7);
  }
});
