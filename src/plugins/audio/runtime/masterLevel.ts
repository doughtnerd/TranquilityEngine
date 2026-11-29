// The master level both backends hold behind the seam (ADR 0508; `AudioBackend.masterVolume` and `muted`, api-and-models
// §1): the volume (0..1), the mute, and the hidden-page mute (`audio.background`, `hiddenTab.ts`), and the capture's
// `masterChange` event when the volume or mute is set (§5.6). Each backend says how the level reaches its engine: the core
// writes its MASTER lane (`laneWriter.ts`), the Babylon fallback sets its engine's volume.
import { NULL_PROFILE_SINK, type ProfileSink } from "./mix/profileSink";

/** `masterVolume`'s rule: a finite value clamped to 0..1; anything else is 1. */
export function clampMasterVolume(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** One per backend. `profile` is read at each set, so the backend's current capture sink is the one told. */
export class MasterLevel {
  private vol = 1;
  private mute = false;
  private hiddenMute = false;

  constructor(private readonly profile: () => ProfileSink) {}

  /** The volume, 0..1. */
  get volume(): number {
    return this.vol;
  }
  /** Sets the volume (clamped, `clampMasterVolume`) and reports it to the capture. */
  set volume(v: number) {
    this.vol = clampMasterVolume(v);
    this.report();
  }

  /** `Audio.muted`. */
  get muted(): boolean {
    return this.mute;
  }
  /** Sets the mute and reports it to the capture. */
  set muted(m: boolean) {
    this.mute = m;
    this.report();
  }

  /** The hidden-page mute (`audio.background`); the capture hears of it as `hiddenTab`, not here. */
  get hiddenMuted(): boolean {
    return this.hiddenMute;
  }
  set hiddenMuted(on: boolean) {
    this.hiddenMute = on;
  }

  /** Muted by the game or by the hidden page: the engine's master is 0. */
  get silenced(): boolean {
    return this.mute || this.hiddenMute;
  }

  /** The gain the engine's master carries now: 0 while silenced, else the volume. */
  get gain(): number {
    return this.silenced ? 0 : this.vol;
  }

  private report(): void {
    const sink = this.profile();
    if (sink !== NULL_PROFILE_SINK) sink.masterChange(this.vol, this.silenced);
  }
}
