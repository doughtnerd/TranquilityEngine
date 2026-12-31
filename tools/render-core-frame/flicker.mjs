#!/usr/bin/env node
// How much a picture that should stand still flickers (register K105, K107, K114): global illumination, traced
// reflections and many lights are sampled at random and blended over frames, and what the blend leaves shows as sparks
// and dark specks no single capture has. `node tools/render-core-frame/flicker.mjs --build DIR` (--help lists the options)
// opens an export with its scene and camera at rest, lets it settle, reads the canvas for --frames frames and says, for
// each pixel, how far its brightest and its darkest frame are from its mean, in levels of 0 to 255. With --turn it also
// turns the camera, stops it, and measures the frames after the stop against the settled mean.
//
// A person looks at the maps it writes too: <out>/<what>.png has a pixel's darkest frame in red, its brightest in green and
// the picture itself in blue. open.mjs opens the page.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMainModule } from "../isMainModule.mjs";
import { QUALITIES, openExport } from "./open.mjs";
import { encodePng } from "./png.mjs";

const LEVELS = [5, 10];

const USAGE = `node tools/render-core-frame/flicker.mjs --build DIR [options]
  --build DIR          an export of the project (npm run export -- <projectDir> --out DIR)
  --out DIR            where the maps and flicker.json go (default test-results/flicker)
  --frame core|babylon the renderer (default core)
  --tier NAME          a tier of the project's (default: the one it starts on)
  --gi LEVEL, --reflections LEVEL, --many-lights LEVEL   the tier's levels to change: ${QUALITIES.join(", ")}
  --environment N      the scene's Environment components' intensity
  --settle SECONDS     before the first measurement (default 20); --frames N how many it reads (default 300)
  --turn DEGREES       also: turn the cameras this far in 30 frames, back again, and measure the 60 frames after
  --region NAME=X0,Y0,X1,Y1   a part of the picture counted by itself, in pixels from the top left; more than one may be given
  --most N             exit 1 when more than N pixels of the whole picture go over ${LEVELS[0]} levels either way
  --browser msedge|chrome|chromium (default msedge); --size WxH (default 1280x720); --timeout SECONDS (default 180)`;

/**
 * What `{ width, height, mean, low, high }` (a level a pixel, rows from the top) says of the whole picture and of each of
 * `regions` (`{ name, rect: [x0, y0, x1, y1] }`): how many pixels' darkest frame is over 5 and 10 levels under their mean
 * (`down`), how many's brightest over it (`up`), the worst of each, and how many are over 5 either way (`either`).
 */
export function flickerOf({ width, height, mean, low, high }, regions = []) {
  if (mean.length !== width * height || low.length !== mean.length || high.length !== mean.length) throw new Error(`the readings are not ${width}x${height}`);
  const of = ([x0, y0, x1, y1]) => {
    const r = { pixels: 0, down: LEVELS.map(() => 0), up: LEVELS.map(() => 0), worstDown: 0, worstUp: 0, either: 0 };
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
        const at = y * width + x, down = mean[at] - low[at], up = high[at] - mean[at];
        r.pixels++;
        LEVELS.forEach((level, i) => {
          if (down > level) r.down[i]++;
          if (up > level) r.up[i]++;
        });
        if (down > LEVELS[0] || up > LEVELS[0]) r.either++;
        r.worstDown = Math.max(r.worstDown, down);
        r.worstUp = Math.max(r.worstUp, up);
      }
    }
    return r;
  };
  return { all: of([0, 0, width, height]), ...Object.fromEntries(regions.map((r) => [r.name, of(r.rect)])) };
}

/** The map of the same readings, RGBA: red how far down a pixel goes, green how far up (white at 21 levels), blue its mean, dim. */
export function flickerMap({ width, height, mean, low, high }) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < mean.length; i++) {
    rgba[4 * i] = Math.min(255, Math.max(0, (mean[i] - low[i]) * 12));
    rgba[4 * i + 1] = Math.min(255, Math.max(0, (high[i] - mean[i]) * 12));
    rgba[4 * i + 2] = mean[i] / 4;
    rgba[4 * i + 3] = 255;
  }
  return encodePng(width, height, rgba);
}

export function parseArgs(argv) {
  const o = { build: null, out: "test-results/flicker", frame: "core", tier: null, gi: null, reflections: null, manyLights: null, environment: null, settle: 20, frames: 300, turn: 0, regions: [], most: null, browser: "msedge", width: 1280, height: 720, timeout: 180 };
  const number = (flag, v, least) => {
    const n = Number(v);
    if (v === undefined || v === "" || !Number.isFinite(n) || n < least) throw new Error(`${flag} wants a number of ${least} or more, not "${v}"`);
    return n;
  };
  const whole = (flag, v, least) => {
    const n = number(flag, v, least);
    if (!Number.isInteger(n)) throw new Error(`${flag} wants a whole number, not "${v}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--help") return { ...o, help: true };
    const v = argv[++i];
    if (v === undefined) throw new Error(`${flag} wants a value`);
    if (flag === "--build") o.build = v;
    else if (flag === "--out") o.out = v;
    else if (flag === "--frame") {
      if (v !== "core" && v !== "babylon") throw new Error(`--frame wants core or babylon, not "${v}"`);
      o.frame = v;
    } else if (flag === "--tier") o.tier = v;
    else if (flag === "--gi" || flag === "--reflections" || flag === "--many-lights") {
      if (!QUALITIES.includes(v)) throw new Error(`${flag} wants one of ${QUALITIES.join(", ")}, not "${v}"`);
      o[flag === "--many-lights" ? "manyLights" : flag.slice(2)] = v;
    }
    else if (flag === "--environment") o.environment = number(flag, v, 0);
    else if (flag === "--settle") o.settle = number(flag, v, 0);
    else if (flag === "--frames") o.frames = whole(flag, v, 2);
    else if (flag === "--turn") o.turn = number(flag, v, -180);
    else if (flag === "--region") {
      const m = /^([A-Za-z][\w-]*)=(\d+),(\d+),(\d+),(\d+)$/.exec(v);
      const rect = m?.slice(2).map(Number);
      if (!m || m[1] === "all" || rect[2] <= rect[0] || rect[3] <= rect[1]) throw new Error(`--region wants NAME=X0,Y0,X1,Y1, not "${v}"`);
      o.regions.push({ name: m[1], rect });
    } else if (flag === "--most") o.most = whole(flag, v, 0);
    else if (flag === "--browser") o.browser = v;
    else if (flag === "--size") {
      const m = /^(\d+)x(\d+)$/.exec(v);
      if (!m) throw new Error(`--size wants WxH, not "${v}"`);
      [o.width, o.height] = [Number(m[1]), Number(m[2])];
    } else if (flag === "--timeout") o.timeout = number(flag, v, 1);
    else throw new Error(`no option ${flag}`);
  }
  if (!o.build) throw new Error("--build is needed");
  return o;
}

/**
 * In the page: `frames` frames of the canvas, each pixel's mean, darkest and brightest level (Rec. 709 luma of the shown
 * colour), as base64 of Float32s. `turn`: the cameras are first turned so far in 30 frames and back in 30.
 */
async function read({ frames, width, height, turn }) {
  const M = globalThis.__myco;
  const frame = () => new Promise(requestAnimationFrame);
  if (turn) {
    const cameras = M.GameObject.findObjectsOfType(M.Camera).map((c) => c.gameObject.transform);
    for (const step of [turn / 30, -turn / 30]) {
      for (let f = 0; f < 30; f++) {
        for (const t of cameras) t.rotateY((step * Math.PI) / 180, "parent");
        await frame();
      }
    }
  }
  const source = document.querySelector("canvas"), g = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  const n = width * height, mean = new Float32Array(n), low = new Float32Array(n).fill(Infinity), high = new Float32Array(n);
  for (let f = 0; f < frames; f++) {
    await frame();
    g.drawImage(source, 0, 0, width, height);
    const d = g.getImageData(0, 0, width, height).data;
    for (let i = 0; i < n; i++) {
      const l = 0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2];
      mean[i] += l / frames;
      if (l < low[i]) low[i] = l;
      if (l > high[i]) high[i] = l;
    }
  }
  const text = (a) => {
    const bytes = new Uint8Array(a.buffer);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  return { mean: text(mean), low: text(low), high: text(high) };
}

const floats = (text) => {
  const bytes = Buffer.from(text, "base64");
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};

async function run(o) {
  const out = resolve(o.out), results = {};
  mkdirSync(out, { recursive: true });
  const { page, holds, errors, close } = await openExport(o, { width: o.width, height: o.height });
  try {
    await page.waitForTimeout(o.settle * 1000);
    const readings = async (frames, turn) => {
      const r = await page.evaluate(read, { frames, turn, width: o.width, height: o.height });
      return { width: o.width, height: o.height, mean: floats(r.mean), low: floats(r.low), high: floats(r.high) };
    };
    const still = await readings(o.frames, 0);
    const measured = [["still", still]];
    if (o.turn) measured.push(["after-turn", { ...(await readings(60, o.turn)), mean: still.mean }]);
    for (const [name, r] of measured) {
      results[name] = flickerOf(r, o.regions);
      writeFileSync(join(out, `${name}.png`), flickerMap(r));
    }
  } finally {
    await close();
  }
  return { holds, results, errors };
}

function say({ holds, results, errors }) {
  const lines = [`what held: ${JSON.stringify(holds)}`];
  for (const [what, regions] of Object.entries(results)) {
    for (const [name, r] of Object.entries(regions)) {
      lines.push(`${what.padEnd(10)} ${name.padEnd(12)} over ${LEVELS.join(" / ")} levels: down ${r.down.join(" / ")}, up ${r.up.join(" / ")} of ${r.pixels} pixels; worst down ${r.worstDown.toFixed(0)}, up ${r.worstUp.toFixed(0)}`);
    }
  }
  for (const e of new Set(errors)) lines.push(`page error: ${e}`);
  return lines.join("\n");
}

if (isMainModule(import.meta.url)) {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (o.help) console.log(USAGE);
  else {
    const report = await run(o);
    writeFileSync(join(resolve(o.out), "flicker.json"), JSON.stringify({ options: o, ...report }, null, 2));
    console.log(say(report));
    const over = o.most !== null && Object.values(report.results).some((r) => r.all.either > o.most);
    if (over) console.log(`FAILED: more than ${o.most} pixels go over ${LEVELS[0]} levels`);
    process.exitCode = over || report.errors.length ? 1 : 0;
  }
}
