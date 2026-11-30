// The Samples panel's moves and renames (ADR 0342, 0552), driven through its actions over an in-memory project folder
// and the Studio's router, as the panel calls them.
import { beforeEach, describe, expect, it } from "vitest";
import { folderEntry } from "../../../editor/assetEntry";
import { MemoryFileSystem } from "../../../editor/memoryFs";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { acquireLock, parsePendingMoves } from "../../../editor/projectLocks";
import { currentProject } from "../../../editor/state";
import { ROOT, useCoreAssetKinds } from "../../../editor/testing";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { moveInto, renameSample, sampleMeta } from "./libraryActions";
import { sampleSession } from "./sampleSession";
import { openSample, openSamplePath } from "./samplesState";

useCoreAssetKinds();

const SCENE = "main.scene.json";
const sceneText = JSON.stringify({ format: "myco.scene@1", nodes: [{ id: "a", name: "Horn", components: [{ type: "engine.AudioSource", data: { clip: "sfx/horn.wav" } }] }] }, null, 2);
let fs: MemoryFileSystem;
const onDisk = (path: string) => fs.files.get(joinPath(ROOT, path));

beforeEach(async () => {
  let hash = "#/samples";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, SCENE), sceneText);
  fs.files.set(joinPath(ROOT, "sfx/cars/engine.wav"), new Uint8Array([1, 2, 3]));
  fs.files.set(joinPath(ROOT, "sfx/horn.wav"), new Uint8Array([4, 5, 6]));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

describe("the Samples panel's moves (ADR 0552)", () => {
  it("keeps the open sample open when it moves", async () => {
    openSample("sfx/horn.wav");
    expect(await moveInto(["sfx/horn.wav"], "")).toBe(true);
    expect(openSamplePath.value).toBe("horn.wav");
  });

  it("keeps the open sample open when the folder holding it moves or is renamed", async () => {
    openSample("sfx/cars/engine.wav");
    expect(await moveInto(["sfx/cars"], "")).toBe(true);
    expect(openSamplePath.value).toBe("cars/engine.wav");
    expect(await renameSample(folderEntry("cars"), "trucks", "cars", "trucks")).toBe(true);
    expect(openSamplePath.value).toBe("trucks/engine.wav");
  });

  it("leaves another open sample as it is", async () => {
    openSample("sfx/horn.wav");
    expect(await moveInto(["sfx/cars"], "")).toBe(true);
    expect(openSamplePath.value).toBe("sfx/horn.wav");
  });
});

describe("the Samples panel's moves with the editor holding the project (ADR 0341, 0554)", () => {
  it("leaves the editor the moves and its scene as it is", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    expect(await moveInto(["sfx/horn.wav"], "")).toBe(true);
    expect(parsePendingMoves(onDisk(".myco/locks/pending-moves.json") as string).moves).toEqual([{ from: "sfx/horn.wav", to: "horn.wav" }]);
    expect(onDisk(SCENE)).toBe(sceneText);
  });

  it("does the same for a renamed folder", async () => {
    await acquireLock(fs, ROOT, "editor", 7);
    expect(await renameSample(folderEntry("sfx"), "audio", "sfx", "audio")).toBe(true);
    expect(parsePendingMoves(onDisk(".myco/locks/pending-moves.json") as string).moves).toEqual([{ from: "sfx", to: "audio" }]);
    expect(onDisk(SCENE)).toBe(sceneText);
  });
});

describe("a Samples row's meta line (ADR 0342, 0233)", () => {
  it("shows the open sample's unsaved edit before it is written", () => {
    const project = currentProject.peek()!;
    const session = sampleSession(project, "sfx/horn.wav");
    expect(sampleMeta(project, "sfx/horn.wav").line).toBe("One-shot");
    session.commit({ next: { ...session.edits.peek(), kind: "loop" }, label: "Kind" });
    expect(onDisk("sfx/horn.wav.meta.json")).toBeUndefined(); // the sidecar's write is still to come
    expect(sampleMeta(project, "sfx/horn.wav").line).toBe("Loop");
  });

  it("reads a sidecar that doesn't parse as no edits", async () => {
    const project = currentProject.peek()!;
    await project.writeText("sfx/cars/engine.wav.meta.json", JSON.stringify({ format: "not.import@1" }));
    expect(sampleMeta(project, "sfx/cars/engine.wav")).toEqual({ line: "One-shot", chip: null });
  });
});
