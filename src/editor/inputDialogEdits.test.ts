// The Input dialog's edits (ADR 0433, 0533) over its view of the project: the files as its edits leave them, queued
// writes included.
import { afterEach, describe, expect, it } from "vitest";
import { inputDialogEdits, inputDialogHistoryOf, inputDialogView, type InputDialogUi } from "./inputDialogEdits";
import { inputDialogRename } from "./inputDialogIntent";
import type { EditorProject } from "./projects";

/** A project whose writes stay in flight until `land` is called (as on a slow disk). */
function slowProject(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const queued: (() => void)[] = [];
  const project = {
    name: "slow",
    canSave: true,
    folders: ["input"],
    get files() {
      return [...disk.keys()].sort();
    },
    assets: { has: (p: string) => disk.has(p), get: (p: string) => (disk.has(p) ? JSON.parse(disk.get(p)!) : undefined) },
    textOf: (p: string) => disk.get(p),
    writeText: (p: string, t: string) => new Promise<void>((done) => queued.push(() => (disk.set(p, t), done()))),
    deleteFile: async (p: string) => void disk.delete(p),
  } as unknown as EditorProject;
  return { project, land: () => queued.splice(0).forEach((f) => f()) };
}

const ui: InputDialogUi = { say: () => {}, toast: () => {}, select: () => {}, shownKey: "", renaming: null };
const editsOf = (project: EditorProject) => {
  const history = inputDialogHistoryOf(project);
  const view = inputDialogView(project, history);
  return { view, edits: inputDialogEdits(project, history, view, ui) };
};

afterEach(() => {
  inputDialogRename.value = null;
});

describe("the Input dialog's edits", () => {
  it("gives a second new set a free id while the first one's file is still being written", () => {
    const { project, land } = slowProject({ "input/default.input.json": JSON.stringify({ name: "Default", mappings: [] }) });
    editsOf(project).edits.addSet();
    editsOf(project).edits.addSet(); // the first file hasn't reached the project yet
    expect(editsOf(project).view.ids.sort()).toEqual(["game.New", "game.New2"]);
    land();
  });

  it("names a new set after a set renamed in a step not yet written", () => {
    const { project } = slowProject({ "input/a.actions.json": JSON.stringify({ id: "game.A", actions: [] }) });
    const { view, edits } = editsOf(project);
    edits.setOps(view.sets.find((s) => s.id === "game.A")!).renameSet("game.New");
    editsOf(project).edits.addSet();
    expect(editsOf(project).view.ids.sort()).toEqual(["game.New", "game.New2"]);
  });
});
