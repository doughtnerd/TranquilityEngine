#!/usr/bin/env node
// The seam proof's runner (README.md). One command: builds the proof's module, serves the page from a dev server of
// its own, opens it in Edge, waits for its verdict, compares the cascade layers the page read back (G2) with
// tools/render-core-proof/depthCompare.mjs, prints everything, and closes what it opened.
//
//   node spikes/render-core/seam/run.mjs
//
//   --skip-build     use the out/ already built
//   --port N         the server's port (default 3941)
//   --seconds N      how long the page may take (default 120)
//   --keep-open      leave the window open until it is closed by hand
//
// Needs Node 22 or newer with the repository's node_modules, the tools `npm run build:render` needs, and Edge.
// The product module the page loads is the committed one: run `npm run build:render` after changing native/render.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { depthCompare, describeDepthCompare } from "../../../tools/render-core-proof/depthCompare.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const port = Number(opt("port", "3941"));
const seconds = Number(opt("seconds", "120"));

if (!has("skip-build")) {
  const built = spawnSync(process.execPath, [join(here, "build.mjs")], { stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

/** A layer the page read back: `{ name, format, width, height, step, a, b }`, the two images as base64 of f32. */
function floats(base64) {
  const bytes = Buffer.from(base64, "base64");
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

const KEEP_DRAWING = ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"];
let failed = false;
const server = await createServer({ configFile: join(here, "vite.config.ts"), server: { port, strictPort: true }, logLevel: "warn" });
await server.listen();
let browser = null;
try {
  browser = await chromium.launch({ channel: "msedge", headless: false, args: KEEP_DRAWING });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`[page error] ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") console.log(`[page ${message.type()}] ${message.text()}`);
  });
  await page.goto(`http://localhost:${port}/spikes/render-core/seam/index.html`, { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.result !== undefined, null, { timeout: seconds * 1000, polling: 250 });
  const version = browser.version();
  const text = await page.evaluate(() => document.getElementById("out").textContent);
  const result = await page.evaluate(() => document.body.dataset.result);
  console.log(`Edge ${version}`);
  console.log(text);
  failed = result !== "pass";

  // G2's layers, compared here, outside the page.
  const pairs = await page.evaluate(() => globalThis.__seamProofDepthPairs ?? []);
  for (const pair of pairs) {
    const verdict = depthCompare({ format: pair.format, width: pair.width, height: pair.height, step: pair.step, a: floats(pair.a), b: floats(pair.b) });
    console.log(`${verdict.equal ? "ok  " : "FAIL"}  runner, depthCompare: ${pair.name}: ${describeDepthCompare(verdict)}`);
    if (!verdict.equal && !pair.expectDifferent) failed = true;
    if (verdict.equal && pair.expectDifferent) failed = true;
  }
  console.log(failed ? "RUNNER: FAIL" : "RUNNER: PASS");
  if (has("keep-open")) await page.waitForEvent("close", { timeout: 0 });
} catch (error) {
  failed = true;
  console.log(`RUNNER: FAIL: ${error?.stack ?? error}`);
} finally {
  await browser?.close().catch(() => {});
  await server.close();
}
process.exit(failed ? 1 : 0);
