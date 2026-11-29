// The Dialogue screen's line audition (ADR 0354 §9, 0530): a line's file in a language (through its fallback chain) on
// its table's bus, through the Studio's audio host; one at a time.
import { status } from "../../../editor/state";
import { audioHost } from "../../shell/studioServices";
import { findLine, heardFile } from "./dialogueData";
import type { DialogueScreen } from "./dialogueScreen";
import { auditioning } from "./dialogueState";
import { tableOutput } from "./voiceMix";

/** Stop the line audition. */
export function stopAudition(): void {
  auditioning.peek()?.handle.stop(0.05);
  auditioning.value = null;
}

/** Whether a line audition is sounding now (one that played to its end isn't). */
export const auditionSounding = (): boolean => !!auditioning.peek()?.handle.playing;

/** Play `key`'s file in `code` (through its chain) on its table's bus. */
export function audition(s: DialogueScreen, key: string, code: string): void {
  stopAudition();
  const ref = findLine(s.data, key);
  const file = ref ? heardFile(s.data, ref, code) : null;
  if (!ref || !file) return void (status.value = { kind: "info", text: `${key} has no file in ${code} or its fallbacks.` });
  const handle = audioHost().playClip(file.path, { bus: tableOutput(s.audio, ref.doc.table.output) });
  if (!handle) return void (status.value = { kind: "info", text: "The Studio's audio isn't running." });
  auditioning.value = { key, code, handle };
  if (file.language !== code) status.value = { kind: "info", text: `${key} plays in ${file.language} (no ${code} recording).` };
}

/** Space on the Lines tab: stop the audition sounding, else play `key` (none: nothing to play) in `code`. */
export function toggleAudition(s: DialogueScreen, key: string | null, code: string): void {
  if (auditionSounding()) stopAudition();
  else if (key) audition(s, key, code);
}
