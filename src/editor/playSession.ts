// The play session (ADR 0237): the editor's edit → starting → playing → edit state machine, and the work
// that waits for Stop. Play itself is `startPlay` (playMode.ts, a launch adapter, ADR 0236); this module
// decides when it may start, what Stop undoes and in which order, and what a script reload or a plugin
// change does in each state (ADR 0030, 0125, 0133). The page's game view and the pre-play script check
// are ports, so tests drive it headless.
import { Material, type Engine } from "../engine";
import { captureScriptTypes, swapScriptTypes, takeWarmRecords, type ScriptSwap } from "../engine/editor";
import { saveWarmRecords } from "./sceneWarmRecording";
import { errorStatus } from "./messages";
import { startPlay, type PlaySession } from "./playMode";
import { netConditionsSetting, netPlaySetup } from "./preferences";
import type { EditorProject } from "./projects";
import { applyKept, endLiveInspection, inspectPlayedWorld, takeKept, type KeptValues } from "./runtimeInspect";
import { syncPackageTypes } from "./scriptCheck";
import { loadedRegistrations } from "./scriptLoader";
import { currentProject, docVersion, openScene, playing, playState, scriptProblems, scriptsVersion, status } from "./state";
import { applyEditorPlugins, reportPluginProblems } from "./plugins/editorPlugins";
import { loadProjectCode, projectPlugins } from "./plugins/thirdPartyEditor";

export interface PlaySessionPorts {
  /** The Editor World's Engine (paused while playing); null with no project open, when Play does nothing. */
  editor(): Engine | null;
  /** The pre-play script check (ADR 0125): resolves false to cancel Play. */
  checkBeforePlay(project: EditorProject): Promise<boolean>;
  /** Where the game shows, and the play bar's tools mounted on it (returns their unmount). Omit to play headless: the caller steps `playing.value.engine`. */
  gameView?(): { container: HTMLElement; mountTools(play: PlaySession): () => void };
}

export interface PlayController {
  /** Check the scripts, then play the open scene (ADR 0022, 0032). Ignored unless editing; a failed start returns to edit with the error in the status bar. */
  start(): Promise<void>;
  /**
   * Leave play mode and run the work deferred to Stop, in order: kept values (one undo step), plugin
   * settings, script reload. `discardQueued` drops the queued plugin and script work (a project switch or
   * close) and the reloads folded in meanwhile; it then resolves once a reload already running is done (its code is
   * the old project's). Otherwise resolves once the queued work is done. Asked while the game is still starting, the game ends as soon as
   * it's up (Play never lands on a scene or project that was left meanwhile).
   */
  stop(options?: { discardQueued?: boolean }): Promise<void>;
  /** Start in edit, stop while playing. */
  toggle(): void;
  /**
   * Reload the project's scripts (ADR 0030): in edit, load them again and rebuild the open scene from its
   * document; while playing, swap the running game to the new types (ADR 0125) and rebuild the Editor World
   * on Stop; while starting, reload on Stop. `outside`: a change on disk, skipped when the files match what's loaded.
   */
  reloadScripts(options?: { outside?: boolean; quiet?: boolean }): Promise<void>;
  /** The open project's `plugins.disabled` changed (ADR 0133): apply it live in edit, otherwise on Stop. */
  reapplyPlugins(): void;
}

type ReloadOptions = { outside?: boolean; quiet?: boolean };

/** Two reload asks as one: a forced reload beats a disk-change one, and it stays quiet only if both were. */
const mergeReloads = (a: ReloadOptions | null, b: ReloadOptions): ReloadOptions =>
  a ? { outside: !!(a.outside && b.outside), quiet: !!(a.quiet && b.quiet) } : { ...b };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const problemList = (problems: readonly { path: string; message: string }[]) => problems.map((p) => `${p.path}: ${p.message}`);

export function createPlaySession(ports: PlaySessionPorts): PlayController {
  let play: PlaySession | null = null;
  /** True while Play waits for the scripts' type check, or for a reload in edit to finish. */
  let checking = false;
  /** Removes the play bar's tools from the game view. */
  let unmountTools: () => void = () => {};
  /** Work deferred to Stop. */
  const queued = { scripts: false, plugins: false };
  /** A Stop that came while the game was starting, applied once the start settles. */
  let stopWhileStarting: { discardQueued: boolean } | null = null;
  /**
   * The script reload running now (any state), or null. Reloads run one at a time: two `loadProjectCode`
   * runs at once could finish in either order and leave the older code registered. Play waits for it, so a
   * game never starts on half-replaced types.
   */
  let reloading: Promise<void> | null = null;
  /** Reloads asked while one ran, folded into one more run after it (ADR 0649). */
  let reloadAgain: ReloadOptions | null = null;
  /** Bumped by a Stop that drops the queued work (a project switch or close): a running drain ends after its current reload. */
  let reloadEpoch = 0;
  const takeStopWhileStarting = () => {
    const asked = stopWhileStarting;
    stopWhileStarting = null;
    return asked;
  };

  /** Apply `plugins.disabled` live; true if the third-party plugins' code needs a script reload (ADR 0139). */
  function applyPlugins(project: EditorProject): boolean {
    queued.plugins = false;
    reportPluginProblems(applyEditorPlugins(project.settings.plugins?.disabled, { layout: "live" }).problems);
    openScene.value?.sync.build();
    docVersion.value++; // panels, outlines, asset kinds and the Inspector pick up the change
    return projectPlugins.value.found.length > 0;
  }

  function reapplyPlugins(): void {
    const project = currentProject.value;
    if (!project) return;
    if (playState.value !== "edit") {
      queued.plugins = true;
      status.value = { kind: "info", text: "Plugin settings changed. They apply when you stop playing." };
      return;
    }
    if (applyPlugins(project)) void reloadScripts();
  }

  /**
   * Run the reload now, or, while one runs, fold it into the single follow-up run after it; resolves once
   * that run is done. Folded: a forced reload beats a disk-change one, and quiet only if every ask was.
   */
  function reloadScripts(options: ReloadOptions = {}): Promise<void> {
    if (reloading) {
      reloadAgain = mergeReloads(reloadAgain, options);
      return reloading;
    }
    const run = drainReloads(options);
    reloading = run;
    return run;
  }

  async function drainReloads(first: ReloadOptions): Promise<void> {
    let failure: { err: unknown } | null = null;
    const epoch = reloadEpoch;
    try {
      for (let next: ReloadOptions | null = first; next && epoch === reloadEpoch; next = reloadAgain, reloadAgain = null) {
        try {
          await reloadOnce(next);
        } catch (err) {
          failure ??= { err }; // the asks folded in still run; the caller hears of the first failure
        }
      }
    } finally {
      reloading = null;
    }
    if (failure) throw failure.err;
  }

  async function reloadOnce(options: ReloadOptions): Promise<void> {
    const project = currentProject.value;
    if (!project) return;
    if (options.outside) {
      // A change on disk: skip it when the files match what's loaded (e.g. the editor's own save).
      const before = project.scripts;
      try {
        await project.rereadScripts();
      } catch {
        return;
      }
      const after = project.scripts;
      if (after.size === before.size && [...after].every(([path, text]) => before.get(path) === text)) return;
    }
    if (playState.value === "playing" && play) return reloadIntoGame(project, play);
    if (playState.value !== "edit") {
      queued.scripts = true;
      status.value = { kind: "info", text: "Scripts changed. They'll reload when you stop playing." };
      return;
    }
    queued.scripts = false;
    await reloadInEdit(project, options);
  }

  /** Load the scripts again in edit and rebuild the open scene from its document. */
  async function reloadInEdit(project: EditorProject, options: ReloadOptions): Promise<void> {
    try {
      await project.rereadScripts();
    } catch (err) {
      status.value = errorStatus(`Couldn't read the scripts`, err);
      return;
    }
    const result = await loadProjectCode(project); // third-party plugins' halves re-activate from the new code (ADR 0139)
    scriptProblems.value = result.problems;
    scriptsVersion.value++;
    syncPackageTypes(project);
    const scene = openScene.value;
    if (scene) {
      scene.sync.build();
      docVersion.value++; // panels, outlines and the gizmo pick up the rebuilt nodes
    }
    const problems = problemList(result.problems);
    if (options.quiet && problems.length === 0) return; // an editor edit of UI code (ADR 0423 wave C) says what it did itself
    status.value =
      problems.length > 0
        ? { kind: "error", text: `Reloaded scripts; ${problems.join("; ")}`, detail: problems.join("\n") }
        : options.outside
          ? { kind: "info", text: "Scripts changed on disk; reloaded them." }
          : result.loaded.length === 0
            ? { kind: "info", text: "Reloaded scripts: there are none under scripts/ now." }
            : { kind: "info", text: `Reloaded ${plural(result.loaded.length, "script")}.` };
  }

  /** Load the scripts again, then swap every World of the running game to the new types, keeping each component's properties (ADR 0125). */
  async function reloadIntoGame(project: EditorProject, game: PlaySession): Promise<void> {
    try {
      await project.rereadScripts();
    } catch (err) {
      status.value = errorStatus(`Couldn't read the scripts`, err);
      return;
    }
    const before = captureScriptTypes(loadedRegistrations());
    const result = await loadProjectCode(project, { runtime: false }); // plugins' editor halves re-activate; runtime halves wait for Stop (ADR 0139)
    scriptProblems.value = result.problems;
    scriptsVersion.value++;
    queued.scripts = true; // the Editor World rebuilds from its document on Stop
    if (play !== game) {
      // Stopped while the code loaded: that Stop saw nothing queued, so reload into the editor now (the code
      // above was loaded without runtime halves). If another game is starting, its Stop reloads instead.
      if (playState.value === "edit") reloadAgain = mergeReloads(reloadAgain, {}); // the next run of this drain
      return;
    }
    let swap: ScriptSwap;
    try {
      swap = swapScriptTypes(game.engine, before);
      game.redraw();
    } catch (err) {
      status.value = errorStatus("Couldn't reload the scripts into the running game", err);
      return;
    }
    const problems = problemList(result.problems);
    const kept = swap.kept.length ? `; ${swap.kept.join(", ")} keep${swap.kept.length === 1 ? "s" : ""} running the old code until Stop` : "";
    status.value = problems.length
      ? { kind: "error", text: `Reloaded scripts into the game (${plural(swap.swapped, "component")} swapped); ${problems.join("; ")}${kept}`, detail: problems.join("\n") }
      : { kind: "info", text: `Reloaded scripts into the running game: ${plural(swap.swapped, "component")} swapped, state kept${kept}.` };
  }

  async function start(): Promise<void> {
    const editor = ports.editor(), scene = openScene.value, project = currentProject.value;
    if (!editor || !scene || !project || playState.value !== "edit" || checking) return;
    // Type-check the scripts first (ADR 0125); with errors the user picks Play anyway or not.
    checking = true;
    let go: boolean;
    try {
      go = await ports.checkBeforePlay(project);
    } finally {
      checking = false;
    }
    if (!go) return;
    if (reloading) {
      // A reload started before Play (a save, a change on disk) is still loading the code: play once it's in.
      status.value = { kind: "info", text: "Play starts once the scripts finish reloading…" };
      checking = true;
      try {
        while (reloading) await reloading.catch(() => {});
      } finally {
        checking = false;
      }
    }
    if (ports.editor() !== editor || openScene.value !== scene || currentProject.value !== project || playState.value !== "edit") return;
    stopWhileStarting = null;
    playState.value = "starting";
    const setup = netPlaySetup.value;
    const view = ports.gameView?.();
    let started: PlaySession;
    try {
      started = await startPlay({
        editor,
        scene,
        project,
        container: view?.container,
        netPlay: setup.enabled ? { clients: setup.clients, thin: setup.thin, thinInput: setup.thinInput, clientScenes: setup.clientScenes ?? "server" } : undefined,
        conditions: netConditionsSetting.value,
      });
    } catch (err) {
      const cancelled = takeStopWhileStarting();
      playState.value = "edit";
      if (cancelled?.discardQueued) return; // the project closed or switched meanwhile: its error and queued work are moot
      await runQueued(); // a script saved while the game was starting reloads now, as Stop would have
      status.value = errorStatus(`Couldn't play ${scene.path}`, err);
      return;
    }
    // Stopped while it started (a scene switch, the project closed or switched): end the game at once, and leave an
    // Editor World that was disposed or replaced meanwhile alone.
    const cancelled = takeStopWhileStarting();
    if (cancelled || ports.editor() !== editor || currentProject.value !== project) {
      started.stop({ resumeEditor: ports.editor() === editor });
      Material._resetShared();
      playState.value = "edit";
      if (cancelled?.discardQueued) return;
      await runQueued();
      return;
    }
    play = started;
    playing.value = play;
    playState.value = "playing";
    inspectPlayedWorld(play.engine, scene.path); // the Hierarchy and Inspector show the running game (ADR 0257)
    unmountTools = view ? view.mountTools(play) : () => {}; // the play bar's Gizmos and Stats
    setPlayEngineHook(play.engine);
    const net = play.netPlay;
    const how = net
      ? ` with ${plural(net.clients.length, "client")}${net.thin.length ? ` and ${plural(net.thin.length, "thin client")}` : ""}${net.server ? ` on the ${net.server} World` : ""}`
      : setup.enabled
        ? " as the project sets it up (multiplayer play needs a client World linked to a server World, or a server template)"
        : "";
    status.value = { kind: "info", text: `Playing ${scene.path}${how}. Edits change the running game until you stop; the scene file is read-only. Stop (Ctrl+P) to return.` };
  }

  async function stop(options: { discardQueued?: boolean } = {}): Promise<void> {
    if (!options.discardQueued) return stopGame(options);
    // The project is going: drop the reloads asked meanwhile, and resolve once the one running is done, so its code
    // (the old project's) can't land after the next project's.
    reloadEpoch++;
    reloadAgain = null;
    await stopGame(options);
    while (reloading) await reloading.catch(() => {});
  }

  async function stopGame(options: { discardQueued?: boolean }): Promise<void> {
    if (options.discardQueued && !play) queued.scripts = queued.plugins = false; // a project switch with no game running
    if (!play) {
      // Still starting: the start ends the game as soon as it's up (see `start`).
      if (playState.value === "starting") stopWhileStarting = { discardQueued: !!(stopWhileStarting?.discardQueued || options.discardQueued) };
      return;
    }
    const keptValues = takeKept(); // "Keep values" from the live Inspector (runtimeInspect.ts)
    const warmRecords = takeWarmRecords(play.engine); // what the warm-up missed, before the Engine goes (ADR 0616 §3)
    endLiveInspection();
    unmountTools();
    unmountTools = () => {};
    play.stop();
    play = null;
    Material._resetShared(); // scripts' changes to shared Materials are play-mode state, never the asset's (ADR 0107)
    playing.value = null;
    setPlayEngineHook(null);
    playState.value = "edit";
    status.value = null;
    if (keptValues.length > 0) {
      // Scripts swapped during play replaced their types: rebuild the Editor World's nodes first, or the
      // kept values of the replaced components would find no component to land on.
      if (queued.scripts) openScene.value?.sync.build();
      writeKeptValues(keptValues);
    }
    const project = currentProject.value;
    if (project && warmRecords.length > 0) {
      await saveWarmRecords(project, warmRecords).then(
        (written) => {
          if (written.length && status.value === null) status.value = { kind: "info", text: `Recorded what the shader warm-up missed in ${written.join(", ")}; loads of the scene warm it from now on.` };
        },
        (err) => (status.value = errorStatus("Couldn't save the recorded warm-up", err)),
      );
    }
    if (options.discardQueued) {
      queued.scripts = queued.plugins = false;
      return;
    }
    await runQueued();
  }

  /** Back in edit: apply the plugin settings and reload the scripts that changed while a game ran or started. */
  async function runQueued(): Promise<void> {
    const project = currentProject.value;
    const reload = queued.scripts || (queued.plugins && project !== null && applyPlugins(project));
    queued.plugins = false;
    if (reload) await reloadScripts();
  }

  return {
    start,
    stop,
    toggle() {
      if (playState.value === "edit") void start();
      else if (playState.value === "playing") void stop();
    },
    reloadScripts,
    reapplyPlugins,
  };
}

/** Write values kept during play into the open scene as one undo step, and say what happened. */
function writeKeptValues(list: KeptValues[]): void {
  const scene = openScene.value;
  if (!scene) return;
  try {
    const { written, skipped } = applyKept(scene, list);
    const text = `Kept play-mode changes: ${plural(written, "field")} written to ${scene.path} (Undo reverts them)${skipped.length ? `; ${skipped.length} skipped: ${skipped.join(" ")}` : "."}`;
    status.value = { kind: skipped.length && !written ? "error" : "info", text, detail: skipped.length ? skipped.join("\n") : undefined };
  } catch (err) {
    status.value = errorStatus("Couldn't keep the play-mode changes", err);
  }
}

/** Debug and end-to-end test hook: `window.playEngine`, the running game's Engine. */
function setPlayEngineHook(engine: Engine | null): void {
  if (typeof window !== "undefined") Object.assign(window, { playEngine: engine });
}
