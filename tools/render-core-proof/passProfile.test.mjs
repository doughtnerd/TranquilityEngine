// Tests for passProfile.mjs: renderer CPU per frame-graph entry from a hand-built CPU profile.
// Run: node --test tools/render-core-proof/passProfile.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { attributePasses, entryLabel, selfTimes } from "./passProfile.mjs";

let nextId = 1;
/** A node of a `.cpuprofile`. */
function node(functionName, url, children = [], lineNumber = 0) {
  return { id: nextId++, callFrame: { functionName, url, lineNumber, columnNumber: 0 }, children: children.map((c) => c.id), _children: children };
}
/** A profile from a tree: each leaf-or-not node with `ms` of self time (a sample of 1 ms per ms, deltas 1000 µs). */
function profileOf(root, selfMs) {
  const nodes = [];
  const walk = (n) => {
    nodes.push({ id: n.id, callFrame: n.callFrame, children: n.children });
    n._children.forEach(walk);
  };
  walk(root);
  const samples = [];
  for (const [id, ms] of selfMs) for (let i = 0; i < ms; i++) samples.push(id);
  return { nodes, samples, timeDeltas: samples.map(() => 1000), startTime: 0, endTime: samples.length * 1000 };
}

const GRAPH = "node_modules/@babylonjs/core/FrameGraph/frameGraph.js";
const TASK = "node_modules/@babylonjs/core/FrameGraph/Tasks/task.js";
const SHADOW = "src/engine/render/babylon/shadowPasses.ts";
const SCENE = "src/engine/render/babylon/scenePasses.ts";

function tree() {
  nextId = 1;
  const draw = node("(anonymous)", SCENE, [], 41);
  const shadow = node("(anonymous)", SHADOW, [], 117);
  const sceneEntry = node("encode", SCENE, [draw], 10);
  const taskA = node("_execute", TASK, [shadow]);
  const taskB = node("_execute", TASK, [sceneEntry]);
  const exec = node("execute", GRAPH, [taskA, taskB]);
  const other = node("syncWorld", "src/engine/render/babylon/BabylonRenderer.ts", [], 5);
  const root = node("(root)", "", [exec, other]);
  const idle = node("(idle)", "");
  root.children.push(idle.id);
  root._children.push(idle);
  const selfMs = [[shadow.id, 30], [draw.id, 50], [sceneEntry.id, 10], [taskA.id, 4], [taskB.id, 6], [exec.id, 2], [other.id, 8], [idle.id, 100]];
  return { profile: profileOf(root, selfMs) };
}

test("selfTimes counts a sample until the next one", () => {
  const { profile } = tree();
  const self = selfTimes(profile);
  assert.equal([...self.values()].reduce((a, b) => a + b, 0), 210);
});

test("each first frame outside the frame graph's files under execute is a task entry, with its inclusive time", () => {
  const { profile } = tree();
  const r = attributePasses(profile, 10);
  assert.equal(r.roots, 1);
  assert.deepEqual(r.perPass.map((p) => [p.task, p.msPerFrame]), [["scenePasses.ts: encode:11", 6], ["shadowPasses.ts: (anonymous):118", 3]]);
  assert.equal(r.perPass[0].file, SCENE);
  assert.ok(Math.abs(r.perPass[0].share - 60 / 102) < 1e-9);
  // The frame graph's execute: 30 + 50 + 10 + 4 + 6 + 2 ms; its own loop's overhead is 4 + 6 + 2.
  assert.equal(r.frameGraphMsPerFrame, 10.2);
  assert.equal(r.overheadMsPerFrame, 1.2);
  // Outside: the sync's 8 ms (the idle 100 ms is not busy time).
  assert.equal(r.outsideMsPerFrame, 0.8);
});

test("a profile without the frame graph's execute says no loop was found", () => {
  nextId = 1;
  const only = node("syncWorld", "src/engine/render/babylon/BabylonRenderer.ts");
  const r = attributePasses(profileOf(only, [[only.id, 5]]), 5);
  assert.equal(r.roots, 0);
  assert.deepEqual(r.perPass, []);
  assert.equal(r.frameGraphMsPerFrame, null);
});

test("an entry is labelled by file, function and 1-based line", () => {
  assert.deepEqual(entryLabel({ functionName: "", url: "src/engine/render/babylon/postChain.ts", lineNumber: 9 }), { task: "postChain.ts: (anonymous):10", file: "src/engine/render/babylon/postChain.ts" });
  assert.equal(entryLabel({ functionName: "x", url: "", lineNumber: 0 }).file, null);
});
