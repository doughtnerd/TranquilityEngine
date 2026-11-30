// The Sequence view's sources (ADR 0342, 0233): a clip's sample facts follow the sample's edits as they read now, so
// the Samples screen's unsaved trim and loops show in a sequence before their write lands.
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryFileSystem } from "../../../../editor/memoryFs";
import { joinPath, openFolderProject, useProjectAssets, type EditorProject } from "../../../../editor/projects";
import { currentProject } from "../../../../editor/state";
import { ROOT, useCoreAssetKinds } from "../../../../editor/testing";
import type { SampleLoop } from "../../../../engine/audio/sample/types";
import { sampleSession } from "../../samples/sampleSession";
import type { Clip } from "../../../../engine/audio/playlist/types";
import { projectSampleTempo, projectSources } from "./sequenceSources";

useCoreAssetKinds();

const HORN = "sfx/horn.wav";
const clip = (sample: string) => ({ sample }) as Clip;
let project: EditorProject;
let fs: MemoryFileSystem;

beforeEach(async () => {
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, HORN), new Uint8Array([1, 2, 3]));
  fs.files.set(joinPath(ROOT, "sfx/bad.wav"), new Uint8Array([1, 2, 3]));
  fs.files.set(joinPath(ROOT, "sfx/bad.wav.meta.json"), JSON.stringify({ format: "not.import@1" }));
  project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

describe("the Sequence view's sample sources (ADR 0342)", () => {
  it("follows the Samples screen's unsaved trim, loops and tempo", () => {
    const session = sampleSession(project, HORN);
    const before = projectSources()(clip(HORN))!;
    expect(before.start).toBe(0);
    expect(before.loops).toEqual([]);
    const e = session.edits.peek();
    const loop: SampleLoop = { id: "l1", start: 0.6, end: 1.2, direction: "forward", crossfadeMs: 0, count: 0, active: "always", exit: "finish", exitFadeMs: 40, reentry: "ignore", file: null };
    session.commit({ next: { ...e, trim: [0.5, 1.5], loops: [loop], tempo: { bpm: 96, meter: "4/4", map: [], source: "set" } }, label: "Trim" });
    expect(fs.files.has(joinPath(ROOT, `${HORN}.meta.json`))).toBe(false); // the sidecar's write is still to come
    const after = projectSources()(clip(HORN))!;
    expect(after.start).toBe(0.5);
    expect(after.length).toBe(1);
    expect(after.loops.map((l) => [l.start, l.end])).toEqual([[0.6, 1.2]]);
    expect(projectSampleTempo(HORN)).toEqual({ bpm: 96 });
  });

  it("knows a sample with no sidecar has no tempo, and one whose sidecar doesn't parse is unknown", () => {
    expect(projectSampleTempo(HORN)).toBeNull();
    expect(projectSampleTempo("sfx/bad.wav")).toBeUndefined();
  });
});
