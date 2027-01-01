#!/usr/bin/env node
// Whether a picture hangs on the way the camera came to it (register K125). What the renderer keeps over frames (the
// pages of the virtual shadow maps, histories, kept maps) may go wrong only while the camera moves, which no capture of
// a still camera shows. `node tools/render-core-frame/arrive.mjs --build DIR --view NAME` (--help lists the options)
// plays one of views.mjs' views to its end in one page, and puts another page where the view ends at once. Both settle,
// and the two pictures are compared: they are of the same scene from the same place, so they are to be the same.
//
// For a person it writes <out>/<view>-came.png, <view>-stood.png and <view>-apart.png (how far apart, white at 32 levels).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMainModule } from "../isMainModule.mjs";
import { openExport } from "./open.mjs";
import { encodePng } from "./png.mjs";
import { VIEWS } from "./views.mjs";

const SIZE = { width: 1280, height: 720 };
/** Levels of 0 to 255 within which a pixel is the same: what dither and a last step of a blend leave. */
const LEVEL = 8;

const USAGE = `node tools/render-core-frame/arrive.mjs --build DIR --view NAME [options]
  --build DIR        an export of the view's fixture; --view one of ${Object.keys(VIEWS).join(", ")}
  --out DIR          default test-results/arrive; --frame core|babylon (default core)
  --settle SECONDS   how long each picture stands before it is read (default 6)
  --most PERCENT     exit 1 when more of the picture is over ${LEVEL} levels apart (default 0.2)
  --browser NAME     default msedge; --timeout SECONDS (default 180)`;

export function parseArgs(argv) {
  const o = { build: null, view: null, out: "test-results/arrive", frame: "core", settle: 6, most: 0.2, browser: "msedge", timeout: 180 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].slice(2), v = argv[i + 1];
    if (!argv[i].startsWith("--") || !Object.hasOwn(o, key)) throw new Error(`no option ${argv[i]}`);
    if (v === undefined) throw new Error(`${argv[i]} wants a value`);
    o[key] = typeof o[key] === "number" ? Number(v) : v;
    if (typeof o[key] === "number" && !(v !== "" && o[key] >= 0)) throw new Error(`${argv[i]} wants a number of 0 or more, not "${v}"`);
  }
  if (!o.build) throw new Error("--build is needed");
  if (!Object.hasOwn(VIEWS, o.view ?? "")) throw new Error(`--view wants one of ${Object.keys(VIEWS).join(", ")}, not "${o.view}"`);
  if (!["core", "babylon"].includes(o.frame)) throw new Error(`--frame wants core or babylon, not "${o.frame}"`);
  return o;
}

/** How far apart two RGBA pictures are: the mean of the pixels' levels, the worst, and the percentage over {@link LEVEL}. */
export function apart(a, b) {
  if (a.length !== b.length || a.length % 4 !== 0) throw new Error("the two pictures are not of one size");
  const levels = new Uint8Array(a.length / 4);
  let sum = 0, worst = 0, over = 0;
  for (let i = 0; i < levels.length; i++) {
    let most = 0;
    for (let k = 4 * i; k < 4 * i + 3; k++) most = Math.max(most, Math.abs(a[k] - b[k]));
    levels[i] = most;
    sum += most;
    worst = Math.max(worst, most);
    if (most > LEVEL) over++;
  }
  return { mean: sum / levels.length, worst, over: (100 * over) / levels.length, levels };
}

/** In the page: the view from `from` seconds to its end at `seconds`, then `settle` seconds more there; the canvas, as base64 of RGBA. */
async function come({ play, from, seconds, settle, width, height }) {
  const M = globalThis.__myco, step = new Function(`return (${play})`)();
  const kept = {}, places = new Map();
  const hold = (node, by) => {
    const t = node.transform;
    if (!places.has(node)) places.set(node, [t.position.x, t.position.y, t.position.z]);
    t.position = places.get(node).map((v, k) => v + by[k]);
  };
  const start = performance.now() - from * 1000, now = () => (performance.now() - start) / 1000;
  for (let at = from; at < seconds + settle; at = now()) {
    step(M, Math.min(at, seconds), kept, hold);
    await new Promise(requestAnimationFrame);
  }
  const g = new OffscreenCanvas(width, height).getContext("2d");
  g.drawImage(document.querySelector("canvas"), 0, 0, width, height);
  const bytes = g.getImageData(0, 0, width, height).data;
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function run(o) {
  const view = VIEWS[o.view], out = resolve(o.out), problems = [];
  mkdirSync(out, { recursive: true });
  const picture = async (name, from, before) => {
    const { page, errors, warnings, close } = await openExport({ ...o, ...view.o }, SIZE);
    try {
      await page.waitForTimeout(before * 1000);
      const text = await page.evaluate(come, { play: view.play.toString(), from, seconds: view.seconds, settle: o.settle, ...SIZE });
      const rgba = new Uint8Array(Buffer.from(text, "base64"));
      writeFileSync(join(out, `${o.view}-${name}.png`), encodePng(SIZE.width, SIZE.height, rgba));
      return rgba;
    } finally {
      await close();
      problems.push(...[...new Set(errors)].map((e) => `page error: ${e}`), ...[...warnings].slice(0, 6).map((w) => `page warning: ${w}`));
    }
  };
  const came = await picture("came", 0, view.settle), stood = await picture("stood", view.seconds, 0);
  const { mean, worst, over, levels } = apart(came, stood);
  const map = new Uint8Array(came.length);
  levels.forEach((level, i) => map.set([level * 8, level * 8, level * 8, 255].map((v) => Math.min(255, v)), 4 * i));
  writeFileSync(join(out, `${o.view}-apart.png`), encodePng(SIZE.width, SIZE.height, map));
  const bad = over > o.most;
  console.log(`${o.view} (${o.frame}): ${mean.toFixed(3)} levels apart, ${over.toFixed(3)} % over ${LEVEL}, worst ${worst}: ${bad ? "FAILED, the picture hangs on the way to it" : "the same"}; ${out}`);
  for (const p of problems) console.log(p);
  return bad || problems.some((p) => p.startsWith("page error")) ? 1 : 0;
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
