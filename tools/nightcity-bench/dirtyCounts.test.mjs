// Tests for tools/nightcity-bench/dirtyCounts.mjs (`run.mjs --dirty-counts`). Run: node --test tools/nightcity-bench/dirtyCounts.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { dirtyOptions, mapStack } from "./dirtyCounts.mjs";
import { parseArgs } from "./run.mjs";

test("a counted key's stack moves to its sources, and keeps the script's name where there's no map", () => {
  const resolve = (f) => (f.url.endsWith("/assets/engine.js") ? { source: "../../src/engine/render/babylon/warmUp.ts", line: f.lineNumber, column: 0, name: "place" } : null);
  const key = "mesh._markSubMeshesAsLightDirty | myco.warm:a | set layerMask@http://127.0.0.1:5000/assets/babylon.js:10:4 < a@http://127.0.0.1:5000/assets/engine.js:41:7 < weird frame";
  assert.equal(mapStack(key, resolve), "mesh._markSubMeshesAsLightDirty | myco.warm:a | set layerMask (babylon.js:10) < place (src/engine/render/babylon/warmUp.ts:41) < weird frame");
  assert.equal(mapStack("pbr.rebuild:no-defines | m / mat | pass 3", resolve), "pbr.rebuild:no-defines | m / mat | pass 3");
});

test("--dirty-counts runs with --open, writes its own report, and takes its options only with it", () => {
  const o = parseArgs(["--open", "--tier", "Ultra", "--dirty-counts"]);
  assert.equal(o.how, "dirty");
  assert.match(o.out.replace(/\\/g, "/"), /test-results\/nightcity-dirty-counts\.json$/);
  assert.equal(o.page.tier, "Ultra");
  assert.equal(o.page.bench, "poses");
  assert.deepEqual(parseArgs(["--dirty-counts", "--open", "--count", "12", "--steady", "4"]).dirty, { ...dirtyOptions([]), frames: 12, steady: 4 });
  assert.throws(() => parseArgs(["--open", "--count", "12"]), /belongs to --dirty-counts/);
  assert.throws(() => parseArgs(["--serve", "--dirty-counts"]), /drop --serve/);
  assert.throws(() => parseArgs(["--dirty-counts", "--count", "3", "--steady", "3"]), /--count must be more than --steady/);
});
