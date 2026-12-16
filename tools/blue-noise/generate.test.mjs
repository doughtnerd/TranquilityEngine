// The blue-noise generator (ADR 0783 §3): a permutation, deterministic, and the committed data is what it writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { noiseModule, voidAndCluster } from "./generate.mjs";

test("ranks every pixel once", () => {
  const r = voidAndCluster(16);
  assert.deepEqual([...r].sort((a, b) => a - b), Array.from({ length: 256 }, (_, i) => i));
});

test("writes the committed mask (run it again after changing it)", () => {
  const committed = readFileSync(new URL("../../src/engine/render/manyLights/noiseData.ts", import.meta.url), "utf8");
  assert.equal(noiseModule(voidAndCluster(64), 64), committed);
});
