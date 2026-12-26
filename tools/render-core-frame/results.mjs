// The reference harness (task F6): the comparison run over a run's captures on disk. compare.mjs plans the pairs and
// judges each target; this reads the target files (babylon/lib.mjs's format), cuts a camera's part out of the core's
// shared targets, compares each pair, and writes a difference image for the first core-against-Babylon pair of each
// target. run.mjs calls it after the page loads; it can as well be run again over a run's report.json.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { decodeTargetFile } from "./babylon/lib.mjs";
import { comparePair, flipRows, planComparisons, rowVerdict } from "./compare.mjs";
import { diffImage, encodePng } from "./png.mjs";
import { compareShadowPair, comparedFormat, idleShadowLayers, planShadowComparisons, refImage, shadowVerdict } from "./shadows/lib.mjs";
import { cropImage } from "./stations.mjs";
import { judgeShadowRows } from "./reference/rows.mjs";

/**
 * The report's rows for `captures` (run.mjs's capture records; each target's `file` a path to its .mtgt), with
 * difference images written under `<out>/diff/` and named in each row's `diff` (relative to `out`). One row's images
 * are held at a time. `reference` (`{ scene, sample }`: reference/scene.mjs `loadScene`'s scene and the fixture's
 * name) adds each shadow row's judgement against the scene (reference/rows.mjs).
 */
export function compareCaptures(captures, out, priorRows = [], reference = null) {
  const rows = [];
  mkdirSync(join(out, "diff"), { recursive: true });
  const priorOf = (row) => priorRows.find((p) => p.station === row.station && p.set === row.set && p.camera === row.camera && p.target === row.target) ?? null;
  for (const row of planComparisons(captures)) {
    const cache = new Map();
    // Turned the right way up (compare.mjs ORIENTATION), then a camera's part cut out (its rectangle is in the canvas's rows).
    const image = (ref) => {
      const key = `${ref.flip ? "flip" : "as is"}\n${ref.file}`;
      if (!cache.has(key)) {
        const read = decodeTargetFile(readFileSync(ref.file));
        cache.set(key, ref.flip ? { header: read.header, image: flipRows(read.image) } : read);
      }
      const { header, image: full } = cache.get(key);
      return { header, image: ref.crop ? cropImage(full, ref.crop) : full };
    };
    const results = [], errors = [];
    let diff = null;
    for (const job of row.jobs) {
      try {
        const a = image(job.a), b = image(job.b);
        if (job.kind === "change" && a.header.gpuFormat !== b.header.gpuFormat) errors.push(`Babylon's is ${a.header.gpuFormat}, the core's ${b.header.gpuFormat}`);
        const comparison = comparePair(job, row.target, b.header.gpuFormat, a.image, b.image);
        results.push({ job, comparison });
        if (job.kind === "change" && !diff) {
          const d = diffImage(a.image, b.image, comparison.samples.tolerance);
          const file = join(out, "diff", `${row.station}.${row.set}.cam${row.camera}.${row.target}.png`);
          writeFileSync(file, encodePng(d.width, d.height, d.rgba));
          diff = relative(out, file).replaceAll("\\", "/");
        }
      } catch (err) {
        errors.push(`a ${job.kind === "change" ? "core-against-Babylon" : job.kind === "floor" ? "Babylon-against-Babylon" : "core-against-core"} pair can't be compared: ${err.message}`);
      }
    }
    rows.push({ ...rowVerdict(row, results, [...new Set(errors)], priorOf(row)), diff });
  }
  const shadowRows = compareShadowRows(captures, out, priorOf);
  // The scene reference (task H6, R107): each shadow layer judged against the scene, and the targets where Babylon is
  // not the reference judged by it alone.
  rows.push(...(reference?.scene ? judgeShadowRows(shadowRows, captures, reference.scene, { read: (file) => decodeTargetFile(readFileSync(file)), sample: reference.sample ?? null }) : shadowRows));
  return rows;
}

/** A row's file name part: the characters a path can't hold (a shadow row's `/`) turned to `_`. */
const safe = (s) => String(s).replace(/[\\/:*?"<>|]/g, "_");

/**
 * The `shadows` set's layer rows (shadows/lib.mjs plans and judges them): each pair's two layers read as stored (both
 * sides store a map's rows alike), a point face cut to its red channel, compared by the depth-step rule; a difference
 * image for the first core-against-Babylon pair of each layer.
 */
function compareShadowRows(captures, out, priorOf) {
  const rows = [];
  for (const row of planShadowComparisons(captures)) {
    const cache = new Map();
    const read = (file) => {
      if (!cache.has(file)) cache.set(file, decodeTargetFile(readFileSync(file)));
      return cache.get(file);
    };
    const results = [], errors = [];
    let diff = null;
    for (const job of row.jobs) {
      try {
        const a = refImage(job.a, read), b = refImage(job.b, read);
        if (job.kind === "change" && comparedFormat(row.map, a.header.gpuFormat) !== comparedFormat(row.map, b.header.gpuFormat)) errors.push(`Babylon's is ${a.header.gpuFormat}, the core's ${b.header.gpuFormat}`);
        if (a.image.width !== b.image.width || a.image.height !== b.image.height) throw new Error(`a ${a.image.width}x${a.image.height} layer and a ${b.image.width}x${b.image.height} one`);
        const comparison = compareShadowPair(job, row, a.image, b.image);
        results.push({ job, comparison });
        if (job.kind === "change" && !diff) {
          const d = diffImage(a.image, b.image, comparison.samples.tolerance);
          const file = join(out, "diff", `${safe(row.station)}.${row.set}.${safe(row.target)}.png`);
          writeFileSync(file, encodePng(d.width, d.height, d.rgba));
          diff = relative(out, file).replaceAll("\\", "/");
        }
      } catch (err) {
        errors.push(`a ${job.kind === "change" ? "core-against-Babylon" : job.kind === "floor" ? "Babylon-against-Babylon" : "core-against-core"} pair can't be compared: ${err.message}`);
      }
    }
    rows.push({ ...shadowVerdict(row, results, [...new Set(errors)], priorOf(row)), diff });
  }
  return rows;
}

/**
 * A run compared again offline, from its folder (`runDir`, holding report.json and the target files it names) into
 * `out`: the captures' target files that are still on disk (pruned ones are left out of the plan), compared under the
 * comparison's current rules, with each row's floor taken from the earlier report where no floor pair is left (the
 * pruned run keeps one capture of each arm). Returns the new run record (report.json's shape); writes the difference
 * images under `<out>/diff/`. The caller writes the report.
 */
export function recompareRun(run, runDir, out, reference = null) {
  const kept = (list) => list.filter((t) => t.file).map((t) => ({ ...t, file: resolve(runDir, t.file) }));
  // A shadow layer without a file (pruned, or a slot no light takes left unread) keeps its entry: its state and passes.
  const layers = (list) => list.map((t) => ({ ...t, file: t.file ? resolve(runDir, t.file) : null }));
  const captures = run.captures.map((c) => ({ ...c, targets: kept(c.targets), ...(c.shadowLayers ? { shadowLayers: layers(c.shadowLayers) } : {}) }));
  const missing = captures.flatMap((c) => [...c.targets, ...(c.shadowLayers ?? [])].filter((t) => t.file && !existsSync(t.file)).map((t) => relative(runDir, t.file)));
  if (missing.length) throw new Error(`${missing.length} target file(s) the report names are not in ${runDir}: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? " ..." : ""}`);
  const rows = compareCaptures(captures, out, run.rows ?? [], reference);
  return {
    ...run,
    recompared: { when: new Date().toISOString(), from: resolve(runDir) },
    rows,
    shadowIdle: idleShadowLayers(captures),
    captures: captures.map((c) => relativeFiles(c, out)),
  };
}

/** A capture record with its target and shadow layer files relative to `dir` (forward slashes), as report.json keeps them. */
export function relativeFiles(c, dir) {
  const rel = (t) => ({ ...t, file: t.file && relative(dir, t.file).replaceAll("\\", "/") });
  return { ...c, targets: c.targets.map(rel), ...(c.shadowLayers ? { shadowLayers: c.shadowLayers.map(rel) } : {}) };
}

/**
 * Once compared, the target files of every capture but each arm's reference at each station and set (its first load's
 * first capture: the one the core is compared with and the floor is measured from) are deleted, since a run at the
 * playground's size writes about a gigabyte. Their records say `file: null, pruned: true`. Returns how many were
 * deleted. run.mjs skips this with --keep-targets.
 */
export function pruneTargets(captures) {
  const reference = new Map();
  for (const c of captures) {
    const k = `${c.arm}\n${c.station}\n${c.set}`;
    const r = reference.get(k);
    if (!r || c.load < r.load || (c.load === r.load && c.capture < r.capture)) reference.set(k, c);
  }
  const keep = new Set(reference.values());
  let deleted = 0;
  for (const c of captures) {
    if (keep.has(c)) continue;
    for (const t of [...c.targets, ...(c.shadowLayers ?? [])]) {
      if (!t.file) continue;
      rmSync(t.file, { force: true });
      t.file = null;
      t.pruned = true;
      deleted++;
    }
  }
  return deleted;
}
