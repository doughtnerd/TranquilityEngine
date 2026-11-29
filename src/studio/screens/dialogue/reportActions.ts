// What the Report tab does (ADR 0354 §9, 0357 §6, 0530): export the report and the script, read a script CSV back and
// apply its diff, and move old subtitle text into the string tables. The rules are `reportModel.ts`'s and `scriptCsv.ts`'s.
import { status } from "../../../editor/state";
import { keyIndex } from "./dialogueData";
import { applyDocEdit } from "./dialogueProject";
import type { DialogueScreen } from "./dialogueScreen";
import { pendingScript } from "./dialogueState";
import { offerFile } from "./offerFile";
import { dialogueReport, reportCsv } from "./reportModel";
import { applyScript, moveSubtitles, readScriptCsv, scriptCsv } from "./scriptCsv";

/** The report over the open project. */
export const reportOf = (s: DialogueScreen) => dialogueReport(s.data, keyIndex(s.data).duplicates);

export const exportReport = (s: DialogueScreen): void => offerFile(s.project, "dialogue-report.csv", reportCsv(reportOf(s)));
export const exportScript = (s: DialogueScreen): void => offerFile(s.project, "dialogue-script.csv", scriptCsv(s.data));

/** Read a script CSV into the pending diff the tab shows. */
export const importScript = (s: DialogueScreen, text: string): void => void (pendingScript.value = readScriptCsv(s.data, text));

/** Apply the pending script diff (`remove`: lines the CSV dropped go too), one step per file. */
export function applyPendingScript(s: DialogueScreen, remove: boolean): void {
  const diff = pendingScript.peek();
  if (!diff) return;
  const { edits, problems } = applyScript(s.data, diff, { remove });
  for (const e of edits) applyDocEdit(s.project, e, "Import script CSV");
  pendingScript.value = null;
  status.value = { kind: problems.length ? "error" : "info", text: `Script imported into ${edits.length} file${edits.length === 1 ? "" : "s"}${problems.length ? `; ${problems.length} skipped (${problems[0]})` : ""}.` };
}

/** Move subtitles still held in line tables into their string tables, one step per file. */
export function moveSubtitlesToStrings(s: DialogueScreen): void {
  const { edits, problems } = moveSubtitles(s.data);
  for (const e of edits) applyDocEdit(s.project, e, "Move subtitles to the string table");
  status.value = { kind: problems.length ? "error" : "info", text: `Moved subtitles in ${edits.length} file${edits.length === 1 ? "" : "s"}${problems.length ? `; ${problems.length} not (${problems[0]})` : ""}.` };
}
