// Take replay's port (ADR 0348 "Replay", 0566): what replay plays through (the Studio's runtime, `studioReplayTarget.ts`,
// or a test's recorder), the handles it hands back, and the clock replay runs on. Types only.
import type { TakePlayOptions } from "../../engine/audio/take/types";

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Where the listener or an emitter is (and faces) at a time. */
export interface ReplayPose {
  readonly position: Vec3;
  readonly forward?: Vec3;
}

/** A playing instance as the target hands it back (an `AudioPlaylistHandle` in the Studio). */
export interface ReplayHandle {
  readonly playing: boolean;
  position: Vec3 | null;
  stop(fadeSeconds?: number): void;
  release(): void;
  setParameter(name: string, value: number): void;
  getParameter?(name: string): number | string | undefined;
  trigger(name: string): unknown;
  /** ADR 0386: the handle requests a take records, re-issued as the game made them. */
  pause?(): void;
  resume?(): void;
  fade?(to: number, seconds: number): void;
}

export interface ReplayPlayOptions extends TakePlayOptions {
  /** The emitter's position at the start (absent: a flat play). */
  readonly position?: Vec3;
  /** Seconds the instance had played when a seek, pause or restart starts it again (absent: from its start). */
  readonly offset?: number;
}

/** A line or say the target started (an `AudioLineHandle` in the Studio): which line it picked. */
export interface ReplayLineHandle extends ReplayHandle {
  /** The line key ("" while a queued say hasn't decided). */
  readonly key: string;
  readonly state: "queued" | "playing" | "ended";
}

/** A say's options on replay: the play options, the recorded arguments, channel and `whenBusy`. */
export interface ReplaySayOptions extends ReplayPlayOptions {
  readonly args: Readonly<Record<string, string>>;
  readonly channel?: string;
  readonly whenBusy?: "queue" | "interrupt" | "drop";
}

/** What replay plays through: the Studio's runtime (`studioReplayTarget`), or a test's recorder. */
export interface ReplayTarget {
  /** Start a playlist, event or sample; null when the runtime can't play now. */
  play(path: string, options: ReplayPlayOptions): ReplayHandle | null;
  setGlobal(name: string, value: number): void;
  /** A script bus volume (linear runtime multiplier): set at once (`seconds` 0) or faded. */
  busVolume(bus: string, value: number, seconds: number): void;
  /** The shorthand (`Audio.snapshot(name, seconds)`): fade to `name`; the other snapshots game code started fade out. */
  snapshot(name: string, seconds: number): void;
  /** `Audio.snapshot(name).start(seconds)`: start `name` beside the others (`seconds` absent: its own fade in). */
  startSnapshot(name: string, seconds?: number): void;
  /** `Audio.snapshot(name).stop(seconds)`: fade only `name` out (`seconds` absent: its own fade out). */
  stopSnapshot(name: string, seconds?: number): void;
  /** `Audio.clearSnapshot(seconds)`: fade out every snapshot game code started. */
  clearSnapshot(seconds: number): void;
  /** The master volume, read (to put it back) and set. */
  masterVolume(value?: number): number;
  /** Put the listener at `pose`. */
  listener(pose: ReplayPose): void;
  /** Start the picks' generator from `seed`; false when the runtime can't (replay then says so). */
  seed(seed: number): boolean;
  /** ADR 0354 §10: play a voice-over line by key against the current tables (`Audio.line`); null when it can't. */
  line?(key: string, options: ReplayPlayOptions): ReplayLineHandle | null;
  /** ADR 0355 §6: say a dialogue event with the recorded arguments (`Audio.say`): it decides again against the current data. */
  say?(event: string, options: ReplaySayOptions): ReplayLineHandle | null;
  /** ADR 0354 §10: the recorded audio and subtitle languages. */
  language?(audio: string, subtitles: string | null): void;
  /** The replay closed: let go of what it made (the listener entity). */
  dispose?(): void;
}

/** Seconds, monotonic (`performance.now() / 1000` in the Studio). */
export interface ReplayClock {
  now(): number;
}
