// The Assets panel's gestures and in-place renames (ADR 0550), through the functions its view calls.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assetListKey, boxSelect, clickAsset, pressAsset } from "./assetGestures";
import { renameFolderRow, renameTile } from "./assetPanel";
import { AssetBrowserView, renamingAsset, resetAssetBrowser, selectedAssets } from "./assetSelection";
import { selectAssets } from "./inspectorTarget";
import { joinPath, openFolderProject, useProjectAssets, type EditorProject } from "./projects";
import { currentProject } from "./state";
import { MemoryFileSystem, ROOT, demoFolder, useCoreAssetKinds } from "./testing";

useCoreAssetKinds();

let fs: MemoryFileSystem;
let project: EditorProject;
const listed = ["music/", "a.png", "b.png", "c.png"];
const plain = { button: 0, shift: false, toggle: false };
const key = (k: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods });

beforeEach(async () => {
  fs = demoFolder();
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  resetAssetBrowser();
});

afterEach(() => {
  currentProject.value = null;
  renamingAsset.value = null;
});

describe("pressing and clicking tiles", () => {
  it("a plain press selects an unselected tile alone and drags just it; on a selected one it drags the selection", () => {
    selectAssets(["a.png", "b.png"]);
    expect(pressAsset(listed, "c.png", plain)).toEqual(["c.png"]);
    expect(selectedAssets.value).toEqual(["c.png"]);
    selectAssets(["a.png", "b.png"]);
    expect(pressAsset(listed, "b.png", plain)).toEqual(["a.png", "b.png"]);
  });

  it("Shift, Ctrl/Cmd, a tile being renamed and the right button start no drag; the right button selects an unselected tile", () => {
    selectAssets(["a.png"]);
    expect(pressAsset(listed, "b.png", { ...plain, shift: true })).toBeNull();
    expect(pressAsset(listed, "b.png", { ...plain, toggle: true })).toBeNull();
    expect(selectedAssets.value).toEqual(["a.png"]); // the click that follows decides
    renamingAsset.value = "a.png";
    expect(pressAsset(listed, "a.png", plain)).toBeNull();
    expect(pressAsset(listed, "c.png", { ...plain, button: 2 })).toBeNull();
    expect(selectedAssets.value).toEqual(["c.png"]);
  });

  it("clicks follow the list click rule (Shift ranges from the anchor)", () => {
    clickAsset(listed, "a.png", { shift: false, toggle: false });
    clickAsset(listed, "c.png", { shift: true, toggle: false });
    expect(selectedAssets.value).toEqual(["a.png", "b.png", "c.png"]);
  });
});

describe("the box and the keys", () => {
  it("a box previews what it covers combined with the selection, and Escape puts the selection back", () => {
    selectAssets(["a.png"]);
    const box = boxSelect(listed, "add");
    box.move(["c.png"]);
    expect(selectedAssets.value).toEqual(["a.png", "c.png"]);
    box.end("cancel");
    expect(selectedAssets.value).toEqual(["a.png"]);
    const click = boxSelect(listed, "replace");
    click.end("click"); // a click on empty space
    expect(selectedAssets.value).toEqual([]);
  });

  it("takes the arrows, Ctrl/Cmd+A, Escape, Alt+↑ and the commands' keys, and leaves other keys to the editor", () => {
    const browser = new AssetBrowserView();
    browser.openFolder("music");
    expect(assetListKey(project, browser, listed, key("a", { ctrlKey: true }), 1)).toEqual({ focus: null });
    expect(selectedAssets.value).toEqual(listed);
    expect(assetListKey(project, browser, listed, key("Escape"), 1)).toEqual({ focus: null });
    expect(selectedAssets.value).toEqual([]);
    expect(assetListKey(project, browser, listed, key("ArrowDown"), 1)).toEqual({ focus: "music/" });
    expect(assetListKey(project, browser, listed, key("ArrowUp", { altKey: true }), 1)).toEqual({ focus: null });
    expect(browser.folder.value).toBe("");
    selectAssets([]);
    expect(assetListKey(project, browser, listed, key("Delete"), 1)).toEqual({ focus: null }); // refused, but the panel's
    expect(assetListKey(project, browser, listed, key("x"), 1)).toBeNull();
    expect(assetListKey(project, browser, listed, key("Escape"), 1)).toBeNull(); // nothing to clear
  });
});

describe("renaming in place", () => {
  it("a tile's rename selects what it became; the folder tree's shows the renamed folder", async () => {
    renamingAsset.value = "music/foo.mp3";
    await renameTile("music/foo.mp3", "bar.mp3");
    expect(renamingAsset.value).toBeNull();
    expect(selectedAssets.value).toEqual(["music/bar.mp3"]);
    expect(fs.files.has(joinPath(ROOT, "music/bar.mp3"))).toBe(true);
    const browser = new AssetBrowserView();
    await renameFolderRow(browser, "music", "songs");
    expect(browser.folder.value).toBe("songs");
    selectAssets(["songs/bar.mp3"]);
    await renameTile("songs/", "songs"); // the same name changes nothing
    expect(selectedAssets.value).toEqual(["songs/bar.mp3"]);
  });
});
