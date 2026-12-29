// The kinds' pure part: the idle wait an arm runs, its lines, the checks, the problems (Babylon's only) and the report's lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CORE_DRAWS_NOTE, checkExpect, drawComparison, drawWords, idleLine, idleSpec, kindLines, kindProblems, kindRecord, meets } from "./lib.mjs";

const KIND = {
  fixture: "static3d",
  what: "static blocks and HLOD proxies",
  idle: { stable: ["partition.active"], require: [{ key: "partition.loading", op: "==", value: 0 }, { key: "partition.hlodDrawn", op: "==", value: 4, arms: ["babylon"] }], frames: 30, bound: 900 },
  expect: [
    { key: "partition.active", op: "==", value: 2, says: "the near row" },
    { key: "lod.fade.level", op: "==", value: 0, step: "fade" },
    { key: "lod.fade.level", op: "==", value: 1, step: null },
  ],
};

test("meets: each comparison; an absent value meets nothing; an unknown one throws", () => {
  assert.equal(meets(2, "==", 2), true);
  assert.equal(meets(3, ">", 2), true);
  assert.equal(meets(2, ">=", 2), true);
  assert.equal(meets(1, "<", 2) && meets(2, "<=", 2) && meets(1, "!=", 2), true);
  assert.equal(meets(undefined, "!=", 2), false);
  assert.equal(meets(null, "<", 2), false);
  assert.throws(() => meets(1, "~", 1), /unknown comparison/);
});

test("idleSpec: the requirements for another arm are left out; no kind or no wait is null", () => {
  assert.deepEqual(idleSpec(KIND, "babylon").require.map((r) => r.key), ["partition.loading", "partition.hlodDrawn"]);
  assert.deepEqual(idleSpec(KIND, "core"), { stable: ["partition.active"], require: [{ key: "partition.loading", op: "==", value: 0 }], frames: 30, bound: 900 });
  const tiered = { idle: { require: [{ key: "counters.gpuCulledInstances", op: ">", value: 0, arms: ["core"], tier: "Occluded" }], frames: 1, bound: 9 } };
  assert.deepEqual(idleSpec(tiered, "core").require, [{ key: "counters.gpuCulledInstances", op: ">", value: 0, tier: "Occluded" }], "its tier goes with it");
  assert.deepEqual(idleSpec(tiered, "babylon").require, []);
  assert.equal(idleSpec(null, "core"), null);
  assert.equal(idleSpec({ fixture: "x" }, "core"), null);
});

test("idleLine: idle with its frames; not idle with every requirement unmet and key still moving", () => {
  assert.equal(idleLine("babylon", 0, "warm", { idle: true, frames: 42 }), "babylon load 1 warm: idle after 42 frame(s)");
  const line = idleLine("core", 1, "shadows scene", { idle: false, frames: 900, unmet: [{ key: "partition.loading", op: "==", value: 0, was: 1 }, { key: "crowds.agents", op: "==", value: 33, was: null }], moving: ["frame.clusters"], last: { "frame.clusters": 120 } });
  assert.equal(line, "core load 2 shadows scene: NOT IDLE after 900 frame(s) (the bound): partition.loading reads 1, wanted == 0; crowds.agents reads nothing, wanted == 33; frame.clusters still changing (120)");
});

test("checkExpect: a step's expectations only at that step, a null step's only at plain stations, the rest everywhere", () => {
  const plain = checkExpect(KIND, { "partition.active": 2, "lod.fade.level": 1 });
  assert.deepEqual(plain.map((c) => [c.key, c.value, c.ok]), [["partition.active", 2, true], ["lod.fade.level", 1, true]]);
  const fade = checkExpect(KIND, { "partition.active": 1, "lod.fade.level": 0 }, "fade");
  assert.deepEqual(fade.map((c) => [c.key, c.value, c.was, c.ok]), [["partition.active", 2, 1, false], ["lod.fade.level", 0, 0, true]]);
  assert.equal(fade[0].says, "the near row");
  assert.deepEqual(checkExpect(null, {}), []);
});

test("kindProblems: a wait at its bound on either arm, a fade not held, and Babylon's failed checks by name; the core's are recorded only", () => {
  const values = { "partition.active": 1, "lod.fade.level": 1 };
  const kinds = {
    fixture: "static3d",
    what: KIND.what,
    waits: [{ idle: true, line: "fine" }, { idle: false, line: "core load 1 warm: NOT IDLE after 900 frame(s) (the bound): partition.loading reads 1, wanted == 0" }],
    fades: [{ held: true }, { held: false, arm: "babylon", load: 1, reason: "the fade was first seen at 0.4300 (rank 7)" }],
    stations: [kindRecord(KIND, { arm: "babylon", load: 0, set: "colour", station: "scene" }, values), kindRecord(KIND, { arm: "core", load: 0, set: "colour", station: "scene" }, values)],
  };
  assert.deepEqual(kindProblems(kinds), [
    "static3d: core load 1 warm: NOT IDLE after 900 frame(s) (the bound): partition.loading reads 1, wanted == 0",
    "static3d: the fade step was not held on babylon load 2: the fade was first seen at 0.4300 (rank 7)",
    "static3d: Babylon did not draw static blocks and HLOD proxies as expected: load 1 colour scene: partition.active reads 1, wanted == 2 (the near row)",
  ]);
  assert.deepEqual(kindProblems(null), []);
});

test("kindLines: the kind, its waits, the phase, the fades, and each station's draws and checks; a plain fixture's draws", () => {
  const values = { "frame.drawCalls": 40, "frame.triangles": 9000, "frame.clusters": 180, "frame.clusterTriangles": 7000, "frame.clusterInstances": 2, "partition.active": 2, "lod.fade.level": 0 };
  const lines = kindLines({
    fixture: "impostor3d",
    what: "LOD groups and impostor cards",
    dither: { period: 64, phase: 0 },
    waits: [{ line: "babylon load 1 warm: idle after 12 frame(s)" }],
    fades: [{ arm: "babylon", load: 0, held: true, group: "fade", t: 0.3672, rank: 6, steps: 16, frames: 347 }],
    stations: [kindRecord(KIND, { arm: "babylon", load: 0, set: "colour", station: "scene@fade0.375", step: "fade" }, values), kindRecord(KIND, { arm: "core", load: 0, set: "colour", station: "scene" }, { "frame.drawCalls": 0, "frame.triangles": 0, "partition.active": 1 })],
  });
  assert.deepEqual(lines, [
    "Kind: impostor3d (LOD groups and impostor cards)",
    "  wait: babylon load 1 warm: idle after 12 frame(s)",
    "  captures taken at Time.frameCount 0 modulo 64 (a temporal dither of that period)",
    "  fade: babylon load 1: fade held at progress 0.3672 (dither rank 6 of 16) after 347 frame(s)",
    "  babylon load 1 colour scene@fade0.375: 40 draw calls, 9000 triangles, 180 clusters (7000 triangles, 2 instances); ok partition.active 2 == 2, ok lod.fade.level 0 == 0",
    "  core load 1 colour scene: 0 draw calls, 0 triangles; differs (recorded) partition.active 1 == 2, differs (recorded) lod.fade.level nothing == 1",
    "  core load 1 colour scene counters: not reported by this build (features.coreFrame.counters)",
  ]);
  const some = kindLines({ fixture: null, waits: [], fades: [], stations: [kindRecord(null, { arm: "core", load: 1, set: "shadows", station: "yaw15" }, { "counters.gpuCulledInstances": 0, "counters.meshesHeld": 4 })] });
  assert.equal(some[2], "  core load 2 shadows yaw15 counters: gpuCulledInstances 0, indirectDraws not reported, skinnedVertices not reported, terrainPatches not reported, terrainTiles not reported, clusterShadowInstances not reported, clusterShadowLayers not reported, meshesHeld 4, texturesLive not reported");
  assert.deepEqual(kindLines({ fixture: null, waits: [], fades: [], stations: [kindRecord(null, { arm: "babylon", load: 0, set: "colour", station: "scene" }, { "frame.drawCalls": 3, "frame.triangles": 12 })] }), ["Draws", "  babylon load 1 colour scene: 3 draw calls, 12 triangles"]);
  assert.deepEqual(kindLines(null), []);
  assert.equal(drawWords({}), "? draw calls, ? triangles");
});

test("the two renderers' draws at the same place, with how the core counts its indirect draws; a kind's own stations said", () => {
  const at = (arm, station, calls, triangles, load = 0) => kindRecord(null, { arm, load, set: "colour", station }, { "frame.drawCalls": calls, "frame.triangles": triangles });
  const kinds = {
    fixture: "clusters3d",
    what: "cluster meshes",
    ownStations: [{ name: "near", yaw: 0, pitch: 5, move: [0, 0, 12], says: "the first pages streamed" }],
    waits: [],
    fades: [],
    stations: [at("babylon", "scene", 40, 9000), at("core", "scene", 41, 12000), at("core", "near", 7, 70), at("babylon", "scene", 40, 9000, 1)],
  };
  assert.deepEqual(drawComparison(kinds), [{ load: 0, set: "colour", station: "scene", calls: [40, 41], triangles: [9000, 12000] }], "a place one side did not record is left out");
  const lines = kindLines(kinds);
  assert.equal(lines[1], "  station near: the first pages streamed (the camera moved 0, 0, 12 m, pitch 5°)");
  assert.equal(lines.at(-2), `  core vs Babylon draws (${CORE_DRAWS_NOTE}):`);
  assert.equal(lines.at(-1), "    load 1 colour scene: 41 vs 40 draw calls, 12000 vs 9000 triangles");
  assert.match(CORE_DRAWS_NOTE, /indirect draw as one.*upper bound/);
});
