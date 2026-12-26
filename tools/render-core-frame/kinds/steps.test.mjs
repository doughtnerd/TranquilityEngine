// A load's kind session on a stand-in page (fakePage.mjs): the waits recorded with their lines, each station's counters
// checked, the phase capture's source, and the fade step in order: the crossfade tier, the hold, the fade held, the
// capture filed under its label, the tier and the group put back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePage } from "./fakePage.mjs";
import { fadeLabel, kindSession, phaseCapture } from "./steps.mjs";
import { KIND as impostor3d } from "./impostor3d.mjs";
import { KIND as static3d } from "./static3d.mjs";

test("settle: the arm's wait, recorded with its line and logged; no kind, no wait", async () => {
  const partition = { loading: 1, cellsPending: 0, active: 0, loaded: 0, hlodLoaded: 6, hlodDrawn: 6 };
  const page = fakePage({ partition, onFrame: (p) => p.frames === 5 && Object.assign(partition, { loading: 0, active: 2 }) });
  const logged = [];
  const s = kindSession(static3d, { arm: "core", load: 0 }, (l) => logged.push(l));
  const r = await page.run(s.settle(page, "warm"));
  assert.equal(r.idle, true, "the core waits without Babylon's proxy count (hlodDrawn reads 6 here)");
  assert.deepEqual(logged, [`core load 1 warm: idle after ${r.frames} frame(s)`]);
  assert.equal(s.record.waits[0].where, "warm");
  const b = kindSession(static3d, { arm: "babylon", load: 1 }, () => {});
  const stuck = await page.run(b.settle(page, "shadows scene"), 2000);
  assert.equal(stuck.idle, false);
  assert.match(b.record.waits[0].line, /^babylon load 2 shadows scene: NOT IDLE after 900 frame\(s\) \(the bound\): partition.hlodDrawn reads 6, wanted == 4$/);
  assert.equal(await kindSession(null, { arm: "core", load: 0 }).settle(page, "warm"), null);
});

test("read: a station's counters and the kind's checks; a plain fixture's draws", async () => {
  const page = fakePage({ partition: { loading: 0, cellsPending: 0, active: 2, hlodDrawn: 4, loadFailures: 0 } });
  const s = kindSession(static3d, { arm: "babylon", load: 0 });
  const r = await s.read(page, "colour", "scene");
  assert.deepEqual(r.checks.map((c) => c.ok), [true, true, true, true]);
  assert.equal(s.record.stations.length, 1);
  const plain = await kindSession(null, { arm: "core", load: 1 }).read(page, "geometry", "yaw15");
  assert.deepEqual([plain.checks, plain.values["frame.drawCalls"], plain.station, plain.load], [[], 10, "yaw15", 1]);
});

test("phaseCapture: the source of captureAtPhase for the keys, the period and the phase", () => {
  const s = phaseCapture(["__mycoTargetCapture", "__mycoShadowCapture"], { period: 64, phase: 0 });
  assert.match(s, /^\(function captureAtPhase\(g, keys, period, phase\)/);
  assert.match(s, /\)\(globalThis, \["__mycoTargetCapture","__mycoShadowCapture"\], 64, 0\)$/);
  assert.equal(fadeLabel(impostor3d.fade), "fade0.375");
});

test("fade: the crossfade tier, the hold, the fade held, the capture filed as <station>@fade0.375, then the tier and group put back", async () => {
  const page = fakePage({ groups: [{ name: "mesh", level: 0 }, { name: "fade", level: 1, fadeDuration: 8 }, { name: "card", level: 1 }] });
  const order = [];
  const qualities = [];
  let q = "Harness";
  Object.defineProperty(page.engine.Graphics, "quality", { get: () => q, set: (v) => (qualities.push(v), (q = v)) });
  const s = kindSession(impostor3d, { arm: "babylon", load: 0 }, (l) => order.push(`log ${l}`));
  const captured = await page.run(
    s.fade(page, {
      set: "colour",
      station: { name: "scene", yaw: 0, pitch: 0 },
      tier: "Harness",
      fadeTier: "HarnessFade",
      hold: async () => order.push(`hold on ${q}`),
      wait: async () => order.push("wait"),
      capture: async (step) => (order.push(`capture ${step.label} at duration ${page.groups[1].fadeDuration}`), { station: `scene@${step.label}` }),
    }),
  );
  assert.deepEqual(captured, { station: "scene@fade0.375" });
  assert.deepEqual(qualities, ["HarnessFade", "Harness"]);
  assert.equal(order[0], "hold on HarnessFade");
  assert.equal(order[1], "wait");
  assert.match(order[2], /^log babylon load 1 colour scene before the fade \(on HarnessFade\): idle after 11 frame\(s\)$/, "the first frame has none before it to compare");
  assert.match(order[3], /^log babylon load 1 colour scene: fade held at fade progress 0\.3\d+ \(rank 6 of 16\)$/);
  assert.equal(order[4], "capture fade0.375 at duration 1000000000");
  assert.match(order[5], /^log babylon load 1 colour after the fade: idle/);
  assert.deepEqual([page.groups[1].forceLevel, page.groups[1].fadeDuration], [-1, 8]);
  assert.equal(s.record.fades[0].held, true);
  const fadeStation = s.record.stations.find((x) => x.step === "fade");
  assert.equal(fadeStation.station, "scene@fade0.375");
  assert.deepEqual(fadeStation.checks.filter((c) => c.key.startsWith("lod.")).map((c) => [c.key, c.value, c.ok]), [["lod.fade.level", 0, true]]);
});

test("fade: not held, nothing is captured and the group is still put back", async () => {
  const page = fakePage({ groups: [{ name: "fade", level: 1, fadeDuration: 8 }], realtimeStep: 1.9 });
  const s = kindSession({ ...impostor3d, idle: null }, { arm: "core", load: 1 });
  let captures = 0;
  const r = await page.run(s.fade(page, { set: "colour", station: { name: "scene" }, tier: "Harness", fadeTier: "HarnessFade", hold: async () => {}, wait: async () => {}, capture: async () => captures++ }));
  assert.equal(r, null);
  assert.equal(captures, 0);
  assert.equal(s.record.fades[0].held, false);
  assert.deepEqual([page.groups[0].forceLevel, page.groups[0].fadeDuration, page.engine.Graphics.quality], [-1, 8, "Harness"]);
  assert.equal(await kindSession(null, { arm: "core", load: 0 }).fade(page, {}), null);
});
