// The worker build run's pure parts (lib.mjs). The browser part of worker-build.mjs is not run here.
// node --test tools/render-core-frame/worker-build/lib.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { CORE_WORKER_URL, FALLBACK_LINE, frameCount, installSwitches, largestBox, litShare, parseArgs, probe, problems, reportText } from "./lib.mjs";

/** The page functions are sent as source text: they must run with no outer name. */
const asSent = (fn) => new Function(`return (${fn.toString()})`)();

test("the command line: --build is required, numbers are checked, the defaults hold", () => {
  assert.throws(() => parseArgs([]), /--build DIR is required/);
  const o = parseArgs(["--build", "out/x"], "R");
  assert.equal(o.build, "out/x");
  assert.equal(o.out, "R/test-results/render-core-frame/worker-build");
  assert.equal(o.frames, 60);
  assert.equal(o.staticOnly, false);
  const p = parseArgs(["--build", "b", "--frames", "10", "--min-lit", "0.2", "--headless", "--static-only", "--browser", "chrome"]);
  assert.deepEqual([p.frames, p.minLit, p.headless, p.staticOnly, p.browser], [10, 0.2, true, true, "chrome"]);
  assert.throws(() => parseArgs(["--build", "b", "--frames", "many"]), /wants a number/);
  assert.throws(() => parseArgs(["--build", "b", "--min-lit", "2"]), /share from 0 to 1/);
  assert.throws(() => parseArgs(["--build", "b", "--what"]), /unknown option/);
  assert.throws(() => parseArgs(["--build"]), /wants a value/);
});

test("the switches are set the moment the player publishes __myco, and the report says so", () => {
  const g = {};
  asSent(installSwitches)(g, { frame: true, worker: true });
  assert.equal(g.__mycoWorkerBuildSwitch.set, false);
  const renderCore = { frame: false, worker: false, cascades: false };
  g.__myco = { Graphics: { renderCore } };
  assert.deepEqual(renderCore, { frame: true, worker: true, cascades: false });
  assert.deepEqual(g.__mycoWorkerBuildSwitch, { switches: { frame: true, worker: true }, set: true, error: null });
  assert.equal(g.__myco.Graphics.renderCore, renderCore);
});

test("an engine without the worker switch is reported, not thrown", () => {
  const g = {};
  asSent(installSwitches)(g, { frame: true, worker: true });
  g.__myco = { Graphics: { renderCore: { frame: false } } };
  assert.match(g.__mycoWorkerBuildSwitch.error, /no worker switch/);
  assert.equal(g.__mycoWorkerBuildSwitch.set, false);
});

test("the frame count and the probe read the public API only", () => {
  assert.equal(asSent(frameCount)({}), 0);
  const g = {
    crossOriginIsolated: false,
    __mycoWorkerBuildSwitch: { set: true },
    document: { querySelectorAll: () => [{ getBoundingClientRect: () => ({ width: 10, height: 10 }) }, { getBoundingClientRect: () => ({ width: 1280, height: 720 }) }] },
    __myco: {
      Time: { frameCount: 75 },
      Graphics: { renderCore: { frame: true, worker: true, note: "x" }, deviceState: "ready", frameStats: { backend: "webgpu", internalWidth: 1280, internalHeight: 720, outputWidth: 1280, outputHeight: 720, cpuMs: 1, frameMs: 16, drawCalls: 9, triangles: 100, gpuMs: 2 } },
    },
  };
  assert.equal(asSent(frameCount)(g), 75);
  const p = asSent(probe)(g);
  assert.equal(p.frames, 75);
  assert.deepEqual(p.switches, { frame: true, worker: true });
  assert.equal(p.frameStats.backend, "webgpu");
  assert.equal(p.frameStats.gpuMs, undefined);
  assert.equal(p.deviceState, "ready");
  assert.equal(largestBox(p.canvases), 1);
});

test("the largest box is the game's canvas; none with an area gives -1", () => {
  assert.equal(largestBox([]), -1);
  assert.equal(largestBox([{ width: 0, height: 5 }]), -1);
  assert.equal(largestBox([{ width: 2, height: 2 }, { width: 3, height: 1 }]), 0);
});

test("the lit share counts pixels with any colour channel over the threshold, alpha aside", () => {
  const black = { width: 2, height: 2, channels: 4, data: new Uint8Array([0, 0, 0, 255, 3, 3, 3, 255, 0, 0, 0, 255, 0, 0, 0, 255]) };
  assert.equal(litShare(black), 0);
  const some = { width: 2, height: 2, channels: 3, data: new Uint8Array([0, 0, 0, 0, 90, 0, 0, 0, 0, 200, 200, 200]) };
  assert.equal(litShare(some), 0.5);
  assert.equal(litShare({ width: 0, height: 0, channels: 3, data: new Uint8Array(0) }), 0);
});

test("the core's worker is found by its chunk's URL, and the engine's fallback lines are recognised", () => {
  assert.ok(CORE_WORKER_URL.test("http://127.0.0.1:5000/assets/coreWorker-DyV6Rm92.js"));
  assert.ok(!CORE_WORKER_URL.test("http://127.0.0.1:5000/assets/decoder.worker-hdBuKvtI.js"));
  assert.ok(FALLBACK_LINE.test("[myco] Graphics.renderCore.worker is on, and the core frame's worker could not start (x): this World's core frame draws on the page instead."));
  assert.ok(FALLBACK_LINE.test("[myco] Graphics.renderCore.frame is on, and this browser has no WebGPU: this World draws with Babylon.js, as it does with the switch off."));
});

const O = parseArgs(["--build", "b"]);
const passing = () => ({
  when: "t",
  build: "b",
  static: { ok: true, problems: [], facts: { worker: "assets/coreWorker-W.js", startedBy: ["assets/myco-M.js"], glue: "assets/myco_render-G.js", wasm: "assets/myco_render-M.wasm", closure: ["myco.js"] } },
  sizes: { "assets/coreWorker-W.js": 99492 },
  served: [{ path: "assets/myco_render-M.wasm", status: 200, type: "application/wasm" }],
  types: [],
  browser: "msedge 1",
  page: {
    url: "http://127.0.0.1:1/",
    frames: 80,
    switchSet: { set: true, error: null },
    switches: { frame: true, worker: true },
    workers: ["http://127.0.0.1:1/assets/coreWorker-W.js"],
    workerClosed: false,
    frameStats: { backend: "webgpu", internalWidth: 1280, internalHeight: 720, outputWidth: 1280, outputHeight: 720, cpuMs: 1, frameMs: 16, drawCalls: 9 },
    deviceState: "ready",
    consoleErrors: [],
    fallbacks: [],
    pageErrors: [],
    failedRequests: [],
    lit: 0.6,
    crossOriginIsolated: false,
  },
});

test("a run where everything held passes, and its report says so", () => {
  assert.deepEqual(problems(passing(), O), []);
  const text = reportText(passing(), O);
  assert.match(text, /worker chunk: assets\/coreWorker-W\.js \(99492 B\); started by assets\/myco-M\.js/);
  assert.match(text, /PASS: the export ran the core frame in its worker\./);
});

test("each failure is named: no worker, a closed worker, too few frames, a fallback, a black canvas, another backend", () => {
  const cases = [
    [(r) => (r.page.workers = []), /no core frame worker/],
    [(r) => (r.page.workerClosed = true), /worker closed/],
    [(r) => (r.page.frames = 3), /stepped 3 frames, wanted 60/],
    [(r) => r.page.fallbacks.push("page: [myco] Graphics.renderCore.worker is on, and ..."), /the engine fell back/],
    [(r) => (r.page.lit = 0), /the canvas is black/],
    [(r) => (r.page.lit = null), /could not be captured/],
    [(r) => (r.page.frameStats.backend = "none"), /backend is "none"/],
    [(r) => r.page.consoleErrors.push("worker coreWorker-W.js: boom"), /console error: worker coreWorker-W\.js: boom/],
    [(r) => (r.page.switchSet = null), /never set/],
    [(r) => (r.static.problems = ["no coreWorker chunk"]), /build: no coreWorker chunk/],
    [(r) => (r.types = ["assets/m.wasm is sent as \"application/octet-stream\""]), /serve\.mjs: assets\/m\.wasm/],
  ];
  for (const [spoil, want] of cases) {
    const r = passing();
    spoil(r);
    const found = problems(r, O);
    assert.ok(found.some((p) => want.test(p)), `${want} not in ${JSON.stringify(found)}`);
    assert.match(reportText(r, O), /\nFAIL\n$/);
  }
});

test("a static-only run judges the build and the server alone", () => {
  const o = parseArgs(["--build", "b", "--static-only"]);
  const r = passing();
  r.page = null;
  assert.deepEqual(problems(r, o), []);
  assert.match(reportText(r, o), /PASS \(static only/);
});
