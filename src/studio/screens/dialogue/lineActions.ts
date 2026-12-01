// What the Lines tab and the Line inspector do (ADR 0354 §9, 0530): add, duplicate, delete and rename lines (a rename
// follows into every dialogue file and every playlist's line entries), the speaker and the per-line settings, and the
// text in a language. Each is one labelled step of its document; the models are `linesModel.ts`'s.
import { status } from "../../../editor/state";
import { editProjectFiles } from "../../../editor/projectFileEdits";
import type { LineTable } from "../../../engine/audio/localisation/types";
import type { EditResult } from "../../../editor/editResult";
import { applyEdit } from "../../../editor/sdk/editResult";
import { findLine } from "./dialogueData";
import { applyDocEdit, commitTo, dialogueDocs } from "./dialogueProject";
import { dialogueDoc, editLine, linesDoc, type DialogueScreen } from "./dialogueScreen";
import { linesQuery, selectedLine } from "./dialogueState";
import { renameLineInDialogue } from "./events/eventsModel";
import { lineRenameEdit } from "./playlistLineRefs";
import { addLine, deleteLine, duplicateLine, renameLine, setSpeaker, textEdit, usedKeys } from "./linesModel";

/** The table Add line adds to: the Lines filter's table, else the selected line's, else the first. */
export function addTarget(s: DialogueScreen): string | undefined {
  return linesQuery.peek().table ?? findLine(s.data, selectedLine.peek() ?? "")?.doc.path ?? s.data.tables[0]?.path;
}

/** Add a line (after the selected one when it is in that table, with its speaker) and select it. */
export function addLineHere(s: DialogueScreen): void {
  const path = addTarget(s);
  if (!path) return;
  const sel = selectedLine.peek();
  const selRef = findLine(s.data, sel ?? "");
  const doc = linesDoc(s, path);
  const r = addLine(doc.value.peek(), usedKeys(s.data), sel && selRef?.doc.path === path ? sel : null, selRef?.line.speaker ?? null);
  if (commitTo(doc, r, "Add line") && "next" in r) selectedLine.value = r.next.lines.find((l) => !s.data.tables.some((t) => t.table.lines.some((x) => x.key === l.key)))?.key ?? sel;
}

export const duplicateLineOf = (s: DialogueScreen, key: string): boolean => editLine(s, key, `Duplicate ${key}`, (t) => duplicateLine(t, key, usedKeys(s.data)));

/** Delete line `key` (the selection with it). */
export function deleteLineOf(s: DialogueScreen, key: string): void {
  if (editLine(s, key, `Delete line ${key}`, (t) => deleteLine(t, key)) && selectedLine.peek() === key) selectedLine.value = null;
}

export const setSpeakerOf = (s: DialogueScreen, key: string, speaker: string): boolean => editLine(s, key, `Speaker of ${key}`, (t) => setSpeaker(t, key, speaker));

/**
 * Rename line `key` to `to` in its table, in every dialogue file that names it and in every playlist whose line entries
 * play it (ADR 0354 §1; one step each). Resolves once the playlists are written.
 */
export async function renameEverywhere(s: DialogueScreen, key: string, to: string): Promise<void> {
  const label = `Rename line ${key} to ${to}`;
  if (!editLine(s, key, label, (t) => renameLine(t, key, to, usedKeys(s.data)))) return;
  if (selectedLine.peek() === key) selectedLine.value = to;
  let files = 0;
  for (const d of dialogueDocs(s.project)) {
    const next = renameLineInDialogue(d.asset, key, to);
    if (next) { dialogueDoc(s, d.path).edit(next, { label }); files++; }
  }
  const playlists = (await editProjectFiles(s.project, lineRenameEdit(key, to), label)).length;
  const where = [files ? `${files} dialogue file${files === 1 ? "" : "s"}` : "", playlists ? `${playlists} playlist${playlists === 1 ? "" : "s"}` : ""].filter(Boolean);
  if (where.length) status.value = { kind: "info", text: `Renamed ${key} to ${to} in ${where.join(" and ")}.` };
}

/** Write `key`'s subtitle text in `code` (the string table, or the translation it creates). */
export function writeText(s: DialogueScreen, key: string, code: string, text: string): void {
  const ref = findLine(s.data, key);
  if (!ref) return;
  applyEdit(textEdit(s.data, ref, code, text), `${code} text of ${key}`, (e) => applyDocEdit(s.project, e, `${code} text of ${key}`));
}

/** An Inspector edit of line `key`, labelled "<label> · <key>". */
export const editLineSetting = (s: DialogueScreen, key: string, label: string, edit: (t: LineTable) => EditResult<LineTable>): boolean =>
  editLine(s, key, `${label} · ${key}`, (t) => edit(t));
