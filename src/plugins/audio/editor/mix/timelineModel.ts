/**
 * The profiler timeline's pure model (ADR 0171 section 7): the viewport a line is read through, min/max downsampling
 * into pixel buckets (the Audio Studio's Profiler draws its lines through it, `studio/screens/profiler/timelineGeometry.ts`),
 * and a track's row. No DOM, no canvas. (The viewport's zoom, pan and follow-live, the min/max pyramid, the tick pass and
 * the track list served only the editor's canvas timeline, which was never mounted; they went with it, ADR 0624.)
 */
import { firstAtOrAfter } from "../../../../engine/core/sortedSearch";

/** A view onto capture time, in seconds. `followLive` pins `end` to the capture's duration as it grows. */
export interface Viewport {
  readonly start: number;
  readonly end: number;
  readonly followLive: boolean;
}

/** Min/max per pixel bucket; `filled[i]` is 0 where no sample falls in bucket i. Reuses `out` when its length matches. */
export interface Buckets {
  readonly min: Float32Array;
  readonly max: Float32Array;
  readonly filled: Uint8Array;
}

function bucketOf(t: number, start: number, span: number, buckets: number): number {
  const b = Math.floor(((t - start) / span) * buckets);
  return b < 0 ? 0 : b >= buckets ? buckets - 1 : b;
}

/**
 * `times` ascending (seconds), `values` the same length; samples in [v.start, v.end) go to
 * floor((t - start) / span x buckets). Binary search to the window; O(window) after.
 */
export function downsampleMinMax(
  times: ArrayLike<number>,
  values: ArrayLike<number>,
  v: Viewport,
  buckets: number,
  out?: Buckets,
): Buckets {
  const n = Math.max(0, Math.floor(buckets));
  const res: Buckets =
    out && out.min.length === n && out.max.length === n && out.filled.length === n
      ? out
      : { min: new Float32Array(n), max: new Float32Array(n), filled: new Uint8Array(n) };
  res.min.fill(0);
  res.max.fill(0);
  res.filled.fill(0);
  const span = v.end - v.start;
  if (n === 0 || !(span > 0)) return res;
  const count = Math.min(times.length, values.length);
  for (let i = firstAtOrAfter(times, v.start); i < count; i++) {
    const t = times[i]!;
    if (t >= v.end) break;
    const b = bucketOf(t, v.start, span, n);
    const x = values[i]!;
    if (res.filled[b] === 0) {
      res.min[b] = x;
      res.max[b] = x;
      res.filled[b] = 1;
    } else {
      if (x < res.min[b]!) res.min[b] = x;
      if (x > res.max[b]!) res.max[b] = x;
    }
  }
  return res;
}

/** A profiler track's row: its id, label, kind, height and visibility. */
export interface Track {
  readonly id: string;
  readonly label: string;
  readonly kind: "line" | "ticks" | "lanes";
  readonly height: number;
  readonly visible: boolean;
}
