// One replayed instance's state (ADR 0348 "Replay", 0386, 0566): what the take says about it up to the playhead (its
// parameters, release, pauses and fade) and how it starts again part-way, as far in as it had played. Pure apart from
// the target's calls.
import type { TakePlayOptions, TakeRequest } from "../../engine/audio/take/types";
import type { ReplayHandle, ReplayTarget, Vec3 } from "./replayTarget";

type Play = Extract<TakeRequest, { kind: "play" }>;
/** ADR 0386: a handle's pause, resume or fade. */
export type HandleOp = Extract<TakeRequest, { kind: "pause" | "resume" | "fade" }>;

/** A fade gain ramp (linear) the handle was given: from `from` at `start` to `to` over `seconds`. */
interface FadeRamp {
  from: number;
  to: number;
  start: number;
  seconds: number;
}

/** An instance replay started (or reconstructed on a seek). */
export interface Live {
  instance: number;
  path: string;
  emitter: number | null;
  started: number;
  options: TakePlayOptions;
  parameters: Record<string, number>;
  released: boolean;
  /** ADR 0386: paused since `pausedAt`, after `pausedFor` seconds paused before (the play position stood still then). */
  paused: boolean;
  pausedAt: number;
  pausedFor: number;
  /** ADR 0386: the last fade the game gave its handle, or null. */
  fade: FadeRamp | null;
  handle: ReplayHandle | null;
}

/** The fade gain at `t` (1 without a fade). */
const fadeGainAt = (f: FadeRamp | null, t: number): number =>
  f === null ? 1 : f.seconds <= 0 || t >= f.start + f.seconds ? f.to : f.from + (f.to - f.from) * Math.max(0, (t - f.start) / f.seconds);

/** An instance as a PLAY starts it: its options' parameters, playing, unpaused, at fade gain 1, no handle yet. */
export function liveOf(q: Play): Live {
  return fresh(q.instance, q.path, q.emitter, q.t, q.options, { ...q.options.parameters }, false);
}

/** An instance known by its parts (a keyframe's), before its handle requests. */
export function fresh(instance: number, path: string, emitter: number | null, started: number, options: TakePlayOptions, parameters: Record<string, number>, released: boolean): Live {
  return { instance, path, emitter, started, options, parameters, released, paused: false, pausedAt: 0, pausedFor: 0, fade: null, handle: null };
}

/** ADR 0386: `q` applied to `l`'s replay state; false when it changes nothing (a pause while paused, a resume while playing). */
export function handleOp(l: Live, q: HandleOp): boolean {
  if (q.kind === "pause") {
    if (l.paused) return false;
    l.paused = true;
    l.pausedAt = q.t;
    return true;
  }
  if (q.kind === "resume") {
    if (!l.paused) return false;
    l.paused = false;
    l.pausedFor += q.t - l.pausedAt;
    return true;
  }
  l.fade = { from: fadeGainAt(l.fade, q.t), to: q.to, start: q.t, seconds: q.seconds };
  return true;
}

/**
 * Start `l` through `target` at take time `t` (at `position`, absent: flat): alive since before `t` (a seek, a resume)
 * it starts as far in as it had played, less the time it stood paused, released if it was, at the fade gain the game's
 * fade had it at then with the rest of that fade, and paused if it was.
 */
export function startLive(target: ReplayTarget, l: Live, t: number, position: Vec3 | null): ReplayHandle | null {
  const offset = (l.paused ? l.pausedAt : t) - l.started - l.pausedFor;
  const h = target.play(l.path, { ...l.options, parameters: { ...l.parameters }, ...(position ? { position } : {}), ...(offset > 0.01 ? { offset } : {}) });
  if (h && l.released) h.release();
  if (h && l.fade) {
    h.fade?.(fadeGainAt(l.fade, t), 0);
    const left = l.fade.start + l.fade.seconds - t;
    if (left > 0) h.fade?.(l.fade.to, left);
  }
  if (h && l.paused) h.pause?.();
  return h;
}
