// The result file's shape (seam S5 of docs/plans/2026-12-render-core-proof.md): what tools/render-core-proof/run.mjs
// writes for a headline run (`result.json`), and what tools/render-core-proof/report.mjs reads. Written down as a plain
// description (`RESULT_SCHEMA`) and a checker (`validate`), so the report's author needs nothing else.
//
// THE DESCRIPTION is a tree of nodes:
//   { t: "number" | "string" | "boolean", nullable?, enum?, const?, integer?, min? }   a scalar
//   { t: "array", of: node, length? }                                  a list
//   { t: "object", fields: { name: node, ... } }                       a record with these keys (extra keys are problems)
//   { t: "record", of: node }                                          a record with any string keys
//   { t: "byArm", of: node }                                           an object with exactly the keys `ts` and `core`
// A `nullable` node may be null, and the result must then say why: `nulls["<path>"]` is a string. The path is the
// field's place in this description, arrays as `[]` and the two arms as `<arm>` (`perRun[].arms.<arm>.gpuMs`).
// Numbers are milliseconds unless the name says otherwise.
//
// THE ARMS. `ts`: Graphics.renderCore.extraction and .casterFeed both false (the TypeScript path). `core`: both true.
// Under `armsMode: "aa"` (the A/A run: the harness proving itself, and the noise floor) both ran the TypeScript path and
// the slot named `core` is the second of the two; under "cc" both ran the core's. A report prints `armsMode`.
//
// THE PAIRED DIFFERENCE is `core - ts`, so a negative number is the core being faster. Each run's `diff` is taken inside
// one page, the arms interleaved every `fixed.block` frames; `paired` is each `diff` key's per-run values and their
// spread over the runs. The pass rule of check 1 (renderer CPU at least 1.0 ms lower) reads `paired.cpuMsP50` (its
// `median` and `max`: the worst run); the moved code's own time (the frame stat `drawListsMs`, ADR 0830, measured the
// same way on both paths) is `paired.drawListsMsP50` and `paired.drawListsMsMean`.

const number = (extra) => ({ t: "number", ...extra });
const nullableNumber = { t: "number", nullable: true };
const string = (extra) => ({ t: "string", ...extra });
const boolean = { t: "boolean" };
const object = (fields) => ({ t: "object", fields });
const percentiles2 = object({ p50: nullableNumber, p99: nullableNumber });
const spreadNode = object({ n: number(), min: nullableNumber, max: nullableNumber, mean: nullableNumber, median: nullableNumber, sd: nullableNumber });

/** One arm over one run (`perRun[].arms.<arm>`), from the station's raw columns (stats.mjs `summarizeArm`). */
export const ARM_SUMMARY = object({
  /** Sampled frames (after the settle frames after each swap were dropped). */
  frames: number(),
  /** Renderer CPU per frame: `Graphics.frameStats.cpuMs`. */
  cpuMs: percentiles2,
  /** The moved code's time (`drawListsMs`), on both paths; counted inside prepareMs and passesMs. */
  drawListsMs: object({ p50: nullableNumber, p99: nullableNumber, mean: nullableNumber }),
  /** The other CPU parts' p50 (`syncMs`, `prepareMs`, `passesMs`, `submitMs`; the last two include `drawListsMs`). */
  parts: object({ syncMs: nullableNumber, prepareMs: nullableNumber, passesMs: nullableNumber, submitMs: nullableNumber }),
  frameMs: percentiles2,
  /** GPU time p50 and how many frames had one; null where the adapter has no timestamp queries. */
  gpuMs: { t: "object", nullable: true, fields: { p50: nullableNumber, samples: number() } },
  /** GPU time per pass by name, p50 (null for a pass with no time). Read a few frames late, like gpuMs. */
  passMs: { t: "record", of: nullableNumber },
  drawCalls: object({ p50: nullableNumber }),
  /** Whole-thread busy time per frame. Always null per arm: the arms share one page, so only the page's is known (`perRun[].threadBusy`). */
  threadBusyMsPerFrame: nullableNumber,
});

/** One arm over all runs (`arms.<arm>`): every number is its median over the runs, `frames` the sum, `spread` the runs' spread. */
export const ARM_AGGREGATE = object({
  frames: number(),
  cpuMs: percentiles2,
  drawListsMs: object({ p50: nullableNumber, p99: nullableNumber, mean: nullableNumber }),
  parts: object({ syncMs: nullableNumber, prepareMs: nullableNumber, passesMs: nullableNumber, submitMs: nullableNumber }),
  frameMs: percentiles2,
  gpuMs: { t: "object", nullable: true, fields: { p50: nullableNumber, samples: number() } },
  passMs: { t: "record", of: nullableNumber },
  drawCalls: object({ p50: nullableNumber }),
  spread: object({ cpuMsP50: spreadNode, cpuMsP99: spreadNode, drawListsMsP50: spreadNode, drawListsMsMean: spreadNode }),
  threadBusyMsPerFrame: nullableNumber,
});

/** A run's paired difference `core - ts` (stats.mjs `pairedDifference`). */
export const DIFF = object({
  cpuMsP50: nullableNumber,
  cpuMsP99: nullableNumber,
  drawListsMsP50: nullableNumber,
  drawListsMsP99: nullableNumber,
  drawListsMsMean: nullableNumber,
  /** `cpuMsP50` again over each pass of the path alone: a spread inside the page. */
  perPairCpuMsP50: { t: "array", of: nullableNumber },
});

/** A picture comparison (picture.mjs): mean absolute error in levels of 255, and the share of pixels over 8 levels. */
const COMPARISON = { t: "object", nullable: true, fields: { mae: number(), share: number() } };

/** One view of check 1's captures in a run (picture.mjs `coreView`): the path fraction, `core` against `ts`, and `ts` against itself. */
export const PICTURE_VIEW = object({ at: number(), ok: boolean, why: { t: "string", nullable: true }, coreVsTs: COMPARISON, baseline: COMPARISON });

/** Check 1's picture over the runs (picture.mjs `summarizeCorePictures`). */
const PICTURE_VERDICT = string({ enum: ["PASS", "FAIL", "not measurable yet"] });
export const PICTURE = {
  t: "object",
  nullable: true,
  fields: {
    views: { t: "array", of: object({ at: number(), loads: number(), coreVsTs: COMPARISON, baseline: COMPARISON, baselineMax: COMPARISON, why: { t: "string", nullable: true }, verdict: PICTURE_VERDICT }) },
    verdict: PICTURE_VERDICT,
  },
};

const PAIRED_ENTRY =object({ perRun: { t: "array", of: nullableNumber }, n: number(), min: nullableNumber, max: nullableNumber, mean: nullableNumber, median: nullableNumber, sd: nullableNumber });

/** The headline result file. */
export const RESULT_SCHEMA = object({
  schema: string({ const: "render-core-proof-result" }),
  /** 2: `fixed.cold` (the unrecorded first passes) joined `fixed.pairs`, `block` and `settle`. 3: check 1's picture (`perRun[].pictures`, `picture`). 4: `picture.views[].baselineMax`, the baseline's largest value over the loads, which the verdict reads (the median stays in `baseline`). */
  version: number({ const: 4 }),
  /** When the run finished (ISO 8601) and the label the run directory carries. */
  generated: string(),
  label: string(),
  /** Always "core": the station measured. */
  station: string({ enum: ["core"] }),
  commit: object({ sha: { t: "string", nullable: true }, dirty: { t: "boolean", nullable: true } }),
  machine: object({ os: string(), osRelease: string(), cpu: string(), logicalCores: number(), memoryGB: number(), node: string() }),
  browser: object({ name: string(), version: string(), headless: boolean }),
  gpu: object({ backend: string(), adapter: object({ vendor: string(), architecture: string(), description: string(), webgl: string(), fallback: boolean }), software: boolean }),
  tier: string(),
  size: { t: "array", of: number(), length: 2, nullable: true },
  scene: { t: "string", nullable: true },
  /** The settings both arms ran with, and the station's pairing scheme. */
  fixed: object({
    shadows: { t: "string", nullable: true, enum: ["vsm", "cascades"] },
    upscaling: string(),
    dynamic: boolean,
    path: string({ enum: ["BenchPath", "orbit"] }),
    warmup: number(),
    /** Frames discarded after each swap of the arms. */
    settle: number(),
    /** Frames an arm holds before the sides swap. */
    block: number(),
    /** Whole passes of the path run first in a page and recorded by nobody (the page's `cold=`); `pairs` and the per-frame `pair` indexes count only the measured ones. */
    cold: number({ integer: true, min: 0 }),
    /** Measured passes of the path in a page, and the path's frames in each. */
    pairs: number(),
    framesPerPair: number(),
  }),
  armsMode: string({ enum: ["ab", "aa", "cc"] }),
  /** The core's module the player carried: `simd` or `scalar` (seam S7), and the module's file and hash when the export ships one. */
  coreBuild: string({ enum: ["simd", "scalar"] }),
  coreModule: object({ shipped: boolean, file: { t: "string", nullable: true }, sha256: { t: "string", nullable: true }, bytes: nullableNumber }),
  /** Whether the page was cross-origin isolated (performance.now()'s grain), and how isolation was asked for. */
  crossOriginIsolated: boolean,
  isolation: object({ requested: string({ enum: ["on", "off", "auto"] }), fellBack: boolean, reason: { t: "string", nullable: true } }),
  /** "off": a headline run never has the profiler on (a profiled run is another file, PROFILE_SCHEMA). */
  profiler: string({ const: "off" }),
  /** Runs asked for (default 5 per arm: one page load, both arms inside, is one run of each). */
  runs: number(),
  perRun: {
    t: "array",
    of: object({
      index: number(),
      /** The raw report this run summarizes, relative to the result file. */
      file: string(),
      crossOriginIsolated: boolean,
      idle: object({ level: string({ enum: ["ok", "warn", "refuse", "skipped"] }), busyCores: nullableNumber, message: string() }),
      /** The page's main thread busy time per measured frame (CDP `Performance.getMetrics`, TaskDuration), both arms mixed; the share of the wall clock it was busy. Null where the browser did not give it. */
      threadBusy: object({ msPerFrame: nullableNumber, fraction: nullableNumber }),
      arms: { t: "byArm", of: ARM_SUMMARY },
      diff: DIFF,
      /** Check 1's captures of this load, a view each (null when none were taken). PNGs in raw/run-<k>-v<i>-{ts,core,ts2}.png. */
      pictures: { t: "array", of: PICTURE_VIEW, nullable: true },
    }),
  },
  arms: { t: "byArm", of: ARM_AGGREGATE },
  paired: object({ cpuMsP50: PAIRED_ENTRY, cpuMsP99: PAIRED_ENTRY, drawListsMsP50: PAIRED_ENTRY, drawListsMsP99: PAIRED_ENTRY, drawListsMsMean: PAIRED_ENTRY }),
  /** Check 1's rule "renders the same picture": per view, the medians over the loads and a verdict; null when no load took captures. */
  picture: PICTURE,
  /** Why each null field is null, by its schema path (see the top of this file). */
  nulls: { t: "record", of: string() },
});

/** The profiled run's file (`profile-<arm>.json`): never mixed with the headline numbers, never read by the pass rules. */
export const PROFILE_SCHEMA = object({
  schema: string({ const: "render-core-proof-profile" }),
  version: number({ const: 1 }),
  generated: string(),
  label: string(),
  /** "on": the profiler's own cost is in these numbers; they say where renderer CPU goes, not how much. */
  profiler: string({ const: "on" }),
  /** The arm profiled: `aa` ran the TypeScript path on both sides, `cc` the core's. */
  armsMode: string({ enum: ["aa", "cc"] }),
  tier: string(),
  frames: number(),
  commit: object({ sha: { t: "string", nullable: true }, dirty: { t: "boolean", nullable: true } }),
  /** The CPU profile's own files, relative to this one. */
  cpuprofile: string(),
  /** How a task is attributed: see passProfile.mjs. */
  method: string(),
  /** Per frame-graph task entry, by inclusive time: the entry's label, its source file, ms per frame and share of the frame graph's. */
  perPass: { t: "array", of: object({ task: string(), file: nullableString(), msPerFrame: number(), share: number() }) },
  /** Time per frame in the frame graph's execute, and outside it (the rest of the frame). */
  frameGraphMsPerFrame: nullableNumber,
  outsideMsPerFrame: nullableNumber,
  nulls: { t: "record", of: string() },
});

function nullableString() {
  return { t: "string", nullable: true };
}

// --- The checker -------------------------------------------------------------------------------------------------------

function kindOf(v) {
  return v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
}

function check(node, value, at, path, nulls, problems, seen = null) {
  if (value === null) {
    seen?.add(path);
    if (!node.nullable) problems.push(`${at}: is null`);
    else if (typeof nulls?.[path] !== "string" || !nulls[path]) problems.push(`${at}: is null with no reason in nulls["${path}"]`);
    return;
  }
  if (value === undefined) {
    problems.push(`${at}: is missing`);
    return;
  }
  switch (node.t) {
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) problems.push(`${at}: is ${kindOf(value)}, not a finite number`);
      else if ("const" in node && value !== node.const) problems.push(`${at}: is ${value}, not ${node.const}`);
      else if (node.integer && !Number.isInteger(value)) problems.push(`${at}: is ${value}, not a whole number`);
      else if (node.min !== undefined && value < node.min) problems.push(`${at}: is ${value}, below ${node.min}`);
      return;
    case "string":
      if (typeof value !== "string") problems.push(`${at}: is ${kindOf(value)}, not a string`);
      else if (node.enum && !node.enum.includes(value)) problems.push(`${at}: is "${value}", not one of ${node.enum.join(", ")}`);
      else if ("const" in node && value !== node.const) problems.push(`${at}: is "${value}", not "${node.const}"`);
      return;
    case "boolean":
      if (typeof value !== "boolean") problems.push(`${at}: is ${kindOf(value)}, not a boolean`);
      return;
    case "array":
      if (!Array.isArray(value)) return void problems.push(`${at}: is ${kindOf(value)}, not an array`);
      if (node.length !== undefined && value.length !== node.length) problems.push(`${at}: has ${value.length} items, not ${node.length}`);
      value.forEach((item, i) => check(node.of, item, `${at}[${i}]`, `${path}[]`, nulls, problems, seen));
      return;
    case "object": {
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const [key, sub] of Object.entries(node.fields)) check(sub, value[key], at ? `${at}.${key}` : key, path ? `${path}.${key}` : key, nulls, problems, seen);
      for (const key of Object.keys(value)) if (!(key in node.fields)) problems.push(`${at ? `${at}.` : ""}${key}: is not in the schema`);
      return;
    }
    case "record":
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const [key, item] of Object.entries(value)) check(node.of, item, `${at}.${key}`, `${path}.<key>`, nulls, problems, seen);
      return;
    case "byArm": {
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const arm of ["ts", "core"]) check(node.of, value[arm], `${at}.${arm}`, `${path}.<arm>`, nulls, problems, seen);
      for (const key of Object.keys(value)) if (key !== "ts" && key !== "core") problems.push(`${at}.${key}: is not an arm (ts or core)`);
      return;
    }
    default:
      problems.push(`${at}: the schema has an unknown node type "${node.t}"`);
  }
}

/** The problems of a headline result as a list of strings (empty: it fits the schema). */
export function validate(result) {
  const problems = [];
  if (kindOf(result) !== "object") return ["the result is not an object"];
  check(RESULT_SCHEMA, result, "", "", result.nulls, problems);
  if (Array.isArray(result.perRun) && typeof result.runs === "number" && result.perRun.length !== result.runs) problems.push(`perRun has ${result.perRun.length} runs, runs says ${result.runs}`);
  return problems;
}

/** The schema paths of the fields that are null in a headline result (what `nulls` must explain), sorted. */
export function nullPaths(result) {
  const seen = new Set();
  check(RESULT_SCHEMA, result, "", "", {}, [], seen);
  return [...seen].sort();
}

/** The problems of a profiled run's file. */
export function validateProfile(profile) {
  const problems = [];
  if (kindOf(profile) !== "object") return ["the profile is not an object"];
  check(PROFILE_SCHEMA, profile, "", "", profile.nulls, problems);
  return problems;
}
