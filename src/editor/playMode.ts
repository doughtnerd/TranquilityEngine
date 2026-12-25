// Play mode (ADR 0022, 0032): run the open scene in a fresh Engine without touching what's being
// edited. Play snapshots the scene document (unsaved edits included), pauses the Editor World and
// launches the game as a build does (`launchGame`, ADR 0236): an Engine from the project's bootstrap
// (the default one: a single World, unless the project says otherwise), with the project's real
// settings (autoloads and all), in the game view. Every start-up World whose config names no scenes
// plays the open scene (one that says `scenes: []` starts empty, as in a build). Stop disposes the
// launch and resumes the editor exactly as it was.
//
// Multiplayer play (ADR 0033 §9, `netPlay.ts`): given `netPlay`, a project with a client/server
// layout plays with N client Worlds plus T thin clients made from its client World instead, and
// the network conditions given are simulated on its loopback links from the start.
//
// Debugging (ADR 0022): the whole session pauses (the Engine's loop stops, every World holds
// still) and steps one frame at a time (`step`: one Engine frame of `STEP_SECONDS`, so a World's
// fixed step runs when one is due); `stepWorld` steps a single World, paused or not.
import { signal } from "@preact/signals";
import type { AssetSource, Bootstrap, Engine } from "../engine";
import { redrawEngine, resumeEditorWorld, stepEngineWorld } from "../engine/editor";
import { launchGame, type LaunchedGame } from "../engine/launch";
import { applyPlayLanguage, keepEditLanguage, previewLanguage, projectLanguages } from "./playLanguage";
import { projectStorage } from "./projectPlace";
import { STEP_SECONDS, createGameView, type GameView } from "./gameView";
import { applyNetConditions, conditionsOff, createThinInput, playBootstrap, withConditions, type NetConditionValues, type NetPlayBootstrap, type NetPlayOptions, type ThinInput, type ThinInputMode } from "./netPlay";
import type { EditorProject } from "./projects";
import { loadedScriptModule } from "./scriptLoader";
import { applyEditorPlugins } from "./plugins/editorPlugins";
import type { SceneDocument } from "./document";

export interface PlaySession {
  /** The game's Engine, with the Worlds the project's bootstrap made. */
  readonly engine: Engine;
  /** The scene path being played. */
  readonly path: string;
  /** The game view (its play bar and overlay layer); null headless. */
  readonly view: GameView | null;
  /** The multiplayer play bootstrap the Engine was built from; null when it plays the project's own. */
  readonly netPlay: NetPlayBootstrap | null;
  /**
   * Simulate network conditions on every loopback link from now on (links made later in the session
   * too). All zero turns simulation off: links open now get zero, links made later keep their own.
   */
  setConditions(conditions: NetConditionValues): void;
  /**
   * True while the whole session is paused, by `setPaused` or by `step`. The session owns it as a signal, so reading it
   * inside a `computed`, an `effect` or a component tracks it (the play bar's Pause button follows it).
   */
  readonly paused: boolean;
  /** Pause or resume the whole session: the Engine's loop stops and every World holds still (input, network and all). */
  setPaused(paused: boolean): void;
  /** Advance every unpaused World one frame (`STEP_SECONDS`), running a fixed step where one is due; pauses the session first. */
  step(): void;
  /** Advance only the World named `name` one frame, paused or not (the game view's per-World Step). */
  stepWorld(name: string): void;
  /** Draw every World again without stepping (after an edit or a selection while paused). */
  redraw(): void;
  /**
   * Dispose the game's Engine and resume the Editor World. `resumeEditor: false` leaves the Editor World alone (it was
   * disposed or replaced while the game started: a project closed or switched mid-start).
   */
  stop(options?: { resumeEditor?: boolean }): void;
}

export interface PlayOptions {
  editor: Engine;
  /** The scene to play (an open scene tab): its path and its document as it is now, unsaved edits included. */
  scene: { readonly path: string; readonly doc: SceneDocument };
  project: EditorProject;
  /** Element for the game view (its Worlds' canvases); omit to run headless (tests). */
  container?: HTMLElement;
  /** Multiplayer play: client and thin-client counts, and what thin clients send. Omit to play the project's bootstrap as it is. */
  netPlay?: NetPlayOptions & { thinInput?: ThinInputMode };
  /** Network conditions to simulate from the start, from the links' first message (all zero: the links keep their own settings). */
  conditions?: NetConditionValues;
}

/** How often conditions are applied again while playing, to reach links made since (a World created at runtime). */
const CONDITIONS_REFRESH_MS = 250;
/**
 * Frames drawn after a paused game's image changes (it pauses, steps, or is drawn again), for its temporal passes to
 * settle on the still: measured in the animation debugger's sample, a bent column was 57 pixels off its settled image
 * after 50 frames, 24 after 75 and none after 96.
 */
const SETTLE_FRAMES = 96;

/**
 * Start playing `scene`. Throws (with the editor resumed) if the Engine or the scene can't start,
 * e.g. a bad bootstrap or a script error in `awake`.
 */
export async function startPlay({ editor, scene, project, container, netPlay: netOptions, conditions: initial }: PlayOptions): Promise<PlaySession> {
  // Worlds load the scene by path; serve the document as it is now under that path, to every
  // World that loads it. A deep copy, so edits made during play don't reach the game even when it
  // reloads the scene.
  const snapshot = structuredClone(scene.doc.toJSON());
  const overlay: AssetSource = { has: (p) => p === scene.path, get: () => structuredClone(snapshot) };
  // Read the bootstrap before pausing the editor: a project.json it can't read throws with the editor untouched.
  const netPlay = netOptions ? playBootstrap(project.settings.bootstrap, netOptions) : null;
  /** The conditions kept applied; null while the links keep their own settings. */
  let conditions = initial && !conditionsOff(initial) ? initial : null;
  const bootstrap = withConditions(netPlay ? netPlay.bootstrap : project.settings.bootstrap, conditions);
  const settings = bootstrap === project.settings.bootstrap ? project.settings : { ...project.settings, bootstrap };
  const editorWasRunning = editor.isRunning;
  const restoreLanguage = keepEditLanguage(); // the preview language is Play's only (ADR 0651)
  editor.stop();
  let game: LaunchedGame | null = null;
  let runtime: Engine | null = null;
  let view: GameView | null = null;
  let thin: ThinInput | null = null;
  let stopped = false;
  let frame = 0;
  let refreshed = -Infinity;
  // With a game view: thin clients' input every frame, and conditions again now and then.
  const loop = (now: number) => {
    frame = requestAnimationFrame(loop);
    try {
      thin?.update();
      if (conditions && runtime && now - refreshed >= CONDITIONS_REFRESH_MS) {
        refreshed = now;
        applyNetConditions(runtime, conditions);
      }
    } catch (err) {
      console.error("[myco] Multiplayer play couldn't update:", err);
    }
  };
  const startLoop = () => {
    if (container && frame === 0 && !stopped && (thin || conditions)) frame = requestAnimationFrame(loop);
  };
  // A paused game's Engine doesn't run, and the frame's temporal passes (anti-aliasing, upscaling) blend each frame into
  // the ones before it: one frame drawn after a change showed the old image through the new (a pose scrubbed in the
  // animation debugger left its ghost), and the frame a game paused on kept its motion's smear. So whatever changes a
  // paused game's image (pausing, a step, a redraw) is followed by more frames of the same instant, one an animation
  // frame, until the image has settled, as a paused viewport in Unreal keeps drawing.
  let settleLeft = 0;
  let settleFrame = 0;
  const settle = () => {
    settleFrame = 0;
    if (stopped || !runtime || settleLeft <= 0) return;
    settleLeft--;
    redrawEngine(runtime);
    if (settleLeft > 0) settleFrame = requestAnimationFrame(settle);
  };
  const settleSoon = () => {
    if (stopped || !container) return;
    settleLeft = SETTLE_FRAMES;
    if (!settleFrame) settleFrame = requestAnimationFrame(settle);
  };
  const endSettle = () => {
    settleLeft = 0;
    if (settleFrame) cancelAnimationFrame(settleFrame);
    settleFrame = 0;
  };
  const resume = (resumeEditor = true) => {
    if (frame) cancelAnimationFrame(frame);
    endSettle();
    game?.dispose(); // the Engine, then the overlay
    view?.dispose();
    if (!resumeEditor) return;
    resumeEditorWorld(editor.world);
    restoreLanguage();
    if (editorWasRunning) editor.start();
  };
  try {
    view = container ? createGameView(container) : null;
    // The editor's script loader already loaded the scripts and set their asset refs.
    game = await launchGame({
      assets: overlay,
      activatePlugins: () => applyEditorPlugins(project.settings.plugins?.disabled), // the plugins the project keeps on (ADR 0133, 0144); already so from the editor's boot and the project's opening (unchanged halves stay), unless a test skipped them
      project: settings,
      loadScript: loadBootstrapScript,
      entryScene: scene.path,
      container: view?.main,
      headless: !container,
      quality: "keep", // keep the scene view's previewed tier
      // The project's own saves and settings, apart from other projects' and the editor's data (ADR 0317); headless: in memory.
      ...(container ? { storage: await projectStorage(project) } : {}),
      reportShaderVariants: true, // log shader variants compiled mid-game, naming their prefab (ADR 0080)
    });
    runtime = game.engine;
    // The preview language (ADR 0354 §1, 0356 §9): the game starts in the Play toolbar's language, not the player's.
    await applyPlayLanguage(previewLanguage.peek(), projectLanguages(project.settings));
    if (netPlay && netPlay.thin.length > 0) thin = createThinInput(runtime, netPlay.thin, netOptions?.thinInput ?? "random");
    view?.attach(runtime, { thin: netPlay?.thin ?? [] });
    if (container) runtime.start(); // headless (tests): the caller steps the Engine
    startLoop();
  } catch (err) {
    resume();
    throw err;
  }
  const engine = runtime;
  const gameView = view;
  const paused = signal(false);
  const setPaused = (value: boolean) => {
    if (stopped || value === paused.peek()) return;
    paused.value = value;
    if (!container) return; // headless (tests): the caller steps the Engine
    endSettle(); // the running loop draws from here on
    if (value) {
      engine.stop();
      settleSoon();
    } else engine.start(); // the loop's clock restarts now, so the pause isn't one long frame
  };
  return {
    engine,
    path: scene.path,
    view: gameView,
    netPlay,
    get paused() {
      return paused.value;
    },
    setPaused,
    step() {
      if (stopped) return;
      setPaused(true);
      thin?.update();
      engine.step(STEP_SECONDS);
      settleSoon();
    },
    stepWorld(name) {
      if (stopped) return;
      stepEngineWorld(engine, name, STEP_SECONDS);
      if (paused.peek()) settleSoon();
    },
    redraw() {
      if (stopped || !container) return;
      redrawEngine(engine);
      if (paused.peek()) settleSoon();
    },
    setConditions(c) {
      if (stopped) return;
      applyNetConditions(engine, c);
      conditions = conditionsOff(c) ? null : c; // off: no refreshing, so links made later keep their own settings
      startLoop();
    },
    stop(options) {
      if (stopped) return;
      stopped = true;
      resume(options?.resumeEditor ?? true);
    },
  };
}

/** A code bootstrap (`"bootstrap": "scripts/Bootstrap.ts"`, ADR 0032): the `bootstrap` export of the project script, as the editor loaded it. */
async function loadBootstrapScript(path: string): Promise<Bootstrap> {
  return (await loadedScriptModule(path)).bootstrap as Bootstrap;
}
