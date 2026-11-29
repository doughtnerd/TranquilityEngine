// What the Languages tab does (ADR 0354 §1, §8, 0530): reads whether the editor holds the project, edits the project's
// languages (only while no editor holds `project.json`) and `audio.json`, normalises a language's recordings and adds
// the voice ducking rule. Each edit is one labelled step of its document.
import type { EditorProject } from "../../../editor/projects";
import { otherAppHolds } from "../../../editor/projectLocks";
import { status } from "../../../editor/state";
import type { EditResult } from "../../../editor/editResult";
import { applyEdit } from "../../../editor/sdk/editResult";
import { measureLoudness } from "../../../engine/audio/loudness/integrated";
import type { AudioProject } from "../../../engine/audio/project/types";
import { languagesToJson, type LanguageSettings } from "../../../engine/localisation/languages";
import { normalizeTargetText, setNormalize } from "../samples/sampleEditing";
import { pcmOf, sampleSession } from "../samples/sampleSession";
import { openDoc, PROJECT_FILE, PROJECT_FILE_KIND } from "./dialogueProject";
import type { DialogueScreen } from "./dialogueScreen";
import { editorLock } from "./dialogueState";
import { languagesAccess, type LanguagesAccess } from "./languagesModel";
import { duckMusicUnder, unnormalised } from "./voiceMix";

type Json = Record<string, unknown>;

/** Read whether the editor holds the project (0354 §1); a project in memory has no editor. */
export async function refreshEditorLock(project: EditorProject): Promise<void> {
  if (!project.fileSystem || !project.root) return void (editorLock.value = "none");
  try {
    editorLock.value = (await otherAppHolds(project.fileSystem, project.root, "studio")) ? "held" : "none";
  } catch {
    editorLock.value = "unknown";
  }
}

const projectDoc = (s: DialogueScreen) => openDoc<Json>(s.project, PROJECT_FILE, PROJECT_FILE_KIND);

/** Whether the tab may edit the project's languages, and why not. */
export function languagesAccessOf(s: DialogueScreen): LanguagesAccess {
  return languagesAccess({ canSave: s.project.canSave && !projectDoc(s).readOnly, editorLock: editorLock.value });
}

/** Edit the project's languages: only `languages` is written into `project.json`. */
export function editLanguages(s: DialogueScreen, label: string, edit: (l: LanguageSettings) => EditResult<LanguageSettings>): void {
  const access = languagesAccessOf(s);
  if (!access.editable) return void (status.value = { kind: "info", text: access.reason });
  const doc = projectDoc(s);
  applyEdit(edit(s.data.languages), label, (next) => doc.edit({ ...doc.value.peek(), languages: languagesToJson(next) }, { label }));
}

/** Edit `audio.json`. */
export function editAudio(s: DialogueScreen, label: string, edit: (a: AudioProject) => EditResult<AudioProject>): void {
  applyEdit(edit(s.audio), label, (next: AudioProject) => s.mixDoc.edit(next, { label }), s.audio);
}

/** Duck Music under `bus` (the voice ducking rule). */
export const duckMusic = (s: DialogueScreen, bus: string): void => editAudio(s, `Duck Music under ${bus}`, (a) => duckMusicUnder(a, bus));

/** Normalise language: each recorded file of `code` gets the project's loudness setting in its sidecar, measured. */
export async function normaliseLanguage(s: DialogueScreen, code: string): Promise<void> {
  const files = unnormalised(s.data, code);
  const loudness = s.data.localisation.loudness;
  let done = 0;
  const refused: string[] = [];
  for (const path of files) {
    try {
      const m = measureLoudness(await pcmOf(s.project, path));
      const session = sampleSession(s.project, path);
      const r = setNormalize(session.edits.peek(), loudness.mode, loudness.target, m);
      if ("refused" in r) refused.push(`${path}: ${r.refused}`);
      else if (session.commit({ next: r.next, label: `Normalise ${code}` })) done++;
    } catch (err) {
      refused.push(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const n = `${done} ${code} file${done === 1 ? "" : "s"}`;
  status.value = refused.length
    ? { kind: "error", text: `Normalised ${n}; ${refused.length} not (${refused[0]}).` }
    : { kind: "info", text: loudness.mode === "off" ? `Normalised ${n}: normalisation off.` : `Normalised ${n} to ${normalizeTargetText(loudness)}.` };
}
