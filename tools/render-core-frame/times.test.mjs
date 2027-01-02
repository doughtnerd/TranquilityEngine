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
  assert.equal(opening(parseArgs([...args, "--virtualShadows", "false"])).virtualShadows, false);
  assert.throws(() => parseArgs([...args, "--gi", "most"]));
  assert.throws(() => parseArgs([...args, "--virtualShadows", "high"]));
});

test("a component's field is set by its type and name", () => {
  const args = ["--build", "a", "--view", "city", "--set", "engine.Fog.noise=0", "--set", 'engine.Light.shadows="none"'];
  assert.deepEqual(parseArgs(args).set, [{ type: "engine.Fog", field: "noise", value: 0 }, { type: "engine.Light", field: "shadows", value: "none" }]);
  assert.deepEqual(parseArgs([...args.slice(0, 4), "--set", "engine.Light[type=area].range=1"]).set, [{ type: "engine.Light", field: "range", value: 1, only: ["type", "area"] }]);
  for (const bad of ["Fog=1", "engine.Fog.noise", "engine.Fog.noise=much"]) assert.throws(() => parseArgs(["--build", "a", "--view", "city", "--set", bad]), /--set/);
});
