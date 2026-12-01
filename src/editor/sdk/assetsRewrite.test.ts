// `editor.assets.rewrite` (ADR 0618, 0620, 0645) with scenes open in tabs: every tab's document takes the change as one
// undo step, the active tab's and those put aside, and no open tab's file is written underneath it.
import { afterEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input } from "../../engine";
import type { SceneFile } from "../document";
import { OrbitCamera } from "../OrbitCamera";
import { editorSettings, useProjectAssets } from "../projects";
import { createSceneTabs } from "../sceneTabs";
import { openScene, openScenes, sceneCamera } from "../state";
import { closeTestProject, openTestProject } from "../testing";
import { editor } from "./index";

const scene = (name: string) => JSON.stringify({ format: "myco.scene@1", nodes: [{ id: "n", name, components: [] }] });
/** Rename the node named "Old" to "New" in a scene. */
const renameNode = (file: SceneFile): SceneFile | null =>
  file.nodes.some((n) => n.name === "Old") ? { ...file, nodes: file.nodes.map((n) => (n.name === "Old" ? { ...n, name: "New" } : n)) } : null;
const names = (json: unknown) => (json as SceneFile).nodes.map((n) => n.name);

afterEach(() => {
  closeTestProject();
  sceneCamera.value = null;
});

describe("editor.assets.rewrite with scenes open in tabs", () => {
  it("changes the documents of the active tab and of a tab put aside, as one undo step each, leaving their files alone", async () => {
    const { project } = await openTestProject({ "a.scene.json": scene("Old"), "b.scene.json": scene("Old"), "c.scene.json": scene("Old") });
    useProjectAssets(project);
    Input.reset();
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
    try {
      await tabs.open("a.scene.json");
      const aside = openScene.value!;
      await tabs.open("b.scene.json");
      const active = openScene.value!;
      expect(openScenes.value).toEqual([aside, active]);

      const changed = await editor.assets.rewrite(project, { mentioned: (t) => t.includes("Old"), json: () => null, scene: renameNode, label: "Rename Old" });

      expect(changed.sort()).toEqual(["a.scene.json (unsaved)", "b.scene.json (unsaved)", "c.scene.json"]);
      expect(names(JSON.parse(project.textOf("c.scene.json")!))).toEqual(["New"]); // not open: its file
      // Open in a tab: the document changed, the file didn't (saving the tab keeps it; a file written underneath would be
      // saved over by the tab, and the tab put aside would show the old contents when it came back).
      expect(names(JSON.parse(project.textOf("a.scene.json")!))).toEqual(["Old"]);
      expect(names(JSON.parse(project.textOf("b.scene.json")!))).toEqual(["Old"]);
      expect(names(aside.doc.toJSON())).toEqual(["New"]);
      expect(names(active.doc.toJSON())).toEqual(["New"]);
      expect(active.sync.nodeFor("n")!.name).toBe("New");
      expect(aside.stack.undo()).toBe(true);
      expect(names(aside.doc.toJSON())).toEqual(["Old"]);

      tabs.activate(aside);
      expect(aside.sync.nodeFor("n")!.name).toBe("Old");
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });
});
