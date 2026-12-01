/**
 * `Audio.play` (ADR 0343, 0348, 0351 §7, 0360, 0561): a script's play of a playlist, a sample or a sound generator through
 * the playlist runtime, refused when its packages or media can't play, told to the take, and the public handle over the
 * instance with the take's hooks on the requests a replay re-issues.
 */
import type { Vec3Like } from "../../../../engine/core/math";
import type { World } from "../../../../engine/core/World";
import type { MusicEvent, MusicHandle, MusicKind } from "../../../../engine/core/musicEvents";
import { isPlaylistPath } from "../../../../engine/audio/playlist/format";
import { isGeneratorPath } from "../../../../engine/audio/generators/format";
import { Assets } from "../../../../engine/scene/Assets";
import { normalizeAssetPath } from "../../../../engine/scene/assetPath";
import { worldPlays } from "../AudioSource";
import { claimAudioWorldKey } from "../core/service";
import { clipSource } from "../clipResolver";
import { mediaRefusal, playlistRefusal } from "../media/packages";
import { warnOnce } from "../core/handle";
import type { AudioMarkerEvent, AudioMarkerType, AudioPanner, AudioPlaylistHandle, AudioReason } from "../backend";
import { takePlayOptions, takeTap, type TakeEmitter } from "../capture/takeTap";
import type { EventOptions } from "./options";
import { playlists } from "./playlistSystem";
import { playlistHandleOf } from "./handle";
import type { PlaylistInstance } from "./instance";

/** A handle for a playlist that didn't play. */
const INERT_EVENT: AudioPlaylistHandle = Object.freeze({
  playing: false, reason: null, position: null, panner: null, occlusion: 1, paused: false, pause() {}, resume() {},
  stop() {}, fade() {}, setParameter() {}, getParameter: () => undefined, release() {}, onMarker: () => () => {},
  // ADR 0166 §1.2 (Q0): a playlist that didn't play has no music.
  music: undefined, onMusic: () => () => {}, trigger: () => false,
});
// ADR 0351 §7: refused plays of packaged sounds (`notLoaded`) and of media the backend can't decode yet (`failed`).
const NOT_LOADED_EVENT: AudioPlaylistHandle = Object.freeze({ ...INERT_EVENT, reason: "notLoaded" as const });
const FAILED_EVENT: AudioPlaylistHandle = Object.freeze({ ...INERT_EVENT, reason: "failed" as const });

/** A playlist's stop without a fade fades over 120 ms (ADR 0343); the take records the fade the replay must use. */
const PLAYLIST_STOP_FADE = 0.12;

/**
 * ADR 0348: the public handle over a playlist instance, with the take's hooks on the requests a replay re-issues (stop,
 * release, trigger, and since ADR 0386 pause, resume and fade; parameters reach the take through the profile taps). One per instance, whether or not a take records.
 */
class TakePlaylistHandle implements AudioPlaylistHandle {
  constructor(private readonly instance: PlaylistInstance, private readonly h: AudioPlaylistHandle) {}
  get playing(): boolean { return this.h.playing; }
  get reason(): AudioReason | null { return this.h.reason; }
  get position(): Vec3Like | null { return this.h.position; }
  set position(p: Vec3Like | null) { this.h.position = p; }
  get panner(): AudioPanner | null { return this.h.panner; }
  get occlusion(): number { return this.h.occlusion; }
  stop(fadeSeconds?: number): void { takeTap.sink?.stop(this.instance, fadeSeconds === undefined || !Number.isFinite(fadeSeconds) ? PLAYLIST_STOP_FADE : fadeSeconds); this.h.stop(fadeSeconds); }
  fade(to: number, seconds: number): void { takeTap.sink?.fade(this.instance, to, seconds); this.h.fade(to, seconds); }
  setParameter(name: string, value: number | string): void { this.h.setParameter(name, value); }
  getParameter(name: string): number | string | undefined { return this.h.getParameter(name); }
  release(): void { takeTap.sink?.release(this.instance); this.h.release(); }
  onMarker(type: AudioMarkerType, fn: (e: AudioMarkerEvent) => void): () => void { return this.h.onMarker(type, fn); }
  get music(): MusicHandle | undefined { return this.h.music; }
  onMusic(kind: MusicKind, fn: (e: MusicEvent) => void): () => void { return this.h.onMusic(kind, fn); }
  trigger(name: string): boolean { takeTap.sink?.trigger(this.instance, String(name)); return this.h.trigger(name); }
  pause(): void { takeTap.sink?.pause(this.instance); this.h.pause(); }
  resume(): void { takeTap.sink?.resume(this.instance); this.h.resume(); }
  get paused(): boolean { return this.h.paused; }
}

const playlistHandles = new WeakMap<PlaylistInstance, TakePlaylistHandle>();
function takePlaylistHandleOf(instance: PlaylistInstance): AudioPlaylistHandle {
  let h = playlistHandles.get(instance);
  if (!h) playlistHandles.set(instance, (h = new TakePlaylistHandle(instance, playlistHandleOf(instance))));
  return h;
}

/** ADR 0348: a script-placed play's emitter: the instance itself, wherever its handle's `position` puts it. */
function placedEmitter(instance: { readonly position: Vec3Like | null }, path: string): TakeEmitter {
  return { key: instance, name: path, position: () => instance.position };
}

/**
 * Play `pathOrSample` in `world` (`World.active` for game code): a playlist (`*.playlist.json`), a sample or a sound
 * generator (`*.generator.json`), each but the playlist as a one-entry Clip playlist. Always returns a handle (an inert
 * one when nothing played); never throws.
 */
export function playScriptPlaylist(world: World | null, pathOrSample: string, options?: EventOptions): AudioPlaylistHandle {
  try {
    const o = options !== null && typeof options === "object" ? options : {};
    const asset = normalizeAssetPath(String(pathOrSample));
    if (!worldPlays(world)) return INERT_EVENT;
    // ADR 0351 §7: the strict rule for a packaged playlist or sample (`playlistRefusal` for a playlist).
    // ADR 0360: a generator (`*.generator.json`) is JSON, never packaged media: nothing to refuse.
    const refused = isPlaylistPath(asset) ? playlistRefusal(asset, clipSource) : isGeneratorPath(asset) ? null : Assets.has(asset) ? mediaRefusal(clipSource(asset)) : null;
    if (refused) return refused === "notLoaded" ? NOT_LOADED_EVENT : FAILED_EVENT;
    const p = playlists().play(asset, o, claimAudioWorldKey(world)); // ADR 0660: the World's key, its service asked for (0646)
    if (p && takeTap.sink) takeTap.sink.play(p, asset, o.position ? placedEmitter(p, asset) : null, takePlayOptions(o));
    return p ? takePlaylistHandleOf(p) : INERT_EVENT;
  } catch (e) {
    warnOnce("play:threw", `Audio.play failed (${e instanceof Error ? e.message : String(e)}); no sound.`);
    return INERT_EVENT;
  }
}
