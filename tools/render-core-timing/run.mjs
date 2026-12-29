#!/usr/bin/env node
// The two-World timing station (task F9; core-frame.md §4.4 option A; ruling R84 of docs/plans/2026-12-core-frame-cm2.md):
// `node tools/render-core-timing/run.mjs --build DIR --project DIR [options]` (--help lists them). README.md beside it
// says how to run it and what a quiet machine means.
//
// The caller builds: `npm run build`, then `npm run export -- samples/<name> --out DIR`. Each launch is a fresh browser
// context on a served copy of DIR (cross-origin isolated by default), whose project.json is served with the run's tier
// as its default (project.mjs). Before any page script, `Graphics.renderCore.frame` is set for slot 0 the moment the
// player publishes the engine (render-core-frame/page.mjs `installFrameSwitch`); once the player runs, the station
// (page.mjs) makes slot 1 with the switch set for it, replays the bench's camera path in blocks that alternate the slots,
// and hands back each slot's per-frame columns. Each launch is written to <out>/launch-<n>-<mode>.json with the page's
// console lines, then report.json and report.txt (report.mjs) from all of them. The rows are recorded, not gated.
//
// `--profile` (task X2, the design's F12) is another run of the same station: one page load an arm with the recorder
// (recorder.mjs) put in before any page script, and a report of its own (profile.mjs, profileReport.mjs): shares and draws.
//
// Exit 0 when every launch ran with no problem; 1 when one had a problem (the report lists it); 2 on a usage error; 3
// when the idle check refused to start a launch (what ran is reported).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { launchBrowser, serve } from "../nightcity-bench/run.mjs";
import { idleCheck } from "../render-core-proof/idle.mjs";
import { ISOLATION_HEADERS } from "../render-core-proof/lib.mjs";
import { installFrameSwitch } from "../render-core-frame/page.mjs";
import { call, checkBuildProject } from "../render-core-frame/run.mjs";
import { parseArgs, usage } from "./args.mjs";
import { coreDrew } from "./drew.mjs";
import { frameParts } from "./frameParts.mjs";
import { playerStarted, startTimingStation, stationProgress } from "./page.mjs";
import { PATH, forwardOfQuaternion, orbitOf, poseAt } from "./path.mjs";
import { buildProfile } from "./profile.mjs";
import { profileText } from "./profileReport.mjs";
import { timingProject } from "./project.mjs";
import { installRecorder } from "./recorder.mjs";
import { buildReport, reportText } from "./report.mjs";
import { planFrame, slotsOf, warmSlot } from "./schedule.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[render-core-timing]";
/** Frames the player draws before the station starts. */
const START_FRAMES = 30;
/** The page's step: content advances this much a frame (the bench's FIXED_DT). */
const FIXED_DT = 1 / 60;

/** The functions the page gets as `lib`, as source text (each self-contained). */
export function pageLib() {
  return `{ planFrame: ${planFrame}, warmSlot: ${warmSlot}, poseAt: ${poseAt}, orbitOf: ${orbitOf}, forwardOfQuaternion: ${forwardOfQuaternion}, frameParts: ${frameParts} }`;
}

/** The station's configuration for a launch of `mode` under options `o`. */
export function stationConfig(o, mode) {
  return { arms: slotsOf(mode), plan: o.plan, clock: o.clock, worker: o.worker, fixedDt: FIXED_DT, pathNode: PATH.node, lookAhead: PATH.lookAhead, orbitRadius: PATH.orbitRadius, maxLoadFrames: 6000, profile: o.profile };
}

/** The launch file's name: `launch-01-ab.json`. */
export function launchFile(index, mode) {
  return `launch-${String(index).padStart(2, "0")}-${mode}.json`;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The machine in a line, as stage (b)'s report gives it. */
function machineLine() {
  const c = cpus();
  return `${platform()} ${release()}, ${c[0]?.model?.trim() ?? "unknown CPU"}, ${c.length} logical cores, ${(totalmem() / 2 ** 30).toFixed(1)} GB, Node ${process.version}`;
}

/** The commit and whether the tree is clean. */
function commitLine() {
  const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim();
  if (!sha) return null;
  const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout?.trim();
  return `${sha} (${dirty ? "uncommitted changes" : "clean"})`;
}

/** One launch: served, switched, started, run to the end; resolves to its record. */
async function runLaunch(browser, url, o, at) {
  const [width, height] = o.size.split("x").map(Number);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const arms = slotsOf(at.mode);
  const record = { index: at.index, mode: at.mode, arms, started: new Date().toISOString(), seconds: null, idle: at.idle, console: [], problems: [], notes: [], station: null, drew: null };
  const began = Date.now();
  try {
    await context.route("**/project/project.json", async (route) => {
      const response = await route.fetch();
      const patched = timingProject(await response.json(), o.tier);
      if (patched.refused) record.problems.push(patched.refused);
      else record.notes.push(...patched.notes);
      await route.fulfill({ response, json: patched.project });
    });
    const page = await context.newPage();
    page.on("console", (msg) => {
      const text = msg.text();
      if (msg.type() === "warning" || msg.type() === "error" || text.startsWith("[myco]")) record.console.push({ type: msg.type(), text });
    });
    page.on("pageerror", (err) => record.console.push({ type: "pageerror", text: err.message }));
    await page.addInitScript({ content: `${call(installFrameSwitch, "globalThis", JSON.stringify(arms[0] === "core"))};` });
    if (o.profile) await page.addInitScript({ content: `${call(installRecorder, "globalThis")};` });
    console.log(`${PREFIX} launch ${at.index} of ${at.of}: ${at.mode} (slot 0 ${arms[0]}${arms[1] ? `, slot 1 ${arms[1]}` : ""})`);
    const deadline = began + o.timeoutMin * 60_000;
    await page.goto(url, { waitUntil: "load", timeout: o.timeoutMin * 60_000 });
    await page.waitForFunction(call(playerStarted, "globalThis", String(START_FRAMES)), null, { timeout: Math.max(1000, deadline - Date.now()), polling: 500 });
    const setup = await page.evaluate(`(${startTimingStation})(globalThis, ${JSON.stringify(stationConfig(o, at.mode))}, ${pageLib()})`);
    console.log(`${PREFIX}   slots: ${setup.names.map((n, s) => `${s}: "${n}" (frame switch ${setup.switchAtCreation[s]})`).join(", ")}`);
    let said = 0;
    for (;;) {
      const p = await page.evaluate(call(stationProgress, "globalThis"));
      if (!p) throw new Error("the station's state is gone (the page reloaded?)");
      if (p.done) {
        if (p.failed) throw new Error(p.failed);
        break;
      }
      if (Date.now() > deadline) throw new Error(`the launch did not finish in ${o.timeoutMin} minutes (last: ${p.progress})`);
      if (Date.now() - said > 30_000) {
        console.log(`${PREFIX}   ${p.progress}`);
        said = Date.now();
      }
      await sleep(2000);
    }
    record.station = await page.evaluate(() => globalThis.__mycoTiming.result);
    if (!record.browserVersion) record.browserVersion = browser.version();
  } catch (err) {
    record.problems.push(String(err?.message ?? err).split("\n")[0]);
    console.error(`${PREFIX} launch ${at.index} (${at.mode}) failed: ${err?.stack ?? err}`);
  } finally {
    record.seconds = Math.round((Date.now() - began) / 1000);
    record.drew = arms.includes("core") ? coreDrew(record.console) : null;
    await context.close();
  }
  return record;
}

/** The launch files of a finished run, in launch order. */
export function readLaunches(dir) {
  return readdirSync(dir)
    .filter((n) => /^launch-\d+-[a-z]+\.json$/.test(n))
    .sort()
    .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
}

/** report.json and report.txt in `out` from the run's facts and launches (a timing's or a profile's); returns the report. */
function writeReport(out, meta, launches) {
  const report = meta.profile ? buildProfile(meta, launches) : buildReport(meta, launches);
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  const text = meta.profile ? profileText(report) : reportText(report);
  writeFileSync(join(out, "report.txt"), text);
  return { report, text };
}

/** --report: a finished run's report again, from its run.json and launch files. */
function reportAgain(o) {
  const from = resolve(o.report), out = resolve(o.out);
  let meta;
  try {
    meta = JSON.parse(readFileSync(join(from, "run.json"), "utf8"));
  } catch (err) {
    console.error(`${PREFIX} ${from} has no readable run.json: ${err.message}`);
    return 2;
  }
  mkdirSync(out, { recursive: true });
  const { report, text } = writeReport(out, meta, readLaunches(from));
  console.log(text);
  console.log(`${PREFIX} report: ${join(out, "report.txt")}`);
  return report.problems.length ? 1 : 0;
}

export async function main(argv) {
  let o;
  try {
    o = parseArgs(argv, root);
  } catch (err) {
    console.error(`${PREFIX} ${err.message}\n\n${usage()}`);
    return 2;
  }
  if (o.help) {
    console.log(usage());
    return 0;
  }
  if (o.report) return reportAgain(o);
  o.build = resolve(o.build);
  o.out = resolve(o.out);
  if (!existsSync(join(o.build, "index.html"))) {
    console.error(`${PREFIX} ${o.build} has no index.html: export the project first (npm run build, then npm run export -- ${o.project} --out DIR)`);
    return 2;
  }
  const checked = checkBuildProject(o.build, resolve(o.project));
  if (checked.refused) {
    console.error(`${PREFIX} ${checked.refused}`);
    return 2;
  }
  for (const n of checked.notes) console.warn(`${PREFIX} ${n}`);
  mkdirSync(o.out, { recursive: true });
  const meta = {
    generated: null,
    method: o.profile ? "profile" : o.method,
    profile: o.profile,
    sample: o.sample,
    tier: o.tier,
    size: o.size,
    machine: machineLine(),
    browser: null,
    commit: commitLine(),
    build: o.build,
    project: resolve(o.project),
    plan: o.plan,
    clock: o.clock,
    worker: o.worker,
    isolation: o.isolation,
    problems: [...checked.notes],
  };
  const browser = await launchBrowser({ browser: o.browser, headless: o.headless, software: false });
  meta.browser = `${o.browser} ${browser.version()}, ${o.headless ? "headless" : "headed"}`;
  const server = await serve(o.build, o.port, null, null, o.isolation ? ISOLATION_HEADERS : null);
  const launches = [];
  let refused = false;
  try {
    for (let i = 0; i < o.order.length; i++) {
      const mode = o.order[i];
      if (o.rest > 0) await sleep(o.rest * 1000);
      let idle = null;
      if (o.idleCheck) {
        idle = await idleCheck({ warnAt: o.idleWarn, refuseAt: o.idleRefuse });
        console.log(`${PREFIX} idle check: ${idle.message}`);
        if (idle.level === "refuse") {
          meta.problems.push(`launch ${i + 1} not started: ${idle.message}`);
          refused = true;
          break;
        }
      } else idle = { level: "skipped", busyCores: null, message: "the idle check was skipped (--no-idle-check)" };
      const record = await runLaunch(browser, `${server.url}index.html`, o, { index: i + 1, of: o.order.length, mode, idle });
      writeFileSync(join(o.out, launchFile(i + 1, mode)), JSON.stringify(record));
      launches.push(record);
    }
  } finally {
    await browser.close();
    await server.close();
  }
  meta.generated = new Date().toISOString();
  writeFileSync(join(o.out, "run.json"), JSON.stringify(meta, null, 2));
  const { report, text } = writeReport(o.out, meta, launches);
  console.log(text);
  console.log(`${PREFIX} report: ${join(o.out, "report.txt")}`);
  if (refused) return 3;
  return report.problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`${PREFIX} ${err.stack ?? err}`);
      process.exit(1);
    },
  );
}
