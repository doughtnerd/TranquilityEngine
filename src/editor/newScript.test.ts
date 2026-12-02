import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input, getComponentClass, getFields } from "../engine";
import { getDataComponentDef } from "../engine/core/data";
import { listComponents } from "../engine/editor";
import { activeScript, closeAllScripts, openScripts } from "./code/codeBuffers";
import { newScript, scriptFolderFor } from "./newScript";
import { OrbitCamera } from "./OrbitCamera";
import { openSceneFile } from "./project";
import { editorSettings, joinPath, openFolderProject, useProjectAssets } from "./projects";
import { loadScripts, replaceScripts } from "./scriptLoader";
import { scriptId, scriptName, scriptTemplate, whyNotScriptName } from "./scriptTemplates";
import { currentProject, openScene, sceneCamera, status } from "./state";
import { MemoryFileSystem, ROOT, demoFolder } from "./testing";
import { askNewScript } from "./newScriptRequest";
import type { NodePath } from "./document";

// What the user answers in the New Script dialog (a UI the tests don't render).
vi.mock("./newScriptRequest", () => ({ askNewScript: vi.fn() }));

describe("script names", () => {
  it("turn what's typed into a PascalCase name", () => {
    expect(scriptName("enemy spawner")).toBe("EnemySpawner");
    expect(scriptName("  health-bar ")).toBe("HealthBar");
    expect(scriptName("Already")).toBe("Already");
  });

  it("must be identifiers, new files, and new ids", () => {
    const scripts = new Map([["scripts/Wheel.ts", `@behavior("game.Wheel") export class Wheel {}`], ["scripts/ai/Brain.ts", `@behavior("game.Spin") export class X {}`]]);
    expect(whyNotScriptName("", "scripts", scripts, "behavior")).toMatch(/Type a name/);
    expect(whyNotScriptName("3D", "scripts", scripts, "behavior")).toMatch(/not starting with a digit/);
    expect(whyNotScriptName("Wheel", "scripts", scripts, "behavior")).toMatch(/already exists/);
    expect(whyNotScriptName("Spin", "scripts", scripts, "behavior")).toMatch(/scripts\/ai\/Brain\.ts already defines game\.Spin/);
    expect(whyNotScriptName("Wheel", "scripts/ai", scripts, "behavior")).toMatch(/scripts\/Wheel\.ts already defines/);
    expect(whyNotScriptName("Mover", "scripts", scripts, "behavior")).toBeNull();
  });

  it("can't differ from an existing script's file only in case (one file on Windows and macOS)", () => {
    const scripts = new Map([["scripts/EnemySpawner.ts", `@behavior("game.EnemySpawner") export class EnemySpawner {}`]]);
    expect(whyNotScriptName("Enemyspawner", "scripts", scripts, "behavior")).toBe("scripts/EnemySpawner.ts already exists.");
  });

  it("can't be a name the kind's template uses itself", () => {
    expect(whyNotScriptName("GameBehavior", "scripts", new Map(), "behavior")).toMatch(/uses GameBehavior itself/);
    expect(whyNotScriptName("Number", "scripts", new Map(), "behavior")).toMatch(/uses Number itself/);
    expect(whyNotScriptName("Number", "scripts", new Map(), "data")).toBeNull();
    expect(whyNotScriptName("GameBehavior", "scripts", new Map(), "system")).toBeNull();
  });
});

describe("script templates with odd names", () => {
  afterEach(() => replaceScripts(new Map()));

  // Every name the dialog allows makes a script that loads with its field typed; the ones it refuses don't.
  it.each(["GameBehavior", "Number", "Field", "Behavior", "Speed", "_", "$Mover", "Class", "Await"])("%s", async (name) => {
    const result = await loadScripts(new Map([[`scripts/${name}.ts`, scriptTemplate("behavior", name)]]));
    const works = result.problems.length === 0 && getFields(getComponentClass(scriptId(name))!).find((f) => f.name === "speed")?.type === Number;
    expect(works).toBe(whyNotScriptName(name, "scripts", new Map(), "behavior") === null);
  });

  it("go in the Assets panel's folder, or scripts/ at the project's top (ADR 0669)", () => {
    expect(scriptFolderFor("scripts/ai")).toBe("scripts/ai");
    expect(scriptFolderFor("scripts")).toBe("scripts");
    expect(scriptFolderFor("ships")).toBe("ships");
    expect(scriptFolderFor("")).toBe("scripts");
  });
});

describe("script templates", () => {
  afterEach(() => replaceScripts(new Map()));

  it("each compile, load and register their id", async () => {
    const result = await loadScripts(
      new Map([
        ["scripts/Mover.ts", scriptTemplate("behavior", "Mover")],
        ["scripts/Heat.ts", scriptTemplate("data", "Heat")],
        ["scripts/Cool.ts", scriptTemplate("system", "Cool")],
      ]),
    );
    expect(result.problems).toEqual([]);
    expect(getComponentClass(scriptId("Mover"))).toBeDefined();
    expect(getDataComponentDef(scriptId("Heat"))).toBeDefined();
    expect(result.registered.systems).toEqual(["game.Cool"]);
  });
});

describe("creating a script", () => {
  let fs: MemoryFileSystem;

  beforeEach(async () => {
    Input.reset();
    closeAllScripts();
    fs = demoFolder();
    const project = await openFolderProject(fs, ROOT);
    useProjectAssets(project);
    currentProject.value = project;
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    openSceneFile(engine, project.mainScene!);
  });

  afterEach(() => replaceScripts(new Map()));

  /** New Script from Add Component on nodes `ids`, the dialog answered with `kind` and `name`. */
  const create = (kind: "behavior" | "data" | "system", name: string, ids: readonly string[]) => {
    vi.mocked(askNewScript).mockResolvedValueOnce({ kind, name });
    const addTo = ids.map((id) => ({ path: [id] as NodePath, node: openScene.value!.sync.nodeFor(id)! }));
    return newScript({ addTo });
  };

  it("writes it from the template, loads it, opens it in the Code panel and adds it to nodes", async () => {
    const path = await create("behavior", "Mover", ["ceiling", "bird"]);
    expect(path).toBe("scripts/Mover.ts");
    expect(fs.files.get(joinPath(ROOT, "scripts/Mover.ts"))).toBe(scriptTemplate("behavior", "Mover"));
    expect(openScripts.value).toEqual(["scripts/Mover.ts"]);
    expect(activeScript.value).toBe("scripts/Mover.ts");
    for (const id of ["ceiling", "bird"]) {
      expect(listComponents(openScene.value!.sync.nodeFor(id)!).map((c) => c.type)).toContain("game.Mover");
    }
    expect(openScene.value!.stack.undoLabel).toBe("Add Mover to 2 nodes");
    expect(status.value?.text).toBe("Created scripts/Mover.ts and added Mover.");
  });

  it("doesn't add a system to nodes", async () => {
    await create("system", "Cool", ["ceiling"]);
    expect(listComponents(openScene.value!.sync.nodeFor("ceiling")!).map((c) => c.type)).not.toContain("game.Cool");
    expect(status.value?.text).toBe("Created scripts/Cool.ts.");
  });
});
