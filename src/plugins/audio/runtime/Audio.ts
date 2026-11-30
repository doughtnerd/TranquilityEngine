/**
 * The `Audio` helpers (ADR 0074, 0097, 0157, 0561): the plugin's script facade. Each member delegates to the module that
 * owns it — one-shots (`oneShot.ts`), playlist plays (`playlists/scriptPlay.ts`), buses, snapshots and the master volume
 * (`mix/scriptMix.ts`), the clock and calibration (`music/`), capture and takes (`capture/`), languages, lines and
 * dialogue (`localisation/`, `dialogue/`) and packages (`media/packages.ts`) — so its many imports are its job; it reads
 * `World.active` for the plays and composes `Audio.debug()`.
 */
import { mixer, type Bus } from "../../../engine/audio/mixer";
import { World } from "../../../engine/core/World";
import { audioPackage, audioPackages, packagesDebug, type AudioPackage, type AudioPackageDebug } from "./media/packages";
import { warnOnce } from "./core/handle";
import type { AudioLatency } from "../../../engine/audio/musicTypes";
import { audioHorizon, audioTimeAt } from "./music/handle";
import { audioLatency, getCalibration, isCalibrationStale, rhythmModeSetting, setCalibration } from "./music/calibration";
import { audioBackend, coreUnavailable, type AudioDebugInfo, type AudioHandle, type AudioPlaylistHandle, type AudioStatus } from "./backend";
import type { EventOptions } from "./playlists/options";
import { playlistHost } from "./playlists/host";
import { playScriptPlaylist } from "./playlists/scriptPlay";
import { playOneShot, type OneShotOptions } from "./oneShot";
import { clearScriptSnapshots, scriptBus, setMasterVolume, snapshotOf } from "./mix/scriptMix";
import { debugRows, type AudioDebugRows } from "./audioRows";
import { audioCapture, captureDebug, type AudioCapture } from "./capture/capture";
import { loudnessTarget, setLoudnessTarget } from "./mix/loudnessHub";
import { audioTake, type AudioTake } from "./capture/take";
import { takeTap } from "./capture/takeTap";
import {
  audioLanguage, audioLanguages, languageDebug, onAudioLanguageChange, pendingAudioLanguage, setAudioLanguage, setSubtitleLanguage,
  subtitleLanguageSetting, type AudioLanguage, type AudioLanguageDebug, type SetLanguageOptions,
} from "./localisation/languageState";
import { LineHandle, onLine, playLine, type AudioLineEvent, type AudioLineHandle, type LineOptions } from "./localisation/lines";
import { onCaption, type AudioCaptionEvent } from "./localisation/captions";
import { audioDialogue, dialogueSystem, type AudioDialogue, type AudioDialogueDebug, type SayOptions } from "./dialogue/dialogueSystem";

export type { OneShotOptions } from "./oneShot";
export type { AudioSnapshot } from "./mix/scriptMix";

/**
 * `Audio.debug()`: the backend's state plus the rows composed above the seam (ADR 0249, `audioRows.ts`): the playlist
 * runtime's rows (`AudioDebugInfo.events` with the late-start count each row carries) and its session totals (ADR 0220:
 * `eventTotals.lateStarts` counts the entries every instance started late, the ended ones included, where the rows only
 * hold the playing instances'), and on a backend with music the `music` rows and `musicTotals`.
 */
export type AudioDebugState = Omit<AudioDebugInfo, "events" | "music" | "musicTotals"> & AudioDebugRows & {
  /** ADR 0351 §9: every package with its state, references, download bytes and memory. */
  packages: AudioPackageDebug[];
  /** ADR 0354 §4: the audio and subtitle languages, a pending switch, and the last 32 files missing in a language. */
  language: AudioLanguageDebug;
  /** ADR 0355 §5: the speaker channels (speaking line, priority, queue) and the session's refused says by reason. */
  dialogue: AudioDialogueDebug;
};

// ADR 0354 §10: language changes go into a recording take.
onAudioLanguageChange((audio, subtitles) => takeTap.sink?.language(audio, subtitles));
/** One-shot and global audio helpers. */
export const Audio = {
  /** Start a clip once. A bare number is the volume. Always returns a handle (refused or failed plays give an inert one with `playing` false); never throws. */
  playOneShot(clip: string, options?: number | OneShotOptions): AudioHandle {
    return playOneShot(World.active, clip, options);
  },

  /**
   * Play a playlist (`*.playlist.json`, ADR 0343), a sample or a sound generator (`*.generator.json`, ADR 0360; each as a
   * one-entry Clip playlist). Always returns a handle (an
   * inert one when nothing played: no World with the view, a missing asset, a trigger the playback rules refused, or an
   * old audio event file, which is refused with a message naming the migration; `Audio.debug().playlistTotals` says
   * why); never throws.
   */
  play(pathOrSample: string, options?: EventOptions): AudioPlaylistHandle {
    return playScriptPlaylist(World.active, pathOrSample, options);
  },

  /** Set a global audio parameter (the Studio's Parameters; labelled ones by label). Snapshots started by conditions on it follow (ADR 0344). */
  setParameter(name: string, value: number | string): void {
    try { playlistHost().setGlobal(String(name), value); } catch (e) { warnOnce("setParameter:threw", `Audio.setParameter failed (${e instanceof Error ? e.message : String(e)}).`); }
    mixer.setParameter(String(name), value);
  },

  /** A global audio parameter's value (a label for labelled ones); undefined if there is none by that name. */
  getParameter(name: string): number | string | undefined {
    return playlistHost().getGlobal(String(name));
  },

  /** A mixer bus by name (ADR 0097): `Audio.bus("Music").volume = 0.5`. */
  bus(name: string): Bus {
    return scriptBus(name);
  },

  /** Names of the project's buses. */
  get buses(): readonly string[] {
    return mixer.busNames;
  },

  /**
   * A snapshot of the project's mix by name (ADR 0344): `Audio.snapshot("Underwater").start()` and `.stop()` fade it in
   * and out over its own times, blending with the other snapshots on (priority, Override or Add). With `fadeSeconds`,
   * the shorthand: fade to it over that time, fading out the other snapshots game code started.
   */
  snapshot: snapshotOf,

  /** Fade out every snapshot game code started (the shorthand's way back to the plain mix). Default fade 0.5 s. */
  clearSnapshot(fadeSeconds?: number): void {
    clearScriptSnapshots(fadeSeconds);
  },

  /** Master volume, 0..1. New alias of `masterVolume` (ADR 0157 delta D1). */
  get volume(): number {
    return audioBackend().masterVolume;
  },
  set volume(v: number) {
    setMasterVolume(v);
  },

  /** Same property as `volume`; kept. */
  get masterVolume(): number {
    return audioBackend().masterVolume;
  },
  set masterVolume(v: number) {
    setMasterVolume(v);
  },

  /** Mute everything. */
  get muted(): boolean {
    return audioBackend().muted;
  },
  set muted(m: boolean) {
    audioBackend().muted = m;
  },

  /** The heard audio clock in seconds: 0 before the context runs; independent of game pause and `Time.scale`; updated once per frame. */
  get time(): number {
    return audioBackend().time;
  },

  /** "locked" until the browser allows audio, "running", or "failed". */
  get status(): AudioStatus {
    return audioBackend().status;
  },

  // ADR 0166 §1.3, §1.5: each member delegates to its owner's file (`music/handle.ts`, `music/calibration.ts`).

  /**
   * Seconds, read-only: the earliest heard time a stamped start is exact for a decoded clip (now + lookahead). Not a
   * promise for a streamed clip (those need priming). On a backend without it: `Audio.time`.
   */
  get horizon(): number {
    return audioHorizon();
  },

  /**
   * The raw heard time (seconds, `Audio.time`'s base) of a `performance.now()` instant in ms, such as `event.timeStamp`.
   * Calibration is never applied here. `Audio.time` before the clock has an estimate.
   */
  timeAt(performanceTime: number): number {
    return audioTimeAt(performanceTime);
  },

  /** Seconds, default 0: subtracted from an input's offset (`judged = offset - calibration`). Kept per output device. */
  get calibration(): number {
    return getCalibration();
  },
  set calibration(seconds: number) {
    setCalibration(seconds);
  },

  /** True after the output device changed, until a new calibration is set; the old value is kept meanwhile. */
  get calibrationStale(): boolean {
    return isCalibrationStale();
  },

  /** Seconds, read-only: base, output and limiter latency, their total, and whether the output figure is `reliable`. */
  get latency(): AudioLatency {
    return audioLatency();
  },

  /** Read-only: the project's `audio.rhythmMode` setting. */
  get rhythmMode(): boolean {
    return rhythmModeSetting();
  },

  // ADR 0171 §1.1, §1.2 (K0 declares the surface; each member delegates to its owner's file: `capture/capture.ts` Rc4,
  // `mix/loudnessHub.ts` Ld4).

  /**
   * Record a take of the mix for the Profiler: `await Audio.capture.start()`, then `Audio.capture.save()`. The recorder
   * loads on the first `start()`; a game that never calls it loads nothing.
   */
  get capture(): AudioCapture {
    return audioCapture;
  },

  /**
   * ADR 0348: record a take of the game run for the audio designer: what the game asked of audio and the engine's profile,
   * in one `*.sporesample` file. `await Audio.take.start()`, `Audio.take.mark("boss")`, then `Audio.take.save()`. The recorder
   * loads on the first `start()`; a game that never calls it loads nothing.
   */
  get take(): AudioTake {
    return audioTake;
  },

  /** The entry of `audio.loudnessTargets` the loudness meters check against (default the first); an unknown name is ignored with one warning. */
  get loudnessTarget(): string | null {
    return loudnessTarget();
  },
  set loudnessTarget(name: string | null) {
    setLoudnessTarget(name);
  },

  /** A copy of the state for tools and "why is there no sound?". Allocates; never per frame. */
  debug(): AudioDebugState {
    const backend = audioBackend();
    const info = backend.debug();
    // Rc4: the shared capture ring (null while none runs). ADR 0341: why the core couldn't run, once known.
    const why = coreUnavailable();
    return {
      ...info, ...debugRows(info, backend), recorder: captureDebug(), packages: packagesDebug(), language: languageDebug(), dialogue: dialogueSystem().debug(),
      ...(why !== null ? { coreUnavailable: why } : {}),
    };
  },

  // ADR 0354 §4, 0357 §2: the audio language (`localisation/languageState.ts`).

  /** The current audio language (a shipped voice language's code). Setting it is `void Audio.setLanguage(code)`. */
  get language(): string {
    return audioLanguage();
  },
  set language(code: string) {
    void setAudioLanguage(code).catch(() => undefined);
  },

  /**
   * Switch the audio language atomically: the new language's package parts load first, then `Audio.language` changes
   * in one step and is remembered (player storage, when the project remembers it). `playing: "finish"` (default) lets
   * voice-over playing in the old language finish; `"stop"` stops it with a 50 ms fade. An unknown or unshipped code
   * rejects with one warning and changes nothing; a later switch supersedes a pending one.
   */
  setLanguage(code: string, options?: SetLanguageOptions): Promise<void> {
    return setAudioLanguage(code, options);
  },

  /** The language a switch in progress goes to; null when none is. */
  get pendingLanguage(): string | null {
    return pendingAudioLanguage();
  },

  /** The language subtitles resolve in; null (default) follows the text language (`Locale.language`). */
  get subtitleLanguage(): string | null {
    return subtitleLanguageSetting();
  },
  set subtitleLanguage(code: string | null) {
    setSubtitleLanguage(code);
  },

  /** The shipped voice languages: code, name and own fallbacks. */
  get languages(): readonly AudioLanguage[] {
    return audioLanguages();
  },

  /**
   * ADR 0354 §5: play a voice-over line by key (keys are unique across the project's line tables), through its table's
   * template or as a one-shot Clip on its table's output, in the current language's file (falling back through its
   * chain). A line no language has runs subtitle-only for its reading time (`localisation.missing: "subtitleOnly"`). An
   * unknown key gives an inert handle with reason "unknownLine". Plays now (no queueing: `Audio.say` has channels).
   * Never throws.
   */
  line(key: string, options?: LineOptions): AudioLineHandle {
    try {
      return playLine(String(key), options !== null && typeof options === "object" ? options : {});
    } catch (e) {
      warnOnce("line:threw", `Audio.line failed (${e instanceof Error ? e.message : String(e)}); nothing plays.`);
      return new LineHandle(String(key)).refuse("failed");
    }
  },

  /** ADR 0354 §5: hear every line's `start`, `end` and Cue `marker` events, with its subtitle. Returns the unsubscribe. */
  onLine(fn: (e: AudioLineEvent) => void): () => void {
    return typeof fn === "function" ? onLine(fn) : () => {};
  },

  /** ADR 0357 §4: hear the captions of playlists that have one, as their instances start sounding and end. Returns the unsubscribe. */
  onCaption(fn: (e: AudioCaptionEvent) => void): () => void {
    return typeof fn === "function" ? onCaption(fn) : () => {};
  },

  /**
   * ADR 0355 §5: say a dialogue event: it picks a line by best match over its arguments (`options.args`, else the
   * global parameters, else the defaults) and speaks it on a speaker channel, with priority, interruption, queueing,
   * cooldowns and memory. An unknown event gives an inert handle with reason "unknownEvent". Never throws.
   */
  say(event: string, options?: SayOptions): AudioLineHandle {
    try {
      return dialogueSystem().say(String(event), options !== null && typeof options === "object" ? options : {});
    } catch (e) {
      warnOnce("say:threw", `Audio.say failed (${e instanceof Error ? e.message : String(e)}); nothing is said.`);
      return new LineHandle("", String(event)).refuse("failed");
    }
  },

  /** ADR 0355 §5: the speaker channels and the dialogue memory. */
  get dialogue(): AudioDialogue {
    return audioDialogue;
  },

  /**
   * ADR 0351 §9: a package of sounds from `audio.json` (Wwise's SoundBanks, FMOD's banks): `await Audio.package("Forest").load()`
   * before playing its sounds, `unload()` when they're done. Loads are reference-counted; an unknown name gives a handle
   * whose `load()` rejects, with one warning. With strict packaging (the default) a packaged sound whose packages are all
   * unloaded doesn't play: its handle's `reason` is "notLoaded".
   */
  package(name: string): AudioPackage {
    return audioPackage(name);
  },

  /** ADR 0351 §9: every package this game has for its platform, in `audio.json`'s order. */
  get packages(): readonly AudioPackage[] {
    return audioPackages();
  },
};
