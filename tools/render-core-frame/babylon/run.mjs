#!/usr/bin/env node
// Babylon's arm of the reference harness (task C10; core-frame.md §4, ruling R74): Babylon's frame's targets for a scene
// at a stopped clock and the scene's camera, read back through WebGPU in the page and written as files the core's arm
// (task F6) compares against, and the control: Babylon against Babylon, whose differences are the noise floor a comparison
// is judged against. `node tools/render-core-frame/babylon/run.mjs --build DIR [options]` (--help lists them).
//
// The caller builds: `npm run build` (the player in dist/player/), then `npm run export -- samples/<name> --out DIR`.
// For each of --loads page loads (a fresh browser context each) this serves DIR, injects page.mjs's capture before any
// page script, opens the player, waits until it has drawn --warm frames, stops the clock (`Time.timeScale = 0`), sets
// the tier, the GI switch and the post preset through the public API (page.mjs `configureEngine`), lets --hold frames
// present, then takes --captures captures --between frames apart. A capture arms the page, lets one whole frame run, and
// reads every target the frame left (page.mjs says how each is found). Each target is written to
// <out>/load-<l>/capture-<c>/cam<i>.<target>.mtgt (lib.mjs `encodeTargetFile`: a JSON header, then f32 samples for float
// and depth targets, u8 RGBA for 8-bit ones), with capture.json beside them and, unless --no-pngs, canvas.png (the
// canvas as a screenshot, for picture.mjs). Every capture is compared with the first (lib.mjs `compareCapture`), and the
// largest differences per target, within one load and across loads, are the noise floor in report.txt and report.json.
// Exit 0 when every expected target was captured every time and nothing disagreed, 1 otherwise, 2 on a usage error.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { launchBrowser, serve } from "../../nightcity-bench/run.mjs";
import { captureFolder, captureProblems, compareCapture, controlPairs, decodeTexels, encodeTargetFile, noiseFloor, parseArgs, reportText, targetFileName, usage } from "./lib.mjs";
import { configureEngine, installTargetCapture } from "./page.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const PREFIX = "[render-core-babylon]";

/** The targets every capture must hold under a preset (camera 0): the post preset `targets` makes the geometry pass write each of the f1 geometry targets. */
function expectedTargets(post) {
  const always = ["cam0.canvas", "cam0.lit_opaque", "cam0.scene_colour"];
  if (post !== "targets") return always;
  return [...always, "cam0.depth", "cam0.gbuffer.view_depth", "cam0.gbuffer.normal", "cam0.gbuffer.velocity", "cam0.gbuffer.reflectivity", "cam0.gbuffer.albedo"];
}

/** Resolves after `n` frames the browser has presented (the clock is stopped, so the World's frame count is not read). */
const presented = (page, n) =>
  page.evaluate(
    (frames) =>
      new Promise((done) => {
        let left = frames;
        const tick = () => (--left <= 0 ? done() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    Math.max(1, n),
  );

/** One capture: arm, let a whole frame run, collect; each target decoded, written, and compared with the first capture's. */
async function capture(page, o, at, first, comparisons) {
  await page.evaluate(() => globalThis.__mycoTargetCapture.arm());
  // Armed between frames (an evaluate is a task, never inside the engine's frame); two animation frames later at least one
  // whole engine frame has run, and the disarm in collect() is again between frames.
  await presented(page, 2);
  const found = await page.evaluate(() => globalThis.__mycoTargetCapture.collect());
  const folder = join(o.out, captureFolder(at.load, at.capture));
  mkdirSync(folder, { recursive: true });
  const targets = [];
  for (const t of found.targets) {
    const bytes = Buffer.from(await page.evaluate((key) => globalThis.__mycoTargetCapture.read(key), t.key), "base64");
    const image = decodeTexels(t.gpuFormat, bytes, t.width, t.height, t.bytesPerRow);
    const header = { target: t.target, camera: t.camera, gpuFormat: t.gpuFormat, pass: t.pass, textureLabel: t.textureLabel, identifiedBy: t.identifiedBy, sample: o.sample, tier: o.tier, post: o.post, load: at.load, capture: at.capture, renderer: "babylon" };
    writeFileSync(join(folder, targetFileName(t.camera, t.target)), encodeTargetFile(image, header));
    targets.push({ camera: t.camera, target: t.target, gpuFormat: t.gpuFormat, width: t.width, height: t.height, pass: t.pass, textureLabel: t.textureLabel, identifiedBy: t.identifiedBy, file: targetFileName(t.camera, t.target) });
    const key = t.key;
    if (!first.has(key)) {
      if (at.load === 0 && at.capture === 0) first.set(key, { image, gpuFormat: t.gpuFormat });
      continue;
    }
    const base = first.get(key);
    try {
      comparisons.push({ camera: t.camera, target: t.target, gpuFormat: t.gpuFormat, sameLoad: at.load === 0, comparison: compareCapture(t.target, t.gpuFormat, base.image, image) });
    } catch (err) {
      found.notes.push(`cam${t.camera}.${t.target} can't be compared with the first capture's: ${err.message}`);
    }
  }
  await page.evaluate(() => globalThis.__mycoTargetCapture.forget());
  if (o.pngs) await page.locator("canvas").first().screenshot({ path: join(folder, "canvas.png") }).catch((err) => found.notes.push(`the canvas screenshot failed: ${err.message.split("\n")[0]}`));
  const record = { load: at.load, capture: at.capture, targets, passes: found.passes, notes: found.notes };
  writeFileSync(join(folder, "capture.json"), JSON.stringify(record, null, 2));
  console.log(`${PREFIX} load ${at.load + 1} capture ${at.capture + 1}: ${targets.map((t) => `cam${t.camera}.${t.target}`).join(", ") || "no targets"}${found.notes.length ? `; ${found.notes.length} note(s)` : ""}`);
  return record;
}

/** One page load: open, wait, stop the clock, configure, hold, then its captures. */
async function load(browser, url, o, index, first, comparisons, facts) {
  const [width, height] = o.size.split("x").map(Number);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (err) => errors.push(`uncaught: ${err.message}`));
    page.on("console", (msg) => msg.type() === "error" && errors.push(`console: ${msg.text()}`));
    await page.addInitScript({ content: `(${installTargetCapture.toString()})(globalThis);` });
    console.log(`${PREFIX} load ${index + 1} / ${o.loads}: ${url}`);
    await page.goto(url, { waitUntil: "load", timeout: o.timeout * 1000 });
    if (!(await page.evaluate(() => globalThis.__mycoTargetCapture?.supported === true))) throw new Error("the page has no WebGPU: Babylon's WebGPU frame can't be captured (is the browser on a GPU?)");
    await page.waitForFunction(
      (n) => {
        try {
          const m = globalThis.__myco;
          return m.Time.frameCount >= n && m.Graphics.frameStats.triangles > 0;
        } catch {
          return false; // no World yet
        }
      },
      o.warm,
      { timeout: o.timeout * 1000 },
    );
    await page.evaluate(() => void (globalThis.__myco.Time.timeScale = 0));
    const configured = await page.evaluate(`(${configureEngine.toString()})(globalThis.__myco, ${JSON.stringify({ tier: o.tier, gi: o.gi, post: o.post })})`);
    if (index === 0) Object.assign(facts, configured);
    for (const n of configured.notes) console.log(`${PREFIX} ${n}`);
    await presented(page, o.hold);
    const records = [];
    for (let c = 0; c < o.captures; c++) {
      if (c > 0) await presented(page, o.between);
      records.push(await capture(page, o, { load: index, capture: c }, first, comparisons));
    }
    if (errors.length) records[0].notes.push(...errors.map((e) => `load ${index}: ${e}`));
    if (index === 0) facts.browserVersion = browser.version();
    return records;
  } finally {
    await context.close();
  }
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
  o.build = resolve(o.build);
  o.out = resolve(o.out);
  if (!existsSync(join(o.build, "index.html"))) {
    console.error(`${PREFIX} ${o.build} has no index.html: export the sample first (npm run build, then npm run export -- samples/${o.sample} --out DIR)`);
    return 2;
  }
  mkdirSync(o.out, { recursive: true });
  const browser = await launchBrowser({ browser: o.browser, headless: o.headless, software: false });
  const server = await serve(o.build, o.port, null, null, null);
  const first = new Map();
  const comparisons = [];
  const facts = {};
  const captures = [];
  try {
    for (let l = 0; l < o.loads; l++) captures.push(...(await load(browser, `${server.url}index.html`, o, l, first, comparisons, facts)));
  } finally {
    await browser.close();
    await server.close();
  }
  // controlPairs names the pairs compared (each capture after the first against the first); the comparisons were made as
  // the captures came, so the first capture's images were the only ones held.
  const pairs = controlPairs(captures.map((c) => ({ load: c.load, capture: c.capture })));
  const run = {
    when: new Date().toISOString(),
    sample: o.sample,
    build: o.build,
    browser: o.browser,
    browserVersion: facts.browserVersion ?? null,
    headless: o.headless,
    size: o.size,
    tier: o.tier,
    quality: facts.quality ?? null,
    gi: facts.gi ?? o.gi,
    post: o.post,
    postRead: facts.post ?? null,
    switches: facts.switches ?? null,
    loads: o.loads,
    perLoad: o.captures,
    warm: o.warm,
    hold: o.hold,
    between: o.between,
    pairs,
    captures,
    floor: noiseFloor(comparisons),
    problems: [],
  };
  run.problems = captureProblems(captures, expectedTargets(o.post));
  if (run.quality !== null && run.quality !== o.tier) run.problems.push(`Graphics.quality reads ${run.quality}, not ${o.tier}`);
  for (const [k, v] of Object.entries(run.switches ?? {})) if (v) run.problems.push(`Graphics.renderCore.${k} is on: this is not Babylon's frame alone`);
  const text = reportText(run);
  writeFileSync(join(o.out, "report.txt"), text);
  writeFileSync(join(o.out, "report.json"), JSON.stringify(run, null, 2));
  console.log(text);
  console.log(`${PREFIX} report: ${join(o.out, "report.txt")}`);
  return run.problems.length ? 1 : 0;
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
