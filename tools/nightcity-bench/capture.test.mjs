// Tests for tools/nightcity-bench/capture.mjs (`run.mjs --capture`). Run: node --test tools/nightcity-bench/capture.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cancellingMipBias, parseSet, patchProject, pathPose, scenePath } from "./capture.mjs";
import { parseArgs } from "./run.mjs";

const scene = {
  nodes: [
    { id: "p", name: "BenchPath", components: [{ type: "engine.Transform", data: { position: [1, 0, 0] } }] },
    { id: "a", name: "Waypoint 00", parent: "p", components: [{ type: "engine.Transform", data: { position: [0, 2, 0] } }] },
    { id: "b", name: "Waypoint 01", parent: "p", components: [{ type: "engine.Transform", data: { position: [0, 2, 10] } }] },
    { id: "x", name: "Other", components: [] },
  ],
};

test("the path is BenchPath's children in order, in world space", () => {
  assert.deepEqual(scenePath(scene), [[1, 2, 0], [1, 2, 10]]);
  assert.equal(scenePath({ nodes: [] }), null);
});

test("a path frame's pose: along the spline, looking ahead along it", () => {
  const points = scenePath(scene);
  const start = pathPose(points, 0, 101);
  assert.deepEqual(start.at, [1, 2, 0]);
  assert.equal(start.yaw, 0); // +Z
  assert.equal(Math.abs(start.pitch), 0);
  const end = pathPose(points, 100, 101);
  assert.deepEqual(end.at.map((v) => Math.round(v * 1e6) / 1e6), [1, 2, 10]);
  assert.equal(end.yaw, 0); // past the end it keeps looking the way the path went
});

test("the mip bias that cancels each mode's upscaler bias, within the setting's ±2", () => {
  assert.equal(cancellingMipBias("native"), 0);
  assert.equal(cancellingMipBias("nativeAA"), 0);
  assert.ok(Math.abs(cancellingMipBias("quality") - (Math.log2(1.5) + 1)) < 1e-12);
  assert.equal(cancellingMipBias("performance"), 2);
  assert.equal(cancellingMipBias("ultraPerformance"), 2);
});

test("--set reads numbers and booleans as such", () => {
  assert.deepEqual(parseSet("ssr=off,planarReflections=0,softShadows=false"), { ssr: "off", planarReflections: 0, softShadows: false });
  assert.throws(() => parseSet("ssr"));
});

test("the served project.json gets the tier fields on every tier, and graphics fields", () => {
  const text = JSON.stringify({ name: "x", graphics: { defaultTier: "High", tiers: [{ name: "High", ssr: "medium" }, { name: "Ultra" }] } });
  const p = JSON.parse(patchProject(text, { tier: { ssr: "off" }, graphics: { textureMipBias: 1 } }));
  assert.deepEqual(p.graphics.tiers.map((t) => t.ssr), ["off", "off"]);
  assert.equal(p.graphics.textureMipBias, 1);
  assert.equal(p.graphics.defaultTier, "High");
});

test("--capture's options, and the flags that need it", () => {
  const o = parseArgs(["--capture", "out", "--ssr-off", "--fog-off", "--at", "10,20", "--warm", "4", "--mip-bias0", "--set", "ssgi=off"]);
  assert.equal(o.how, "capture");
  assert.deepEqual(o.capture.at, [10, 20]);
  assert.equal(o.capture.warm, 4);
  assert.deepEqual(o.capture.toggles, ["ssr-off", "fog-off"]);
  assert.deepEqual(o.capture.set, { ssgi: "off" });
  assert.equal(o.capture.mipBias0, true);
  assert.deepEqual([o.page.tier, o.page.modes, o.page.size], ["High", "native,quality", "2560x1440"]);
  assert.throws(() => parseArgs(["--ssr-off"]), /belong to --capture/);
  assert.throws(() => parseArgs(["--capture", "out", "--at", "x"]), /--at/);
});
