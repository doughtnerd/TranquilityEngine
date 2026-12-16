// Tests for tools/nightcity-bench/profile.mjs (`run.mjs --cpu-profile`). Run: node --test tools/nightcity-bench/profile.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtPlayerKind, cleanSource, decodeMappings, formatSummary, groupOf, isMeasureStart, isReport, mapResolver, markPlayerKind, recordCpuProfile, remapProfile, summarizeHeap, summarizeProfile, wantedPlayerKind } from "./profile.mjs";

/** A call frame. */
const cf = (functionName, url = "", lineNumber = 0, columnNumber = 0) => ({ functionName, url, lineNumber, columnNumber, scriptId: "1" });

/**
 * A profile: root → frame → render → (drawMesh, sync); render recursing once into itself; plus idle, GC and program.
 * Samples (each 1 ms): drawMesh ×4, sync ×2, render (self) ×1, the inner render ×1, idle ×3, GC ×1, program ×1.
 */
function profile() {
  const nodes = [
    { id: 1, callFrame: cf("(root)"), children: [2, 8, 9, 10] },
    { id: 2, callFrame: cf("frame", "http://x/assets/myco.js", 10), children: [3] },
    { id: 3, callFrame: cf("render", "http://x/assets/r.js", 20), children: [4, 5, 6] },
    { id: 4, callFrame: cf("drawMesh", "http://x/assets/b.js", 30), children: [] },
    { id: 5, callFrame: cf("sync", "http://x/assets/r.js", 40), children: [] },
    { id: 6, callFrame: cf("render", "http://x/assets/r.js", 20), children: [] },
    { id: 8, callFrame: cf("(idle)"), children: [] },
    { id: 9, callFrame: cf("(garbage collector)"), children: [] },
    { id: 10, callFrame: cf("(program)"), children: [] },
  ];
  const samples = [4, 4, 4, 4, 5, 5, 3, 6, 8, 8, 8, 9, 10];
  return { nodes, startTime: 0, endTime: samples.length * 1000, samples, timeDeltas: samples.map(() => 1000) };
}

test("the measured frames' start and the report are recognised from the page's console lines", () => {
  assert.equal(isMeasureStart("[nightcity-bench] native: frame 0 / 1800"), true);
  assert.equal(isMeasureStart("[nightcity-bench] performance: frame 0 / 120"), true);
  assert.equal(isMeasureStart("[nightcity-bench] native: frame 300 / 1800"), false);
  assert.equal(isMeasureStart("[nightcity-bench] native: warming up"), false);
  assert.equal(isReport('[nightcity-bench] {"version":1}'), true);
  assert.equal(isReport("[nightcity-bench] native: frame 0 / 1800"), false);
});

test("self time is a function's own samples; total counts it once per sample however deep it recurses", () => {
  const s = summarizeProfile(profile());
  const fn = (name) => s.functionsBySelf.find((e) => e.name === name);
  assert.equal(s.jsMs, 8);
  assert.equal(s.idleMs, 3);
  assert.equal(s.gcMs, 1);
  assert.equal(s.programMs, 1);
  assert.equal(fn("drawMesh").self, 4);
  assert.equal(fn("sync").self, 2);
  // render: one sample of its own at each depth, so 2 self; under it, every sample but the idle, GC and program ones.
  assert.equal(fn("render").self, 2);
  assert.equal(fn("render").total, 8);
  assert.equal(fn("frame").self, 0);
  assert.equal(fn("frame").total, 8);
  assert.deepEqual(s.functionsBySelf.slice(0, 3).map((e) => e.name), ["drawMesh", "render", "sync"]);
  assert.equal(s.functionsByTotal[0].total, 8);
  // Files: r.js holds render and sync (4 self); every JavaScript sample is under myco.js.
  const file = (f) => s.filesBySelf.find((e) => e.file === f);
  assert.equal(file("assets/r.js").self, 4);
  assert.equal(file("assets/r.js").total, 8);
  assert.equal(file("assets/myco.js").total, 8);
});

test("the last sample lasts the profile's mean sample", () => {
  const p = profile();
  p.timeDeltas = p.samples.map((_, i) => (i === 0 ? 0 : 2000)); // every sample 2 ms, the first delta 0
  p.endTime = p.samples.length * 2000;
  const s = summarizeProfile(p);
  assert.equal(s.functionsBySelf.find((e) => e.name === "drawMesh").self, 8);
  assert.equal(s.idleMs, 6); // the last idle sample: the mean, 2 ms
});

test("source files are grouped: engine, plugins, samples, Babylon, three, Rapier, other packages", () => {
  assert.equal(groupOf("src/engine/render/babylon/meshes.ts"), "engine");
  assert.equal(groupOf("src/plugins/water/runtime/index.ts"), "plugins");
  assert.equal(groupOf("src/player/main.ts"), "src (other)");
  assert.equal(groupOf("project/scripts/behaviors/NeonSign.js"), "sample scripts");
  assert.equal(groupOf("node_modules/@babylonjs/core/scene.js"), "babylon");
  assert.equal(groupOf("node_modules/three/build/three.module.js"), "three");
  assert.equal(groupOf("node_modules/@dimforge/rapier3d-compat/rapier.js"), "rapier");
  assert.equal(groupOf("node_modules/howler/dist/howler.js"), "howler");
  assert.equal(groupOf(""), "(native)");
  assert.equal(cleanSource("../../src/engine/core/World.ts"), "src/engine/core/World.ts");
  assert.equal(cleanSource("../../node_modules/@babylonjs/core/scene.js"), "node_modules/@babylonjs/core/scene.js");
  assert.equal(cleanSource("http://127.0.0.1:4000/assets/myco-abc.js"), "assets/myco-abc.js");
});

test("source maps: VLQ mappings decode, and call frames move to their original sources", () => {
  // "AAAA": [0,0,0,0]; "IAEAA": col +4, line +2, name 0; ";": next line; "ECCCC": col 2, source +1, line +1, col +1, name +1.
  const lines = decodeMappings("AAAA,IAEAA;ECCCC");
  assert.deepEqual(lines[0], [[0, 0, 0, 0], [4, 0, 2, 0, 0]]);
  assert.deepEqual(lines[1], [[2, 1, 3, 1, 1]]);
  const dir = mkdtempSync(join(tmpdir(), "nc-profile-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets/r.js.map"), JSON.stringify({ version: 3, sources: ["../../src/engine/a.ts", "../../node_modules/@babylonjs/core/scene.js"], names: ["x", "render"], mappings: "AAAA,IAEAA;ECCCC" }));
  const resolve = mapResolver([join(dir, "missing"), dir]);
  assert.deepEqual(resolve(cf("t", "http://x/assets/r.js", 1, 5)), { source: "../../node_modules/@babylonjs/core/scene.js", line: 3, column: 1, name: "render" });
  assert.deepEqual(resolve(cf("t", "http://x/assets/r.js", 0, 6)), { source: "../../src/engine/a.ts", line: 2, column: 0, name: "x" });
  assert.equal(resolve(cf("t", "http://x/assets/none.js", 0, 0)), null);
  const p = { nodes: [{ id: 1, callFrame: cf("t", "http://x/assets/r.js", 1, 5) }, { id: 2, callFrame: cf("drawMesh", "http://x/assets/r.js", 0, 1) }] };
  remapProfile(p, resolve);
  // A minified name (two letters or fewer) takes the source's; a real one stays.
  assert.deepEqual(p.nodes[0].callFrame, { ...cf("render", "node_modules/@babylonjs/core/scene.js", 3, 1), scriptId: "1" });
  assert.deepEqual(p.nodes[1].callFrame, { ...cf("drawMesh", "src/engine/a.ts", 0, 0), scriptId: "1" });
});

test("allocations: bytes by function and group, and the rate over the profile's span", () => {
  const heap = { head: { callFrame: cf("(root)"), selfSize: 0, children: [
    { callFrame: cf("makeList", "src/engine/render/x.ts", 4), selfSize: 3000, children: [{ callFrame: cf("Vec", "node_modules/@babylonjs/core/m.js", 1), selfSize: 1000, children: [] }] },
  ] } };
  const h = summarizeHeap(heap, 2000);
  assert.equal(h.bytes, 4000);
  assert.equal(h.bytesPerSecond, 2000);
  assert.deepEqual(h.functions.map((f) => [f.name, f.bytes]), [["makeList", 3000], ["Vec", 1000]]);
  assert.deepEqual(h.groups, [{ group: "engine", bytes: 3000 }, { group: "babylon", bytes: 1000 }]);
});

test("the printed summary has the totals, the tables and per-frame figures", () => {
  const s = summarizeProfile(profile());
  const text = formatSummary(s, { frames: 4, heap: summarizeHeap({ head: { callFrame: cf("(root)"), selfSize: 2048, children: [] } }, s.spanMs), top: 5 });
  assert.match(text, /JavaScript 8 ms \(2\.00 ms\/frame\), GC 1 ms/);
  assert.match(text, /top 5 functions by self time\n.*\n\s+4\.0\s+50\.0\s+4\.0\s+drawMesh/);
  assert.match(text, /top 5 files by total time/);
  assert.match(text, /0\.5 KB\/frame/);
});

test("the player's kind: release unless the profiling build's note is newer than the player", () => {
  assert.equal(wantedPlayerKind({ MYCO_PLAYER_PROFILE: "1" }), "profile");
  assert.equal(wantedPlayerKind({}), "release");
  const dist = mkdtempSync(join(tmpdir(), "nc-dist-"));
  mkdirSync(join(dist, "player"));
  writeFileSync(join(dist, "player/player.html"), "");
  assert.equal(builtPlayerKind(dist), "release");
  markPlayerKind(dist, "profile");
  utimesSync(join(dist, "player/player.html"), new Date(1000), new Date(1000));
  assert.equal(builtPlayerKind(dist), "profile");
  // `npm run build:player` afterwards: the player is newer than the note.
  utimesSync(join(dist, "player/player.html"), new Date(), new Date(Date.now() + 60_000));
  assert.equal(builtPlayerKind(dist), "release");
});

test("recording starts at the first measured frame and stops at the report, then writes both profiles", async () => {
  const sent = [];
  const listeners = [];
  const session = {
    async send(method) {
      sent.push(method);
      if (method === "Profiler.stop") return { profile: profile() };
      if (method === "HeapProfiler.stopSampling") return { profile: { head: { callFrame: cf("(root)"), selfSize: 0, children: [] } } };
      return {};
    },
  };
  const page = { on: (e, f) => e === "console" && listeners.push(f), context: () => ({ newCDPSession: async () => session }) };
  const say = (text) => listeners.forEach((f) => f({ text: () => text }));
  const dir = mkdtempSync(join(tmpdir(), "nc-rec-"));
  const logs = [];
  const rec = recordCpuProfile(page, join(dir, "p.cpuprofile"), { log: (l) => logs.push(l) });
  say("[nightcity-bench] native: warming up");
  assert.deepEqual(sent, []);
  say("[nightcity-bench] native: frame 0 / 300");
  say("[nightcity-bench] native: frame 300 / 300");
  say('[nightcity-bench] {"version":1}');
  const { summary } = await rec.finish({ modes: { native: { samples: 4 } } });
  assert.deepEqual(sent, ["Profiler.enable", "Profiler.setSamplingInterval", "HeapProfiler.enable", "HeapProfiler.startSampling", "Profiler.start", "Profiler.stop", "HeapProfiler.stopSampling"]);
  assert.equal(summary.jsMs, 8);
  assert.match(logs.join("\n"), /2\.00 ms\/frame/);
  assert.match(logs.at(-1), /p\.cpuprofile/);
});
