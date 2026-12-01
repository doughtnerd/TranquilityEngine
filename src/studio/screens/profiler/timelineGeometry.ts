// The Profiler timeline's drawing maths (ADR 0348): a line track's SVG path in a fixed box (`BOX_W` x `BOX_H`, stretched
// to the track by the view) over a span of the capture (the whole of it, or the zoomed view, ADR 0661), reduced to at
// most one min/max pair per bucket through the editor profiler's `downsampleMinMax`, so a ten-minute capture costs as
// much to draw as a ten-second one; a step path for a parameter
// (held until its next change); and where a time sits as a share of the capture. Pure.
import { downsampleMinMax } from "../../../plugins/audio/editor/mix/timelineModel";
import { clock } from "../../../engine/core/timeText";
import { firstAtOrAfter } from "../../../engine/core/sortedSearch";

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

/** The seconds a path is drawn over: the whole capture (`0..duration`) or a zoomed view of it (ADR 0661). */
export interface PathSpan {
  readonly start: number;
  readonly end: number;
}

/** The whole capture as a span. */
export const wholeCapture = (duration: number): PathSpan => ({ start: 0, end: duration });

/** The x of time `t` in the box for `span` (outside 0..BOX_W for a time outside the span). */
const xOf = (t: number, span: PathSpan): number => ((t - span.start) / (span.end - span.start)) * BOX_W;

/** One past the last sample a path over `span` draws: its window is half-open, so it ends a hair past the span. */
const pastEnd = (line: LineInput, span: PathSpan): number => firstAtOrAfter(line.times, span.end * (1 + 1e-9) + 1e-9);

/**
 * The line's path over `span` (the whole capture, or the zoomed view: reduced again for it, so a view far into a long
 * capture shows its own detail, not one bucket of the whole stretched across it) on the scale [min, max]; "" with no
 * samples. The last sample before the span and the first after it are joined on past the box's edges, so a line runs
 * on across a view that falls between two of its samples.
 */
export function linePath(line: LineInput, span: PathSpan, min: number, max: number, buckets = LINE_BUCKETS): string {
  const n = line.times.length;
  if (!(span.end > span.start) || n === 0) return "";
  const end = span.end * (1 + 1e-9) + 1e-9;
  const b = downsampleMinMax(line.times, line.values, { start: span.start, end, followLive: false }, buckets);
  const parts: string[] = [];
  const point = (i: number) => `${fmt(xOf(line.times[i]!, span))} ${fmt(yOf(line.values[i]!, min, max))}`;
  const before = firstAtOrAfter(line.times, span.start) - 1;
  if (before >= 0) parts.push(`M${point(before)}`);
  for (let i = 0; i < buckets; i++) {
    if (!b.filled[i]) continue; // a bucket with no sample: the line runs on to the next one
    const x = fmt(((i + 0.5) / buckets) * BOX_W);
    const lo = yOf(b.min[i]!, min, max);
    const hi = yOf(b.max[i]!, min, max);
    parts.push(`${parts.length > 0 ? "L" : "M"}${x} ${fmt(hi)}`);
    if (lo !== hi) parts.push(`L${x} ${fmt(lo)}`);
  }
  const after = pastEnd(line, span);
  if (after < n && parts.length > 0) parts.push(`L${point(after)}`);
  return parts.length > 1 ? parts.join(" ") : parts.length === 1 && before < 0 ? parts[0]! : "";
}

/**
 * A held value's path over `span` (the whole capture or the zoomed view, ADR 0661): flat from each change to the next,
 * and to the span's end after the last; a view starting after a change starts on the value in force there. Past two
 * changes a bucket on average within the span (a parameter set every frame of a long capture: hundreds of thousands),
 * each bucket with changes is drawn as one upright stroke over the values it held, ending at its last, so the path
 * stays as small as a line's.
 */
export function stepPath(line: LineInput, span: PathSpan, min: number, max: number, buckets = LINE_BUCKETS): string {
  if (!(span.end > span.start) || line.times.length === 0) return "";
  // The changes inside the span, after the value in force at its start (when a change came before it).
  const from = firstAtOrAfter(line.times, span.start);
  const to = pastEnd(line, span);
  const held = from > 0 ? line.values[from - 1]! : null;
  if (held === null && from >= to) return "";
  if (to - from > 2 * buckets) return bucketedStepPath(line, from, to, held, span, min, max, buckets);
  const xAt = (t: number) => fmt(clamp01(xOf(t, span) / BOX_W) * BOX_W);
  const parts: string[] = [];
  if (held !== null) {
    const y = fmt(yOf(held, min, max));
    parts.push(`M0 ${y}`, `L${from < to ? xAt(line.times[from]!) : BOX_W} ${y}`);
  }
  for (let i = from; i < to; i++) {
    const y = fmt(yOf(line.values[i]!, min, max));
    parts.push(`${parts.length === 0 ? "M" : "L"}${xAt(line.times[i]!)} ${y}`, `L${i + 1 < to ? xAt(line.times[i + 1]!) : BOX_W} ${y}`);
  }
  return parts.join(" ");
}

function bucketedStepPath(line: LineInput, from: number, to: number, held: number | null, span: PathSpan, min: number, max: number, buckets: number): string {
  const bucketOf = (t: number) => Math.min(buckets - 1, Math.floor(clamp01(xOf(t, span) / BOX_W) * buckets));
  const parts: string[] = [];
  if (held !== null) parts.push(`M0 ${fmt(yOf(held, min, max))}`);
  let i = from;
  let last = held ?? NaN;
  while (i < to) {
    const b = bucketOf(line.times[i]!);
    const x = fmt((b / buckets) * BOX_W);
    let lo = line.values[i]!, hi = lo, end = lo;
    const first = lo;
    for (i++; i < to && bucketOf(line.times[i]!) === b; i++) {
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
