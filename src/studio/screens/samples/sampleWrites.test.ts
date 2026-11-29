// A derived sample's free path (ADR 0495): taken in any letter case, as Windows and macOS see the folder.
import { beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, type EditorProject } from "../../../editor/projects";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { freeSamplePath } from "./sampleWrites";

let project: EditorProject;

beforeEach(async () => {
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, "audio/brake_skid_fork.sample.json"), "{}");
  fs.files.set(joinPath(ROOT, "audio/Brake.sample.json"), "{}");
  project = await openFolderProject(fs, ROOT);
});

describe("freeSamplePath", () => {
  it("keeps a free name and numbers a taken one", () => {
    expect(freeSamplePath(project, "audio", "snippet")).toBe("audio/snippet.sample.json");
    expect(freeSamplePath(project, "audio", "brake_skid_fork")).toBe("audio/brake_skid_fork 2.sample.json");
  });

  it("counts a file in another letter case as taken", () => {
    expect(freeSamplePath(project, "audio", "brake")).toBe("audio/brake 2.sample.json");
  });
});
