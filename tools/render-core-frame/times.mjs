#!/usr/bin/env node
// What each pass of a view costs the GPU, for one export or for several side by side (the same fixture exported from two
// commits, say): `node tools/render-core-frame/times.mjs --build DIR [--build DIR ...] --view NAME`. The times are
// `Graphics.frameStats.passMs`, averaged over the frames of `--seconds`. Each export is opened `--rounds` times, in turn
// (A B B A ...), so that a machine that warms up weighs on all alike; the table gives the mean over the rounds and how far
// the rounds lie apart. For a quiet machine: close what else draws. Chrome rounds a pass's time to 0.1 ms unless its
// developer features are on, so they are turned on here.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isMainModule } from "../isMainModule.mjs";
import { openExport, QUALITIES } from "./open.mjs";
import { VIEWS } from "./views.mjs";

const USAGE = `node tools/render-core-frame/times.mjs --build DIR [--build DIR ...] --view NAME [--only TEXT] [--rounds N] [--seconds N] [--size WxH] [--json FILE]
                 [--tier NAME] [--gi LEVEL] [--reflections LEVEL] [--manyLights LEVEL] [--virtualShadows true|false]
                 [--set COMPONENT.FIELD=JSON ...]
  --only TEXT   the passes with this in their name (the whole frame is given either way)
  --rounds N    how often each export is opened (default 3); --seconds N measured each time (default 12); --size default 1920x1080
  --tier ...    in the place of the view's own: the tier, and its levels (off, low, medium, high); what one costs is the frame less the frame without it
  --set ...     a field of every component of a type, set once the page is open: --set engine.Fog.noise=0;
                of those alone with a value in another field: --set engine.Light[type=area].range=1`;

/** `engine.Fog.noise=0` as `{ type, field, value }`; `engine.Light[type=area].range=1` has `only: ["type", "area"]` too. */
function setting(text) {
  const [, type, of, is, field, json] = /^([\w.]+?)(?:\[(\w+)=([^\]]*)\])?\.(\w+)=(.+)$/.exec(text) ?? [];
  if (!type) throw new Error(`--set wants COMPONENT.FIELD=JSON, not "${text}"`);
  try {
    return { type, field, value: JSON.parse(json), ...(of && { only: [of, is] }) };
  } catch {
    throw new Error(`--set ${type}.${field}: "${json}" is not JSON`);
  }
}

/** In the page: sets the fields, and returns what there is nothing to set of. */
function change(settings) {
  const M = globalThis.__myco;
  return settings.filter(({ type, field, value, only }) => {
    const of = M.getComponentClass(type), all = of ? M.GameObject.findObjectsOfType(of).filter((c) => field in c && (!only || String(c[only[0]]) === only[1])) : [];
    for (const c of all) c[field] = value;
    return !all.length;
  });
}

export function parseArgs(argv) {
  const o = { build: [], view: null, only: "", rounds: 3, seconds: 12, size: "1920x1080", json: null, tier: null, gi: null, reflections: null, manyLights: null, virtualShadows: null, set: [], frame: "core", browser: "msedge", timeout: 180 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].slice(2), v = argv[i + 1];
    if (!argv[i].startsWith("--") || !Object.hasOwn(o, key)) throw new Error(`no option ${argv[i]}`);
    if (v === undefined) throw new Error(`${argv[i]} wants a value`);
    if (key === "build") o.build.push(v);
    else if (key === "set") o.set.push(setting(v));
    else o[key] = typeof o[key] === "number" ? Number(v) : v;
  }
  if (!o.build.length) throw new Error("--build is needed");
  if (!Object.hasOwn(VIEWS, o.view ?? "")) throw new Error(`--view wants one of ${Object.keys(VIEWS).join(", ")}, not "${o.view}"`);
  if (!/^\d+x\d+$/.test(o.size)) throw new Error(`--size wants WIDTHxHEIGHT, not "${o.size}"`);
  if (!Number.isInteger(o.rounds) || o.rounds < 1) throw new Error("--rounds wants a whole number from 1");
  for (const k of ["gi", "reflections", "manyLights"]) if (o[k] !== null && !QUALITIES.includes(o[k])) throw new Error(`--${k} wants one of ${QUALITIES.join(", ")}, not "${o[k]}"`);
  if (o.virtualShadows !== null) {
    if (!["true", "false"].includes(o.virtualShadows)) throw new Error(`--virtualShadows wants true or false, not "${o.virtualShadows}"`);
    o.virtualShadows = o.virtualShadows === "true";
  }
  if (!(o.seconds > 0)) throw new Error("--seconds wants a number of seconds");
  return o;
}

/** The order the exports are opened in: 0 1, 1 0, 0 1 ... */
export function turns(builds, rounds) {
  return Array.from({ length: rounds }, (_, r) => Array.from({ length: builds }, (_, b) => (r % 2 ? builds - 1 - b : b))).flat();
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/**
 * The table's rows, dearest first, from each export's rounds (`[{ gpuMs, passes: { name: ms } }]`): `{ name, ms, apart }`,
 * with an entry an export in `ms` (the mean of its rounds) and `apart` (its highest round less its lowest). The frame is the
 * first row; a pass that an export does not run costs it 0.
 */
export function rows(exports, only) {
  const names = [...new Set(exports.flatMap((rounds) => rounds.flatMap((r) => Object.keys(r.passes))))].filter((n) => n.includes(only));
  const row = (name, of) => {
    const each = exports.map((rounds) => rounds.map(of));
    return { name, ms: each.map(mean), apart: each.map((a) => Math.max(...a) - Math.min(...a)) };
  };
  const passes = names.map((n) => row(n, (r) => r.passes[n] ?? 0)).sort((a, b) => Math.max(...b.ms) - Math.max(...a.ms));
  const all = row(`all with "${only}"`, (r) => names.reduce((s, n) => s + (r.passes[n] ?? 0), 0));
  return [row("the frame", (r) => r.gpuMs), ...(only ? [all] : []), ...passes];
}

/** What a page is opened with: the view's own, and what was asked for over it. */
export const opening = (o) => ({ ...o, ...VIEWS[o.view].o, ...Object.fromEntries(["tier", "gi", "reflections", "manyLights", "virtualShadows"].filter((k) => o[k] !== null).map((k) => [k, o[k]])) });

/** In the page: the mean of every pass's time over `seconds` of frames. */
async function measure({ play, seconds }) {
  const M = globalThis.__myco, step = new Function(`return (${play})`)(), kept = {}, places = new Map(), stats = M.Graphics.frameStats;
  const hold = (node, by) => {
    const t = node.transform;
    if (!places.has(node)) places.set(node, [t.position.x, t.position.y, t.position.z]);
    t.position = places.get(node).map((v, k) => v + by[k]);
  };
  const sums = {};
  let gpu = 0, timed = 0, frames = 0;
  const start = performance.now();
  for (let at = 0; at < seconds; at = (performance.now() - start) / 1000, frames++) {
    step(M, at, kept, hold);
    await new Promise(requestAnimationFrame);
    const passes = stats.passMs;
    if (passes === null || !Number.isFinite(stats.gpuMs)) continue;
    timed++;
    gpu += stats.gpuMs;
    for (const [name, ms] of Object.entries(passes)) sums[name] = (sums[name] ?? 0) + ms;
  }
  return { frames, timed, gpuMs: gpu / timed, passes: Object.fromEntries(Object.entries(sums).map(([n, s]) => [n, s / timed])) };
}

async function run(o) {
  const view = VIEWS[o.view], [width, height] = o.size.split("x").map(Number), exports = o.build.map(() => []), errors = new Set();
  for (const b of turns(o.build.length, o.rounds)) {
    const { page, errors: seen, close } = await openExport({ ...opening(o), build: o.build[b], args: ["--enable-webgpu-developer-features"] }, { width, height });
    try {
      const none = await page.evaluate(change, o.set);
      if (none.length) throw new Error(`nothing to set: ${none.map((s) => `${s.type}.${s.field}`).join(", ")}`);
      await page.waitForTimeout(view.settle * 1000);
      const r = await page.evaluate(measure, { play: view.play.toString(), seconds: o.seconds });
      if (!r.timed) throw new Error("no pass was timed: the browser or the GPU has no timestamp queries");
      exports[b].push(r);
      console.log(`${String.fromCharCode(65 + b)}: ${r.gpuMs.toFixed(2)} ms over ${r.timed} of ${r.frames} frames`);
    } finally {
      await close();
    }
    for (const e of seen) errors.add(e);
  }
  const table = rows(exports, o.only);
  console.log(`\n${o.view} at ${o.size}, ms of GPU time a frame (and how far the rounds lie apart)`);
  o.build.forEach((dir, b) => console.log(`${String.fromCharCode(65 + b)} = ${dir}`));
  for (const r of table) console.log(`${r.name.padEnd(44)} ${r.ms.map((ms, b) => `${ms.toFixed(3).padStart(8)} (${r.apart[b].toFixed(3)})`).join("  ")}`);
  if (o.json) writeFileSync(resolve(o.json), JSON.stringify({ view: o.view, size: o.size, builds: o.build, exports }, null, 2));
  for (const e of errors) console.log(`page error: ${e}`);
  return errors.size ? 1 : 0;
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
