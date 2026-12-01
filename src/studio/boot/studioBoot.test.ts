// The Studio's side of sharing a project folder (ADR 0341): its lock, following outside changes, moves that leave the
// editor what it owns, the editor's hand-off, and finding a browser folder among the recent projects. Driven through
// each module's own interface over in-memory folders, with open asset documents as callers hold them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAssetDocument, type AssetDocument } from "../../editor/assetDocuments";
import { MemoryFileSystem } from "../../editor/memoryFs";
import { acquireLock, parsePendingMoves } from "../../editor/projectLocks";
import { joinPath, openFolderProject, useProjectAssets, type EditorProject } from "../../editor/projects";
import type { RecentProject } from "../../editor/recentProjects";
import { assetKinds, type AssetKindContribution } from "../../editor/contributions";
import { currentProject, status } from "../../editor/state";
import { ROOT, useCoreAssetKinds } from "../../editor/testing";
import type { StudioAudioRuntime } from "../runtime/studioAudioHost";
import { recentForMount } from "./startQuery";
import { deleteStudioAssets, moveStudioAssets, moveStudioAssetsTo, removeStudioReferences, renameStudioAsset } from "./studioAssetOps";
import { confirmRequest } from "../../editor/confirm";
import { askBeforeDeletingAssets } from "../../editor/preferences";
import { studioProjects } from "./studioProject";
import { applyStudioChanges, startStudioProjectWatch, stopStudioProjectWatch } from "./studioProjectWatch";

useCoreAssetKinds();

interface Thing {
  n: number;
  clip?: string;
}

const PATH = "things/a.thing.json";
const SCENE = "main.scene.json";
const sceneText = JSON.stringify({ format: "myco.scene@1", nodes: [{ id: "a", name: "Music", components: { "engine.AudioSource": { clip: "music/town.mp3" } } }] }, null, 2);
let fs: MemoryFileSystem;
let project: EditorProject;
let unregister: () => void;
const opened = new Set<AssetDocument<Thing>>();
const at = (path: string) => joinPath(ROOT, path);
const onDisk = (path: string) => fs.files.get(at(path));
const open = (path = PATH) => {
  const doc = openAssetDocument<Thing>(project, path, "thing");
  opened.add(doc);
  return doc;
};

/** A desktop-like folder: `fire` reports changed paths, as Tauri's `watch` does. */
class WatchedFs extends MemoryFileSystem {
  listeners = new Set<(paths: string[]) => void>();
  async watch(_path: string, onChange: (paths: string[]) => void) {
    this.listeners.add(onChange);
    return () => void this.listeners.delete(onChange);
  }
  fire(...paths: string[]) {
    for (const l of this.listeners) l(paths.map(at));
  }
}

async function openProject(folder: MemoryFileSystem): Promise<void> {
  fs = folder;
  fs.files.set(at("project.json"), "{}");
  fs.files.set(at(PATH), '{ "n": 1, "clip": "music/town.mp3" }');
  fs.files.set(at(SCENE), sceneText);
  fs.files.set(at("music/town.mp3"), new Uint8Array([1, 2, 3]));
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
}

beforeEach(async () => {
  unregister = assetKinds.register(<AssetKindContribution<Thing>>{
    id: "thing",
    extensions: [".thing.json"],
    label: "Thing",
    icon: "",
    format: {
      parse: (raw) => {
        const o = (raw ?? {}) as { n?: unknown; clip?: unknown };
        return { value: { n: typeof o.n === "number" ? o.n : 0, ...(typeof o.clip === "string" ? { clip: o.clip } : {}) }, problems: [] };
      },
      format: (value) => `${JSON.stringify(value)}\n`,
      empty: () => ({ n: 0 }),
      writeDelay: 10,
    },
  });
  await openProject(new MemoryFileSystem());
});

afterEach(async () => {
  await stopStudioProjectWatch();
  await Promise.all([...opened].map((d) => d.flush()));
  opened.clear();
  currentProject.value = null;
  status.value = null;
  unregister();
});

describe("the Studio's lock and watch", () => {
  it("holds .myco/locks/studio.json with the shell's pid while open, follows live changes, and lets go on stop", async () => {
    const folder = new WatchedFs();
    await openProject(folder);
    const doc = open();
    await startStudioProjectWatch(project, async () => 4242);
    expect(JSON.parse(onDisk(".myco/locks/studio.json") as string)).toMatchObject({ app: "studio", pid: 4242 });
    fs.files.set(at(PATH), '{ "n": 4 }'); // the editor (or git) changed it
    folder.fire(PATH);
    await new Promise((r) => setTimeout(r, 0));
    await stopStudioProjectWatch();
    expect(doc.value.value).toEqual({ n: 4 });
    expect(doc.canUndo.value).toBe(false); // amended: no undo step
    expect(onDisk(".myco/locks/studio.json")).toBeUndefined();
    expect(folder.listeners.size).toBe(0);
  });

  it("refreshes the project's files and drops documents of deleted ones; leaves pending moves to the editor", async () => {
    const doc = open();
    await acquireLock(fs, ROOT, "editor", 7);
    fs.files.set(at(".myco/locks/pending-moves.json"), '{ "moves": [{ "from": "a.wav", "to": "b.wav" }] }');
    fs.files.delete(at(PATH));
    fs.files.set(at("sfx/hit.wav"), new Uint8Array([9]));
    const result = await applyStudioChanges(project, { files: [PATH, "sfx/hit.wav"] });
    expect(result.removed).toEqual([PATH]);
    expect(result.added).toEqual(["sfx/hit.wav"]);
    expect(project.assets.has("sfx/hit.wav")).toBe(true);
    expect(onDisk(".myco/locks/pending-moves.json")).toBeDefined();
    doc.edit({ n: 9 }); // a dropped document takes no edits
    await doc.flush();
    expect(onDisk(PATH)).toBeUndefined();
  });

  it("doesn't share a project it can't write (a sample)", async () => {
    await startStudioProjectWatch({ ...project, canSave: false } as EditorProject, async () => 1);
    expect(onDisk(".myco/locks/studio.json")).toBeUndefined();
  });
});

describe("Studio moves and renames", () => {
  it("with no editor holding the project, rewrites every reference itself (scenes included)", async () => {
    expect(await moveStudioAssets([["music/town.mp3", "audio/town.mp3"]])).toBe(true);
    expect(project.files).toContain("audio/town.mp3");
    expect(onDisk(SCENE)).toContain('"clip": "audio/town.mp3"');
    expect(JSON.parse(onDisk(PATH) as string)).toMatchObject({ clip: "audio/town.mp3" });
    expect(onDisk(".myco/locks/pending-moves.json")).toBeUndefined();
  });

  it("with the editor holding it, leaves the moves for the editor first and rewrites only the Studio's own files", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    const doc = open();
    expect(await renameStudioAsset("music/town.mp3", "theme.mp3")).toBe(true);
    expect(parsePendingMoves(onDisk(".myco/locks/pending-moves.json") as string).moves).toEqual([{ from: "music/town.mp3", to: "music/theme.mp3" }]);
    expect(project.files).toContain("music/theme.mp3");
    expect(onDisk("music/town.mp3")).toBeUndefined();
    expect(onDisk(SCENE)).toBe(sceneText); // the editor's to rewrite
    expect(doc.value.value).toMatchObject({ clip: "music/theme.mp3" }); // an open document follows in its history
    await doc.flush();
    expect(JSON.parse(onDisk(PATH) as string)).toMatchObject({ clip: "music/theme.mp3" });
    expect(status.value?.text).toMatch(/^Renamed music\/town\.mp3 to music\/theme\.mp3\. .*The editor has the project open/);
  });

  it("when a move fails partway, leaves the editor only the moves that happened (and what was already waiting)", async () => {
    class FailingFs extends MemoryFileSystem {
      async rename(from: string, to: string) {
        if (from === at(PATH)) throw new Error("the disk said no");
        return super.rename(from, to);
      }
    }
    await openProject(new FailingFs());
    await acquireLock(fs, ROOT, "editor", 7);
    fs.files.set(at(".myco/locks/pending-moves.json"), '{ "moves": [{ "from": "x.wav", "to": "y.wav" }] }');
    expect(await moveStudioAssets([["music/town.mp3", "audio/town.mp3"], [PATH, "things/b.thing.json"]])).toBe(false);
    expect(onDisk("audio/town.mp3")).toBeDefined();
    expect(onDisk(PATH)).toBeDefined(); // didn't move
    expect(parsePendingMoves(onDisk(".myco/locks/pending-moves.json") as string).moves).toEqual([
      { from: "x.wav", to: "y.wav" },
      { from: "music/town.mp3", to: "audio/town.mp3" },
    ]);
    expect(status.value?.text).toMatch(/Couldn't move a\.thing\.json/);
  });

  it("refuses to move two items of one name into one folder (the second would replace the first), editor or not", async () => {
    fs.files.set(at("sfx/town.mp3"), new Uint8Array([7]));
    await project.rereadFiles(["sfx/town.mp3"]);
    for (const editorOpen of [false, true]) {
      if (editorOpen) await acquireLock(fs, ROOT, "editor", 7);
      expect(await moveStudioAssetsTo(["music/town.mp3", "sfx/town.mp3"], "audio")).toEqual([]);
      expect(onDisk("music/town.mp3")).toEqual(new Uint8Array([1, 2, 3]));
      expect(onDisk("sfx/town.mp3")).toEqual(new Uint8Array([7]));
      expect(onDisk("audio/town.mp3")).toBeUndefined();
      expect(onDisk(".myco/locks/pending-moves.json")).toBeUndefined();
      expect(status.value?.text).toBe("Can't move: two items would be audio/town.mp3.");
    }
  });

  it("refuses a move onto an existing file, leaving nothing for the editor", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    expect(await moveStudioAssets([["music/town.mp3", PATH]])).toBe(false);
    expect(onDisk(".myco/locks/pending-moves.json")).toBeUndefined();
    expect(status.value?.text).toMatch(/already exists/);
  });
});

describe("Studio deletes (ADR 0554)", () => {
  const LEVEL = "level.scene.json";
  const levelText = JSON.stringify({ format: "myco.scene@1", nodes: [{ id: "a", name: "Music", components: [{ type: "engine.AudioSource", data: { clip: "music/town.mp3" } }] }] }, null, 2);
  beforeEach(async () => {
    fs.files.set(at(LEVEL), levelText);
    fs.files.delete(at(SCENE)); // its components are written as an object, which reference removal can't walk
    await project.rereadFiles([LEVEL, SCENE]);
  });
  afterEach(() => void (askBeforeDeletingAssets.value = true));

  it("with no editor holding the project, takes the file out of scenes too", async () => {
    askBeforeDeletingAssets.value = false;
    expect(await deleteStudioAssets(["music/town.mp3"])).toBe(true);
    expect(project.files).not.toContain("music/town.mp3");
    expect(onDisk(LEVEL)).not.toContain("music/town.mp3");
  });

  it("with the editor holding it, deletes the file after asking and leaves the editor's scenes as they are", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    const done = deleteStudioAssets(["music/town.mp3"]);
    await vi.waitFor(() => expect(confirmRequest.current.value).not.toBeNull());
    expect(confirmRequest.current.value).toMatchObject({ title: "Delete town.mp3?" });
    expect(confirmRequest.current.value!.items).toContain(LEVEL);
    expect(confirmRequest.current.value!.message).toMatch(/editor has the project open, so \d+ files keep their references/);
    confirmRequest.answer({ ok: true, option: false });
    expect(await done).toBe(true);
    expect(onDisk("music/town.mp3")).toBeUndefined();
    expect(onDisk(LEVEL)).toBe(levelText); // the editor's file
    expect(status.value?.text).toMatch(/^Deleted music\/town\.mp3\. The editor has the project open/);
  });

  it("removes references after a screen's own delete only when no editor holds the project", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    expect(await removeStudioReferences(project, "music/town.mp3", "Remove")).toEqual([]);
    expect(onDisk(LEVEL)).toBe(levelText);
    await fs.remove(at(".myco/locks/editor.json"));
    expect(await removeStudioReferences(project, "music/town.mp3", "Remove")).toContain(LEVEL);
    expect(onDisk(LEVEL)).not.toContain("music/town.mp3");
  });
});

describe("the editor's hand-off", () => {
  const runtime = { open: vi.fn(async () => {}), close: vi.fn() } as unknown as StudioAudioRuntime;

  it("on the open project, goes to the request's screen and asset without reopening it", async () => {
    const openRoute = vi.fn();
    const projects = studioProjects({ runtime, openRoute });
    await projects.handOff({ project: ROOT, asset: "music/boss.playlist.json" });
    expect(currentProject.value).toBe(project);
    expect(openRoute).toHaveBeenCalledWith({ screen: "playlists", asset: "music/boss.playlist.json" });
    await projects.handOff({ project: ROOT, screen: "mixer" });
    expect(openRoute).toHaveBeenLastCalledWith({ screen: "mixer" });
  });

  it("with no project, shows the start screen", async () => {
    const openRoute = vi.fn();
    await studioProjects({ runtime, openRoute }).handOff({ project: null });
    expect(currentProject.value).toBeNull();
    expect(openRoute).not.toHaveBeenCalled();
  });

  it("a connect request (the launcher's Connect to Game…) keeps the open project", async () => {
    const openRoute = vi.fn();
    await studioProjects({ runtime, openRoute }).handOff({ project: null, connect: true });
    expect(currentProject.value).toBe(project);
    expect(openRoute).not.toHaveBeenCalled();
  });

  it("says why when this Studio can't open project folders", async () => {
    const projects = studioProjects({ runtime, openRoute: vi.fn() });
    await expect(projects.handOff({ project: "/elsewhere" })).rejects.toThrow(/can't open project folders/);
  });
});

describe("a browser folder handed over by path", () => {
  const entry = (id: string, path: string, lastOpened: number, kind: RecentProject["kind"] = "handle"): RecentProject => ({ id, name: path, path, lastOpened, kind });

  it("is the newest recent folder handle the editor's tab mounted at that path", () => {
    const recent = [entry("old", "Racer", 1), entry("desk", "/Racer", 5, "path"), entry("new", "Racer", 3), entry("x", "Other", 9)];
    expect(recentForMount(recent, "/Racer")?.id).toBe("new");
    expect(recentForMount(recent, "/Racer (2)")?.id).toBe("new");
    expect(recentForMount([entry("s", "a/b", 1)], "/a_b")?.id).toBe("s");
    expect(recentForMount(recent, "/Missing")).toBeNull();
  });

  it("prefers a folder whose own name ends in (n) over a newer one the suffix would strip to", () => {
    const recent = [entry("mix", "Mix", 9), entry("mix2", "Mix (2)", 1)];
    expect(recentForMount(recent, "/Mix (2)")?.id).toBe("mix2");
    expect(recentForMount(recent, "/Mix (3)")?.id).toBe("mix"); // a second mount of "Mix"
  });
});
