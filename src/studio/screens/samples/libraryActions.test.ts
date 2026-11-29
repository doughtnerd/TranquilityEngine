// The Samples panel's moves and renames (ADR 0342, 0545), driven through its actions over an in-memory project folder
// and the Studio's router, as the panel calls them.
import { beforeEach, describe, expect, it } from "vitest";
import { folderEntry } from "../../../editor/assetEntry";
import { MemoryFileSystem } from "../../../editor/memoryFs";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { currentProject } from "../../../editor/state";
import { ROOT, useCoreAssetKinds } from "../../../editor/testing";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { moveInto, renameSample } from "./libraryActions";
import { openSample, openSamplePath } from "./samplesState";

useCoreAssetKinds();

beforeEach(async () => {
  let hash = "#/samples";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, "sfx/cars/engine.wav"), new Uint8Array([1, 2, 3]));
  fs.files.set(joinPath(ROOT, "sfx/horn.wav"), new Uint8Array([4, 5, 6]));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

describe("the Samples panel's moves (ADR 0545)", () => {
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
