// The Dialogue screen's Report tab (ADR 0354 §9, 0357 §6, 0530): the report, the script CSV round trip and moving old
// subtitles. A view: it renders the screen and calls `reportActions.ts`.
import type { DialogueScreen } from "./dialogueScreen";
import { pendingScript } from "./dialogueState";
import { applyPendingScript, exportReport, exportScript, importScript, moveSubtitlesToStrings, reportOf } from "./reportActions";
import { ReportView } from "./ReportView";
import { linesWithOldText } from "./scriptCsv";

export function ReportTab(s: DialogueScreen) {
  return (
    <ReportView
      report={reportOf(s)}
      readOnly={s.readOnly}
      pending={pendingScript.value}
      onExportReport={() => exportReport(s)}
      onExportScript={() => exportScript(s)}
      onImportScript={(text) => importScript(s, text)}
      onApplyScript={(remove) => applyPendingScript(s, remove)}
      onCancelScript={() => (pendingScript.value = null)}
      oldText={linesWithOldText(s.data).length}
      onMoveSubtitles={() => moveSubtitlesToStrings(s)}
    />
  );
}
