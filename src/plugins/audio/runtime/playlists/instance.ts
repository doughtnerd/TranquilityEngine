/**
 * One playing playlist (ADR 0343): its tree of live nodes (`nodes.ts`), its voices, its local parameters and what its
 * handle does (`release`, `stop`, parameters, position). It composes focused parts (ADR 0514) and is the `NodeHost` the
 * tree plays through:
 *
 * - `localParameters.ts`: its local parameters and the lookups the tree makes;
 * - `pauseClock.ts`: its own clock across pauses and what waits for a resume;
 * - `instanceEvents.ts`: markers, beats and bars, to the `AudioSource`'s node and the handle's listeners;
 * - `instanceStingers.ts`: stinger triggers, their musical points and outcomes;
 * - `instanceSpatial.ts`: its position, spatial plans and distance curves;
 * - `voiceStarts.ts`, `voiceLevels.ts`, `sampleLoops.ts`, `lineEntry.ts`: starting voices and keeping their levels.
 *
 * Behaviour:
 * - **plays:** `oneShot` ends when its voices end; `untilStopped` stays alive until the game stops it, and its samples
 *   that have no loop of their own loop until released.
 * - **release** ends held loops by their exit settings and starts a Blend envelope's release; a continuous Queue stops
 *   picking and its last entry plays out. **stop** fades everything (120 ms unless told otherwise).
 * - **Dynamic gains** (Blend weights, envelopes, the handle's `fade`) and voice-time curves are read once per frame and
 *   applied to the voices whose product changed: through the automation sink when the voice has parameter curves (so
 *   the sink keeps multiplying onto the new base), else through the voice's own setters.
 * - **pause** (ADR 0362 §1) holds the playback: the instance keeps its own clock (`clock()`), the heard clock less the
 *   time it has spent held, and every time the tree plans with (timers, the sequence playhead, stamps, markers, beats)
 *   is on it; `heard()` turns one into the heard time a stamp is sent with. A pause holds at the earliest stampable
 *   heard time (`horizon`), so it is heard at once: the core holds every voice at that one frame (stamped SET_PAUSED).
 *   What was already sent for later waits with the voices: a voice whose stamped start lies past the hold holds from
 *   that start, and a held voice's stamped records past the hold (fades, ramps, a cut) wait on the core and land as
 *   much later as it was held (the core parks them). The timers wait, the tree isn't updated, and parameter changes wait for the
 *   resume. A resume continues every voice at one frame (a voice that hadn't started yet starts as late as the pause
 *   lasted), moves the timers on by the time held and binds voice-time curves that much later, so the playback
 *   continues from exactly where it held.
 */
import type { Curve } from "../../../../engine/core/curve";
import type { Vec3Like } from "../../../../engine/core/math";
import { rootProps } from "../../../../engine/audio/playlist/accumulate";
import type { PickState } from "../../../../engine/audio/playlist/picks";
import type { LineEntry, PlaylistAsset, PlaylistBody, SampleEntry } from "../../../../engine/audio/playlist/types";
import type { Component } from "../../../../engine/core/Component";
import type { GameObject } from "../../../../engine/core/GameObject";
import type { MusicEventHandle } from "../../../../engine/core/musicEvents";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import type { Effect } from "../../../../engine/audio/effects/types";
import type { CurveBy } from "../../../../engine/audio/curveBy";
import type { AudioMarkerEvent, AudioMarkerType, AudioPanner, AudioReason, SubmixLevel } from "../backend";
import type { AutomationSink, ParamRef } from "../automation";
import { playlistHost } from "./host";
import { startOffsetOf, type EventOptions } from "./options";
import type { PlaylistBeats } from "./beatCallbacks";
import { openInstanceSubmix, openLevelSubmix, resolveBus } from "./instanceSubmix";
import { clockOver, type MusicalClock, type MusicalSource } from "./musical";
import type { SampleFacts } from "./sampleFacts";
import { resolveBody, resolveEntry } from "./nodes";
import type { Ctx, DynGain, GeneratorPlay, LiveNode, LoopRun, NodeHost, PendingSwitchChange, PVoice, SpatialPlan } from "./liveNode";
import { QuantizedLanes } from "./quantizedLanes";
import { ByCurves, type LiveSlice } from "./byCurves";
import { LocalParameters, ZONE_DEPTH_PARAMETER } from "./localParameters";
import { PauseClock } from "./pauseClock";
import { InstanceEvents } from "./instanceEvents";
import { InstanceStingers, type StingerOutcome } from "./instanceStingers";
import { InstanceSpatial, listenerPosition } from "./instanceSpatial";
import { VoiceLevels } from "./voiceLevels";
import { playGeneratorVoice, playSampleVoice, setGeneratorVoiceParams, type StartHost } from "./voiceStarts";
import { endLoop, setLoopActive } from "./sampleLoops";
import { resolveLineEntry, type HeardLine } from "./lineEntry";

/** Options for `Audio.play` of a playlist: the event options (ADR 0158 §5), plus what the engine's components add. */
export interface PlaylistOptions extends EventOptions {
  /** @internal The node that plays it (debug rows' Source column, the test-scene readout). */
  owner?: string;
  /** @internal ADR 0435: the request the capture's "Why it played" names ("AudioSource", "AudioZone"; absent: "Audio.play"). */
  trigger?: string;
  /** @internal ADR 0435: the node the request is for (a component's, a line's), for the capture; absent: the running behaviour's. */
  triggerNode?: GameObject | null;
  /** @internal ADR 0347: an `AudioZone` plays it, so it has the built-in local parameter `zoneDepth` (0..1). */
  zone?: boolean;
  /**
   * @internal ADR 0347: an `AudioZone` heard `inside` plays it: a playlist with no spatial block is positioned all the
   * same (no distance loss), so the zone can place it around the listener in its bus's bed.
   */
  zoneInside?: boolean;
}

/** What an instance needs of its system. */
export interface InstanceSystem {
  random(world: number): number;
  pickState(world: number, key: string): PickState;
  schedule(at: number, instance: PlaylistInstance, run: () => void): void;
  /** ADR 0362 §1: removes and returns `instance`'s timers (it paused; it schedules them again, later, when it resumes). */
  takeTimers(instance: PlaylistInstance): { at: number; run: () => void }[];
  noteLateStart(instance: PlaylistInstance): void;
  retire(instance: PlaylistInstance): void;
  noteParameter(name: string, def: ParameterDef, value: number, instance: number | null): void;
  /** A stinger trigger's outcome (`Audio.debug().musicTotals.stingers`, summed over the session). */
  noteStinger(outcome: StingerOutcome): void;
}

/** The stop fade when the game names none (ADR 0343: "stop fades everything over 120 ms"). */
export const STOP_FADE_SECONDS = 0.12;
/** A paused voice stopped before its hold fades no longer than this short of the hold, so its fade ends first. */
const PAUSE_STOP_MARGIN = 0.01;
/** The core's 5 ms fade a mixed voice makes into its hold (`core/voices.ts`). */
const MIX_HOLD_FADE = 0.005;

export class PlaylistInstance implements NodeHost {
  /** Every voice it started, in order (fading ones too, until the instance ends). */
  readonly voices: PVoice[] = [];
  private root: LiveNode | null = null;
  stopped = false;
  released = false;
  /** When it was accepted (the gate's clock) and the listener distance it was steal-ranked by. */
  readonly startedAt: number;
  lateStarts = 0;
  /** Timers waiting (a pending start keeps the instance alive). */
  pending = 0;
  readonly musical: MusicalClock = clockOver(() => this.musicalSource());
  /**
   * ADR 0354 §3, §5: why the last sample or line it picked played nothing (`missingLanguage`, `unknownLine`, or a
   * dialogue event's refusal); null when every pick played.
   */
  refusal: AudioReason | null = null;
  /** ADR 0354 §5: the line its last line entry played (key, file and language), for the line handle; null before one. */
  heardLine: HeardLine | null = null;
  /** `NodeHost.startOffset`: the play's offset while `start` resolves the tree, else 0. */
  startOffset = 0;
  /** `NodeHost.submixedEffects`: the root's effects when they run on the instance's submix. */
  submixedEffects: readonly Effect[] | null = null;

  /** The handle's `fade` and `AudioSource.volume`, as one more dynamic gain. */
  private readonly fadeGain: DynGain = { gain: 1 };
  private fadeRamp: { from: number; to: number; t0: number; seconds: number } | null = null;
  private rootCtx: Ctx | null = null;

  private readonly locals: LocalParameters;
  private readonly pauseClock = new PauseClock();
  private readonly events: InstanceEvents;
  private readonly stingers: InstanceStingers;
  private readonly place: InstanceSpatial;
  /** ADR 0350: the instance's beat-quantised automation lanes (`quantizedLanes.ts`). */
  private readonly quant = new QuantizedLanes(this);
  /** ADR 0362 §5: the slices of the lanes that follow a second parameter (`byCurves.ts`). */
  private readonly byCurves: ByCurves;
  private readonly levels: VoiceLevels;
  private readonly starts: StartHost;

  constructor(
    private readonly sys: InstanceSystem,
    readonly asset: PlaylistAsset,
    readonly path: string,
    readonly world: number,
    readonly group: number,
    private readonly options: PlaylistOptions,
    startedAt: number,
  ) {
    this.startedAt = startedAt;
    const host = playlistHost();
    this.locals = new LocalParameters(asset, path, group, host, options.zone === true, options.parameters);
    // ADR 0347: an inside zone's playlist is positioned even without a spatial block, so its interior is heard in the bed.
    this.place = new InstanceSpatial(asset, options, () => listenerPosition(world));
    this.events = new InstanceEvents({ path, clock: () => this.clock(), heard: (t) => this.heard(t), musicalSource: () => this.musicalSource() });
    this.stingers = new InstanceStingers({
      asset, path, musical: this.musical,
      clock: () => this.clock(),
      startOf: (at) => this.startOf(at),
      play: (entry, at, where) => resolveEntry(this, entry, { ...this.rootCtx!, at, depth: 1 }, where, 0),
      noteStinger: (outcome) => this.sys.noteStinger(outcome),
    });
    this.byCurves = new ByCurves({
      path: () => this.path,
      param: (name) => this.param(name),
      // Its lent curves stay while any voice of the instance may still sound (a faded stop rings on).
      alive: () => !this.stopped || this.voices.some((v) => v.voice.alive ?? v.voice.playing),
    });
    const sink = (): AutomationSink => playlistHost().automation;
    this.levels = new VoiceLevels({
      world, group, options, priority: asset.playback.priority, spatial: this.place, quant: this.quant, pause: this.pauseClock,
      startOf: (at) => this.startOf(at),
      curveId: (c) => this.curveId(c),
      sink,
    }, this.voices, options.pitch);
    const self = this;
    this.starts = {
      levels: this.levels, group,
      get untilStopped() { return self.untilStopped; },
      get startOffset() { return self.startOffset; },
      random: () => this.random(),
      curveId: (c) => this.curveId(c),
      paramRef: (name) => this.paramRef(name),
      param: (name) => this.param(name),
      schedule: (at, run) => this.schedule(at, run),
      refuse: (reason) => { this.refusal = reason; },
      sink,
      clipLength: (p) => playlistHost().clipLength(p),
    };
  }

  get untilStopped(): boolean { return this.asset.playback.plays === "untilStopped"; }

  // --- the handle's surface ---------------------------------------------------------------------------------------

  /** No side effects: an ended instance is retired by its system. */
  get playing(): boolean {
    if (this.stopped) return false;
    if (this.untilStopped && !this.released) return true;
    if (this.pending > 0) return true;
    if (this.stingers.sounding) return true;
    return this.root !== null && this.root.sounding;
  }

  /** Any voice still alive (a fading one counts). */
  get hasVoices(): boolean {
    for (const v of this.voices) if (v.voice.alive ?? v.voice.playing) return true;
    return false;
  }

  get voiceCount(): number {
    let n = 0;
    for (const v of this.voices) if (v.voice.playing && !v.leaving) n++;
    return n;
  }

  /** A level estimate for `stealQuietest`: the loudest playing voice's base volume. */
  get loudness(): number {
    let g = 0;
    for (const v of this.voices) if (v.voice.playing && !v.leaving) g = Math.max(g, v.base.volume);
    return g;
  }

  /** Null while any voice is audible; else the first voice's reason, else why a sample or line it picked played nothing. */
  get reason(): AudioReason | null {
    let first: AudioReason | null = null;
    for (const v of this.voices) {
      const voice = v.voice;
      if (!voice.playing && voice.reason === null) continue;
      if (voice.reason === null && voice.playing) return null;
      first ??= voice.reason;
    }
    return first ?? (this.voiceCount === 0 ? this.refusal : null);
  }

  get panner(): AudioPanner | null {
    for (const v of this.voices) if (v.voice.playing && v.voice.panner) return v.voice.panner;
    return null;
  }

  get occlusion(): number {
    let g = 1;
    for (const v of this.voices) if (v.voice.playing) g = Math.min(g, v.voice.occlusion ?? 1);
    return g;
  }

  /** Spatial: where it plays (null for a flat playlist). */
  get position(): Vec3Like | null { return this.place.spatial ? this.place.where : null; }
  set position(p: Vec3Like | null) {
    if (!this.place.moveTo(p)) return;
    const pos = this.place.where!;
    for (const v of this.voices) if (v.voice.playing && !v.leaving && v.positioned) v.voice.setPosition(pos);
  }

  /** Whether its voices are positioned (the playlist has a spatial block). */
  get spatial(): boolean { return this.place.spatial; }

  /**
   * Listen for `type` markers passing: sequence `cue` and `exit` markers, and the Cue, Exit and Hit markers of the samples
   * it plays, reported from the planned playhead or voice position on the first frame whose heard clock has passed them.
   */
  onMarker(type: AudioMarkerType, fn: (e: AudioMarkerEvent) => void): () => void {
    return this.events.onMarker(type, fn);
  }

  /** The beat and bar callbacks (`handle.onMusic`), made on first use with the instance's public handle. */
  musicCallbacks(handle: MusicEventHandle): PlaylistBeats {
    return this.events.musicCallbacks(handle);
  }

  /** An `AudioSource` plays it: its node's behaviours hear the markers, beats and bars (`handle`: what `e.handle` carries). */
  attachSource(source: Component, handle: MusicEventHandle): void {
    this.events.attachSource(source, handle);
  }

  /** The musical clock of what the instance plays now (`handle.music`, stingers), null without one. */
  musicalSource(): MusicalSource | null {
    return this.stopped ? null : this.root?.musicalSource() ?? null;
  }

  // --- stingers (ADR 0343 "Stingers") ----------------------------------------------------------------------------

  /** Stinger outcomes since the instance started (`Audio.debug().music[].stingers`). */
  get stingerCounts(): Record<StingerOutcome, number> { return this.stingers.counts; }

  /** The stingers accepted and still to end: each one's name and heard start. */
  stingersQueued(): readonly { readonly name: string; readonly at: number }[] {
    return this.stingers.queued();
  }

  /** The Switch change waiting for its boundary below, null when none. */
  pendingChange(): PendingSwitchChange | null {
    return this.stopped ? null : this.root?.pendingChange() ?? null;
  }

  /** Fires the stinger named `name` (`instanceStingers.ts`). True when it was accepted. */
  trigger(name: string): boolean {
    if (this.stopped) return false;
    return this.stingers.trigger(name);
  }

  start(): void {
    const sink = playlistHost().automation;
    this.locals.sendAll(sink);
    const a = this.asset;
    const optionAt = this.options.at !== undefined && Number.isFinite(this.options.at) ? this.options.at : null;
    const delay = a.playback.delay;
    const ctx: Ctx = {
      at: delay > 0 ? this.startOf(optionAt) + delay : optionAt,
      props: rootProps(),
      bus: this.options.bus,
      bindings: [],
      timeCurves: [],
      dyn: [this.fadeGain],
      chain: [this.path],
      depth: 0,
      fadeIn: 0,
      spatial: null,
      where: this.path,
    };
    // ADR 0345: the instance's own effects run on a submix of its voices on its bus, when the backend has one free.
    const submix = openInstanceSubmix(this.group, a, this.options.bus, this.path);
    this.submixedEffects = submix?.effects ?? null;
    if (submix?.root) ctx.submix = submix.root;
    this.rootCtx = ctx;
    // `EventOptions.offset`: what this resolve starts begins as if that much had played (`playSample`, `SequenceNode`).
    this.startOffset = startOffsetOf(this.options.offset, `Audio.play("${this.path}")`);
    try { this.root = resolveBody(this, a, ctx, this.path, this.path); } finally { this.startOffset = 0; }
  }

  /** `NodeHost.resolveBus`: the mixer bus a level's output resolves to (what `clipRequest` plays its voices on). */
  resolveBus(bus: string | undefined): string {
    return resolveBus(bus);
  }

  /** `NodeHost.levelSubmix` (ADR 0345 levels, ABI 4.9): a submix of this instance's own for one of its levels. */
  levelSubmix(key: string, effects: readonly Effect[], bus: string, parent: SubmixLevel | null, where: string): SubmixLevel | null {
    return this.stopped ? null : openLevelSubmix(this.group, key, effects, bus, parent, where);
  }

  stop(fadeSeconds = STOP_FADE_SECONDS): void {
    if (this.stopped) return;
    this.stopped = true;
    const hold = this.pauseClock.drop();
    if (hold !== null) {
      // ADR 0362 §1: a paused playback is silent (or about to hold): its voices end at once, or fade out before the hold.
      const left = hold - playlistHost().clock() - MIX_HOLD_FADE - PAUSE_STOP_MARGIN;
      fadeSeconds = left > 0 ? Math.min(Math.max(0, fadeSeconds), left) : 0;
      for (const v of this.voices) if (v.leaving && (v.voice.alive ?? v.voice.playing)) v.voice.stop(0);
    }
    this.root?.stop(Math.max(0, fadeSeconds));
    this.stingers.stop(Math.max(0, fadeSeconds));
    for (const v of this.voices) if (!v.leaving) { v.leaving = true; v.voice.stop(fadeSeconds); }
    this.events.clear();
    this.sys.retire(this);
  }

  release(): void {
    if (this.released || this.stopped) return;
    this.released = true;
    this.root?.release();
    this.stingers.release();
  }

  /** Eases the fade gain to `to` (clamped to 0..4) over `seconds`; a non-finite `to` is ignored (ADR 0588: an `AudioSource` volume of NaN). */
  fade(to: number, seconds: number): void {
    if (!Number.isFinite(to)) return;
    const target = Math.min(4, Math.max(0, to));
    if (!(seconds > 0)) { this.fadeRamp = null; this.fadeGain.gain = target; this.levels.apply(this.clock()); return; }
    this.fadeRamp = { from: this.fadeGain.gain, to: target, t0: this.clock(), seconds };
  }

  // --- pause (ADR 0362 §1) -----------------------------------------------------------------------------------------

  get paused(): boolean { return this.pauseClock.paused; }

  /** The instance's time at heard time `t`: held from the pause's hold until the resume continues, then on. */
  localTime(t: number): number {
    return this.pauseClock.localTime(t);
  }

  /** The heard time of instance time `t` (what the public API reports: markers, the musical clock). */
  heardTime(t: number): number {
    return this.pauseClock.heard(t);
  }

  /** `NodeHost.heard`: the heard time instance time `t` is sent with. */
  heard(t: number): number {
    return this.pauseClock.heard(t);
  }

  /**
   * Holds the playback: its voices hold at one heard time, the earliest stampable one (a voice planned to start later
   * holds from its start, and what was stamped past the hold waits with it), its timers wait and its tree isn't updated
   * until `resume`.
   */
  pause(): void {
    if (this.stopped || this.pauseClock.paused) return;
    const host = playlistHost();
    const earliest = host.horizon() ?? host.clock();
    const at = this.pauseClock.pause(earliest, this.sys.takeTimers(this));
    for (const v of this.voices) if (v.voice.alive ?? v.voice.playing) v.voice.pause(at);
  }

  /**
   * Continues a paused playback where it held, at the earliest stampable time: every voice continues there (one that
   * hadn't started starts as much later as the pause lasted), the timers move on by the time held, voice-time curves are
   * bound that much later, and the parameters changed meanwhile reach the tree.
   */
  resume(): void {
    if (this.stopped) return;
    const host = playlistHost();
    const at = this.pauseClock.continueTime(host.horizon() ?? host.clock());
    if (at === null) return;
    const { held, timers, parameters } = this.pauseClock.resume(at);
    this.levels.resume(at, held);
    for (const t of timers) this.sys.schedule(t.at, this, t.run);
    for (const name of parameters) this.onParameter(name, false);
  }

  setPitch(ratio: number): void {
    if (this.stopped) return;
    if (this.levels.setPitch(ratio)) this.levels.apply(this.clock());
  }

  // --- parameters --------------------------------------------------------------------------------------------------

  /**
   * The handle's `setParameter`. A stopped instance takes none (ADR 0524): its group goes back to the host once its voices
   * end and a newer instance can take it, so a stale handle's write would reach that instance's slot. Like the event
   * handle's members once its voice has stopped, it is a silent no-op.
   */
  setParameter(name: string, value: number | string): void {
    if (this.stopped) return;
    const l = this.locals.set(name, value);
    if (!l) return;
    this.sys.noteParameter(name, l.def, l.value, this.group);
    this.locals.send(l, playlistHost().automation);
    this.onParameter(name, false);
  }

  getParameter(name: string): number | string | undefined {
    return this.locals.get(name);
  }

  parameterValues(): Record<string, number | string> {
    return this.locals.all();
  }

  /** The parameter values in one record this instance reuses (refilled per call): for per-keyframe readers. */
  parameterValuesShared(): Readonly<Record<string, number | string>> {
    return this.locals.allShared();
  }

  /** A parameter changed (local, or a global one the instance doesn't shadow). */
  onParameter(name: string, global: boolean): void {
    if (this.stopped || (global && this.locals.has(name))) return;
    if (this.pauseClock.paused) { this.pauseClock.holdParameter(name); return; }
    this.root?.onParameter(name);
    this.quant.onParameter(name);
    this.byCurves.onParameter(name);
  }

  /**
   * ADR 0347: the `zoneDepth` parameter an `AudioZone` sets each frame (0 at the edge, 1 at the centre), when the instance
   * has it (a zone's instance always does).
   */
  setZoneDepth(depth: number): void {
    if (!this.locals.has(ZONE_DEPTH_PARAMETER)) return;
    this.setParameter(ZONE_DEPTH_PARAMETER, Math.min(1, Math.max(0, Number.isFinite(depth) ? depth : 0)));
  }

  /**
   * @internal ADR 0347: the `AudioZone` playing this instance, each frame: the spread its voices have (degrees; null gives
   * the playlist's own back) and whether they are heard in their bus's bed (inside the zone). Applied with the frame's
   * attenuation update.
   */
  setZoneSpatial(spread: number | null, bed: boolean): void {
    this.place.setZone(spread, bed);
  }

  // --- the frame ---------------------------------------------------------------------------------------------------

  /** Once per frame. */
  update(dt: number): void {
    if (this.stopped) return;
    const now = this.clock();
    if (this.fadeRamp) {
      const r = this.fadeRamp;
      const u = Math.min(1, (now - r.t0) / r.seconds);
      this.fadeGain.gain = r.from + (r.to - r.from) * u;
      if (u >= 1) this.fadeRamp = null;
    }
    // ADR 0362 §1: a paused tree plans nothing more (its stamps would land past the hold).
    if (!this.pauseClock.paused) {
      this.root?.update(now, dt);
      this.stingers.update(now, dt);
    }
    this.events.update(now, dt);
    this.place.update(this.voices);
    this.levels.apply(now);
    // A long run (a continuous Queue) drops the voices that have gone for good.
    if (this.voices.length > 64) {
      let w = 0;
      for (const v of this.voices) if (v.voice.alive ?? v.voice.playing) this.voices[w++] = v;
      this.voices.length = w;
    }
  }

  /** The backend changed: locals, bindings and loops again, for voices still playing. */
  resend(): void {
    if (this.stopped) return;
    this.locals.sendAll(playlistHost().automation);
    this.levels.resend();
  }

  // --- NodeHost ----------------------------------------------------------------------------------------------------

  random(): number { return this.sys.random(this.world); }
  pickState(key: string): PickState { return this.sys.pickState(this.world, key); }
  /** The instance's clock (ADR 0362 §1): the heard clock less the time it has been held. */
  clock(): number { return this.localTime(playlistHost().clock()); }
  startOf(at: number | null): number {
    if (at !== null) return at;
    const h = playlistHost().horizon();
    return h !== null ? this.localTime(h) : this.clock();
  }
  curveId(curve: Curve): number | null { return playlistHost().curveId(curve); }
  byCurve(main: Curve, by: CurveBy, key?: string, pre?: (c: Curve) => Curve): LiveSlice { return this.byCurves.slice(main, by, key, pre); }
  param(name: string): { value: number; def: ParameterDef } | null { return this.locals.param(name); }
  paramRef(name: string): ParamRef | null { return this.locals.paramRef(name); }

  schedule(at: number, run: () => void): void {
    this.pending++;
    const wrapped = (): void => {
      this.pending--;
      if (!this.stopped) run();
    };
    // ADR 0362 §1: a timer set while paused waits with the others.
    if (this.pauseClock.paused) this.pauseClock.holdTimer(at, wrapped);
    else this.sys.schedule(this.heard(at), this, wrapped);
  }

  noteLateStart(): void { this.sys.noteLateStart(this); }

  spatialOf(body: PlaylistBody, parent: SpatialPlan | null): SpatialPlan | null { return this.place.planFor(body, parent); }

  emitMarker(e: AudioMarkerEvent): void { this.events.emitMarker(e); }

  trackMarkers(v: PVoice, facts: SampleFacts, from: number): void { this.events.trackMarkers(v, facts, from); }

  /** `NodeHost.lineSample` (ADR 0354 §5, 0355 §3): the line a line entry plays now (`lineEntry.ts`); null, with `refusal` saying why. */
  lineSample(entry: LineEntry, _ctx: Ctx): SampleEntry | null {
    const r = resolveLineEntry(entry, {
      path: this.path,
      lineOption: this.options.line,
      parameter: (name) => this.getParameter(name),
      random: () => this.random(),
      clock: () => this.clock(),
    });
    if ("refusal" in r) { this.refusal = r.refusal; return null; }
    this.heardLine = r.line;
    return r.sample;
  }

  /** Plays one sample entry below `ctx` (`voiceStarts.ts`). */
  playSample(entry: SampleEntry, ctx: Ctx, loopOverride?: LoopRun | null): PVoice | null {
    return this.stopped ? null : playSampleVoice(this.starts, entry, ctx, loopOverride);
  }

  /** ADR 0360 §5 (G3): plays one generator voice below `ctx` (`voiceStarts.ts`). */
  playGenerator(play: GeneratorPlay, ctx: Ctx): PVoice | null {
    return this.stopped ? null : playGeneratorVoice(this.starts, play, ctx);
  }

  /** ADR 0360 §5: a playing generator voice's parameters change (hot reload), through the backend's `generators`. */
  setGeneratorParams(v: PVoice, params: ReadonlyMap<number, number>, seconds: number): void {
    if (this.stopped || v.leaving) return;
    setGeneratorVoiceParams(v, params, seconds);
  }

  endLoop(v: PVoice): void { endLoop(playlistHost().automation, v); }

  setLoopActive(v: PVoice, active: boolean): void { setLoopActive(playlistHost().automation, v, active, this.released); }
}
