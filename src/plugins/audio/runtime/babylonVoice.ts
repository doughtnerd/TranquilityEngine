// One voice of the Babylon fallback (ADR 0157 BB1; split out of `babylonBackend.ts` by ADR 0508): a `StaticSound` (decoded
// once per URL, shared by every voice) or, for `stream` clips, a `StreamingSound`. `play` is synchronous but creating the
// sound is not, so the voice records its setters and applies them when the sound is ready (the pattern of `PendingVoice`
// in `pendingBackend.ts`). What it needs of the backend is `BabylonVoiceHost`; the sounds come from `babylonLive.ts`.
// A music member (api-and-models §8) adds its start and loop frames, a stamped start and shaped fades on timers.
import type { AudioParameterRampShape } from "@babylonjs/core/AudioV2/audioParameter";
import type { StaticSound } from "@babylonjs/core/AudioV2/abstractAudio/staticSound";
import type { StaticSoundBuffer } from "@babylonjs/core/AudioV2/abstractAudio/staticSoundBuffer";
import type { Vec3Like } from "../../../engine/core/math";
import { NULL_PROFILE_SINK, type ProfileSink, type ProfileStopReason } from "./mix/profileSink";
import { mixer, type AudioReason, type AudioVoice, type Attenuation, type ListenerPose, type PlayRequest, type ShapedFade, type ShapedParams, type VoiceSpatialOptions } from "./backend";
import { dopplerPlaybackRate, filterIsActive, occludedVolume, spatialParams, spatialSoundOptions, webAudioVector } from "./babylonMapping";
import { DEFAULT_ROLLOFF_ATTENUATION, spatialViewFlags, type DistanceEffect } from "./core/spatial";
import { encodeVoiceId } from "./core/ids";
import { wrapPosition } from "./core/loopRegions";
import { warnOnce } from "./core/handle";
import { loadFileLoopPoints, onLoopPoints } from "./loopPoints";
import { fadeLawWeight } from "./fadeLaw";
import { fadeDuration, fadeGain, stopFadeSeconds, voicePitch, voiceVolume } from "./voiceArgs";
import { ambisonicW, busNode, generatorBuffer, staticBuffer, type Live, type Sound } from "./babylonLive";
import type { ViewRows, ViewVoice } from "./babylonSpatialView";
import { onceWarner } from "../../../engine/core/onceWarnings";

/** What a voice needs of the backend (`BabylonBackend` provides it). */
export interface BabylonVoiceHost {
  /** The capture's event sink (the null object while no recorder runs). */
  readonly profile: ProfileSink;
  /** The engine once it exists. */
  readonly live: Live | null;
  /** The page's context (generator renders and ambisonic decodes use it), null before it exists. */
  readonly context: AudioContext | null;
  /** The spatial view's slots: a voice takes one at play (-1 when full) and the slot's generation names it. */
  readonly slots: { alloc(voice: BabylonVoice): number; readonly gen: ArrayLike<number> };
  /** The engine, created on first use; null when it couldn't start (every voice then fails). */
  ready(): Promise<Live | null>;
  /** A bus name's `busRef` for the capture. */
  busRef(bus: string): number;
  /** `maxVoices` of a bus, or null. */
  cap(bus: string): number | null;
  /** The context's sample rate (file frames to seconds). */
  rate(): number;
  /** The voice ended: the backend forgets it and frees its slot. */
  forget(voice: BabylonVoice): void;
  /** Stops the oldest voices on `bus` over its `maxVoices`, never `keep`. */
  enforceCap(bus: string, keep: BabylonVoice): void;
  /** K0 `AudioVoice.setVelocity` for the voice `id` names. */
  setVelocity(id: number, v: Vec3Like | null): void;
}

const RAMP = "linear" as AudioParameterRampShape;
/** Ids of voices past the slot table (no Doppler or occlusion for them): generation 0, so no pass binds them. */
let overflowId = 1;
const flatStreamWarnings = onceWarner({ prefix: "[myco] " });
/**
 * The fallback plays a `stream` clip as HTML5 audio (a `StreamingSound`), which it keeps flat: its position and
 * attenuation are dropped, with one warning per asset. (On the core a streamed clip is a full voice: spatial too.)
 */
export function warnFlatStream(path: string): void {
  flatStreamWarnings(path, `"${path}" streams, which the Babylon audio fallback plays as HTML5 audio and can't make spatial; it plays flat. Turn off "stream" in its import settings for positional sound there.`);
}

/**
 * What a music member adds to a plain play (api-and-models §8): the file frames it starts and loops at, the silent start
 * of a stamped fade-in, and the group's hook for the member's end. Frames become seconds at the context's rate once the
 * engine exists.
 */
export interface VoiceMusic {
  startFrame: number;
  loopStartFrame: number;
  /** 0: the file's end. */
  loopEndFrame: number;
  fadeZero: boolean;
  onEnd: (voice: BabylonVoice) => void;
}

/** A non-linear shaped fade runs as at most this many linear `setVolume` ramps, each at least `SHAPED_STEP_MIN_SECONDS` long. */
const SHAPED_STEPS = 8;
const SHAPED_STEP_MIN_SECONDS = 0.03;
/** A music start later than this after its stamp counts as late, seconds. */
export const MUSIC_LATE_SECONDS = 0.002;

export class BabylonVoice implements AudioVoice, ViewVoice {
  /** `(gen << 16) | slot` in the backend's spatial table (so `AudioSource._voiceId` binds the occlusion pass), or a generation-0 id past it. */
  readonly id: number;
  /** The slot in the spatial view, -1 past the table. */
  readonly slot: number;
  /** The clip plays as a `StreamingSound`: not for an ambisonic clip, which always decodes (§8). */
  private readonly stream: boolean;
  /** Main's occlusion gain (1 open) and the one `applyVolume` last put on the sound. */
  private occGain = 1;
  private appliedOcc = 1;
  /** Main's Doppler factor (1 none), decoded clips only. */
  private dopplerFactor = 1;
  /** The fallback has no stealing, virtual or locked voices (api-and-models 1 "Fallback backend"); only a failed load shows. */
  reason: AudioReason | null = null;
  private ended = false;
  /** ADR 0171 (Bb1): the voice left through `voiceSteal`, which stands in for its `voiceStop`. */
  private stolen = false;
  private bus: string;
  private volume: number;
  /** The fade's target gain, and the gain the sound has now (they differ until `applyVolume` runs). */
  private gain = 1;
  private appliedGain = 1;
  private rampSeconds = 0;
  private pitch: number;
  private attenuation: Attenuation | null;
  private position: Vec3Like | null;
  private paused = false;
  /** ADR 0615: held by its World's gate (held, activating or paused World), apart from its own `pause()`. */
  private gated = false;
  /** ADR 0615: the gate's ramp to silence, then the pause. */
  private gateTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private sound: Sound | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** ADR 0158 §4: the loop region and flag asked for (by `setLoop` or the clip's loop points), applied when the sound is ready. */
  private region: { start: number; end: number } | null = null;
  private looping: boolean;
  /** E4.5: the wait for the clip's loop points, until they arrive or the voice ends. */
  private unsubPoints: (() => void) | null = null;
  /** True once a `setLoop` (an event's) set the region: the clip's own points don't override it. */
  private regionSet = false;
  /** True while the region is the clip's own points (their end is clamped to the buffer; an event's isn't). */
  private regionIsFile = false;
  /** The sound's length in seconds once its buffer is loaded (a loop end is clamped to it). */
  private duration = Number.POSITIVE_INFINITY;
  /** Where playback starts in the file, seconds: a music member's start frame (converted at load), or a `seek` before the start. */
  private startOffset = 0;
  /** Music member: the context time the sound was put on (the stamp's time when on time), null before. */
  private startedAtTime: number | null = null;
  /** A streamed music member waits for its stamp on a timer (a `StreamingSound` has no `waitTime`). */
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pending steps and the end of a shaped fade (the `fade` ramp). */
  private readonly shapedTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Pending steps of a stamped params ramp (the stem's own gain, a second factor beside `fade`). */
  private readonly paramTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Music: the stem's own gain (quantised automation, solo), a factor of the voice's volume beside `fade`. */
  private param = 1;
  private appliedParam = 1;
  /** ADR 0162 §1.2: the request's `occlusion` switch and `dopplerLevel`, as `setSpatialOptions` last changed them. */
  private occlusionOn: boolean;
  private dopplerLevel: number;

  constructor(private readonly host: BabylonVoiceHost, private readonly req: PlayRequest, private readonly music?: VoiceMusic) {
    this.stream = req.stream && req.ambisonic !== true;
    this.slot = host.slots.alloc(this);
    this.id = this.slot >= 0 ? encodeVoiceId(this.slot, host.slots.gen[this.slot]!) : overflowId++ & 0xffff || 1;
    this.bus = req.bus;
    this.volume = req.volume ?? 1;
    this.pitch = req.pitch ?? 1;
    this.looping = req.loop;
    this.occlusionOn = req.occlusion !== false;
    this.dopplerLevel = req.dopplerLevel ?? 0;
    // `PlayRequest.offset`: where playback starts in the file (a loop wraps it once the buffer's length is known, `seek`).
    if (req.offset !== undefined && Number.isFinite(req.offset) && req.offset > 0) this.startOffset = req.offset;
    if (music?.fadeZero) {
      this.gain = 0;
      this.appliedGain = 0;
    }
    // E4.5 (ADR 0158 §4): a plain looping clip or stream loops its sidecar's or file's loop points; they are read
    // from the file once per path (`loadFileLoopPoints`) and applied when known (`pointsArrived`).
    if (req.loop && !music && !(req.group && req.group > 0) && !req.generator) {
      this.unsubPoints = onLoopPoints(req.path, (p) => this.pointsArrived(p));
      void loadFileLoopPoints(req.path, req.url);
    }
    const flat = req.stream && (req.attenuation !== undefined || req.position !== undefined);
    if (flat) warnFlatStream(req.path);
    // §8: an ambisonic clip plays its W channel as plain mono: no position, no distance, no rotation.
    const ambisonic = req.ambisonic === true;
    if (ambisonic) warnOnce(`babylon-ambisonic:${req.path}`, `"${req.path}" is an ambisonic clip; the Babylon audio fallback plays its W channel as mono, unrotated (ADR 0162).`);
    if (filterIsActive(req.filter) || (req.aux && req.aux.level > 0)) warnOnce(`babylon-fx:${req.path}`, `"${req.path}" asks for a ${filterIsActive(req.filter) ? "filter" : "aux send"}, which the Babylon audio fallback skips (ADR 0162).`);
    this.attenuation = flat || ambisonic ? null : (req.attenuation ?? null);
    this.position = !flat && !ambisonic && req.position ? { x: req.position.x, y: req.position.y, z: req.position.z } : null;
    mixer.voiceStarted(this.bus);
    // §5.6 voiceStart: the fallback starts a voice when it is asked (`atFrame` 0: at or before now), with no core flag bits.
    if (host.profile !== NULL_PROFILE_SINK) host.profile.voiceStart(this.id, req.path, host.busRef(this.bus), 0, 0, this.volume);
    void this.load();
  }

  /** @internal Bb1: the bus's `maxVoices` stopped this voice for `thief` (§5.6 voiceSteal, reason busMaxVoices). */
  _stolenBy(thief: BabylonVoice): void {
    if (this.ended) return;
    this.stolen = true;
    this.host.profile.voiceSteal(this.id, thief.id, "busMaxVoices");
    this.stop();
  }

  get playing(): boolean {
    return !this.ended;
  }

  /** @internal The event instance this voice belongs to, null for none (debug rows). */
  get event(): number | null {
    return this.req.group ? this.req.group : null;
  }

  /** @internal Debug row fields. */
  get row(): { clip: string; bus: string; gain: number; pitch: number } {
    return { clip: this.req.path, bus: this.bus, gain: this.volume * this.param * this.gain, pitch: this.pitch };
  }

  /** @internal The bus this voice counts on. */
  get busName(): string {
    return this.bus;
  }

  /** @internal Music: the context time the sound was put on, null while it hasn't started. */
  get _startedAt(): number | null {
    return this.startedAtTime;
  }

  /** @internal Music: the voice is done (ended, stopped or failed to load). */
  get _ended(): boolean {
    return this.ended;
  }

  /** @internal Ends the voice's bookkeeping once: the bus count drops and the backend forgets it. */
  private finish(reason: ProfileStopReason): void {
    if (this.ended) return;
    this.ended = true;
    // §5.6 voiceStop (a steal reports itself as the `voiceSteal`, as on the core, so it adds no stop of its own).
    if (!this.stolen) this.host.profile.voiceStop(this.id, reason);
    if (this.startTimer !== null) clearTimeout(this.startTimer);
    this.startTimer = null;
    if (this.gateTimer !== null) clearTimeout(this.gateTimer);
    this.gateTimer = null;
    for (const t of this.shapedTimers) clearTimeout(t);
    this.shapedTimers.clear();
    for (const t of this.paramTimers) clearTimeout(t);
    this.paramTimers.clear();
    this.music?.onEnd(this);
    this.unsubPoints?.();
    this.unsubPoints = null;
    mixer.voiceEnded(this.bus);
    this.host.forget(this);
  }

  private disposeSound(): void {
    const sound = this.sound;
    this.sound = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    try {
      sound?.dispose();
    } catch {
      /* already gone */
    }
  }

  private async load(): Promise<void> {
    let sound: Sound;
    try {
      const live = await this.host.ready();
      if (!live) {
        // The backend already warned that the engine can't start: no second warning per voice.
        if (!this.ended) {
          this.reason = "failed";
          this.finish("failed");
        }
        return;
      }
      if (this.ended) return;
      if (this.music) this.setMusicRegion();
      const cap = this.host.cap(this.bus);
      const options: Record<string, unknown> = {
        outBus: busNode(live, this.bus),
        volume: occludedVolume(this.volume * this.appliedParam, this.appliedGain, this.occGain),
        loop: this.req.loop,
        ...(cap !== null ? { maxInstances: cap } : {}),
      };
      this.appliedOcc = this.occGain;
      if (!this.stream) options.playbackRate = dopplerPlaybackRate(this.pitch, this.dopplerFactor);
      if (this.attenuation || this.position) Object.assign(options, spatialSoundOptions(spatialParams(this.attenuation ?? DEFAULT_ATTENUATION, mixer.audioSettings.spatial)));
      const name = `${this.req.path}#${this.id}`;
      if (this.stream) sound = await live.engine.createStreamingSoundAsync(name, this.req.url, options);
      else {
        // §8: an ambisonic clip is decoded with `decodeAudioData` and its channel 0 handed over as a mono `AudioBuffer`
        // (null: refused over the size limit, warned once; the voice fails quietly).
        // ADR 0360 §8: a generator plays its offline render (cached by patch and seed) as a clip.
        const buffer: StaticSoundBuffer | AudioBuffer | null = this.req.generator
          ? await generatorBuffer(live, this.host.context, this.req.generator)
          : this.req.ambisonic === true
            ? await ambisonicW(live, this.host.context, this.req.url, this.req.path)
            : await staticBuffer(live, this.req.url);
        if (buffer === null) {
          if (!this.ended) {
            this.reason = "failed";
            this.finish("failed");
          }
          return;
        }
        if (Number.isFinite(buffer.duration)) {
          live.durations.set(this.req.path, buffer.duration);
          this.duration = buffer.duration;
        }
        sound = await live.engine.createSoundAsync(name, buffer as StaticSoundBuffer, options);
      }
    } catch (e) {
      if (!this.ended) {
        console.warn(`[myco] audio: could not load "${this.req.path}": ${e instanceof Error ? e.message : String(e)}`);
        this.reason = "failed";
        this.finish("failed");
      }
      return;
    }
    if (this.ended) {
      try {
        sound.dispose();
      } catch {
        /* already gone */
      }
      return;
    }
    this.sound = sound;
    sound.onEndedObservable.add(() => {
      this.finish("ended");
      this.disposeSound();
    });
    if (this.position) this.applyPosition();
    if (this.region || this.looping !== this.req.loop) this.applyLoop();
    if (!this.paused && !this.gated) this.start();
    if (this.gain !== this.appliedGain || this.param !== this.appliedParam || this.occGain !== this.appliedOcc) this.applyVolume(this.rampSeconds);
  }

  /** Music: the member's start offset and loop region, from file frames at the context's rate. */
  private setMusicRegion(): void {
    const m = this.music;
    if (!m) return;
    const rate = this.host.rate();
    this.startOffset = Math.max(0, m.startFrame) / rate;
    if (this.req.loop) {
      this.region = { start: Math.max(0, m.loopStartFrame) / rate, end: Math.max(0, m.loopEndFrame) / rate };
      this.regionSet = true;
      this.regionIsFile = false;
      this.looping = true;
    }
  }

  /** E4.5: the clip's loop points are known (null: it has none, so it loops whole). Never overrides an event's `setLoop`. */
  private pointsArrived(p: { start: number; end: number } | null): void {
    this.unsubPoints = null;
    if (this.ended || this.regionSet || !p) return;
    this.region = { start: p.start, end: p.end };
    this.regionIsFile = true;
    if (this.sound) this.applyLoop();
  }

  private start(): void {
    const sound = this.sound;
    if (!sound || this.started) return;
    this.started = true;
    const live = this.host.live;
    // `at` is a time on the heard clock (`Audio.time`); Babylon takes seconds from now. Only decoded clips can wait.
    const wait = live && this.req.at !== undefined && Number.isFinite(this.req.at) ? this.req.at - live.engine.currentTime : 0;
    if (this.music) {
      const offset = this.startOffset > 0 ? { startOffset: this.startOffset } : {};
      if (!this.stream) {
        // Decoded: stamped through `waitTime` (§8).
        this.startedAtTime = (live?.engine.currentTime ?? 0) + Math.max(0, wait);
        (sound as StaticSound).play(wait > 0 ? { waitTime: wait, ...offset } : { ...offset });
      } else if (wait > MUSIC_LATE_SECONDS) {
        // Streamed: HTML5 audio can't wait, so a timer holds the start (best effort, unaligned).
        this.startTimer = setTimeout(() => {
          this.startTimer = null;
          if (this.ended) return;
          this.startedAtTime = this.host.live?.engine.currentTime ?? 0;
          sound.play(offset);
        }, wait * 1000);
      } else {
        this.startedAtTime = live?.engine.currentTime ?? 0;
        sound.play(offset);
      }
      return;
    }
    const offset = this.startOffset > 0 ? { startOffset: this.startOffset } : {};
    if (!this.stream && wait > 0) (sound as StaticSound).play({ waitTime: wait, ...offset });
    else sound.play(offset);
  }

  /**
   * ADR 0264 (§8): a shaped fade of this voice's `fade` ramp, on every voice (streamed ones ramp too, as HTML5 volume
   * steps). It starts at `f.at` (a timer, since a Babylon ramp starts when it is set) and runs `setVolume` ramps: one for
   * a linear law, up to eight for the others. It replaces a fade under way and starts from the fade gain as it is when it
   * begins. A timer that fires late joins the law at the phase the stamp's time implies, so the fade still ends when it
   * was planned to.
   */
  fadeShaped(f: ShapedFade): void {
    if (this.ended) return;
    this.startRamp(this.shapedTimers, f.at, () => this.runShaped(f, this.shapedTimers, "fade"));
  }

  /** ADR 0264, G-1 (§8): the voice's own gain ramp, stamped at `r.at` on a timer; the cutoff is skipped. */
  paramsShaped(r: ShapedParams): void {
    if (this.ended) return;
    if (r.lowpassHz !== undefined) warnOnce("babylon-music-lowpass", "a low-pass ramp on a voice is skipped by the Babylon audio fallback (api-and-models §8).");
    if (r.gain === undefined) return;
    const f: ShapedFade = { to: r.gain, seconds: r.seconds, law: r.law ?? "linear", ...(r.at !== undefined ? { at: r.at } : {}) };
    this.startRamp(this.paramTimers, r.at, () => this.runShaped(f, this.paramTimers, "param"));
  }

  private startRamp(timers: Set<ReturnType<typeof setTimeout>>, at: number | undefined, run: () => void): void {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    const live = this.host.live;
    const wait = at !== undefined && Number.isFinite(at) && live ? at - live.engine.currentTime : 0;
    if (wait > MUSIC_LATE_SECONDS) this.later(timers, run, wait);
    else run();
  }

  private later(timers: Set<ReturnType<typeof setTimeout>>, fn: () => void, seconds: number): void {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, seconds * 1000);
    timers.add(t);
  }

  private runShaped(f: ShapedFade, timers: Set<ReturnType<typeof setTimeout>>, which: "fade" | "param"): void {
    if (this.ended) return;
    const param = which === "param";
    const set = (v: number, seconds: number): void => {
      if (param) this.setParam(v, seconds);
      else this.setFade(v, seconds);
    };
    const from = param ? this.param : this.gain;
    const to = Math.min(4, Math.max(0, Number.isFinite(f.to) ? f.to : 1));
    const total = Math.max(0, Number.isFinite(f.seconds) ? f.seconds : 0);
    let u0 = f.startPhase !== undefined && Number.isFinite(f.startPhase) ? Math.min(1, Math.max(0, f.startPhase)) : 0;
    // A timer fires after its stamp: the fade joins the law where the stamp's time puts it.
    const live = this.host.live;
    if (total > 0 && f.at !== undefined && Number.isFinite(f.at) && live) {
      const late = live.engine.currentTime - f.at;
      if (late > MUSIC_LATE_SECONDS) u0 = Math.min(1, u0 + (late / total) * (1 - u0));
    }
    const remaining = total * (1 - u0);
    const at = (u: number): number => from + (to - from) * fadeLawWeight(f.law, u);
    if (remaining <= 0) {
      set(to, 0);
      if (f.stopAtEnd) this.stop();
      return;
    }
    if (u0 > 0) set(at(u0), 0);
    const steps = f.law === "linear" ? 1 : Math.max(1, Math.min(SHAPED_STEPS, Math.floor(remaining / SHAPED_STEP_MIN_SECONDS)));
    const dur = remaining / steps;
    const step = (i: number): void => {
      if (this.ended) return;
      set(i === steps ? to : at(u0 + ((1 - u0) * i) / steps), dur);
      if (i < steps) this.later(timers, () => step(i + 1), dur);
      else if (f.stopAtEnd) this.later(timers, () => this.stop(), dur);
    };
    step(1);
  }

  /** Music: ease the stem's own gain to `to` over `seconds` (a factor of the volume beside `fade`). */
  private setParam(to: number, seconds: number): void {
    if (this.ended) return;
    this.param = Math.min(4, Math.max(0, Number.isFinite(to) ? to : 1));
    if (this.sound) this.applyVolume(seconds);
    else this.rampSeconds = seconds;
  }

  /**
   * Put the loop region and flag on the sound. A streamed sound can't loop a region: it loops whole (warned once).
   * `looping` false is release: `loop` clears, the current pass finishes and the clip plays on to its end.
   */
  private applyLoop(): void {
    const sound = this.sound;
    if (!sound) return;
    const region = this.region;
    if (this.stream) {
      if (region && (region.start > 0 || region.end > 0)) warnOnce(`babylon-stream-loop:${this.req.path}`, `"${this.req.path}" streams, which the Babylon audio fallback can't loop by region; it loops whole.`);
    } else if (region) {
      const s = sound as StaticSound;
      s.loopStart = Math.max(0, region.start);
      // The TypeScript reader doesn't clamp to the file's length (the Rust decoder does).
      s.loopEnd = this.regionIsFile ? Math.min(Math.max(0, region.end), this.duration) : Math.max(0, region.end);
    }
    sound.loop = this.looping;
  }

  /** Put volume times the fade's gain on the sound, easing over `seconds` when it is above zero. */
  private applyVolume(seconds = 0): void {
    const sound = this.sound;
    if (!sound) return;
    this.appliedGain = this.gain;
    this.appliedParam = this.param;
    this.appliedOcc = this.occGain;
    this.rampSeconds = 0;
    const target = occludedVolume(this.volume * this.param, this.gain, this.occGain);
    if (seconds > 0) sound.setVolume(target, { duration: seconds, shape: RAMP });
    else sound.volume = target;
  }

  private applySpatial(): void {
    const sound = this.sound;
    if (!sound) return;
    const p = spatialParams(this.attenuation ?? DEFAULT_ATTENUATION, mixer.audioSettings.spatial);
    const s = sound.spatial;
    s.distanceModel = p.distanceModel;
    s.minDistance = p.minDistance;
    s.maxDistance = p.maxDistance;
    s.rolloffFactor = p.rolloffFactor;
    s.panningModel = p.panningModel;
  }

  private applyPosition(): void {
    const sound = this.sound;
    const p = this.position;
    if (!sound || !p) return;
    const s = sound.spatial;
    const w = webAudioVector(p);
    s.position.set(w.x, w.y, w.z);
    s.update();
  }

  /** @internal The bus nodes were rebuilt: connect to the new one. */
  _rebind(live: Live): void {
    if (this.sound && !this.ended) this.sound.outBus = busNode(live, this.bus);
  }

  /** ADR 0588: by the seam's rule (`voiceArgs.ts`): a non-finite volume is ignored, a negative one is 0. */
  setVolume(v: number): void {
    const volume = voiceVolume(v);
    if (this.ended || volume === null) return;
    this.volume = volume;
    this.applyVolume();
  }
  /** Ease the gain to `to` times the voice's volume; the arguments are read by the handle's rules (`voiceArgs.ts`, ADR 0508). */
  fade(to: number, seconds: number): void {
    if (this.ended) return;
    const gain = fadeGain(to, warnOnce);
    if (gain === null) return;
    this.setFade(gain, fadeDuration(seconds, warnOnce));
  }
  /** The fade ramp itself (a shaped fade's steps come here with values already in range). */
  private setFade(to: number, seconds: number): void {
    if (this.ended) return;
    this.gain = Math.min(4, Math.max(0, Number.isFinite(to) ? to : 1));
    if (this.sound) this.applyVolume(seconds);
    else this.rampSeconds = seconds;
  }
  /** Priority has no meaning here: nothing is stolen by priority. */
  setPriority(priority: number): void {
    void priority;
  }
  /** Streamed clips have no playback rate in Babylon; their pitch stays 1. */
  setPitch(rate: number): void {
    const pitch = voicePitch(rate); // ADR 0588: a non-finite rate is ignored, others clamped to the voice pitch range
    if (this.ended || pitch === null) return;
    this.pitch = pitch;
    const sound = this.sound;
    if (sound && !this.stream) (sound as StaticSound).playbackRate = dopplerPlaybackRate(pitch, this.dopplerFactor);
  }

  // --- ADR 0162 (K0, K4, §8): main's occlusion and Doppler results, and the source's velocity ---

  /** Gain only: `volume × occGain` through the sound's volume; the cutoff is dropped (one warning the first time a wall asks for one). */
  setOcclusion(gain: number, lpHz: number): void {
    if (this.ended) return;
    if (lpHz < 20000) warnOnce("babylon-occlusion-cutoff", "occlusion on the Babylon audio fallback only lowers the volume; its low-pass cutoff is dropped (ADR 0162).");
    const g = Number.isFinite(gain) ? Math.min(1, Math.max(0, gain)) : 1;
    if (g === this.occGain) return;
    this.occGain = g;
    if (this.sound) this.applyVolume();
  }

  /** Doppler multiplies a decoded clip's `playbackRate`; a stream plays flat as HTML5 audio and takes none. */
  setDopplerRate(factor: number): void {
    if (this.ended || this.stream) return;
    this.dopplerFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
    const sound = this.sound;
    if (sound) (sound as StaticSound).playbackRate = dopplerPlaybackRate(this.pitch, this.dopplerFactor);
  }

  /** The source's velocity from physics (`AudioSource.velocity`, Doppler). */
  setVelocity(v: Vec3Like): void {
    if (this.ended) return;
    this.host.setVelocity(this.id, v);
  }

  /** @internal Fills this voice's row of the spatial view (called by `collectSpatialVoices`); `listener` is the pose for the audibility estimate. */
  _fillView(view: ViewRows, i: number, listener: ListenerPose | null, distance: DistanceEffect): void {
    const pos = this.position;
    const ambisonic = this.req.ambisonic === true;
    const spatial = pos !== null && !ambisonic;
    const att = this.attenuation ?? DEFAULT_ATTENUATION;
    view.world[i] = this.req.world ?? 0;
    // ADR 0508: the core's rule (`spatialViewFlags`); every fallback voice is mixed and none sends to zones.
    view.viewFlags[i] = spatialViewFlags(pos !== null, ambisonic, true, this.occlusionOn, false);
    view.minDist[i] = att.minDistance;
    view.maxDist[i] = att.maxDistance;
    view.volume[i] = this.volume;
    view.dopplerLevel[i] = this.dopplerLevel;
    let a0 = this.volume * this.param * this.gain;
    if (pos) {
      view.posX[i] = pos.x;
      view.posY[i] = pos.y;
      view.posZ[i] = pos.z;
      if (listener) {
        const p = spatialParams(att, mixer.audioSettings.spatial);
        distance.model = p.distanceModel;
        distance.refDistance = p.minDistance;
        distance.maxDistance = p.maxDistance;
        a0 *= Math.max(0, distance.gain(Math.hypot(pos.x - listener.position.x, pos.y - listener.position.y, pos.z - listener.position.z)));
      }
    }
    view.audibility0[i] = a0;
  }
  setAttenuation(a: Attenuation): void {
    if (this.ended) return;
    if (this.stream) return warnFlatStream(this.req.path);
    this.attenuation = a;
    this.applySpatial();
    this.applyPosition();
  }
  setPosition(p: Vec3Like): void {
    if (this.ended) return;
    if (this.stream) return warnFlatStream(this.req.path);
    this.position = { x: p.x, y: p.y, z: p.z };
    this.applyPosition();
  }
  /** ADR 0158 §4 (seconds; `end` 0 is the clip's end). `looping` false releases the loop. */
  setLoop(start: number, end: number, looping: boolean): void {
    if (this.ended) return;
    this.region = { start: Number.isFinite(start) ? start : 0, end: Number.isFinite(end) ? end : 0 };
    this.regionSet = true;
    this.regionIsFile = false;
    this.looping = looping;
    this.applyLoop();
  }
  /**
   * ADR 0264: move to `seconds` of the sound. Before the sound has started it starts there; after, the sound restarts at
   * the offset (`currentTime`). A looping sound wraps the time into its loop region, otherwise it clamps to the clip's end.
   */
  seek(seconds: number): void {
    if (this.ended || !Number.isFinite(seconds)) return;
    let t = Math.max(0, seconds);
    // A loop wraps into its region (the core's rule, `wrapPosition`; a stream loops whole here), else the end clamps.
    const region = this.looping && !this.stream ? this.region : null;
    if (Number.isFinite(this.duration) && this.duration > 0) t = this.looping ? wrapPosition(t, region?.start ?? 0, region?.end ?? 0, this.duration) : Math.min(t, this.duration);
    const sound = this.sound;
    if (sound && this.started) sound.currentTime = t;
    else this.startOffset = t;
  }

  /**
   * ADR 0264 (§1.2, K4): Play edits of the source's M3 options. The fallback's Doppler and occlusion passes read the
   * `occlusion` switch and `dopplerLevel`; it has no sends or ambisonic rotation (warned at play) to change.
   */
  setSpatialOptions(o: VoiceSpatialOptions): void {
    if (this.ended) return;
    if (o.occlusion !== undefined) this.occlusionOn = o.occlusion;
    if (o.dopplerLevel !== undefined && Number.isFinite(o.dopplerLevel)) this.dopplerLevel = Math.max(0, o.dopplerLevel);
  }

  /** @internal Bb3: a live rename moved the bus's state under a new name; the voice follows without recounting. */
  _renamedBus(to: string): void {
    this.bus = to;
  }
  setBus(bus: string): void {
    if (this.ended || bus === this.bus) return;
    mixer.voiceEnded(this.bus);
    this.bus = bus;
    mixer.voiceStarted(bus);
    const live = this.host.live;
    if (this.sound && live) this.sound.outBus = busNode(live, bus);
    this.host.enforceCap(bus, this);
  }
  pause(): void {
    if (this.ended || this.paused) return;
    this.paused = true;
    if (this.gated) return; // already held by its World's gate
    if (this.sound && this.started) this.sound.pause();
  }
  resume(): void {
    if (this.ended || !this.paused) return;
    this.paused = false;
    if (this.gated || !this.sound) return; // its World's gate still holds it
    if (this.started) this.sound.resume();
    else this.start();
  }

  /** @internal ADR 0615: the World key of the World that played it (0: none). */
  get world(): number {
    return this.req.world ?? 0;
  }

  /** @internal ADR 0615: whether the voice is held in place (its own pause, or its World's gate). */
  get held(): boolean {
    return this.paused || this.gated;
  }

  /**
   * @internal ADR 0615: its World's gate. Gating eases the sound to silence over `seconds`, then pauses it in place;
   * lifting it resumes the sound and eases back over `seconds`. A voice paused by itself stays paused either way, and
   * one not started yet waits.
   */
  _gate(gated: boolean, seconds: number): void {
    if (this.ended || gated === this.gated) return;
    this.gated = gated;
    if (this.gateTimer !== null) clearTimeout(this.gateTimer);
    this.gateTimer = null;
    if (this.paused) return;
    const sound = this.sound;
    if (!sound) return; // still loading: the load starts it only once the gate lifts
    if (gated) {
      if (!this.started) return;
      if (!(seconds > 0)) {
        sound.pause();
        return;
      }
      sound.setVolume(0, { duration: seconds, shape: RAMP });
      this.gateTimer = setTimeout(() => {
        this.gateTimer = null;
        if (!this.ended && this.gated && !this.paused) sound.pause();
      }, seconds * 1000);
      return;
    }
    if (!this.started) {
      this.start();
      return;
    }
    sound.resume();
    this.applyVolume(seconds);
  }
  stop(fadeSeconds = 0): void {
    if (this.ended) return;
    fadeSeconds = stopFadeSeconds(fadeSeconds, warnOnce); // ADR 0508: the handle's rule (an endless or invalid fade is a stop now)
    const sound = this.sound;
    this.finish(fadeSeconds > 0 && this.started ? "faded" : "stopped"); // `playing` goes false now
    if (!sound) return; // still loading: the load sees `ended` and drops the sound
    if (fadeSeconds > 0 && this.started) {
      sound.setVolume(0, { duration: fadeSeconds, shape: RAMP });
      this.timer = setTimeout(() => {
        try {
          sound.stop();
        } catch {
          /* already gone */
        }
        this.disposeSound();
      }, fadeSeconds * 1000);
      return;
    }
    try {
      if (this.started) sound.stop();
    } catch {
      /* already gone */
    }
    this.disposeSound();
  }
}

/** The settings of a sound given a position but no attenuation: the engine's defaults for `AudioSource`. */
const DEFAULT_ATTENUATION: Attenuation = DEFAULT_ROLLOFF_ATTENUATION;
