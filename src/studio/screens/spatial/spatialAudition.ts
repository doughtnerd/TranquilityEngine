// The Spatial screen's audition (ADR 0347, 0526): the test scene player in the Studio's runtime World, over the open
// scene's base game scene when it names one; Play, Stop, solo, mute, Play all and Listen here; the Voices table's polling,
// the frame loop the moving emitters follow, and the runtime's occlusion curves while a scene plays.
import { effect } from "@preact/signals";
import { status } from "../../../editor/state";
import { importBaseScene } from "../../../engine/audio/spatial/baseScene";
import type { AudioTestScene } from "../../../engine/audio/spatial/testSceneTypes";
import { World } from "../../../engine/core/World";
import { sameOcclusionCurves, type OcclusionCurves } from "../../../engine/audio/occlusionCurves";
import { loadBaseScene, type LoadedBaseScene } from "../../../plugins/audio/runtime/testScene/baseScene";
import { playAudioTestScene, type AudioTestScenePlayer, type TestSceneMotionRow } from "../../../plugins/audio/runtime/testScene/player";
import { audioHost } from "../../shell/studioServices";
import { setRuntimeOcclusionCurves } from "../mixer/mixerRuntime";
import { auditionScene, isSilenced, liveUpdate, toggleMute, toggleSolo } from "./audition";
import { sameMotion, startFrameLoop } from "./liveMotion";
import { effectiveOcclusionCurves } from "./occlusionCurvesModel";
import { activeListener, findObject } from "./sceneEdits";
import { audition, baseImport, editScene, mix, motion, playing, scene, voices } from "./spatialScreen";
import { baseSoundRefs } from "./voicesTable";

let player: AudioTestScenePlayer | null = null;
/** The scene the running player was built from (as auditioned). */
let played: AudioTestScene | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let follow: (() => void) | null = null;
let stopFrames: (() => void) | null = null;
/** ADR 0362 item 6: keeps the runtime's occlusion curves on the ones the playing scene hears (its own, else the project's). */
let curvesFollow: (() => void) | null = null;
/** The curves last handed to the runtime (undefined: none). */
let runtimeCurves: OcclusionCurves | undefined = undefined;

/** Hand `curves` to the running runtime when they differ from what it has (the live op `setOcclusionCurves`). */
function syncRuntimeCurves(curves: OcclusionCurves | undefined): void {
  if (sameOcclusionCurves(runtimeCurves, curves)) return;
  if (setRuntimeOcclusionCurves(curves ?? null)) runtimeCurves = curves;
}
/** How often the Voices table and the rays are read, ms. */
export const VOICES_POLL_MS = 250;

/**
 * The Studio runtime's World, while the runtime can play: the Engine the Studio starts (`engineRuntime.ts`) is the page's
 * only one and keeps its World current (`World.active`), as the test scene player's own tests reach it.
 * TODO(ADR 0341): a `world` on the runtime host would make this a seam instead of the current-World lookup.
 */
function studioWorld(): World | null {
  if (!audioHost().playable.peek()) return null;
  return World.active;
}

/** The base game scene loaded in the World under the audition (ADR 0347), by the path the scene names. */
let loadedBase: { readonly path: string; readonly loaded: LoadedBaseScene } | null = null;
/** Bumped by every start, base change and stop, so a base load that finishes after the audition moved on is dropped. */
let auditionGen = 0;

function unloadBase(): void {
  loadedBase?.loaded.dispose();
  loadedBase = null;
}

/**
 * Make the World's base the game scene `path` (null: none), loading it underneath (its audio components and colliders,
 * through the engine's scene loading) when it changed. Resolves false when the audition moved on meanwhile. A base
 * that's missing or fails to load is said on the status line and the scene plays without it.
 */
async function useBase(path: string | null, gen: number): Promise<boolean> {
  if ((loadedBase?.path ?? null) === path) return true;
  unloadBase();
  if (!path) return true;
  const shown = baseImport.peek();
  const imported = shown?.path === path ? shown : importBaseScene(path);
  let loaded: LoadedBaseScene;
  try {
    loaded = await loadBaseScene(path, imported);
  } catch (err) {
    if (gen === auditionGen) status.value = { kind: "error", text: `Couldn't load the base scene ${path}, so the scene plays without it: ${err instanceof Error ? err.message : String(err)}` };
    return gen === auditionGen;
  }
  if (gen !== auditionGen) {
    loaded.dispose();
    return false;
  }
  loadedBase = { path, loaded };
  if (!imported.found) status.value = { kind: "info", text: imported.problems[0] ?? `The base scene ${path} isn't in the project; the scene plays without it.` };
  return true;
}

function build(s: AudioTestScene): boolean {
  const world = studioWorld();
  if (!world) return false;
  const a = auditionScene(s, audition.peek());
  try {
    // D43: the base game scene's own sounds play underneath; the Voices table and the rays read them too.
    player = playAudioTestScene(world, a, { base: baseSoundRefs(loadedBase?.path === s.base ? loadedBase.loaded.import : null) });
  } catch (err) {
    status.value = { kind: "error", text: `Couldn't play the scene: ${err instanceof Error ? err.message : String(err)}` };
    player = null;
    return false;
  }
  played = a;
  return true;
}

/** Build the player for the open scene once its base is in the World (false: stopped or superseded meanwhile). */
async function buildWithBase(gen: number): Promise<boolean> {
  const s = scene.peek();
  if (!s) return false;
  if (!(await useBase(s.base, gen))) return false;
  const now = scene.peek(); // edits made while the base loaded
  if (!now || gen !== auditionGen) return false;
  if (now.base !== s.base) return buildWithBase(gen);
  return build(now);
}

/** Play the open scene from its active listener (the screen's Play), over its base game scene when it names one. */
export function playScene(): void {
  const s = scene.peek();
  if (!s || playing.peek()) return;
  const host = audioHost();
  if (!host.playable.peek()) {
    const st = host.state.peek();
    status.value = { kind: "info", text: st.kind === "failed" ? st.reason : "The Studio's audio runtime isn't running yet." };
    return;
  }
  if (!studioWorld()) {
    status.value = { kind: "info", text: "The Studio's audio runtime has no World to play the scene in yet." };
    return;
  }
  const gen = ++auditionGen;
  if (s.base && loadedBase?.path !== s.base) status.value = { kind: "info", text: `Loading ${s.base} underneath…` };
  void buildWithBase(gen).then((ok) => {
    if (!ok && gen === auditionGen) stopAudition();
  });
  playing.value = true;
  poll = setInterval(() => {
    try {
      voices.value = player?.voices() ?? [];
    } catch {
      voices.value = [];
    }
  }, VOICES_POLL_MS);
  // The Engine steps the World (and so the route movers and Doppler) every animation frame; the plan follows each frame.
  stopFrames = startFrameLoop(() => {
    let next: readonly TestSceneMotionRow[];
    try {
      next = player?.motion() ?? [];
    } catch {
      next = [];
    }
    if (!sameMotion(motion.peek(), next)) motion.value = next;
  });
  // The scene's own occlusion curves stand in for the project's while it plays, and follow edits of either.
  runtimeCurves = mix.peek()?.settings.occlusion.curves;
  curvesFollow = effect(() => syncRuntimeCurves(effectiveOcclusionCurves(mix.value, scene.value)));
  // Edits reach the running player: moves as poses, anything else rebuilds it.
  follow = effect(() => {
    const next = scene.value;
    const a = audition.value;
    if (!player || !played) return;
    if (!next) return stopAudition();
    const want = auditionScene(next, a);
    const u = liveUpdate(played, want);
    if (u.kind === "none") return;
    if (u.kind === "rebuild") {
      player.dispose();
      player = null;
      played = null;
      if (next.base === (loadedBase?.path ?? null)) {
        if (!build(next)) stopAudition();
        return;
      }
      const gen = ++auditionGen; // a new base: load it, then build
      void buildWithBase(gen).then((ok) => {
        if (!ok && gen === auditionGen) stopAudition();
      });
      return;
    }
    for (const { id, pose } of u.poses) player.moveObject(id, pose);
    if (u.listener) player.setActiveListener(u.listener);
    played = want;
  });
}

/** Stop the audition. */
export function stopAudition(): void {
  follow?.();
  follow = null;
  curvesFollow?.();
  curvesFollow = null;
  syncRuntimeCurves(mix.peek()?.settings.occlusion.curves); // back to the project's
  runtimeCurves = undefined;
  if (poll) clearInterval(poll);
  poll = null;
  stopFrames?.();
  stopFrames = null;
  auditionGen++;
  player?.dispose(); // before the base: the player's nodes are under the base's scene node
  player = null;
  played = null;
  unloadBase();
  playing.value = false;
  voices.value = [];
  motion.value = [];
}

export const togglePlay = (): void => (playing.peek() ? stopAudition() : playScene());

/** Hear object `id` on its own (again: everything), starting the audition if it's off. */
export function solo(id: string): void {
  audition.value = toggleSolo(audition.peek(), id);
  if (!playing.peek() && audition.peek().solo !== null) playScene();
}

/** Mute or unmute object `id` in the audition. */
export const mute = (id: string): void => void (audition.value = toggleMute(audition.peek(), id));

/** Play everything from listener `id` ("Play all"). */
export function playAllFrom(id: string): void {
  audition.value = { ...audition.peek(), solo: null };
  listenHere(id);
  if (!playing.peek()) playScene();
}

/** Hear the scene from listener `id` (one step on the scene). */
export function listenHere(id: string): void {
  const s = scene.peek();
  if (!s || s.activeListener === id) return;
  editScene("Listen here", (x) => (x.listeners.some((l) => l.id === id) ? { next: { ...x, activeListener: id } } : { refused: "there's no such listener" }));
}

export const silenced = (id: string): boolean => isSilenced(audition.value, id);

/** The player bar's status line. */
export function auditionStatus(): string | undefined {
  const s = scene.value;
  if (!playing.value || !s) return undefined;
  const a = audition.value;
  const soloed = a.solo ? findObject(s, a.solo) : null;
  if (soloed) return `Auditioning ${soloed.obj.name} on its own`;
  return `Playing from ${activeListener(s).name}`;
}

