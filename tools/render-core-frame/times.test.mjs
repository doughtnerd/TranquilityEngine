import { test } from "node:test";
import assert from "node:assert/strict";
import { opening, parseArgs, rows, turns } from "./times.mjs";

test("several exports of one view, opened in turn there and back", () => {
  const o = parseArgs(["--build", "a", "--build", "b", "--view", "gi-still", "--rounds", "3"]);
  assert.deepEqual(o.build, ["a", "b"]);
  assert.deepEqual(turns(2, o.rounds), [0, 1, 1, 0, 0, 1]);
  for (const bad of [[], ["--build", "a"], ["--build", "a", "--view", "none"], ["--build", "a", "--view", "gi-still", "--rounds", "0"], ["--build", "a", "--view", "gi-still", "--size", "big"], ["--view"]]) assert.throws(() => parseArgs(bad));
});

test("a pass is the mean of its rounds, dearest first, and costs nothing where it does not run", () => {
  const a = [{ gpuMs: 4, passes: { "gi filter": 1, sky: 3 } }, { gpuMs: 6, passes: { "gi filter": 2, sky: 4 } }];
  const b = [{ gpuMs: 5, passes: { "gi filter": 1, "gi again": 2, sky: 2 } }];
  assert.deepEqual(rows([a, b], "gi"), [
    { name: "the frame", ms: [5, 5], apart: [2, 0] },
    { name: 'all with "gi"', ms: [1.5, 3], apart: [1, 0] },
    { name: "gi again", ms: [0, 2], apart: [0, 0] },
    { name: "gi filter", ms: [1.5, 1], apart: [1, 0] },
  ]);
  assert.deepEqual(rows([a], "").map((r) => r.name), ["the frame", "sky", "gi filter"]);
});

test("a level asked for stands over the view's own", () => {
  const args = ["--build", "a", "--view", "gi-still-high"];
  assert.deepEqual([opening(parseArgs(args))].map((o) => [o.tier, o.gi, o.reflections, o.manyLights])[0], ["GIGather", "high", "high", null]);
  assert.deepEqual([opening(parseArgs([...args, "--reflections", "off"]))].map((o) => [o.tier, o.gi, o.reflections])[0], ["GIGather", "high", "off"]);
  assert.throws(() => parseArgs([...args, "--gi", "most"]));
});
