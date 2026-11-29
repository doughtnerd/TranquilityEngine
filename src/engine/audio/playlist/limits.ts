/**
 * A playlist's limits and the names its fields take (ADR 0343, 0306; split out of `format.ts` by ADR 0536): declared
 * once, read by the parse, the writer, the lint, the migration from `myco.audioevent@1` and the Studio's edits.
 *
 * Pure; no plugin, no DOM.
 */
import { CURVE_KEY_LIMIT } from "../lenientRead";
import { MAX_LOCAL_PARAMETERS } from "../parameters";
import { PLAYLIST_SUFFIX, type ChangeWhen, type VoiceCurveTarget } from "./types";

/** Limits of a playlist, declared once (ADR 0306; the first five are ADR 0343's). */
export const PLAYLIST_LIMITS = Object.freeze({
  /** Entries of one playlist. */
  entries: 256,
  /** Embedded playlists inside embedded playlists. */
  nesting: 16,
  /** Tracks of one sequence. */
  tracks: 32,
  /** Clips of one sequence, over all its tracks. */
  clips: 512,
  /** Keys of one curve. */
  curveKeys: CURVE_KEY_LIMIT,
  /** Local parameters (the core's slots per instance). */
  parameters: MAX_LOCAL_PARAMETERS,
  stingers: 32,
  /** Switch change rules. */
  rules: 64,
  /** Loops and markers of one sequence. */
  sequenceLoops: 64,
  sequenceMarkers: 256,
  /** Automation lanes of one clip or track. */
  automation: 32,
  /** Effects of one chain. */
  effects: 16,
  /** ADR 0357 §4: a caption's `minGap`, seconds. */
  captionGap: 60,
  /** ADR 0343 "Playback": the highest `playback.maxInstances` (0 is unlimited), `cooldown` and `delay` (seconds). */
  maxInstances: 32,
  cooldown: 5,
  delay: 2,
  /** A Queue's highest `avoidRepeat`. */
  avoidRepeat: 5,
  /** An entry's highest `weight`. */
  weight: 100,
});

export const VOICE_CURVE_TARGETS: readonly VoiceCurveTarget[] = ["gain", "pitch", "pan", "lowpass", "highpass"];
export const CHANGE_WHEN: readonly ChangeWhen[] = ["now", "beat", "bar", "exit", "nextTrigger"];
export const TIME_INPUTS = ["voiceTime", "clipTime", "sequenceTime"] as const;

export const WHEN_FULL = ["stealOldest", "stealQuietest", "stealFarthest", "refuse"] as const;
export const FX_TARGET = /^fx:[^:]+:[^:]+$/;
/** ADR 0360 §4: a generator parameter target, `gen:<param>`. */
export const GEN_TARGET = /^gen:[A-Za-z][A-Za-z0-9]*$/;
/** True for a `gen:<param>` curve or automation target. */
export const isGenTarget = (target: string): target is `gen:${string}` => GEN_TARGET.test(target);

/** True for a playlist asset path. */
export const isPlaylistPath = (path: string): boolean => path.toLowerCase().endsWith(PLAYLIST_SUFFIX);
