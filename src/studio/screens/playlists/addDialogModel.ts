// The Add dialog's list (the prototype's Add dialog, PL:1365–1402): the project's samples and playlists, searched and
// filtered (All / Samples / Playlists / Sequences, with counts), several picked at once. A playlist that would make the
// open one contain itself is listed but can't be picked, with why ("Not allowed: it would contain itself", "X already
// contains Y"). A Clip takes one sample ("Choose sample…" / "Replace sample…"). What it adds: a sample as an entry
// (wrapped in an embedded Clip), a playlist as a link ("Link existing", the default) or as an embedded copy ("Copy"),
// and, when the caller reads generators (ADR 0360 §9), a generator as a source like a sample (wrapped in a Clip). The
// same rule picks the playlists a Switch's transition clip may link (`linkablePlaylists`). Pure.
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { wouldContain } from "../../../engine/audio/playlist/references";
import type { Entry, PlaylistBody } from "../../../engine/audio/playlist/types";
import { defaultEntryUse, emptyPlaylistBody } from "../../../engine/audio/playlist/format";
import { isGeneratorPath } from "../../../engine/audio/generators/format";
import type { GeneratorBody, GeneratorKind } from "../../../engine/audio/generators/types";
import { generatorEntry, generatorName } from "./generator/generatorEntries";
import { playlistBadge, sampleBadge, type BadgeCode } from "../../components/typeBadgeModel";
import { isSamplePath } from "../../../engine/audio/audioFiles";
import { playlistTitle, sampleTitle } from "./playlistPaths";
import { matchesSearch, searchWords } from "../../../editor/searchText";
import { folderOf } from "../../../editor/projectPath";

export type AddFilter = "all" | "samples" | "playlists" | "sequences" | "generators";

export interface AddItem {
  readonly path: string;
  readonly kind: "sample" | "playlist" | "sequence" | "generator";
  readonly name: string;
  readonly folder: string;
  readonly badge: BadgeCode;
  /** ADR 0360: a generator's kind (null when it can't be read); absent for samples and playlists. */
  readonly generatorKind?: GeneratorKind | null;
  /** Why it can't be added here, or null. */
  readonly disabled: string | null;
}


/** Why playlist `path` can't be linked from (or copied into) the playlist file `target`: it would contain itself; null when it can. */
function whyNotLink(target: string, path: string, load: (path: string) => PlaylistBody | null): string | null {
  if (path === target) return "Not allowed: it would contain itself";
  if (wouldContain(target, path, load)) return `${playlistTitle(path)} already contains ${playlistTitle(target)}`;
  return null;
}

/**
 * The playlist files of `files` a link inside the playlist file `target` may name (a Switch's transition clips): not
 * `target` itself, nor one that already contains it (that link would play nothing, the runtime refusing the cycle).
 */
export const linkablePlaylists = (files: readonly string[], target: string, load: (path: string) => PlaylistBody | null): string[] =>
  files.filter((f) => isPlaylistPath(f) && whyNotLink(target, f, load) === null);

/** Every sample and playlist of the project as items for adding to the playlist file `target` (of type `targetType`). */
export function addItems(files: readonly string[], target: string, targetType: PlaylistBody["type"], load: (path: string) => PlaylistBody | null, loadGenerator?: (path: string) => GeneratorBody | null): AddItem[] {
  const out: AddItem[] = [];
  for (const path of files) {
    if (loadGenerator && isGeneratorPath(path)) {
      // ADR 0360: a generator is a source like a sample (a Clip plays it; elsewhere it is wrapped in a Clip).
      out.push({ path, kind: "generator", name: generatorName(path), folder: folderOf(path), badge: "CLP", generatorKind: loadGenerator(path)?.kind ?? null, disabled: null });
    } else if (isSamplePath(path)) {
      out.push({ path, kind: "sample", name: sampleTitle(path), folder: folderOf(path), badge: sampleBadge().code, disabled: null });
    } else if (isPlaylistPath(path)) {
      const b = load(path);
      const kind = b?.type === "sequence" ? "sequence" : "playlist";
      const disabled = targetType === "clip" ? "A Clip plays a sample" : path !== target && !b ? "Can't be read" : whyNotLink(target, path, load);
      out.push({ path, kind, name: playlistTitle(path), folder: folderOf(path), badge: b ? playlistBadge(b.type, b.blend?.axes.length === 2 ? 2 : 1).code : "QUE", disabled });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const matches = (item: AddItem, filter: AddFilter): boolean =>
  filter === "all" || (filter === "samples" && item.kind === "sample") || (filter === "playlists" && item.kind === "playlist") || (filter === "sequences" && item.kind === "sequence") || (filter === "generators" && item.kind === "generator");

/** The items a query and filter show (words matched against name and folder). */
export function filterItems(items: readonly AddItem[], query: string, filter: AddFilter): AddItem[] {
  const words = searchWords(query);
  return items.filter((i) => matches(i, filter) && matchesSearch(words, i.path));
}

/** How many items each filter shows for the query. */
export function filterCounts(items: readonly AddItem[], query: string): Record<AddFilter, number> {
  const shown = filterItems(items, query, "all");
  return {
    all: shown.length,
    samples: shown.filter((i) => i.kind === "sample").length,
    playlists: shown.filter((i) => i.kind === "playlist").length,
    sequences: shown.filter((i) => i.kind === "sequence").length,
    generators: shown.filter((i) => i.kind === "generator").length,
  };
}

/** The picked set after clicking `path` (`toggle`: Ctrl/⌘ or a checkbox; a Clip picks one). Disabled items are never picked. */
export function togglePick(picked: readonly string[], item: AddItem, toggle: boolean, single: boolean): string[] {
  if (item.disabled) return [...picked];
  if (single || !toggle) return picked.length === 1 && picked[0] === item.path && toggle ? [] : [item.path];
  return picked.includes(item.path) ? picked.filter((p) => p !== item.path) : [...picked, item.path];
}

/** The picked set after a Shift-click: every enabled item of `shown` from `from` to `to` (either order) is added. */
export function pickRange(picked: readonly string[], shown: readonly AddItem[], from: number, to: number): string[] {
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  const out = [...picked];
  for (const i of shown.slice(Math.max(0, lo), hi + 1)) if (!i.disabled && !out.includes(i.path)) out.push(i.path);
  return out;
}

/** The entries picking `paths` adds: samples as samples (the edit wraps them), playlists linked or copied (`load` gives the copy's body). */
export function entriesFor(paths: readonly string[], items: readonly AddItem[], mode: "link" | "copy", load: (path: string) => PlaylistBody | null): Entry[] {
  const out: Entry[] = [];
  for (const path of paths) {
    const item = items.find((i) => i.path === path);
    if (!item || item.disabled) continue;
    if (item.kind === "sample") out.push({ kind: "sample", sample: path, trim: null, loop: "inherit", ...defaultEntryUse() });
    else if (item.kind === "generator") out.push({ kind: "embedded", embedded: { ...emptyPlaylistBody("clip"), entries: [generatorEntry(path)] }, ...defaultEntryUse() });
    else if (mode === "link") out.push({ kind: "linked", playlist: path, ...defaultEntryUse() });
    else {
      const b = load(path);
      if (!b) continue;
      const { format: _f, ...body } = b as PlaylistBody & { format?: string };
      out.push({ kind: "embedded", embedded: structuredClone(body), ...defaultEntryUse() });
    }
  }
  return out;
}

/** A Clip's pick, by whether it plays a sample already: "Replace sample" / "Choose sample" (its button and dialog add "…"). */
export const clipPickLabel = (b: Pick<PlaylistBody, "entries">): string => (b.entries.length ? "Replace sample" : "Choose sample");

/** The undo label for adding `n` entries. */
export const addLabel = (n: number): string => (n === 1 ? "Add entry" : `Add ${n} entries`);
