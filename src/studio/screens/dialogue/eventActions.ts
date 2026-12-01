// What the Events tab reads and does (ADR 0355 §7, 0530): the events' context from `audio.json` (a global labelled
// parameter's labels and default label), the selected event, the test bench over it, coverage; adding, duplicating,
// renaming (references in other dialogue files and playlists' line entries follow), deleting and editing events; Say, Roll and the bench's values. Each edit
// is one labelled step of its dialogue file; the rules are `events/eventsModel.ts`'s, `testBench.ts`'s, `coverage.ts`'s.
import { docVersion, status } from "../../../editor/state";
import { editProjectFiles } from "../../../editor/projectFileEdits";
import type { EditResult } from "../../../editor/editResult";
import { emptyDialogue } from "../../../engine/audio/dialogue/format";
import type { DialogueAsset } from "../../../engine/audio/dialogue/types";
import { isLabelled } from "../../../engine/audio/parameters";
import type { AudioProject } from "../../../engine/audio/project/types";
import { findLine, heardFile, keyIndex, type DialogueData } from "./dialogueData";
import { commitTo, dialogueDocs } from "./dialogueProject";
import { dialogueDoc, type DialogueScreen } from "./dialogueScreen";
import { benchMemory, benchSeed, benchValues, rollBars, selectedEvent } from "./dialogueState";
import { audition } from "./dialogueAudition";
import { coverageCsv, eventCoverage, unnamedEvents, unusedLines } from "./events/coverage";
import { addEvent, deleteEvent, duplicateEvent, eventList, renameEvent, renameEventReferences, usedEventNames, type DialogueDoc, type EventContext, type EventRef } from "./events/eventsModel";
import { bench, benchAvailable, rememberSaid, roll, type BenchContext, type BenchView } from "./events/testBench";
import { offerFile } from "./offerFile";
import { eventRenameEdit } from "./playlistLineRefs";

/** Where Add event puts the first event of a project with no dialogue file. */
export const NEW_DIALOGUE_FILE = "dialogue/events.dialogue.json";

/** A global labelled parameter of `audio.json`, or undefined. */
const labelled = (audio: AudioProject, name: string) => {
  const p = audio.parameters.find((x) => x.name === name);
  return p && isLabelled(p) ? p : undefined;
};

/** The events' context: a global labelled parameter's labels. */
export const eventContext = (audio: AudioProject): EventContext => ({ parameterLabels: (name) => labelled(audio, name)?.labels ?? null });

/** Whether `key` has a file in `code`'s chain. */
export function recordedIn(data: DialogueData, key: string, code: string): boolean {
  const ref = findLine(data, key);
  return ref ? heardFile(data, ref, code) !== null : false;
}

/** The selected event, as it is in the files now (null: none, or it is gone). */
export function selectedEventRef(docs: readonly DialogueDoc[]): EventRef | null {
  const want = selectedEvent.value;
  return (want && eventList(docs).find((r) => r.path === want.path && r.event.name === want.name)) ?? null;
}

/**
 * The test bench's context for `sel` at `now` (seconds): the seed, the event's history, which lines are available
 * (cooldowns, once), which are recorded in the preview language, and a parameter argument's global (its default label).
 */
export function benchContext(s: DialogueScreen, sel: EventRef, now: number): BenchContext {
  const memory = benchMemory.value;
  return {
    seed: benchSeed.value,
    history: memory.history[sel.event.name] ?? [],
    available: benchAvailable(memory, (k) => findLine(s.data, k)?.line ?? null, now),
    recorded: (k) => recordedIn(s.data, k, s.preview),
    parameter: (name) => labelled(s.audio, name)?.default ?? null,
    parameterLabels: eventContext(s.audio).parameterLabels,
  };
}

/** The coverage of every event, the lines no event says and the events no script names. */
export function coverageOf(s: DialogueScreen, docs: readonly DialogueDoc[]) {
  const ctx = eventContext(s.audio);
  const codes = s.data.languages.list.map((l) => l.code);
  const coverage = docs.flatMap((d) => d.asset.events.map((e) => eventCoverage(e, ctx, codes, (k, c) => recordedIn(s.data, k, c))));
  const unused = unusedLines([...keyIndex(s.data).keys.keys()], docs);
  const unnamed = unnamedEvents(docs, s.project.scripts);
  return { coverage, unused, unnamed };
}

export function exportCoverage(s: DialogueScreen, c: ReturnType<typeof coverageOf>): void {
  offerFile(s.project, "dialogue-coverage.csv", coverageCsv(c.coverage, c.unused, c.unnamed));
}

/** Edit the dialogue file at `path` as one labelled step. */
export const editEvents = (s: DialogueScreen, path: string, label: string, edit: (a: DialogueAsset) => EditResult<DialogueAsset>): boolean =>
  commitTo(dialogueDoc(s, path), edit(dialogueDoc(s, path).value.peek()), label);

/** Select an event (its last roll goes). */
export function selectEvent(r: EventRef): void {
  selectedEvent.value = { path: r.path, name: r.event.name };
  rollBars.value = null;
}

/** Add an event to `file` (null: a new dialogue file) and select it. */
export function addEventTo(s: DialogueScreen, file: string | null): void {
  const path = file ?? NEW_DIALOGUE_FILE;
  const doc = dialogueDoc(s, path);
  const r = addEvent(file ? doc.value.peek() : emptyDialogue(), usedEventNames(dialogueDocs(s.project)));
  if (commitTo(doc, r, "Add event") && "next" in r) selectedEvent.value = { path, name: r.next.events.at(-1)!.name };
  if (!file) docVersion.value++;
}

export const duplicateEventOf = (s: DialogueScreen, r: EventRef): boolean =>
  editEvents(s, r.path, `Duplicate ${r.event.name}`, (a) => duplicateEvent(a, r.event.name, usedEventNames(dialogueDocs(s.project))));

/**
 * Rename an event; the other dialogue files' references to it and playlists' line entries deciding by it follow (one
 * step each). Resolves once the playlists are written.
 */
export async function renameEventEverywhere(s: DialogueScreen, r: EventRef, to: string): Promise<void> {
  const docs = dialogueDocs(s.project);
  const from = r.event.name;
  const label = `Rename event ${from} to ${to}`;
  if (!editEvents(s, r.path, label, (a) => renameEvent(a, from, to, usedEventNames(docs)))) return;
  selectedEvent.value = { path: r.path, name: to };
  followInOtherFiles(s, docs, r, to, label);
  await editProjectFiles(s.project, eventRenameEdit(from, to), label);
}

/** Delete an event; the other dialogue files' references to it are cleared (one step each), as in its own file. */
export function deleteEventOf(s: DialogueScreen, r: EventRef): void {
  const docs = dialogueDocs(s.project);
  const label = `Delete event ${r.event.name}`;
  if (!editEvents(s, r.path, label, (a) => deleteEvent(a, r.event.name))) return;
  selectedEvent.value = null;
  followInOtherFiles(s, docs, r, null, label);
}

/** `onInterrupted` references to `r`'s event in the files other than its own renamed `to` (null: cleared). */
function followInOtherFiles(s: DialogueScreen, docs: readonly DialogueDoc[], r: EventRef, to: string | null, label: string): void {
  for (const d of docs) {
    if (d.path === r.path) continue;
    const next = renameEventReferences(d.asset, r.event.name, to);
    if (next) dialogueDoc(s, d.path).edit(next, { label });
  }
}

/** Set a bench argument's value (the last roll goes). */
export function setBenchValue(name: string, value: string): void {
  benchValues.value = { ...benchValues.peek(), [name]: value };
  rollBars.value = null;
}

/** Say: audition the line the bench picked (remembered for cooldowns), else say why nothing is said; the seed moves on. */
export function say(s: DialogueScreen, sel: EventRef, view: BenchView, now: number): void {
  if ("key" in view.result) {
    audition(s, view.result.key, s.preview);
    benchMemory.value = rememberSaid(benchMemory.peek(), sel.event.name, view.result.key, now);
  } else status.value = { kind: "info", text: view.summary };
  benchSeed.value = benchSeed.peek() + 1; // the next say draws afresh, as the World's generator moves on
}

/** Roll ×50: the bench's pick distribution. */
export const rollBench = (sel: EventRef, ctx: BenchContext): void => void (rollBars.value = roll(sel.event, benchValues.value, ctx));

/** The bench's decision over `sel` with its values now. */
export const benchView = (sel: EventRef, ctx: BenchContext): BenchView => bench(sel.event, benchValues.value, ctx);
