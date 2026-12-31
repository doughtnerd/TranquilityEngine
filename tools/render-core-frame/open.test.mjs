import { test } from "node:test";
import assert from "node:assert/strict";
import { servedProject } from "./open.mjs";

test("the levels asked for are the served tier's own, and the page starts on it", () => {
  const project = { name: "p", graphics: { defaultTier: "A", platformDefaults: { desktop: "A" }, tiers: [{ name: "A", globalIllumination: "low" }, { name: "B", globalIllumination: "medium", manyLights: "medium" }] } };
  const before = structuredClone(project);
  const { graphics } = servedProject(project, { tier: "B", gi: "high", reflections: "off", manyLights: null });
  assert.deepEqual(graphics, { defaultTier: "B", autoDetect: false, tiers: [before.graphics.tiers[0], { name: "B", globalIllumination: "high", manyLights: "medium", tracedReflections: "off" }] });
  assert.deepEqual(project, before);
  assert.deepEqual(servedProject(project, { tier: null, gi: null }), before);
  assert.equal(servedProject(project, { gi: "high" }).graphics.tiers[0].globalIllumination, "high");
  assert.throws(() => servedProject(project, { tier: "C" }), /no tier "C".*A, B/);
});
