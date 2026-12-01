// ADR 0615 ("Audio follows the lifecycle"): what a World's lifecycle means for its sound, in one place.
// - Heard: a playing World with a visible surface (the main view, an editor tile) or an audio-only World. A playing World
//   without a visible surface (a hidden one, ADR 0616) keeps its voices virtual, in time, as before the record.
// - Gated: a held, activating or paused World's voices pause in place (the backend's `worlds` capability) and its playlist
//   instances hold, so nothing advances; the gate lifts when it plays again.
// - Play-on-awake waits while the World is held, activating or paused, and starts when it plays.
// - Unloading fades the World's voices out on the audio thread before anything is torn down.
// The `myco.audio` World service (`core/service.ts`) drives the gate and the fade from `onWorldState` and `release`; core
// never imports this plugin.
import type { World } from "../../../engine/core/World";
import type { WorldState } from "../../../engine/core/worldLifecycle";
import { audioBackend, hasAudioBackend } from "./backend";
import { playlists, playlistsIfStarted } from "./playlists/playlistSystem";
import { playlistHost } from "./playlists/host";

/** The gate's ramp (the core's pause fade): long enough that nothing clicks. `pause({ audioFadeMs })` lengthens it. */
export const GATE_RAMP_SECONDS = 0.005;
/** The unload fade, on the audio thread. */
export const UNLOAD_FADE_SECONDS = 0.05;
/** After the unload fade, how long main waits for the audio thread to have rendered it (the commands' lead). */
const UNLOAD_MARGIN_SECONDS = 0.03;

/** A World's lifecycle state; a stand-in World without a lifecycle plays. */
const stateOf = (world: World): WorldState => (world as Partial<Pick<World, "_lifecycle">>)._lifecycle?.state ?? "playing";

/** Whether `state` gates a World's sound: held, activating and paused. */
export const isGatedState = (state: WorldState): boolean => state === "held" || state === "activating" || state === "paused";

/**
 * Whether `world` is heard: it plays, and it has a visible surface or plays sound without one (ADR 0341's audio-only
 * World). Other Worlds' voices go virtual (a playing World without a visible surface) or are gated (held, activating,
 * paused).
 */
export function worldHeard(world: World | null): boolean {
  if (!world || stateOf(world) !== "playing") return false;
  return (!!world.render && world._surfaceHidden !== true) || world._audioOnly === true;
}

/** Whether `world` was paused with an audio fade (`pause({ audioFadeMs })`): its voices ramp out, heard, before they pause. */
export function fadingOut(world: World): boolean {
  const life = (world as Partial<Pick<World, "_lifecycle">>)._lifecycle;
  return !!life && life.state === "paused" && (life.audioFadeMs ?? 0) > 0;
}

/** The gate's ramp for `world` now: the `audioFadeMs` its last `pause()` asked for, else the short ramp. */
export function gateRampSeconds(world: World): number {
  const life = (world as Partial<Pick<World, "_lifecycle">>)._lifecycle;
  const ms = life && life.state === "paused" ? life.audioFadeMs : null;
  return ms !== null && ms !== undefined && ms > 0 ? Math.max(GATE_RAMP_SECONDS, ms / 1000) : GATE_RAMP_SECONDS;
}

/** Gate (or lift the gate on) World key `key`'s sound: its playlist instances hold first, then its voices. */
export function gateWorldAudio(key: number, gated: boolean, rampSeconds: number): void {
  if (!(key > 0)) return;
  const backend = hasAudioBackend() ? audioBackend() : null;
  if (gated) {
    playlists().gateWorld(key, true);
    backend?.worlds?.setGated(key, true, rampSeconds);
  } else {
    backend?.worlds?.setGated(key, false, rampSeconds);
    playlistsIfStarted()?.gateWorld(key, false);
  }
}

/**
 * The World key `key` unloads: its playlist instances and voices fade out over `seconds` on the audio thread. Resolves
 * once the fade has been rendered.
 */
export function fadeOutWorldAudio(key: number, seconds = UNLOAD_FADE_SECONDS): Promise<void> {
  if (!(key > 0) || !hasAudioBackend()) return Promise.resolve();
  // Playlist instances, and dialogue's lines, queues and pending onInterrupted says (each hosted runtime's own).
  playlistHost().stopWorld(key, seconds);
  audioBackend().worlds?.fadeOut(key, seconds);
  return new Promise((resolve) => setTimeout(resolve, (seconds + UNLOAD_MARGIN_SECONDS) * 1000));
}

// --- Play-on-awake waits for the World to play ---------------------------------------------------------------------

/** A source whose play-on-awake waits for its World to play. */
export interface AwakeWaiter {
  /** The World plays: start now (if it still should). */
  _awakeNow(): void;
}

const waiting = new WeakMap<World, Set<AwakeWaiter>>();

/**
 * What a play-on-awake in `world` does now: start, wait for the World to play, or nothing (it is unloading). A load that
 * holds instantiates its scene while the World still plays and enters `held` at its swap, so its content waits too
 * (`holdPending`).
 */
export function awakeIn(world: World | null): "now" | "wait" | "never" {
  if (!world) return "now";
  const life = (world as Partial<Pick<World, "_lifecycle">>)._lifecycle;
  const state = life?.state ?? "playing";
  // A holding load instantiates its scene while the World still plays, and enters held at its swap: its content waits.
  // Only a load in flight counts, not `start: "held"` alone, so sources enabled before (or after a failed load) play.
  if (state === "playing") return life?.holdingLoad ? "wait" : "now";
  return isGatedState(state) ? "wait" : "never";
}

/** `source`'s play-on-awake waits until `world` plays. */
export function waitForPlaying(world: World, source: AwakeWaiter): void {
  let set = waiting.get(world);
  if (!set) waiting.set(world, (set = new Set()));
  set.add(source);
}

/** `source` no longer waits (disabled, detached). */
export function stopWaiting(world: World | null, source: AwakeWaiter): void {
  if (world) waiting.get(world)?.delete(source);
}

/** `world` plays: the sources waiting in it start, in the order they began waiting. */
export function startWaiting(world: World): void {
  const set = waiting.get(world);
  if (!set || set.size === 0 || awakeIn(world) !== "now") return;
  const now = [...set];
  set.clear();
  for (const s of now) s._awakeNow();
}
