import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { CommandStack, SceneDocument } from "./document";
import { filterHierarchy } from "./hierarchyFilter";
import { moveNodes } from "./hierarchyEdit";
import { copyNodes, cutNodes, nodeClipboardFromText, nodeClipboardPayload, subtreeRoots, whyNotCopyable } from "./nodeClipboard";
import { insertNodes } from "./nodeInsertion";
import { clipboardText } from "./clipboard";
import { nodeDrag, startNodeDrag } from "./nodeDrag";
import { OrbitCamera } from "./OrbitCamera";
import { openSceneFile } from "./project";
import { editorSettings, useProjectAssets } from "./projects";
import { openScene, playState, sceneCamera, selectedKeys, status, type OpenScene } from "./state";
import { select } from "./inspectorTarget";
import { copySelection, nodeClipboard, pasteClipboard, pasteClipboardText, whyNotPasteAt, whyNotPasteHere } from "./hierarchyActions";
import { sampleProject } from "./testing";

/** A scene that isn't open in the editor, to paste into: its document and an undo stack. */
const sceneOf = (doc: SceneDocument) => ({ doc, stack: new CommandStack(doc) }) as unknown as OpenScene;

let scene: OpenScene;
let engine: Engine;

beforeEach(async () => {
  Input.reset();
  const project = sampleProject();
  useProjectAssets(project);
  engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
  sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
  openSceneFile(engine, project.mainScene!);
  scene = openScene.value!;
});

const name = (id: string) => scene.doc.node(id).name ?? id;

describe("copy and cut (pasting and duplicating: nodeInsertion.test.ts)", () => {
  it("copies whole subtrees (topmost selected nodes, in hierarchy order)", () => {
    const clip = copyNodes(scene.doc, ["bird-sprite", "ceiling", "bird"]);
    expect(clip.subtrees.map((s) => s.map((e) => e.id))).toEqual([["ceiling"], ["bird", "bird-sprite"]]);
    expect(whyNotCopyable(scene.doc, ["pipe/top"])).toMatch(/inside a prefab/);
    expect(whyNotCopyable(scene.doc, [])).toMatch(/select/);
  });

  it("cut removes the nodes in one step", () => {
    const { doc, stack } = scene;
    cutNodes(scene, ["bird"]);
    expect(doc.has("bird")).toBe(false);
    expect(doc.has("bird-sprite")).toBe(false);
    expect(stack.undoLabel).toBe("Cut Bird");
  });

  it("pastes nodes copied in another editor from their clipboard text", () => {
    const clip = copyNodes(scene.doc, ["bird"]);
    const read = nodeClipboardFromText(clipboardText(nodeClipboardPayload(clip)));
    expect(read).toEqual(clip);
    const other = new SceneDocument({ format: "myco.scene@1", nodes: [] }, "scenes/empty.scene.json");
    const made = insertNodes(sceneOf(other), { kind: "copies", clipboard: read }, { kind: "into", key: null });
    const root = made.ok ? made.keys[0]! : "";
    const names = (doc: SceneDocument, id: string) => doc.subtree(id).map((i) => doc.node(i).name);
    expect(names(other, root)).toEqual(names(scene.doc, "bird"));
    expect(other.fieldValue(root, "game.Bird", "visual")).toEqual({ $node: "bird-sprite" }); // re-pointed inside the copy
  });

  it("reads no nodes from text that isn't well-formed copied nodes", () => {
    const [bird, sprite] = copyNodes(scene.doc, ["bird"]).subtrees[0];
    const text = (subtrees: unknown, extra: object = {}) => JSON.stringify({ format: "myco.nodes@1", source: "scenes/a.scene.json", subtrees, ...extra });
    expect(nodeClipboardFromText(text([[bird, sprite]]))).not.toBeNull();
    expect(nodeClipboardFromText("Bird")).toBeNull(); // plain text
    expect(nodeClipboardFromText(text([[bird, sprite]], { format: "myco.shadergraph.clipboard@1" }))).toBeNull(); // another kind
    expect(nodeClipboardFromText(text([]))).toBeNull(); // nothing in it
    expect(nodeClipboardFromText(text([[sprite, bird]]))).toBeNull(); // a child before its parent
    expect(nodeClipboardFromText(text([[bird], [bird]]))).toBeNull(); // an id twice
    expect(nodeClipboardFromText(text([[{ name: "No id" }]]))).toBeNull();
    expect(nodeClipboardFromText(text([[{ ...bird, components: "none" }]]))).toBeNull();
    expect(nodeClipboardFromText(text([[bird, sprite]], { source: 3 }))).toBeNull();
  });
});

describe("moving several nodes", () => {
  it("moves them in order to a new parent as one step", () => {
    const { doc, stack } = scene;
    expect(moveNodes(scene, ["ceiling", "ground-collider"], "bird")).toBe(true);
    expect(doc.children("bird").slice(-2)).toEqual(["ceiling", "ground-collider"]);
    expect(stack.undoLabel).toBe("Move 2 nodes");
    stack.undo();
    expect(doc.parentOf("ceiling")).toBeNull();
    expect(doc.parentOf("ground-collider")).toBeNull();
  });

  it("places them before a sibling, keeping their order", () => {
    const { doc } = scene;
    moveNodes(scene, ["ceiling", "bird"], null, 0);
    expect(doc.roots().slice(0, 3)).toEqual(["ceiling", "bird", "camera"]);
  });

  it("drags the selection's topmost nodes when the row is selected", () => {
    const { doc } = scene;
    // A hierarchy panel in a window of its own: rows 20px tall, one per key, the pointer at y = 20 * row + 10 (the middle).
    const rows = ["bird", "camera", "ceiling"];
    const rowAt = (y: number) => {
      const key = rows[Math.floor(y / 20)];
      const row = { dataset: { key }, getBoundingClientRect: () => ({ top: Math.floor(y / 20) * 20, height: 20 }) };
      return { closest: (sel: string) => (sel === ".panel.hierarchy" ? {} : sel === ".tree .row" ? row : null) };
    };
    const win = Object.assign(new EventTarget(), { document: { elementFromPoint: (_x: number, y: number) => rowAt(y) } });
    const pointer = (type: string, y: number) => Object.assign(new Event(type), { clientX: 0, clientY: y, button: 0, view: win });
    const middleOf = (key: string) => rows.indexOf(key) * 20 + 10;

    select(["bird-sprite", "ceiling", "bird"]);
    startNodeDrag(pointer("pointerdown", middleOf("bird")) as unknown as PointerEvent, "bird");
    win.dispatchEvent(pointer("pointermove", middleOf("bird") + 1)); // under the threshold: still a click
    expect(nodeDrag.value).toBeNull();
    win.dispatchEvent(pointer("pointermove", middleOf("bird") + 8)); // below Bird
    expect(nodeDrag.value?.keys).toEqual(["ceiling", "bird"]);
    win.dispatchEvent(pointer("pointermove", middleOf("bird"))); // into Bird
    expect(nodeDrag.value?.problem).toMatch(/inside itself/);
    win.dispatchEvent(pointer("pointermove", middleOf("camera")));
    expect(nodeDrag.value).toMatchObject({ problem: null, target: { mode: "into", row: "camera", move: { parent: "camera" } } });
    win.dispatchEvent(pointer("pointerup", middleOf("camera")));
    expect(nodeDrag.value).toBeNull();
    expect(doc.children("camera").slice(-2)).toEqual(["ceiling", "bird"]);
    expect(selectedKeys.value).toEqual(["ceiling", "bird"]);

    // A row outside the selection drags just itself.
    startNodeDrag(pointer("pointerdown", middleOf("camera")) as unknown as PointerEvent, "camera");
    win.dispatchEvent(pointer("pointermove", middleOf("camera") + 30));
    expect(nodeDrag.value?.keys).toEqual(["camera"]);
    win.dispatchEvent(pointer("pointercancel", 0));
    expect(nodeDrag.value).toBeNull();
    expect(subtreeRoots(doc, ["bird-sprite", "bird"])).toEqual(["bird"]);

    // The open scene changing mid-drag: the dragged keys name the first scene's nodes, so nothing moves in the other.
    select(["ceiling"]);
    startNodeDrag(pointer("pointerdown", middleOf("ceiling")) as unknown as PointerEvent, "ceiling");
    win.dispatchEvent(pointer("pointermove", middleOf("bird")));
    expect(nodeDrag.value?.problem).toBeNull();
    openSceneFile(engine, "scenes/main.scene.json"); // the same file again: another tab's document, same ids
    const other = openScene.value!;
    win.dispatchEvent(pointer("pointermove", middleOf("bird")));
    expect(nodeDrag.value?.problem).toMatch(/another scene/);
    win.dispatchEvent(pointer("pointerup", middleOf("bird")));
    expect(other.doc.parentOf("ceiling")).not.toBe("bird");
  });
});

describe("hierarchy search", () => {
  it("matches names and shows their ancestors", () => {
    const f = filterHierarchy(scene.doc, "sprite")!;
    expect([...f.matches]).toContain("bird-sprite");
    expect(f.visible.has("bird")).toBe(true);
    expect(f.matches.has("bird")).toBe(false);
    expect(f.visible.has("ceiling")).toBe(false);
    expect(filterHierarchy(scene.doc, "   ")).toBeNull();
  });

  it("matches component types with t:", () => {
    const cams = filterHierarchy(scene.doc, "t:camera")!;
    expect([...cams.matches]).toEqual(["camera"]);
    const colliders = filterHierarchy(scene.doc, "t:BoxCollider2D")!;
    expect(colliders.matches.has("ceiling")).toBe(true);
    expect(colliders.matches.has("ground-collider")).toBe(true);
    // Prefab instances match by their prefab's components.
    const sprites = filterHierarchy(scene.doc, "t:spriterenderer")!;
    expect(sprites.matches.has("bg-a")).toBe(true);
    expect(sprites.matches.has("bird-sprite")).toBe(true);
    // Types and words together, in any case: both must match.
    const colliderCeiling = filterHierarchy(scene.doc, "T:BoxCollider2D  CEIL")!;
    expect([...colliderCeiling.matches]).toEqual(["ceiling"]);
    expect(filterHierarchy(scene.doc, "t:")).toBeNull(); // a bare "t:" is no query
  });
});

describe("the hierarchy's paste action", () => {
  it("says paste is unavailable while playing, as pasting refuses then", () => {
    select(["camera"]);
    expect(copySelection()).toBe(true);
    expect(whyNotPasteHere()).toBeNull();
    playState.value = "playing";
    try {
      expect(whyNotPasteHere()).toBe("stop playing to edit the scene");
      expect(whyNotPasteAt(null)).toBe("stop playing to edit the scene");
      expect(pasteClipboard()).toBe(false);
    } finally {
      playState.value = "edit";
    }
    expect(pasteClipboard()).toBe(true);
  });

  describe("with the system clipboard's text", () => {
    let system = "";
    beforeEach(() => {
      system = "";
      vi.stubGlobal("navigator", { clipboard: { writeText: (t: string) => ((system = t), Promise.resolve()) } });
    });
    afterEach(() => void vi.unstubAllGlobals());

    /** Nodes copied in another editor process: a scene of its own, written as that editor writes them. */
    const copiedElsewhere = () => {
      const doc = new SceneDocument({ format: "myco.scene@1", nodes: [{ id: "lamp", name: "Lamp" }] }, "scenes/far.scene.json");
      return clipboardText(nodeClipboardPayload(copyNodes(doc, ["lamp"])));
    };

    it("pastes nodes copied in another editor since this one's copy, which become its clipboard", async () => {
      select(["camera"]);
      copySelection();
      await Promise.resolve();
      expect(pasteClipboardText(copiedElsewhere())).toBe(true);
      expect(selectedKeys.value.map(name)).toEqual(["Lamp"]);
      expect(nodeClipboard.value?.source).toBe("scenes/far.scene.json");
    });

    it("pastes its own copy when the text is what it wrote, or isn't nodes", async () => {
      select(["camera"]);
      copySelection();
      await Promise.resolve();
      expect(pasteClipboardText(system)).toBe(true);
      expect(selectedKeys.value.map(name)).toEqual(["Camera (1)"]);
      expect(pasteClipboardText('{"format":"myco.nodes@1","subtrees":"broken"}')).toBe(true);
      expect(pasteClipboardText("hello")).toBe(true);
      expect(scene.doc.roots().filter((id) => name(id).startsWith("Camera"))).toHaveLength(4);
    });

    it("says why when the text's nodes instance a prefab this project lacks", () => {
      nodeClipboard.value = null;
      const text = JSON.stringify({ format: "myco.nodes@1", source: "scenes/far.scene.json", subtrees: [[{ id: "hills", prefab: "prefabs/hills.prefab.json" }]] });
      expect(pasteClipboardText(text)).toBe(false);
      expect(status.value?.text).toBe("Can't paste: the prefab prefabs/hills.prefab.json isn't in this project.");
    });
  });
});
