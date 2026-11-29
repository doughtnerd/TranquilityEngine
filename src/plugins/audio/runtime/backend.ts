/**
 * The `audio.backend` selector (K3; ADR 0098, 0157, 0248): which backend runs (the core, the Babylon fallback, or the
 * stand-in while the core loads), installing it on the mixer, and the hooks every installed backend gets once. The
 * backend interface itself is `backendSeam.ts`; every name of it is re-exported here, so `AudioSource`, `Audio` and the
 * backends import one module. Not part of the public API.
 *
 * Lives in the audio plugin (ADR 0157 §6); the engine imports the mixer from `engine/audio/mixer`.
 */
import { mixer, type MixOpTarget } from "../../../engine/audio/mixer";
import type { MixOp, OpClass } from "../../../engine/audio/mixOps";
import type { AudioSettings } from "../../../engine/audio/settings";
import { onAudioConfigured } from "../../../engine/audio/audioConfigure";
import type { AudioBackend } from "./backendSeam";
import { PendingCoreBackend } from "./pendingBackend";
import { onAudioSessionReleased } from "./audioSession";

export * from "./backendSeam";

let backend: AudioBackend | null = null;
let factory: (() => AudioBackend) | null = null;
let coreFactory: (() => AudioBackend) | null = null;
let warnedCore = false;
let coreUnavailableReason: string | null = null;

/** Register how the `"babylon"` backend is made (`BabylonBackend` does this on import, from `AudioSource.ts`). */
export function registerDefaultBackend(make: () => AudioBackend): void {
  factory = make;
}

/**
 * @internal The core's backend factory, registered by `core/service.ts` once the core has loaded (A0.3, A1.4). Returns an
 * undo. Sound played while the core was still loading (the pending backend) moves onto the core now.
 */
export function registerCoreBackend(make: () => AudioBackend): () => void {
  coreFactory = make;
  settlePending();
  return () => { if (coreFactory === make) coreFactory = null; };
}

/**
 * @internal A0.6's fallback trigger: the probe (or a failed core load) says why the core can't run here. The
 * next `audioBackend()` that wanted the core logs one warning carrying `reason`, then uses "babylon" (§2.1 fallback
 * rule). Only the first reason is kept, so one failure gives one warning. Sound played while the core was loading
 * moves onto "babylon" now.
 */
export function noteCoreUnavailable(reason: string): void {
  coreUnavailableReason ??= reason;
  settlePending();
}

/** @internal Why the core couldn't run here (the probe's refusal, or the load or start failure), or null when nothing said so yet. `Audio.debug().coreUnavailable` (ADR 0341). */
export function coreUnavailable(): string | null {
  return coreUnavailableReason;
}

/** A released session (ADR 0218) forgets why the core couldn't run: the next project's service load probes again, and warns once. */
onAudioSessionReleased(() => {
  warnedCore = false;
  coreUnavailableReason = null;
});

/**
 * K3: which backend `audio.backend` picks. `"core"` is the core, the default (`defaultBackend()` in the settings; macOS
 * desktop defaults to "babylon" until its gate passes); `"babylon"` is `BabylonBackend` (Babylon's AudioEngineV2), the
 * fallback. The settings parse reports pre-0157 values as problems and uses the default.
 */
export function resolveBackendKind(configured: AudioSettings["backend"]): "babylon" | "core" {
  return configured === "core" ? "core" : "babylon";
}

/** The active backend, created on first use so servers and tests that never play sound don't touch a library. */
export function audioBackend(): AudioBackend {
  // The project left "core" while it was still loading (an editor settings change): its sound goes to "babylon".
  if (backend instanceof PendingCoreBackend && resolveBackendKind(mixer.audioSettings.backend) !== "core") settlePending();
  if (!backend) {
    let make = factory;
    if (resolveBackendKind(mixer.audioSettings.backend) === "core") {
      if (coreFactory) make = coreFactory;
      else if (coreUnavailableReason === null) {
        // §2.1, §3.1: the core loads (through the `myco.audio` World service) while sound is locked. Until it has
        // loaded or failed, plays wait as locked voices, then move to whichever backend the load settles on.
        backend = new PendingCoreBackend();
        applyBackgroundSetting(backend);
        return backend;
      } else if (!warnedCore) {
        // A real failure (probe refusal, load or start failure): one warning, then "babylon" for the page (§2 Fallback).
        warnedCore = true;
        console.warn(`[myco] ${coreUnavailableReason}`);
      }
    }
    if (!make) throw new Error("No audio backend registered.");
    const made = make();
    backend = made;
    install(made);
    mixer.onChange(() => backend?.applyMix(mixer.resolveAll()));
  }
  return backend;
}

// --- Above the seam (ADR 0248): what every installed backend gets once, whichever it is ---------------------------------

const attachHooks: ((b: AudioBackend) => void)[] = [];
const opSentHooks: ((op: MixOp, cls: OpClass) => void)[] = [];

/**
 * ADR 0248: `fn` runs on every backend the selector installs (`audioBackend()`, `setAudioBackend`; never the pending
 * stand-in, whose sound moves to the real backend when the load settles), and at once on the installed one. The layers
 * above the seam register on import (the music side binds its sinks, the calibration follows the output device), so no
 * backend calls up into them.
 */
export function onAudioBackendAttached(fn: (b: AudioBackend) => void): void {
  attachHooks.push(fn);
  if (backend && !(backend instanceof PendingCoreBackend)) fn(backend);
}

/**
 * ADR 0248: `fn` runs after the installed backend's live mix sent an op (`mixer.apply` reached `MixOpTarget.sendOp`), on
 * every backend: the playlist runtime binds bus automation again after a `setAutomation`.
 */
export function onMixOpSent(fn: (op: MixOp, cls: OpClass) => void): void {
  opSentHooks.push(fn);
}

/** The backend's live-mix target as the mixer sees it: the backend's own, then the hooks above the seam. */
function opTargetOf(b: AudioBackend): MixOpTarget | null {
  const inner = b.mix?.mixOpTarget;
  if (!inner) return null;
  return {
    get liveCaps() {
      return inner.liveCaps;
    },
    sendOp(op, cls) {
      const r = inner.sendOp(op, cls);
      for (const fn of opSentHooks) fn(op, cls); // ADR 0348: the class too (the capture writes MIXOP records)
      return r;
    },
    notSent: (r) => inner.notSent?.(r),
  };
}

/** A backend becomes the page's: buses, mix, background mode, the live-mix target (ADR 0171 K0, 0175), then the hooks. */
function install(next: AudioBackend): void {
  next.configureBuses(mixer);
  next.applyMix(mixer.resolveAll());
  applyBackgroundSetting(next);
  mixer._setOpTarget(opTargetOf(next));
  for (const fn of attachHooks) fn(next);
}

let followingBackground = false;

/**
 * A3.4b: `audio.background` reaches the backend (§6 `setBackground`) when it is made and after each Engine's mixer
 * reconfigure, so a project switching mode is picked up at the next hide.
 */
function applyBackgroundSetting(target: AudioBackend): void {
  target.setBackground(mixer.audioSettings.background);
  if (followingBackground) return;
  followingBackground = true;
  onAudioConfigured((settings) => backend?.setBackground(settings.background));
}

/** Swap the backend (a test double). Sounds on the old one are stopped by its `dispose`. */
export function setAudioBackend(next: AudioBackend | null): void {
  backend?.dispose();
  backend = next;
  if (next) install(next);
  else mixer._setOpTarget(null);
}

/** The core load settled (registered, failed, or no longer wanted): the pending backend hands its sound to the real one. */
function settlePending(): void {
  if (!(backend instanceof PendingCoreBackend)) return;
  const pending = backend;
  backend = null;
  pending.handOver(audioBackend());
}

/** @internal Whether `audioBackend()` is the stand-in used while the core loads (the audio system, tests). */
export const isPendingCoreBackend = (b: object | null): boolean => b instanceof PendingCoreBackend;

/** @internal Whether a backend exists yet (the audio system skips work before first sound). */
export const hasAudioBackend = (): boolean => backend !== null;

/** The one mixer lives in `engine/audio/mixer` (ADR 0157 §6); re-exported here for the plugin's backends and tests. */
export { mixer } from "../../../engine/audio/mixer";
