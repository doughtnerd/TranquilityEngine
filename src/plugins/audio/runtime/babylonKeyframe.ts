// ADR 0171 (Bb1; api-and-models §5.5, §9): the Babylon fallback's part of a capture's KEYFRAME, from main's own tables
// (split out of `babylonBackend.ts` by ADR 0508). The bus rows' lanes are the encoding the core's keyframe source shares
// (`mix/keyframeBus.ts`, ADR 0179); the voice rows, the metered section (empty: no loudness meters) and the mix section are
// the fallback's own, built fresh per call (a keyframe is once a second, and the fallback is best effort).
import type { Mixer } from "../../../engine/audio/mixer";
import type { BackendKeyframe } from "./backend";
import type { KeyframeBus, KeyframeVoice } from "./capture/keyframeCodec";
import { KEYFRAME_BUS_LANES, KEYFRAME_MAX_BUSES, KEYFRAME_MAX_VOICES, NO_NAME, keyframeAudibility, keyframePitch } from "./capture/keyframeLayout";
import { writeKeyframeBusLanes } from "./mix/keyframeBus";

/** A live voice as the keyframe reads it (`BabylonVoice`). */
export interface KeyframeVoiceSource {
  readonly id: number;
  readonly row: { readonly clip: string; readonly bus: string; readonly gain: number; readonly pitch: number };
  /** The event instance the voice belongs to, null for none. */
  readonly event: number | null;
}

/**
 * The live voices (clip, bus, gain, pitch), every bus's lanes as the mixer holds them (value and target), the events that
 * have voices playing, and the mix section (snapshot in force, monitor flag, master volume, hidden mute). Audibility is
 * full and the playhead 0 (neither is known), and an event's asset is `noName`. `nameId` interns a clip or snapshot name
 * into the capture's NAMES table, `noName` is the id for none, `busRef` a bus name's slot reference.
 */
export function fallbackKeyframe(
  liveVoices: Iterable<KeyframeVoiceSource>,
  m: Mixer,
  busRef: (bus: string) => number,
  master: { readonly volume: number; readonly hiddenMuted: boolean },
  nameId: (table: "clips" | "snapshots" | "events", name: string) => number,
  noName = NO_NAME,
): BackendKeyframe {
  const voices: KeyframeVoice[] = [];
  const eventVoices = new Map<number, number>();
  for (const v of liveVoices) {
    if (voices.length < KEYFRAME_MAX_VOICES) {
      const row = v.row;
      voices.push({
        id: v.id >>> 0, clip: nameId("clips", row.clip), slot: busRef(row.bus) & 0xff, state: 0, priority: 0, reason: 0,
        gain: Math.fround(row.gain), pitch: keyframePitch(row.pitch), audibility: keyframeAudibility(1), playheadFrames: 0,
      });
    }
    if (v.event !== null) eventVoices.set(v.event, (eventVoices.get(v.event) ?? 0) + 1);
  }
  const buses: KeyframeBus[] = [];
  for (const name of m.busNames) {
    const l = m._lanes(name);
    if (!l || buses.length >= KEYFRAME_MAX_BUSES) continue;
    // The lanes as the core's keyframe source reads them (`mix/keyframeBus.ts`, ADR 0179).
    const row: KeyframeBus = { slot: l.slot & 0xff, gen: 0, flags: 0, lanes: new Array<number>(KEYFRAME_BUS_LANES).fill(0), duck: 1, automation: 1 };
    row.flags = writeKeyframeBusLanes(row, m, name);
    buses.push(row);
  }
  const snapshot = m.currentSnapshot;
  return {
    voices, buses, metered: [], eventVoices,
    mix: {
      slotTableVersion: 0, monitorActive: m.monitorActive ? 1 : 0, loudnessPausedMask: 0, targetIndex: 0,
      snapshotName: snapshot === null ? noName : nameId("snapshots", snapshot), masterVolume: Math.fround(master.volume), hiddenMute: master.hiddenMuted ? 1 : 0,
    },
  };
}
