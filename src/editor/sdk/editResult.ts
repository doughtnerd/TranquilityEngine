// Applying a refused-or-next edit result (ADR 0307, 0313, 0523): `applyEdit` is the one place a result is applied: a
// refusal goes to the status bar and the message log, an accepted change is committed once with its undo label.
// `applyToDocument` and `applyToSettings` are the asset document's and the settings draft's adapters; the music panels
// apply through their node handle (`music/musicNodeHandle.ts`). The result values themselves are pure and live below the
// SDK (`../editResult.ts`); they are re-exported here so `myco/editor` keeps its names.
import type { AssetDocument } from "../assetDocuments";
import type { ProjectSettingsDraft as SettingsDraft } from "../../engine/core/settings";
import type { EditResult } from "../editResult";
import { editor } from "./editor";

export { accept, refuse, refusalOf, mapEdit, placeEdit, type EditResult } from "../editResult";

/** "Rename bus Music to SFX" as "rename bus Music to SFX", for "Can't …". */
const lowerFirst = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

/**
 * Apply `result`: a refusal is reported as an error in the status bar and the log ("Can't <label>: <reason>"); an
 * accepted value goes to `commit` with the label (one undo step), unless it is `unchanged` itself (the value before the
 * edit, when the caller has one). Returns whether it was accepted.
 */
export function applyEdit<T>(result: EditResult<T>, label: string, commit: (next: T, label: string) => void, ...unchanged: [T?]): boolean {
  if ("refused" in result) {
    editor.messages.error(`Can't ${lowerFirst(label)}: ${result.refused}`);
    return false;
  }
  if (unchanged.length === 0 || result.next !== unchanged[0]) commit(result.next, label);
  return true;
}

/** Apply an edit of an asset document's value as one labelled undo step of the document. */
export const applyToDocument = <T>(doc: AssetDocument<T>, result: EditResult<T>, label: string): boolean =>
  applyEdit(result, label, (next) => doc.edit(next, { label }), doc.value.value);

/** Apply an edit of the Project panel's settings draft through the section's `set` (one undo step of the panel). */
export const applyToSettings = (draft: SettingsDraft, set: (label: string, next: SettingsDraft) => void, result: EditResult<SettingsDraft>, label: string): boolean =>
  applyEdit(result, label, (next) => set(label, next), draft);
