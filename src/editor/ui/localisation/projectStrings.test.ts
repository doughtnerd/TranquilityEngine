// Whether the editor may write each of a project's tables now (`tableAccessOf`): the ownership rule over the project's
// audio data and the Studio's lock (ADR 0356 §9, 0357 §1, 0533).
import { afterEach, describe, expect, it } from "vitest";
import type { EditorProject } from "../../projects";
import { tableAccessOf } from "./projectStrings";
import { studioLock } from "./studioLock";

function project(files: Record<string, unknown>): EditorProject {
  return { canSave: true, files: Object.keys(files).sort(), assets: { has: (p: string) => p in files, get: (p: string) => files[p] } } as unknown as EditorProject;
}

afterEach(() => {
  studioLock.value = "unknown";
});

describe("tableAccessOf", () => {
  it("keeps the Studio's tables read-only while it holds the project, the editor's writable", () => {
    studioLock.value = "held";
    const accessOf = tableAccessOf(project({ "audio/vo/ch1.lines.json": { format: "myco.lines@1", lines: [] }, "strings/menu.strings.json": {} }));
    expect(accessOf("audio/vo/ch1.strings.json")).toMatchObject({ editable: false, editInStudio: true });
    expect(accessOf("strings/captions.strings.json").editable).toBe(false); // the default captions table
    expect(accessOf("strings/menu.strings.json").editable).toBe(true);
    studioLock.value = "none";
    expect(tableAccessOf(project({ "audio/vo/ch1.lines.json": { format: "myco.lines@1", lines: [] } }))("audio/vo/ch1.strings.json").editable).toBe(true);
  });

  it("reads a line table whatever the case of its suffix, as the audio data does", () => {
    studioLock.value = "held";
    const accessOf = tableAccessOf(project({ "audio/vo/Ch1.Lines.json": { format: "myco.lines@1", lines: [] } }));
    expect(accessOf("audio/vo/Ch1.strings.json").editable).toBe(false);
  });

  it("follows the captions table audio.json names", () => {
    studioLock.value = "held";
    const accessOf = tableAccessOf(project({ "audio.json": { localisation: { captions: "strings/subs.strings.json" } } }));
    expect(accessOf("strings/subs.strings.json").editable).toBe(false);
  });
});
