// Tests for seam.mjs: the pairing of a load's two sides, the result file's shape, the picture comparison and the criteria
// lines from synthetic reports (a lower, an equal and a higher case, and a missing stat). No wall clock.
// Run: node --test tools/render-core-proof/seam.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { benchQuery, parseArgs } from "../nightcity-bench/run.mjs";
import { benchArgv, parseProofArgs, seamQuery, windowFrames } from "./lib.mjs";
import { validate } from "./schema.mjs";
import { context } from "./fixtures.mjs";
import { CPU_NOISE_MS, GPU_TOLERANCE_MS, buildSeamResult, compareImages, criteria, criteriaLines, effectSeen, isBlank, pictureOf, seamRow, unitDifferences, validateSeam } from "./seam.mjs";

/** `units` paired units of `perUnit` frames per side; each side's columns are constant per unit through `value(side, unit)`. */
function sideSlot(side, units, perUnit, columns) {
  const unit = [], pair = [];
  const cols = Object.fromEntries(Object.keys(columns).map((k) => [k, []]));
  for (let u = 0; u < units; u++) {
    for (let j = 0; j < perUnit; j++) {
      unit.push(u);
      pair.push(Math.floor(u / 2));
      for (const [k, fn] of Object.entries(columns)) cols[k].push(fn(side, u, j));
    }
  }
  return { frames: unit.length, excluded: 0, pair, unit, columns: cols, passMs: { "shadow cascade": cols.shadowPassMs ?? [] } };
}

/** A seam report: `delta` ms change of each stat on the on side (cpu, shadow pass, gpu), draw calls changed by `calls`. */
/** `seamMs`: the on side's seam stat per frame, a number or `(unit, frame) => ms` (0: no seam ran in that frame). */
function report({ units = 8, perUnit = 10, cpu = 0, shadow = 0, gpu = 0, calls = 0, arms = "ab", gpuNull = false, seamStat = null, seamMs = 0.04, wobble = 0, flip = ["cascades"], hold = [] } = {}) {
  const on = (side) => (side === "on" ? 1 : 0);
  const columns = {
    cpuMs: (s, u, j) => 8 + cpu * on(s) + (u % 3) * wobble + j * 0.001,
    frameMs: () => 16.7,
    syncMs: () => 1,
    prepareMs: () => 2,
    passesMs: (s) => 4 + cpu * on(s),
    submitMs: () => 0.5,
    drawListsMs: () => 1,
    gpuMs: gpuNull ? () => null : (s) => 10 + gpu * on(s),
    shadowPassMs: gpuNull ? () => null : (s) => 1.5 + shadow * on(s),
    passTotalMs: gpuNull ? () => null : (s) => 10 + gpu * on(s),
    drawCalls: (s) => 1200 + calls * on(s),
    triangles: (s) => 5e6 + calls * 1000 * on(s),
    ...(seamStat ? { [seamStat]: (s, u, j) => (s === "on" ? (typeof seamMs === "function" ? seamMs(u, j) : seamMs) : 0) } : {}),
  };
  return {
    version: 2, bench: "seam", implemented: true, flip, hold, path: "BenchPath", scene: "main", tier: "Low", upscaling: "nativeAA", dynamic: false, size: [1920, 1080],
    backend: "webgpu", adapter: { vendor: "amd", architecture: "rdna", description: "Radeon 8060S", webgl: "", fallback: false }, software: false,
    arms, shadows: null, cascadesAtCreation: true, settled: true, warmupFrames: 180, warmup: 120, settle: 5, block: 30, cold: 1, pairs: 4, framesPerPair: 240, pathFrames: 900,
    crossOriginIsolated: true, shadowPasses: gpuNull ? [] : ["shadow cascade"], statKeys: ["cpuMs", "gpuMs"], coreStats: seamStat ? [seamStat] : [],
    missing: { coreSeamMs: "no public stat", casterKinds: "not public" }, captures: [],
    slots: { off: sideSlot("off", units, perUnit, columns), on: sideSlot("on", units, perUnit, columns) },
  };
}

const image = (w, h, fill) => ({ width: w, height: h, channels: 3, data: Uint8Array.from({ length: w * h * 3 }, (_, i) => fill(i)) });
const goodPicture = { ok: true, why: null, onVsOff: { mae: 0.2, share: 0.01 }, baseline: { mae: 0.3, share: 0.02 } };

function runsOf(r, count = 3, picture = goodPicture) {
  return Array.from({ length: count }, (_, k) => ({ report: r, file: `raw/run-${k}.json`, idle: { level: "ok", busyCores: 0.3, message: "idle" }, busy: { msPerFrame: 12.5, fraction: 0.7 }, picture }));
}
const resultOf = (r, picture) => buildSeamResult({ ...context(3), label: "seam-ab-Low-simd-1920x1080" }, runsOf(r, 3, picture));
const byId = (result) => Object.fromEntries(criteria(result).map((c) => [c.id, c]));

test("a paired unit's difference is the on block's p50 minus the off block's, and a load's is the p50 of its units'", () => {
  const rep = report({ cpu: -1 });
  assert.deepEqual(unitDifferences(rep, "cpuMs"), Array(8).fill(-1));
  const row = seamRow(rep);
  assert.equal(row.paired.cpuMs.p50, -1);
  assert.equal(row.paired.cpuMs.units, 8);
  assert.equal(row.sides.on.cpuMs.p50 - row.sides.off.cpuMs.p50, -1);
  // A unit with no frame on a side is left out; nulls are not values.
  rep.slots.on.columns.cpuMs[0] = null;
  assert.equal(unitDifferences(rep, "cpuMs").length, 8);
  const nullUnit = report();
  nullUnit.slots.on.columns.cpuMs = nullUnit.slots.on.columns.cpuMs.map((v, i) => (nullUnit.slots.on.unit[i] === 3 ? null : v));
  assert.equal(unitDifferences(nullUnit, "cpuMs").length, 7);
});

test("the result keeps check 1's shape with off as ts and on as core, says station seam, and carries the seam section", () => {
  const result = resultOf(report({ cpu: -1 }));
  assert.equal(result.station, "seam");
  const { seam: _seam, ...checkOne } = result;
  assert.deepEqual(validate({ ...checkOne, station: "core" }), []);
  assert.deepEqual(validateSeam(result), []);
  assert.equal(result.runs, 3);
  assert.equal(result.perRun.length, 3);
  assert.equal(result.seam.perRun.length, 3);
  assert.equal(result.paired.cpuMsP50.median, -1); // `core - ts` is on - off
  assert.equal(result.seam.paired.cpuMs.median, -1);
  assert.equal(windowFrames(runsOf(report())[0].report), 4 * 240);
  assert.deepEqual(Object.keys(result.seam.perRun[0]).sort(), ["captures", "cascadesAtCreation", "excluded", "file", "frames", "index", "paired", "picture", "seamTime", "settled", "sides", "threadBusy", "warmupFrames"]);
  assert.equal(result.seam.perRun[0].threadBusy.msPerFrame, 12.5);
  assert.deepEqual(result.seam.shadowPasses, ["shadow cascade"]);
  assert.deepEqual(validateSeam({ ...result, seam: { ...result.seam, perRun: [] } }).length > 0, true);
});

test("a lower CPU, no-higher passes and a picture within the baseline pass; the seam stat decides the seam line", () => {
  const withStat = resultOf(report({ cpu: -0.6, shadow: -0.4, gpu: -0.3, calls: -50, seamStat: "coreSeamMs" }));
  const c = byId(withStat);
  assert.equal(c.cpu.verdict, "PASS");
  assert.equal(c.passMsShadow.verdict, "PASS");
  assert.equal(c.passMsTotal.verdict, "PASS");
  assert.equal(c.gpu.verdict, "PASS");
  assert.equal(c.seam.verdict, "PASS");
  assert.equal(c.picture.verdict, "PASS");
  assert.match(c.cpu.text, /-0\.600 ms/);
});

test("a CPU that is not lower, a higher pass or GPU time, a seam over 0.1 ms and a worse picture fail", () => {
  const equalish = byId(resultOf(report({ cpu: -0.1, shadow: 0, gpu: 0, calls: -50 }))); // effect seen (draw calls), CPU not beyond the noise
  assert.equal(equalish.cpu.verdict, "FAIL");
  assert.equal(equalish.passMsShadow.verdict, "PASS"); // equal is "no higher"
  const higher = byId(resultOf(report({ cpu: 0.5, shadow: 0.3, gpu: 0.4, calls: 50 })));
  assert.equal(higher.cpu.verdict, "FAIL");
  assert.equal(higher.passMsShadow.verdict, "FAIL");
  assert.equal(higher.passMsTotal.verdict, "FAIL");
  assert.equal(higher.gpu.verdict, "FAIL");
  const slow = resultOf(report({ cpu: -1, seamStat: "coreSeamMs", seamMs: 0.12 }));
  assert.equal(byId(slow).seam.verdict, "FAIL");
  const worse = byId(resultOf(report({ cpu: -1 }), { ok: true, why: null, onVsOff: { mae: 0.9, share: 0.05 }, baseline: { mae: 0.3, share: 0.02 } }));
  assert.equal(worse.picture.verdict, "FAIL");
});

test("with no effect the criteria are not measurable yet, in an A/B and an A/A run, with the number beside them", () => {
  const ab = resultOf(report({ wobble: 0.01 }));
  assert.equal(effectSeen(ab.seam), false);
  for (const c of criteria(ab)) assert.equal(c.verdict, "not measurable yet", c.id);
  assert.match(byId(ab).cpu.text, /no visible effect/);
  const aa = resultOf(report({ arms: "aa", cpu: -2, calls: -50 }));
  for (const c of criteria(aa)) assert.equal(c.verdict, "not measurable yet", c.id);
  assert.match(byId(aa).cpu.text, /A\/A/);
  assert.ok(criteriaLines(aa)[0].includes("arms aa"));
});

test("a missing stat is not measurable yet whatever the others say, and the report names what cannot be read", () => {
  const result = resultOf(report({ cpu: -1, gpuNull: true, calls: -50 }));
  const c = byId(result);
  assert.equal(c.cpu.verdict, "PASS");
  assert.equal(c.gpu.verdict, "not measurable yet");
  assert.equal(c.passMsShadow.verdict, "not measurable yet");
  assert.equal(c.passMsTotal.verdict, "not measurable yet");
  assert.equal(c.seam.verdict, "not measurable yet");
  assert.match(c.seam.text, /no public stat/);
  const noPicture = byId(resultOf(report({ cpu: -1 }), { ok: false, why: "no capture of on", onVsOff: null, baseline: null }));
  assert.equal(noPicture.picture.verdict, "not measurable yet");
  const lines = criteriaLines(result).join("\n");
  assert.match(lines, /caster kinds each side drew: not readable/);
  assert.match(lines, /excluded for a shader or pipeline made/);
  assert.ok(CPU_NOISE_MS > 0 && GPU_TOLERANCE_MS > 0);
});

// Check 2's seam rule (ADR 0831): `coreSeamMs` is the frame's seams summed. How many ran in a frame (one, or two when
// seam 1 drew the core's movers) no public stat says, so one seam's time is bounded by the frame's: the line says so.
test("the seam line passes when the frame's seams, an upper bound for one, are at most 0.1 ms at p50 over the frames that ran one", () => {
  // Every fifth frame runs no seam (0): those frames are left out, not counted as 0.
  const rep = report({ cpu: -1, calls: -50, seamStat: "coreSeamMs", seamMs: (_u, j) => (j % 5 === 0 ? 0 : 0.03 + j * 0.001) });
  const result = resultOf(rep);
  assert.deepEqual(validateSeam(result), []);
  assert.deepEqual(result.seam.seamTime, { stat: "coreSeamMs", frames: 240, withSeam: 192, offWithSeam: 0, perFrame: { p50: 0.034, p99: 0.039 }, perSeam: { p50: 0.034, p99: 0.039, bound: "upper" } });
  const c = byId(result).seam;
  assert.equal(c.verdict, "PASS");
  assert.equal(c.value, 0.034);
  assert.match(c.rule, /one seam at most 0\.1 ms of CPU \(coreSeamMs/);
  assert.match(c.text, /per frame with a seam p50 0\.034 ms, p99 0\.039 ms \(192 of 240 frames on the on side ran one\)/); // three loads
  assert.deepEqual(result.seam.perRun[0].seamTime, { frames: 80, withSeam: 64, offWithSeam: 0, perFrame: { p50: 0.034, p99: 0.039 } });
  assert.match(c.text, /upper bound/);
  assert.match(c.text, /fail rule: over 0\.3 ms a seam, passes must move in groups/);
  assert.match(criteriaLines(result).join("\n"), /PASS\s+one seam at most 0\.1 ms/);
});

test("the seam line fails over 0.1 ms, and says when even two seams in the frame would be over the 0.3 ms fail rule", () => {
  const over = byId(resultOf(report({ cpu: -1, calls: -50, seamStat: "coreSeamMs", seamMs: 0.7 }))).seam;
  assert.equal(over.verdict, "FAIL");
  assert.match(over.text, /one seam is between 0\.350 and 0\.700 ms/);
  assert.match(over.text, /over the fail rule even if two seams ran: passes must move in groups/);
  assert.match(criteriaLines(resultOf(report({ cpu: -1, calls: -50, seamStat: "coreSeamMs", seamMs: 0.7 }))).join("\n"), /FAIL\s+one seam at most 0\.1 ms/);
});

test("the seam line fails on the upper bound when one seam may be within it: the line gives both bounds", () => {
  const near = byId(resultOf(report({ cpu: -1, calls: -50, seamStat: "coreSeamMs", seamMs: 0.15 }))).seam;
  assert.equal(near.verdict, "FAIL");
  assert.match(near.text, /one seam is between 0\.075 and 0\.150 ms/);
  assert.match(near.text, /how many ran in a frame, one or two, is not public/);
  assert.doesNotMatch(near.text, /over the fail rule/);
});

test("the seam line is not measurable yet when no frame on the on side ran a seam, or in an A/A run", () => {
  const none = byId(resultOf(report({ cpu: -1, calls: -50, seamStat: "coreSeamMs", seamMs: 0 }))).seam;
  assert.equal(none.verdict, "not measurable yet");
  assert.match(none.text, /no frame on the on side ran a seam/);
  const aa = byId(resultOf(report({ arms: "aa", seamStat: "coreSeamMs", seamMs: 0 }))).seam;
  assert.equal(aa.verdict, "not measurable yet");
});

test("the picture comparison: mean absolute error in levels and the share of pixels over 8 levels, blank captures refused", () => {
  const a = image(4, 4, () => 100);
  assert.deepEqual(compareImages(a, image(4, 4, () => 100)), { mae: 0, share: 0, pixels: 16 });
  const small = compareImages(a, image(4, 4, () => 104)); // 4 levels everywhere: under the 8
  assert.equal(small.mae, 4);
  assert.equal(small.share, 0);
  const some = compareImages(a, image(4, 4, (i) => (i < 12 ? 120 : 100))); // the first four pixels differ by 20 in every channel
  assert.equal(some.share, 0.25);
  assert.equal(some.mae, (12 * 20) / 48);
  assert.throws(() => compareImages(a, image(2, 2, () => 100)), /can't be compared/);
  assert.equal(isBlank(a), true);
  assert.equal(isBlank(image(4, 4, (i) => i % 7)), false);
  const noisy = image(4, 4, (i) => (i * 37) % 251);
  const p = pictureOf({ off: noisy, on: noisy, off2: noisy });
  assert.deepEqual(p.onVsOff, { mae: 0, share: 0 });
  assert.equal(pictureOf({ off: noisy, on: null, off2: noisy }).ok, false);
  assert.match(pictureOf({ off: noisy, on: a, off2: noisy }).why, /blank/);
});

test("the result says which switches flipped and which were held; the CPU line names the combined case; the criteria stay", () => {
  const plain = resultOf(report({ cpu: -1 }));
  assert.deepEqual(plain.seam.switches, { flip: ["cascades"], hold: [], combined: false, off: "Graphics.renderCore: extraction false, casterFeed false, cascades false", on: "Graphics.renderCore: extraction false, casterFeed false, cascades true" });
  assert.equal(byId(plain).cpu.rule, "renderer CPU lower (on - off, cpuMs p50)"); // today's line, unchanged
  assert.match(byId(plain).cpu.text, /model's estimate/);
  // A report from before `flip` and `hold` flipped cascades alone.
  const old = report({ cpu: -1 });
  delete old.flip;
  delete old.hold;
  assert.deepEqual(resultOf(old).seam.switches, plain.seam.switches);

  const all = resultOf(report({ cpu: -1.5, calls: -50, flip: ["extraction", "casterFeed", "cascades"] }));
  assert.deepEqual([all.seam.switches.flip, all.seam.switches.hold, all.seam.switches.combined], [["extraction", "casterFeed", "cascades"], [], true]);
  assert.equal(all.seam.switches.on, "Graphics.renderCore: extraction true, casterFeed true, cascades true");
  const c = byId(all);
  assert.equal(c.cpu.rule, "renderer CPU lower, the combined case: all three switches on - all off (cpuMs p50)");
  assert.equal(c.cpu.verdict, "PASS");
  assert.doesNotMatch(c.cpu.text, /model's estimate/);
  assert.deepEqual(criteria(all).map((x) => x.id), criteria(plain).map((x) => x.id));
  assert.match(criteriaLines(all)[0], /; flip all$/);
  assert.deepEqual(validateSeam(all), []);

  const held = resultOf(report({ cpu: -0.1, calls: -50, hold: ["extraction", "casterFeed"] }));
  assert.equal(held.seam.switches.off, "Graphics.renderCore: extraction true, casterFeed true, cascades false");
  assert.equal(held.seam.switches.on, "Graphics.renderCore: extraction true, casterFeed true, cascades true");
  assert.equal(byId(held).cpu.rule, "renderer CPU lower, cascades on - off, extraction and casterFeed held on (cpuMs p50)");
  assert.equal(byId(held).cpu.verdict, "FAIL");
  assert.match(criteriaLines(held)[0], /flip cascades, held on both sides extraction,casterFeed$/);

  const aa = resultOf(report({ arms: "aa", flip: ["extraction", "casterFeed", "cascades"] }));
  assert.match(aa.seam.switches.on, /extraction false, casterFeed false, cascades false \(an A\/A run/);
  // Loads that flipped other switches are not one result.
  assert.throws(() => buildSeamResult(context(2), [...runsOf(report(), 1), ...runsOf(report({ hold: ["extraction"] }), 1)]), /other switches/);
});

test("the seam's switches reach the page only when they are not cascades alone", () => {
  const o = parseProofArgs(["--station", "seam", "--tier", "High", "--shadows", "cascades", "--flip", "all"], "/repo");
  assert.match(seamQuery(o), /&arms=ab&flip=extraction,casterFeed,cascades$/);
  const h = parseProofArgs(["--station", "seam", "--hold", "extraction,casterFeed"], "/repo");
  assert.match(seamQuery(h), /&flip=cascades&hold=extraction,casterFeed$/);
  assert.match(seamQuery(parseProofArgs(["--station", "seam"], "/repo")), /&arms=ab$/);
});

test("the seam station's page flags reach the page: the bench runner's own, then block, cold and arms appended", () => {
  const o = parseProofArgs(["--station", "seam", "--tier", "Low", "--arms", "aa", "--block", "20", "--cold", "2"], "/repo");
  assert.equal(o.label, "seam-aa-Low-simd-1920x1080");
  const q = benchQuery(parseArgs(benchArgv(o)).page) + seamQuery(o);
  assert.match(q, /station=seam/);
  assert.match(q, /tier=Low/);
  assert.match(q, /frames=900/);
  assert.match(q, /pairs=4/);
  assert.match(q, /&block=20&cold=2&arms=aa$/);
  const high = parseProofArgs(["--station", "seam", "--tier", "High", "--shadows", "cascades"], "/repo");
  assert.match(benchQuery(parseArgs(benchArgv(high)).page), /shadows=cascades/);
});
