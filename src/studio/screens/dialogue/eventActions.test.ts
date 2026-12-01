// The Events tab's actions across dialogue files (ADR 0355 §7, 0530), through the screen over a project in memory: an
// event's `onInterrupted` references in other files follow a rename and are cleared by a delete, as in its own file
// (a delete used to leave other files naming an event that no longer exists). ADR 0354 §1, 0355 §3: renaming an event
// or a line key also rewrites playlists' line entries naming it (they used to keep the old name and play nothing).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { currentProject } from "../../../editor/state";
import { MemoryFileSystem, ROOT, useCoreAssetKinds } from "../../../editor/testing";
import { emptyDialogue, emptyDialogueEvent, formatDialogue } from "../../../engine/audio/dialogue/format";
import type { DialogueAsset } from "../../../engine/audio/dialogue/types";
import { formatLineTable } from "../../../engine/audio/localisation/lines/format";
import { languagesToJson } from "../../../engine/localisation/languages";
import { deleteEventOf, renameEventEverywhere } from "./eventActions";
import { renameEverywhere } from "./lineActions";
import { dialogueDocs } from "./dialogueProject";
import { FIXTURE_LANGUAGES, fixtureTable, TABLE_PATH } from "./dialogueFixture";
import { dialogueScreen } from "./dialogueScreen";

useCoreAssetKinds();

const A = "dialogue/a.dialogue.json";
const B = "dialogue/b.dialogue.json";
const BARKS = "audio/barks.playlist.json";
let fs: MemoryFileSystem;

const file = (...events: [string, string | null][]): string =>
  formatDialogue({ ...emptyDialogue(), events: events.map(([name, onInterrupted]) => ({ ...emptyDialogueEvent(name), onInterrupted })) });

beforeEach(async () => {
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), JSON.stringify({ name: "Game", languages: languagesToJson(FIXTURE_LANGUAGES) }));
  fs.files.set(joinPath(ROOT, "audio.json"), JSON.stringify({}));
  fs.files.set(joinPath(ROOT, A), file(["alarm", null], ["calm", "alarm"]));
  fs.files.set(joinPath(ROOT, B), file(["guard", "alarm"], ["idle", null]));
  fs.files.set(joinPath(ROOT, TABLE_PATH), formatLineTable(fixtureTable()));
  fs.files.set(joinPath(ROOT, BARKS), JSON.stringify({
    format: "myco.playlist@1",
    type: "queue",
    entries: [{ line: { event: "alarm" } }, { line: "intro_01" }, { embedded: { type: "clip", entries: [{ line: "intro_01" }] } }, { line: "intro_02" }],
  }));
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
  it("follow a rename", async () => {
    await renameEventEverywhere(dialogueScreen()!, alarm(), "siren");
    expect(followers(A)).toEqual([["siren", null], ["calm", "siren"]]);
    expect(followers(B)).toEqual([["guard", "siren"], ["idle", null]]);
  });

  it("are cleared by a delete, as in its own file", () => {
    deleteEventOf(dialogueScreen()!, alarm());
    expect(followers(A)).toEqual([["calm", null]]);
    expect(followers(B)).toEqual([["guard", null], ["idle", null]]);
  });
});

describe("playlists' line entries", () => {
  type Saved = { entries: { line?: unknown; embedded?: { entries: { line?: unknown }[] } }[] };
  const lines = () => (JSON.parse(String(fs.files.get(joinPath(ROOT, BARKS)))) as Saved).entries.map((e) => e.line ?? e.embedded!.entries[0]!.line);

  it("follow an event rename", async () => {
    await renameEventEverywhere(dialogueScreen()!, alarm(), "siren");
    expect(lines()).toEqual([{ event: "siren" }, "intro_01", "intro_01", "intro_02"]);
  });

  it("follow a line key rename, embedded playlists included", async () => {
    await renameEverywhere(dialogueScreen()!, "intro_01", "intro_first");
    expect(lines()).toEqual([{ event: "alarm" }, "intro_first", "intro_first", "intro_02"]);
  });
});
