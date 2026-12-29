import assert from "node:assert/strict";
import { test } from "node:test";
import { profileBabylon, profileCore, profileDraw, profileMeta } from "./fixtures.mjs";
import { buildProfile } from "./profile.mjs";
import { MOST_ROWS, profileText } from "./profileReport.mjs";

const textOf = (launches, meta = profileMeta()) => profileText(buildProfile(meta, launches));
const lastLine = (text) => text.trimEnd().split("\n").at(-1);

test("the first line says what its figures are, the last that nothing went wrong", () => {
  const text = textOf([profileCore(), profileBabylon()]);
  assert.match(text.split("\n")[0], /^# Render core profile \(F12\): nightcity, High\. Only the shares and the draws are this tool's: its wrappers cost time, so absolute times are F11's/);
  assert.equal(lastLine(text), "Problems: none.");
});

test("the shares, each part with its group's sum, and no millisecond anywhere", () => {
  const text = textOf([profileCore(), profileBabylon()]);
  assert.match(text, /\| \*\*sync of the World\*\* \| \*\*10\.0 %\*\* \|/);
  assert.match(text, /\| \*\*The plan\*\* \| \*\*50\.0 %\*\* \|/);
  assert.match(text, /\| \*\*The passes\*\* \| \*\*40\.0 %\*\* \|/);
  assert.match(text, /\| · lists: batching: the draw lists \| 12\.5 % \|/);
  assert.match(text, /\| · encoding: geometry \| 15\.0 % \|/);
  assert.match(text, /Counters, means a frame: gpuCulledInstances 120,/);
  assert.ok(!/\d ?(ms|µs)\b/.test(text), "no absolute time is printed");
});

test("the draws: a row a group, the extra ones explained and adding up", () => {
  const text = textOf([profileCore(), profileBabylon()]);
  assert.match(text, /### Path frame 120/);
  assert.match(text, /\| \*\*geometry\*\* \| 4 \(1\) \| 4 \(4\) \| 0 \| 1 \|/);
  assert.match(text, /\*\*geometry, 0:\*\* -1 the same instances, cut into a different number of draws; 0 the GPU decided how many instances: only the numbers of draws are compared; \+1 only the core draws it\./);
  assert.match(text, /\| 36 indices \| 1 \(5\) \| 2 \(3, 2\) \| -1 \| the same instances/);
  assert.match(text, /\| 90 indices \| 1 \(GPU\) \| 1 \(4\) \| 0 \|/);
  assert.match(text, /The core's passes with no pass of Babylon's beside them: instance cull 2 dispatches\./);
  assert.match(text, /Babylon's passes with no pass of the core's beside them: bloomDown#_# 1 draw\./);
});

test("how many indirect draws' arguments were read, for every pass that has some", () => {
  assert.match(textOf([profileCore(), profileBabylon()]), /Indirect draws whose arguments were read: core geometry 0 of 1 \(1 the GPU's\); Babylon geometry# 4 of 4; Babylon render# 1 of 1\./);
});

test("what a build does not report is said, never a 0", () => {
  const text = textOf([profileCore({ stages: null, passUs: null, counters: null }), profileBabylon()]);
  assert.match(text, /Not reported by this build, so not in the table:\n- this build does not report the plan's stages/);
  assert.match(text, /this build does not report the counters/);
  assert.match(text, /the plan, whole/);
  assert.ok(!text.includes("Counters, means"));
  assert.ok(!/occlusion/.test(text));
  assert.equal(lastLine(text), "Problems: none.", "an absent field is not a problem of the run");
});

test("a run with problems lists them and ends on their number; what was not measured says so", () => {
  const crashed = { ...profileCore(), station: null, problems: ["page.evaluate: Target crashed"] };
  const text = textOf([crashed, profileBabylon()]);
  assert.match(text, /NOT MEASURED: no sampled frame of the core could be cut/);
  assert.match(text, /Only Babylon's draws were recorded here: nothing is compared\./);
  assert.match(lastLine(text), /^Problems: 1, listed above\./);
  assert.match(textOf([{ ...crashed }, { ...profileBabylon(), station: null }]), /NOT MEASURED: no path frame's draws were recorded/);
});

test("a long list of leftovers is cut, and says how many are not shown", () => {
  const many = profileDraw();
  const pass = many.passes.find((p) => p.label.startsWith("gbuffer"));
  pass.list = Array.from({ length: MOST_ROWS + 5 }, (_, i) => [1, 3000 + 3 * i, 1, 1]);
  const text = textOf([profileCore({ draws: [many] }), profileBabylon()]);
  assert.match(text, /8 more meshes are in report\.json\./); // 30 of the core's and three of Babylon's
});

test("a held clock is said", () => {
  assert.match(textOf([profileCore(), profileBabylon()], profileMeta({ clock: "held" })), /at 20 s in both arms and stays there/);
});
