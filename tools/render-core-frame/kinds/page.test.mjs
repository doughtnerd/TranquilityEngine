// The kinds' page functions against a stand-in page (fakePage.mjs), each run from its source text alone, as the page
// gets it: the counters read, the idle wait (idle, and its bound with the reason), the capture at a phase, the fade held.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePage } from "./fakePage.mjs";
import { captureAtPhase, endFade, fadeTo, kindStats, setQuality, waitIdle } from "./page.mjs";

const source = (f, ...args) => `(${f.toString()})(${args.join(", ")})`;
const E = "globalThis.__myco";

test("kindStats: the frame's draws, the partition's counters, the crowds summed, each LOD group's level and visibility", () => {
  const page = fakePage({
    groups: [{ name: "mesh", level: 0 }, { name: "card", level: 1, visibility: "lodCulled" }],
    crowds: [
      { running: true, count: 30, stats: { agents: 30, target: 33, byTier: new Uint32Array([0, 10, 0, 0, 20, 0]) } },
      { running: false, count: 0, stats: null },
    ],
    partition: { unloaded: 4, loading: 0, loaded: 0, active: 2, cellsPending: 0, hlodLoaded: 6, hlodDrawn: 4, loadFailures: 0, frameMs: 0.3 },
    stats: { clusters: 180, clusterTriangles: 9000, clusterInstances: 2 },
  });
  const { values, notes } = page.evaluate(source(kindStats, E));
  assert.deepEqual(notes, []);
  assert.equal(values["frame.drawCalls"], 10);
  assert.equal(values["frame.clusterTriangles"], 9000);
  assert.equal(values["frame.backend"], "webgpu");
  assert.equal(values["partition.active"], 2);
  assert.equal(values["partition.hlodDrawn"], 4);
  assert.equal(values["partition.frameMs"], undefined, "only the counters a settled partition holds still");
  assert.deepEqual([values["crowds.components"], values["crowds.running"], values["crowds.agents"], values["crowds.target"], values["crowds.tier1"], values["crowds.tier4"]], [2, 1, 30, 33, 10, 20]);
  assert.deepEqual([values["lod.mesh.level"], values["lod.card.level"], values["lod.card.visibility"]], [0, 1, "lodCulled"]);
  assert.equal(values["time.frameCount"], 0);
});

test("kindStats: no partition, no crowd plugin, no LODGroup class: those parts are left out, the last with a note", () => {
  const page = fakePage();
  page.engine.LODGroup = undefined;
  page.engine.getComponentClass = (name) => {
    throw new Error(`unknown component ${name}`);
  };
  const { values, notes } = page.evaluate(source(kindStats, E));
  assert.equal(Object.keys(values).some((k) => k.startsWith("partition.") || k.startsWith("crowds.") || k.startsWith("lod.")), false);
  assert.match(notes.join("\n"), /LODGroup component's class is not published/);
});

test("kindStats: the core's counters, from its part of the diagnostics or the worker surface's; none on Babylon's arm; a build without them says so", () => {
  const counters = { gpuCulledInstances: 42, indirectDraws: 0, meshesHeld: 7 };
  const read = (features) => {
    const { values, notes } = fakePage({ features }).evaluate(source(kindStats, E));
    return { counters: Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith("counters."))), notes: notes.filter((n) => n.includes("counters")) };
  };
  const found = { counters: { "counters.gpuCulledInstances": 42, "counters.indirectDraws": 0, "counters.meshesHeld": 7 }, notes: [] };
  assert.deepEqual(read({ coreFrame: { counters } }), found);
  assert.deepEqual(read({ coreFrame: { memory: {} }, coreWorker: { counters } }), found, "a worker's page half has no counters of its own");
  assert.deepEqual(read(null), { counters: {}, notes: [] });
  assert.deepEqual(read({ coreFrame: { memory: {} } }), { counters: {}, notes: ["this build does not report the core's counters (features.coreFrame.counters)"] });
});

test("waitIdle: a requirement of one tier is waited for on that tier alone", async () => {
  const spec = { stable: [], require: [{ key: "counters.gpuCulledInstances", op: ">", value: 0, tier: "Occluded" }], frames: 1, bound: 20 };
  const wait = async (quality) => {
    const counters = { gpuCulledInstances: 0 };
    const page = fakePage({ features: { coreFrame: { counters } }, onFrame: (p) => p.frames === 8 && quality === "Occluded" && (counters.gpuCulledInstances = 42) });
    page.engine.Graphics.quality = quality;
    const { idle, frames } = await page.run(page.evaluate(source(waitIdle, E, JSON.stringify(spec), kindStats)));
    return { idle, frames };
  };
  assert.deepEqual(await wait("Occluded"), { idle: true, frames: 8 });
  assert.deepEqual(await wait("Harness"), { idle: true, frames: 1 });
});

test("waitIdle: idle once the requirements hold and the stable keys stand still for the frames asked", async () => {
  const partition = { loading: 2, cellsPending: 1, active: 0, hlodDrawn: 0 };
  const page = fakePage({
    partition,
    onFrame: (p) => {
      if (p.frames === 20) Object.assign(partition, { loading: 0, cellsPending: 0, active: 2 });
      if (p.frames === 25) partition.hlodDrawn = 4;
    },
  });
  const spec = { stable: ["partition.active", "partition.hlodDrawn"], require: [{ key: "partition.loading", op: "==", value: 0 }, { key: "partition.active", op: "==", value: 2 }], frames: 10, bound: 100 };
  const r = await page.run(page.evaluate(source(waitIdle, E, JSON.stringify(spec), `(${kindStats})`)));
  assert.equal(r.idle, true);
  assert.equal(r.frames, 35, "frame 25 changed hlodDrawn; ten still frames after it");
  assert.equal(r.last["partition.hlodDrawn"], 4);
});

test("waitIdle: at the bound it gives up with the requirements not met and the keys still moving", async () => {
  const page = fakePage({ stats: { clusters: 0, clusterTriangles: 0 }, onFrame: (p) => (p.engine.Graphics.frameStats.clusters = p.frames) });
  const spec = { stable: ["frame.clusters"], require: [{ key: "frame.clusterTriangles", op: ">", value: 0 }, { key: "crowds.agents", op: "==", value: 33 }], frames: 5, bound: 40 };
  const r = await page.run(page.evaluate(source(waitIdle, E, JSON.stringify(spec), `(${kindStats})`)));
  assert.equal(r.idle, false);
  assert.equal(r.frames, 40);
  assert.deepEqual(r.unmet.map((u) => [u.key, u.was]), [["frame.clusterTriangles", 0], ["crowds.agents", null]], "a counter the page lacks is not met");
  assert.deepEqual(r.moving, ["frame.clusters"]);
});

test("captureAtPhase: arms in the callback before the frame whose count is the phase, stops or disarms after it", async () => {
  const calls = [];
  const page = fakePage();
  page.global.shadow = { arm: () => calls.push(["shadow.arm", page.engine.Time.frameCount]), stop: () => calls.push(["shadow.stop", page.engine.Time.frameCount]) };
  page.global.target = { arm: () => calls.push(["target.arm", page.engine.Time.frameCount]), disarm: () => calls.push(["target.disarm", page.engine.Time.frameCount]) };
  for (let i = 0; i < 70; i++) page.frame(); // frame count 70: the next frame at 0 modulo 64 is 128
  const r = await page.run(page.evaluate(source(captureAtPhase, "globalThis", JSON.stringify(["target", "shadow", "missing"]), "64", "0")));
  assert.deepEqual(calls, [["target.arm", 127], ["shadow.arm", 127], ["target.disarm", 128], ["shadow.stop", 128]]);
  assert.deepEqual([r.before, r.after], [127, 128]);
  assert.equal(r.waited, 56, "the callbacks at counts 71 to 126");
  const again = await page.run(page.evaluate(source(captureAtPhase, "globalThis", JSON.stringify(["target"]), "64", "0")));
  assert.equal(again.after % 64, 0);
});

test("captureAtPhase: a frame count that never comes to the phase (the clock stands) rejects", async () => {
  const page = fakePage({ onFrame: (p) => p.engine.Time.frameCount-- }); // the count stands still
  await assert.rejects(page.run(page.evaluate(source(captureAtPhase, "globalThis", "[]", "4", "3"))), /never came to 3 modulo 4/);
});

const FADE = { group: "fade", level: 0, duration: 16, fraction: 0.375, steps: 16, early: 0.25, freeze: 1e9, bound: 1800, tier: "HarnessFade" };

test("fadeTo: forced level and duration set, progress from the frame the level shows, frozen at the rank asked", async () => {
  const page = fakePage({ groups: [{ name: "fade", level: 1, fadeDuration: 8 }] });
  page.engine.Graphics.quality = "HarnessFade";
  const group = page.groups[0];
  const r = await page.run(page.evaluate(source(fadeTo, E, JSON.stringify(FADE))));
  assert.equal(r.held, true, r.reason);
  assert.equal(r.rank, 6);
  assert.ok(16 * r.t >= 5.75 && 16 * r.t < 6.5, `16t = ${16 * r.t}`);
  assert.equal(group.forceLevel, 0);
  assert.equal(group.fadeDuration, 1e9, "frozen");
  assert.deepEqual(r.notes, []);
  // 5.75 / 16 of 16 s at 60 frames a second: 345 frames after the first.
  assert.ok(Math.abs(r.frames - 347) <= 2, `${r.frames} frames`);
});

test("fadeTo: a level that never shows, a group not found, and a late frame are not held, with the reason", async () => {
  const stuck = fakePage({ groups: [{ name: "fade", level: 1 }] });
  Object.defineProperty(stuck.groups[0], "currentLevel", { get: () => 1 });
  const never = await stuck.run(stuck.evaluate(source(fadeTo, E, JSON.stringify({ ...FADE, bound: 30 }))));
  assert.equal(never.held, false);
  assert.match(never.reason, /never drew level 0 in 30 frames/);
  assert.match(never.notes.join(), /tier is Harness, not HarnessFade/);
  const none = await stuck.run(stuck.evaluate(source(fadeTo, E, JSON.stringify({ ...FADE, group: "other" }))));
  assert.match(none.reason, /no LODGroup on a node named other/);
  const late = fakePage({ groups: [{ name: "fade", level: 1 }], realtimeStep: 1.9 }); // frames of 1.9 s: 16t goes 5.7, then 7.6
  const r = await late.run(late.evaluate(source(fadeTo, E, JSON.stringify(FADE))));
  assert.equal(r.held, false);
  assert.match(r.reason, /past 0.375 \(rank 6\): a frame came late/);
});

test("endFade: the set's tier first, then two frames later the group's own settings back", async () => {
  const page = fakePage({ groups: [{ name: "fade", level: 1, forceLevel: 0, fadeDuration: 1e9 }] });
  page.engine.Graphics.quality = "HarnessFade";
  let seen = null;
  const promise = page.evaluate(source(endFade, E, JSON.stringify({ tier: "Harness", group: "fade", duration: 8 })));
  assert.equal(page.engine.Graphics.quality, "Harness");
  page.frame();
  seen = page.groups[0].forceLevel;
  const r = await page.run(promise);
  assert.equal(seen, 0, "the group waits for the tier");
  assert.deepEqual(r, { quality: "Harness", level: 1 });
  assert.deepEqual([page.groups[0].forceLevel, page.groups[0].fadeDuration], [-1, 8]);
});

test("setQuality sets the tier only when it differs", () => {
  const page = fakePage();
  let writes = 0;
  let q = "Harness";
  Object.defineProperty(page.engine.Graphics, "quality", { get: () => q, set: (v) => ((q = v), writes++) });
  assert.equal(page.evaluate(source(setQuality, E, '"Harness"')), "Harness");
  assert.equal(writes, 0);
  assert.equal(page.evaluate(source(setQuality, E, '"HarnessFade"')), "HarnessFade");
  assert.equal(writes, 1);
});
