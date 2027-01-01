import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openExport, servedProject } from "./open.mjs";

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

test("an export is opened by the project it holds: a tier that is not in it is refused before a browser starts", async () => {
  const build = mkdtempSync(join(tmpdir(), "myco-open-"));
  try {
    mkdirSync(join(build, "project"));
    writeFileSync(join(build, "project", "project.json"), JSON.stringify({ graphics: { tiers: [{ name: "A" }] } }));
    await assert.rejects(openExport({ build, tier: "C", browser: "none", frame: "core", timeout: 1 }, { width: 8, height: 8 }), /no tier "C".*A/);
  } finally {
    rmSync(build, { recursive: true });
  }
});
