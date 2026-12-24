#!/usr/bin/env node
// The worker proof's runner (README.md). One command: builds what is needed, opens the proof page under Tauri's
// WebView2 (or in Edge), collects one result file per run, closes what it opened, prints the tables.
//
//   node spikes/render-core/worker/run.mjs                       five runs under Tauri's WebView2, both modes
//   node spikes/render-core/worker/run.mjs --browser msedge      the same in Edge (its own server, COOP and COEP set)
//   node spikes/render-core/worker/run.mjs --report [prefix]     no run: the tables of the result files in results/
//
//   --runs N               page sessions (default 5); each is a fresh launch
//   --mode M               paced | unpaced | both (default) | all (adds "eager"); which mode goes first alternates by run
//   --load X               the GPU load, in refresh periods (default 1.5; the task's range is 1.2 to 2.5)
//   --blocks N             blocks of each mode in a session (default 3), --block-seconds S each (default 10)
//   --in-flight N          the paced modes' limit of frames in flight (default 2)
//   --packets N            the packet phase (part B): N frames measured for each row count (default 120, a short form;
//                          0: no packet phase). --packet-rows A,B,C: the row counts (default 1000,10000,100000)
//   --only-packets         nothing but the packet phase: no latency phase, no pacing blocks (a session takes seconds)
//   --skip-build           use the dist/ and the Tauri app already built
//   --allow-busy           run on a busy machine; every result is marked "under load, not a timing"
//   --no-idle-check        do not sample the machine at all (recorded as skipped)
//   --idle-warn X, --idle-refuse X   the idle check's thresholds, in busy cores (tools/render-core-proof/idle.mjs)
//   --port N, --debug-port N         the Edge arm's server (3937) and the WebView2's DevTools port (9337)
//
// Needs Node 22 or newer with the repository's node_modules (Playwright drives both hosts over the DevTools protocol;
// under Tauri it attaches to the app's WebView2, it does not launch a browser).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { idleCheck } from "../../../tools/render-core-proof/idle.mjs";
import { build, DIST } from "./build.mjs";
import { blockIntervals, median, summarize } from "./web/stats.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const RESULTS = join(here, "results");
const PROOF_CONFIG = join("src-tauri", "tauri.proof.conf.json");
/** Where Tauri's custom protocol serves the app's files on Windows. */
const TAURI_ORIGIN = "http://tauri.localhost";

const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const options = {
  browser: opt("browser", "tauri"),
  runs: Number(opt("runs", "5")),
  mode: opt("mode", "both"),
  load: Number(opt("load", "1.5")),
  blocks: Number(opt("blocks", "3")),
  blockSeconds: Number(opt("block-seconds", "10")),
  inFlight: Number(opt("in-flight", "2")),
  packets: Number(opt("packets", "120")),
  packetRows: opt("packet-rows", "1000,10000,100000"),
  onlyPackets: has("only-packets"),
  port: Number(opt("port", "3937")),
  debugPort: Number(opt("debug-port", "9337")),
};

// ---------------------------------------------------------------------------------------------------------------------
// The tables

const MODES = ["unpaced", "paced", "eager"];
const SERIES = [
  ["tick", "the worker's animation frames that drew"],
  ["done", "GPU completions"],
];
const ms = (value) => (Number.isFinite(value) ? value.toFixed(2) : "-");
const percent = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(2)} %` : "-");

function table(header, rows) {
  const widths = header.map((cell, column) => Math.max(cell.length, ...rows.map((row) => String(row[column]).length)));
  const line = (cells) => `| ${cells.map((cell, column) => (column === 0 ? String(cell).padEnd(widths[column]) : String(cell).padStart(widths[column]))).join(" | ")} |`;
  return [line(header), `| ${widths.map((width, column) => (column === 0 ? "-".repeat(width) : "-".repeat(width - 1) + ":")).join(" | ")} |`, ...rows.map(line)].join("\n");
}

/** The interval rows of one series for a set of results: one row a mode, the runs pooled, never across a block's edge. */
function intervalRows(results, which) {
  const rows = [];
  for (const mode of MODES) {
    const pooled = results.flatMap((result) => blockIntervals(result, mode, which));
    if (pooled.length === 0) continue;
    const s = summarize(pooled, median(results.map((result) => result.refreshMs)));
    rows.push([mode, results.filter((result) => result.blocks.some((block) => block.mode === mode)).length, s.n, ms(s.fps), ms(s.p50), ms(s.p99), ms(s.p999), ms(s.max), percent(s.overTwiceMedianShare), percent(s.wellOverTwiceMedianShare)]);
  }
  return rows;
}

function report(results, title) {
  const out = [];
  const good = results.filter((result) => !result.error);
  out.push(`## ${title}`);
  out.push("");
  if (good.some((result) => result.runner?.underLoad)) out.push("**Under load, not a timing:** the machine was busy while these ran (the idle check's readings are in the first table).", "");
  for (const result of results.filter((result) => result.error)) out.push(`Run ${result.runner?.run}: FAILED: ${result.error.split("\n")[0]}`, "");
  if (good.length === 0) return out.join("\n");
  const paced = good.filter((result) => result.load);
  if (paced.length) out.push(pacingReport(paced));
  const packed = good.filter((result) => result.packets);
  if (packed.length) out.push(packetReport(packed));
  return out.join("\n");
}

/** The busy cores the idle check read before a run, as the tables show them. */
const busyCores = (result) => (result.runner.idle.busyCores === null || result.runner.idle.busyCores === undefined ? "not sampled" : result.runner.idle.busyCores.toFixed(2));

/**
 * Part B's tables: the packet phase of each run, pooled by configuration (rows a frame, their order, the groups
 * written). Times in milliseconds: p50, p99 and the longest of the frames measured, every run's frames together.
 */
function packetReport(good) {
  const out = [];
  const failed = good.filter((result) => result.packets.error);
  for (const result of failed) out.push(`Run ${result.runner.run}: the packet phase FAILED: ${result.packets.error.split("\n")[0]}`, "");
  const runs = good.filter((result) => !result.packets.error);
  if (runs.length === 0) return out.join("\n");
  const three = (values) => {
    const s = summarize(values);
    return [us(s.p50), us(s.p99), us(s.max)];
  };
  const us = (value) => (Number.isFinite(value) ? value.toFixed(3) : "-");
  /** Every run's frames of each configuration together; `configsOf(result)` is a run's list (T2's, or T1's). */
  const pool = (configsOf) => {
    const keys = [...new Set(runs.flatMap((result) => configsOf(result).map((config) => `${config.rows}|${config.order}|${config.groups}`)))];
    return keys.map((key) => {
      const configs = runs.flatMap((result) => configsOf(result).filter((config) => `${config.rows}|${config.order}|${config.groups}` === key));
      const all = (side, name) => configs.flatMap((config) => config[side][name]);
      const sum = (config, names) => config.page[names[0]].map((_, frame) => names.reduce((total, name) => total + config.page[name][frame], 0));
      return {
        label: [configs[0].rows, configs[0].order, configs[0].groups],
        configs,
        bytes: [...new Set(configs.map((config) => config.bytes))].join(" / "),
        writes: all("page", "writesMs"),
        pack: all("page", "packMs"),
        copy: all("page", "copyMs"),
        post: all("page", "postMs"),
        begin: all("page", "beginMs"),
        packet: configs.flatMap((config) => sum(config, ["packMs", "copyMs", "postMs"])),
        withWrites: configs.flatMap((config) => sum(config, ["writesMs", "packMs", "copyMs", "postMs"])),
        workerCopy: all("worker", "copyMs"),
        workerBegin: all("worker", "beginMs"),
        workerApply: all("worker", "applyMs"),
        workerPlan: all("worker", "planMs"),
      };
    });
  };
  const pooled = pool((result) => result.packets.configs);
  const checkRows = (rows) =>
    rows.map((row) => {
      const total = (name) => row.configs.reduce((sum, config) => sum + config.checks[name], 0);
      return [...row.label, total("checked"), total("matched"), total("notApplied"), total("otherRowCount"), total("staleOnThePage"), Math.max(...row.configs.map((config) => config.checks.staleOnTheWorker)), row.configs.reduce((sum, config) => sum + config.held, 0)];
    });

  out.push(`### Packets (part B): ${runs.length} run${runs.length === 1 ? "" : "s"} pooled`, "");
  out.push(
    table(
      ["run", "isolated", "refresh ms", "packets", "frames the worker drew", "buffers made", "stale writes (worker)", "busy cores", "engine"],
      runs.map((result) => [result.runner.run, String(result.crossOriginIsolated), ms(result.refreshMs), result.packets.frames, result.packets.worker?.framesDrawn ?? "-", result.packets.buffersMade, result.packets.worker?.staleWrites ?? "-", busyCores(result), /Edg\/[\d.]+/.exec(result.userAgent)?.[0] ?? "?"]),
    ),
  );
  out.push("");
  out.push("The page's cost of a packet (ms): `packet_pack`, the copy out of the module's memory, the `postMessage`; and their sum, frame by frame, which is what the acceptance of 0.3 ms at 10,000 rows is about. The writes are beside it: they are the same in any transport.", "");
  out.push(
    table(
      ["rows a frame", "order", "groups", "frames", "bytes", "pack p50", "p99", "max", "copy p50", "p99", "max", "post p50", "p99", "max", "packet p50", "p99", "max", "writes p50", "p99", "max", "writes + packet p50", "p99", "max"],
      pooled.map((row) => [...row.label, row.pack.length, row.bytes, ...three(row.pack), ...three(row.copy), ...three(row.post), ...three(row.packet), ...three(row.writes), ...three(row.withWrites)]),
    ),
  );
  out.push("");
  out.push("The worker's side of the same packets (ms): the copy into its module's memory, `frame_begin` with the packet's records, `packet_apply`, `plan`; and the page's own `frame_begin`:", "");
  out.push(
    table(
      ["rows a frame", "order", "groups", "copy in p50", "p99", "max", "frame_begin p50", "p99", "max", "apply p50", "p99", "max", "plan p50", "p99", "max", "page frame_begin p50", "p99", "max"],
      pooled.map((row) => [...row.label, ...three(row.workerCopy), ...three(row.workerBegin), ...three(row.workerApply), ...three(row.workerPlan), ...three(row.begin)]),
    ),
  );
  out.push("");
  out.push("Checks: frames whose `world` checksum the worker returned and that matched the page's; packets not applied; frames in which the worker's plan read another number of rows than the page wrote; writes refused for a stale handle; animation frames the page skipped because the worker held 3 unanswered packets; whether a configuration's packets were all the same length:", "");
  out.push(
    table(
      ["rows a frame", "order", "groups", "checked", "matched", "not applied", "other row count", "stale (page)", "stale (worker)", "page frames skipped", "same length"],
      checkRows(pooled).map((row, index) => [...row, String(pooled[index].configs.every((config) => config.bytesTheSameEveryFrame))]),
    ),
  );
  out.push("");

  const shared = pool((result) => (result.packets.t1?.ran ? result.packets.t1.configs : []));
  const notRun = runs.filter((result) => !result.packets.t1?.ran);
  out.push("### Transport T1 beside it: the same rows written in place in a core on a shared memory", "");
  for (const result of notRun) out.push(`Run ${result.runner.run}: T1 not run: ${result.packets.t1?.why ?? "the page did not say why"}`, "");
  if (shared.length) {
    out.push("The page's cost (ms) is the writes and the post of the frame's stamp: there is no packet. The worker's is `plan` and the next `frame_begin`. The page wrote a frame only when the worker had answered the one before (README, \"T1 as measured\"); the last column counts the animation frames it skipped for that.", "");
    out.push(
      table(
        ["rows a frame", "order", "groups", "frames", "writes p50", "p99", "max", "post p50", "p99", "max", "writes + post p50", "p99", "max", "worker plan p50", "p99", "max", "worker frame_begin p50", "p99", "max"],
        shared.map((row) => [...row.label, row.writes.length, ...three(row.writes), ...three(row.post), ...three(row.withWrites), ...three(row.workerPlan), ...three(row.workerBegin)]),
      ),
    );
    out.push("");
    out.push(table(["rows a frame", "order", "groups", "checked", "matched", "not applied", "other row count", "stale (page)", "stale (worker)", "page frames skipped"], checkRows(shared)));
    out.push("");
  }
  return out.join("\n");
}

/** Part A's tables: the pacing blocks, the latency phases, the resize and device-loss checks. */
function pacingReport(good) {
  const out = [];
  out.push(
    table(
      ["run", "first", "isolated", "shared memory", "surface", "refresh ms", "load by", "GPU ms", "= periods", "GPU after ms", "= periods", "frame alone ms", "after ms", "busy cores", "engine"],
      good.map((result) => [
        result.runner.run,
        result.params.modes[0],
        String(result.crossOriginIsolated),
        result.sharedMemory.agrees ? "agrees" : "NO",
        `${result.surface.width}x${result.surface.height}`,
        ms(result.refreshMs),
        result.load.calibratedBy,
        ms(result.load.gpuMs),
        ms(result.load.measuredRefreshPeriods),
        ms(result.load.gpuAfterMs),
        ms(result.load.gpuAfterMs / result.refreshMs),
        ms(result.load.submitToDoneMs),
        ms(result.load.submitToDoneAfterMs),
        busyCores(result),
        /Edg\/[\d.]+/.exec(result.userAgent)?.[0] ?? "?",
      ]),
    ),
  );
  out.push("");

  for (const [which, what] of SERIES) {
    out.push(`Frame intervals, ${what} (ms), ${good.length} run${good.length === 1 ? "" : "s"} pooled:`, "");
    out.push(table(["mode", "runs", "intervals", "frames/s", "p50", "p99", "p99.9", "max", "time in > 2 x median", "in > 2 x median + half a refresh"], intervalRows(good, which)));
    out.push("");
  }

  // Per run, so a run that differs from the others is seen.
  const perRun = [];
  for (const result of good) {
    for (const mode of MODES) {
      const s = summarize(blockIntervals(result, mode, "tick"));
      const done = summarize(blockIntervals(result, mode, "done"));
      if (s.n === 0) continue;
      const blocks = result.blocks.filter((block) => block.mode === mode);
      const ticks = blocks.reduce((sum, block) => sum + block.ticks, 0);
      const held = blocks.reduce((sum, block) => sum + block.held, 0);
      const deepest = Math.max(...blocks.map((block) => block.deepest));
      const age = summarize(blocks.flatMap((block) => block.age.slice(block.measuredFrom)));
      const toDone = summarize(blocks.flatMap((block) => block.done.map((done, frame) => done - block.start[frame] + block.age[frame]).slice(block.measuredFrom)));
      perRun.push([result.runner.run, mode, s.n, ms(s.fps), ms(s.p50), ms(s.p99), ms(s.max), percent(s.overTwiceMedianShare), ms(done.p50), ms(done.p99), ms(done.max), ticks, held, deepest, ms(age.p50), ms(toDone.p50), ms(toDone.p99)]);
    }
  }
  out.push("Each run: the intervals of the animation frames that drew and of the GPU completions, and what the pacing did: the worker's animation frames, those in which a frame was held back, the most frames in flight, and how old the page's stamp was when its frame started and when the GPU finished it (ms):", "");
  out.push(table(["run", "mode", "intervals", "frames/s", "drew p50", "p99", "max", "> 2 x median", "done p50", "p99", "max", "ticks", "held", "in flight", "stamp age p50", "asked to done p50", "p99"], perRun));
  out.push("");

  // The page thread's own animation frames while the blocks ran.
  const pageRows = [];
  for (const mode of MODES) {
    const pooled = good.flatMap((result) => result.blocks.flatMap((block, index) => (block.mode === mode ? intervalsOf(result.page.blockTicks[index]) : [])));
    if (pooled.length === 0) continue;
    const s = summarize(pooled, median(good.map((result) => result.refreshMs)));
    pageRows.push([mode, s.n, ms(s.fps), ms(s.p50), ms(s.p99), ms(s.p999), ms(s.max), percent(s.overTwiceMedianShare)]);
  }
  out.push("The page thread's own animation frames while each mode's blocks ran (ms):", "");
  out.push(table(["mode", "intervals", "frames/s", "p50", "p99", "p99.9", "max", "time in > 2 x median"], pageRows));
  out.push("");

  out.push(
    "Latency phases (a light load): the age of the page's newest stamp when the worker starts the frame that draws it, and how many stamps behind the newest the page's read-back of the canvas was. \"tick\": a frame at every animation frame of the worker; \"stamp\": a frame as soon as a stamp arrives:",
    "",
  );
  out.push(
    table(
      ["run", "frame at", "frames", "age p50 ms", "age p99 ms", "age max ms", "refresh ms", "stamps drawn twice", "skipped", "read-backs", "lag 0", "lag 1", "lag 2", "lag > 2", "unreadable"],
      good.flatMap((result) =>
        Object.entries(result.latency).map(([when, phase]) => {
          const age = summarize(phase.age);
          const readback = result.page.readbacks[when] ?? { lag: [], unreadable: 0 };
          const count = (test) => readback.lag.filter(test).length;
          // a frame that drew the stamp the frame before it drew, and stamps no frame drew
          const steps = phase.stamp.slice(1).map((stamp, frame) => stamp - phase.stamp[frame]);
          const twice = steps.filter((step) => step === 0).length;
          const skipped = steps.reduce((sum, step) => sum + Math.max(0, step - 1), 0);
          return [result.runner.run, when, age.n, ms(age.p50), ms(age.p99), ms(age.max), ms(result.refreshMs), twice, skipped, readback.lag.length, count((v) => v === 0), count((v) => v === 1), count((v) => v === 2), count((v) => v > 2), readback.unreadable];
        }),
      ),
    ),
  );
  out.push("");
  out.push("Resize and device loss (light frames, read back by the page): a configure at half the size, back at the first size, and the replacement of a destroyed device attached with the same canvas:", "");
  out.push(
    table(
      ["run", "check", "surface", "frames", "presented", "read-backs", "lag max", "unreadable", "a frame on the lost device"],
      good.flatMap((result) =>
        Object.entries(result.checks ?? {}).map(([when, check]) => {
          const readback = result.page.readbacks[when] ?? { lag: [], unreadable: 0 };
          return [result.runner.run, when, `${check.width}x${check.height}`, check.frames, check.presented, readback.lag.length, readback.lag.length ? Math.max(...readback.lag) : "-", readback.unreadable, check.frameOnTheLostDevice ?? ""];
        }),
      ),
    ),
  );
  out.push("");
  const notes = good.flatMap((result) => {
    const said = [];
    if (result.page.hiddenEvents) said.push(`the page was hidden ${result.page.hiddenEvents} time(s)`);
    if (result.page.resizeEvents) said.push(`the window was resized ${result.page.resizeEvents} time(s) during the blocks`);
    if (result.gpuErrors?.length) said.push(`GPU errors: ${result.gpuErrors.join("; ")}`);
    const notPresented = result.blocks.reduce((sum, block) => sum + block.notPresented, 0);
    if (notPresented) said.push(`${notPresented} frame(s) had no surface texture or were reconfigured`);
    return said.map((text) => `- run ${result.runner.run}: ${text}`);
  });
  if (notes.length) out.push(...notes, "");
  return out.join("\n");
}

function intervalsOf(times) {
  const out = [];
  for (let i = 1; i < times.length; i++) out.push(times[i] - times[i - 1]);
  return out;
}

if (has("report")) {
  const given = opt("report", "") ?? "";
  const prefix = given.startsWith("--") ? "" : given;
  const names = existsSync(RESULTS) ? readdirSync(RESULTS).filter((name) => name.endsWith(".json") && name.startsWith(prefix)) : [];
  const groups = new Map();
  for (const name of names.sort()) {
    const result = JSON.parse(readFileSync(join(RESULTS, name), "utf8"));
    const key = result.runner?.session ?? name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(result);
  }
  if (groups.size === 0) console.log(`no result files in ${RESULTS}`);
  for (const [session, results] of groups) console.log(report(results, `${session} (${results[0].runner?.host ?? "?"}, ${results[0].params?.phases === "packets" ? "packets only" : `load ${results[0].params?.load ?? "?"}`})`), "\n");
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------------
// A run

if (!["tauri", "msedge"].includes(options.browser)) throw new Error(`--browser is tauri or msedge, not ${options.browser}`);
if (!["paced", "unpaced", "both", "all"].includes(options.mode)) throw new Error(`--mode is paced, unpaced, both or all, not ${options.mode}`);
if (!(options.load > 0) || !(options.runs >= 1)) throw new Error("--load and --runs are positive numbers");
if (!(options.packets >= 0)) throw new Error("--packets is a number of frames, 0 for none");
if (options.onlyPackets && !(options.packets > 0)) throw new Error("--only-packets needs --packets above 0");
if (options.load < 1.2 || options.load > 2.5) console.warn(`[worker proof] a load of ${options.load} refresh periods is outside the task's range (1.2 to 2.5)`);

const { chromium } = createRequire(join(repo, "package.json"))("playwright");

/** The exit of a child process, as a promise. */
const exited = (child) => new Promise((done) => (child.exitCode !== null ? done() : child.once("exit", done)));

/** Stops a process this runner started, and what that process started: nothing else. */
async function stopTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
  await Promise.race([exited(child), new Promise((done) => setTimeout(done, 5000))]);
}

function buildTauriApp() {
  console.log(`[worker proof] building the Tauri app with ${PROOF_CONFIG} (a debug build of the shell; the first one takes many minutes)`);
  const built = spawnSync(process.execPath, [join("node_modules", "@tauri-apps", "cli", "tauri.js"), "build", "--debug", "--no-bundle", "--config", PROOF_CONFIG], { cwd: repo, stdio: "inherit" });
  if (built.status !== 0) throw new Error("the Tauri build failed");
}

function tauriApp() {
  const dir = join(repo, "src-tauri", "target", "debug");
  const exe = join(dir, process.platform === "win32" ? "myco.exe" : "myco");
  if (!existsSync(exe)) throw new Error(`no Tauri app at ${exe}: run without --skip-build`);
  return exe;
}

/** The Edge arm's server: dist/ with the headers that make a page cross-origin isolated. */
function serveDist(port) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const file = resolve(DIST, `.${path === "/" ? "/index.html" : path}`);
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    response.setHeader("Cache-Control", "no-store");
    if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
      response.statusCode = 404;
      response.end("not found");
      return;
    }
    response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
    response.end(readFileSync(file));
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

async function waitForDevTools(port, child, seconds = 60) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`the app exited with code ${child.exitCode} before its WebView2 answered`);
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (answer.ok) return await answer.json();
    } catch {
      // not listening yet
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`the WebView2's DevTools port ${port} did not answer in ${seconds} s`);
}

async function collect(page, url, seconds) {
  const logs = [];
  page.on("console", (message) => logs.length < 40 && logs.push(message.text().slice(0, 400)));
  page.on("pageerror", (error) => logs.length < 40 && logs.push(`pageerror: ${String(error).slice(0, 400)}`));
  // An app that has just started may still be loading its first page, and that load interrupts this one.
  for (let tries = 0; ; tries++) {
    try {
      await page.goto(url, { waitUntil: "load" });
      break;
    } catch (error) {
      if (tries >= 4 || !/interrupted by another navigation/.test(String(error))) throw error;
      await page.waitForLoadState("load").catch(() => {});
    }
  }
  await page.bringToFront().catch(() => {});
  try {
    await page.waitForFunction(() => window.__done === true, null, { timeout: seconds * 1000, polling: 500 });
  } catch (error) {
    // What the page was doing when it stopped answering: its panel's last line, and whether it was visible.
    const seen = await page.evaluate(() => ({ panel: document.getElementById("panel")?.textContent ?? "", visibility: document.visibilityState, focus: document.hasFocus() })).catch((failure) => ({ panel: `(the page did not answer: ${failure})` }));
    throw new Error(`the page did not finish in ${seconds} s. Its panel said "${seen.panel}"; visibility ${seen.visibility}, focus ${seen.focus}.\n${logs.join("\n")}`, { cause: error });
  }
  const result = await page.evaluate(() => window.__result);
  if (result.error) result.console = logs;
  return result;
}

/**
 * What both hosts are started with so that a window another program puts in front of the proof's does not stop its
 * animation frames (the runner is left alone for minutes; a covered window's frames stop, and the run never ends).
 */
const KEEP_DRAWING = ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"];

/** One page session under Tauri: the app is started, its WebView2 attached to, the page run, the app stopped. */
async function runTauri(search, seconds) {
  const app = spawn(tauriApp(), [], {
    cwd: repo,
    stdio: "ignore",
    // WebView2 adds these to the arguments the shell gives it; nothing of this is in the app or its config.
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [`--remote-debugging-port=${options.debugPort}`, ...KEEP_DRAWING].join(" ") },
  });
  let browser;
  try {
    const version = await waitForDevTools(options.debugPort, app);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${options.debugPort}`);
    const context = browser.contexts()[0];
    const page = context.pages().find((candidate) => candidate.url().startsWith(TAURI_ORIGIN)) ?? context.pages()[0] ?? (await context.waitForEvent("page"));
    // the window's own first load (index.html with no query: the page waits there)
    await page.waitForURL((url) => url.href.startsWith(TAURI_ORIGIN), { timeout: 30_000 }).catch(() => {});
    await page.waitForLoadState("load").catch(() => {});
    const result = await collect(page, `${TAURI_ORIGIN}/index.html?${search}`, seconds);
    return { ...result, engine: version.Browser };
  } finally {
    await browser?.close().catch(() => {});
    await stopTree(app);
  }
}

/** One page session in Edge: a fresh launch, a window, the page from this runner's server. */
async function runEdge(search, seconds) {
  const browser = await chromium.launch({
    channel: "msedge",
    headless: false,
    args: ["--start-maximized", ...KEEP_DRAWING],
  });
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    const result = await collect(page, `http://127.0.0.1:${options.port}/index.html?${search}`, seconds);
    return { ...result, engine: `Edge ${browser.version()}` };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  const idleOptions = { warnAt: Number(opt("idle-warn", "1")), refuseAt: Number(opt("idle-refuse", "2")) };
  const sampleIdle = async () => (has("no-idle-check") ? { level: "skipped", busyCores: null, message: "the idle check was skipped (--no-idle-check)" } : await idleCheck(idleOptions));

  // Before anything is built: a busy machine is refused before it is made busier.
  const first = await sampleIdle();
  console.log(`[worker proof] ${first.message}`);
  if (first.level === "refuse" && !has("allow-busy")) {
    console.error("[worker proof] not started. --allow-busy runs anyway and marks every result as under load.");
    process.exit(3);
  }

  if (!has("skip-build")) {
    build();
    if (options.browser === "tauri") buildTauriApp();
  } else if (!existsSync(join(DIST, "index.html"))) throw new Error(`no ${DIST}: run without --skip-build`);

  mkdirSync(RESULTS, { recursive: true });
  const session = `${options.browser}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
  const server = options.browser === "msedge" ? await serveDist(options.port) : null;
  const modesInARun = options.mode === "all" ? 3 : options.mode === "both" ? 2 : 1;
  // the packet phase: five configurations through two transports, of frames at the display's rate, with room for a slow one
  const packetSeconds = options.packets > 0 ? 60 + 10 * ((options.packets + 30) / 30) : 0;
  const seconds = (options.onlyPackets ? 60 : 120 + options.blocks * modesInARun * (options.blockSeconds + 5) * 2) + packetSeconds;
  const results = [];
  try {
    for (let run = 1; run <= options.runs; run++) {
      // The build made the machine busy; each run samples it again, and waits out what the build left behind.
      let idle = await sampleIdle();
      for (let tries = 0; idle.level === "refuse" && !has("allow-busy") && tries < 10; tries++) idle = await sampleIdle();
      if (idle.level === "refuse" && !has("allow-busy")) {
        console.error(`[worker proof] run ${run} not started: ${idle.message}`);
        process.exitCode = 3;
        break;
      }
      const search = new URLSearchParams({
        go: "1",
        host: options.browser,
        load: String(options.load),
        mode: options.mode,
        first: run % 2 === 1 ? "unpaced" : "paced",
        blocks: String(options.blocks),
        blockSeconds: String(options.blockSeconds),
        inFlight: String(options.inFlight),
        phases: options.onlyPackets ? "packets" : "all",
        packets: String(options.packets),
        packetRows: options.packetRows,
      }).toString();
      console.log(`[worker proof] run ${run} of ${options.runs} (${options.browser}; ${idle.message})`);
      let result;
      try {
        result = await (options.browser === "tauri" ? runTauri(search, seconds) : runEdge(search, seconds));
      } catch (error) {
        result = { error: String(error?.stack ?? error) };
      }
      result.runner = {
        session,
        run,
        host: options.browser,
        options,
        idle,
        underLoad: idle.level !== "ok",
        machine: { cpu: os.cpus()[0]?.model, threads: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30), os: `${os.platform()} ${os.release()}` },
      };
      const file = join(RESULTS, `${session}-run${run}.json`);
      writeFileSync(file, `${JSON.stringify(result)}\n`);
      console.log(`[worker proof] wrote ${file}${result.error ? `\n[worker proof] run ${run} FAILED: ${result.error}` : ""}`);
      results.push(result);
    }
  } finally {
    await new Promise((done) => (server ? server.close(done) : done()));
  }

  console.log("");
  console.log(report(results, `${session} (${options.browser}, ${options.onlyPackets ? "packets only" : `load ${options.load}, ${options.blocks} x ${options.blockSeconds} s a mode`}${options.packets > 0 ? `, ${options.packets} packets a row count` : ""})`));
  const good = results.filter((result) => !result.error);
  if (good.length) console.log(`refresh as the worker saw it: ${ms(median(good.map((result) => result.refreshMs)))} ms (${ms(1000 / median(good.map((result) => result.refreshMs)))} Hz)`);
  if (results.some((result) => result.error) && !process.exitCode) process.exitCode = 1;
}

await main();
