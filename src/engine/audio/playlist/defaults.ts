/**
 * What every field of a playlist is when the file leaves it out (ADR 0343; split out of `format.ts` by ADR 0536): the
 * parse fills these, the writer leaves out a value equal to them, and the migration and the Studio start from them.
 *
 * Pure; no plugin, no DOM.
 */
import {
  PLAYLIST_FORMAT, type Adsr, type BlendSettings, type ChangeHow, type ChangeWhen, type EntryUse, type PlaybackRules, type PlaylistAsset,
  type PlaylistBody, type PlaylistType, type QueueSettings, type SequenceSettings, type SwitchSettings,
} from "./types";

export const defaultPlayback = (): PlaybackRules => ({ plays: "oneShot", maxInstances: 0, whenFull: "stealOldest", cooldown: 0, chance: 1, delay: 0, priority: 128 });
export const defaultEntryUse = (): EntryUse => ({ volume: 0, pitch: 0, weight: 1, atZeroWeight: "stop", curves: {} });
export const defaultQueue = (): QueueSettings => ({ pick: "random", avoidRepeat: 1, continuous: null });
export const defaultChange = (when: ChangeWhen = "now"): ChangeHow => ({ when, how: "crossfade", length: when === "now" || when === "nextTrigger" ? { ms: 200 } : { beats: 1 } });
export const defaultSwitch = (): SwitchSettings => ({ parameter: "", map: {}, labelGain: {}, onChange: defaultChange(), rules: [] });
export const defaultAdsr = (): Adsr => ({ attackMs: 10, decayMs: 100, sustain: 1, releaseMs: 200 });
export const defaultBlend = (): BlendSettings => ({
  axes: [{ voiceTime: 2 }], fade: "crossfade", curve: "equalPower", follow: { glideMs: 120 },
  envelope: { mode: "off", low: defaultAdsr(), high: defaultAdsr() },
});
export const defaultSequence = (): SequenceSettings => ({ length: 4, tempo: null, tracks: [], loops: [], markers: [] });

/** The default of a type's own block. */
export function ownBlock(type: PlaylistType): Partial<Pick<PlaylistBody, "queue" | "switch" | "blend" | "sequence">> {
  switch (type) {
    case "queue": return { queue: defaultQueue() };
    case "switch": return { switch: defaultSwitch() };
    case "blend": return { blend: defaultBlend() };
    case "sequence": return { sequence: defaultSequence() };
    default: return {};
  }
}

/** An empty playlist body of `type` (its own block at defaults). */
export function emptyPlaylistBody(type: PlaylistType = "queue"): PlaylistBody {
  return {
    type, output: null, playback: defaultPlayback(), volume: 0, pitch: 0, volumeRandom: [0, 0], pitchRandom: [0, 0], effects: [], automation: [], spatial: null,
    parameters: [], stingers: [], entries: [], queue: null, switch: null, blend: null, sequence: null, ...ownBlock(type),
  };
}

/** An empty playlist asset of `type`. */
export const emptyPlaylist = (type: PlaylistType = "queue"): PlaylistAsset => ({ format: PLAYLIST_FORMAT, ...emptyPlaylistBody(type) });
