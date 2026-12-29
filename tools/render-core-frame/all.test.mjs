// all.mjs: the options table, the command lines, a report read into rows, the summary and the exit code, on canned
// reports; the loop with a stand-in for spawn. Nothing is exported, built or drawn.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RUN_OPTIONS, exitCode, exportCommand, main, parseArgs, readReport, runCommand, runsOf, summaryText } from "./all.mjs";
import { FIXTURES } from "./fixtures/index.mjs";
import { fakePage } from "./kinds/fakePage.mjs";
import { kindRecord } from "./kinds/lib.mjs";
import { kindStats } from "./kinds/page.mjs";
import { reportText } from "./report.mjs";

const row = (target, status, extra = {}) => ({ station: "scene", set: "colour", camera: 0, target, status, ...extra });

/** A report.json of the shape run.mjs writes, as much of it as all.mjs reads. */
const report = (more = {}) => ({
  rows: [row("finish", "equal within §10.2 (i)"), row("finish", "above the noise floor", { station: "yaw10" }), row("finish", "equal within §10.2 (i)", { station: "yaw20" }), row("canvas", "missing on the core's side")],
  kinds: { stations: [] },
  problems: [],
  ...more,
});

const counted = () =>
  report({
    kinds: {
      stations: [
        { arm: "babylon", load: 0, set: "colour", station: "scene", values: { "frame.drawCalls": 7 } },
        { arm: "core", load: 0, set: "colour", station: "scene", values: { "frame.drawCalls": 9, "counters.indirectDraws": 3, "counters.gpuCulledInstances": 0 } },
        { arm: "core", load: 1, set: "colour", station: "scene", values: { "frame.drawCalls": 9, "counters.indirectDraws": 3, "counters.gpuCulledInstances": 0 } },
      ],
    },
  });

test("the options table: the fixtures of the GPU run's list that need more than one plain run", () => {
  for (const name of Object.keys(RUN_OPTIONS)) assert.ok(Object.hasOwn(FIXTURES, name), name);
  const args = (name) => runsOf(name).map((r) => r.args);
  assert.deepEqual(args("basic3d"), [[]]);
  assert.deepEqual(args("clustertangents3d"), [["--warm", "300"]]);
  assert.deepEqual(args("clustershadows3d"), [["--warm", "300"]]);
  assert.deepEqual(args("skinned3d"), [[], ["--stations", "yaw-19pitch-16,yaw-49pitch-12"]]);
  assert.deepEqual(args("terrain3d"), [[], ["--no-pause", "--warm", "90"]]);
  for (const name of Object.keys(FIXTURES)) assert.equal(new Set(runsOf(name).map((r) => r.name)).size, runsOf(name).length, name);
});

test("arguments: no name is every fixture; names and --out; what is not known is refused", () => {
  const cwd = join(tmpdir(), "x5-cwd");
  assert.deepEqual(parseArgs([], cwd).fixtures, Object.keys(FIXTURES));
  assert.equal(parseArgs([], cwd).out.endsWith(join("test-results", "render-core-frame-all")), true);
  const o = parseArgs(["terrain3d", "--out", "o", "basic3d", "terrain3d"], cwd);
  assert.deepEqual(o.fixtures, ["terrain3d", "basic3d"]);
  assert.equal(o.out, join(cwd, "o"));
  assert.throws(() => parseArgs(["terain3d"], cwd), /"terain3d" is not a fixture/);
  assert.throws(() => parseArgs(["toString"], cwd), /not a fixture/);
  assert.throws(() => parseArgs(["--warm", "3"], cwd), /unknown option --warm/);
  assert.throws(() => parseArgs(["--out"], cwd), /--out wants a folder/);
});

test("the export line goes through a shell on Windows only, its paths quoted", () => {
  const dir = join(tmpdir(), "a b", "basic3d-export");
  const linux = exportCommand("basic3d", dir, "linux");
  assert.equal(linux.command, "npm");
  assert.deepEqual(linux.args, ["run", "export", "--", "tools/render-core-frame/fixtures/basic3d", "--out", dir]);
  assert.equal(linux.options.shell, undefined);
  const windows = exportCommand("basic3d", dir, "win32");
  assert.equal(windows.options.shell, true);
  assert.deepEqual(windows.args, []);
  assert.equal(windows.command, `npm run export -- tools/render-core-frame/fixtures/basic3d --out "${dir}"`);
  assert.equal(windows.shown, linux.shown);
});

test("the run line is node's own, with the export, the folder and the run's options", () => {
  const c = runCommand("terrain3d", join(tmpdir(), "e"), { name: "time", args: ["--no-pause", "--warm", "90"], dir: join(tmpdir(), "r") });
  assert.equal(c.command, process.execPath);
  assert.deepEqual(c.args, ["tools/render-core-frame/run.mjs", "--project", "terrain3d", "--build", join(tmpdir(), "e"), "--out", join(tmpdir(), "r"), "--no-pause", "--warm", "90"]);
  assert.match(c.shown, /^node tools\/render-core-frame\/run\.mjs --project terrain3d --build .* --no-pause --warm 90$/);
});

test("a report read: each target's status words once each, with how many rows; no counter is not an error", () => {
  const r = readReport(report({ problems: ["core load 1: it threw"] }));
  assert.deepEqual(r.targets, [
    { target: "finish", status: "2x EQUAL WITHIN §10.2 (I), 1x ABOVE THE NOISE FLOOR" },
    { target: "canvas", status: "1x MISSING ON THE CORE'S SIDE" },
  ]);
  assert.deepEqual(r.counters, []);
  assert.deepEqual(r.problems, ["core load 1: it threw"]);
  assert.equal(readReport({}), null);
  assert.equal(readReport(null), null);
});

test("a report read: the core's counters, one line a set and station, loads that agree said once", () => {
  assert.deepEqual(readReport(counted()).counters, ["colour scene: gpuCulledInstances 0, indirectDraws 3"]);
  const nested = report({ kinds: { stations: [{ arm: "core", load: 0, set: "shadows", station: "scene", values: { counters: { meshesHeld: 4 } } }] } });
  assert.deepEqual(readReport(nested).counters, ["shadows scene: meshesHeld 4"]);
});

test("a report made as run.mjs makes it: the counters read on the page are a line a core station in report.txt, the same words here", () => {
  const counters = { gpuCulledInstances: 0, indirectDraws: 3, skinnedVertices: 1234, terrainPatches: 5, terrainTiles: 6, clusterShadowInstances: 7, clusterShadowLayers: 2, meshesHeld: 11, texturesLive: 9 };
  const station = (arm) => {
    const page = fakePage({ features: arm === "core" ? { coreFrame: { counters } } : null });
    const { values, notes } = page.evaluate(`(${kindStats})(globalThis.__myco)`);
    return kindRecord(null, { arm, load: 0, set: "colour", station: "scene" }, values, notes);
  };
  const run = { when: "now", sample: "skinned3d", build: "b", browser: "msedge", size: "1280x720", projectNotes: [], arms: [], stations: ["scene"], sets: ["colour"], perStation: 1, hold: 0, between: 0, rows: [], captures: [], problems: [], kinds: { fixture: null, waits: [], fades: [], stations: [station("babylon"), station("core")] } };
  const words = "gpuCulledInstances 0, indirectDraws 3, skinnedVertices 1234, terrainPatches 5, terrainTiles 6, clusterShadowInstances 7, clusterShadowLayers 2, meshesHeld 11, texturesLive 9";
  assert.deepEqual(reportText(run).split("\n").filter((l) => l.includes(" counters: ")), [`  core load 1 colour scene counters: ${words}`]);
  assert.deepEqual(readReport(JSON.parse(JSON.stringify(run))).counters, [`colour scene: ${words}`]);
});

test("the summary: a row a fixture, run and target; counters and problems under it; the runs with no report", () => {
  const text = summaryText([
    { fixture: "basic3d", run: "default", read: readReport(counted()), dir: "/o/basic3d-default" },
    { fixture: "skinned3d", run: "stations", read: readReport(report({ rows: [], problems: ["no frame"] })), dir: "/o/s" },
    { fixture: "terrain3d", run: "time", read: null, why: "run.mjs ended with status 1", repeat: ["node run.mjs --x"] },
  ]);
  assert.match(text, /^fixture +run +target +status$/m);
  assert.match(text, /^basic3d +default +finish +2x EQUAL WITHIN §10\.2 \(I\), 1x ABOVE THE NOISE FLOOR$/m);
  assert.match(text, /^basic3d +default +canvas +1x MISSING/m);
  assert.match(text, /^skinned3d +stations +- +the report has no target rows$/m);
  assert.match(text, /^terrain3d +time +- +NO REPORT$/m);
  assert.match(text, /basic3d default: colour scene: gpuCulledInstances 0, indirectDraws 3/);
  assert.match(text, /skinned3d stations: no counters in its report/);
  assert.match(text, /skinned3d stations: PROBLEM: no frame/);
  assert.match(text, /terrain3d time: run\.mjs ended with status 1\n +node run\.mjs --x/);
});

test("exit 1 only for a run with no report: a difference is recorded", () => {
  assert.equal(exitCode([{ read: readReport(report()) }]), 0);
  assert.equal(exitCode([{ read: readReport(report()) }, { read: null }]), 1);
});

/** A stand-in for spawnSync: records each call; `act(call)` writes what the command would and gives its status. */
function fake(act) {
  const calls = [];
  const spawn = (command, args, options) => {
    const call = { command, args, options, isExport: command === "npm", out: args[args.indexOf("--out") + 1] };
    calls.push(call);
    return { status: act(call) };
  };
  return { calls, spawn };
}

const write = (dir, name, value) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
};

test("the loop: one export a fixture, its runs after it, and on after a failure", () => {
  const out = mkdtempSync(join(tmpdir(), "x5-"));
  try {
    const { calls, spawn } = fake((c) => {
      if (c.isExport) return c.args.includes("tools/render-core-frame/fixtures/basic3d") ? 1 : 0;
      if (c.args.includes("--stations")) return 1; // a run that dies with no report
      write(c.out, "report.json", report());
      return 1; // a report with problems still counts
    });
    const lines = [];
    assert.equal(main(["basic3d", "skinned3d", "--out", out], { spawn, platform: "linux", log: (l) => lines.push(l) }), 1);
    assert.deepEqual(calls.map((c) => (c.isExport ? "export" : "run")), ["export", "export", "run", "run"]);
    const text = lines.join("\n");
    assert.match(text, /^basic3d +default +- +NO REPORT$/m);
    assert.match(text, /^skinned3d +default +finish /m);
    assert.match(text, /^skinned3d +stations +- +NO REPORT$/m);
    assert.match(text, /basic3d default: the export ended with status 1.*\n +npm run export .*\n +node .*--project basic3d/);
    assert.match(text, /skinned3d stations: run\.mjs ended with status 1.*\n +node .*--stations yaw-19pitch-16,yaw-49pitch-12/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the loop: every run with a report is exit 0; a command that can't be started is said", () => {
  const out = mkdtempSync(join(tmpdir(), "x5-"));
  try {
    const good = fake((c) => (c.isExport ? 0 : (write(c.out, "report.json", report()), 0)));
    assert.equal(main(["basic3d", "--out", join(out, "a")], { spawn: good.spawn, platform: "linux", log: () => {} }), 0);
    const lines = [];
    const gone = () => ({ status: null, error: new Error("spawn npm ENOENT") });
    assert.equal(main(["basic3d", "--out", join(out, "b")], { spawn: gone, platform: "linux", log: (l) => lines.push(l) }), 1);
    assert.match(lines.join("\n"), /the export could not be started: spawn npm ENOENT/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a folder that is not empty is refused before anything is spawned", () => {
  for (const folder of ["basic3d-export", "basic3d-default"]) {
    const out = mkdtempSync(join(tmpdir(), "x5-"));
    try {
      write(join(out, folder), "report.json", report());
      const { calls, spawn } = fake(() => 0);
      const lines = [];
      assert.equal(main(["basic3d", "--out", out], { spawn, platform: "linux", log: (l) => lines.push(l) }), 2);
      assert.equal(calls.length, 0);
      assert.match(lines.join("\n"), new RegExp(`${folder} exists and is not empty`));
      assert.equal(existsSync(join(out, folder, "report.json")), true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});
