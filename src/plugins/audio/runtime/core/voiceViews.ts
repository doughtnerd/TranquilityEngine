// ADR 0176, ADR 0525: the effective views of a core voice: the one definition of each quantity derived from the voice
// table's columns. `CoreVoices` (`voices.ts`) sends them; the replay, `Audio.debug()`, the capture's keyframes and
// musicOps read them. They are pure reads of the table, so their readers need not import the voice module itself.
// Selection's audibility (`selection.ts`) is a different quantity (`audibility0 × occGain`, with the fade, automation,
// stem audible level, bus and priority) and stays selection's.
import type { VoiceTable } from "./voiceTable";

/** @internal The pitch range a core voice plays at (its own pitch and with Doppler): 1/16..16. */
export const MIN_VOICE_PITCH = 0.0625;
/** @internal See `MIN_VOICE_PITCH`. */
export const MAX_VOICE_PITCH = 16;

/** @internal `v` clamped to the voice pitch range (`MIN_VOICE_PITCH`..`MAX_VOICE_PITCH`). */
export function clampVoicePitch(v: number): number {
  return v < MIN_VOICE_PITCH ? MIN_VOICE_PITCH : v > MAX_VOICE_PITCH ? MAX_VOICE_PITCH : v;
}

/**
 * Slot `i`'s dry gain without a music stem's level: volume × distance gain (`gain`) × occlusion (`occGain`, 1 open).
 * A stem's in-voice gain ramp multiplies this (`musicOps.paramsShaped`, the F-9b re-sends), so its level is never
 * applied twice.
 */
export function dryGainBeforeStem(t: VoiceTable, i: number): number {
  return t.gain[i]! * t.occGain[i]!;
}

/**
 * The dry gain the core gets for slot `i`: `dryGainBeforeStem` × a music stem's level (F-9b: `stemDry`, 1 for other
 * voices). Every dry-gain write (PLAY, SET_MIXED's promote, a volume set, occlusion, a spatial move, the rebuild's
 * replay) sends this, so none resets the stem's in-voice ramp to the plain dry gain. (The branch keeps an ordinary
 * voice's start as it was: a third multiply there costs eventBench's start+stop about 32 B of heap.)
 */
export function effectiveDryGain(t: VoiceTable, i: number): number {
  const dry = t.gain[i]! * t.occGain[i]!;
  const stem = t.stemDry[i]!;
  return stem === 1 ? dry : dry * stem;
}

/** The pitch the core gets for slot `i`: its pitch times its Doppler factor, clamped (exactly the pitch at factor 1). */
export function effectivePitch(t: VoiceTable, i: number): number {
  const f = t.dopplerFactor[i]!;
  return f === 1 ? t.pitch[i]! : clampVoicePitch(t.pitch[i]! * f);
}

/**
 * The gain `Audio.debug()` and the capture's keyframes report for slot `i`: volume × distance gain × the automation's
 * gain (`autoGain`: main's estimate of the core's smoothed parameter, 1 without one) × a music stem's audible level
 * (`stemGain`, as its audibility has it). Occlusion is reported in its own column.
 */
export function reportedGain(t: VoiceTable, i: number, autoGain: number): number {
  return t.gain[i]! * autoGain * t.stemGain[i]!;
}

/** The pitch `Audio.debug()` and the capture's keyframes report for slot `i`: its pitch × the automation's (1 without one). */
export function reportedPitch(t: VoiceTable, i: number, autoPitch: number): number {
  return t.pitch[i]! * autoPitch;
}
