// ADR 0516 (from 0171/0172's `format.ts`; ADR 0227's follow-up, 0230): a decoded KEYFRAME read back by name, the inverse
// of the row encodings in `keyframeLayout.ts`: states as words, flags as booleans, pitch as a rate, NO_NAME as null. The
// reader answers it for the Profiler (`CaptureSeekState.keyframe`); the Worker's loudness lane reads one metered row.
import {
  KEYFRAME_AUDIBILITY_ONE, KEYFRAME_MUSIC_STATES, KEYFRAME_PITCH_ONE, KEYFRAME_VOICE_STATES, KeyframeBusFlag, KeyframeMeteredFlag, NO_NAME,
  type CaptureMusicState, type CaptureVoiceState,
} from "./keyframeLayout";
import type { KeyframeMetered, KeyframePayload } from "./keyframeCodec";
import { voiceRowReason, type CaptureVoiceReason } from "./reasons";

/** A lane's value now and where it is heading. */
export interface CaptureLane {
  value: number;
  target: number;
}

/** A voice row by name: the state as its name, pitch as a playback rate, audibility 0..1. */
export interface CaptureKeyframeVoice {
  id: number;
  clip: number;
  slot: number;
  state: CaptureVoiceState;
  priority: number;
  /** Why the voice is in its state, as the sink's word (`reasons.ts`, ADR 0260); null for none. */
  reason: CaptureVoiceReason | null;
  gain: number;
  /** Playback rate (1 is the clip's own). */
  pitch: number;
  /** 0..1. */
  audibility: number;
  playheadFrames: number;
}

/** A bus row by name: the five main-written lanes, the core-reported `duck` and `automation` values, and each flag as a boolean. */
export interface CaptureKeyframeBus {
  slot: number;
  gen: number;
  lanes: { authored: CaptureLane; runtime: CaptureLane; snapshot: CaptureLane; monitor: CaptureLane; dip: CaptureLane };
  duck: number;
  automation: number;
  authoredMute: boolean;
  runtimeMute: boolean;
  monitorMute: boolean;
  monitorSolo: boolean;
  /** A removed bus kept silent in its slot. */
  tombstone: boolean;
  metered: boolean;
}

/** A metered bus's readings, with its flags as booleans. */
export interface CaptureKeyframeMetered {
  slot: number;
  paused: boolean;
  incomplete: boolean;
  tainted: boolean;
  /** `maxTruePeak` is a lower bound. */
  lowerBound: boolean;
  momentary: number;
  shortTerm: number;
  integrated: number;
  lra: number;
  maxTruePeak: number;
  maxMomentary: number;
  elapsed: number;
}

/** An event instance (the wire's `state` byte is reserved and always 0, so it is not read). */
export interface CaptureKeyframeEvent {
  id: number;
  asset: number;
  voices: number;
  paramsHash: number;
}

/** A music instance: names as ids or null, the state by name (null for a code this build doesn't know), a pending transition or null. */
export interface CaptureKeyframeMusic {
  id: number;
  segment: number | null;
  state: CaptureMusicState | null;
  pass: number;
  bar: number;
  beat: number;
  tick: number;
  tempo: number;
  pending: { to: number; seconds: number } | null;
}

/** The mix section. (The wire's `loudnessPausedMask` repeats the metered rows' `paused`, so it is not read.) */
export interface CaptureKeyframeMix {
  slotTableVersion: number;
  monitorActive: boolean;
  targetIndex: number;
  /** The snapshot in force, by its `snapshots` id; null for none. */
  snapshot: number | null;
  masterVolume: number;
  hiddenMute: boolean;
}

/** A KEYFRAME by name: what the reader answers for the Profiler (`CaptureSeekState.keyframe`). */
export interface CaptureKeyframe {
  voices: readonly CaptureKeyframeVoice[];
  buses: readonly CaptureKeyframeBus[];
  metered: readonly CaptureKeyframeMetered[];
  events: readonly CaptureKeyframeEvent[];
  music: readonly CaptureKeyframeMusic[];
  mix: CaptureKeyframeMix;
}

const named = (id: number): number | null => (id === NO_NAME ? null : id);
const lane = (l: readonly number[], k: number): CaptureLane => ({ value: l[2 * k]!, target: l[2 * k + 1]! });

/**
 * One metered row by name: `readCaptureKeyframe`'s, for a reader that wants only the metered section (the Worker's loudness
 * lane reads one per KEYFRAME and would otherwise name every voice row).
 */
export function readKeyframeMetered(m: KeyframeMetered): CaptureKeyframeMetered {
  return {
    slot: m.slot,
    paused: (m.flags & KeyframeMeteredFlag.paused) !== 0, incomplete: (m.flags & KeyframeMeteredFlag.incomplete) !== 0,
    tainted: (m.flags & KeyframeMeteredFlag.tainted) !== 0, lowerBound: (m.flags & KeyframeMeteredFlag.lowerBound) !== 0,
    momentary: m.momentary, shortTerm: m.shortTerm, integrated: m.integrated, lra: m.lra, maxTruePeak: m.maxTruePeak,
    maxMomentary: m.maxMomentary, elapsed: m.elapsed,
  };
}

/** The inverse of the row encodings (`keyframeLayout.ts`), over a payload `decodeKeyframe` already checked. */
export function readCaptureKeyframe(p: KeyframePayload): CaptureKeyframe {
  return {
    voices: p.voices.map((v) => ({
      id: v.id, clip: v.clip, slot: v.slot, state: KEYFRAME_VOICE_STATES[v.state]!, priority: v.priority,
      reason: voiceRowReason(KEYFRAME_VOICE_STATES[v.state]!, v.reason), gain: v.gain,
      pitch: v.pitch / KEYFRAME_PITCH_ONE, audibility: v.audibility / KEYFRAME_AUDIBILITY_ONE, playheadFrames: v.playheadFrames,
    })),
    buses: p.buses.map((b) => ({
      slot: b.slot, gen: b.gen,
      lanes: { authored: lane(b.lanes, 0), runtime: lane(b.lanes, 1), snapshot: lane(b.lanes, 2), monitor: lane(b.lanes, 3), dip: lane(b.lanes, 4) },
      duck: b.duck, automation: b.automation,
      authoredMute: (b.flags & KeyframeBusFlag.authoredMute) !== 0, runtimeMute: (b.flags & KeyframeBusFlag.runtimeMute) !== 0,
      monitorMute: (b.flags & KeyframeBusFlag.monitorMute) !== 0, monitorSolo: (b.flags & KeyframeBusFlag.monitorSolo) !== 0,
      tombstone: (b.flags & KeyframeBusFlag.tombstone) !== 0, metered: (b.flags & KeyframeBusFlag.metered) !== 0,
    })),
    metered: p.metered.map(readKeyframeMetered),
    events: p.events.map((e) => ({ id: e.id, asset: e.asset, voices: e.voices, paramsHash: e.paramsHash })),
    music: p.music.map((m) => ({
      id: m.id, segment: named(m.segment), state: KEYFRAME_MUSIC_STATES[m.state] ?? null, pass: m.pass, bar: m.bar, beat: m.beat,
      tick: m.tick, tempo: m.tempo, pending: m.pendingTo === NO_NAME ? null : { to: m.pendingTo, seconds: m.pendingTimeSec },
    })),
    mix: {
      slotTableVersion: p.mix.slotTableVersion, monitorActive: p.mix.monitorActive !== 0, targetIndex: p.mix.targetIndex,
      snapshot: named(p.mix.snapshotName), masterVolume: p.mix.masterVolume, hiddenMute: p.mix.hiddenMute !== 0,
    },
  };
}
