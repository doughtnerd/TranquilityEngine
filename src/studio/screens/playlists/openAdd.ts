// The Playlist panel's Add dialog over the open playlist (ADR 0343, 0360 §9, 0562): what it lists (the project's samples,
// playlists and generators, `addDialogModel.ts`), its title, and what picking adds as one labelled undo step. A Clip
// plays one picked sample, or a picked generator as its source. Each read tracks the signals it reads.
import { isGeneratorPath } from "../../../engine/audio/generators/format";
import { audioProject } from "../../shell/audioProject";
import { addItems, addLabel, clipPickLabel, entriesFor, type AddItem } from "./addDialogModel";
import { addGeneratorToOpen, loadGenerator } from "./generator/generatorScreen";
import { addEntries } from "./playlistEdits";
import { editContext, editOpen, loadPlaylist, openBody, openName, target } from "./playlistsScreen";

/** What the Add dialog lists for the open playlist (none with nothing open). */
export function openAddItems(): AddItem[] {
  const t = target.value, b = openBody.value;
  if (!t || !b) return [];
  return addItems(audioProject.value?.files ?? [], t.file, b.type, loadPlaylist, loadGenerator);
}

/** The Add dialog's title: "Choose sample…" / "Replace sample…" for a Clip, else "Add to <name>". */
export function openAddTitle(): string {
  const b = openBody.value;
  return b?.type === "clip" ? `${clipPickLabel(b)}…` : `Add to ${openName.value}`;
}

/** Add the picked `paths` to the open playlist (playlists linked or copied by `mode`): one undo step; false if refused. */
export function addPicked(paths: readonly string[], mode: "link" | "copy"): boolean {
  const b = openBody.peek();
  if (!b) return false;
  // ADR 0360: a Clip plays a picked generator as its source.
  if (b.type === "clip" && paths[0] && isGeneratorPath(paths[0])) return addGeneratorToOpen(paths[0], b.entries.length ? "Replace with generator" : "Choose generator");
  const entries = entriesFor(paths, openAddItems(), mode, loadPlaylist);
  return editOpen(b.type === "clip" ? clipPickLabel(b) : addLabel(entries.length), (x) => addEntries(x, entries, editContext.peek()));
}
