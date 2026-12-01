// The Profiler timeline's drawing maths (ADR 0348): a line track's SVG path in a fixed box (`BOX_W` x `BOX_H`, stretched
// to the track by the view), reduced to at most one min/max pair per bucket through the editor profiler's
// `downsampleMinMax`, so a ten-minute capture costs as much to draw as a ten-second one; a step path for a parameter
// (held until its next change); and where a time sits as a share of the capture. Pure.
import { downsampleMinMax } from "../../../plugins/audio/editor/mix/timelineModel";
import { clock } from "../../../engine/core/timeText";

export const BOX_W = 1000;
export const BOX_H = 100;
/** Buckets a line is reduced to (two points each at most). */
export const LINE_BUCKETS = 500;

export interface LineInput {
  readonly times: ArrayLike<number>;
  readonly values: ArrayLike<number>;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const fmt = (v: number) => (Math.round(v * 10) / 10).toString();

/** A time as a percentage of the capture (0..100), for absolutely placed elements. */
export const pct = (t: number, duration: number): number => (duration > 0 ? clamp01(t / duration) * 100 : 0);

/** The y of `v` on a scale from `min` (bottom) to `max` (top), in the box. */
export const yOf = (v: number, min: number, max: number): number => BOX_H - clamp01((v - min) / (max - min || 1)) * BOX_H;

/** The line's path over the whole capture (`duration` seconds) on the scale [min, max]; "" with no samples. */
export function linePath(line: LineInput, duration: number, min: number, max: number, buckets = LINE_BUCKETS): string {
  if (!(duration > 0) || line.times.length === 0) return "";
  // The window is half-open, so it ends a hair past the capture: the sample at its very end is drawn too.
  const b = downsampleMinMax(line.times, line.values, { start: 0, end: duration * (1 + 1e-9) + 1e-9, followLive: false }, buckets);
  const parts: string[] = [];
  let pen = false;
  for (let i = 0; i < buckets; i++) {
    if (!b.filled[i]) continue; // a bucket with no sample: the line runs on to the next one
    const x = fmt(((i + 0.5) / buckets) * BOX_W);
    const lo = yOf(b.min[i]!, min, max);
    const hi = yOf(b.max[i]!, min, max);
    parts.push(`${pen ? "L" : "M"}${x} ${fmt(hi)}`);
    if (lo !== hi) parts.push(`L${x} ${fmt(lo)}`);
    pen = true;
  }
  return parts.join(" ");
}

/**
 * A held value's path: flat from each change to the next, and to the capture's end after the last. Past two changes a
 * bucket on average (a parameter set every frame of a long capture: hundreds of thousands), each bucket with changes is
 * drawn as one upright stroke over the values it held, ending at its last, so the path stays as small as a line's.
 */
export function stepPath(line: LineInput, duration: number, min: number, max: number, buckets = LINE_BUCKETS): string {
  const n = line.times.length;
  if (!(duration > 0) || n === 0) return "";
  if (n > 2 * buckets) return bucketedStepPath(line, duration, min, max, buckets);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = fmt(clamp01(line.times[i]! / duration) * BOX_W);
    const x1 = fmt(i + 1 < n ? clamp01(line.times[i + 1]! / duration) * BOX_W : BOX_W);
    const y = fmt(yOf(line.values[i]!, min, max));
    parts.push(`${i === 0 ? "M" : "L"}${x0} ${y}`, `L${x1} ${y}`);
  }
  return parts.join(" ");
}

function bucketedStepPath(line: LineInput, duration: number, min: number, max: number, buckets: number): string {
  const n = line.times.length;
  const parts: string[] = [];
  let i = 0;
  let last = NaN;
  while (i < n) {
    const b = Math.min(buckets - 1, Math.floor(clamp01(line.times[i]! / duration) * buckets));
    const x = fmt((b / buckets) * BOX_W);
    let lo = line.values[i]!, hi = lo, end = lo;
    const first = lo;
    for (i++; i < n && Math.min(buckets - 1, Math.floor(clamp01(line.times[i]! / duration) * buckets)) === b; i++) {
      const v = line.values[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      end = v;
    }
    // Through both extremes, ending on the last value (so it is reached last, not crossed twice).
    const seq = end === lo ? [first, hi, lo] : end === hi ? [first, lo, hi] : [first, lo, hi, end];
    const ys = seq.map((v) => fmt(yOf(v, min, max)));
    if (parts.length === 0) parts.push(`M${x} ${ys[0]}`);
    else parts.push(`L${x} ${fmt(yOf(last, min, max))}`, `L${x} ${ys[0]}`);
    for (let k = 1; k < ys.length; k++) if (ys[k] !== ys[k - 1]) parts.push(`L${x} ${ys[k]}`);
    last = end;
  }
  parts.push(`L${BOX_W} ${fmt(yOf(last, min, max))}`);
  return parts.join(" ");
}

/** The largest finite value, or -Infinity for none (a loop: a long capture's series is too long to spread into `Math.max`). */
export function maxOf(values: ArrayLike<number>): number {
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i]!) && values[i]! > max) max = values[i]!;
  return max;
}

/** The smallest and largest finite value (for a parameter's own scale), padded so a flat line sits mid-track. */
export function extent(values: ArrayLike<number>): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === Infinity) return { min: 0, max: 1 };
  if (min === max) return { min: min - 1, max: max + 1 };
  return { min, max };
}

/** The value in force at `t` (the last sample at or before it), or null before the first. */
export function valueAt(line: LineInput, t: number): number | null {
  let lo = 0;
  let hi = line.times.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (line.times[mid]! <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? null : line.values[found]!;
}

/** `m:ss.s` for a ruler or a message ("1:02.5", "0:04.0"; ADR 0487). */
export const clockText = (t: number): string => clock(t, { decimals: 1 });
