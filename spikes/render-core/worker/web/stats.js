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
 *
 * With `refreshMs`, also `wellOverTwiceMedianShare`: the same share with the line half a refresh period higher. A
 * frame's interval is a whole number of refresh periods, so when the median is one period, an interval of two periods
 * sits exactly on "twice the median" and a few microseconds of jitter decide which side it falls; the second share
 * does not have that edge.
 */
export function summarize(values, refreshMs = NaN) {
  const sorted = Float64Array.from(values.filter((value) => Number.isFinite(value))).sort();
  const n = sorted.length;
  if (n === 0) return { n: 0, fps: NaN, p50: NaN, p99: NaN, p999: NaN, max: NaN, overTwiceMedianShare: NaN, wellOverTwiceMedianShare: NaN };
  const p50 = quantile(sorted, 0.5);
  let total = 0;
  let over = 0;
  let wellOver = 0;
  for (const value of sorted) {
    total += value;
    if (value > 2 * p50) over += value;
    if (value > 2 * p50 + refreshMs / 2) wellOver += value;
  }
  const share = (time) => (total > 0 ? time / total : 0);
  return { n, fps: total > 0 ? (n * 1000) / total : NaN, p50, p99: quantile(sorted, 0.99), p999: quantile(sorted, 0.999), max: sorted[n - 1], overTwiceMedianShare: share(over), wellOverTwiceMedianShare: Number.isFinite(refreshMs) ? share(wellOver) : NaN };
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
