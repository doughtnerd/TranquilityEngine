import assert from "node:assert/strict";
import { test } from "node:test";
import { timingProject } from "./project.mjs";

test("the tier is made the default with automatic detection off; the rest of the project is kept", () => {
  const project = { name: "x", bootstrap: { worlds: [{ name: "Main" }] }, graphics: { tiers: [{ name: "Low" }, { name: "High" }], defaultTier: "Low", autoDetect: true } };
  const r = timingProject(project, "High");
  assert.equal(r.refused, null);
  assert.equal(r.project.graphics.defaultTier, "High");
  assert.equal(r.project.graphics.autoDetect, false);
  assert.deepEqual(r.project.bootstrap, project.bootstrap);
  assert.equal(project.graphics.defaultTier, "Low", "the value given is not changed");
});

test("a project without tiers has the engine's; a tier it doesn't have is refused", () => {
  assert.equal(timingProject({}, "High").project.graphics.defaultTier, "High");
  assert.match(timingProject({ graphics: { tiers: [{ name: "Low" }] } }, "High").refused, /no tier "High"/);
});

test("platform defaults are left out (one would win over the default tier), with a note", () => {
  const r = timingProject({ graphics: { platformDefaults: { android: "Low" } } }, "High");
  assert.equal("platformDefaults" in r.project.graphics, false);
  assert.equal(r.notes.length, 2);
});
