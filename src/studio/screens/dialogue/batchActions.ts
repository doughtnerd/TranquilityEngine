// The Lines tab's batch import (ADR 0354 §6–§7, 0530): open it, change its choices, and apply it — new rows first (one
// step of the table), then each matched file copied or reimported, measured, and its sidecar's `vo`, `normalize` and
// lip-sync written in one step. The rules are `batchImport.ts`'s.
import { docVersion, status } from "../../../editor/state";
import { parseRhubarb } from "../../../engine/audio/localisation/lipsync";
import { measureLoudness } from "../../../engine/audio/loudness/integrated";
import { decodeAudio, sampleSession } from "../samples/sampleSession";
import { reimportSample } from "../samples/sampleVersions";
import { batchSummary, copiedRows, importedBlock, previewBatch, rowsToCreate, voBlock } from "./batchImport";
import { commitTo, dialogueData } from "./dialogueProject";
import { linesDoc, type DialogueScreen } from "./dialogueScreen";
import { batch, type BatchState } from "./dialogueState";

/** A picked file's path relative to the folder picked (its name when picked alone). */
export const relOf = (f: File): string => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

/** Open the batch import with the default pattern, in the reference language. */
export function openBatch(s: DialogueScreen): void {
  batch.value = { files: [], pattern: "{lang}/{key}", language: s.data.languages.reference, createIn: null, busy: null };
}

/** Change the batch import's choices. */
export function setBatch(patch: Partial<BatchState>): void {
  const b = batch.peek();
  if (b) batch.value = { ...b, ...patch };
}

/** Close the batch import, unless it is applying. */
export function cancelBatch(): void {
  if (!batch.peek()?.busy) batch.value = null;
}

/** The batch import's preview of what applying does. */
export function batchPreview(s: DialogueScreen, b: BatchState) {
  return previewBatch(s.data, b.files.map(relOf), b.pattern, { language: b.language, createIn: b.createIn });
}

/** Apply the batch import; the status bar says how it went. */
export async function applyBatch(s: DialogueScreen): Promise<void> {
  const b = batch.peek();
  if (!b) return;
  const preview = batchPreview(s, b);
  if ("refused" in preview) return;
  // New rows first (one step of the table), so the copies' `vo` names known keys.
  if (b.createIn) {
    const doc = linesDoc(s, b.createIn);
    commitTo(doc, rowsToCreate(doc.value.peek(), preview.rows, b.createIn), "Batch import: new lines");
  }
  const rows = copiedRows(preview.rows);
  const byRel = new Map(b.files.map((f) => [relOf(f), f]));
  let done = 0;
  const failed: string[] = [];
  const unread: string[] = [];
  for (const r of rows) {
    setBatch({ busy: { done, total: rows.length } });
    try {
      const file = byRel.get(r.rel)!;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const dest = r.dest!;
      if (r.status === "replace") {
        const res = await reimportSample(sampleSession(s.project, dest), bytes, file.name, "seconds", { label: `Batch import · ${r.key}` });
        if ("refused" in res) throw new Error(res.refused);
      } else {
        await s.project.writeBinary(dest, bytes);
        docVersion.value++;
      }
      const measured = measureLoudness(await decodeAudio(s.project, bytes, dest));
      // ADR 0354 §7: Rhubarb output picked beside the file goes into its sidecar in the same step.
      const rider = r.lipsync ? byRel.get(r.lipsync) : undefined;
      const lipsync = rider ? parseRhubarb(await rider.text(), rider.name) : null;
      if (lipsync && !lipsync.lipsync) unread.push(`${r.lipsync}: ${lipsync.problems[0] ?? "no mouth cues"}`);
      const session = sampleSession(s.project, dest);
      const data = dialogueData(s.project);
      session.commit({ next: importedBlock(session.edits.peek(), voBlock(data, r.key!), data.localisation.loudness, measured, lipsync?.lipsync ?? null), label: `Voice-over ${r.key} (${r.lang})` });
    } catch (err) {
      failed.push(`${r.rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
    done++;
  }
  batch.value = null;
  status.value = batchSummary(rows.length, failed, unread);
}
