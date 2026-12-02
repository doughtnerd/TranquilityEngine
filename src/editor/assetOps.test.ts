import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, Input } from "../engine";
import { SpriteRenderer } from "../engine/render/components";
import { deleteAssets, whyNotDeletable } from "./assetDelete";
import { DEFAULT_CONTEXT_PATH } from "../engine/input/contexts";
import { assetClipboard, duplicateAssets, freePath, moveAssets, moveAssetsTo, newFolder, pasteAssets, renameAsset, splitExtension, whyNotMovable, whyNotMoveTarget, whyNotValidName } from "./assetOps";
import { OrbitCamera } from "./OrbitCamera";
import { askBeforeDeletingAssets } from "./preferences";
import { openSceneFile } from "./project";
import { editorSettings, joinPath, openFolderProject, useProjectAssets, type EditorProject } from "./projects";
import { replaceScripts } from "./scriptLoader";
import { reloadScripts } from "./session";
import { currentProject, openScene, sceneCamera, scriptsVersion, status } from "./state";
import { MemoryFileSystem, ROOT, demoFolder, useCoreAssetKinds } from "./testing";

useCoreAssetKinds();

let fs: MemoryFileSystem;
let project: EditorProject;
const onDisk = (path: string) => fs.files.get(joinPath(ROOT, path));

beforeEach(async () => {
  Input.reset();
  fs = demoFolder();
  fs.files.set(joinPath(ROOT, "scripts/Spinner.ts"), `import { GameBehavior, behavior } from "myco";\n@behavior("game.Spinner")\nexport class Spinner extends GameBehavior {}\n`);
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  await replaceScripts(project.scripts);
  const engine = await Engine.create({ headless: true, kind: "editor", project: editorSettings(project) });
  sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
  openSceneFile(engine, project.mainScene!);
  askBeforeDeletingAssets.value = false;
});

afterEach(async () => {
  askBeforeDeletingAssets.value = true;
  assetClipboard.value = null;
  await replaceScripts(new Map());
});

describe("names", () => {
  it("splits extensions, counting a kind's compound extension (.prefab.json) as one", () => {
    expect(splitExtension("bird.png")).toEqual(["bird", ".png"]);
    expect(splitExtension("pipe-pair.prefab.json")).toEqual(["pipe-pair", ".prefab.json"]);
    expect(splitExtension("README")).toEqual(["README", ""]);
  });

  it("finds a free name, and refuses bad ones", () => {
    expect(freePath(project, "images", "bird.png")).toBe("images/bird.png");
    expect(freePath(project, "images", "background.png")).toBe("images/background 2.png");
    expect(freePath(project, "images", "background.png", true)).toBe("images/background copy.png");
    expect(freePath(project, "", "images")).toBe("images 2");
    expect(whyNotValidName("a/b")).toMatch(/can't contain/);
    expect(whyNotValidName(" ")).toMatch(/empty/);
    expect(whyNotValidName("ok.png")).toBeNull();
  });
});

describe("renaming and moving", () => {
  it("renames an image on disk and updates the prefab that uses it; the open scene shows it", async () => {
    expect(await renameAsset("images/background.png", "sky.png")).toBe(true);
    expect(onDisk("images/background.png")).toBeUndefined();
    expect(onDisk("images/sky.png")).toBeInstanceOf(Uint8Array);
    expect(project.files).toContain("images/sky.png");
    expect(onDisk("prefabs/background.prefab.json")).toContain('"asset:images/sky.png"');
    expect(status.value?.text).toBe("Renamed images/background.png to images/sky.png. Updated references in prefabs/background.prefab.json.");
    const sprite = openScene.value!.sync.nodeFor("bg-a")!.getBehavior(SpriteRenderer) ?? openScene.value!.sync.nodeFor("bg-a")!.children[0]?.getBehavior(SpriteRenderer);
    expect(sprite?.sprite).toBe("images/sky.png");
  });

  it("moves a prefab into a new folder; the open scene's instances follow as one undo step", async () => {
    const folder = (await newFolder("prefabs"))!;
    expect(folder).toBe("prefabs/New Folder");
    expect(project.folders).toContain("prefabs/New Folder");
    expect(await moveAssetsTo(["prefabs/background.prefab.json"], folder)).toBe(true);
    const { doc, stack } = openScene.value!;
    expect(doc.node("bg-a").prefab).toBe("prefabs/New Folder/background.prefab.json");
    expect(openScene.value!.sync.nodeFor("bg-a")).not.toBeNull();
    expect(stack.undoLabel).toBe("Update references to background.prefab.json");
    expect(status.value?.text).toMatch(/Updated references in scenes\/main\.scene\.json \(unsaved\)/);
  });

  it("moves a folder with everything in it, and updates paths inside it and project.json", async () => {
    expect(await moveAssets([["prefabs", "things/prefabs"]])).toBe(true);
    expect(project.files).toContain("things/prefabs/music.prefab.json");
    expect(project.folders).not.toContain("prefabs");
    expect(JSON.parse(onDisk("project.json") as string).autoload).toEqual(["things/prefabs/music.prefab.json"]);
    expect(openScene.value!.doc.node("bg-a").prefab).toBe("things/prefabs/background.prefab.json");
  });

  it("moves a script out of scripts/: scripts live anywhere in the project (ADR 0669)", async () => {
    expect(await moveAssetsTo(["scripts/Spinner.ts"], "images")).toBe(true);
    expect(project.scripts.has("images/Spinner.ts")).toBe(true);
    expect(project.scripts.has("scripts/Spinner.ts")).toBe(false);
  });

  it("refuses moves that can't work", async () => {
    expect(await moveAssets([["scenes", "other/scenes"]])).toBe(false);
    expect(status.value?.text).toMatch(/holds the scene open now/);
    expect(await moveAssets([["images", "images/inner"]])).toBe(false);
    expect(status.value?.text).toMatch(/into itself/);
    expect(await renameAsset("images/PipeUp.png", "PipeDown.png")).toBe(false);
    expect(status.value?.text).toMatch(/already exists/);
    expect(whyNotMoveTarget(["images/"], "images/sub")).toMatch(/inside itself/);
    expect(whyNotMoveTarget(["images/bird.png"], "images")).toMatch(/already/);
  });

  it("refuses to move two items of one name into one folder (the second would replace the first)", async () => {
    fs.files.set(joinPath(ROOT, "music/background.png"), new Uint8Array([7]));
    await project.rereadFiles(["music/background.png"]);
    const before = onDisk("images/background.png");
    expect(await moveAssetsTo(["images/background.png", "music/background.png"], "prefabs")).toBe(false);
    expect(onDisk("images/background.png")).toBe(before);
    expect(onDisk("music/background.png")).toEqual(new Uint8Array([7]));
    expect(onDisk("prefabs/background.png")).toBeUndefined();
    expect(status.value?.text).toBe("Can't move: two items would be prefabs/background.png.");
  });

  it("compares names in any letter case, as Windows and macOS folders do (ADR 0639)", async () => {
    // Moved beside a file whose name differs only in case: refused up front, before anything moves.
    fs.files.set(joinPath(ROOT, "music/Background.png"), new Uint8Array([7]));
    await project.rereadFiles(["music/Background.png"]);
    expect(await moveAssetsTo(["music/Background.png"], "images")).toBe(false);
    expect(status.value?.text).toBe("Can't move: images/Background.png already exists.");
    expect(onDisk("music/Background.png")).toEqual(new Uint8Array([7]));
    expect(await renameAsset("images/PipeUp.png", "pipedown.png")).toBe(false);
    expect(status.value?.text).toMatch(/already exists/);
    // Two items bound for names that differ only in case.
    expect(await moveAssetsTo(["images/background.png", "music/Background.png"], "prefabs")).toBe(false);
    expect(status.value?.text).toBe("Can't move: two items would be prefabs/Background.png.");
    expect(project.files).toContain("images/background.png");
    // Changing the case of an item's own name is a rename like any other.
    expect(await renameAsset("images/PipeUp.png", "pipeup.png")).toBe(true);
    expect(project.files).toContain("images/pipeup.png");
  });

  it("reloads the project's code when a move that moved a script stops partway", async () => {
    await project.writeScript("scripts/Other.ts", "export const x = 1;\n");
    const rename = fs.rename.bind(fs);
    fs.rename = async (from, to) => (from.includes("Other") ? Promise.reject(new Error("locked")) : rename(from, to));
    const before = scriptsVersion.value;
    expect(await moveAssetsTo(["scripts/Spinner.ts", "scripts/Other.ts"], "scripts/sub")).toBe(false);
    expect(project.scripts.has("scripts/sub/Spinner.ts")).toBe(true);
    expect(scriptsVersion.value).toBeGreaterThan(before); // the Assets panel and the code follow the script that moved
  });
});

describe("copying", () => {
  it("duplicates files and folders beside themselves", async () => {
    expect(await duplicateAssets(["images/background.png"])).toEqual(["images/background copy.png"]);
    expect(onDisk("images/background copy.png")).toBeInstanceOf(Uint8Array);
    expect(await duplicateAssets(["music/"])).toEqual(["music copy/"]);
    expect(project.files).toContain("music copy/town.mp3");
    expect(await duplicateAssets(["scripts/Spinner.ts"])).toEqual(["scripts/Spinner copy.ts"]);
    expect(project.scripts.has("scripts/Spinner copy.ts")).toBe(true);
  });

  it("pastes copies, or moves after a cut", async () => {
    assetClipboard.value = { entries: ["images/ground.jpg"], cut: false };
    expect(await pasteAssets("music")).toEqual(["music/ground.jpg"]);
    expect(project.files).toContain("images/ground.jpg");
    assetClipboard.value = { entries: ["images/ground.jpg"], cut: true };
    expect(await pasteAssets("music")).toEqual([]); // the name's taken there now
    expect(status.value?.text).toMatch(/already exists/);
    assetClipboard.value = { entries: ["images/"], cut: false };
    expect(await pasteAssets("images")).toEqual([]);
    expect(status.value?.text).toBe("Can't paste here: images can't go inside itself."); // refused up front (ADR 0241)
    assetClipboard.value = { entries: ["images/PipeUp.png"], cut: true };
    expect(await pasteAssets("")).toEqual(["PipeUp.png"]);
    expect(project.files).toContain("PipeUp.png");
    expect(assetClipboard.value).toBeNull();
  });
});

describe("deleting several", () => {
  it("deletes files and folders together, cleaning references to everything inside", async () => {
    expect(await deleteAssets(["music/", "images/PipeUp.png"])).toBe(true);
    expect(project.files.some((f) => f.startsWith("music/"))).toBe(false);
    expect(project.folders).not.toContain("music");
    expect(onDisk("images/PipeUp.png")).toBeUndefined();
    expect(onDisk("prefabs/music.prefab.json")).not.toContain("town.mp3");
    expect(status.value?.text).toMatch(/^Deleted 2 items\. Removed references from /);
  });
});

describe("project code (ADR 0605)", () => {
  // A Svelte component compiles with the scripts and is its file's asset value (ADR 0423): what a UIView mounts.
  const compiled = (path: string) => Assets.has(path) && typeof Assets.get(path) !== "string";

  it("reloads after moving or deleting a Svelte component, so it serves from its new path and not its old one", { timeout: 60_000 }, async () => {
    await project.writeFile("ui/Hud.svelte", "<p>hi</p>\n");
    await reloadScripts();
    expect(compiled("ui/Hud.svelte")).toBe(true);

    expect(await moveAssets([["ui/Hud.svelte", "ui/hud/Hud.svelte"]])).toBe(true);
    expect(compiled("ui/hud/Hud.svelte")).toBe(true);
    expect(Assets.has("ui/Hud.svelte")).toBe(false);

    expect(await deleteAssets(["ui/hud/Hud.svelte"])).toBe(true);
    expect(Assets.has("ui/hud/Hud.svelte")).toBe(false);
  });
});

describe("the default input context (ADR 0433)", () => {
  it("is in the project, and can't be renamed, moved or deleted, nor can the folder that holds it", async () => {
    expect(project.files).toContain(DEFAULT_CONTEXT_PATH);
    expect(whyNotMovable(project, [DEFAULT_CONTEXT_PATH])).toMatch(/default input context/);
    expect(whyNotDeletable(project, [DEFAULT_CONTEXT_PATH])).toMatch(/default input context/);
    expect(whyNotMovable(project, ["input/"])).toMatch(/default input context/);
    expect(whyNotDeletable(project, ["input/"])).toMatch(/default input context/);
    expect(await renameAsset(DEFAULT_CONTEXT_PATH, "other")).toBe(false);
    expect(await moveAssetsTo([DEFAULT_CONTEXT_PATH], "images")).toBe(false);
    expect(await moveAssets([["input", "ctl"]])).toBe(false);
    expect(await deleteAssets([DEFAULT_CONTEXT_PATH])).toBe(false);
    expect(status.value?.text).toMatch(/default input context/);
    expect(onDisk(DEFAULT_CONTEXT_PATH)).toBeDefined();
  });
});
