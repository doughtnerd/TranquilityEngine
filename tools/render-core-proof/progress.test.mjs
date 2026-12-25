// Tests for progress.mjs: the estimate of how long the rest of a run takes, and the line it prints.
// Run: node --test tools/render-core-proof/progress.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { GUESS_FPS, GUESS_START_SECONDS, formatDuration, loadGuessSeconds, progressLine, remaining } from "./progress.mjs";
import { parseProofArgs } from "./lib.mjs";

test("before any load the estimate is a guess from the frames a load draws", () => {
  const o = parseProofArgs(["--stage", "b"], "/repo");
  // 120 warm-up frames, 1 cold and 4 measured passes of 900, 4 views of captures at 30 frames.
  const frames = 120 + 5 * 900 + 4 * 30;
  assert.equal(loadGuessSeconds(o), GUESS_START_SECONDS + frames / GUESS_FPS);
  assert.equal(loadGuessSeconds(o, { pictures: false }), GUESS_START_SECONDS + (frames - 120) / GUESS_FPS);
  assert.deepEqual(remaining([], 10, 100), { seconds: 1000, basis: "guess" });
});

test("after a load the estimate is the mean of the loads so far times the loads left", () => {
  assert.deepEqual(remaining([100, 140], 5, 999), { seconds: 600, basis: "measured" });
  assert.deepEqual(remaining([100, Number.NaN, -1], 2, 999), { seconds: 200, basis: "measured" });
  assert.deepEqual(remaining([100], 0, 999), { seconds: 0, basis: "measured" });
});

test("durations read as a person says them", () => {
  assert.equal(formatDuration(45), "45 s");
  assert.equal(formatDuration(12 * 60 + 10), "12 min");
  assert.equal(formatDuration(65 * 60), "65 min");
  assert.equal(formatDuration(125 * 60), "2 h 05 min");
  assert.equal(formatDuration(Number.NaN), "unknown");
});

test("the progress line says where the run is, what it does and how long the rest should take, marked as an estimate", () => {
  const line = progressLine({ row: 3, rows: 8, id: "nightcity-Ultra", what: "A/B", load: 2, loads: 5 }, 1500, { seconds: 3000, basis: "measured" });
  assert.equal(line, "row 3 / 8 nightcity-Ultra: A/B load 2 / 5; 25 min so far, about 50 min left (est., from the loads so far)");
  assert.match(progressLine({ row: 1, rows: 8, id: "x", what: "control (A/A)", load: 1, loads: 1 }, 0, { seconds: 60, basis: "guess" }), /about 60 s left \(est\., a guess before the first load\)/);
});
