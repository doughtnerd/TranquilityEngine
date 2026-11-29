// ADR 0158 §4, ADR 0342, ADR 0362; ADR 0525: a voice's loop regions and loop programs, as plain maths: the region-aware
// playhead wrap, a program as a stream voice plays it, and the conversion of a region or program from seconds into the
// clip frames SET_LOOP and LOOPS carry (mirrored for a voice read backwards). The automation mirror (`coreAutomation.ts`)
// keeps the loops and sends them; the stream manager, the replay and the voice ops read the wrap. No state here.
import type { FadeShape } from "../../../../engine/audio/playlist/types";
import type { VoiceLoop } from "../automation";
import {
  FADE_SHAPE_EQUAL_POWER,
  FADE_SHAPE_EXP1,
  FADE_SHAPE_EXP2,
  FADE_SHAPE_EXP3,
  FADE_SHAPE_INV_S_CURVE,
  FADE_SHAPE_LINEAR,
  FADE_SHAPE_LOG1,
  FADE_SHAPE_LOG2,
  FADE_SHAPE_LOG3,
  FADE_SHAPE_S_CURVE,
  LOOP_ACTIVE_SHIFT,
  LOOP_BELOW,
  LOOP_EXIT_SHAPE_SHIFT,
  LOOP_EXIT_SHIFT,
  LOOP_REENTER,
  LOOP_SEAM_SHAPE_SHIFT,
  PARAM_GLOBAL,
  type LoopsLoops,
} from "../wire.generated";
import { warnOnce } from "./handle";

/** A loop region in seconds (`end` 0 = the clip's end); `looping` false is a release. */
export interface LoopRecord {
  readonly start: number;
  readonly end: number;
  readonly looping: boolean;
  /**
   * ADR 0342 (loops on stream voices): a stream voice's loop program beyond the region, seconds. `crossfade` the seam's
   * crossfade (0 none) in `shape` (`FADE_SHAPE_*`, equal power by default), `count` the passes in all (0 endless; then
   * the stream plays on), `held` whether a key-off (`looping: false`) ends it, `then` the program's later loops in
   * order, each looped once the stream reaches it. Absent: an endless region with no crossfade (ADR 0158 §4).
   */
  readonly crossfade?: number;
  readonly shape?: number;
  readonly count?: number;
  readonly held?: boolean;
  readonly then?: readonly StreamLoopPart[];
}

/** @internal ADR 0342: one later loop of a stream voice's program (`LoopRecord.then`), seconds. */
export interface StreamLoopPart {
  readonly start: number;
  readonly end: number;
  readonly crossfade: number;
  readonly shape: number;
  readonly count: number;
  readonly held: boolean;
}

/**
 * The region-aware wrap (C6, for E4.4: seek, `reopenStreams`, `PlayheadTracker`): where an unwrapped playhead `pos`
 * (frames from the start, never wrapped) is in a clip of `length` frames looping `loopStart..loopEnd` (`loopEnd` 0 or
 * past the clip = its end; an empty region loops the whole clip, as the core does). Before `loopEnd` it is `pos`.
 */
export function wrapPosition(pos: number, loopStart: number, loopEnd: number, length: number): number {
  if (!(length > 0) || !(pos >= 0)) return pos > 0 ? pos : 0;
  let start = loopStart;
  let end = loopEnd > 0 && loopEnd < length ? loopEnd : length;
  if (!(start >= 0 && start < end)) {
    start = 0;
    end = length;
  }
  if (pos < end) return pos;
  return start + ((pos - start) % (end - start));
}

/** ADR 0350 (ABI 4.9): a fade shape's LOOPS `shapes` nibble (absent: equal power, the core's default). */
const LOOP_SHAPES: Readonly<Record<FadeShape, number>> = {
  equalPower: FADE_SHAPE_EQUAL_POWER, linear: FADE_SHAPE_LINEAR, sCurve: FADE_SHAPE_S_CURVE, invSCurve: FADE_SHAPE_INV_S_CURVE,
  log1: FADE_SHAPE_LOG1, log2: FADE_SHAPE_LOG2, log3: FADE_SHAPE_LOG3, exp1: FADE_SHAPE_EXP1, exp2: FADE_SHAPE_EXP2, exp3: FADE_SHAPE_EXP3,
};
/**
 * @internal ADR 0342: a voice loop program as a stream voice plays it (`LoopRecord` with `then`): its regions (hold points
 * and empty regions left out) forward, in order of start. A stream is read forward by the decoder worker, so ping-pong
 * and backward loops play forward (warned once); a parameter activation reads as always (the worker can't follow a
 * parameter; FMOD and Wwise streams loop forward between points too). Null without a region.
 */
export function streamLoopRecord(loops: readonly VoiceLoop[]): LoopRecord | null {
  const parts = loops.filter((l) => l.end > l.start).slice().sort((a, b) => a.start - b.start);
  if (parts.length === 0) return null;
  if (parts.some((l) => l.direction !== "forward")) warnOnce("stream:loopDirection", "[myco] a streamed sample's ping-pong or backward loop plays forward (streams are read forward); decode the sample (import setting stream off) to play it as authored.");
  const part = (l: VoiceLoop): StreamLoopPart => ({ start: l.start, end: l.end, crossfade: Math.max(0, Number.isFinite(l.crossfade) ? l.crossfade : 0), shape: loopShape(l.crossfadeShape), count: Math.max(0, Math.round(l.count) || 0), held: l.active === "held" });
  const [first, ...rest] = parts.map(part);
  return { start: first!.start, end: first!.end, looping: true, crossfade: first!.crossfade, shape: first!.shape, count: first!.count, held: first!.held, then: rest };
}

function loopShape(shape: FadeShape | undefined): number {
  return shape === undefined ? FADE_SHAPE_EQUAL_POWER : (LOOP_SHAPES[shape] ?? FADE_SHAPE_EQUAL_POWER);
}

/** @internal A loop region in clip frames as SET_LOOP carries it (`end` 0 = the clip's end); `looping` false is a release. */
export interface LoopFrames {
  readonly start: number;
  readonly end: number;
  readonly looping: boolean;
}

/**
 * @internal ADR 0342: `program` in clip frames at `rate` as LOOPS carries it. `reversed` is the clip's frame count for a
 * voice read backwards (ADR 0362: its regions then mirror into positions from the clip's end), null for a forward one;
 * a reversed voice whose clip length isn't known yet (0) gets null (nothing can go yet).
 */
export function programFrames(program: readonly VoiceLoop[], rate: number, reversed: number | null): LoopsLoops[] | null {
  const frames = (s: number): number => Math.max(0, Math.round((Number.isFinite(s) ? s : 0) * rate));
  const n = reversed;
  if (n !== null) {
    if (!(n > 0)) return null;
    // ADR 0362: a reversed voice's regions mirror into positions from the clip's end (sorted by start again); each
    // loop's direction is the same in those positions, so a forward loop runs backwards in the clip.
    const items = forwardItems(program, frames);
    for (const it of items) [it.startFrame, it.endFrame] = [Math.max(0, n - it.endFrame), Math.max(0, n - it.startFrame)];
    return items.reverse();
  }
  return forwardItems(program, frames);
}

function forwardItems(program: readonly VoiceLoop[], frames: (s: number) => number): LoopsLoops[] {
  return program.map((l) => {
    const dir = l.direction === "pingPong" ? 1 : l.direction === "backward" ? 2 : 0;
    const active = l.active === "held" ? 1 : l.active === "parameter" ? 2 : 0;
    const exit = l.exit === "jump" ? 1 : l.exit === "crossfade" ? 2 : 0;
    const p = l.param;
    return {
      startFrame: frames(l.start),
      endFrame: frames(Math.max(l.start, l.end)),
      crossfadeFrames: frames(l.crossfade),
      exitFadeFrames: frames(l.exitFade),
      count: Math.min(0xffff, Math.max(0, Math.round(l.count) || 0)),
      flags: dir | (active << LOOP_ACTIVE_SHIFT) | (exit << LOOP_EXIT_SHIFT) | (l.reentry === "reenter" ? LOOP_REENTER : 0) | (l.op === "<" ? LOOP_BELOW : 0),
      param: p && p.time === undefined ? (p.global ? PARAM_GLOBAL | p.slot : p.slot) : 0,
      shapes: (loopShape(l.crossfadeShape) << LOOP_SEAM_SHAPE_SHIFT) | (loopShape(l.exitShape) << LOOP_EXIT_SHAPE_SHIFT),
      threshold: Number.isFinite(l.threshold) ? l.threshold! : 0,
    };
  });
}

/**
 * @internal `loop` (seconds) in clip frames at `rate` as SET_LOOP carries it. `reversed` as `programFrames`: a reversed
 * voice's region is mirrored into positions from the clip's end; null while its clip length isn't known.
 */
export function regionFrames(loop: LoopRecord, rate: number, reversed: number | null): LoopFrames | null {
  const start = Math.round(loop.start * rate);
  const n = reversed;
  if (n !== null) {
    // ADR 0362: in a reversed voice's positions (from the clip's end) the region is mirrored.
    if (!(n > 0)) return null;
    const end = loop.end > 0 ? Math.min(n, Math.round(loop.end * rate)) : n;
    return { start: Math.max(0, n - end), end: Math.max(0, n - start), looping: loop.looping };
  }
  return { start, end: loop.end > 0 ? Math.round(loop.end * rate) : 0, looping: loop.looping };
}
