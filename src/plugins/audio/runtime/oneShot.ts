/**
 * `Audio.playOneShot` (ADR 0074, 0162 §1.3, 0342, 0351 §7, 0354 §2–§3, 0561): a script's options checked (finite, clamped,
 * each with one warning), the clip localised and refused when its package or media can't play, the play request built
 * and played as every play of the sample is, the take told, and the public handle over the voice.
 */
import type { Vec3Like } from "../../../engine/core/math";
import type { World } from "../../../engine/core/World";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { worldPlays } from "./AudioSource";
import { claimAudioWorldKey } from "./core/service";
import { clipRequest, clipSource, localiseClip } from "./clipResolver";
import { mediaRefusal } from "./media/packages";
import { playSampleVoice } from "./sampleVoice";
import { warnOnce } from "./core/handle";
import { MAX_VOICE_PITCH, MIN_VOICE_PITCH } from "./core/voiceViews";
import { audioBackend, type AudioHandle, type AudioPanner, type AudioReason, type AudioVoice, type SendCurve } from "./backend";
import { startOffsetOf } from "./playlists/options";
import { takePlayOptions, takeTap, type TakeEmitter } from "./capture/takeTap";
import { audioLanguage, noteLocalisedVoice, noteMissingLanguage } from "./localisation/languageState";

/** Options for `Audio.playOneShot` (ADR 0074, api-and-models §1). */
export interface OneShotOptions {
  /** Linear gain, default 1. */
  volume?: number;
  /** World metres; omitted = flat. Play spatially at this world point. */
  position?: Vec3Like;
  /** Ratio, default 1, clamped 0.0625..16. */
  pitch?: number;
  /** With a position: full volume inside this distance, metres (default 1). */
  minDistance?: number;
  /** With a position: the distance where the falloff stops, metres (default 100). */
  maxDistance?: number;
  /** The mixer bus to play on (ADR 0097); default Master. Unknown: Master plus the existing one-time warning. */
  bus?: string;
  /** 0..255, default 128. Mostly decides who is stolen when a limit is hit; it only mildly raises audibility (at most +6 dB in selection). */
  priority?: number;
  /** Start at this audio-clock time (seconds, the base of `Audio.time`). Past or omitted: as soon as possible. Ignored while `Audio.status` is "locked". Non-finite: warns, plays now. */
  at?: number;
  /** Start this many seconds into the clip (ADR 0343, 0348: audition from a point; a trimmed sample: into its trimmed sound, ADR 0342). 0 or omitted: the start; past the end it ends at once. Negative or non-finite: warns, plays from the start. */
  offset?: number;
  // ADR 0162 §1.3. A flat one-shot (no `position`) has no occlusion, reverb send or Doppler; `lowpass` and `highpass` still apply.
  /** With a position: walls between the sound and the listener muffle it. Default true. */
  occlusion?: boolean;
  /** With a position: scales the Doppler shift from the listener's motion, 0..5. Default 0 (opt in). */
  dopplerLevel?: number;
  /** With a position: how much goes to the reverb zones that hold it, 0..2. Default 1. */
  reverbSend?: number;
  /** With a position: the reverb send against distance. Default: full send up close, half at `maxDistance`. */
  reverbSendCurve?: SendCurve;
  /** Low-pass cutoff, Hz (10..24000; 20000 and above is none). The lowest low-pass wins over automation's. */
  lowpass?: number;
  /** High-pass cutoff, Hz (10..24000; 20 and below is none). */
  highpass?: number;
  /** Ambisonic clips: turns the recording about the vertical axis, degrees (-180..180), positive to the right (clockwise seen from above, ADR 0164). */
  yaw?: number;
}

/** A handle for a play that didn't happen: `playing` false, every call a no-op. */
const INERT: AudioHandle = Object.freeze({ playing: false, reason: null, panner: null, occlusion: 1, stop() {}, fade() {} });
// ADR 0351 §7: refused plays of packaged sounds (`notLoaded`) and of media the backend can't decode yet (`failed`).
const NOT_LOADED: AudioHandle = Object.freeze({ ...INERT, reason: "notLoaded" as const });
// ADR 0354 §3: a localised clip no language of the chain has.
const MISSING_LANGUAGE: AudioHandle = Object.freeze({ ...INERT, reason: "missingLanguage" as const });
const FAILED: AudioHandle = Object.freeze({ ...INERT, reason: "failed" as const });

/** The public handle over a backend voice: only the four §1 members, none of the voice's setters. */
class VoiceHandle implements AudioHandle {
  constructor(private readonly voice: AudioVoice) {}
  /** ADR 0162 §1.1: the panner the sound uses, from the main-thread mirror; null once it has ended or on a backend without panners. */
  get panner(): AudioPanner | null { try { return this.voice.alive === false ? null : (this.voice.panner ?? null); } catch { return null; } }
  /** ADR 0162 §1.1: the smoothed dry occlusion gain (1 open), from the main-thread mirror. */
  get occlusion(): number { try { return this.voice.occlusion ?? 1; } catch { return 1; } }
  get playing(): boolean { try { return this.voice.playing; } catch { return false; } }
  get reason(): AudioReason | null { try { return this.voice.reason; } catch { return null; } }
  // The voice clamps and warns once (`AudioHandle`), so the values go through as given.
  stop(fadeSeconds = 0): void { takeTap.sink?.stop(this.voice, fadeSeconds); try { this.voice.stop(fadeSeconds); } catch { /* a voice already gone */ } }
  fade(to: number, seconds: number): void { takeTap.sink?.fade(this.voice, to, seconds); try { this.voice.fade(to, seconds); } catch { /* a voice already gone */ } }
}

/** ADR 0348: a one-shot's emitter, fixed where it was played. */
function fixedEmitter(key: object, path: string, p: Vec3Like): TakeEmitter {
  const at = { x: p.x, y: p.y, z: p.z };
  return { key, name: path, position: () => at };
}

/** A finite number, else `fallback` with a warning that names the option. */
function finiteOr(name: string, value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  warnOnce(`${name}:nonfinite`, `Audio.playOneShot: ${name} must be a finite number; using ${fallback}.`);
  return fallback;
}

function clampWarn(name: string, value: number, min: number, max: number): number {
  if (value >= min && value <= max) return value;
  warnOnce(`${name}:clamp`, `Audio.playOneShot: ${name} ${value} is outside ${min}..${max}; clamped.`);
  return Math.min(max, Math.max(min, value));
}

/** Start `clip` once in `world` (`World.active` for game code). A bare number is the volume. Always returns a handle; never throws. */
export function playOneShot(world: World | null, clip: string, options?: number | OneShotOptions): AudioHandle {
  try {
    if (!worldPlays(world)) return INERT;
    const o: OneShotOptions = typeof options === "number" ? { volume: options } : options !== null && typeof options === "object" ? options : {};
    const path = normalizeAssetPath(String(clip));
    // ADR 0354 §2–§3: a localised clip plays its file in the current language's chain (the clip resolver swaps it).
    const local = localiseClip(path);
    if (local === null) { noteMissingLanguage(path, audioLanguage()); return MISSING_LANGUAGE; }
    // ADR 0351 §7: a packaged sound whose packages are unloaded (strict), or media the backend can't play yet.
    const refused = mediaRefusal(clipSource(path));
    if (refused) return refused === "notLoaded" ? NOT_LOADED : FAILED;
    const req = clipRequest(path, false, o.bus);
    req.oneShot = true;
    // ADR 0660: asks for the World's service (as a say does, 0646), so a World with no audio component still owns its one-shots.
    req.world = claimAudioWorldKey(world);
    req.volume = clampWarn("volume", finiteOr("volume", o.volume, 1), 0, Infinity) * req.volume!;
    req.pitch = clampWarn("pitch", finiteOr("pitch", o.pitch, 1), MIN_VOICE_PITCH, MAX_VOICE_PITCH);
    req.priority = Math.round(clampWarn("priority", finiteOr("priority", o.priority, 128), 0, 255));
    if (o.at !== undefined) {
      if (typeof o.at === "number" && Number.isFinite(o.at)) { if (audioBackend().status !== "locked") req.at = o.at; }
      else warnOnce("at:nonfinite", "Audio.playOneShot: at must be a finite number of seconds; playing now.");
    }
    const offset = startOffsetOf(o.offset, "Audio.playOneShot");
    const ambisonic = req.ambisonic === true;
    if (o.position && ambisonic) warnOnce(`position:ambisonic:${path}`, `Audio.playOneShot: "${path}" is an ambisonic clip; position, distances, occlusion and dopplerLevel are ignored (ADR 0162).`);
    else if (o.position) {
      const p = o.position;
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
        // A streamed clip is spatial on the core; the Babylon fallback flattens it (and warns) itself.
        const min = Math.max(0, finiteOr("minDistance", o.minDistance, 1));
        const max = Math.max(min, finiteOr("maxDistance", o.maxDistance, 100));
        req.attenuation = { minDistance: min, maxDistance: max, rolloff: "inverse" };
        req.position = p;
        // ADR 0162 §1.3: occlusion, Doppler and the reverb send apply to positioned one-shots only.
        req.occlusion = o.occlusion !== false;
        req.dopplerLevel = clampWarn("dopplerLevel", finiteOr("dopplerLevel", o.dopplerLevel, 0), 0, 5);
        req.reverbSend = clampWarn("reverbSend", finiteOr("reverbSend", o.reverbSend, 1), 0, 2);
        if (Array.isArray(o.reverbSendCurve)) req.reverbSendCurve = o.reverbSendCurve;
      } else warnOnce("position:nonfinite", "Audio.playOneShot: position must be finite; playing flat.");
    }
    // ADR 0162 §1.3: the one-shot's own filter (flat or positioned) and an ambisonic clip's yaw.
    if (o.lowpass !== undefined || o.highpass !== undefined) {
      req.filter = {};
      if (o.lowpass !== undefined) req.filter.lowpass = clampWarn("lowpass", finiteOr("lowpass", o.lowpass, 24000), 10, 24000);
      if (o.highpass !== undefined) req.filter.highpass = clampWarn("highpass", finiteOr("highpass", o.highpass, 10), 10, 24000);
    }
    if (o.yaw !== undefined) req.yaw = clampWarn("yaw", finiteOr("yaw", o.yaw, 0), -180, 180);
    // ADR 0342: the sample's trim (start and end) and its normalisation gain, as every play of it.
    const v = playSampleVoice(path, req, offset);
    if (v && local.language !== null) noteLocalisedVoice(v, local.language);
    if (v && takeTap.sink) takeTap.sink.play(v, path, req.position ? fixedEmitter(v, path, req.position) : null, takePlayOptions(o));
    return v ? new VoiceHandle(v) : INERT;
  } catch (e) {
    warnOnce("playOneShot:threw", `Audio.playOneShot failed (${e instanceof Error ? e.message : String(e)}); no sound.`);
    return INERT;
  }
}
