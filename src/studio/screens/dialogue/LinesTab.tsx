// The Dialogue screen's Lines tab (ADR 0354 §9, 0530): the lines table (Space auditions the selected line) and the
// batch import dialog. A view: it renders the screen and calls `lineActions.ts`, `batchActions.ts`, `dialogueAudition.ts`.
import { applyBatch, batchPreview, cancelBatch, openBatch, relOf, setBatch } from "./batchActions";
import { BatchImportDialog } from "./BatchImportDialog";
import { toggleAudition } from "./dialogueAudition";
import type { DialogueScreen } from "./dialogueScreen";
import { batch, linesQuery, selectedLine } from "./dialogueState";
import { addLineHere, deleteLineOf, duplicateLineOf, renameEverywhere, setSpeakerOf, writeText } from "./lineActions";
import { filterOptions, filterRows, lineRows } from "./linesModel";
import { LinesView } from "./LinesView";

export function LinesTab(s: DialogueScreen) {
  const rows = lineRows(s.data, s.preview);
  const q = linesQuery.value;
  const sel = selectedLine.value;
  return (
    <div
      class="dl-fill"
      onKeyDown={(e) => {
        if (e.key !== " " || (e.target as HTMLElement).closest("input, textarea, select, button")) return;
        e.preventDefault();
        toggleAudition(s, sel, s.preview);
      }}
      tabIndex={-1}
    >
      <LinesView
        rows={filterRows(rows, q)}
        total={rows.length}
        filters={filterOptions(s.data, rows)}
        tables={s.data.tables.map((t) => t.path)}
        speakers={Object.fromEntries(s.data.tables.map((t) => [t.path, t.table.speakers]))}
        languages={s.data.languages.list}
        preview={s.preview}
        query={q}
        selected={sel}
        readOnly={s.readOnly}
        onQuery={(next) => (linesQuery.value = next)}
        onSelect={(key) => (selectedLine.value = key)}
        onAdd={() => addLineHere(s)}
        onDuplicate={(key) => duplicateLineOf(s, key)}
        onDelete={(key) => deleteLineOf(s, key)}
        onRename={(key, to) => renameEverywhere(s, key, to)}
        onSpeaker={(key, v) => setSpeakerOf(s, key, v)}
        onText={(key, text) => writeText(s, key, s.preview, text)}
        onBatchImport={() => openBatch(s)}
      />
      {batch.value && BatchTab(s)}
    </div>
  );
}

function BatchTab(s: DialogueScreen) {
  const b = batch.value!;
  return (
    <BatchImportDialog
      files={b.files.map(relOf)}
      pattern={b.pattern}
      language={b.language}
      createIn={b.createIn}
      preview={batchPreview(s, b)}
      tables={s.data.tables.map((t) => t.path)}
      languages={s.data.languages.list}
      busy={b.busy}
      onPick={(files) => setBatch({ files: [...files] })}
      onPattern={(pattern) => setBatch({ pattern })}
      onLanguage={(language) => setBatch({ language })}
      onCreateIn={(createIn) => setBatch({ createIn })}
      onApply={() => void applyBatch(s)}
      onCancel={cancelBatch}
    />
  );
}
