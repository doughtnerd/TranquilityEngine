// What every Dialogue screen panel and action reads (ADR 0354 §9, 0530): the open project, its mix document and
// `audio.json`, the project as the models read it (`dialogueData`), the preview language and whether it is read-only;
// and the line table and dialogue file documents edits commit to.
import { currentProject, docVersion } from "../../../editor/state";
import type { DialogueAsset } from "../../../engine/audio/dialogue/types";
import type { LineTable } from "../../../engine/audio/localisation/types";
import type { EditResult } from "../../../editor/editResult";
import { openMixDocument } from "../mixer/mixerDocument";
import { findLine, type LineRef } from "./dialogueData";
import { commitTo, dialogueData, DIALOGUE_KIND, LINES_KIND, openDoc } from "./dialogueProject";
import { previewLanguage } from "./dialogueState";
import { previewLanguageOf } from "./languagesModel";

/** The screen over the open project, or null with no project (or no `audio.json` document). Subscribes in a render. */
export function dialogueScreen() {
  const project = currentProject.value;
  void docVersion.value; // files added or changed outside follow
  const mixDoc = openMixDocument(project);
  if (!project || !mixDoc) return null;
  const data = dialogueData(project);
  const preview = previewLanguageOf(previewLanguage.value, data.languages);
  return { project, mixDoc, audio: mixDoc.value.value, data, preview, readOnly: !project.canSave };
}
export type DialogueScreen = NonNullable<ReturnType<typeof dialogueScreen>>;

/** The line table document at `path`. */
export const linesDoc = (s: DialogueScreen, path: string) => openDoc<LineTable>(s.project, path, LINES_KIND);
/** The dialogue file document at `path`. */
export const dialogueDoc = (s: DialogueScreen, path: string) => openDoc<DialogueAsset>(s.project, path, DIALOGUE_KIND);

/** Commit an edit to the table holding `key` as one labelled step; false when there is no such line or it was refused. */
export function editLine(s: DialogueScreen, key: string, label: string, edit: (t: LineTable, ref: LineRef) => EditResult<LineTable>): boolean {
  const ref = findLine(s.data, key);
  if (!ref) return false;
  return commitTo(linesDoc(s, ref.doc.path), edit(ref.doc.table, ref), label);
}
