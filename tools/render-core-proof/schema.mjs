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
//   A field's node may carry `since: V`: the field joined in result version V. A result of an older version may lack it (and
//   is still a valid result of its version: the proof's version 4 files read as they did); from version V it is required.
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
  /** Stage (b), version 5: the render core's seam time (`Graphics.frameStats.coreSeamMs`, ADR 0831) p50 and p99; 0 in a frame with no seam. Null for a station from before report version 4. */
  coreSeamMs: { ...percentiles2, since: 5 },
  /** Stage (b), version 5: the drawn scale (`Graphics.frameStats.scale`, internal over output) at the median. */
  scale: { ...object({ p50: nullableNumber }), since: 5 },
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
  coreSeamMs: { ...percentiles2, since: 5 },
  scale: { ...object({ p50: nullableNumber }), since: 5 },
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
  /** Stage (b)'s other two measures of "no row slower" (version 5): GPU time p50 and the drawn scale p50, `core - ts`; and the seam time p50. */
  gpuMsP50: { ...nullableNumber, since: 5 },
  scaleP50: { ...nullableNumber, since: 5 },
  coreSeamMsP50: { ...nullableNumber, since: 5 },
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
  /**
   * 2: `fixed.cold` (the unrecorded first passes) joined `fixed.pairs`, `block` and `settle`. 3: check 1's picture (`perRun[].pictures`, `picture`). 4: `picture.views[].baselineMax`, the baseline's largest value over the loads, which the verdict reads (the median stays in `baseline`).
   * 5 (stage (b), B14): `sample`, `stage`, `switches`; per arm `coreSeamMs` and `scale`; per run and paired `gpuMsP50`, `scaleP50`, `coreSeamMsP50`. A version 4 file (the proof's) is still valid.
   */
  version: number({ enum: [4, 5] }),
  /** When the run finished (ISO 8601) and the label the run directory carries. */
  generated: string(),
  label: string(),
  /** Always "core": the station measured. */
  station: string({ enum: ["core"] }),
  /** The sample the page ran (a folder under samples/: `nightcity`, `techdemo`). */
  sample: string({ since: 5 }),
  /** Which gate the run measures: the proof's check 1 (`proof`) or stage (b)'s rows (`b`, rows.mjs). */
  stage: string({ enum: ["proof", "b"], since: 5 }),
  /**
   * What the arms differed by, as the page applied it through `Graphics.renderCore`: `lists`, the switches the core arm turns
   * on (the ts arm has them off); `hold`, the switches on on both arms (stage (b): `cascades` on a row whose tier draws the
   * cascades); `holdAtCreation`, whether the held switches were on before the World was made (`cascades` is read then).
   */
  switches: { ...object({ lists: { t: "array", of: string() }, hold: { t: "array", of: string() }, holdAtCreation: boolean }), since: 5 },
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
  paired: object({
    cpuMsP50: PAIRED_ENTRY,
    cpuMsP99: PAIRED_ENTRY,
    drawListsMsP50: PAIRED_ENTRY,
    drawListsMsP99: PAIRED_ENTRY,
    drawListsMsMean: PAIRED_ENTRY,
    gpuMsP50: { ...PAIRED_ENTRY, since: 5 },
    scaleP50: { ...PAIRED_ENTRY, since: 5 },
    coreSeamMsP50: { ...PAIRED_ENTRY, since: 5 },
  }),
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

/**
 * Check `value` against `node`. `env`: `{ nulls, problems, seen, version }`: the result's reasons for its nulls, the list
 * problems are pushed to, the set of null paths found (or null), and the result's version (for `since`).
 */
function check(node, value, at, path, env) {
  const { nulls, problems, seen } = env;
  if (value === undefined && node.since !== undefined && !(env.version >= node.since)) return; // joined in a later version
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
      else if (node.enum && !node.enum.includes(value)) problems.push(`${at}: is ${value}, not one of ${node.enum.join(", ")}`);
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
      value.forEach((item, i) => check(node.of, item, `${at}[${i}]`, `${path}[]`, env));
      return;
    case "object": {
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const [key, sub] of Object.entries(node.fields)) check(sub, value[key], at ? `${at}.${key}` : key, path ? `${path}.${key}` : key, env);
      for (const key of Object.keys(value)) if (!(key in node.fields)) problems.push(`${at ? `${at}.` : ""}${key}: is not in the schema`);
      return;
    }
    case "record":
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const [key, item] of Object.entries(value)) check(node.of, item, `${at}.${key}`, `${path}.<key>`, env);
      return;
    case "byArm": {
      if (kindOf(value) !== "object") return void problems.push(`${at}: is ${kindOf(value)}, not an object`);
      for (const arm of ["ts", "core"]) check(node.of, value[arm], `${at}.${arm}`, `${path}.<arm>`, env);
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
  check(RESULT_SCHEMA, result, "", "", { nulls: result.nulls, problems, seen: null, version: result.version });
  if (Array.isArray(result.perRun) && typeof result.runs === "number" && result.perRun.length !== result.runs) problems.push(`perRun has ${result.perRun.length} runs, runs says ${result.runs}`);
  return problems;
}

/** The schema paths of the fields that are null in a headline result (what `nulls` must explain), sorted. */
export function nullPaths(result) {
  const seen = new Set();
  check(RESULT_SCHEMA, result, "", "", { nulls: {}, problems: [], seen, version: result.version });
  return [...seen].sort();
}

/** The problems of a profiled run's file. */
export function validateProfile(profile) {
  const problems = [];
  if (kindOf(profile) !== "object") return ["the profile is not an object"];
  check(PROFILE_SCHEMA, profile, "", "", { nulls: profile.nulls, problems, seen: null, version: profile.version });
  return problems;
}

// --- Stage (b)'s row index -----------------------------------------------------------------------------------------------

/**
 * The stage run's index (`<out>/rows.json`, run.mjs `--stage b`): one entry a row (rows.mjs), rewritten after every row so a
 * stopped run keeps what it measured. A row's result files (RESULT_SCHEMA, version 5) are named relative to the index.
 */
export const STAGE_INDEX_SCHEMA = object({
  schema: string({ const: "render-core-stage-index" }),
  version: number({ const: 1 }),
  stage: string({ enum: ["b"] }),
  /** When the index was last written (ISO 8601), and when the run started. */
  generated: string(),
  started: string(),
  commit: object({ sha: { t: "string", nullable: true }, dirty: { t: "boolean", nullable: true } }),
  /** The switches the core arm turns on (rows.mjs `STAGE_B_LISTS`, or `--lists`). */
  lists: { t: "array", of: string() },
  /** Page loads a row: `runs` A/B loads (both arms interleaved in the page) and `control` A/A loads (the TypeScript path on both sides). */
  runs: number({ integer: true, min: 1 }),
  control: number({ integer: true, min: 0 }),
  rows: {
    t: "array",
    of: object({
      id: string(),
      sample: string(),
      tier: string(),
      /** `measured`: both result files written; `failed`: the row ran and stopped (`why`); `pending`: not reached (a stopped run). */
      status: string({ enum: ["measured", "failed", "pending"] }),
      why: { t: "string", nullable: true },
      /** The switches held on on both arms for this row. */
      hold: { t: "array", of: string() },
      /** Tries the row took (1 unless `--retries`), and its wall time (s). */
      tries: number({ integer: true, min: 0 }),
      seconds: nullableNumber,
      /** The A/B result and the control's, relative to the index; null when not written. */
      ab: { t: "string", nullable: true },
      aa: { t: "string", nullable: true },
    }),
  },
  nulls: { t: "record", of: string() },
});

/** The problems of a stage index (`rows.json`). */
export function validateStageIndex(index) {
  const problems = [];
  if (kindOf(index) !== "object") return ["the index is not an object"];
  check(STAGE_INDEX_SCHEMA, index, "", "", { nulls: index.nulls, problems, seen: null, version: index.version });
  return problems;
}

/** The schema paths of the fields that are null in a stage index, sorted. */
export function stageIndexNullPaths(index) {
  const seen = new Set();
  check(STAGE_INDEX_SCHEMA, index, "", "", { nulls: {}, problems: [], seen, version: index.version });
  return [...seen].sort();
}
