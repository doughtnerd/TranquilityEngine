// The Lines tab's Space (ADR 0354 §9, 0530): through the screen's audition actions over a project in memory and a runtime
// that records what it plays. Space stops an audition that is sounding, and plays the selected line again once the last
// one has played to its end (it used to only clear the finished one, so a second press was needed).
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, useProjectAssets } from "../../../editor/projects";
import { currentProject } from "../../../editor/state";
import { MemoryFileSystem, ROOT, useCoreAssetKinds } from "../../../editor/testing";
import { formatLineTable } from "../../../engine/audio/localisation/lines/format";
import { languagesToJson } from "../../../engine/localisation/languages";
import type { StudioAudioRuntime } from "../../runtime/studioAudioHost";
import { createRouter, type HashLocation } from "../../shell/route";
import { provideStudio } from "../../shell/studioServices";
import { auditionSounding, stopAudition, toggleAudition } from "./dialogueAudition";
import { FIXTURE_LANGUAGES, fixtureTable, TABLE_PATH } from "./dialogueFixture";
import { dialogueScreen } from "./dialogueScreen";

useCoreAssetKinds();

const FILE = "audio/vo/en/ch1/intro_01.wav";

let played: string[];
/** Each audition's handle: `playing` until it ends or is stopped. */
let handles: { playing: boolean; stop(): void }[];

beforeEach(async () => {
  const fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), JSON.stringify({ name: "Game", languages: languagesToJson(FIXTURE_LANGUAGES) }));
  fs.files.set(joinPath(ROOT, "audio.json"), JSON.stringify({ localisation: { roots: ["audio/vo"] } }));
  fs.files.set(joinPath(ROOT, TABLE_PATH), formatLineTable(fixtureTable()));
  fs.files.set(joinPath(ROOT, FILE), new Uint8Array(4));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  played = [];
  handles = [];
  const hash: HashLocation = { get: () => "#/dialogue", set: () => {}, listen: () => () => {} };
  const runtime = {
    playable: signal(true),
    playClip: (path: string) => {
      played.push(path);
      const h = { playing: true, stop: () => void (h.playing = false) };
      handles.push(h);
      return h;
    },
  } as unknown as StudioAudioRuntime;
  provideStudio({ router: createRouter(hash), runtime });
});

afterEach(() => {
  stopAudition();
  currentProject.value = null;
});

describe("Space on the Lines tab", () => {
  it("plays the selected line, stops it while it sounds, and plays it again after it ended", () => {
    const s = dialogueScreen()!;
    expect(s.data.exists(FILE)).toBe(true);
    toggleAudition(s, "intro_01", "en");
    expect(played).toEqual([FILE]);
    expect(auditionSounding()).toBe(true);
    toggleAudition(s, "intro_01", "en");
    expect(auditionSounding()).toBe(false);
    expect(played).toHaveLength(1);
    toggleAudition(s, "intro_01", "en");
    expect(played).toHaveLength(2);
    handles.at(-1)!.playing = false; // it played to its end
    toggleAudition(s, "intro_01", "en");
    expect(played).toEqual([FILE, FILE, FILE]);
  });

  it("with no line selected, only stops", () => {
    const s = dialogueScreen()!;
    toggleAudition(s, null, "en");
    expect(played).toEqual([]);
  });
});
