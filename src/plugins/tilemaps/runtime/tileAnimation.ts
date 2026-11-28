// Which frame a tile animation shows at a time (ADR 0437, ADR 0477): the one rule the renderer draws by and the tileset
// editor's preview plays by. A frame lasts from the end of the one before it up to, not including, its own end; ends are
// the running sum of the durations, so a time on a boundary shows the next frame whatever float noise the durations
// carry. Times loop and may be negative.
import type { TileAnimation } from "./tileset";

/** An animation's timing: each frame's end within one loop (seconds, non-decreasing; the last is `total`) and the loop's length. */
export interface TileAnimationTiming {
  readonly ends: readonly number[];
  readonly total: number;
}

/**
 * The timing of `animation`'s frames, or null when it has none or they add up to no time. A duration that isn't a
 * positive number (the tileset parser drops those, the editor refuses them) counts as 0: its frame keeps its index but
 * never shows.
 */
export function tileAnimationTiming(animation: Pick<TileAnimation, "frames"> | null | undefined): TileAnimationTiming | null {
  const frames = animation?.frames ?? [];
  const ends: number[] = [];
  let total = 0;
  for (const f of frames) {
    total += f.duration > 0 ? f.duration : 0;
    ends.push(total);
  }
  return ends.length && total > 0 && Number.isFinite(total) ? { ends, total } : null;
}

/**
 * Where `t` (any real number) falls within one loop, in [0, total). `%` is exact, so a time on a frame's end stays on it;
 * only a negative time adds a loop (and lands on 0 if that rounds up to `total`).
 */
export function tileLoopTime(timing: TileAnimationTiming, t: number): number {
  const p = t % timing.total;
  if (!(p < 0)) return p; // NaN too: a time that isn't finite shows the last frame
  const q = p + timing.total;
  return q < timing.total ? q : 0;
}

/** The frame showing at time `t` (any real number; it loops). A time that isn't finite shows the last frame. */
export function tileFrameAt(timing: TileAnimationTiming, t: number): number {
  const p = tileLoopTime(timing, t);
  const ends = timing.ends;
  for (let i = 0; i < ends.length; i++) if (p < ends[i]!) return i;
  return ends.length - 1;
}

/** How long after time `t` the frame next changes (seconds, > 0). */
export function tileFrameRemaining(timing: TileAnimationTiming, t: number): number {
  return timing.ends[tileFrameAt(timing, t)]! - tileLoopTime(timing, t);
}
