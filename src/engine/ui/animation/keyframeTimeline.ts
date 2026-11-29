/**
 * The timing model of UI transitions and keyframe animations (ADR 0422 wave 4, 0432; split out of the animator by ADR
 * 0527): given a run's timing (duration, delay, iteration count, direction, timing function) and a track's keyframes,
 * where a local time falls (its iteration, its segment between two keyframes, forwards or backwards) and the value it
 * shows there. Pure: the animator keeps the clock, the tween backend eases the segments it runs, and segments entered
 * part-way are evaluated here from the same curves.
 */
import { evalCurve } from "../../core/curve";
import type { UIAnimationSpec, UITimingFunction } from "../document/animationValues";
import { animatedPair, type AnimatedKind } from "./animatedValues";
import { cachedTimingCurve } from "./timingCurves";

/** A keyframe of a track: its offset (0–1), its value as the field stores it, and how it eases to the next. */
export interface TimelineStop {
  readonly offset: number;
  readonly value: unknown;
  readonly timing: UITimingFunction;
}

/** One field's keyframes (the first at 0, the last at 1). */
export interface TimelineTrack {
  readonly field: string;
  readonly kind: AnimatedKind;
  readonly stops: readonly TimelineStop[];
}

/** A run's timing: a transition is one iteration of two keyframes, `normal`. */
export interface RunTiming {
  readonly duration: number;
  readonly delay: number;
  readonly iterations: number;
  readonly direction: UIAnimationSpec["direction"];
  readonly timing: UITimingFunction;
}

/** A segment of a track at a local time: where it starts and ends, what it eases between and how. */
export interface Segment {
  /** Iteration × stops + the index of its first keyframe: a new id is a new segment. */
  readonly id: number;
  readonly start: number;
  readonly end: number;
  /** Its end was cut short by the run's end (a fractional iteration count). */
  readonly clipped: boolean;
  readonly from: unknown;
  readonly to: unknown;
  readonly timing: UITimingFunction;
  readonly reversed: boolean;
}

const isBackward = (direction: RunTiming["direction"], iteration: number) =>
  direction === "reverse" || (direction === "alternate" && iteration % 2 === 1) || (direction === "alternate-reverse" && iteration % 2 === 0);

/** When a run's active phase ends, in its local time (after its delay). */
export const endOf = (run: RunTiming) => (run.duration > 0 ? run.iterations * run.duration : 0);

/** The index of the segment holding keyframe position `q` (forward: [o_i, o_i+1); backward: (o_i, o_i+1]). */
function segmentIndex(stops: readonly TimelineStop[], q: number, backward: boolean): number {
  const last = stops.length - 2;
  if (!backward) {
    let i = 0;
    while (i < last && stops[i + 1].offset <= q) i++;
    return i;
  }
  let i = 0;
  while (i < last && stops[i + 1].offset < q) i++;
  return i;
}

/** The iteration and progress through it (0–1) at local time `t` (0 ≤ t ≤ the end). */
function iterationAt(run: RunTiming, t: number): { k: number; p: number } {
  const n = run.iterations;
  if (run.duration <= 0) {
    if (n <= 0) return { k: 0, p: 0 };
    const k = Math.ceil(n) - 1;
    return { k, p: n - k };
  }
  let k = Math.floor(t / run.duration);
  if (k >= n) k = Math.ceil(n) - 1; // exactly at the end of a whole iteration count
  if (k < 0) k = 0;
  return { k, p: Math.min(1, t / run.duration - k) };
}

/** The segment of `track` at local time `t` of `run`'s active phase. */
export function segmentAt(run: RunTiming, track: TimelineTrack, t: number): Segment {
  const { k, p } = iterationAt(run, t);
  const backward = isBackward(run.direction, k);
  const stops = track.stops;
  const i = segmentIndex(stops, backward ? 1 - p : p, backward);
  const a = stops[i], b = stops[i + 1];
  const D = run.duration;
  const start = backward ? (k + 1 - b.offset) * D : (k + a.offset) * D;
  const fullEnd = backward ? (k + 1 - a.offset) * D : (k + b.offset) * D;
  const end = Math.min(fullEnd, endOf(run));
  return {
    id: k * stops.length + i,
    start,
    end,
    clipped: end < fullEnd,
    from: backward ? b.value : a.value,
    to: backward ? a.value : b.value,
    timing: a.timing,
    reversed: backward,
  };
}

/** A track's value at iteration `k`, progress `p` (exact at keyframes). */
function valueAt(run: RunTiming, track: TimelineTrack, k: number, p: number, others: (field: string) => unknown): unknown {
  const backward = isBackward(run.direction, k);
  const q = backward ? 1 - p : p;
  const stops = track.stops;
  const i = segmentIndex(stops, q, false);
  const a = stops[i], b = stops[i + 1];
  const span = b.offset - a.offset;
  if (span <= 0) return q >= b.offset ? b.value : a.value;
  const u = Math.min(1, Math.max(0, (q - a.offset) / span));
  const curve = cachedTimingCurve(a.timing, false);
  const e = curve ? evalCurve(curve, u) : u;
  if (track.kind !== "discrete") {
    if (e === 0) return a.value;
    if (e === 1) return b.value;
  }
  const pair = animatedPair(track.field, track.kind, a.value, b.value, others);
  const f = pair.from.map((x, j) => x * (1 - e) + pair.to[j] * e);
  return pair.decode(f, 0);
}

/**
 * The value a track shows at local time `t` of its active phase (clamped to its end). `others` reads the element's
 * other fields, for a side or corner that takes its all-sides value.
 */
export function valueAtTime(run: RunTiming, track: TimelineTrack, t: number, others: (field: string) => unknown): unknown {
  const { k, p } = iterationAt(run, Math.min(t, endOf(run)));
  return valueAt(run, track, k, p, others);
}

/** What a track shows before its run starts (fill backwards): its first keyframe in the first iteration's direction. */
export function startValue(run: RunTiming, track: TimelineTrack): unknown {
  return isBackward(run.direction, 0) ? track.stops[track.stops.length - 1].value : track.stops[0].value;
}

/**
 * ADR 0432: a transition's eased progress at `time` (seconds since it started, its delay included): its timing
 * function's output, 0 in its delay. Reversing shortening scales a reversed transition by it.
 */
export function easedProgress(run: RunTiming, time: number): number {
  const local = time - run.delay;
  if (local <= 0) return 0;
  const p = run.duration > 0 ? Math.min(1, local / run.duration) : 1;
  const curve = cachedTimingCurve(run.timing, false);
  return curve ? evalCurve(curve, p) : p;
}
