// The Playlists tree's row actions over a project in memory (ADR 0517): duplicating or deleting several entries of one
// playlist edits each one where it is, whatever order they were picked in.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject } from "../../../editor/projects";
import { activatePlugins, deactivatePlugin, type EditorPlugin } from "../../../editor/sdk/plugins";
import { currentProject, status } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { emptyPlaylist } from "../../../engine/audio/playlist/format";
import { registerStudioAssetKinds } from "../../../plugins/audio/editor/studioAssets";
import { loadPlaylist } from "./playlistsScreen";
import { playlistTree, type PlaylistNode } from "./playlistTree";
import { treeActions } from "./treeActions";

const plugin: EditorPlugin = { manifest: { name: "studio-tree-actions-test", version: "1.0.0" } as EditorPlugin["manifest"], activate: registerStudioAssetKinds };
beforeAll(() => activatePlugins([plugin]));
afterAll(() => deactivatePlugin(plugin.manifest.name));

const FILE = "audio/steps.playlist.json";
const clip = (sample: string) => ({ kind: "embedded", embedded: { type: "clip", entries: [{ kind: "sample", sample }] }, volume: 0, pitch: 0, weight: 1, atZeroWeight: "stop", curves: {} });

beforeEach(async () => {
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, FILE), JSON.stringify({ ...emptyPlaylist("queue"), entries: [clip("a.wav"), clip("b.wav"), clip("c.wav")] }));
  currentProject.value = await openFolderProject(fs, ROOT);
});

afterEach(() => {
  currentProject.value = null;
  status.value = null;
});

/** The tree's entry rows of the playlist, as the Playlists panel draws them. */
function entryRows(): PlaylistNode[] {
  const project = currentProject.value!;
  const file = playlistTree(project.files, project.folders, loadPlaylist).flatMap(function all(n): PlaylistNode[] { return [n, ...n.children.flatMap(all)]; }).find((n) => n.kind === "file" && n.path === FILE)!;
  return [...file.children];
}

const samples = () => loadPlaylist(FILE)!.entries.map((e) => (e.kind === "embedded" && e.embedded.entries[0]?.kind === "sample" ? e.embedded.entries[0].sample : "?"));

describe("the Playlists tree's entry actions", () => {
  it("duplicates each picked entry beside itself", () => {
    const [a, , c] = entryRows();
    treeActions.duplicate([a!, c!]);
    expect(samples()).toEqual(["a.wav", "a.wav", "b.wav", "c.wav", "c.wav"]);
  });

  it("deletes each picked entry", () => {
    const [a, , c] = entryRows();
    treeActions.removeMany([a!, c!]);
    expect(samples()).toEqual(["b.wav"]);
  });
});
