// The worker proof's statistics (README.md, "What is reported"): one implementation, used by the page for the summary
// it shows and by the runner (Node) for the tables it prints.

/** The differences of consecutive values. */
export function intervals(times) {
  const out = [];
  for (let i = 1; i < times.length; i++) out.push(times[i] - times[i - 1]);
  return out;
}

/** The value at quantile `q` of `sorted` (ascending), by nearest rank: the smallest value with at least q of the samples at or below it. */
export function quantile(sorted, q) {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/**
 * What the proof reports of a set of frame intervals (ms): how many, the frame rate over their whole time, p50, p99,
 * p99.9, the longest, and the share of the time that was spent in intervals longer than twice the median.
 */
export function summarize(values) {
  const sorted = Float64Array.from(values.filter((value) => Number.isFinite(value))).sort();
  const n = sorted.length;
  if (n === 0) return { n: 0, fps: NaN, p50: NaN, p99: NaN, p999: NaN, max: NaN, overTwiceMedianShare: NaN };
  const p50 = quantile(sorted, 0.5);
  let total = 0;
  let over = 0;
  for (const value of sorted) {
    total += value;
    if (value > 2 * p50) over += value;
  }
  return { n, fps: total > 0 ? (n * 1000) / total : NaN, p50, p99: quantile(sorted, 0.99), p999: quantile(sorted, 0.999), max: sorted[n - 1], overTwiceMedianShare: total > 0 ? over / total : 0 };
}

/** The median of the finite values, NaN for none. */
export function median(values) {
  const sorted = Float64Array.from(values.filter((value) => Number.isFinite(value))).sort();
  if (sorted.length === 0) return NaN;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** `value` rounded to microseconds, so a result file holds what the clock can say and no more. */
export const round3 = (value) => (Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null);

/**
 * The frame intervals of the blocks of one mode in a result (`result.blocks`), never across a block's edge: `which` is
 * "tick" (the animation frame each frame was drawn in), "start" (when its call began) or "done" (when the GPU
 * finished it).
 */
export function blockIntervals(result, mode, which) {
  const out = [];
  for (const block of result.blocks ?? []) {
    if (block.mode !== mode) continue;
    const times = block[which].slice(block.measuredFrom).filter((value) => value !== null);
    out.push(...intervals(times));
  }
  return out;
}
