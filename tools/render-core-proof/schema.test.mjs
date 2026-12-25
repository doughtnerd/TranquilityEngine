// Tests for schema.mjs's `validate`, on results `buildResult` makes (lib.mjs) and on ones broken by hand.
// Run: node --test tools/render-core-proof/schema.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { buildResult } from "./lib.mjs";
import { nullPaths, validate, validateProfile } from "./schema.mjs";
import { context, runEntries } from "./fixtures.mjs";

const made = (options) => buildResult(context(2), runEntries(2, options));
const clone = (v) => JSON.parse(JSON.stringify(v));

test("a result built from two runs fits the schema", () => {
  assert.deepEqual(validate(made()), []);
});

test("a result without GPU time fits when it says why", () => {
  const r = made({ gpu: false });
  assert.equal(r.arms.ts.gpuMs, null);
  assert.deepEqual(validate(r), []);
  assert.match(r.nulls["arms.<arm>.gpuMs"], /timestamps/);
  assert.ok(nullPaths(r).includes("perRun[].arms.<arm>.gpuMs"));
});

test("a null with no reason is a problem", () => {
  const r = clone(made());
  delete r.nulls["perRun[].arms.<arm>.threadBusyMsPerFrame"];
  assert.deepEqual(validate(r), ["perRun[0].arms.ts.threadBusyMsPerFrame: is null with no reason in nulls[\"perRun[].arms.<arm>.threadBusyMsPerFrame\"]", "perRun[0].arms.core.threadBusyMsPerFrame: is null with no reason in nulls[\"perRun[].arms.<arm>.threadBusyMsPerFrame\"]", "perRun[1].arms.ts.threadBusyMsPerFrame: is null with no reason in nulls[\"perRun[].arms.<arm>.threadBusyMsPerFrame\"]", "perRun[1].arms.core.threadBusyMsPerFrame: is null with no reason in nulls[\"perRun[].arms.<arm>.threadBusyMsPerFrame\"]"]);
});

test("a null where the schema allows none is a problem", () => {
  const r = clone(made());
  r.perRun[0].arms.ts.cpuMs = null;
  assert.deepEqual(validate(r), ["perRun[0].arms.ts.cpuMs: is null"]);
});

test("a wrong type, a bad enum, a missing field and an extra field are each named", () => {
  const r = clone(made());
  r.tier = 5;
  r.armsMode = "xx";
  delete r.machine.cpu;
  r.extra = 1;
  const problems = validate(r);
  assert.ok(problems.includes("tier: is number, not a string"));
  assert.ok(problems.includes('armsMode: is "xx", not one of ab, aa, cc'));
  assert.ok(problems.includes("machine.cpu: is missing"));
  assert.ok(problems.includes("extra: is not in the schema"));
});

test("the profiler must be off, the version 4 or 5, the arms ts and core, and the runs counted", () => {
  const r = clone(made());
  r.profiler = "on";
  r.version = 2;
  r.runs = 5;
  r.arms.fast = r.arms.ts;
  const problems = validate(r);
  assert.ok(problems.includes('profiler: is "on", not "off"'));
  assert.ok(problems.includes("version: is 2, not one of 4, 5"));
  assert.ok(problems.includes("perRun has 2 runs, runs says 5"));
  assert.ok(problems.includes("arms.fast: is not an arm (ts or core)"));
});

test("the cold passes are recorded: a result without them, or with a fraction of a pass, is a problem", () => {
  assert.equal(made().fixed.cold, 1);
  const without = clone(made());
  delete without.fixed.cold;
  assert.deepEqual(validate(without), ["fixed.cold: is missing"]);
  const fraction = clone(made());
  fraction.fixed.cold = 0.5;
  assert.deepEqual(validate(fraction), ["fixed.cold: is 0.5, not a whole number"]);
  const negative = clone(made());
  negative.fixed.cold = -1;
  assert.deepEqual(validate(negative), ["fixed.cold: is -1, below 0"]);
  const none = clone(made());
  none.fixed.cold = 0;
  assert.deepEqual(validate(none), []);
});

/** A version 5 result as the proof's harness wrote it at version 4: the fields stage (b) added taken out. */
function asVersion4(r) {
  const v4 = clone(r);
  v4.version = 4;
  for (const k of ["sample", "stage", "switches"]) delete v4[k];
  const arm = (a) => {
    delete a.coreSeamMs;
    delete a.scale;
  };
  for (const run of v4.perRun) {
    arm(run.arms.ts);
    arm(run.arms.core);
    for (const k of ["gpuMsP50", "scaleP50", "coreSeamMsP50"]) delete run.diff[k];
  }
  arm(v4.arms.ts);
  arm(v4.arms.core);
  for (const k of ["gpuMsP50", "scaleP50", "coreSeamMsP50"]) delete v4.paired[k];
  v4.nulls = Object.fromEntries(Object.entries(v4.nulls).filter(([p]) => !/coreSeamMs|scale|gpuMsP50/.test(p)));
  return v4;
}

test("the proof's version 4 results still read: stage (b)'s fields are required from version 5 only", () => {
  const v4 = asVersion4(made());
  assert.deepEqual(validate(v4), []);
  // The same file claiming version 5 lacks what version 5 requires.
  const problems = validate({ ...v4, version: 5 });
  for (const field of ["sample", "stage", "switches", "perRun[0].arms.ts.coreSeamMs", "arms.core.scale", "perRun[1].diff.gpuMsP50", "paired.coreSeamMsP50"]) assert.ok(problems.includes(`${field}: is missing`), field);
});

test("version 5 carries the sample, the stage, the switches and stage (b)'s columns, and checks them", () => {
  const r = made();
  assert.equal(r.version, 5);
  assert.deepEqual(r.arms.ts.coreSeamMs, { p50: 0, p99: 0 });
  assert.deepEqual(r.arms.core.scale, { p50: 1 });
  assert.equal(r.paired.gpuMsP50.median, 0);
  const bad = clone(r);
  bad.stage = "c";
  bad.switches.lists = "extraction";
  assert.deepEqual(validate(bad), ['stage: is "c", not one of proof, b', "switches.lists: is string, not an array"]);
});

test("a non-finite number is not a number", () => {
  const r = clone(made());
  r.perRun[1].diff.cpuMsP50 = Number.NaN;
  assert.deepEqual(validate(r), ["perRun[1].diff.cpuMsP50: is number, not a finite number"]);
});

test("a result that is not an object has one problem", () => {
  assert.deepEqual(validate([]), ["the result is not an object"]);
});

test("validateProfile checks a profiled run's file the same way", () => {
  const profile = {
    schema: "render-core-proof-profile", version: 1, generated: "2026-12-23T12:00:00.000Z", label: "x", profiler: "on", armsMode: "cc", tier: "High", frames: 3600,
    commit: { sha: null, dirty: null }, cpuprofile: "profile-core.cpuprofile", method: "m",
    perPass: [{ task: "shadowPasses.ts: (anonymous):118", file: "src/engine/render/babylon/shadowPasses.ts", msPerFrame: 1.2, share: 0.3 }],
    frameGraphMsPerFrame: 4, outsideMsPerFrame: 2, nulls: { "commit.sha": "no git", "commit.dirty": "no git" },
  };
  assert.deepEqual(validateProfile(profile), []);
  assert.deepEqual(validateProfile({ ...profile, profiler: "off", armsMode: "ab" }), ['profiler: is "off", not "on"', 'armsMode: is "ab", not one of aa, cc']);
  assert.deepEqual(validateProfile({ ...profile, nulls: {} }), ['commit.sha: is null with no reason in nulls["commit.sha"]', 'commit.dirty: is null with no reason in nulls["commit.dirty"]']);
});
