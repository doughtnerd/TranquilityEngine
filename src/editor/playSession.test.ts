import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input, getComponentClass } from "../engine";
import { engineWorld, listComponents, listNodes } from "../engine/editor";
import { World } from "../engine/core/World";
import type { SceneFile } from "./document";
import { OrbitCamera } from "./OrbitCamera";
import { createPlaySession, type PlayController } from "./playSession";
import { openSceneFile } from "./project";
import { editorSettings, joinPath, openFolderProject, useProjectAssets, type EditorProject } from "./projects";
import { whyNotEdit } from "./editGate";
import { inspectorTarget } from "./inspectorTarget";
import { inspectedWorld, keepComponent } from "./runtimeInspect";
import { replaceScripts } from "./scriptLoader";
import { currentProject, openScene, playing, playState, sceneCamera, scriptProblems, status } from "./state";
import { applyEditorPlugins } from "./plugins/editorPlugins";
import * as thirdPartyEditor from "./plugins/thirdPartyEditor";
import { ROOT, demoFolder, type MemoryFileSystem } from "./testing";

// The play session (ADR 0237) driven headless: what Play and Stop do, and the work deferred to Stop.

const wheel = (extra = "") => `
import { GameBehavior, behavior, field } from "myco";
@behavior("game.Wheel")
export class Wheel extends GameBehavior {
  @field(Number) speed = 1;
  ${extra}
}
`;

let fs: MemoryFileSystem;
let project: EditorProject;
let editor: Engine;
let play: PlayController;
/** The script check's answer for the next Play. */
let checkPasses = true;
const file = (path: string) => joinPath(ROOT, path);

beforeEach(async () => {
  Input.reset();
  checkPasses = true;
  fs = demoFolder();
  fs.files.set(file("scripts/Wheel.ts"), wheel());
  const scene = JSON.parse(fs.files.get(file("scenes/main.scene.json")) as string) as SceneFile;
  scene.nodes.push({ id: "wheel", name: "Wheel", components: [{ type: "engine.Transform" }, { type: "game.Wheel", data: { speed: 12 } }] });
  fs.files.set(file("scenes/main.scene.json"), JSON.stringify(scene));
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  scriptProblems.value = (await replaceScripts(project.scripts)).problems;
  editor = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
  sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: editor.world.root }));
  openSceneFile(editor, project.mainScene!);
  play = createPlaySession({ editor: () => editor, checkBeforePlay: async () => checkPasses });
});

afterEach(async () => {
  await play.stop({ discardQueued: true });
  editor.dispose();
  currentProject.value = null;
  vi.restoreAllMocks();
  applyEditorPlugins(undefined); // every first-party plugin on again
  await replaceScripts(new Map()); // the editor build's types again
});

/** The edited scene's Wheel component's field value (the Editor World's node). */
const editorValue = (field: string) =>
  listComponents(openScene.value!.sync.nodeFor("wheel")!).find((c) => c.type === "game.Wheel")?.fields.find((f) => f.name === field)?.value;

/** The running game's Wheel node. */
function liveWheel(): GameObject {
  const engine = playing.value!.engine;
  return listNodes(engineWorld(engine, engine.world.name)!).find((n) => n.name === "Wheel")!.node;
}

/** The test project with some of its settings changed. */
const withSettings = (changes: Partial<EditorProject["settings"]>) =>
  Object.defineProperty(Object.create(project), "settings", { value: { ...project.settings, ...changes } }) as EditorProject;

describe("playing and stopping (ADR 0022, 0237)", () => {
  it("plays the open scene and returns to edit on Stop", async () => {
    await play.start();
    expect(playState.value).toBe("playing");
    expect(playing.value?.path).toBe("scenes/main.scene.json");
    expect(status.value?.text).toMatch(/^Playing scenes\/main\.scene\.json\./);
    await play.stop();
    expect(playState.value).toBe("edit");
    expect(playing.value).toBeNull();
    expect(editor.isRunning).toBe(false); // headless: it wasn't running before Play
  });

  it("shows the running game in the Hierarchy and Inspector while playing, and the scene file is read-only (ADR 0257)", async () => {
    await play.start();
    const target = inspectorTarget.value;
    expect(target).toMatchObject({ kind: "live", world: playing.value!.engine.world.name });
    expect(whyNotEdit({ kind: "scene" })).toBe("stop playing to edit the scene");
    await play.stop();
    expect(inspectedWorld.value).toBeNull();
    expect(inspectorTarget.value.kind).not.toBe("live");
  });

  it("doesn't play when the script check says no", async () => {
    checkPasses = false;
    const states: string[] = [];
    const off = playState.subscribe((s) => states.push(s));
    await play.start();
    off();
    expect(states).toEqual(["edit"]);
    expect(playing.value).toBeNull();
  });

  it("returns to edit with the error when the game can't start", async () => {
    currentProject.value = withSettings({ bootstrap: "scripts/Missing.ts" });
    await play.start();
    expect(playState.value).toBe("edit");
    expect(playing.value).toBeNull();
    expect(status.value).toMatchObject({ kind: "error" });
    expect(status.value?.text).toMatch(/^Couldn't play scenes\/main\.scene\.json/);
    expect(status.value?.text).toMatch(/scripts\/Missing\.ts/);
    currentProject.value = project;
    await play.start(); // and Play works again
    expect(playState.value).toBe("playing");
  });
  it("a Stop while the game is starting (a scene switch) ends it once it's up and resumes the editor", async () => {
    const off = playState.subscribe((s) => {
      if (s === "starting") void play.stop();
    });
    await play.start();
    off();
    expect(playState.value).toBe("edit");
    expect(playing.value).toBeNull();
    expect(World.active).toBe(editor.world);
  });

  it("a project closed while the game is starting doesn't leave the game playing", async () => {
    const off = playState.subscribe((s) => {
      if (s === "starting") void play.stop({ discardQueued: true });
    });
    await play.start();
    off();
    expect(playState.value).toBe("edit");
    expect(playing.value).toBeNull();
    await play.start(); // and Play works again
    expect(playState.value).toBe("playing");
  });
});

describe("work deferred to Stop", () => {
  it("a script edited during play swaps into the game, and the Editor World reloads it on Stop", async () => {
    const before = getComponentClass("game.Wheel");
    await play.start();
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    await play.reloadScripts();
    expect(status.value?.text).toMatch(/^Reloaded scripts into the running game: 1 component swapped/);
    expect(liveWheel().getBehavior(getComponentClass("game.Wheel") as never)).toBeTruthy(); // the game runs the new class
    expect(getComponentClass("game.Wheel")).not.toBe(before);
    expect(editorValue("power")).toBeUndefined(); // the Editor World keeps its nodes until Stop

    await play.stop();
    expect(editorValue("power")).toBe(5);
    expect(editorValue("speed")).toBe(12); // from the document
    expect(status.value?.text).toBe("Reloaded 1 script.");
  });

  it("a script edited while the game is starting reloads on Stop", async () => {
    const before = getComponentClass("game.Wheel");
    let reloading: Promise<void> | null = null;
    const off = playState.subscribe((s) => {
      if (s !== "starting") return;
      fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
      reloading = play.reloadScripts();
    });
    await play.start();
    off();
    await reloading;
    expect(playState.value).toBe("playing");
    expect(getComponentClass("game.Wheel")).toBe(before); // the game keeps the code it started with
    await play.stop();
    expect(getComponentClass("game.Wheel")).not.toBe(before);
    expect(editorValue("power")).toBe(5);
  });

  it("plugin settings changed during play apply on Stop", async () => {
    await play.start();
    currentProject.value = withSettings({ plugins: { disabled: ["myco.sky"] } });
    play.reapplyPlugins();
    expect(status.value?.text).toBe("Plugin settings changed. They apply when you stop playing.");
    expect(getComponentClass("engine.Sky")).toBeDefined(); // the running game keeps its plugins
    await play.stop();
    expect(getComponentClass("engine.Sky")).toBeUndefined();
  });

  it("writes kept values first, as one undo step, then reloads", async () => {
    await play.start();
    const scene = openScene.value!;
    const live = liveWheel();
    (live.getBehavior(getComponentClass("game.Wheel") as never) as unknown as { speed: number }).speed = 40;
    const info = listComponents(live).find((c) => c.type === "game.Wheel")!;
    expect(keepComponent(scene, live, info)).toMatchObject({ path: ["wheel"], values: { speed: 40 } });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    await play.reloadScripts();

    const said: string[] = [];
    const off = status.subscribe((s) => s && said.push(s.text));
    said.length = 0; // subscribing reports the current message
    await play.stop();
    off();
    expect(said).toEqual([expect.stringMatching(/^Kept play-mode changes: 1 field written to scenes\/main\.scene\.json/), "Reloaded 1 script."]);
    expect(scene.doc.fieldValue("wheel", "game.Wheel", "speed")).toBe(40);
    expect(editorValue("speed")).toBe(40); // the rebuilt node, from the document the kept values went into
    expect(scene.stack.undoLabel).toBe("Keep play-mode changes");
  });

  it("a Stop while a reload into the game loads still reloads the editor's scripts", async () => {
    await play.start();
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    const reloading = play.reloadScripts(); // waits on reading the scripts
    await play.stop(); // nothing is queued yet
    await reloading;
    expect(playState.value).toBe("edit");
    expect(editorValue("power")).toBe(5); // the Editor World has the new type
  });

  it("a script saved while the game was starting reloads when the start fails", async () => {
    currentProject.value = withSettings({ bootstrap: "scripts/Missing.ts" });
    const off = playState.subscribe((s) => {
      if (s === "starting") void play.reloadScripts(); // queued: the game isn't running yet
    });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    await play.start();
    off();
    expect(playState.value).toBe("edit");
    expect(editorValue("power")).toBe(5); // reloaded into the editor, not left for a Stop that never comes
    expect(status.value?.text).toMatch(/^Couldn't play scenes\/main\.scene\.json/); // the failure stays the message
    currentProject.value = project;
  });

  it("a project switch drops the queued work", async () => {
    const before = getComponentClass("game.Wheel");
    let reloading: Promise<void> | null = null;
    const off = playState.subscribe((s) => {
      if (s === "starting") reloading = play.reloadScripts();
    });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    await play.start();
    off();
    await reloading;
    await play.stop({ discardQueued: true });
    expect(playState.value).toBe("edit");
    expect(getComponentClass("game.Wheel")).toBe(before);
  });
});

describe("script reloads in edit (ADR 0649)", () => {
  it("run one at a time, the asks made meanwhile folded into one more reload of the newest files", async () => {
    const real = thirdPartyEditor.loadProjectCode;
    let running = 0, most = 0;
    const load = vi.spyOn(thirdPartyEditor, "loadProjectCode").mockImplementation(async (...args) => {
      most = Math.max(most, ++running);
      try {
        return await real(...args);
      } finally {
        running--;
      }
    });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    const first = play.reloadScripts();
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 6;`));
    const second = play.reloadScripts({ quiet: true });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 7;`));
    const third = play.reloadScripts();
    await Promise.all([first, second, third]);
    expect(most).toBe(1); // never two loads at once
    expect(load).toHaveBeenCalledTimes(2); // the second and third asks share one reload
    expect(editorValue("power")).toBe(7);
    expect(status.value?.text).toBe("Reloaded 1 script."); // not quiet: the third ask wasn't
  });

  it("a project switch drops the reloads folded in, and its Stop resolves once the running one is done", async () => {
    const real = thirdPartyEditor.loadProjectCode;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let finished = false;
    const load = vi.spyOn(thirdPartyEditor, "loadProjectCode").mockImplementation(async (...args) => {
      await gate; // the code takes a while to load
      const result = await real(...args);
      finished = true;
      return result;
    });
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    void play.reloadScripts();
    void play.reloadScripts(); // folded: dropped by the switch
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const stopped = play.stop({ discardQueued: true });
    release();
    await stopped;
    expect(finished).toBe(true); // resolved after the old project's code was in, so it can't overtake the next one's
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("Play asked during folded reloads starts once the last one is in", async () => {
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 5;`));
    void play.reloadScripts();
    fs.files.set(file("scripts/Wheel.ts"), wheel(`@field(Number) power = 6;`));
    void play.reloadScripts();
    await play.start();
    expect(playState.value).toBe("playing");
    const wheelNow = liveWheel().getBehavior(getComponentClass("game.Wheel") as never) as unknown as { power: number };
    expect(wheelNow.power).toBe(6);
  });
});
