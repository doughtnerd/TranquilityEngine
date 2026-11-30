// The Playlist panel's Add dialog over the open playlist (ADR 0562), over a project in memory: a Clip chooses, then
// replaces, its one sample; another playlist gets the picked samples as new entries; each pick is one labelled undo step.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { activatePlugins, deactivatePlugin, type EditorPlugin } from "../../../editor/sdk/plugins";
import { currentProject, status } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { emptyPlaylist } from "../../../engine/audio/playlist/format";
import { registerStudioAssetKinds } from "../../../plugins/audio/editor/studioAssets";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { addPicked, openAddItems, openAddTitle } from "./openAdd";
import { filePath } from "./playlistPaths";
import { docFor, loadPlaylist, openPath, openPlaylist } from "./playlistsScreen";

const plugin: EditorPlugin = { manifest: { name: "studio-open-add-test", version: "1.0.0" } as EditorPlugin["manifest"], activate: registerStudioAssetKinds };
beforeAll(() => activatePlugins([plugin]));
afterAll(() => deactivatePlugin(plugin.manifest.name));

const CLIP = "audio/hit.playlist.json";
const QUEUE = "audio/steps.playlist.json";

beforeEach(async () => {
  let hash = "#/playlists";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, CLIP), JSON.stringify(emptyPlaylist("clip")));
  fs.files.set(joinPath(ROOT, QUEUE), JSON.stringify(emptyPlaylist("queue")));
  fs.files.set(joinPath(ROOT, "audio/a.wav"), new Uint8Array(4));
  fs.files.set(joinPath(ROOT, "audio/b.wav"), new Uint8Array(4));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

afterEach(() => {
  currentProject.value = null;
  status.value = null;
  openPath.value = null;
});

describe("the Add dialog over the open playlist", () => {
  it("lists nothing and adds nothing with no playlist open", () => {
    expect(openAddItems()).toEqual([]);
    expect(addPicked(["audio/a.wav"], "link")).toBe(false);
  });

  it("chooses a Clip's sample, then replaces it, one labelled step each", async () => {
    openPlaylist(filePath(CLIP));
    expect(openAddTitle()).toBe("Choose sample…");
    expect(openAddItems().map((i) => i.path)).toEqual(expect.arrayContaining(["audio/a.wav", "audio/b.wav"]));
    expect(addPicked(["audio/a.wav"], "link")).toBe(true);
    await docFor(CLIP)?.flush(); // the written file moves docVersion, as the panel sees it
    expect(docFor(CLIP)?.undoLabel.value).toBe("Choose sample");
    expect(openAddTitle()).toBe("Replace sample…");
    expect(addPicked(["audio/b.wav"], "link")).toBe(true);
    await docFor(CLIP)?.flush();
    expect(docFor(CLIP)?.undoLabel.value).toBe("Replace sample");
    const entries = loadPlaylist(CLIP)?.entries ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "sample", sample: "audio/b.wav" });
  });

  it("adds the picked samples to a Queue as new entries", async () => {
    openPlaylist(filePath(QUEUE));
    expect(openAddTitle()).toBe("Add to steps");
    expect(addPicked(["audio/a.wav", "audio/b.wav"], "link")).toBe(true);
    await docFor(QUEUE)?.flush();
    expect(docFor(QUEUE)?.undoLabel.value).toBe("Add 2 entries");
    expect(loadPlaylist(QUEUE)?.entries).toHaveLength(2);
  });
});
