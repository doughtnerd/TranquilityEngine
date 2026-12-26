#!/usr/bin/env node
// The isolation check (task C26): the game and the editor still run with the render core's files gone and every
// `Graphics.renderCore` switch off. `node tools/render-core-frame/isolation/run.mjs --build DIR [options]` (--help lists them).
//
// The caller builds: `npm run export -- samples/<name> --out DIR` (the sample's player) and `npm run build` (dist/editor/).
// This script copies each to a scratch directory, deletes the core's files from the copy (lib.mjs: found by the names the
// build gave them, listed in the report), serves the copy on this machine, opens it in a browser with Playwright's library
// and checks: frames step (the player's `__myco.Time.frameCount`, the editor's `engine.world.time.frameCount`), the
// switches read off, no console error, no uncaught error, no failed request. It reads `crossOriginIsolated` in each page,
// records each copy's size with and without the core's files, and writes report.txt and report.json to --out.
// Exit 0 when both pass and each had a core file to delete, 1 when one fails, 2 on a usage error.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { launchBrowser, serve } from "../../nightcity-bench/run.mjs";
import { ISOLATION_HEADERS } from "../../render-core-proof/lib.mjs";
import { findCoreFiles, judge, parseArgs, reportText, runOk, sizes, usage } from "./lib.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const PREFIX = "[render-core-isolation]";

/** Every file under `dir` as `{ path (relative, "/"), size }`. */
function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push({ path: relative(dir, full).replace(/\\/g, "/"), size: statSync(full).size });
    }
  };
  walk(dir);
  return out;
}

/** Copy `source` to a new scratch folder and delete the core's files from the copy. Returns the folder, the sizes and the deleted paths. */
function stripCopy(source, label, o) {
  const dir = join(mkdtempSync(join(tmpdir(), `myco-isolation-${label}-`)), "site");
  cpSync(source, dir, { recursive: true });
  const files = listFiles(dir);
  const core = findCoreFiles(files, o.extra);
  for (const f of core) rmSync(join(dir, f.path), { force: true });
  return { dir, sizes: sizes(files, o.extra), deleted: core.map((f) => f.path) };
}

/**
 * Open `url`, wait for `ready` (a function run in the page that returns the frame count), and report what the page did.
 * `probe` runs in the page and returns `{ frames, switches }`.
 */
async function openPage(browser, url, o) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const ignored = (u) => /\/favicon\.ico$/.test(u);
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  page.on("requestfailed", (r) => {
    if (!ignored(r.url())) failedRequests.push(`${r.url()} (${r.failure()?.errorText ?? "failed"})`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !ignored(r.url())) failedRequests.push(`${r.url()} (HTTP ${r.status()})`);
  });
  const result = { url, framesWanted: o.frames, frames: null, switches: null, crossOriginIsolated: null, consoleErrors, pageErrors, failedRequests, loadError: null };
  try {
    await page.goto(url, { waitUntil: "load", timeout: o.timeout * 1000 });
    await page.waitForFunction(
      (n) => {
        const g = globalThis;
        const count = (() => {
          try {
            return g.engine?.world?.time?.frameCount ?? g.__myco?.Time?.frameCount ?? 0; // the editor's hook, then the player's
          } catch {
            return 0; // no World yet
          }
        })();
        return count >= n;
      },
      o.frames,
      { timeout: o.timeout * 1000 },
    );
    await page.waitForTimeout(o.settle * 1000); // late requests and errors land here
    const probe = await page.evaluate(() => {
      const g = globalThis;
      let frames = null;
      try {
        frames = g.engine?.world?.time?.frameCount ?? g.__myco?.Time?.frameCount ?? null;
      } catch {
        frames = null;
      }
      const sw = g.__myco?.Graphics?.renderCore ?? g.engine?.Graphics?.renderCore ?? null;
      const switches = sw ? Object.fromEntries(Object.entries(sw).filter(([, v]) => typeof v === "boolean")) : null;
      return { frames, switches, crossOriginIsolated: g.crossOriginIsolated === true };
    });
    Object.assign(result, probe);
  } catch (err) {
    result.loadError = String(err?.message ?? err).split("\n")[0];
    result.crossOriginIsolated = await page.evaluate(() => globalThis.crossOriginIsolated === true).catch(() => null);
  } finally {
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
  const targets = [
    { name: "player", source: resolve(o.build), path: "index.html" },
    { name: "editor", source: resolve(o.editor), path: `editor.html?sample=${encodeURIComponent(o.sample)}` },
  ];
  for (const t of targets) {
    if (!existsSync(join(t.source, t.path.split("?")[0]))) {
      console.error(`${PREFIX} ${t.source} has no ${t.path.split("?")[0]}: build it first (npm run export / npm run build)`);
      return 2;
    }
  }
  const copies = [];
  const servers = [];
  const scratch = [];
  let browser = null;
  try {
    browser = await launchBrowser({ browser: o.browser, headless: o.headless, software: false });
    for (const t of targets) {
      const strip = stripCopy(t.source, t.name, o);
      scratch.push(strip.dir);
      console.log(`${PREFIX} ${t.name}: deleted ${strip.deleted.length} core file(s) from ${strip.dir}`);
      const server = await serve(strip.dir, o.port, null, null, o.isolated ? ISOLATION_HEADERS : null);
      servers.push(server);
      const page = await openPage(browser, server.url + t.path, o);
      copies.push({ name: t.name, source: t.source, sizes: strip.sizes, deleted: strip.deleted, page, ...judge(page) });
      console.log(`${PREFIX} ${t.name}: ${copies.at(-1).ok ? "ok" : "problems"}`);
    }
  } finally {
    await browser?.close();
    for (const s of servers) await s.close();
    if (!o.keep) for (const d of scratch) rmSync(resolve(d, ".."), { recursive: true, force: true });
    else console.log(`${PREFIX} kept: ${scratch.join(", ")}`);
  }
  const run = { when: new Date().toISOString(), browser: o.browser, isolated: o.isolated, copies };
  mkdirSync(o.out, { recursive: true });
  const text = reportText(run);
  writeFileSync(join(o.out, "report.txt"), text);
  writeFileSync(join(o.out, "report.json"), JSON.stringify(run, null, 2));
  console.log(text);
  console.log(`${PREFIX} report: ${join(o.out, "report.txt")}`);
  return runOk(run) ? 0 : 1;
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
