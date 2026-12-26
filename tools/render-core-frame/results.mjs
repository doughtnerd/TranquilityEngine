// The reference harness (task F6): the comparison run over a run's captures on disk. compare.mjs plans the pairs and
// judges each target; this reads the target files (babylon/lib.mjs's format), cuts a camera's part out of the core's
// shared targets, compares each pair, and writes a difference image for the first core-against-Babylon pair of each
// target. run.mjs calls it after the page loads; it can as well be run again over a run's report.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { decodeTargetFile } from "./babylon/lib.mjs";
import { comparePair, planComparisons, rowVerdict } from "./compare.mjs";
import { diffImage, encodePng } from "./png.mjs";
import { cropImage } from "./stations.mjs";

/**
 * The report's rows for `captures` (run.mjs's capture records; each target's `file` a path to its .mtgt), with
 * difference images written under `<out>/diff/` and named in each row's `diff` (relative to `out`). One row's images
 * are held at a time.
 */
export function compareCaptures(captures, out) {
  const rows = [];
  mkdirSync(join(out, "diff"), { recursive: true });
  for (const row of planComparisons(captures)) {
    const cache = new Map();
    const image = (ref) => {
      if (!cache.has(ref.file)) cache.set(ref.file, decodeTargetFile(readFileSync(ref.file)));
      const { header, image: full } = cache.get(ref.file);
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
    rows.push({ ...rowVerdict(row, results, [...new Set(errors)]), diff });
  }
  return rows;
}
