// The node commands' availability (ADR 0543): one rule, the commands' own, read by the Edit menu and the Hierarchy's
// menu alike; and the Hierarchy's row clicks (the one list click rule).
import { beforeEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { OrbitCamera } from "./OrbitCamera";
import { openSceneFile } from "./project";
import { editorSettings, useProjectAssets } from "./projects";
import { openScene, playState, sceneCamera, selectedKeys, status, type OpenScene } from "./state";
import { select } from "./inspectorTarget";
import { whyNotNodeCommand } from "./hierarchyActions";
import { deleteSelected } from "./deleteSelection";
import { hierarchyMenu, openHierarchyMenu } from "./hierarchyMenus";
import { HierarchyView } from "./hierarchyView";
import { liveMenuState } from "./menuBarLive";
import { AddNode } from "./document";
import { sampleProject } from "./testing";

let scene: OpenScene;

beforeEach(async () => {
  Input.reset();
  const project = sampleProject();
  useProjectAssets(project);
  const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
  sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
  openSceneFile(engine, project.mainScene!);
  scene = openScene.value!;
  scene.stack.execute(new AddNode({ id: "pipe", prefab: "prefabs/pipe-pair.prefab.json" })); // inner nodes pipe/top, pipe/bottom, pipe/gate
  playState.value = "edit";
});

/** The Edit menu's reasons, with the Hierarchy's nodes as its target. */
const editMenu = () => liveMenuState({ newProject: () => {}, assetsFocused: () => false }).nodes;

/** The reasons the Hierarchy's right-click menu on `key` shows, by label. */
function rowMenu(key: string): Record<string, unknown> {
  openHierarchyMenu(0, 0, key);
  return Object.fromEntries(hierarchyMenu.value!.items.map((i) => [i.label, i.disabled]));
}

/** A node inside the prefab instance `pipe`. */
const innerKey = () => "pipe/top";

describe("the node commands' availability", () => {
  it("lets Delete remove nodes inside a prefab instance on their own, in the Edit menu as in the Hierarchy and the Delete key", async () => {
    const inner = innerKey();
    select([inner]);
    expect(whyNotNodeCommand("delete")).toBeNull();
    expect(editMenu().delete).toBeNull(); // it said "nodes inside a prefab are removed in the prefab"
    expect(rowMenu(inner).Delete).toBeNull();
    expect(await deleteSelected()).toBe(true);
    expect(scene.stack.undoLabel).toBe("Remove node");
  });

  it("refuses nodes inside a prefab together with others, saying the same everywhere", async () => {
    select([innerKey(), "camera"]);
    const reason = "can't delete nodes inside a prefab together with others";
    expect(editMenu().delete).toBe(reason);
    expect(rowMenu("camera").Delete).toBe(reason);
    expect(await deleteSelected()).toBe(false);
    expect(status.value?.text).toBe(`Can't delete: ${reason}.`);
  });

  it("gives the menus the commands' reasons: nothing selected, inside a prefab, play mode", () => {
    select([]);
    expect(editMenu()).toMatchObject({ cut: "select something first", copy: "select something first", duplicate: "select something first", delete: "select something first", paste: "nothing copied" });
    select([innerKey()]);
    expect(editMenu().copy).toBe("nodes inside a prefab are copied in the prefab");
    select(["camera"]);
    expect(editMenu()).toMatchObject({ cut: null, copy: null, duplicate: null, delete: null });
    playState.value = "playing";
    expect(editMenu()).toMatchObject({ cut: "stop playing to cut nodes", copy: null, duplicate: "stop playing to duplicate nodes", delete: "stop playing to delete nodes" });
    const row = rowMenu("camera");
    expect([row.Cut, row.Copy, row.Duplicate, row.Delete]).toEqual(["stop playing to cut nodes", null, "stop playing to duplicate nodes", "stop playing to delete nodes"]);
  });
});

describe("the Hierarchy's row clicks", () => {
  const plain = (visible: string[]) => ({ toggle: false, range: false, visible });
  const shift = (visible: string[]) => ({ toggle: false, range: true, visible });

  it("Shift+click takes the scene rows from the anchor, skipping UI element and bone rows", () => {
    const view = new HierarchyView();
    const rows = ["a", "ui:x", "b", "bone:p:b>hip", "c"];
    view.selectRow("a", plain(rows));
    view.selectRow("c", shift(rows));
    expect(selectedKeys.value).toEqual(["a", "b", "c"]);
  });

  it("a Shift+click whose anchor row is gone (deleted, filtered out) makes the clicked row the anchor", () => {
    const view = new HierarchyView();
    view.selectRow("a", plain(["a", "b", "c", "d"]));
    const rows = ["b", "c", "d"]; // "a" went
    view.selectRow("b", shift(rows));
    expect(selectedKeys.value).toEqual(["b"]);
    view.selectRow("d", shift(rows)); // it kept the gone anchor and selected just "d"
    expect(selectedKeys.value).toEqual(["b", "c", "d"]);
  });
});
