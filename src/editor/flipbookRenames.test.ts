// A flipbook renamed in a draft of an image's import settings (ADR 0656): the draft marks it with the name it was saved
// under, and Apply (`applyImportSettings`, both hosts') points references to `image.png#Flip/<old>` at the new name, in
// closed files and in scenes open in tabs, without writing the mark into the sidecar.
import { afterEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { parseImportSettings } from "../engine/scene/importSettings";
import type { SpriteFlipbook } from "../engine/animation/sprites/sidecar";
import { readImportSettings } from "./assetImport";
import { applyImportSettings } from "./assetOps";
import type { SceneFile } from "./document";
import { flipbookRenames, renamedFlipbook, withoutRenameMarks } from "./flipbookRenames";
import { OrbitCamera } from "./OrbitCamera";
import { editorSettings, useProjectAssets } from "./projects";
import { createSceneTabs } from "./sceneTabs";
import { openScene, sceneCamera } from "./state";
import { closeTestProject, openTestProject } from "./testing";

const IMAGE = "images/hero.png";
const META = JSON.stringify({
  format: "myco.import@1",
  sprites: [{ name: "run_0", rect: [0, 0, 2, 2], pivot: [0.5, 0.5] }],
  flipbooks: { run: { slices: ["run_0"], fps: 8 }, idle: { slices: ["run_0"] } },
});
const uses = (clip: string) => JSON.stringify({ format: "myco.scene@5", nodes: [{ id: "p", name: "Player", components: [{ type: "test.flipbookRenames.Uses", data: { clip } }] }] });
const clipOf = (json: unknown) => ((json as SceneFile).nodes[0].components![0].data as { clip: string }).clip;

const run: SpriteFlipbook = { slices: ["run_0"], fps: 8, loop: true };

afterEach(() => {
  closeTestProject();
  sceneCamera.value = null;
});

describe("rename marks", () => {
  it("keep the name first saved across renames, drop it renamed back, and give the renames to follow", () => {
    const once = renamedFlipbook(run, "run", "sprint");
    const twice = renamedFlipbook(once, "sprint", "dash");
    expect(flipbookRenames({ run }, { dash: twice })).toEqual([["run", "dash"]]);
    expect(renamedFlipbook(twice, "dash", "run")).toEqual(run);
    expect(flipbookRenames({ run }, { run: renamedFlipbook(twice, "dash", "run") })).toEqual([]);
    // Swapped through a third name: two renames, followed together.
    const idle: SpriteFlipbook = { slices: ["idle_0"], fps: 6, loop: true };
    expect(flipbookRenames({ run, idle }, { idle: renamedFlipbook(run, "run", "idle"), run: renamedFlipbook(idle, "idle", "run") })).toEqual([
      ["run", "idle"],
      ["idle", "run"],
    ]);
    // A mark for a name the sidecar doesn't have (the flipbook was new) follows nothing.
    expect(flipbookRenames({}, { dash: twice })).toEqual([]);
    expect(withoutRenameMarks({ dash: twice })).toEqual({ dash: run });
  });
});

describe("applying a draft with a renamed flipbook", () => {
  it("points references at the new name in closed files and open scene tabs, and writes no mark", async () => {
    const { project } = await openTestProject({
      [IMAGE]: new Uint8Array([137, 80, 78, 71]),
      [`${IMAGE}.meta.json`]: META,
      "scenes/level.scene.json": uses(`asset:${IMAGE}#Flip/run`),
      "prefabs/hero.prefab.json": uses(`asset:${IMAGE}#Flip/run`),
      "prefabs/idle.prefab.json": uses(`asset:${IMAGE}#Flip/idle`),
    });
    useProjectAssets(project);
    Input.reset();
    const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const tabs = createSceneTabs({ world: () => engine.world, confirm: async () => ({ ok: true }) });
    try {
      await tabs.open("scenes/level.scene.json");
      const scene = openScene.value!;
      const saved = readImportSettings(project, IMAGE).settings;
      const { run: was, ...rest } = saved.flipbooks;
      const draft = { ...saved, flipbooks: { sprint: renamedFlipbook(was!, "run", "sprint"), ...rest } };

      const { written, updated } = await applyImportSettings(project, IMAGE, draft);

      expect(updated.sort()).toEqual(["prefabs/hero.prefab.json", "scenes/level.scene.json (unsaved)"]);
      expect(clipOf(JSON.parse(project.textOf("prefabs/hero.prefab.json")!))).toBe(`asset:${IMAGE}#Flip/sprint`);
      expect(clipOf(scene.doc.toJSON())).toBe(`asset:${IMAGE}#Flip/sprint`); // the tab's document, one undo step
      expect(clipOf(JSON.parse(project.textOf("prefabs/idle.prefab.json")!))).toBe(`asset:${IMAGE}#Flip/idle`);
      const sidecar = project.textOf(`${IMAGE}.meta.json`)!;
      expect(sidecar).not.toContain("renamedFrom");
      expect(Object.keys(parseImportSettings(JSON.parse(sidecar)).settings.flipbooks)).toEqual(["sprint", "idle"]);
      expect(flipbookRenames(readImportSettings(project, IMAGE).settings.flipbooks, written.flipbooks)).toEqual([]); // nothing left to follow
      expect(scene.stack.undo()).toBe(true);
      expect(clipOf(scene.doc.toJSON())).toBe(`asset:${IMAGE}#Flip/run`);
    } finally {
      await tabs.closeAll();
      engine.dispose();
    }
  });
});
