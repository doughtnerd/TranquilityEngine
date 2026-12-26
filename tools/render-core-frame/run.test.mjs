// run.mjs's pure parts: the command line, the load order, the file names, the page calls. The browser part is run by the
// coordinator (the brief: no browser here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, coreFileName, loadOrder, parseArgs, recompare, usage } from "./run.mjs";

test("the defaults: both arms, two loads each, two captures, two stations, both sets, the harness tier, the paused start", () => {
  const o = parseArgs(["--build", "out/pg"]);
  assert.equal(o.build, "out/pg");
  assert.deepEqual(o.arms, ["babylon", "core"]);
  assert.deepEqual([o.loads, o.captures, o.warm, o.hold, o.between], [2, 2, 30, 120, 30]);
  assert.deepEqual(o.stations.map((s) => s.name), ["scene", "yaw15"]);
  assert.deepEqual(o.sets, ["geometry", "colour"]);
  assert.equal(o.tier, "harness");
  assert.equal(o.pause, true);
  assert.equal(o.browser, "msedge");
  assert.match(o.out.replaceAll("\\", "/"), /test-results\/render-core-frame$/);
});

test("options and the usage errors", () => {
  const o = parseArgs(["--build", "b", "--arms", "core", "--loads", "3", "--captures", "1", "--stations", "scene,pitch-10", "--sets", "colour", "--tier", "Ultra", "--no-pause", "--headless", "--no-pngs", "--size", "640x360"]);
  assert.deepEqual([o.arms, o.loads, o.captures, o.sets, o.tier, o.pause, o.headless, o.pngs, o.size], [["core"], 3, 1, ["colour"], "Ultra", false, true, false, "640x360"]);
  assert.deepEqual(o.stations[1], { name: "pitch-10", yaw: 0, pitch: -10 });
  assert.throws(() => parseArgs([]), /--build DIR is required/);
  assert.throws(() => parseArgs(["--build", "b", "--arms", "three"]), /--arms wants some of babylon, core/);
  assert.throws(() => parseArgs(["--build", "b", "--sets", "post"]), /--sets wants some of geometry, colour/);
  assert.throws(() => parseArgs(["--build", "b", "--loads", "1", "--captures", "1"]), /two captures of an arm/);
  assert.throws(() => parseArgs(["--build", "b", "--size", "big"]), /WxH/);
  assert.throws(() => parseArgs(["--build", "b", "--frobnicate"]), /unknown option/);
  assert.match(usage(), /--stations LIST/);
});

test("--compare: no build, an output folder of its own, never the run it reads", () => {
  const o = parseArgs(["--compare", "test-results/render-core-frame"]);
  assert.equal(o.compare, "test-results/render-core-frame");
  assert.equal(o.build, null);
  assert.match(o.out.replaceAll("\\", "/"), /test-results\/render-core-frame-recompared$/);
  assert.equal(parseArgs(["--compare", "a", "--out", "b"]).out, "b");
  assert.throws(() => parseArgs(["--compare", "a", "--out", "a"]), /--out must not be the run --compare reads/);
  assert.throws(() => parseArgs(["--compare", "a", "--build", "b"]), /leave --build out/);
  assert.match(usage(), /--compare RUN_DIR/);
});

test("--compare over a folder with no report says so and exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "f6-recompare-"));
  try {
    const errors = [], was = console.error;
    console.error = (m) => errors.push(String(m));
    try {
      assert.equal(recompare(parseArgs(["--compare", dir, "--out", join(dir, "out")])), 2);
    } finally {
      console.error = was;
    }
    assert.match(errors.join("\n"), /has no readable report\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the arms' loads alternate, Babylon first", () => {
  assert.deepEqual(loadOrder(["babylon", "core"], 2), [{ arm: "babylon", load: 0 }, { arm: "core", load: 0 }, { arm: "babylon", load: 1 }, { arm: "core", load: 1 }]);
  assert.deepEqual(loadOrder(["core"], 2), [{ arm: "core", load: 0 }, { arm: "core", load: 1 }]);
});

test("a core target's file is the surface's; a name outside the harness's alphabet is refused", () => {
  assert.equal(coreFileName("gbuffer.normal"), "surface.gbuffer.normal.mtgt");
  assert.throws(() => coreFileName("../x"), /not a target name/);
});

test("a page call is the function's source applied to expressions of the page", () => {
  const f = (a, b) => a + b;
  assert.equal(new Function(`return ${call(f, "1", "2")};`)(), 3);
  assert.equal(call(f, "globalThis", '"x"'), `(${f.toString()})(globalThis, "x")`);
});
