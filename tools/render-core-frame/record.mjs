#!/usr/bin/env node
// The views a person judges (views.mjs): videos and pictures of them for one who is not at the machine they run on, or
// with --watch N, for one who is, each played N times in the window under a line that says what to look for, and nothing kept.
// `node tools/render-core-frame/record.mjs --build DIR --view NAME` opens an export, plays the view and writes
// <out>/<view>-<frame>.mp4 (.webm where the browser has no MP4 recorder) and <view>-<frame>-<n>.png. Encoding takes some of
// the machine's time: nothing here measures speed.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMainModule } from "../isMainModule.mjs";
import { openExport } from "./open.mjs";
import { VIEWS } from "./views.mjs";

const SIZE = { width: 1280, height: 720 };

const USAGE = `node tools/render-core-frame/record.mjs --build DIR --view NAME [--out DIR] [--watch TIMES] [--frame core|babylon] [--browser NAME] [--timeout SECONDS]
  --build DIR   an export of the view's fixture (npm run export -- tools/render-core-frame/fixtures/<fixture> --out DIR)
  --out DIR     default test-results/recordings; --frame default core; --browser default msedge; --timeout default 180
  --watch TIMES plays the view that often for someone at the screen and writes nothing
views:
${Object.entries(VIEWS).map(([name, v]) => `  ${name.padEnd(18)} ${v.project}: ${v.says}`).join("\n")}`;

export function parseArgs(argv) {
  const o = { build: null, view: null, out: "test-results/recordings", watch: 0, frame: "core", browser: "msedge", timeout: 180 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].slice(2), v = argv[i + 1];
    if (!argv[i].startsWith("--") || !Object.hasOwn(o, key)) throw new Error(`no option ${argv[i]}`);
    if (v === undefined) throw new Error(`${argv[i]} wants a value`);
    o[key] = key === "timeout" || key === "watch" ? Number(v) : v;
  }
  if (!o.build) throw new Error("--build is needed");
  if (!Object.hasOwn(VIEWS, o.view ?? "")) throw new Error(`--view wants one of ${Object.keys(VIEWS).join(", ")}, not "${o.view}"`);
  if (!["core", "babylon"].includes(o.frame)) throw new Error(`--frame wants core or babylon, not "${o.frame}"`);
  if (!Number.isInteger(o.watch) || o.watch < 0) throw new Error("--watch wants a whole number of times");
  if (!(o.timeout > 0)) throw new Error("--timeout wants a number of seconds");
  return o;
}

/**
 * In the page: plays `play` for `seconds` while the canvas is recorded. Returns the video and the pictures at `stills`,
 * as base64, and how many frames went by. With `watch`, plays it that often under `caption` and returns the frames alone.
 */
async function recordView({ play, seconds, stills, width, height, watch, caption }) {
  const M = globalThis.__myco, step = new Function(`return (${play})`)();
  const canvas = document.querySelector("canvas"), kept = {}, places = new Map();
  const hold = (node, by) => {
    const t = node.transform;
    if (!places.has(node)) places.set(node, [t.position.x, t.position.y, t.position.z]);
    t.position = places.get(node).map((v, k) => v + by[k]);
  };
  if (watch > 0) {
    const line = document.createElement("div");
    line.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:6px 10px;font:14px sans-serif;color:#fff;background:#000a;pointer-events:none";
    document.body.append(line);
    let frames = 0;
    for (let n = 1; n <= watch; n++) {
      line.textContent = `${caption} (${n} of ${watch})`;
      const start = performance.now();
      for (let at = 0; at < seconds; at = (performance.now() - start) / 1000, frames++) {
        step(M, at, kept, hold);
        await new Promise(requestAnimationFrame);
      }
    }
    return { frames, pictures: [] };
  }
  const text = async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const type = ["video/mp4;codecs=avc1.64002A", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(canvas.captureStream(60), { mimeType: type, videoBitsPerSecond: 12e6 }), parts = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const stopped = new Promise((done) => (recorder.onstop = done));
  const wanted = [...stills], pictures = [];
  recorder.start();
  const start = performance.now();
  let frames = 0;
  for (let at = 0; at < seconds; at = (performance.now() - start) / 1000, frames++) {
    step(M, at, kept, hold);
    await new Promise(requestAnimationFrame);
    if (at >= wanted[0]) {
      wanted.shift();
      const c = new OffscreenCanvas(width, height);
      c.getContext("2d").drawImage(canvas, 0, 0, width, height);
      pictures.push(c.convertToBlob({ type: "image/png" }));
    }
  }
  recorder.stop();
  await stopped;
  return { type, frames, video: await text(new Blob(parts, { type })), pictures: await Promise.all(pictures.map(async (p) => text(await p))) };
}

async function run(o) {
  const view = VIEWS[o.view], out = resolve(o.out), name = `${o.view}-${o.frame}`;
  if (!o.watch) mkdirSync(out, { recursive: true });
  const { page, holds, errors, warnings, close } = await openExport({ ...o, ...view.o }, SIZE);
  try {
    await page.waitForTimeout(view.settle * 1000);
    const r = await page.evaluate(recordView, { play: view.play.toString(), seconds: view.seconds, stills: view.stills, watch: o.watch, caption: `${name}: ${view.says}`, ...SIZE });
    const files = r.video === undefined ? [] : [[`${name}.${r.type.startsWith("video/mp4") ? "mp4" : "webm"}`, r.video], ...r.pictures.map((p, i) => [`${name}-${i + 1}.png`, p])];
    for (const [file, data] of files) {
      const bytes = Buffer.from(data, "base64");
      writeFileSync(join(out, file), bytes);
      console.log(`${join(out, file)} (${(bytes.length / 1e6).toFixed(1)} MB)`);
    }
    console.log(`${name}: ${r.frames} frames in ${view.seconds * (o.watch || 1)} s, with ${JSON.stringify(holds)}\nlook for: ${view.says}`);
  } finally {
    await close();
  }
  for (const w of [...warnings].slice(0, 12)) console.log(`page warning: ${w}`);
  for (const e of new Set(errors)) console.log(`page error: ${e}`);
  return errors.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes("--help")) console.log(USAGE);
  else {
    let o;
    try {
      o = parseArgs(process.argv.slice(2));
    } catch (err) {
      console.error(`${err.message}\n${USAGE}`);
      process.exit(2);
    }
    process.exitCode = await run(o);
  }
}
