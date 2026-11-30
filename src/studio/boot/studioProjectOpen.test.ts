// Opening project folders in the Studio one after another (ADR 0341, 0343): the project that was open lets go of its
// folder (the Studio's lock, the watch) whichever way the next one opens, read-only after a declined migration
// included. Driven through `studioProjects`, with the page's project folders an in-memory disk.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryFileSystem } from "../../editor/memoryFs";
import { joinPath } from "../../editor/projects";
import { currentProject, status } from "../../editor/state";
import { useCoreAssetKinds } from "../../editor/testing";
import type { StudioAudioRuntime } from "../runtime/studioAudioHost";
import { studioProjects } from "./studioProject";
import { stopStudioProjectWatch } from "./studioProjectWatch";

const disk = vi.hoisted(() => ({ fs: null as MemoryFileSystem | null }));
vi.mock("../../editor/projectFs", async (original) => ({ ...(await original<typeof import("../../editor/projectFs")>()), projectFileSystem: async () => disk.fs }));

useCoreAssetKinds();

const A = "C:\\Games\\alpha";
const B = "C:\\Games\\bravo";
const runtime = { open: vi.fn(async () => {}), close: vi.fn() } as unknown as StudioAudioRuntime;

afterEach(async () => {
  await stopStudioProjectWatch();
  currentProject.value = null;
  status.value = null;
});

describe("opening another project folder in the Studio", () => {
  it("releases the open project's lock when the next one opens read-only (its migration declined)", async () => {
    const fs = new MemoryFileSystem();
    disk.fs = fs;
    fs.files.set(joinPath(A, "project.json"), "{}");
    fs.files.set(joinPath(B, "project.json"), "{}");
    fs.files.set(joinPath(B, "audio/old.audioevent.json"), JSON.stringify({ format: "myco.audioevent@1", root: { type: "clip", clip: "audio/a.wav" } }));
    const lockOf = (root: string) => fs.files.get(joinPath(root, ".myco/locks/studio.json"));
    const projects = studioProjects({ runtime, openRoute: vi.fn(), confirm: async () => false });

    expect(await projects.openRequest({ kind: "folder", root: A })).toMatchObject({ kind: "opened" });
    await vi.waitFor(() => expect(lockOf(A)).toBeDefined());

    expect(await projects.openRequest({ kind: "folder", root: B })).toMatchObject({ kind: "opened" });
    expect(currentProject.value?.root).toBe(B);
    expect(currentProject.value?.canSave).toBe(false);
    await vi.waitFor(() => expect(lockOf(A)).toBeUndefined());
    expect(lockOf(B)).toBeUndefined(); // a read-only project isn't shared
  });
});
