#!/usr/bin/env node
// The worker build run (CM2 task W10, from W8′): an exported web build runs the core frame in its dedicated worker.
// `node tools/render-core-frame/worker-build.mjs --build DIR [options]` (--help lists them). Run at each milestone of CM2.
//
// The caller exports: `npm run export -- samples/<name> --out DIR`. This script
// 1. checks the build's files (worker-build/buildCheck.mjs): the core frame's worker chunk, the glue and module it loads
//    relative to itself, and that the page's start-up chunks name none of the core;
// 2. serves the build with its own serve.mjs (as a player would) and checks the content types it sends for the page,
//    the worker's chunk, the glue and the module (application/wasm);
// 3. unless --static-only, opens the page in a browser (Playwright's library, this machine's GPU) with
//    `Graphics.renderCore.frame` and `worker` set before the first World (lib.mjs `installSwitches`, as the reference
//    harness sets `frame`), waits for the frames, and checks through public means only: `__myco.Time.frameCount`
//    stepped, a `coreWorker` worker is running (the browser's list of the page's workers), `Graphics.frameStats.backend`
//    is webgpu, no console error from the page or the worker, no fallback warning, no failed request, and the game's
//    canvas (a screenshot of its element: a canvas handed to a worker can't be read from the page) is not black.
// It writes report.txt, report.json and canvas.png to --out. Exit 0 when everything passed, 1 when anything failed,
// 2 on a usage error.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { launchBrowser } from "../nightcity-bench/run.mjs";
import { checkBuildDir, typeProblems } from "./worker-build/buildCheck.mjs";
import { CORE_WORKER_URL, FALLBACK_LINE, frameCount, installSwitches, largestBox, litShare, parseArgs, probe, problems, reportText, usage } from "./worker-build/lib.mjs";
import { contentTypes, startServeMjs } from "./worker-build/serveBuild.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[render-core-worker-build]";
const SWITCHES = { frame: true, worker: true };
/** A page function from lib.mjs, called on the page's global object (sent as its source text). */
const inPage = (fn, ...args) => `(${fn.toString()})(globalThis${args.map((a) => `, ${JSON.stringify(a)}`).join("")})`;

/** Open the served build with the switches on and collect what the page and its workers did. */
async function runPage(browser, url, o) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript({ content: inPage(installSwitches, SWITCHES) });
  const page = await context.newPage();
  const seen = new WeakSet();
  const consoleErrors = [], fallbacks = [], pageErrors = [], failedRequests = [], workers = [];
  let coreWorker = null, workerClosed = false;
  const ignored = (u) => /\/favicon\.ico$/.test(u);
  const onConsole = (where) => (m) => {
    if (seen.has(m)) return; // a worker's message can come through the page and the worker both
    seen.add(m);
    const text = `${where}: ${m.text()}`;
    if (FALLBACK_LINE.test(m.text())) fallbacks.push(text);
    else if (m.type() === "error") consoleErrors.push(text);
  };
  page.on("console", onConsole("page"));
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  page.on("worker", (w) => {
    workers.push(w.url());
    w.on("console", onConsole(`worker ${w.url().slice(w.url().lastIndexOf("/") + 1)}`));
    if (CORE_WORKER_URL.test(w.url())) {
      coreWorker = w;
      w.on("close", () => (workerClosed = true));
    }
  });
  page.on("requestfailed", (r) => {
    if (!ignored(r.url())) failedRequests.push(`${r.url()} (${r.failure()?.errorText ?? "failed"})`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !ignored(r.url())) failedRequests.push(`${r.url()} (HTTP ${r.status()})`);
  });
  const result = { url, frames: null, workers, workerClosed: false, consoleErrors, fallbacks, pageErrors, failedRequests, lit: null, loadError: null };
  try {
    await page.goto(url, { waitUntil: "load", timeout: o.timeout * 1000 });
    await page.waitForFunction(`${inPage(frameCount)} >= ${o.frames}`, null, { timeout: o.timeout * 1000 });
    await page.waitForTimeout(o.settle * 1000); // late errors and the worker's last frames land here
    Object.assign(result, await page.evaluate(inPage(probe)));
    if (coreWorker && !workerClosed) result.workerAlive = await coreWorker.evaluate("typeof self.postMessage === 'function'").catch(() => false);
    const index = largestBox(result.canvases ?? []);
    if (index >= 0) {
      const png = await page.locator("canvas").nth(index).screenshot();
      writeFileSync(join(o.out, "canvas.png"), png);
      const { default: sharp } = await import("sharp");
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      result.lit = litShare({ width: info.width, height: info.height, channels: info.channels, data });
    }
  } catch (err) {
    result.loadError = String(err?.message ?? err).split("\n")[0];
    result.frames = await page.evaluate(inPage(frameCount)).catch(() => null);
    result.switchSet = await page.evaluate("globalThis.__mycoWorkerBuildSwitch ?? null").catch(() => null);
  } finally {
    result.workerClosed = workerClosed || result.workerAlive === false;
    await context.close();
  }
  return result;
}

export async function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return 0;
  }
  let o;
  try {
    o = parseArgs(argv, root);
  } catch (err) {
    console.error(`${PREFIX} ${err.message}\n\n${usage()}`);
    return 2;
  }
  const build = resolve(o.build);
  if (!existsSync(join(build, "index.html")) || !existsSync(join(build, "serve.mjs"))) {
    console.error(`${PREFIX} ${build} is not a web export (no index.html or serve.mjs): npm run export -- samples/<name> --out DIR`);
    return 2;
  }
  mkdirSync(o.out, { recursive: true });
  const result = { when: new Date().toISOString(), build, static: checkBuildDir(build), sizes: {}, served: null, types: [], page: null, browser: null };
  const f = result.static.facts;
  for (const p of [f.worker, f.glue, f.wasm]) if (p) result.sizes[p] = statSync(join(build, p)).size;
  console.log(`${PREFIX} build check: ${result.static.ok ? "ok" : `${result.static.problems.length} problem(s)`}`);

  const server = await startServeMjs(build);
  let browser = null;
  try {
    result.served = await contentTypes(server.url, ["index.html", f.worker, f.glue, f.wasm].filter(Boolean));
    result.types = typeProblems(result.served);
    if (!o.staticOnly) {
      browser = await launchBrowser({ browser: o.browser, headless: o.headless, software: false });
      result.browser = `${o.browser} ${browser.version()}`;
      result.page = await runPage(browser, server.url, o);
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  const text = reportText(result, o);
  writeFileSync(join(o.out, "report.txt"), text);
  writeFileSync(join(o.out, "report.json"), JSON.stringify({ ...result, problems: problems(result, o) }, null, 2));
  console.log(text);
  console.log(`${PREFIX} report: ${join(o.out, "report.txt")}`);
  return problems(result, o).length === 0 ? 0 : 1;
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
