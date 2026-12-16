#!/usr/bin/env node
// The night city's dirty-mark counter (CPU pass 3): `node tools/nightcity-bench/run.mjs --dirty-counts [options]`.
//
// Counts, per frame, the marks that make Babylon work a material's defines out again, in a real render (the frame graph
// runs only in a browser; NullEngine can't): lights marking their meshes (`Light._markMeshesAsLightDirty`), meshes
// marking their submeshes (`AbstractMesh._markSubMeshesAsLightDirty`), materials marking theirs (`Material.markAsDirty`,
// `_markAllSubMeshesAsDirty`), defines marked dirty (`MaterialDefines.markAsLightDirty`, `markAllAsDirty`), and the PBR
// readiness checks that find their light defines dirty and rebuild them (`PBRBaseMaterial.isReadyForSubMesh`), plus
// shadow generators rebuilding a caster's defines (`ShadowGenerator._prepareShadowDefines`). Counts, not times.
//
// The counters are wrapped in the page from here (`page.evaluate`, on the prototypes reached from the running scene), so
// nothing of them ships. It prints each frame's totals, then the steady frames' marks by light, mesh or material name,
// and by name and caller stack (a profiling player, `MYCO_PLAYER_PROFILE=1`, with its source maps: `fn (src/…:line)`),
// writes them to test-results/nightcity-dirty-counts.json (`--out`), and fails (exit 1) when a steady frame rebuilds
// more light defines than `--max-light-rebuilds` (default 0) or marks more than `--max-marks` (default 0).
//
// On a machine with a GPU (Windows, macOS, Linux; the installed Chrome or Edge, in a window):
//   node tools/nightcity-bench/run.mjs --open --tier Ultra --dirty-counts
// In a container, WebGPU needs a headed Chromium in a virtual display, its GPU watchdog off; software rendering takes
// seconds a frame:
//   xvfb-run -a -s "-screen 0 1920x1080x24" node tools/nightcity-bench/run.mjs --dirty-counts --browser chromium
// Options: --count N (frames counted, default 40), --steady N (the last N of them are the steady ones, default 10),
// --size WxH (default 1280x720), --tier NAME, --max-light-rebuilds N, --max-marks N, --max-define-work N (PBR
// `_prepareDefines` plus shadow `_prepareShadowDefines` a steady frame, default 0), --stack N (stack frames kept, 8),
// --wait-warm MINUTES (counting starts once the warmer has nothing left and no warm-up mesh drew for --quiet N frames,
// default 120; or after this long; default 90, 0: at once). It also lists the warm-up batches since it went in, and
// the calls that queued items, with their callers.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { cleanSource, mapResolver } from "./profile.mjs";

const PREFIX = "[nightcity-bench]";

/** The counters, installed in the page: everything here runs in the browser. */
function install(stackDepth) {
  const g = globalThis;
  if (g.__dirtyCounts) return true;
  const isScene = (o) => o && Array.isArray(o.meshes) && Array.isArray(o.lights) && Array.isArray(o.materials) && typeof o.getEngine === "function";
  // The engine's Babylon scenes, found by walking the running Engine's objects (the player keeps it on `window.engine`).
  // The warm-up's warmer (`PipelineWarmer`, ADR 0080): its queue, background list and history.
  const isWarmer = (o) => o && o.history instanceof Map && Array.isArray(o.queue) && Array.isArray(o.background) && typeof o.rewarm === "function";
  const scenes = new Set();
  let warmer = null;
  const seen = new WeakSet();
  // Breadth first, bounded (a page holds millions of objects: an unbounded walk ran the page out of memory), each
  // Map and array looked at its first 50 entries.
  const queue = [[g.engine, 0]];
  let visited = 0;
  for (let at = 0; at < queue.length && visited < 200_000; at++) {
    const [o, depth] = queue[at];
    queue[at] = null;
    if (!o || typeof o !== "object" || seen.has(o) || depth > 9 || (typeof Node !== "undefined" && o instanceof Node)) continue;
    seen.add(o);
    visited++;
    if (isScene(o)) {
      scenes.add(o);
      continue;
    }
    if (isWarmer(o)) {
      warmer ??= o;
      continue;
    }
    if (o instanceof Map) {
      let n = 0;
      for (const v of o.values()) if (n++ < 50) queue.push([v, depth + 1]);
      else break;
    }
    else if (Array.isArray(o)) for (const v of o.slice(0, 50)) queue.push([v, depth + 1]);
    else if (!ArrayBuffer.isView(o)) for (const k of Object.keys(o)) queue.push([o[k], depth + 1]);
  }
  const scene = [...scenes].sort((a, b) => b.meshes.length - a.meshes.length)[0];
  if (!scene || scene.lights.length === 0 || scene.materials.length === 0) return false;
  // Defines: reached through a submesh that has some (each pass keeps its own, in the submesh's draw wrappers).
  let defines = null;
  for (const m of scene.meshes) {
    for (const s of m.subMeshes ?? []) {
      for (const w of s._drawWrappers ?? []) if (w?.defines && typeof w.defines === "object" && typeof w.defines.markAsLightDirty === "function") defines = w.defines;
      if (defines) break;
    }
    if (defines) break;
  }
  if (!defines) return false; // nothing drawn yet: try again
  const engine = scene.getEngine();
  const owner = (o, name) => {
    for (let p = Object.getPrototypeOf(o); p; p = Object.getPrototypeOf(p)) if (Object.prototype.hasOwnProperty.call(p, name)) return p;
    return null;
  };
  const frames = new Map(); // frameId -> Map<key, count>
  const stacks = new Map(); // frameId -> Map<"kind | name | stack", count>
  const bump = (map, frame, key) => {
    let m = map.get(frame);
    if (!m) map.set(frame, (m = new Map()));
    m.set(key, (m.get(key) ?? 0) + 1);
  };
  // The caller's frames as `name@url:line:column` (source-mapped in Node, `mapStack`).
  const stackOf = () => {
    const lines = new Error().stack.split("\n").slice(3, 3 + stackDepth);
    return lines.map((l) => {
      const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/.exec(l);
      return m ? `${m[1] ?? "(anonymous)"}@${m[2]}:${m[3]}:${m[4]}` : l.trim().replace(/^at /, "");
    }).join(" < ");
  };
  const wrap = (proto, name, kind, label, withStack, before) => {
    if (!proto) return `${kind}: not found`;
    const original = proto[name];
    proto[name] = function (...args) {
      const frame = engine.frameId;
      if (before) before.call(this, frame, args);
      else {
        bump(frames, frame, kind);
        if (withStack) bump(stacks, frame, `${kind} | ${label(this, args)} | ${stackOf()}`);
      }
      return original.apply(this, args);
    };
    return `${kind}: wrapped`;
  };
  const nameOf = (o) => (o && (o.name || o.id)) || "?";
  const notes = [];
  const light = scene.lights[0];
  const mesh = scene.meshes.find((m) => m.subMeshes?.length) ?? scene.meshes[0];
  const material = scene.materials.find((m) => typeof m.isReadyForSubMesh === "function" && m.getClassName?.() === "PBRMaterial") ?? scene.materials[0];
  notes.push(wrap(owner(light, "_markMeshesAsLightDirty"), "_markMeshesAsLightDirty", "light._markMeshesAsLightDirty", (l) => nameOf(l), true));
  notes.push(wrap(owner(mesh, "_markSubMeshesAsLightDirty"), "_markSubMeshesAsLightDirty", "mesh._markSubMeshesAsLightDirty", (m) => nameOf(m), true));
  notes.push(wrap(owner(material, "markAsDirty"), "markAsDirty", "material.markAsDirty", (m, a) => `${nameOf(m)} flag ${a[0]}`, true));
  notes.push(wrap(owner(material, "_markAllSubMeshesAsDirty"), "_markAllSubMeshesAsDirty", "material._markAllSubMeshesAsDirty", (m) => nameOf(m), true));
  notes.push(wrap(owner(defines, "markAsLightDirty"), "markAsLightDirty", "defines.markAsLightDirty", () => "", true));
  notes.push(wrap(owner(defines, "markAllAsDirty"), "markAllAsDirty", "defines.markAllAsDirty", () => "", true));
  // PBR readiness: a check that finds the light defines dirty (or no defines yet) works them out again.
  const pbr = scene.materials.find((m) => m.getClassName?.() === "PBRMaterial");
  if (pbr) {
    notes.push(
      wrap(owner(pbr, "isReadyForSubMesh"), "isReadyForSubMesh", "pbr.isReadyForSubMesh", null, false, function (frame, [m, subMesh]) {
        bump(frames, frame, "pbr.isReadyForSubMesh");
        const d = subMesh?.materialDefines;
        const why = !d ? "pbr.rebuild:no-defines" : d._areLightsDirty ? "pbr.rebuild:lights-dirty" : d.isDirty ? "pbr.rebuild:other-dirty" : null;
        if (why) {
          bump(frames, frame, why);
          bump(stacks, frame, `${why} | ${nameOf(m)} / ${nameOf(this)} | pass ${engine.currentRenderPassId}`);
        }
      }),
    );
  }
  // Shadow generators: every readiness check builds the caster's defines.
  const generator = scene.lights.map((l) => l.getShadowGenerator?.() ?? (l._shadowGenerators && [...l._shadowGenerators.values()][0])).find(Boolean);
  if (generator) {
    for (let p = Object.getPrototypeOf(generator); p; p = Object.getPrototypeOf(p)) {
      if (Object.prototype.hasOwnProperty.call(p, "_prepareShadowDefines")) {
        notes.push(wrap(p, "_prepareShadowDefines", "shadow._prepareShadowDefines", (gen, a) => `${nameOf(gen.getLight())} ${nameOf(a[0]?.getMesh())}`, false));
        break;
      }
    }
    notes.push(wrap(owner(generator, "isReady"), "isReady", "shadow.isReady", null, false));
  } else notes.push("shadow generators: none yet");
  // The define work itself: `isReadyForSubMesh` above counts every check (one per PBR draw, the steady ones answered by
  // `steadyDraws.ts` without work); `_prepareDefines` runs only when a check works the defines out again.
  if (pbr) notes.push(wrap(owner(pbr, "_prepareDefines"), "_prepareDefines", "pbr._prepareDefines", (m, a) => `${nameOf(a[0])} / ${nameOf(m)} | pass ${engine.currentRenderPassId}`, true));
  // The warm-up (ADR 0080): each batch it builds (queue or background, and which meshes), and what queues items again.
  const warm = { lastFrame: -1, batches: [], calls: [] };
  if (warmer) {
    const original = { build: warmer.build, rewarm: warmer.rewarm, add: warmer.add, addUnwarmed: warmer.addUnwarmed };
    warmer.build = function (camera, background) {
      const before = scene.meshes.length;
      const b = original.build.call(this, camera, background);
      const names = new Map();
      for (const m of b.meshes) names.set(m.name, (names.get(m.name) ?? 0) + 1);
      if (warm.batches.length < 2000) warm.batches.push({ frame: engine.frameId, background, items: b.items, meshes: b.meshes.length, added: scene.meshes.length - before, queue: this.queue.length, left: this.background.length, names: [...names].map(([n, c]) => (c > 1 ? `${n} x${c}` : n)).slice(0, 12) });
      return b;
    };
    for (const name of ["rewarm", "add", "addUnwarmed"]) {
      warmer[name] = function (...args) {
        if (warm.calls.length < 2000) warm.calls.push({ frame: engine.frameId, call: name, items: Array.isArray(args[0]) ? args[0].length : this.history.size, stack: stackOf() });
        return original[name].apply(this, args);
      };
    }
    notes.push(`warmer: found (${warmer.history.size} warmed so far, ${warmer.queue.length} queued, ${warmer.background.length} background)`);
  } else notes.push("warmer: not found");
  // The last frame a warm-up mesh was in the scene (the warm-up is over once none has been for a while).
  scene.onAfterRenderObservable.add(() => {
    const meshes = scene.meshes;
    for (let i = meshes.length - 1; i >= 0; i--) {
      if (meshes[i].name.startsWith("myco.warm:")) {
        warm.lastFrame = engine.frameId;
        break;
      }
    }
  });
  g.__dirtyCounts = { frames, stacks, engine, scene, notes, warm, warmer };
  return { meshes: scene.meshes.length, lights: scene.lights.length, materials: scene.materials.length, notes };
}

/** The counts as plain data: per frame, then the steady frames' keys. */
function read(steadyFrom) {
  const { frames, stacks, engine } = globalThis.__dirtyCounts;
  const perFrame = [...frames.entries()].sort((a, b) => a[0] - b[0]).map(([f, m]) => [f, Object.fromEntries(m)]);
  const steady = new Map();
  for (const [f, m] of stacks) if (f >= steadyFrom) for (const [k, n] of m) steady.set(k, (steady.get(k) ?? 0) + n);
  const { warm } = globalThis.__dirtyCounts;
  return { now: engine.frameId, perFrame, steady: [...steady.entries()].sort((a, b) => b[1] - a[1]), warm: { lastFrame: warm.lastFrame, batches: warm.batches, calls: warm.calls } };
}

/** Parse this tool's own options (after run.mjs has taken its shared ones). */
export function dirtyOptions(argv) {
  const o = { frames: 40, steady: 10, maxLightRebuilds: 0, maxMarks: 0, maxDefineWork: 0, stack: 8, waitWarm: 90, quiet: 120 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const n = () => Number(argv[++i]);
    if (a === "--count") o.frames = n();
    else if (a === "--steady") o.steady = n();
    else if (a === "--max-light-rebuilds") o.maxLightRebuilds = n();
    else if (a === "--max-marks") o.maxMarks = n();
    else if (a === "--max-define-work") o.maxDefineWork = n();
    else if (a === "--stack") o.stack = n();
    else if (a === "--wait-warm") o.waitWarm = n();
    else if (a === "--quiet") o.quiet = n();
  }
  if (!(o.steady >= 1 && o.frames > o.steady)) throw new Error("--count must be more than --steady, which is at least 1");
  return o;
}

/**
 * A counted key's stack (`kind | name | fn@url:line:col < …`) with each frame moved to its source where `resolve`
 * (profile.mjs's `mapResolver`) knows it: `fn (src/engine/…:line)`; frames it doesn't know keep the script's file name.
 */
export function mapStack(key, resolve) {
  const parts = key.split(" | ");
  if (parts.length < 3) return key;
  const frames = parts[2].split(" < ").map((f) => {
    const m = /^(.*)@(.*):(\d+):(\d+)$/.exec(f);
    if (!m) return f;
    const [, fn, url, line, column] = m;
    const at = resolve({ url, lineNumber: Number(line) - 1, columnNumber: Number(column) - 1 });
    const name = fn || "(anonymous)";
    if (!at) return `${name} (${url.replace(/^.*\//, "")}:${line})`;
    const shown = at.name && (fn === "(anonymous)" || fn.length <= 2) ? at.name : name;
    return `${shown} (${cleanSource(at.source)}:${at.line + 1})`;
  });
  return [...parts.slice(0, 2), frames.join(" < ")].join(" | ");
}

/** The marks counted against `--max-marks`: those that make some material work its defines out again. */
const MARKS = ["light._markMeshesAsLightDirty", "mesh._markSubMeshesAsLightDirty", "material._markAllSubMeshesAsDirty", "defines.markAsLightDirty", "defines.markAllAsDirty"];

/**
 * Run the counter on `url` (the served player) in `browser`'s new page; resolves to the exit code. `out`: the JSON
 * report's file (null: none); `mapDirs`: folders the player's source maps are looked for in (profile.mjs).
 */
export async function countDirty(browser, url, d, size, { out = null, mapDirs = [] } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(`  page: ${msg.text()}`);
  });
  page.on("pageerror", (err) => console.log(`  page error: ${err.message}`));
  console.log(`${PREFIX} dirty counts: opening ${url}`);
  await page.goto(url);
  let installed = false;
  for (let t = 0; !installed; t++) {
    if (t > 600) throw new Error("the scene didn't load in 10 minutes");
    await page.waitForTimeout(1000);
    installed = await page.evaluate(install, d.stack).catch(() => false);
  }
  if (installed !== true) console.log(`${PREFIX} scene: ${installed.meshes} meshes, ${installed.lights} lights, ${installed.materials} materials; ${installed.notes.join("; ")}`);
  // Steady frames come after the warm-up (ADR 0080): its meshes (`myco.warm:…`) are new draws every batch, and its
  // background batches (a material's probe, blend and keyword copies) come with gaps while pipelines compile. Over once
  // the warmer has nothing queued, in the background or drawing, and no warm-up mesh has drawn for `--quiet` frames.
  const warmth = () =>
    page.evaluate(() => {
      const { engine, warm, warmer } = globalThis.__dirtyCounts;
      return { frame: engine.frameId, last: warm.lastFrame, queued: warmer ? warmer.queue.length : 0, background: warmer ? warmer.background.length : 0, drawing: !!warmer?.batch, found: !!warmer };
    });
  const waitUntil = Date.now() + d.waitWarm * 60_000;
  for (let last = -1; d.waitWarm > 0; ) {
    if (Date.now() > waitUntil) {
      console.log(`${PREFIX} the warm-up still runs after ${d.waitWarm} minutes: counting anyway`);
      break;
    }
    await page.waitForTimeout(1000);
    const w = await warmth();
    if (w.frame === last) continue;
    last = w.frame;
    const idle = !w.queued && !w.background && !w.drawing;
    if (idle && w.frame - w.last >= d.quiet) break;
    console.log(`${PREFIX} frame ${w.frame}: ${w.found ? `warm-up ${w.queued} queued, ${w.background} in the background${w.drawing ? ", drawing a batch" : ""}; ` : ""}last warm-up mesh at frame ${w.last}`);
  }
  const start = await page.evaluate(() => globalThis.__dirtyCounts.engine.frameId);
  const end = start + d.frames;
  const steadyFrom = end - d.steady;
  let now = start;
  while (now < end + 1) {
    await page.waitForTimeout(250);
    const next = await page.evaluate(() => globalThis.__dirtyCounts.engine.frameId);
    if (next !== now && (next - start) % 10 === 0) console.log(`${PREFIX} frame ${next - start} / ${d.frames}`);
    now = next;
  }
  const r = await page.evaluate(read, steadyFrom);
  await context.close();
  const resolve = mapResolver(mapDirs);
  const steady = r.steady.map(([k, n]) => [mapStack(k, resolve), n]);
  // By kind and name (a light's, a mesh's or a material's), the callers summed.
  const byNameMap = new Map();
  for (const [k, n] of steady) {
    const name = k.split(" | ").slice(0, 2).join(" | ");
    byNameMap.set(name, (byNameMap.get(name) ?? 0) + n);
  }
  const byName = [...byNameMap].sort((a, b) => b[1] - a[1]);
  const frames = r.perFrame.filter(([f]) => f >= start && f < end);
  const keys = [...new Set(frames.flatMap(([, m]) => Object.keys(m)))].sort();
  console.log(`\n${PREFIX} counts per frame (frames ${start}..${end}; * steady, from ${steadyFrom})`);
  for (const [f, m] of frames) console.log(`  ${String(f).padStart(6)}${f >= steadyFrom ? "*" : " "} ${keys.map((k) => `${k}=${m[k] ?? 0}`).join(" ")}`);
  console.log(`\n${PREFIX} steady frames' marks by kind and name (total over ${d.steady} frames)`);
  for (const [k, n] of byName.slice(0, 40)) console.log(`  ${String(n).padStart(6)}  ${k}`);
  console.log(`\n${PREFIX} steady frames' marks by name and caller (total over ${d.steady} frames)`);
  for (const [k, n] of steady.slice(0, 60)) console.log(`  ${String(n).padStart(6)}  ${k}`);
  // The warm-up since the counters went in: its batches, and the calls that queued items (or everything) again.
  console.log(`\n${PREFIX} warm-up batches since the counters went in (last warm-up mesh at frame ${r.warm.lastFrame})`);
  for (const b of r.warm.batches.slice(-30)) console.log(`  ${String(b.frame).padStart(6)} ${b.background ? "background" : "queue     "} ${b.items} items, ${b.meshes} meshes (${b.queue} queued, ${b.left} background left): ${b.names.join(", ")}`);
  console.log(`\n${PREFIX} warm-up calls that queue items`);
  for (const c of r.warm.calls.slice(-20)) console.log(`  ${String(c.frame).padStart(6)} ${c.call}(${c.items}) | ${mapStack(`x | y | ${c.stack}`, resolve).split(" | ")[2]}`);
  let worstRebuilds = 0;
  let worstMarks = 0;
  let worstWork = 0;
  for (const [f, m] of frames) {
    if (f < steadyFrom) continue;
    worstRebuilds = Math.max(worstRebuilds, m["pbr.rebuild:lights-dirty"] ?? 0);
    worstMarks = Math.max(worstMarks, MARKS.reduce((s, k) => s + (m[k] ?? 0), 0));
    worstWork = Math.max(worstWork, (m["pbr._prepareDefines"] ?? 0) + (m["shadow._prepareShadowDefines"] ?? 0));
  }
  const ok = worstRebuilds <= d.maxLightRebuilds && worstMarks <= d.maxMarks && worstWork <= d.maxDefineWork;
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    const report = { url, scene: installed === true ? null : installed, frames: { start, end, steadyFrom }, perFrame: frames, byName, byCaller: steady, worstRebuilds, worstMarks, worstWork, limits: { maxLightRebuilds: d.maxLightRebuilds, maxMarks: d.maxMarks, maxDefineWork: d.maxDefineWork }, pass: ok, warm: { lastFrame: r.warm.lastFrame, batches: r.warm.batches, calls: r.warm.calls.map((c) => ({ ...c, stack: mapStack(`x | y | ${c.stack}`, resolve).split(" | ")[2] })) } };
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\n${PREFIX} wrote ${out}`);
  }
  console.log(`\n${PREFIX} steady frames: at most ${worstRebuilds} light-define rebuilds (limit ${d.maxLightRebuilds}), ${worstMarks} dirty marks (limit ${d.maxMarks}) and ${worstWork} define work-outs, PBR and shadow (limit ${d.maxDefineWork}) a frame: ${ok ? "PASS" : "FAIL"}`);
  return ok ? 0 : 1;
}

/** Whether Playwright's own Chromium is where the container keeps it. */
export const containerChromium = () => (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
