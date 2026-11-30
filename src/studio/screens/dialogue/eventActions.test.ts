// The Events tab's actions across dialogue files (ADR 0355 §7, 0530), through the screen over a project in memory: an
// event's `onInterrupted` references in other files follow a rename and are cleared by a delete, as in its own file
// (a delete used to leave other files naming an event that no longer exists).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { currentProject } from "../../../editor/state";
import { MemoryFileSystem, ROOT, useCoreAssetKinds } from "../../../editor/testing";
import { emptyDialogue, emptyDialogueEvent, formatDialogue } from "../../../engine/audio/dialogue/format";
import type { DialogueAsset } from "../../../engine/audio/dialogue/types";
import { languagesToJson } from "../../../engine/localisation/languages";
import { deleteEventOf, renameEventEverywhere } from "./eventActions";
import { dialogueDocs } from "./dialogueProject";
import { FIXTURE_LANGUAGES } from "./dialogueFixture";
import { dialogueScreen } from "./dialogueScreen";

useCoreAssetKinds();

const A = "dialogue/a.dialogue.json";
const B = "dialogue/b.dialogue.json";

const file = (...events: [string, string | null][]): string =>
  formatDialogue({ ...emptyDialogue(), events: events.map(([name, onInterrupted]) => ({ ...emptyDialogueEvent(name), onInterrupted })) });

beforeEach(async () => {
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), JSON.stringify({ name: "Game", languages: languagesToJson(FIXTURE_LANGUAGES) }));
  fs.files.set(joinPath(ROOT, "audio.json"), JSON.stringify({}));
  fs.files.set(joinPath(ROOT, A), file(["alarm", null], ["calm", "alarm"]));
  fs.files.set(joinPath(ROOT, B), file(["guard", "alarm"], ["idle", null]));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

afterEach(() => {
  currentProject.value = null;
});

const asset = (path: string): DialogueAsset => dialogueDocs(currentProject.peek()!).find((d) => d.path === path)!.asset;
const followers = (path: string) => asset(path).events.map((e) => [e.name, e.onInterrupted]);
const alarm = () => ({ path: A, event: asset(A).events[0]! });

describe("an event's references in other dialogue files", () => {
  it("follow a rename", () => {
    renameEventEverywhere(dialogueScreen()!, alarm(), "siren");
    expect(followers(A)).toEqual([["siren", null], ["calm", "siren"]]);
    expect(followers(B)).toEqual([["guard", "siren"], ["idle", null]]);
  });

  it("are cleared by a delete, as in its own file", () => {
    deleteEventOf(dialogueScreen()!, alarm());
    expect(followers(A)).toEqual([["calm", null]]);
    expect(followers(B)).toEqual([["guard", null], ["idle", null]]);
  });
});
