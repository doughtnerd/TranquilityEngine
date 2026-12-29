#!/usr/bin/env node
// One command for the kind-by-kind run (task X5): for each fixture, `npm run export` and then run.mjs with the fixture's
// options, one summary table at the end. It only spawns those two commands.
//
//   node tools/render-core-frame/all.mjs [fixture ...] [--out <dir>]
//
// With no names, every fixture of fixtures/index.mjs. The player must be built first (`npm run build`). Everything goes
// under --out (default test-results/render-core-frame-all): <fixture>-export, and <fixture>-<run> for each run. A folder
// among them that exists and is not empty is refused before anything starts, so no old report is read as this run's.
// A failure does not stop the others. The table gives each run's status words a target, then the core's counters where
// the report has them, the report's problems, and the commands to repeat each run that left no report.
// Exit 0 when every run left a report (a difference or a problem in it is recorded, not a failure), 1 when one did not,
// 2 on a usage error or a refused folder.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { FIXTURES } from "./fixtures/index.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[render-core-frame-all]";
const USAGE = "node tools/render-core-frame/all.mjs [fixture ...] [--out <dir>]";

/** The runs of the fixtures that need other than one run with no option (the GPU run's list, wave 3). */
export const RUN_OPTIONS = Object.freeze({
  clustertangents3d: [{ name: "default", args: ["--warm", "300"] }],
  clustershadows3d: [{ name: "default", args: ["--warm", "300"] }],
  skinned3d: [{ name: "default", args: [] }, { name: "stations", args: ["--stations", "yaw-19pitch-16,yaw-49pitch-12"] }],
  terrain3d: [{ name: "default", args: [] }, { name: "time", args: ["--no-pause", "--warm", "90"] }],
});

export const runsOf = (fixture) => RUN_OPTIONS[fixture] ?? [{ name: "default", args: [] }];

/** R156's counters, by the names the diagnostics give them. */
const COUNTERS = ["gpuCulledInstances", "indirectDraws", "skinnedVertices", "terrainPatches", "terrainTiles", "clusterShadowInstances", "clusterShadowLayers", "meshesHeld", "texturesLive"];

export function parseArgs(argv, cwd = process.cwd()) {
  const names = [];
  let out = join(ROOT, "test-results", "render-core-frame-all");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") {
      if (i + 1 >= argv.length) throw new Error("--out wants a folder");
      out = resolve(cwd, argv[++i]);
    } else if (a.startsWith("-")) throw new Error(`unknown option ${a}`);
    else if (!Object.hasOwn(FIXTURES, a)) throw new Error(`"${a}" is not a fixture: ${Object.keys(FIXTURES).join(", ")}`);
    else names.push(a);
  }
  return { fixtures: names.length ? [...new Set(names)] : Object.keys(FIXTURES), out };
}

/** A path as a command shows it: from the repository's root when under it, quoted when a shell would split it. */
function shownPath(path) {
  const rel = relative(ROOT, path);
  const short = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.replaceAll("\\", "/") : path;
  return /^[\w./:\\-]+$/.test(short) ? short : `"${short}"`;
}

/** `npm run export` of a fixture. Windows' npm is a .cmd file, which Node starts only through a shell. */
export function exportCommand(fixture, exportDir, platform = process.platform) {
  const project = `tools/render-core-frame/fixtures/${fixture}`;
  const shown = `npm run export -- ${project} --out ${shownPath(exportDir)}`;
  const options = { cwd: ROOT, stdio: "inherit" };
  if (platform === "win32") return { command: `npm run export -- ${project} --out "${exportDir}"`, args: [], options: { ...options, shell: true }, shown };
  return { command: "npm", args: ["run", "export", "--", project, "--out", exportDir], options, shown };
}

/** One run of run.mjs on a fixture's export, writing to `run.dir`. */
export function runCommand(fixture, exportDir, run) {
  const script = "tools/render-core-frame/run.mjs";
  return {
    command: process.execPath,
    args: [script, "--project", fixture, "--build", exportDir, "--out", run.dir, ...run.args],
    options: { cwd: ROOT, stdio: "inherit" },
    shown: ["node", script, "--project", fixture, "--build", shownPath(exportDir), "--out", shownPath(run.dir), ...run.args].join(" "),
  };
}

/** A core station's counters as words, from its `values` (`counters.<name>`, `<name>`, or a `counters` object). */
function counterWords(values) {
  const found = new Map();
  for (const [key, value] of Object.entries({ ...values, ...values?.counters })) {
    const name = key.split(".").at(-1);
    if (COUNTERS.includes(name) && typeof value === "number") found.set(name, value);
  }
  return COUNTERS.filter((n) => found.has(n)).map((n) => `${n} ${found.get(n)}`).join(", ");
}

/**
 * What the summary takes from a report.json: each target's status words (as report.txt writes them) with the number of
 * rows that have each, the core's counter lines, the run's problems. Null when it has no rows list (not a run's report).
 */
export function readReport(report) {
  if (!Array.isArray(report?.rows)) return null;
  const targets = new Map();
  for (const r of report.rows) {
    const words = targets.get(r.target) ?? new Map();
    const status = String(r.status).toUpperCase();
    words.set(status, (words.get(status) ?? 0) + 1);
    targets.set(r.target, words);
  }
  const counters = new Set();
  for (const s of report.kinds?.stations ?? []) {
    const words = s.arm === "core" ? counterWords(s.values) : "";
    if (words) counters.add(`${s.set} ${s.station}: ${words}`);
  }
  return {
    targets: [...targets].map(([target, words]) => ({ target, status: [...words].map(([w, n]) => `${n}x ${w}`).join(", ") })),
    counters: [...counters],
    problems: report.problems ?? [],
  };
}

/** The end of the run in words. `results`: one a run, `{ fixture, run, read, dir }`, or with `read` null `{ why, repeat }`. */
export function summaryText(results) {
  const rows = [["fixture", "run", "target", "status"]];
  for (const { fixture, run, read } of results) {
    if (!read) rows.push([fixture, run, "-", "NO REPORT"]);
    else if (!read.targets.length) rows.push([fixture, run, "-", "the report has no target rows"]);
    else for (const t of read.targets) rows.push([fixture, run, t.target, t.status]);
  }
  const width = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = rows.map((r) => [...width.map((w, i) => r[i].padEnd(w)), r[3]].join("  "));
  const reported = results.filter((r) => r.read);
  if (reported.length) {
    lines.push("", "counters (the core's):");
    for (const { fixture, run, read } of reported) {
      if (!read.counters.length) lines.push(`  ${fixture} ${run}: no counters in its report`);
      for (const c of read.counters) lines.push(`  ${fixture} ${run}: ${c}`);
    }
    lines.push("", "reports:");
    for (const { fixture, run, read, dir } of reported) {
      lines.push(`  ${fixture} ${run}: ${join(dir, "report.txt")}`);
      for (const p of read.problems) lines.push(`  ${fixture} ${run}: PROBLEM: ${p}`);
    }
  }
  const missing = results.filter((r) => !r.read);
  if (missing.length) {
    lines.push("", `${missing.length} run(s) produced no report. To repeat each (an export folder that is not empty must be removed before exporting into it):`);
    for (const { fixture, run, why, repeat } of missing) lines.push(`  ${fixture} ${run}: ${why}`, ...repeat.map((c) => `    ${c}`));
  }
  return lines.join("\n");
}

export const exitCode = (results) => (results.some((r) => !r.read) ? 1 : 0);

/** Why a spawned command failed, or null when it ended with 0. */
function failure(what, result) {
  if (result.error) return `${what} could not be started: ${result.error.message}`;
  if (result.status === 0) return null;
  return result.status === null ? `${what} was stopped by ${result.signal}` : `${what} ended with status ${result.status}`;
}

/** Whether something is already at `path`: a file, or a folder with anything in it. */
function occupied(path) {
  try {
    return !statSync(path).isDirectory() || readdirSync(path).length > 0;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

function readRunReport(dir) {
  try {
    const read = readReport(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")));
    return read ? { read } : { read: null, problem: "report.json has no rows list" };
  } catch (err) {
    return { read: null, problem: err.code === "ENOENT" ? "no report.json" : `report.json could not be read: ${err.message}` };
  }
}

export function main(argv, { spawn = spawnSync, platform = process.platform, log = console.log } = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    log(USAGE);
    return 0;
  }
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    log(`${PREFIX} ${err.message}\n${USAGE}`);
    return 2;
  }
  const plan = o.fixtures.map((fixture) => ({
    fixture,
    exportDir: join(o.out, `${fixture}-export`),
    runs: runsOf(fixture).map((run) => ({ ...run, dir: join(o.out, `${fixture}-${run.name}`) })),
  }));
  const taken = plan.flatMap((p) => [p.exportDir, ...p.runs.map((r) => r.dir)]).filter(occupied);
  if (taken.length) {
    for (const path of taken) log(`${PREFIX} ${path} exists and is not empty`);
    log(`${PREFIX} nothing was run: remove what is listed, or give another --out`);
    return 2;
  }
  const start = (c) => spawn(c.command, c.args, c.options);
  const results = [];
  for (const { fixture, exportDir, runs } of plan) {
    const exporting = exportCommand(fixture, exportDir, platform);
    log(`${PREFIX} ${exporting.shown}`);
    const exportFailed = failure("the export", start(exporting));
    for (const run of runs) {
      const command = runCommand(fixture, exportDir, run);
      const result = { fixture, run: run.name, dir: run.dir };
      if (exportFailed) {
        results.push({ ...result, read: null, why: `${exportFailed}, so it was not run`, repeat: [exporting.shown, command.shown] });
        continue;
      }
      log(`${PREFIX} ${command.shown}`);
      const failed = failure("run.mjs", start(command));
      const { read, problem } = readRunReport(run.dir);
      results.push(read ? { ...result, read } : { ...result, read, why: `${failed ?? "run.mjs ended with status 0"}: ${problem}`, repeat: [command.shown] });
    }
  }
  log(`\n${summaryText(results)}`);
  return exitCode(results);
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
