// The heard clock's readings the core backend answers through `AudioClock` (ADR 0158, 0166 §1.3, G-1; ADR 0508 split them
// out of `coreBackend.ts`): each is a function of the clock map (`clock.ts`) and, for `Audio.latency`, the host's latency
// read-back.
import type { AudioLatency } from "../../../../engine/audio/musicTypes";
import type { AudioFrameMap } from "../backend";
import { ClockMap } from "./clock";
import type { HostClock } from "./hostClock";
import { limiterLatencyFrames } from "./limiterLatency";

/** The clock map at the context's rate, allowing for the core's limiter look-ahead (`limiterLookaheadMs`; absent: 1.5 ms). */
export function createClockMap(hostClock: HostClock, sampleRate: number, limiterLookaheadMs: number | undefined): ClockMap {
  return new ClockMap(hostClock, sampleRate, limiterLatencyFrames(sampleRate, limiterLookaheadMs));
}

/**
 * A3.4c, architecture §3.7: the clock map takes a new context's rate and the limiter latency at it, and keeps `Audio.time`
 * continuous from the old clock's newest estimate.
 */
export function rebaseClockMap(clock: ClockMap, sampleRate: number, limiterLookaheadMs: number | undefined): void {
  clock.rebase(sampleRate, limiterLatencyFrames(sampleRate, limiterLookaheadMs), clock.carryPoint());
}

/**
 * ADR 0158: the earliest `Audio.time` a play with `at` lands on exactly: the time of frame *F*_now + L (a stamp the
 * writer keeps, `lookahead.ts`). Before the clock has an estimate, `time` (such a play goes asap).
 */
export function clockHorizon(clock: ClockMap, time: number): number {
  const now = clock.framesNow();
  if (!(now > 0)) return time;
  return Math.ceil(now + clock.lookaheadFrames()) / clock.sampleRate + clock.timeOffset;
}

/**
 * §1.3 `Audio.timeAt` (R18: the raw map, calibration never applied): the heard time of the `performance.now()` instant
 * `performanceTime` (ms) by the clock map's offset filter. `time` while the clock has no output-timestamp estimate (the
 * fallback, or a rebuild's carry).
 */
export function clockTimeAt(clock: ClockMap, performanceTime: number, time: number): number {
  if (!clock.anchored || clock.carryPending || !Number.isFinite(performanceTime)) return time;
  const sr = clock.sampleRate;
  return Math.max(0, ((performanceTime * sr) / 1000 + clock.offsetFrames - clock.outputLatencyFrames) / sr) + clock.timeOffset;
}

/**
 * §1.3 `Audio.latency`, seconds: the context's base and output latency (`ctx`, Rh1's read-back; 0 without it), the core's
 * limiter look-ahead, their total, and `reliable` (0 < output < 0.5, S13, and the host's own rule).
 */
export function clockLatency(clock: ClockMap, ctx: { readonly base: number; readonly output: number; readonly reliable?: boolean } | undefined): AudioLatency {
  const base = ctx && Number.isFinite(ctx.base) ? Math.max(0, ctx.base) : 0;
  const output = ctx && Number.isFinite(ctx.output) ? Math.max(0, ctx.output) : 0;
  const limiter = clock.outputLatencyFrames / clock.sampleRate;
  return { base, output, limiter, total: base + output + limiter, reliable: output > 0 && output < 0.5 && ctx?.reliable !== false };
}

/** ADR 0166 (G-1): the clock map's rate, time offset and carry, for the music planner's frame arithmetic. */
export function clockFrameMap(clock: ClockMap): AudioFrameMap {
  return { sampleRate: clock.sampleRate, timeOffset: clock.timeOffset, carryPending: clock.carryPending };
}
