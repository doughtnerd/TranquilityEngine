// Pure statistics over timing samples (milliseconds). No DOM, no WebGPU: unit-tested in stats.test.ts.

export interface Summary {
  n: number;
  median: number;
  p95: number;
  min: number;
  max: number;
  mean: number;
  /** Sample standard deviation (n − 1); 0 for a single sample. */
  stdev: number;
}

/** The q-quantile (0..1) of an ascending array, interpolated linearly between ranks (type 7, numpy's default). */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = Math.min(Math.max(q, 0), 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Summary of the finite samples, or null when there are none. */
export function summarize(samples: readonly number[]): Summary | null {
  const xs = samples.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const n = xs.length;
  if (n === 0) return null;
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const variance = n > 1 ? xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) : 0;
  return { n, median: quantile(xs, 0.5), p95: quantile(xs, 0.95), min: xs[0], max: xs[n - 1], mean, stdev: Math.sqrt(variance) };
}

/** Rounds to a number of significant digits (keeps small GPU times readable in JSON). */
export function sig(x: number, digits = 4): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const scale = 10 ** (digits - 1 - Math.floor(Math.log10(Math.abs(x))));
  return Math.round(x * scale) / scale;
}

/** A summary with every field rounded to `digits` significant digits. */
export function roundSummary(s: Summary | null, digits = 4): Summary | null {
  if (!s) return null;
  return { n: s.n, median: sig(s.median, digits), p95: sig(s.p95, digits), min: sig(s.min, digits), max: sig(s.max, digits), mean: sig(s.mean, digits), stdev: sig(s.stdev, digits) };
}
