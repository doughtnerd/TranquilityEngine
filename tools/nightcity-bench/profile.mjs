// The night-city bench's CPU profile (`run.mjs --open --cpu-profile <file>`): the main thread's JavaScript, sampled by
// the Chrome DevTools Protocol's Profiler over the measured frames only (it starts when the page logs a mode's first
// measured frame, `[nightcity-bench] <mode>: frame 0 / N`, and stops at the report line), plus the heap profiler's
// allocation sampling over the same frames (objects collected by GC included, so it is the allocation rate, not what
// stayed alive).
//
// Writes `<file>` (a `.cpuprofile`: open it in Chrome DevTools' Performance panel) and `<file>.heapprofile` (DevTools'
// Memory panel), and prints the top functions and files by self and total time, the engine's, the samples' and
// Babylon's files grouped, and the allocation rate. A player built for profiling (`MYCO_PLAYER_PROFILE=1`: unminified,
// with source maps) has its positions mapped back to the TypeScript and node_modules sources, in the tables and in the
// written profile; a release player's minified names are printed as they are.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The sampling interval (µs): about 10 samples per millisecond of main-thread time. */
export const SAMPLING_INTERVAL_US = 100;
/** The heap profiler's mean sampling interval (bytes). */
export const HEAP_SAMPLING_BYTES = 16 * 1024;
const PREFIX = "[nightcity-bench]";
/** A mode's first measured frame, as BenchPath.ts logs it. */
const MEASURE_START = /^\[nightcity-bench\] .+: frame 0 \/ \d+$/;

/** Whether a page console line marks the start of a measured mode. */
export function isMeasureStart(text) {
  return MEASURE_START.test(text);
}

/** Whether a page console line is the bench's report (the end of the measured frames). */
export function isReport(text) {
  return text.startsWith(`${PREFIX} {`);
}

// --- The player's build kind -------------------------------------------------------------------------------------------

/** The environment variable vite.player.config.ts reads: "1" builds the player for profiling. */
export const PROFILE_ENV = "MYCO_PLAYER_PROFILE";

/** The kind of player this run wants: "profile" when `MYCO_PLAYER_PROFILE=1`, else "release". */
export function wantedPlayerKind(env = process.env) {
  return env[PROFILE_ENV] === "1" ? "profile" : "release";
}

/**
 * The kind of player built in `distDir` (dist/), from the note `markPlayerKind` left beside it: "release" without one,
 * or when the player was built again after the note (`npm run build:player`, which leaves no note).
 */
export function builtPlayerKind(distDir) {
  const note = join(distDir, "player-kind.txt");
  const page = join(distDir, "player", "player.html");
  if (!existsSync(note)) return "release";
  if (existsSync(page) && statSync(page).mtimeMs > statSync(note).mtimeMs) return "release";
  return readFileSync(note, "utf8").trim();
}

/** Note the kind of player just built in `distDir` (dist/), outside dist/player/ so builds and exports leave it be. */
export function markPlayerKind(distDir, kind) {
  writeFileSync(join(distDir, "player-kind.txt"), `${kind}\n`);
}

// --- Source maps --------------------------------------------------------------------------------------------------------

const B64 = new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]));

/** A source map's `mappings` as per-generated-line arrays of [column, source, line, column, name?] (all decoded). */
export function decodeMappings(mappings) {
  const lines = [];
  let src = 0, srcLine = 0, srcCol = 0, name = 0;
  for (const line of mappings.split(";")) {
    const segs = [];
    let col = 0;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const v = [];
      let value = 0, shift = 0;
      for (const c of seg) {
        const d = B64.get(c);
        if (d === undefined) throw new Error(`bad source map character "${c}"`);
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          v.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = shift = 0;
        }
      }
      col += v[0];
      if (v.length >= 4) {
        src += v[1];
        srcLine += v[2];
        srcCol += v[3];
        if (v.length >= 5) name += v[4];
        segs.push(v.length >= 5 ? [col, src, srcLine, srcCol, name] : [col, src, srcLine, srcCol]);
      }
    }
    lines.push(segs);
  }
  return lines;
}

/** A position lookup for one source map: (line, column) zero-based → { source, line, column, name } or null. */
export function sourceMapLookup(map) {
  const lines = decodeMappings(map.mappings);
  const root = map.sourceRoot ?? "";
  return (line, column) => {
    const segs = lines[line];
    if (!segs?.length) return null;
    let lo = 0, hi = segs.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid][0] <= column) (at = mid), (lo = mid + 1);
      else hi = mid - 1;
    }
    if (at < 0) at = 0;
    const s = segs[at];
    return { source: root + map.sources[s[1]], line: s[2], column: s[3], name: s.length > 4 ? map.names[s[4]] : null };
  };
}

/**
 * A resolver for profile call frames: a script URL's path is looked for as `<dir><path>.map` in each of `dirs` (the
 * served export, the player build). Scripts without a map resolve to null.
 */
export function mapResolver(dirs) {
  const cache = new Map();
  const lookupOf = (url) => {
    if (cache.has(url)) return cache.get(url);
    let lookup = null;
    try {
      const path = decodeURIComponent(new URL(url).pathname);
      for (const dir of dirs) {
        const file = join(dir, `${path}.map`);
        if (existsSync(file)) {
          lookup = sourceMapLookup(JSON.parse(readFileSync(file, "utf8")));
          break;
        }
      }
    } catch {
      lookup = null;
    }
    cache.set(url, lookup);
    return lookup;
  };
  return (frame) => (frame.url ? (lookupOf(frame.url)?.(frame.lineNumber, frame.columnNumber) ?? null) : null);
}

/** A source path without the build's relative prefix: `src/engine/…`, `node_modules/@babylonjs/core/…`. */
export function cleanSource(source) {
  const s = source.replace(/\\/g, "/").replace(/^webpack:\/\/\/?|^file:\/\//, "");
  const at = s.search(/(^|\/)(src|node_modules|samples|project)\//);
  if (at >= 0) return s.slice(s[at] === "/" ? at + 1 : at);
  try {
    return decodeURIComponent(new URL(s).pathname).replace(/^\//, "");
  } catch {
    return s.replace(/^(\.\.\/)+/, "");
  }
}

/** The group a source file is counted in: engine, plugins, editor, sample, babylon, three, rapier, other packages. */
export function groupOf(file) {
  if (!file) return "(native)";
  if (file.startsWith("src/engine/")) return "engine";
  if (file.startsWith("src/plugins/")) return "plugins";
  if (file.startsWith("src/")) return "src (other)";
  if (file.startsWith("project/") || file.startsWith("samples/")) return "sample scripts";
  const pkg = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file);
  if (pkg) {
    if (pkg[1].startsWith("@babylonjs/")) return "babylon";
    if (pkg[1] === "three") return "three";
    if (pkg[1].startsWith("@dimforge/")) return "rapier";
    return pkg[1];
  }
  return "other";
}

/**
 * The profile with its call frames moved to their original sources where `resolve` knows them (url: the clean source
 * path, line and column: the source's, name: the source's name when the frame's is empty or minified). In place.
 */
export function remapProfile(profile, resolve) {
  for (const node of profile.nodes) {
    const f = node.callFrame;
    const at = resolve(f);
    if (!at) continue;
    f.url = cleanSource(at.source);
    f.lineNumber = at.line;
    f.columnNumber = at.column;
    if (at.name && (!f.functionName || f.functionName.length <= 2)) f.functionName = at.name;
  }
  return profile;
}

// --- Summary -----------------------------------------------------------------------------------------------------------

const SPECIAL = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

/**
 * Self and total time (ms) by function, by source file and by group, over a `.cpuprofile`. A sample lasts until the
 * next one (the last: the mean). Total time counts a function once per sample however deep it recurses. Idle,
 * "(program)" (the browser's own work outside JavaScript) and GC are reported apart.
 */
export function summarizeProfile(profile, { top = 30 } = {}) {
  const byId = new Map();
  for (const n of profile.nodes) byId.set(n.id, n);
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  const span = (profile.endTime - profile.startTime) / 1000;
  const mean = samples.length ? span / samples.length : 0;
  const selfOfNode = new Map();
  for (let i = 0; i < samples.length; i++) {
    const d = i + 1 < deltas.length ? Math.max(0, deltas[i + 1]) / 1000 : mean;
    selfOfNode.set(samples[i], (selfOfNode.get(samples[i]) ?? 0) + d);
  }
  const fnKey = (f) => `${f.functionName || "(anonymous)"}\u0000${f.url}\u0000${f.lineNumber}`;
  const fileKey = (f) => cleanSource(f.url || "");
  const fns = new Map(), files = new Map(), groups = new Map();
  const entry = (m, k, make) => m.get(k) ?? (m.set(k, { ...make(), self: 0, total: 0 }), m.get(k));
  let idle = 0, program = 0, gc = 0, js = 0;
  for (const [id, ms] of selfOfNode) {
    const node = byId.get(id);
    const name = node.callFrame.functionName;
    if (SPECIAL.has(name) && !node.callFrame.url) {
      if (name === "(idle)") idle += ms;
      else if (name === "(garbage collector)") gc += ms;
      else program += ms;
      continue;
    }
    js += ms;
    // Self time: the node's own function, file and group; total: once per distinct function, file and group up the stack.
    const seenFn = new Set(), seenFile = new Set(), seenGroup = new Set();
    let first = true;
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const f = byId.get(at).callFrame;
      if (SPECIAL.has(f.functionName) && !f.url) break;
      const kf = fnKey(f), file = fileKey(f), group = groupOf(file);
      const fe = entry(fns, kf, () => ({ name: f.functionName || "(anonymous)", file, line: f.lineNumber + 1, group }));
      const ff = entry(files, file, () => ({ file, group }));
      const fg = entry(groups, group, () => ({ group }));
      if (first) (fe.self += ms), (ff.self += ms), (fg.self += ms), (first = false);
      if (!seenFn.has(kf)) (seenFn.add(kf), (fe.total += ms));
      if (!seenFile.has(file)) (seenFile.add(file), (ff.total += ms));
      if (!seenGroup.has(group)) (seenGroup.add(group), (fg.total += ms));
    }
  }
  const rank = (m, by) => [...m.values()].sort((a, b) => b[by] - a[by]).slice(0, top);
  return {
    spanMs: span,
    jsMs: js,
    gcMs: gc,
    programMs: program,
    idleMs: idle,
    samples: samples.length,
    functionsBySelf: rank(fns, "self"),
    functionsByTotal: rank(fns, "total"),
    filesBySelf: rank(files, "self"),
    filesByTotal: rank(files, "total"),
    groups: rank(groups, "self"),
  };
}

/** Bytes allocated (sampled) by function and group over a sampling heap profile, and the rate over `spanMs`. */
export function summarizeHeap(heap, spanMs, { top = 15 } = {}) {
  const fns = new Map(), groups = new Map();
  let bytes = 0;
  const walk = (node) => {
    const f = node.callFrame;
    const self = node.selfSize ?? 0;
    if (self) {
      bytes += self;
      const file = cleanSource(f.url || "");
      const key = `${f.functionName || "(anonymous)"}\u0000${file}\u0000${f.lineNumber}`;
      const e = fns.get(key) ?? (fns.set(key, { name: f.functionName || "(anonymous)", file, line: f.lineNumber + 1, bytes: 0 }), fns.get(key));
      e.bytes += self;
      const g = groupOf(file);
      groups.set(g, (groups.get(g) ?? 0) + self);
    }
    for (const c of node.children ?? []) walk(c);
  };
  if (heap?.head) walk(heap.head);
  const perFrameNote = spanMs > 0 ? (bytes / (spanMs / 1000)) : 0;
  return {
    bytes,
    bytesPerSecond: perFrameNote,
    functions: [...fns.values()].sort((a, b) => b.bytes - a.bytes).slice(0, top),
    groups: [...groups].map(([group, b]) => ({ group, bytes: b })).sort((a, b) => b.bytes - a.bytes),
  };
}

/** The summary as terminal tables; `frames`: the measured frames, for per-frame figures. */
export function formatSummary(s, { frames = 0, heap = null, top = 30 } = {}) {
  const per = (ms) => (frames ? ` (${(ms / frames).toFixed(2)} ms/frame)` : "");
  const pct = (ms) => (s.jsMs ? ((100 * ms) / s.jsMs).toFixed(1) : "0.0").padStart(5);
  const ms = (v) => v.toFixed(1).padStart(9);
  const where = (e) => `${e.file || "(native)"}${e.line ? `:${e.line}` : ""}`;
  const out = [
    `${PREFIX} CPU profile: ${s.samples} samples over ${s.spanMs.toFixed(0)} ms${frames ? `, ${frames} frames` : ""}`,
    `  JavaScript ${s.jsMs.toFixed(0)} ms${per(s.jsMs)}, GC ${s.gcMs.toFixed(0)} ms${per(s.gcMs)}, browser (program) ${s.programMs.toFixed(0)} ms${per(s.programMs)}, idle ${s.idleMs.toFixed(0)} ms${per(s.idleMs)}`,
    "",
    "  by group      self ms     %JS   total ms",
    ...s.groups.map((g) => `  ${g.group.padEnd(12)}${ms(g.self)}  ${pct(g.self)}  ${ms(g.total)}`),
    "",
    `  top ${top} functions by self time`,
    "    self ms     %JS   total ms  function  (file:line)",
    ...s.functionsBySelf.slice(0, top).map((e) => `  ${ms(e.self)}  ${pct(e.self)}  ${ms(e.total)}  ${e.name}  (${e.group}: ${where(e)})`),
    "",
    `  top ${top} functions by total time`,
    "    self ms     %JS   total ms  function  (file:line)",
    ...s.functionsByTotal.slice(0, top).map((e) => `  ${ms(e.self)}  ${pct(e.self)}  ${ms(e.total)}  ${e.name}  (${e.group}: ${where(e)})`),
    "",
    `  top ${top} files by self time`,
    "    self ms     %JS   total ms  file",
    ...s.filesBySelf.slice(0, top).map((e) => `  ${ms(e.self)}  ${pct(e.self)}  ${ms(e.total)}  ${e.group}: ${e.file || "(native)"}`),
    "",
    `  top ${top} files by total time`,
    "    self ms     %JS   total ms  file",
    ...s.filesByTotal.slice(0, top).map((e) => `  ${ms(e.self)}  ${pct(e.self)}  ${ms(e.total)}  ${e.group}: ${e.file || "(native)"}`),
  ];
  if (heap) {
    const mb = (b) => (b / (1024 * 1024)).toFixed(2);
    out.push("", `  allocations (sampled, collected objects included): ${mb(heap.bytes)} MB, ${mb(heap.bytesPerSecond)} MB/s${frames ? `, ${(heap.bytes / frames / 1024).toFixed(1)} KB/frame` : ""}`);
    out.push(...heap.groups.slice(0, 8).map((g) => `    ${g.group.padEnd(14)} ${mb(g.bytes).padStart(8)} MB`));
    out.push("    top allocating functions:");
    out.push(...heap.functions.map((f) => `    ${mb(f.bytes).padStart(8)} MB  ${f.name}  (${f.file || "(native)"}${f.line ? `:${f.line}` : ""})`));
  }
  return out.join("\n");
}

// --- Recording -----------------------------------------------------------------------------------------------------------

/**
 * Record a CPU profile (and the allocation sampling) of `page` (a Playwright page on Chromium) over the bench's measured
 * frames. Starts at the first mode's first measured frame, stops at the report line (with several modes, the later
 * modes' warm-ups are in it too); `finish(report)` (after the report) writes
 * `file` and `file.heapprofile` and prints the summary. `mapDirs`: folders the scripts' source maps are looked for in.
 */
export function recordCpuProfile(page, file, { mapDirs = [], log = console.log, top = 30 } = {}) {
  let session = null, started = null, stopped = null;
  const start = async () => {
    session = await page.context().newCDPSession(page);
    await session.send("Profiler.enable");
    await session.send("Profiler.setSamplingInterval", { interval: SAMPLING_INTERVAL_US });
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.startSampling", { samplingInterval: HEAP_SAMPLING_BYTES, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await session.send("Profiler.start");
    log(`${PREFIX} CPU profile: recording (sampling every ${SAMPLING_INTERVAL_US} µs)`);
  };
  const stop = async () => {
    await started;
    const { profile } = await session.send("Profiler.stop");
    const { profile: heap } = await session.send("HeapProfiler.stopSampling");
    return { profile, heap };
  };
  page.on("console", (msg) => {
    const text = msg.text();
    if (!started && isMeasureStart(text)) started = start();
    else if (started && !stopped && isReport(text)) stopped = stop();
  });
  return {
    /** `report`: the bench's report, whose modes' sample counts give the per-frame figures. */
    async finish(report) {
      const frames = Object.values(report?.modes ?? {}).reduce((n, m) => n + (m.samples ?? 0), 0);
      if (!started) throw new Error("the CPU profile never started: no measured frame was logged");
      const { profile, heap } = await (stopped ?? stop());
      const resolve = mapResolver(mapDirs);
      remapProfile(profile, resolve);
      remapProfile({ nodes: flattenHeap(heap.head) }, resolve);
      writeFileSync(file, JSON.stringify(profile));
      writeFileSync(`${file}.heapprofile`, JSON.stringify(heap));
      const summary = summarizeProfile(profile, { top });
      const heapSummary = summarizeHeap(heap, summary.spanMs);
      log(formatSummary(summary, { frames, heap: heapSummary, top }));
      log(`${PREFIX} CPU profile written: ${file} (open it in Chrome DevTools' Performance panel); allocations: ${file}.heapprofile (the Memory panel)`);
      return { summary, heap: heapSummary };
    },
  };
}

/** A sampling heap profile's nodes as a flat list (for remapProfile, which edits call frames in place). */
function flattenHeap(head) {
  const out = [];
  const walk = (n) => {
    out.push(n);
    for (const c of n.children ?? []) walk(c);
  };
  if (head) walk(head);
  return out;
}
