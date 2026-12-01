// Saving a prefab whose node ids changed (Change Id) follows them into its instances' overrides elsewhere (ADR 0648):
// scenes and prefabs on disk, nested instances included, and scenes open in tabs as one undo step.
import { afterEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { AddNode, RemoveNode, SetField, type SceneFile } from "./document";
import { renameNodeId } from "./nodeEdits";
import { OrbitCamera } from "./OrbitCamera";
import { saveOpenScene } from "./project";
import { editorSettings, useProjectAssets, type EditorProject } from "./projects";
import { createSceneTabs } from "./sceneTabs";
import { openScene, openScenes, sceneCamera } from "./state";
import { closeTestProject, openTestProject } from "./testing";

const PIPE = "prefabs/pipe.prefab.json";
const file = (nodes: unknown[]) => JSON.stringify({ format: "myco.scene@5", nodes });
const FILES = {
  [PIPE]: file([{ id: "pair", name: "Pair" }, { id: "top", name: "Top", parent: "pair" }, { id: "bottom", name: "Bottom", parent: "pair" }]),
  "prefabs/rack.prefab.json": file([{ id: "rack", name: "Rack" }, { id: "p", parent: "rack", prefab: PIPE, overrides: [{ target: ["top"], name: "RackTop" }] }]),
  "scenes/a.scene.json": file([
    { id: "i", prefab: PIPE, overrides: [{ target: ["top"], name: "A" }, { target: ["bottom"], active: false }, { name: "Root" }] },
    { id: "r", prefab: "prefabs/rack.prefab.json", overrides: [{ target: ["p", "top"], name: "Deep" }] },
    { id: "top", name: "A scene node of the same id" },
  ]),
  "scenes/b.scene.json": file([{ id: "j", prefab: PIPE, overrides: [{ target: ["top"], active: false }] }]),
};

const targets = (json: SceneFile, id: string) => json.nodes.find((n) => n.id === id)!.overrides!.map((o) => o.target ?? []);
const onDisk = (project: EditorProject, path: string) => JSON.parse(project.textOf(path)!) as SceneFile;

afterEach(() => {
  closeTestProject();
  sceneCamera.value = null;
});

describe("Change Id in a prefab, saved", () => {
  it("follows the new id into instance overrides in other scenes and prefabs, and back after an undo", async () => {
    const { project } = await openTestProject(FILES);
    useProjectAssets(project);
    Input.reset();
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
    try {
      await tabs.open("scenes/b.scene.json");
      const aside = openScene.value!;
      await tabs.open(PIPE);
      const prefab = openScene.value!;
      expect(openScenes.value).toEqual([aside, prefab]);

      expect(renameNodeId(prefab, "top", "upper")).toBeNull();
      // Not saved yet: nothing else changes, so no file names an id the prefab on disk lacks.
      expect(targets(onDisk(project, "scenes/a.scene.json"), "i")).toEqual([["top"], ["bottom"], []]);
      expect(targets(aside.doc.toJSON(), "j")).toEqual([["top"]]);

      const followed = await saveOpenScene();
      expect([...followed].sort()).toEqual(["prefabs/rack.prefab.json", "scenes/a.scene.json", "scenes/b.scene.json (unsaved)"]);
      const a = onDisk(project, "scenes/a.scene.json");
      expect(targets(a, "i")).toEqual([["upper"], ["bottom"], []]);
      expect(targets(a, "r")).toEqual([["p", "upper"]]); // through the nested instance in rack
      expect(a.nodes.some((n) => n.id === "top")).toBe(true); // the scene's own node of that id is another node
      expect(targets(onDisk(project, "prefabs/rack.prefab.json"), "p")).toEqual([["upper"]]);
      // Open in a tab: its document, as one undo step; the file waits for the tab's save.
      expect(targets(aside.doc.toJSON(), "j")).toEqual([["upper"]]);
      expect(targets(onDisk(project, "scenes/b.scene.json"), "j")).toEqual([["top"]]);
      expect(aside.stack.undoLabel).toBe("Follow id top → upper in pipe.prefab.json");

      // Undoing the Change Id and saving again takes the instances back to the old id.
      expect(prefab.stack.undo()).toBe(true);
      expect(await saveOpenScene()).toContain("scenes/a.scene.json");
      expect(targets(onDisk(project, "scenes/a.scene.json"), "i")).toEqual([["top"], ["bottom"], []]);
      expect(targets(onDisk(project, "scenes/a.scene.json"), "r")).toEqual([["p", "top"]]);

      // A save with no id change touches nothing else.
      prefab.stack.execute(new SetField("bottom", "engine.Transform", "position", [0, 1, 0]));
      expect(await saveOpenScene()).toEqual([]);
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });

  it("follows chained renames and a swap, and not an id whose node was deleted", async () => {
    const { project } = await openTestProject(FILES);
    useProjectAssets(project);
    Input.reset();
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
    try {
      await tabs.open(PIPE);
      const prefab = openScene.value!;
      // Swap top and bottom through a spare id.
      renameNodeId(prefab, "top", "spare");
      renameNodeId(prefab, "bottom", "top");
      renameNodeId(prefab, "spare", "bottom");
      await saveOpenScene();
      expect(targets(onDisk(project, "scenes/a.scene.json"), "i")).toEqual([["bottom"], ["top"], []]);

      // A new node that takes a deleted node's id, then a new id, isn't the deleted node: its overrides stay as they were.
      prefab.stack.execute(new RemoveNode("top"));
      prefab.stack.execute(new AddNode({ id: "top", name: "New" }, { parent: "pair" }));
      renameNodeId(prefab, "top", "fresh");
      expect(await saveOpenScene()).toEqual([]);
      expect(targets(onDisk(project, "scenes/a.scene.json"), "i")).toEqual([["bottom"], ["top"], []]);
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });

  it("follows an id changed after a save made while a gesture was open", async () => {
    const { project } = await openTestProject(FILES);
    useProjectAssets(project);
    Input.reset();
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
    try {
      await tabs.open(PIPE);
      const prefab = openScene.value!;
      // Saved mid-drag (ADR 0611): the file matches no state, so the scene stays dirty.
      prefab.stack.beginGroup("Drag");
      prefab.stack.execute(new SetField("bottom", "engine.Transform", "position", [0, 2, 0]));
      expect(await saveOpenScene()).toEqual([]);
      prefab.stack.endGroup();
      expect(prefab.stack.dirty).toBe(true);

      renameNodeId(prefab, "top", "upper");
      expect(await saveOpenScene()).toContain("scenes/a.scene.json");
      expect(targets(onDisk(project, "scenes/a.scene.json"), "i")).toEqual([["upper"], ["bottom"], []]);
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });
});
