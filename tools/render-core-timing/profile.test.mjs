import assert from "node:assert/strict";
import { test } from "node:test";
import { profileBabylon, profileCore, profileDraw, profileMeta } from "./fixtures.mjs";
import { buildProfile, countersOf, sharesOf } from "./profile.mjs";

const share = (s, part) => s.parts.find((p) => p.part.startsWith(part))?.share;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what ?? ""} ${a} is not ${b}`);
const total = (s) => s.parts.reduce((n, p) => n + p.share, 0);
const slotOf = (options) => profileCore(options).station.slots[0];

test("the shares of a frame whose parts are known, adding up to the whole", () => {
  const s = sharesOf(slotOf());
  near(share(s, "sync"), 0.1);
  near(share(s, "lists:"), 0.125);
  near(share(s, "the cascade planner"), 0.005);
  near(share(s, "the plan's remainder"), 0.12);
  near(share(s, "setup"), 0.05);
  near(share(s, "encoding: geometry"), 0.15);
  near(share(s, "encoding: shadow maps"), 0.05);
  near(share(s, "between"), 0.05);
  near(share(s, "queue.submit"), 0.05);
  near(share(s, "remainder"), 0.05);
  near(total(s), 1, "the total");
  near(s.early, 0.01);
  assert.equal(s.parts.filter((p) => p.group === "plan").length, 14, "twelve stages, the cascade planner, the remainder");
  assert.deepEqual([s.missing, s.problems, s.uncut], [[], [], 0]);
});

test("a share is a ratio of means over frames, a pass that ran in some counted over all", () => {
  const s = sharesOf(slotOf({ frames: 2, columns: { cpuMs: [2, 6], "profile.encode:tonemap/draw/finish": [null, 0.8] } }));
  near(share(s, "encoding: tone map"), 0.4 / 4);
  near(share(s, "lists:"), 0.5 / 4);
});

test("a build without the stages: the plan whole, said, and no 0 for a stage", () => {
  const s = sharesOf(slotOf({ stages: null, passUs: null }));
  near(share(s, "the plan, whole"), 0.5);
  assert.equal(s.parts.filter((p) => p.group === "plan").length, 1);
  assert.match(s.missing.join("\n"), /does not report the plan's stages/);
  assert.match(s.missing.join("\n"), /cascade planner's time/);
  near(total(s), 1);
});

test("one stage absent, or on some frames only, is named and stays in the remainder; a new one keeps its name", () => {
  const { stages } = { stages: { lists: 500, wind: 100 } };
  const s = sharesOf(slotOf({ stages, columns: { "profile.stage:cull": [200, null, 200, 200] } }));
  assert.equal(share(s, "cull"), undefined);
  assert.equal(s.missing.filter((m) => m.includes('"cull"')).length, 1);
  near(share(s, "wind"), 0.025);
  near(share(s, "the plan's remainder"), (2 - 0.5 - 0.1 - 0.02) / 4);
});

test("frames that could not be cut are left out and counted; with none cut there are no shares", () => {
  const some = sharesOf(slotOf({ frames: 2, columns: { cpuMs: [4, 400], "profile.setup": [0.2, null] } }));
  near(share(some, "sync"), 0.1);
  assert.match(some.problems[0], /1 of 2 sampled frames could not be cut/);
  const none = sharesOf(slotOf({ columns: { "profile.setup": [] } }));
  assert.equal(none.parts, null);
  assert.match(none.problems[0], /4 of 4/);
});

test("a label with no group keeps its own row and is a problem; a cut in the wrong place is one too", () => {
  const s = sharesOf(slotOf({ columns: { "profile.encode:fog/draw/scene": [0.1, 0.1, 0.1, 0.1] } }));
  near(share(s, "encoding: (no group) fog/draw/scene"), 0.025);
  assert.match(s.problems.join("\n"), /no group for .*fog\/draw\/scene/);
  const wrong = sharesOf(slotOf({ columns: { "profile.between": [1, 1, 1, 1] } }));
  assert.match(wrong.problems.join("\n"), /"remainder: after the last submit" came out at -15\.0 %/);
});

test("the counters' means; absent, or one absent, is said", () => {
  assert.equal(countersOf(slotOf()).values.meshesHeld, 40);
  assert.deepEqual(countersOf(slotOf()).missing, []);
  assert.match(countersOf(slotOf({ counters: null })).missing[0], /does not report the counters/);
  const one = countersOf(slotOf({ counters: { meshesHeld: 1 } }));
  assert.deepEqual(one.values, { meshesHeld: 1 });
  assert.equal(one.missing.length, 8);
});

test("a whole profile has no problem, and its draws are compared at the path frame", () => {
  const r = buildProfile(profileMeta(), [profileCore(), profileBabylon()]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.draws.length, 1);
  assert.equal(r.draws[0].groups.find((g) => g.name === "geometry").matched, 1);
  assert.deepEqual(r.drawn, { core: { width: 1920, height: 1080, scale: 1 }, babylon: { width: 1920, height: 1080, scale: 0.667 } });
});

const problemsOf = (launches, meta = profileMeta()) => buildProfile(meta, launches).problems.join("\n");

test("what could not be done is a problem in words", () => {
  assert.match(problemsOf([profileCore()]), /the babylon launch is missing/);
  assert.match(problemsOf([profileBabylon()]), /the core launch is missing: there are no shares/);
  const crashed = { ...profileCore(), station: null, problems: ["page.evaluate: Target crashed"] };
  assert.match(problemsOf([crashed, profileBabylon()]), /launch 1 \(core\): page\.evaluate: Target crashed/);
  const unwrapped = profileCore();
  unwrapped.station.profile.wrapped = unwrapped.station.profile.wrapped.filter((w) => w !== "GPUQueue.submit");
  assert.match(problemsOf([unwrapped, profileBabylon()]), /core: this browser has no GPUQueue\.submit to wrap/);
  assert.match(problemsOf([profileCore({ draws: [] }), profileBabylon()]), /core: path frame 120 was not recorded/);
  assert.match(problemsOf([profileCore({ draws: [profileDraw({ made: 2 })] }), profileBabylon()]), /path frame 120 made 2 shader/);
  assert.match(problemsOf([profileCore({ draws: [profileDraw({ passes: [] })] }), profileBabylon()]), /core: path frame 120 recorded no pass, no draw:/);
  assert.match(problemsOf([profileCore({ draws: [profileDraw({ drawCalls: 12 })] }), profileBabylon()]), /the wrappers saw 9 draws and Graphics\.frameStats\.drawCalls says 12/);
  assert.match(problemsOf([profileCore({ draws: [profileDraw({ clock: 22.5 })] }), profileBabylon()]), /clocks read 22\.500 s \(core\) and 22\.000 s/);
  const open = profileCore();
  open.station.crossOriginIsolated = false;
  assert.match(problemsOf([open, profileBabylon()], profileMeta({ isolation: false })), /not cross-origin isolated/);
});

/** Babylon's draws at the path frame with its geometry pass's indirect arguments found as `found` says. */
const babylonFinding = (found) => {
  const d = profileDraw({ babylon: true });
  Object.assign(d.passes[0], found);
  return profileBabylon({ draws: [d] });
};

test("indirect draws nothing was seen to write are a problem that names the arm, the pass and the counts", () => {
  const text = "babylon: path frame 120, pass geometry#: of 4 indirect draws, the arguments of 3 were read, 0 are the GPU's, and 1 nothing was seen to write: the draw table for this pass compares numbers of draws only for them; the recorder did not see the arguments written: Babylon may write them another way in this build";
  assert.ok(problemsOf([profileCore(), babylonFinding({ read: 3, gpu: 0, unseen: 1 })]).split("\n").includes(text));
  const core = profileDraw();
  Object.assign(core.passes[2], { read: 0, gpu: 0, unseen: 1 });
  assert.match(problemsOf([profileCore({ draws: [core] }), profileBabylon()]), /^core: path frame 120, pass geometry: of 1 indirect draws, .* the core may write/m);
});

test("no argument read in a mesh pass of Babylon's is a problem even when all look like the GPU's; one read is not", () => {
  assert.match(problemsOf([profileCore(), babylonFinding({ read: 0, gpu: 4, unseen: 0 })]), /babylon: path frame 120, pass geometry#: of 4 indirect draws, the arguments of 0 were read, 4 are the GPU's/);
  assert.equal(problemsOf([profileCore(), babylonFinding({ read: 1, gpu: 3, unseen: 0 })]), "");
  const vsm = profileDraw({ babylon: true });
  vsm.passes.push({ label: "vsm raster", kind: "render", count: 1, draws: 2, indirect: 2, read: 0, gpu: 2, unseen: 0, dispatches: 0, list: [[0, null, null, 2]] });
  assert.equal(problemsOf([profileCore(), profileBabylon({ draws: [vsm] })]), "", "the virtual shadow maps' draws are the GPU's by design");
});

test("an arm that recorded no pass, no draw or no submit says which", () => {
  const empty = { ...profileDraw({ passes: [] }), submits: 0 };
  assert.match(problemsOf([profileCore(), profileBabylon({ draws: [empty] })]), /^babylon: path frame 120 recorded no pass, no draw, no queue\.submit: /m);
  assert.match(problemsOf([profileCore({ draws: [{ ...profileDraw(), submits: 0 }] }), profileBabylon()]), /^core: path frame 120 recorded no queue\.submit: /m);
});

test("a compared group with draws on one side alone is a problem: a label changed", () => {
  const renamed = profileDraw({ babylon: true });
  renamed.passes[0].label = "[12|40] - gbufferPass0 - RenderPass";
  assert.match(problemsOf([profileCore(), profileBabylon({ draws: [renamed] })]), /only the core has draws in the group "geometry"/);
  const odd = profileDraw();
  odd.passes.push({ label: "fog/draw/scene", kind: "render", count: 1, draws: 0, indirect: 0, dispatches: 0, list: [] });
  assert.match(problemsOf([profileCore({ draws: [odd] }), profileBabylon()]), /no group for .*fog\/draw\/scene/);
});
