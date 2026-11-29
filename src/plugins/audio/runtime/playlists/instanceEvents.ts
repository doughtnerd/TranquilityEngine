/**
 * What a playlist instance reports as it plays (ADR 0303, D20): the markers that pass (sequence `cue` and `exit`
 * markers, its samples' Cue, Exit and Hit markers) and the beat and bar callbacks, to the playing `AudioSource`'s node
 * (`onAudioMarker`, `onMusicBeat`, `onMusicBar`) and to the handle's listeners.
 *
 * Markers are planned on the instance's clock and delivered on the first frame whose clock has passed them, reported at
 * the heard time they passed (ADR 0362 §1).
 */
import { GameBehavior, type Component } from "../../../../engine/core/Component";
import type { MusicEventHandle } from "../../../../engine/audio/musicTypes";
import type { AudioMarkerEvent, AudioMarkerType } from "../backend";
import { PlaylistBeats, type PlaylistBeatKind } from "./beatCallbacks";
import type { MusicalSource } from "./musical";
import type { PVoice } from "./liveNode";
import type { SampleFacts } from "./sampleFacts";
import { VoiceClock, VoiceMarkers } from "./voiceMusical";

/** What the events need of their instance. */
export interface EventsHost {
  /** The playlist's path (named when a listener throws). */
  readonly path: string;
  /** The instance's clock now. */
  clock(): number;
  /** The heard time of instance time `t`. */
  heard(t: number): number;
  /** The musical clock of what it plays now, null without one. */
  musicalSource(): MusicalSource | null;
}

export class InstanceEvents {
  /** Marker listeners by type (`AudioPlaylistHandle.onMarker`). */
  private readonly listeners = new Map<AudioMarkerType, Set<(e: AudioMarkerEvent) => void>>();
  /** Markers planned to pass (instance time order), delivered once the clock reaches them. */
  private readonly pending: AudioMarkerEvent[] = [];
  /** Voices whose sample markers are reported as they pass. */
  private voices: VoiceMarkers[] = [];
  /** The component whose node hears `onAudioMarker`, `onMusicBeat` and `onMusicBar` (the `AudioSource` playing it). */
  private source: Component | null = null;
  private beats: PlaylistBeats | null = null;

  constructor(private readonly host: EventsHost) {}

  /** Listen for `type` markers passing; returns the unsubscribe. */
  onMarker(type: AudioMarkerType, fn: (e: AudioMarkerEvent) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
    return () => { set!.delete(fn); };
  }

  /**
   * A marker passed: the playing `AudioSource`'s node hears it first (`onAudioMarker`, through the World, ADR 0303), then
   * every listener for its type (a throwing listener is reported, the rest still run).
   */
  noteMarker(e: AudioMarkerEvent): void {
    // ADR 0362 §1: planned on the instance's clock; reported at the heard time it passed.
    const heard = this.host.heard(e.time);
    if (heard !== e.time) e = { ...e, time: heard };
    const src = this.liveSource();
    if (src) src._world._sendMessage([src.node, src.owner], "onAudioMarker", e);
    const set = this.listeners.get(e.type);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(e); } catch (err) { console.error(`[myco] ${this.host.path}: an onMarker listener threw:`, err); }
    }
  }

  /** `NodeHost.emitMarker`: a marker planned to pass at instance time `e.time`. */
  emitMarker(e: AudioMarkerEvent): void {
    const list = this.pending;
    let i = list.length;
    while (i > 0 && list[i - 1]!.time > e.time) i--;
    list.splice(i, 0, e);
  }

  /** `NodeHost.trackMarkers`: report the markers of `facts` as voice `v` (playing from file seconds `from`) passes them. */
  trackMarkers(v: PVoice, facts: SampleFacts, from: number): void {
    this.voices.push(new VoiceMarkers(new VoiceClock(v, facts, from), facts.markers, (e) => this.emitMarker(e)));
  }

  /** The beat and bar callbacks (`handle.onMusic`), made on first use with the instance's public handle. */
  musicCallbacks(handle: MusicEventHandle): PlaylistBeats {
    return (this.beats ??= new PlaylistBeats(handle, () => this.host.clock(), (t) => this.host.heard(t)));
  }

  /** An `AudioSource` plays it: its node's behaviours hear the markers, beats and bars (`handle`: what `e.handle` carries). */
  attachSource(source: Component, handle: MusicEventHandle): void {
    this.source = source;
    this.musicCallbacks(handle);
  }

  /** One frame: the markers passed by `now`, then the beat and bar boundaries heard before `now + dt`. */
  update(now: number, dt: number): void {
    this.deliverMarkers(now);
    this.dispatchBeats(now, dt);
  }

  /** The instance stopped: nothing planned is reported any more. */
  clear(): void {
    this.pending.length = 0;
    this.voices.length = 0;
  }

  private liveSource(): Component | null {
    const s = this.source;
    return s && !s._destroyed && s.node.isValid ? s : null;
  }

  private deliverMarkers(now: number): void {
    if (this.voices.length > 0) this.voices = this.voices.filter((m) => m.update(now));
    let n = 0;
    while (n < this.pending.length && this.pending[n]!.time <= now + 1e-9) n++;
    if (n === 0) return;
    for (const e of this.pending.splice(0, n)) this.noteMarker(e);
  }

  /** Boundaries heard before `now + dt`, to the source's hooks, then the listeners. */
  private dispatchBeats(now: number, dt: number): void {
    const beats = this.beats;
    if (!beats) return;
    const src = this.liveSource();
    const hooks = src ? musicHooksOf(src) : NO_MUSIC_HOOKS;
    beats.dispatch(this.host.musicalSource(), now, dt, hooks, (kind, e) => {
      src?._world._sendMessage([src.node, src.owner], kind === "beat" ? "onMusicBeat" : "onMusicBar", e);
    });
  }
}

const NO_MUSIC_HOOKS = Object.freeze({ beat: false, bar: false });

/** Which of `onMusicBeat` / `onMusicBar` an active behaviour on the source's node (or its owner) defines. */
function musicHooksOf(src: Component): Record<PlaylistBeatKind, boolean> {
  const out = { beat: false, bar: false };
  const world = src._world;
  const ents = src.node.entity === src.owner.entity ? [src.node.entity] : [src.node.entity, src.owner.entity];
  for (const e of ents) {
    for (const c of world._componentsOf(e) ?? []) {
      if (!(c instanceof GameBehavior) || !c.isActiveAndEnabled) continue;
      if (typeof c.onMusicBeat === "function") out.beat = true;
      if (typeof c.onMusicBar === "function") out.bar = true;
    }
  }
  return out;
}
