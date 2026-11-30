/**
 * The snapshot lanes' next segment (ADR 0344, 0567): what the mixer's snapshot gain and low-pass lanes head for, planned
 * from the blend (`SnapshotPlayer`) at one heard time. Pure over the player's state; the mixer writes the lanes.
 *
 * The gain lane is one ramp linear in dB to the fade's next break (ABI 4.8's `Decibel` law), so re-planning on the way
 * finds it already heading there. The low-pass lane and the effect overrides follow the blend in steps of at most
 * `SNAPSHOT_SEGMENT_MS`. A segment ends at that step or the next break, whichever is first; a settled blend never ends.
 */
import { dbToGain, MIN_DB } from "./project/gain";
import type { SnapshotPlayer } from "./project/snapshotPlayer";
import type { ResolvedMix } from "./project/snapshots";

/** How often the blend is re-planned while a snapshot fades (the low-pass and effect overrides' step), ms. */
export const SNAPSHOT_SEGMENT_MS = 50;
/** Seconds before a fade's break where the gain lane's ramp aims (the blend's value as the break is reached, not after it). */
const BREAK_EPSILON = 1e-9;

/** An effect parameter's base value (what an override blends from), by owner, effect id and parameter. */
export type SnapshotBase = (owner: string, effectId: string, param: string) => number | undefined;

/** One planned segment of the snapshot lanes. */
export interface SnapshotSegment {
  /** The heard time it ends (Infinity: the blend has settled). */
  readonly end: number;
  /** The low-pass lane's ramp length, seconds. */
  readonly seconds: number;
  /** The gain lane's ramp length, seconds: to the fade's next break. */
  readonly gainSeconds: number;
  /** The blend's effect overrides as of the segment's end (owner → effect id → param). */
  readonly effects: ResolvedMix["effects"];
  /** The blend's effect overrides now, when planned from the blend (null: the lanes ramp from where they are). */
  readonly effectsNow: ResolvedMix["effects"] | null;
  /** Bus or return `name`'s gain lane target. */
  gain(name: string): number;
  /** `name`'s snapshot gain now, when planned from the blend (null otherwise). */
  gainNow(name: string): number | null;
}

/**
 * The segment from heard time `now`: the player drops snapshots that have ended, then the blend is read at the segment's
 * end (the low-pass and effects), and at the next break and just before it (the gain lane: at the break, or just before
 * it where the blend steps there, as a 0-second fade out at a hold's end does; the next plan writes that step).
 * `minSeconds` stretches a step (a definition edit's retarget). `fromBlend`: a segment that ended between two frames
 * starts from the blend now (main's estimate; the core ramps from wherever its lane is). Gains are capped at `maxGain`.
 */
export function planSnapshotSegment(player: SnapshotPlayer, now: number, minSeconds: number, fromBlend: boolean, base: SnapshotBase, maxGain: number): SnapshotSegment {
  player.prune(now);
  const brk = player.nextBreak(now);
  const settled = brk === Number.POSITIVE_INFINITY;
  const end = settled ? now : Math.min(brk, now + SNAPSHOT_SEGMENT_MS / 1000);
  const seconds = Math.max(end - now, minSeconds);
  const mix = player.resolveAt(end, base);
  const at = fromBlend && seconds > 0 ? player.resolveAt(now, base) : null;
  const gainOf = (db: number) => (db <= MIN_DB ? 0 : Math.min(maxGain, dbToGain(db)));
  const gEnd = settled ? end : brk;
  const gAt = settled ? mix : player.resolveAt(gEnd, base);
  const gBefore = settled ? mix : player.resolveAt(gEnd - BREAK_EPSILON, base);
  return {
    end: settled ? Number.POSITIVE_INFINITY : end,
    seconds,
    gainSeconds: Math.max(gEnd - now, minSeconds),
    effects: mix.effects,
    effectsNow: at ? at.effects : null,
    gain(name) {
      const atBreak = gainOf(gAt.levels[name] ?? 0), before = gainOf(gBefore.levels[name] ?? 0);
      return Math.abs(atBreak - before) < 1e-6 ? atBreak : before;
    },
    gainNow: (name) => (at ? gainOf(at.levels[name] ?? 0) : null),
  };
}
