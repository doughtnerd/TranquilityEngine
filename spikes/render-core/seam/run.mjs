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

/** An image the page read back, as it crosses to the runner: base64 of its f32 texels. */
function floats(base64) {
  const bytes = Buffer.from(base64, "base64");
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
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

  // G2's layers, compared here, outside the page. The page lists pairs, `{ name, format, width, height, step, a, b,
  // expectDifferent }`, where `a` and `b` are keys of the images it read back (`__seamProofDepthImages`); each image
  // is fetched once.
  const pairs = await page.evaluate(() => globalThis.__seamProofDepthPairs ?? []);
  const images = new Map();
  const image = async (key) => {
    if (!images.has(key)) {
      const base64 = await page.evaluate((name) => {
        const texels = globalThis.__seamProofDepthImages?.[name];
        if (!texels) return null;
        const bytes = new Uint8Array(texels.buffer, texels.byteOffset, texels.byteLength);
        let text = "";
        for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
        return btoa(text);
      }, key);
      if (base64 === null) throw new Error(`the page read back no image "${key}"`);
      images.set(key, floats(base64));
    }
    return images.get(key);
  };
  let texels = 0;
  for (const pair of pairs) {
    const verdict = depthCompare({ format: pair.format, width: pair.width, height: pair.height, step: pair.step ?? undefined, a: await image(pair.a), b: await image(pair.b) });
    texels += verdict.texels;
    const asExpected = verdict.equal !== !!pair.expectDifferent;
    console.log(`${asExpected ? "ok  " : "FAIL"}  runner, depthCompare${pair.expectDifferent ? " (these must differ)" : ""}: ${pair.name}: ${describeDepthCompare(verdict)}`);
    if (!asExpected) failed = true;
  }
  console.log(`runner: ${pairs.length} pairs of layers compared, ${texels} texels, from ${images.size} images`);
  if (pairs.length === 0) {
    console.log("FAIL  runner: the page handed over no layers to compare");
    failed = true;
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
