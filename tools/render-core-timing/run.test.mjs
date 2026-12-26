import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, meta } from "./fixtures.mjs";
import { launchFile, main, pageLib, readLaunches, stationConfig } from "./run.mjs";
import { parseArgs } from "./args.mjs";

test("the page's lib is one object of self-contained functions", () => {
  const lib = new Function(`return ${pageLib()}`)();
  assert.deepEqual(Object.keys(lib).sort(), ["forwardOfQuaternion", "orbitOf", "planFrame", "poseAt", "warmSlot"]);
  assert.equal(lib.warmSlot(70, 60), 1);
});

test("a launch's station configuration: the arms by slot, the plan, the bench's path", () => {
  const o = parseArgs(["--build", "b", "--project", "samples/nightcity"]);
  const c = stationConfig(o, "ba");
  assert.deepEqual(c.arms, ["core", "babylon"]);
  assert.equal(c.pathNode, "BenchPath");
  assert.equal(c.fixedDt, 1 / 60);
  assert.equal(c.plan.block, 60);
  assert.deepEqual(stationConfig(o, "core").arms, ["core"]);
});

test("launch files sort in launch order and --report writes the report again from them", async () => {
  assert.equal(launchFile(3, "ab"), "launch-03-ab.json");
  const dir = mkdtempSync(join(tmpdir(), "render-core-timing-"));
  try {
    const launches = [launch("aa", { index: 1 }), launch("ab", { index: 2 }), launch("ba", { index: 3 }), launch("ba", { index: 4, seed: 4 }), launch("ab", { index: 5, seed: 5 }), launch("aa", { index: 6, seed: 6 })];
    for (const l of launches) writeFileSync(join(dir, launchFile(l.index, l.mode)), JSON.stringify(l));
    writeFileSync(join(dir, "run.json"), JSON.stringify(meta()));
    assert.deepEqual(readLaunches(dir).map((l) => l.index), [1, 2, 3, 4, 5, 6]);
    const log = console.log;
    console.log = () => {};
    let code;
    try {
      code = await main(["--report", dir]);
    } finally {
      console.log = log;
    }
    assert.equal(code, 0);
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
    assert.equal(report.inPage, true);
    assert.match(readFileSync(join(dir, "report.txt"), "utf8"), /recorded, not gated/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a usage error exits 2", async () => {
  const err = console.error;
  console.error = () => {};
  try {
    assert.equal(await main(["--bogus"]), 2);
  } finally {
    console.error = err;
  }
});
