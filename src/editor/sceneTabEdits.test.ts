// A prefab open in a tab follows Apply written into its file from another tab (ADR 0652): its document takes the
// change as one undo step, unsaved edits kept, so saving the tab doesn't write over the applied overrides. And a
// project file edit of a prefab on disk refreshes the open scene's instances of it, nested ones included.
import { afterEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { SetField, type SceneFile } from "./document";
import { applyPrefabOverrides } from "./nodeEdits";
import { OrbitCamera } from "./OrbitCamera";
import { saveOpenScene } from "./project";
import { editorSettings, useProjectAssets, type EditorProject } from "./projects";
import { createSceneTabs } from "./sceneTabs";
import { editProjectFiles, type ProjectFileEdit } from "./projectFileEdits";
import { openScene, sceneCamera } from "./state";
import { closeTestProject, openTestProject } from "./testing";

const PIPE = "prefabs/pipe.prefab.json";
const file = (nodes: unknown[]) => JSON.stringify({ format: "myco.scene@5", nodes });
const FILES = {
  [PIPE]: file([{ id: "pair", name: "Pair" }, { id: "top", name: "Top", parent: "pair" }, { id: "bottom", name: "Bottom", parent: "pair" }]),
  "scenes/a.scene.json": file([{ id: "i", prefab: PIPE, overrides: [{ target: ["top"], name: "A" }] }]),
};

const nameOn = (json: SceneFile, id: string) => json.nodes.find((n) => n.id === id)!.name;
const onDisk = (project: EditorProject, path: string) => JSON.parse(project.textOf(path)!) as SceneFile;

afterEach(() => {
  closeTestProject();
  sceneCamera.value = null;
});

async function setup() {
  const { project } = await openTestProject(FILES);
  useProjectAssets(project);
  Input.reset();
  const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
  sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
  const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
  return { project, engine, tabs };
}

describe("Apply into a prefab open in a tab", () => {
  it("changes the tab's document with its unsaved edits kept, and its save keeps the applied overrides", async () => {
    const { project, engine, tabs } = await setup();
    try {
      await tabs.open(PIPE);
      const prefab = openScene.value!;
      prefab.stack.execute(new SetField("bottom", "engine.Transform", "position", [0, 1, 0]));
      await tabs.open("scenes/a.scene.json");
      expect(await applyPrefabOverrides(openScene.value!, project, [["i"]])).toBe(1);
      expect(nameOn(onDisk(project, PIPE), "top")).toBe("A");
      // The tab shows it, as one step on top of its unsaved edit, and stays unsaved.
      expect(nameOn(prefab.doc.toJSON(), "top")).toBe("A");
      expect(prefab.stack.undoLabel).toBe("Apply to pipe.prefab.json from a.scene.json");
      expect(prefab.stack.dirty).toBe(true);

      await tabs.open(PIPE);
      await saveOpenScene();
      const saved = onDisk(project, PIPE);
      expect(nameOn(saved, "top")).toBe("A");
      expect(saved.nodes.find((n) => n.id === "bottom")!.components).toBeDefined(); // the unsaved edit went too
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });

  it("leaves a tab with no unsaved edits saved, holding the file as written", async () => {
    const { project, engine, tabs } = await setup();
    try {
      await tabs.open(PIPE);
      const prefab = openScene.value!;
      await tabs.open("scenes/a.scene.json");
      expect(await applyPrefabOverrides(openScene.value!, project, [["i"]])).toBe(1);
      expect(nameOn(prefab.doc.toJSON(), "top")).toBe("A");
      expect(prefab.stack.dirty).toBe(false);
      // Undoing it in the tab is an unsaved change: saving would take the applied name back out of the file.
      expect(prefab.stack.undo()).toBe(true);
      expect(prefab.stack.dirty).toBe(true);
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });
});

describe("a project file edit of a prefab on disk", () => {
  it("refreshes the open scene's instances of prefabs that nest it", async () => {
    const { project, engine, tabs } = await setup();
    await project.writeText("prefabs/rack.prefab.json", file([{ id: "rack", name: "Rack" }, { id: "p", parent: "rack", prefab: PIPE }]));
    await project.writeText("scenes/r.scene.json", file([{ id: "r", prefab: "prefabs/rack.prefab.json" }, { id: "i", prefab: PIPE }]));
    try {
      await tabs.open("scenes/r.scene.json");
      const scene = openScene.value!;
      expect(scene.sync.nodeFor(["r", "p", "top"])!.name).toBe("Top");
      const rename: ProjectFileEdit = {
        mentioned: (text) => text.includes('"Top"'),
        scene: (f) => (f.nodes.some((n) => n.name === "Top") ? { ...f, nodes: f.nodes.map((n) => (n.name === "Top" ? { ...n, name: "Upper" } : n)) } : null),
        settings: () => null,
        json: () => null,
      };
      expect(await editProjectFiles(project, rename, "Rename")).toEqual([PIPE]);
      expect(scene.sync.nodeFor(["i", "top"])!.name).toBe("Upper");
      expect(scene.sync.nodeFor(["r", "p", "top"])!.name).toBe("Upper"); // through the rack
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });

  it("refreshes instances whose overrides add an instance of it (ADR 0656)", async () => {
    const { project, engine, tabs } = await setup();
    await project.writeText("prefabs/holder.prefab.json", file([{ id: "holder", name: "Holder" }]));
    await project.writeText("scenes/h.scene.json", file([{ id: "h", prefab: "prefabs/holder.prefab.json", overrides: [{ target: [], addNodes: [{ id: "added", prefab: PIPE }] }] }]));
    try {
      await tabs.open("scenes/h.scene.json");
      const scene = openScene.value!;
      expect(scene.sync.nodeFor(["h", "added", "top"])!.name).toBe("Top");
      const rename: ProjectFileEdit = {
        mentioned: (text) => text.includes('"Top"'),
        scene: (f) => (f.nodes.some((n) => n.name === "Top") ? { ...f, nodes: f.nodes.map((n) => (n.name === "Top" ? { ...n, name: "Upper" } : n)) } : null),
        settings: () => null,
        json: () => null,
      };
      expect(await editProjectFiles(project, rename, "Rename")).toEqual([PIPE]);
      expect(scene.sync.nodeFor(["h", "added", "top"])!.name).toBe("Upper");
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });
});
