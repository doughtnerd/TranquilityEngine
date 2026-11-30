// Moving, renaming and deleting in the Playlists tree over a project in memory, through the screen's actions (ADR 0554):
// the open playlist stays open when the folder holding it moves, is renamed or is emptied; and with the editor holding
// the project (ADR 0341), moves are left to the editor and a delete leaves its scenes as they are.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, parsePendingMoves } from "../../../editor/projectLocks";
import { joinPath, openFolderProject, useProjectAssets, type EditorProject } from "../../../editor/projects";
import { activatePlugins, deactivatePlugin, type EditorPlugin } from "../../../editor/sdk/plugins";
import { currentProject, status } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { emptyPlaylist } from "../../../engine/audio/playlist/format";
import { registerStudioAssetKinds } from "../../../plugins/audio/editor/studioAssets";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { confirmDelete, deleteFolderKeepingContents, moveToFolder, renameFolder, renamePlaylistFile } from "./playlistFiles";
import { filePath } from "./playlistPaths";
import { loadPlaylist, openPath, openPlaylist } from "./playlistsScreen";
import { planDelete } from "./structureEdits";

const plugin: EditorPlugin = { manifest: { name: "studio-playlist-moves-test", version: "1.0.0" } as EditorPlugin["manifest"], activate: registerStudioAssetKinds };
beforeAll(() => activatePlugins([plugin]));
afterAll(() => deactivatePlugin(plugin.manifest.name));

const GRAVEL = "audio/foot/inner/gravel.playlist.json";
const SCENE = "main.scene.json";
const sceneText = JSON.stringify({ format: "myco.scene@1", nodes: [{ id: "a", name: "Steps", components: [{ type: "engine.AudioSource", data: { clip: GRAVEL } }] }] }, null, 2);

let fs: MemoryFileSystem;
let project: EditorProject;
const onDisk = (path: string) => fs.files.get(joinPath(ROOT, path));
const openFile = () => openPath.value?.map((s) => ("file" in s ? s.file : "")).join(" > ");

beforeEach(async () => {
  let hash = "#/playlists";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, SCENE), sceneText);
  fs.files.set(joinPath(ROOT, "audio/steps.playlist.json"), JSON.stringify(emptyPlaylist("queue")));
  fs.files.set(joinPath(ROOT, GRAVEL), JSON.stringify(emptyPlaylist("queue")));
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  openPlaylist(filePath(GRAVEL));
});

afterEach(() => {
  currentProject.value = null;
  status.value = null;
  openPath.value = null;
});

describe("the open playlist follows its folder (ADR 0554)", () => {
  it("when the folder holding it moves", async () => {
    await moveToFolder(["audio/foot"], "");
    expect(project.files).toContain("foot/inner/gravel.playlist.json");
    expect(openFile()).toBe("foot/inner/gravel.playlist.json");
  });

  it("when the folder holding it is renamed", async () => {
    await renameFolder("audio/foot", "walk");
    expect(openFile()).toBe("audio/walk/inner/gravel.playlist.json");
  });

  it("when the folder above it is deleted and what was in it moves up", async () => {
    expect(await deleteFolderKeepingContents("audio/foot")).toBe(true);
    expect(openFile()).toBe("audio/inner/gravel.playlist.json");
  });

  it("when it is renamed itself, and not when another file moves", async () => {
    await renamePlaylistFile(GRAVEL, "stones");
    expect(openFile()).toBe("audio/foot/inner/stones.playlist.json");
    await moveToFolder(["audio/steps.playlist.json"], "");
    expect(openFile()).toBe("audio/foot/inner/stones.playlist.json");
  });
});

describe("with no editor holding the project", () => {
  it("deleting a playlist takes it out of the scene", async () => {
    const plan = planDelete({ kind: "file", path: GRAVEL }, "gravel", loadPlaylist, () => [])!;
    await confirmDelete(plan, "up", "remove");
    expect(onDisk(SCENE)).not.toContain(GRAVEL);
  });

  it("a move rewrites the scene itself", async () => {
    await moveToFolder(["audio/foot"], "");
    expect(onDisk(SCENE)).toContain('"foot/inner/gravel.playlist.json"');
    expect(onDisk(".myco/locks/pending-moves.json")).toBeUndefined();
  });
});

describe("with the editor holding the project (ADR 0341, 0554)", () => {
  beforeEach(() => acquireLock(fs, ROOT, "editor", 7));

  it("a move leaves the editor the moves and its scene as it is", async () => {
    await moveToFolder(["audio/foot"], "");
    expect(parsePendingMoves(onDisk(".myco/locks/pending-moves.json") as string).moves).toEqual([{ from: "audio/foot", to: "foot" }]);
    expect(onDisk(SCENE)).toBe(sceneText);
    expect(openFile()).toBe("foot/inner/gravel.playlist.json");
  });

  it("deleting a playlist leaves the editor's scene naming it", async () => {
    const plan = planDelete({ kind: "file", path: GRAVEL }, "gravel", loadPlaylist, () => [])!;
    await confirmDelete(plan, "up", "remove");
    expect(project.files).not.toContain(GRAVEL);
    expect(onDisk(SCENE)).toBe(sceneText);
  });
});
