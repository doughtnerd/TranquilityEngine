// The proof's picture measure (architecture §10.2 of docs/design/0827-render-core/api-and-models.md), shared by both
// stations: check 2's seam (seam.mjs) and check 1's arms (lib.mjs). Pure: decoded images in, numbers out; the runner
// (run.mjs) reads the page's captures, saves them as PNGs and decodes them.
//
// THE MEASURE. Two captures of one view are compared by the mean absolute error in levels (of 255) over the colour
// channels and the share of pixels that differ by more than PICTURE_LEVELS in some channel. A view is captured three
// times in a row, time stopped: side A, side B, side A again. B against A is the change; A again against A is the renderer
// against itself (its temporal effects), the baseline the change is read against. The rule: the change's median over the
// loads no higher than the baseline's largest value over the loads (the baseline varies from load to load; owner, 2026-12-24),
// on both numbers. With one load that is the change no worse than the baseline.
import { median, round } from "./stats.mjs";

/** The picture rule's ceiling for Babylon against itself (architecture §10.2): 13 % of pixels over 8 levels. Shown beside the numbers; the rule compares with the measured baseline. */
export const PICTURE_REFERENCE_SHARE = 0.13;
/** Levels (of 255) a pixel must differ by, in some channel, to count in the share. */
export const PICTURE_LEVELS = 8;

const NOT_YET = "not measurable yet";

/**
 * Two decoded images (`{ width, height, channels, data }`, 8 bits a channel, the first three channels colour) as the
 * picture rule reads them: the mean absolute error in levels over the colour channels, and the share of pixels that differ
 * by more than PICTURE_LEVELS in some channel. Throws when the sizes differ.
 */
export function compareImages(a, b) {
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) throw new Error(`images of ${a.width}x${a.height}x${a.channels} and ${b.width}x${b.height}x${b.channels} can't be compared`);
  const pixels = a.width * a.height;
  const c = a.channels, colour = Math.min(3, c);
  let sum = 0, over = 0;
  for (let p = 0; p < pixels; p++) {
    let worst = 0;
    for (let k = 0; k < colour; k++) {
      const d = Math.abs(a.data[p * c + k] - b.data[p * c + k]);
      sum += d;
      if (d > worst) worst = d;
    }
    if (worst > PICTURE_LEVELS) over++;
  }
  return { mae: sum / (pixels * colour), share: over / pixels, pixels };
}

/** Whether an image is one flat colour (a blank canvas read after its image expired). */
export function isBlank(image) {
  const c = image.channels, n = image.width * image.height;
  for (let p = 1; p < n; p++) for (let k = 0; k < Math.min(3, c); k++) if (image.data[p * c + k] !== image.data[k]) return false;
  return true;
}

/** One view's picture numbers from its three decoded captures `{ off, on, off2 }` (each an image or null): `on` against `off`, and the baseline `off2` against `off`. */
export function pictureOf(images) {
  const missing = ["off", "on", "off2"].filter((k) => !images[k]);
  if (missing.length) return { ok: false, why: `no capture of ${missing.join(", ")}`, onVsOff: null, baseline: null };
  const blank = ["off", "on", "off2"].filter((k) => isBlank(images[k]));
  if (blank.length) return { ok: false, why: `the capture of ${blank.join(", ")} is blank`, onVsOff: null, baseline: null };
  const r = (c) => ({ mae: round(c.mae, 4), share: round(c.share, 5) });
  return { ok: true, why: null, onVsOff: r(compareImages(images.off, images.on)), baseline: r(compareImages(images.off, images.off2)) };
}

/** Whether a change `{ mae, share }` is no worse than its baseline on both numbers. */
export function withinBaseline(change, baseline) {
  return change.mae <= baseline.mae + 1e-9 && change.share <= baseline.share + 1e-9;
}

// --- Check 1: the arms' pictures ---------------------------------------------------------------------------------------

/** The captures' labels of check 1's view `i` as CoreStation.ts sends them: the TypeScript arm, the core's, the TypeScript arm again. */
export function coreCaptureLabels(i) {
  return { off: `v${i}-ts`, on: `v${i}-core`, off2: `v${i}-ts2` };
}

/** One view of check 1 in a run's `pictures`: `pictureOf`'s numbers with the sides named as check 1 names them. */
export function coreView(at, picture) {
  return { at, ok: picture.ok, why: picture.why, coreVsTs: picture.onVsOff, baseline: picture.baseline };
}

/**
 * Check 1's picture over the runs: per view (a path fraction), the median over the loads of `core` against `ts` and of `ts`
 * against itself, and a verdict per view and for the whole (PASS when every view is within its baseline). `perRun`: each
 * run's `pictures` (null when it took none). Null when no run took any. Not measurable when a view lost a capture, and
 * under arms other than `ab` (both sides then ran one path: the numbers are the renderer against itself).
 */
export function summarizeCorePictures(perRun, armsMode) {
  const taken = perRun.filter((p) => Array.isArray(p) && p.length);
  if (!taken.length) return null;
  const ats = [...new Set(taken.flatMap((p) => p.map((v) => v.at)))].sort((a, b) => a - b);
  const views = ats.map((at) => {
    const seen = taken.map((p) => p.find((v) => v.at === at)).filter(Boolean);
    const bad = seen.find((v) => !v.ok) ?? (seen.length < taken.length ? { why: "a run took no capture of this view" } : null);
    if (bad) return { at, loads: seen.length, coreVsTs: null, baseline: null, baselineMax: null, why: bad.why, verdict: NOT_YET };
    const m = (side, key) => round(median(seen.map((v) => v[side][key])), key === "share" ? 5 : 4);
    const top = (key) => round(Math.max(...seen.map((v) => v.baseline[key])), key === "share" ? 5 : 4);
    const coreVsTs = { mae: m("coreVsTs", "mae"), share: m("coreVsTs", "share") };
    const baseline = { mae: m("baseline", "mae"), share: m("baseline", "share") };
    const baselineMax = { mae: top("mae"), share: top("share") };
    // The change's median against the baseline's largest value over the loads (the baseline itself varies from load to load).
    const verdict = armsMode !== "ab" ? NOT_YET : withinBaseline(coreVsTs, baselineMax) ? "PASS" : "FAIL";
    return { at, loads: seen.length, coreVsTs, baseline, baselineMax, why: armsMode !== "ab" ? `arms ${armsMode}: both sides ran one path` : null, verdict };
  });
  const verdict = views.some((v) => v.verdict === NOT_YET) ? NOT_YET : views.every((v) => v.verdict === "PASS") ? "PASS" : "FAIL";
  return { views, verdict };
}

/** Check 1's picture as terminal lines (none when the result has no picture). */
export function corePictureLines(picture) {
  if (!picture) return [];
  const pct = (s) => `${(s * 100).toFixed(2)} %`;
  const lines = [`  ${picture.verdict.toUpperCase().padEnd(18)} the same picture (core against ts, median over the loads, no higher than the baseline's largest over the loads: ts against itself; MAE and share over ${PICTURE_LEVELS} levels; §10.2's reference ceiling ${PICTURE_REFERENCE_SHARE * 100} %)`];
  for (const v of picture.views) {
    const at = `path ${v.at.toFixed(3)}`;
    if (!v.coreVsTs) lines.push(`    ${at}: ${v.why}`);
    else lines.push(`    ${at}: core vs ts MAE ${v.coreVsTs.mae.toFixed(3)}, ${pct(v.coreVsTs.share)}; ts vs ts median MAE ${v.baseline.mae.toFixed(3)}, ${pct(v.baseline.share)}, largest MAE ${v.baselineMax.mae.toFixed(3)}, ${pct(v.baselineMax.share)} (the verdict used the largest): ${v.verdict}${v.why ? ` (${v.why})` : ""} (${v.loads} load(s))`);
  }
  return lines;
}
