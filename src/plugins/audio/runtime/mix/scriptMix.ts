/**
 * Game code's mix requests (ADR 0097, 0344, 0348, 0561): buses, snapshots and the master volume as `Audio` hands them out,
 * each request told to the take (`takeTap`) before it reaches the mixer or the backend, with one rule for a script's fade.
 */
import { mixer, Bus } from "../../../../engine/audio/mixer";
import { audioBackend } from "../backend";
import { takeTap } from "../capture/takeTap";
import { SnapshotStartKind } from "../../../../engine/audio/take/types";

/** A script's fade in seconds: a finite number, at least 0; anything else is `fallback`. */
function scriptFade<T extends number | undefined>(seconds: number | undefined, fallback: T): number | T {
  return seconds !== undefined && Number.isFinite(seconds) ? Math.max(0, seconds) : fallback;
}

/** ADR 0348: a bus whose script volume and fades the take records. `Audio.bus` hands these out, so a bus kept from before a take records too. */
class TakeBus extends Bus {
  override get volume(): number { return super.volume; }
  override set volume(v: number) {
    takeTap.sink?.mix("busVolume", this.name, v, 0);
    super.volume = v;
  }
  override fadeTo(v: number, seconds: number): void {
    takeTap.sink?.mix("busFade", this.name, v, seconds);
    super.fadeTo(v, seconds);
  }
}

/** `Audio.bus(name)`: the mixer bus by name (the unknown-bus warning once), recording into a take. */
export function scriptBus(name: string): Bus {
  mixer.bus(name); // the unknown-bus warning
  return new TakeBus(mixer, name);
}

/** ADR 0344: a snapshot of the project's mix, as game code reaches it (`Audio.snapshot(name)`). */
export interface AudioSnapshot {
  readonly name: string;
  /** The project has a snapshot by this name. */
  readonly exists: boolean;
  /** It is on now: fading in, on, held, or fading out. */
  readonly active: boolean;
  /** Fade it in over its fade-in time (or `fadeSeconds`); the snapshots already on stay on and blend with it. */
  start(fadeSeconds?: number): void;
  /** Fade it out over its fade-out time (or `fadeSeconds`), once its hold time is over. A base snapshot is always on. */
  stop(fadeSeconds?: number): void;
}

function snapshotHandle(name: string): AudioSnapshot {
  return {
    name,
    get exists() { return mixer.snapshotNames.includes(name); },
    get active() { return mixer.snapshotActive(name); },
    start(fadeSeconds?: number) {
      const fade = scriptFade(fadeSeconds, undefined);
      takeTap.sink?.mix("snapshotStart", name, SnapshotStartKind.handle, fade ?? -1);
      mixer.startSnapshot(name, fade);
    },
    stop(fadeSeconds?: number) {
      const fade = scriptFade(fadeSeconds, undefined);
      takeTap.sink?.mix("snapshotStop", name, 0, fade ?? -1);
      mixer.stopSnapshot(name, fade);
    },
  };
}

/** `Audio.snapshot(name)`: the snapshot's handle; `Audio.snapshot(name, fadeSeconds)`: the shorthand (fade to it), and its handle. */
export function snapshotOf(name: string, fadeSeconds?: number): AudioSnapshot {
  const n = String(name);
  if (fadeSeconds !== undefined) {
    const fade = scriptFade(fadeSeconds, 0.5);
    takeTap.sink?.mix("snapshotStart", n, SnapshotStartKind.shorthand, fade);
    mixer.snapshot(n, fade);
  }
  return snapshotHandle(n);
}

/** `Audio.clearSnapshot(fadeSeconds)`: fade out every snapshot game code started; default (and non-finite) 0.5 s. */
export function clearScriptSnapshots(fadeSeconds?: number): void {
  const fade = scriptFade(fadeSeconds, 0.5);
  takeTap.sink?.mix("snapshotStop", "", 0, fade);
  mixer.clearSnapshot(fade);
}

/** `Audio.volume` / `Audio.masterVolume` set: the backend's master volume, recorded into a take. */
export function setMasterVolume(v: number): void {
  takeTap.sink?.mix("masterVolume", "", v, 0);
  audioBackend().masterVolume = v;
}
