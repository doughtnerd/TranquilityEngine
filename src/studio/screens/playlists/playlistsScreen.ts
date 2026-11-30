// The Playlists screen's state over the real page (ADR 0343, 0341, 0349, 0517): which playlist is open (its path,
// mirrored in the route: the file as `asset`, the embedded entry's indices as `select`), the selected entry, the test
// parameter values, the parameters and lints of the open playlist, and who links whom. Edits go to the open file's asset
// document as one labelled undo step each (`applyEdit`; drags coalesce). File actions are `playlistFiles.ts`, the
// audition and its voice log `playlistAudition.ts`; the rules are the pure models beside this file.
import { audioProject } from "../../shell/audioProject";
import { computed, effect, signal } from "@preact/signals";
import { currentAudioProject } from "../../../editor/audioProjectFile";
import { openAssetDocument, readAsset, type AssetDocument } from "../../../editor/assetDocuments";
import { docVersion } from "../../../editor/state";
import type { ParameterDef } from "../../../engine/audio/parameters";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { lintPlaylist, type PlaylistLint } from "../../../engine/audio/playlist/lint";
import type { ChangeHow, PlaylistAsset, PlaylistBody } from "../../../engine/audio/playlist/types";
import { applyEdit } from "../../../editor/sdk/editResult";
import { type EditResult } from "../../../editor/editResult";
import { openRoute } from "../../shell/studioServices";
import { newPlaylistParameter } from "./newParameter";
import type { EditContext } from "./playlistEdits";
import { bodyAt, breadcrumb, canonical, editAt, filePath, indicesToSelect, pathTarget, selectToIndices, whereOf, type Crumb, type PlaylistPath } from "./playlistPaths";
import { linkedByIndex } from "./playlistTree";
import type { LogRow, TriggerMark, voicesNow } from "./voiceLog";
import { busPath } from "../mixer/busTree";
import { projectSampleTempo } from "./sequence/sequenceSources";

// --- state -----------------------------------------------------------------------------------------------------------

/** The open playlist's path (null: none open). */
export const openPath = signal<PlaylistPath | null>(null);
/** The selected entry of the open playlist. */
export const selectedEntry = signal<number | null>(null);
/** Test values of game parameters by name (labelled ones as the label's index); never saved. */
export const testValues = signal<Readonly<Record<string, number>>>({});
/** The audition's voice log, the voices playing now, and the scrub cursor over the log. */
export const voiceLog = signal<readonly LogRow[]>([]);
export const playingNow = signal<ReturnType<typeof voicesNow>>([]);
export const logCursor = signal<number | null>(null);
/** Where the latest trigger began, so the player bar's strip shows that trigger's voices (null: none yet). */
export const triggerMark = signal<TriggerMark | null>(null);
/** The audio clock at the last poll (the log's "now"). */
export const audioNow = signal(0);
/** The Add dialog is open. */
export const adding = signal(false);
/** The open playlist's name is being edited (a new playlist opens so, W2.5). */
export const renamingOpen = signal(false);
/**
 * The last Switch label change heard while auditioning (W8.5): the playlist, from and to, the rule that applied (its
 * index, -1 for When it changes) and how it changes. Cleared by a new trigger or another playlist.
 */
export const lastChange = signal<{ readonly playlist: string; readonly from: string; readonly to: string; readonly rule: number; readonly change: ChangeHow } | null>(null);
/**
 * Pause (W14.2, ADR 0362 §1): the audition's playbacks pause (`AudioPlaylistHandle.pause`: voices, timers, picks and the
 * sequence clock hold) and Plays now, Voices and the voice log's cursor freeze at that moment; Resume continues the
 * playbacks from where they held and the views follow them live again.
 */
export const frozen = signal<{ readonly log: readonly LogRow[]; readonly now: ReturnType<typeof voicesNow>; readonly time: number } | null>(null);

const project = () => audioProject.value;

/** A playlist file's current value (an open document's, edits included), or null when it isn't a readable playlist. Tracks. */
export function loadPlaylist(path: string): PlaylistAsset | null {
  const p = project();
  void docVersion.value;
  if (!p || !isPlaylistPath(path) || !p.files.includes(path)) return null;
  try {
    return readAsset<PlaylistAsset>(p, path, "playlist").value;
  } catch {
    return null;
  }
}

/** The document of a playlist file. */
export function docFor(path: string): AssetDocument<PlaylistAsset> | null {
  const p = audioProject.peek();
  return p ? openAssetDocument<PlaylistAsset>(p, path, "playlist") : null;
}

export const target = computed(() => (openPath.value ? pathTarget(openPath.value) : null));
export const openFile = computed(() => (target.value ? loadPlaylist(target.value.file) : null));
export const openBody = computed<PlaylistBody | null>(() => (openFile.value && target.value ? bodyAt(openFile.value, target.value.indices) : null));
export const openDoc = computed(() => (target.value && openFile.value ? docFor(target.value.file) : null));

/** The project's mix (`audio.json`): its buses and global parameters. */
export const mix = computed(() => {
  const p = project();
  void docVersion.value;
  return p ? currentAudioProject(p) : null;
});
export const busNames = computed(() => (mix.value?.buses ?? []).map((b) => b.name));
/** Each bus's routing path ("SFX › Vehicles"), as the Output select names it (J8.2: a flat list of names). */
export const busPaths = computed<ReadonlyMap<string, string>>(() => {
  const m = mix.value;
  return new Map((m?.buses ?? []).map((b) => [b.name, busPath(m!, b.name)]));
});
export const globalParameters = computed<readonly ParameterDef[]>(() => mix.value?.parameters ?? []);
/** The open playlist's local parameters: its file's, then the open body's own (an embedded one may have some). */
export const localParameters = computed<readonly ParameterDef[]>(() => {
  const own = openBody.value?.parameters ?? [];
  const file = openFile.value?.parameters ?? [];
  return [...file, ...own.filter((p) => !file.some((f) => f.name === p.name))];
});
/** Every parameter the open playlist can use: local ones over global ones of the same name. */
export const allParameters = computed<readonly ParameterDef[]>(() => [...localParameters.value, ...globalParameters.value.filter((g) => !localParameters.value.some((l) => l.name === g.name))]);
export const editContext = computed<EditContext>(() => ({ parameters: allParameters.value, newParameter: newPlaylistParameter }));

/** Lints of the open file that sit in the open body. */
export const openLints = computed<readonly PlaylistLint[]>(() => {
  const file = openFile.value;
  const t = target.value;
  if (!file || !t) return [];
  const prefix = whereOf(t.indices);
  const all = lintPlaylist(file, { playlist: (p) => loadPlaylist(p), sampleTempo: projectSampleTempo, globalParameters: () => (mix.value ? mix.value.parameters : undefined) });
  return all.filter((l) => (prefix ? l.where === prefix || l.where.startsWith(`${prefix}.`) : !l.where.startsWith("entries[") || !l.where.includes(".embedded")));
});

// --- opening ---------------------------------------------------------------------------------------------------------

/** Open a playlist at `path` (the route follows, so a reload opens it again). */
export function openPlaylist(path: PlaylistPath): void {
  openPath.value = path;
  selectedEntry.value = null;
  renamingOpen.value = false;
  lastChange.value = null;
  const t = pathTarget(path);
  openRoute({ screen: "playlists", asset: t.file, select: indicesToSelect(t.indices) });
}

/** Follow the route: a file (and indices) it names that differ from the open path open fresh. Returns the stop. */
export function followRoute(route: { readonly value: { asset?: string; select?: string } }): () => void {
  return effect(() => {
    const r = route.value;
    if (!r.asset || !isPlaylistPath(r.asset)) return;
    const indices = selectToIndices(r.select);
    const t = openPath.peek() ? pathTarget(openPath.peek()!) : null;
    if (t && t.file === r.asset && t.indices.join(".") === indices.join(".")) return;
    openPath.value = [...filePath(r.asset), ...indices.map((entry) => ({ entry }))];
    selectedEntry.value = null;
  });
}

// --- edits -----------------------------------------------------------------------------------------------------------

/** Apply an edit of the open body as one undo step labelled `label` (a drag coalesces until `drag` is false). */
export function editOpen(label: string, edit: (b: PlaylistBody) => EditResult<PlaylistBody>, drag = false): boolean {
  const t = target.peek();
  if (!t) return false;
  return editFile(t.file, label, (root) => editAt(root, t.indices, edit), drag);
}

/** Apply an edit of a whole playlist file as one undo step of its document. */
export function editFile(file: string, label: string, edit: (root: PlaylistAsset) => EditResult<PlaylistAsset>, drag = false): boolean {
  const doc = docFor(file);
  if (!doc) return false;
  const root = doc.value.peek();
  return applyEdit(edit(root), label, (next) => doc.edit(canonical(next), drag ? { label, coalesce: true } : { label }), root);
}

/** The open path's breadcrumb (empty with none open), and the open playlist's name (its last crumb). */
export const openCrumbs = computed<readonly Crumb[]>(() => (openPath.value ? breadcrumb(openPath.value, loadPlaylist) : []));
export const openName = computed(() => openCrumbs.value[openCrumbs.value.length - 1]?.name ?? "");

/** Who links each playlist file. */
export const linkedBy = computed(() => {
  const p = project();
  return p ? linkedByIndex(p.files, (f) => loadPlaylist(f)) : new Map<string, string[]>();
});

/** The playlist files that link the open playlist (none for an embedded one, which nothing links). */
export const openLinkedIn = computed<readonly string[]>(() => {
  const t = target.value;
  return t && t.indices.length === 0 ? (linkedBy.value.get(t.file) ?? []) : [];
});
