// A playlist opened for the first time shows its first edit at once (ADR 0562's open question; `readAsset`, ADR 0233),
// over a project in memory: the open body and the panel readers follow the file's asset document from the moment it
// opens, not once its write lands.
import { computed, effect } from "@preact/signals";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject } from "../../../editor/projects";
import { activatePlugins, deactivatePlugin, type EditorPlugin } from "../../../editor/sdk/plugins";
import { currentProject, status } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { emptyPlaylist } from "../../../engine/audio/playlist/format";
import type { PlaylistAsset } from "../../../engine/audio/playlist/types";
import { registerStudioAssetKinds } from "../../../plugins/audio/editor/studioAssets";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { setPlayback } from "./playlistEdits";
import { bodyOfEntry, factsOfEntry } from "./panelReaders";
import { filePath } from "./playlistPaths";
import { docFor, editFile, editOpen, openBody, openPath, openPlaylist } from "./playlistsScreen";

const plugin: EditorPlugin = { manifest: { name: "studio-open-edit-test", version: "1.0.0" } as EditorPlugin["manifest"], activate: registerStudioAssetKinds };
beforeAll(() => activatePlugins([plugin]));
afterAll(() => deactivatePlugin(plugin.manifest.name));

const STEPS = "audio/steps.playlist.json";
const WORLD = "audio/world.playlist.json";
const link = (playlist: string) => ({ kind: "linked", playlist, volume: 0, pitch: 0, weight: 1, atZeroWeight: "stop", curves: {} });

let fs: MemoryFileSystem;

beforeEach(async () => {
  let hash = "#/playlists";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, STEPS), JSON.stringify(emptyPlaylist("queue")));
  fs.files.set(joinPath(ROOT, WORLD), JSON.stringify({ ...emptyPlaylist("layer"), entries: [link(STEPS)] }));
  currentProject.value = await openFolderProject(fs, ROOT);
});

afterEach(async () => {
  await docFor(STEPS)?.flush();
  await docFor(WORLD)?.flush();
  currentProject.value = null;
  status.value = null;
  openPath.value = null;
});

const onDisk = (path: string) => JSON.parse(fs.files.get(joinPath(ROOT, path)) as string) as PlaylistAsset;

describe("the first edit of a newly opened playlist", () => {
  it("shows in the open body before its write lands", () => {
    openPlaylist(filePath(STEPS));
    const shown: (number | undefined)[] = [];
    const stop = effect(() => void shown.push(openBody.value?.playback.maxInstances));
    expect(openBody.value?.playback.maxInstances).not.toBe(3);
    expect(editOpen("Max instances", (b) => setPlayback(b, { maxInstances: 3 }))).toBe(true);
    expect(onDisk(STEPS).playback?.maxInstances).not.toBe(3); // the write hasn't landed
    expect(openBody.value?.playback.maxInstances).toBe(3);
    expect(shown.at(-1)).toBe(3);
    stop();
  });

  it("shows in the panel readers of a linked entry before its write lands", () => {
    openPlaylist(filePath(WORLD));
    const entry = openBody.value!.entries[0]!;
    expect(factsOfEntry(entry)?.type).toBe("queue");
    const linked = computed(() => bodyOfEntry(entry)?.playback.maxInstances); // as a panel reading it tracks it
    const stop = effect(() => void linked.value);
    expect(linked.value).not.toBe(5);
    expect(editFile(STEPS, "Max instances", (root) => setPlayback(root, { maxInstances: 5 }) as never)).toBe(true);
    expect(onDisk(STEPS).playback?.maxInstances).not.toBe(5);
    expect(linked.value).toBe(5);
    stop();
  });
});
