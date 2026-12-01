// The `myco.audio` World service (ADR 0157, K3): started in a World that has the view when the project
// picks `audio.backend: "core"`. Its lazy `load` is the dynamic-import boundary: servers and headless
// Worlds never run it, and a project on `"babylon"` never loads the core.
// A0.4 shipped the stub; A0.3 filled `load()` (loader, worklet, host), A0.8 the lifecycle: each World takes a
// share of the one page host and releases it on teardown (architecture §3.9), and the host follows every
// Engine's mixer reconfigure (`Engine._onAudioConfigured`).
import { mixer } from "../../../../engine/audio/mixer";
import type { World } from "../../../../engine/core/World";
import { _startWorldService, _worldServiceIds, _worldServiceOf, _worldServiceStarting, type WorldServiceDef } from "../../../../engine/core/worldServices";
import type { WorldChange } from "../../../../engine/core/worldLifecycle";
import { noteCoreUnavailable, registerCoreBackend } from "../backend";
import { capturePlayStopped } from "../capture/capture";
import type { AudioHost, WorldKey, WorldShare } from "./context";
import { fadeOutWorldAudio, gateRampSeconds, gateWorldAudio, isGatedState, startWaiting } from "../worldLifecycleAudio";

export const AUDIO = "myco.audio";

/** @internal What `load()` gives: the page's host once the core loaded (`ready`), else why not (`reason`). */
export interface AudioCoreModule {
  readonly ready: boolean;
  readonly host?: AudioHost;
  /** Why the core didn't load (probe refusal, fetch, compile or start failure); A0.6's fallback warns with it. */
  readonly reason?: string;
}

/**
 * @internal One World's handle on the (page-wide) audio host (§3.9). `create` attaches the World to the host;
 * `dispose` (World teardown: play stop, Engine dispose, `destroyWorld`) releases it, which stops that World's voices
 * and drops its clip holds once A1.1 and A1.3a listen. Without a host (the core didn't load) it holds nothing.
 */
export class AudioWorldService {
  /** The World's share of the host, or null when the core didn't load. */
  readonly share: WorldShare | null;

  private disposed = false;
  /** ADR 0615: without a share, the World's own key (from the top of the key range), so the fallback can gate it. */
  private readonly localKey: WorldKey = 0;
  /** The key this service holds in `localKeys` until it is disposed: `localKey`, or the early key its share took (ADR 0626). */
  private readonly heldLocalKey: WorldKey = 0;
  /** ADR 0615: the World's sound is gated (held, activating, paused). */
  private gated = false;

  constructor(readonly world: World, readonly core: AudioCoreModule) {
    const host = core.ready && core.host && !core.host.closed ? core.host : null;
    // ADR 0626: voices the World played before its service started carry the early key it was given: the share takes it.
    const early = takeEarlyKey(world);
    this.share = host ? host.attachWorld(world, early) : null;
    // No host (the Babylon fallback, or a core that didn't load): Runtime Worlds are counted here, as the host's shares count them.
    if (!host && world.kind === "runtime") hostlessRuntime.add(this);
    if (!host) this.localKey = this.heldLocalKey = early || takeLocalKey();
    else if (early && this.share!.key === early) this.heldLocalKey = early; // kept out of the pool while the share has it
    else if (early) localKeys.delete(early); // taken on the host meanwhile (a full key range): its early voices stay apart
    // ADR 0615: a World already held or paused when the service starts is gated from the start.
    const state = (world as Partial<Pick<World, "_lifecycle">>)._lifecycle?.state;
    if (state && isGatedState(state)) this.setGated(true);
  }

  /** The World's key (the voice table's `world` byte): its share's, else its own; 0 once released. */
  get key(): WorldKey {
    if (this.share) return !this.share.released ? this.share.key : 0;
    return this.disposed ? 0 : this.localKey;
  }

  /**
   * ADR 0615: the World's lifecycle changed. Held, activating and paused gate its sound; playing lifts the gate and starts
   * the play-on-awake voices that waited.
   */
  onWorldState(change: WorldChange): void {
    if (this.disposed) return;
    // Unloading keeps the gate as it is: lifting it would resume a paused World's voices for the length of the unload
    // fade. `dispose` lifts it once the voices have stopped, so the key's next World isn't gated.
    if (change.state === "unloading" || change.state === "destroyed") return;
    const gated = isGatedState(change.state);
    if (gated !== this.gated) this.setGated(gated);
    if (change.state === "playing" && change.previous !== "playing") startWaiting(this.world);
  }

  /** ADR 0615: the World unloads: its voices fade out on the audio thread; resolves once the fade has been rendered. */
  release(): Promise<void> {
    return this.disposed ? Promise.resolve() : fadeOutWorldAudio(this.key);
  }

  private setGated(gated: boolean): void {
    this.gated = gated;
    gateWorldAudio(this.key, gated, gateRampSeconds(this.world));
  }

  /** Releases the World's share (`host.releaseWorld`). A second call does nothing. */
  dispose(): void {
    if (this.disposed) return;
    const key = this.key;
    this.disposed = true;
    const share = this.share;
    // A released share's key may already be another World's: never release it twice.
    if (share && !share.released) this.core.host?.releaseWorld(share.key);
    // ADR 0615: the key may go to another World, so its gate goes too, once its voices were stopped (the release above,
    // or the fade here, which the fallback has no release for).
    if (this.gated) {
      this.gated = false;
      if (!share) void fadeOutWorldAudio(key, LOCAL_RELEASE_FADE_SECONDS);
      gateWorldAudio(key, false, 0);
    }
    if (this.heldLocalKey > 0) localKeys.delete(this.heldLocalKey);
    // G7b (architecture §2.1 "Released"): Play stops with the last Runtime World. The editor's own World, a server World and a
    // Runtime World still running keep the capture going; a take is Held for the save (`capturePlayStopped`).
    hostlessRuntime.delete(this);
    if (this.world.kind === "runtime" && !(this.share ? hasRuntimeShare(this.core.host) : hostlessRuntime.size > 0)) capturePlayStopped();
  }
}

/** ADR 0615: the keys hostless Worlds hold, taken from the top of the range (the host's shares count up from 1). */
const localKeys = new Set<WorldKey>();
const takeLocalKey = (): WorldKey => {
  for (let k = 255; k > 0; k--) {
    if (localKeys.has(k)) continue;
    localKeys.add(k);
    return k;
  }
  return 0;
};

/**
 * ADR 0626: keys given to Worlds that played (or asked for their key) before their service started: the service takes the
 * same key (`takeEarlyKey`), so those voices are the World's from their first frame (Doppler, zones, the gate, release).
 */
const earlyKeys = new WeakMap<World, { key: WorldKey; destroyed: (change: WorldChange) => void }>();

/** The World's early key, removed from `earlyKeys` (it stays in `localKeys`, now the service's to free); 0 when it has none. */
function takeEarlyKey(world: World): WorldKey {
  const early = earlyKeys.get(world);
  if (!early) return 0;
  earlyKeys.delete(world);
  (world as Partial<Pick<World, "_lifecycleListeners">>)._lifecycleListeners?.delete(early.destroyed);
  return early.key;
}

/**
 * @internal The World's key on the voice table (`worldKeyOf`): its service's while the service runs (0 once released). While
 * the service is starting there (asked for by an AudioSource or AudioListener attached in code, the pending core's first
 * frame: its load is asynchronous), an early key from the pool, which the service takes when it starts (ADR 0626); a World
 * destroyed first gives it back. 0 for no World, or a World whose service isn't running or starting (as before: a World that
 * never starts the service keeps key 0, and with it `audio.seed`'s own generator).
 */
export function audioWorldKey(world: World | null): WorldKey {
  if (!world) return 0;
  const service = _worldServiceOf(world, AUDIO) as AudioWorldService | null;
  if (service) return service.key;
  const early = earlyKeys.get(world);
  if (early) return early.key;
  const w = world as Partial<Pick<World, "_lifecycle" | "_lifecycleListeners">>;
  if (!_worldServiceStarting(world, AUDIO) || w._lifecycle?.state === "destroyed") return 0;
  const key = takeLocalKey();
  if (key === 0) return 0;
  const destroyed = (change: WorldChange): void => {
    if (change.state !== "destroyed" || earlyKeys.get(world)?.key !== key) return;
    earlyKeys.delete(world);
    // ADR 0660: what the World played under its early key stops before the key goes back (no service will release it).
    void fadeOutWorldAudio(key, LOCAL_RELEASE_FADE_SECONDS);
    localKeys.delete(key);
  };
  earlyKeys.set(world, { key, destroyed });
  w._lifecycleListeners?.add(destroyed);
  return key;
}

/**
 * @internal ADR 0646: the World's key for a play no component of it makes (a say, a line): when the World's service isn't
 * running or starting, asks for it first (as an AudioSource attached in code does, ADR 0626), so the play carries the key
 * the service takes and the World's unload, gate and release reach it. 0 for no World or one that doesn't run the service.
 */
export function claimAudioWorldKey(world: World | null): WorldKey {
  if (world && !_worldServiceOf(world, AUDIO) && !_worldServiceStarting(world, AUDIO) && _worldServiceIds().includes(AUDIO)) {
    _startWorldService(world, AUDIO).catch((err: unknown) => console.error(`[myco] World service "${AUDIO}" couldn't load:`, err));
  }
  return audioWorldKey(world);
}

/** ADR 0615: a gated hostless World torn down without `unload()` stops its voices with the host's World-release fade. */
const LOCAL_RELEASE_FADE_SECONDS = 0.01;

/** FU3: the Runtime Worlds running this service with no host (`audio.backend: "babylon"`, or the core failed to load): the last one's dispose is Play stop. */
const hostlessRuntime = new Set<AudioWorldService>();

/** Whether a Runtime World still holds a share of `host`. */
function hasRuntimeShare(host: AudioHost | undefined): boolean {
  let found = false;
  host?.forEachWorld((_key, owner) => {
    if ((owner as { kind?: string }).kind === "runtime") found = true;
  });
  return found;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** @internal The World service (K3): whether `audio.backend` is `"core"` decides if a World runs it at all. */
export const AUDIO_SERVICE: WorldServiceDef<AudioCoreModule, AudioWorldService> = {
  id: AUDIO,
  neededBy: { components: ["engine.AudioSource", "engine.AudioListener"] },
  // FU3: a World with a view runs the service whatever the backend, so Play stop reaches the capture on the Babylon fallback
  // too (`load` answers "no host" there; the service then holds nothing but the Play-stop signal).
  // ADR 0341: an audio-only World (no view, still mixed) runs it too.
  runsIn: (world) => !!world.render || world._audioOnly === true,
  variant: () => (mixer.audioSettings.backend === "core" ? "core" : "babylon"),
  /**
   * Probes the engine (K8: `probe.ts`, which A0.6 fills), then dynamic-imports the host and starts it: the wasm is
   * fetched and compiled, the context created (suspended while autoplay is blocked) and the worklet node made, so
   * the first gesture only resumes (architecture §3.1). The host is the page's one (`acquireAudioHost`), and it is
   * connected to the Engines' reconfigure once. Resolving, not throwing, keeps scene loads working. Until the core
   * answers, `audioBackend()` is a pending stand-in whose plays wait as locked voices; they move to the core when it
   * registers, or to "babylon" (with A0.6's one warning) when the load fails.
   */
  load: async (variant: string): Promise<AudioCoreModule> => {
    if (variant === "babylon") return { ready: false, reason: `audio.backend is "babylon"` };
    // ADR 0234: the page's host already runs (the service was registered again, or a test's loopback is the page's host):
    // it is assembled and its core answered, so this load only hands it over. No second probe and no second registration
    // (the backend the first one registered, or the one already set, serves it).
    const { currentAudioHost } = await import("./context");
    const running = currentAudioHost();
    if (running && running.link.readyState === "ready") return { ready: true, host: running };
    const { probeCoreSupport } = await import("./probe");
    const probe = await probeCoreSupport();
    if (!probe.supported) return { ready: false, reason: probe.reason };
    try {
      // ADR 0221: the assembly (`assembly.ts`) connects the host to the Engines' reconfigure and arms trap recovery (A3.4a: a
      // trap starts the hard rebuild, 3 per 60 s, then silent "failed"); the loopback tests build the same stack on it.
      const [{ startAudioHost }, { assembleCore }] = await Promise.all([import("./context"), import("./assembly")]);
      const host = await startAudioHost(mixer.audioSettings);
      const core = assembleCore(host);
      // A1.4: the core backend, made by `audioBackend()` (the registry and voice table belong to it). It registers once
      // the core has answered (the first STATUS with the ready flag and this ABI, §3.1); until then `audioBackend()` is
      // the pending stand-in whose plays wait as locked voices, so sound never settles on "babylon" just because the
      // core was slower than the first play. An ABI mismatch, a shell error or no first STATUS in 5 s is a failed load
      // (§2.1 fallback rule): one warning, then "babylon" for the page. Not awaited: a locked context answers only after
      // the gesture, and scene loads mustn't wait for it.
      core.ready.then(
        () => registerCoreBackend(() => core.createBackend()),
        (error: unknown) => noteCoreUnavailable(`audio core couldn't start (${errorText(error)}); using "babylon".`),
      );
      return { ready: true, host };
    } catch (error) {
      const reason = errorText(error);
      noteCoreUnavailable(`audio core couldn't load (${reason}); using "babylon".`);
      return { ready: false, reason };
    }
  },
  create: (world, core) => new AudioWorldService(world, core),
  dispose: (s) => s.dispose(),
  onWorldState: (s, change) => s.onWorldState(change),
  release: (s) => s.release(),
};
