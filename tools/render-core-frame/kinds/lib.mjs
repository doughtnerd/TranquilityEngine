// The reference harness's object kinds (task H5a), pure: what a fixture's kind (kinds/<fixture>.mjs `KIND`) asks the
// page to wait for, whether a load's counters (kinds/page.mjs `kindStats`) met what the kind expects, and the report's
// lines. run.mjs records `run.kinds` with `kindRecord` and adds `kindProblems`; report.mjs prints `kindLines`.
//
// Only Babylon's path fails a run: it is the reference, so a kind it did not draw makes every comparison meaningless.
// The core's counters are recorded beside it (its frame stats may not count what it draws yet).

const OPS = Object.freeze({
  "==": (a, b) => a === b,
  "!=": (a, b) => a !== b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
});

/** Whether `value` meets `op want` (an absent value meets nothing). */
export function meets(value, op, want) {
  const f = OPS[op];
  if (!f) throw new Error(`unknown comparison ${op}`);
  return value !== undefined && value !== null && f(value, want);
}

/** The idle wait the page runs for `kind` on `arm` (kinds/page.mjs `waitIdle`): the requirements for another arm left out. Null for no kind or no wait. */
export function idleSpec(kind, arm) {
  if (!kind?.idle) return null;
  const { stable = [], require = [], frames = 1, bound } = kind.idle;
  return { stable: [...stable], require: require.filter((r) => !r.arms || r.arms.includes(arm)).map(({ key, op, value, tier }) => ({ key, op, value, ...(tier ? { tier } : {}) })), frames, bound };
}

const shown = (v) => (typeof v === "string" ? JSON.stringify(v) : v === null || v === undefined ? "nothing" : String(v));

/**
 * One idle wait's line: `<arm> load <n> <where>: idle after <f> frames` or `… NOT IDLE after <f> frames (the bound):`
 * each requirement not met (`<key> reads <v>, wanted <op> <value>`) and each stable key still changing.
 */
export function idleLine(arm, load, where, r) {
  const head = `${arm} load ${load + 1} ${where}`;
  if (r.idle) return `${head}: idle after ${r.frames} frame(s)`;
  const why = [...r.unmet.map((u) => `${u.key} reads ${shown(u.was)}, wanted ${u.op} ${shown(u.value)}`), ...r.moving.map((k) => `${k} still changing (${shown(r.last?.[k])})`)];
  return `${head}: NOT IDLE after ${r.frames} frame(s) (the bound): ${why.join("; ") || "no reason recorded"}`;
}

/**
 * `kind`'s expectations checked against one station's counters (`values`, kinds/page.mjs `kindStats`): `[{ key, op,
 * value, says, was, ok }]`. `step` is the station's step (null for a plain station, `"fade"` for the fade step); an
 * expectation with a `step` applies only there, one without applies everywhere.
 */
export function checkExpect(kind, values, step = null) {
  if (!kind?.expect) return [];
  return kind.expect
    .filter((e) => e.step === undefined || e.step === step)
    .map((e) => ({ key: e.key, op: e.op, value: e.value, says: e.says ?? null, was: values[e.key] ?? null, ok: meets(values[e.key], e.op, e.value) }));
}

/** The draws a station's counters record: `<n> draw calls, <n> triangles` and the cluster counters when any is above 0. */
export function drawWords(values) {
  const n = (k) => values[k];
  const words = [`${n("frame.drawCalls") ?? "?"} draw calls`, `${n("frame.triangles") ?? "?"} triangles`];
  if (n("frame.clusters") || n("frame.clusterTriangles")) words.push(`${n("frame.clusters")} clusters (${n("frame.clusterTriangles")} triangles, ${n("frame.clusterInstances")} instances)`);
  return words.join(", ");
}

/** The core's counters (ruling R156), in its order. */
export const CORE_COUNTERS = Object.freeze(["gpuCulledInstances", "indirectDraws", "skinnedVertices", "terrainPatches", "terrainTiles", "clusterShadowInstances", "clusterShadowLayers", "meshesHeld", "texturesLive"]);

/** A core station's counters: `<name> <n>` each (kinds/page.mjs `kindStats`' `counters.<name>`), one it lacks said, never 0; or that the build reports none. */
export function counterWords(values) {
  const read = (name) => values[`counters.${name}`];
  if (CORE_COUNTERS.every((name) => read(name) === undefined)) return "not reported by this build (features.coreFrame.counters)";
  return CORE_COUNTERS.map((name) => `${name} ${read(name) ?? "not reported"}`).join(", ");
}

/**
 * What the core's draw counts hold (task H5, S0b's `Drawn::indirect`, ruling R102): `Graphics.frameStats.drawCalls`
 * counts an indirect draw as one call, as a direct one; its triangles are in a GPU buffer the CPU does not read in
 * that frame, so `triangles` adds what the pass states for it: the last answered frame's count where the pass reads its
 * kernel's counters back (a frame or a few late), else what it wrote the arguments for (before the GPU's cull: an upper
 * bound), else nothing. No public stat counts the indirect calls apart (proposed: `frameStats.indirectDrawCalls`).
 */
export const CORE_DRAWS_NOTE = "the core's draw calls count each indirect draw as one; its triangles add what each pass states for its indirect draws (a late read-back, or the count before the GPU's cull: an upper bound), so a triangle count above Babylon's on a kind drawn indirect is not by itself a fault (R102, passes::Drawn::indirect)";

/**
 * The two renderers' draws at the same place (task H5): each core station record of `kinds.stations` beside Babylon's
 * of the same load, set, station and step, `[{ load, set, station, calls: [babylon, core], triangles: [babylon, core] }]`
 * (`CORE_DRAWS_NOTE` says how to read the core's). A place one renderer did not record is left out.
 */
export function drawComparison(kinds) {
  const out = [];
  const stations = kinds?.stations ?? [];
  const key = (s) => [s.load, s.set, s.station, s.step ?? ""].join("|");
  const babylon = new Map(stations.filter((s) => s.arm === "babylon").map((s) => [key(s), s]));
  for (const c of stations) {
    if (c.arm !== "core") continue;
    const b = babylon.get(key(c));
    if (!b) continue;
    const calls = [b.values["frame.drawCalls"] ?? null, c.values["frame.drawCalls"] ?? null];
    const triangles = [b.values["frame.triangles"] ?? null, c.values["frame.triangles"] ?? null];
    out.push({ load: c.load, set: c.set, station: c.station, calls, triangles });
  }
  return out;
}

/**
 * The record a station's counters make in `run.kinds.stations`: where it was read (`arm`, `load`, `set`, `station`,
 * `step`), the counters, and the kind's checks.
 */
export function kindRecord(kind, at, values, notes = []) {
  return { arm: at.arm, load: at.load, set: at.set, station: at.station, step: at.step ?? null, values, notes, checks: checkExpect(kind, values, at.step ?? null) };
}

/**
 * The run's problems from its kind records (`run.kinds`): every idle wait that hit its bound (either arm: a capture of a
 * scene still settling compares nothing), every fade step not held, and every check Babylon failed, by name.
 */
export function kindProblems(kinds) {
  if (!kinds) return [];
  const what = kinds.what ?? "the kind";
  const out = [];
  for (const w of kinds.waits ?? []) if (!w.idle) out.push(`${kinds.fixture}: ${w.line}`);
  for (const f of kinds.fades ?? []) if (!f.held) out.push(`${kinds.fixture}: the fade step was not held on ${f.arm} load ${f.load + 1}: ${f.reason}`);
  for (const s of kinds.stations ?? []) {
    if (s.arm !== "babylon") continue;
    for (const c of s.checks.filter((x) => !x.ok)) out.push(`${kinds.fixture}: Babylon did not draw ${what} as expected: load ${s.load + 1} ${s.set} ${s.station}: ${c.key} reads ${shown(c.was)}, wanted ${c.op} ${shown(c.value)}${c.says ? ` (${c.says})` : ""}`);
  }
  return out;
}

/**
 * The report's lines for the kinds (`run.kinds`, null for a run with none): the waits, the fade steps, and per station
 * each arm's draws and checks, the core's checks marked as recorded only, with a line of the core's counters.
 */
export function kindLines(kinds) {
  if (!kinds) return [];
  const lines = [];
  lines.push(kinds.fixture ? `Kind: ${kinds.fixture} (${kinds.what ?? "plain meshes"})` : "Draws");
  for (const s of kinds.ownStations ?? []) lines.push(`  station ${s.name}: ${s.says} (the camera moved ${s.move.join(", ")} m${s.yaw ? `, yaw ${s.yaw}°` : ""}${s.pitch ? `, pitch ${s.pitch}°` : ""})`);
  for (const w of kinds.waits ?? []) lines.push(`  wait: ${w.line}`);
  if (kinds.dither) lines.push(`  captures taken at Time.frameCount ${kinds.dither.phase} modulo ${kinds.dither.period} (a temporal dither of that period)`);
  for (const f of kinds.fades ?? []) lines.push(`  fade: ${f.arm} load ${f.load + 1}: ${f.held ? `${f.group} held at progress ${f.t.toFixed(4)} (dither rank ${f.rank} of ${f.steps}) after ${f.frames} frame(s)` : `NOT HELD: ${f.reason}`}`);
  for (const s of kinds.stations ?? []) {
    const checks = s.checks.map((c) => `${c.ok ? "ok" : s.arm === "babylon" ? "FAILED" : "differs (recorded)"} ${c.key} ${shown(c.was)} ${c.op} ${shown(c.value)}`);
    lines.push(`  ${s.arm} load ${s.load + 1} ${s.set} ${s.station}: ${drawWords(s.values)}${checks.length ? `; ${checks.join(", ")}` : ""}`);
    if (s.arm === "core") lines.push(`  core load ${s.load + 1} ${s.set} ${s.station} counters: ${counterWords(s.values)}`);
  }
  const both = drawComparison(kinds);
  if (both.length) {
    lines.push(`  core vs Babylon draws (${CORE_DRAWS_NOTE}):`);
    for (const d of both) lines.push(`    load ${d.load + 1} ${d.set} ${d.station}: ${d.calls[1] ?? "?"} vs ${d.calls[0] ?? "?"} draw calls, ${d.triangles[1] ?? "?"} vs ${d.triangles[0] ?? "?"} triangles`);
  }
  return lines;
}
