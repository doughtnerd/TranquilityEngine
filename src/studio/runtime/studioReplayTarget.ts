// The Studio's runtime as take replay's target (ADR 0348 "Replay", 0566): the thin adapter over the Studio host's public
// `Audio` API (`Audio.play` handles whose `position` follows their emitter, `Audio.setParameter`, `Audio.bus(name)
// .volume`/`fadeTo`, `Audio.snapshot`, `Audio.clearSnapshot`, `Audio.volume`, lines and says) plus the World-side pieces
// (`takeWorld.ts`: the listener entity, the seed), and the page's clock.
import type { ReplayClock, ReplayPlayOptions, ReplayPose, ReplayTarget, Vec3 } from "./replayTarget";
import type { StudioAudioHost } from "./studioAudioHost";

/** The World-side pieces of replay (`takeWorld.ts`): the listener entity and the seed. */
export interface ReplayWorld {
  listener(pose: ReplayPose): void;
  seed(seed: number): boolean;
  dispose(): void;
}

/** The Studio's runtime as a replay target: its public `Audio` API, and `world` for the listener and the seed. */
export function studioReplayTarget(host: StudioAudioHost, world: ReplayWorld): ReplayTarget {
  const audio = host.audio;
  return {
    play(path, o) {
      const handle = host.audition(path, {
        ...(o.volume !== undefined ? { volume: o.volume } : {}),
        ...(o.pitch !== undefined ? { pitch: o.pitch } : {}),
        ...(o.bus !== undefined ? { bus: o.bus } : {}),
        ...(o.priority !== undefined ? { priority: o.priority } : {}),
        ...(o.parameters ? { parameters: o.parameters } : {}),
        ...(o.position ? { position: o.position } : {}),
        ...(o.offset !== undefined ? { offset: o.offset } : {}),
      }, "layer"); // a take's instances play together, beside whatever previews
      return handle;
    },
    setGlobal: (name, value) => audio.setParameter(name, value),
    busVolume(bus, value, seconds) {
      const b = audio.bus(bus);
      if (!b.exists) return;
      if (seconds > 0) b.fadeTo(value, seconds);
      else b.volume = value;
    },
    snapshot: (name, seconds) => audio.snapshot(name, seconds),
    startSnapshot: (name, seconds) => audio.snapshot(name).start(seconds),
    stopSnapshot: (name, seconds) => audio.snapshot(name).stop(seconds),
    clearSnapshot: (seconds) => audio.clearSnapshot(seconds),
    masterVolume(value) {
      if (value !== undefined) audio.volume = value;
      return audio.volume;
    },
    listener: (pose) => world.listener(pose),
    seed: (seed) => world.seed(seed),
    dispose: () => world.dispose(),
    line: (key, o) => audio.line(key, lineOptions(o)),
    say: (event, o) => audio.say(event, { ...lineOptions(o), args: { ...o.args }, ...(o.channel !== undefined ? { channel: o.channel } : {}), ...(o.whenBusy !== undefined ? { whenBusy: o.whenBusy } : {}) }),
    language(audioLanguage, subtitles) {
      void audio.setLanguage(audioLanguage).catch(() => undefined);
      audio.subtitleLanguage = subtitles;
    },
  };
}

/** A replayed line's play options (`Audio.line`'s), from the recorded ones. */
function lineOptions(o: ReplayPlayOptions): { volume?: number; pitch?: number; bus?: string; priority?: number; parameters?: Record<string, number>; position?: Vec3 } {
  return {
    ...(o.volume !== undefined ? { volume: o.volume } : {}),
    ...(o.pitch !== undefined ? { pitch: o.pitch } : {}),
    ...(o.bus !== undefined ? { bus: o.bus } : {}),
    ...(o.priority !== undefined ? { priority: o.priority } : {}),
    ...(o.parameters ? { parameters: o.parameters } : {}),
    ...(o.position ? { position: o.position } : {}),
  };
}

/** The page's clock for replay: `performance.now()` in seconds. */
export const performanceClock: ReplayClock = { now: () => performance.now() / 1000 };
