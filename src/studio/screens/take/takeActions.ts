// What the Take screen's panels and keys do (ADR 0530, ADR 0348 "The Take screen"): the open take's notes and their
// edits at the playhead, go to start, loop the selected region, and selecting or opening an instance. Over the screen's
// store (`takeScreen.ts`) and the Studio's replay (`shell/replay.ts`); the views call these.
import type { TakeNotes } from "../../../engine/audio/take/types";
import { emptyTakeNotes } from "../../../engine/audio/take/notes";
import { replayStore } from "../../shell/replay";
import { addMarker, addRegion, deleteNote } from "./notesEdits";
import { openSource, takeScreen } from "./takeScreen";
import { findInstance, type TakeTimeline } from "./takeTimeline";

/** The open take's notes (empty with none). */
export const notesOf = (): TakeNotes => takeScreen().notes.value?.value.value ?? emptyTakeNotes();

/** Go to the start of the loop, else of the take. */
export function goToStart(): void {
  const open = replayStore().open.peek();
  if (open) open.replay.seek(open.replay.loop.peek()?.from ?? 0);
}

/** Add a note marker at take time `t` and select it. */
export function addMarkerAt(t: number): void {
  const take = takeScreen().take.peek();
  if (take) takeScreen().commitNotes(addMarker(notesOf(), t, take.duration), { select: true });
}

/** Add a note region from the playhead and select it. */
export function addRegionAtPlayhead(): void {
  const open = replayStore().open.peek();
  if (!open) return;
  const t = open.replay.time.peek();
  takeScreen().commitNotes(addRegion(notesOf(), t, t, open.take.duration), { select: true });
}

/** Delete the selected note; false when no note is selected (the key goes on). */
export function deleteSelectedNote(): boolean {
  const sel = takeScreen().selected.peek();
  if (sel?.kind !== "note") return false;
  if (takeScreen().commitNotes(deleteNote(notesOf(), sel.id))) takeScreen().selected.value = null;
  return true;
}

/** Loop the selected region, else the whole take; again to stop looping. */
export function toggleLoop(): void {
  const open = replayStore().open.peek();
  if (!open) return;
  if (open.replay.loop.peek()) {
    open.replay.setLoop(null);
    return;
  }
  const sel = takeScreen().selected.peek();
  const region = sel?.kind === "note" ? notesOf().regions.find((r) => r.id === sel.id) : undefined;
  open.replay.setLoop(region ? { from: region.from, to: region.to } : { from: 0, to: open.take.duration });
}

/** Select the instance `key`; with its timeline, the Inspector's lane follows it. */
export function selectInstance(key: string, timeline?: TakeTimeline): void {
  const store = takeScreen();
  store.selected.value = { kind: "instance", key };
  const i = timeline ? findInstance(timeline, key) : null;
  if (i) store.focusPath.value = i.path;
}

/** Open the asset behind the instance `key` on its screen. */
export function openInstance(timeline: TakeTimeline, key: string): void {
  const i = findInstance(timeline, key);
  if (i) openSource(i.path);
}
