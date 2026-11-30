// The Samples panel's actions (ADR 0342, 0362, 0552, 0554): moving and renaming samples and folders (the Studio's asset
// operations, then the samples' source versions and folder colours with them, and the open sample followed to its new
// path), deleting a sample to the project's trash with Undo, deleting a folder by moving what's in it up, copying and
// duplicating, and a row's meta line. `SamplesPanel.tsx` renders the tree and calls these.
import { applyEdit } from "../../../editor/sdk/editResult";
import { moveStudioAssets, renameStudioAsset } from "../../boot/studioAssetOps";
import { movedPath } from "../../../editor/assetReferences";
import { confirmInEditor } from "../../../editor/confirm";
import type { EditorProject } from "../../../editor/projects";
import { currentProject, docVersion, status } from "../../../editor/state";
import { isDerivedSamplePath, parseDerivedSample, sampleEditsFromSidecar } from "../../../engine/audio/sample/format";
import { parseImportSettings, sidecarPath } from "../../../engine/scene/importSettings";
import { signal } from "@preact/signals";
import { toasts } from "../../shell/studioServices";
import { openMixDocument } from "../mixer/mixerDocument";
import { moveFolderColours, setFolderColour } from "./folderColours";
import { folderCrumbs } from "../../folderCrumbs";
import { fileChip, folderOf, metaLine, moveUpPlan, nameOf, usesOf } from "./sampleLibrary";
import { restoreSample, trashSample } from "./sampleTrash";
import { lengthOf, sampleSession } from "./sampleSession";
import { moveSourceVersions } from "./sampleVersions";
import { deriveSample, freeSamplePath, stemOf, writeDerived } from "./sampleWrites";
import { openSample, openSamplePath } from "./samplesState";

type Move = readonly [from: string, to: string];

/** The sample copied with Ctrl+C or the menu's Copy (Paste here makes a duplicate of it). */
export const copiedSample = signal<string | null>(null);

/** After `moves` succeeded: the moved samples' source versions and folders' colours follow, and so does the open sample. */
async function followMoves(project: EditorProject | null, moves: readonly Move[], open: string | null): Promise<void> {
  if (project) await moveSourceVersions(project, moves);
  followFolderColours(moves);
  const now = open ? movedPath(moves)(open) : null;
  if (now) openSample(now);
}

/** The Studio's asset moves (the editor's lock decides who rewrites references, ADR 0341), then what follows them (`followMoves`); a folder moved with the open sample in it keeps it open. */
export async function moveSamples(moves: readonly Move[], verb?: string): Promise<boolean> {
  const open = openSamplePath.peek(); // read first: once the files move, the old path is no longer a sample
  const ok = await moveStudioAssets(moves, verb);
  if (ok) await followMoves(currentProject.peek(), moves, open);
  return ok;
}

/** The Studio's rename of `entry` (a file, or a folder entry) to `name`; `from` → `to` are the project paths it changes. */
export async function renameSample(entry: string, name: string, from: string, to: string): Promise<boolean> {
  const open = openSamplePath.peek();
  const ok = await renameStudioAsset(entry, name);
  if (ok) await followMoves(currentProject.peek(), [[from, to]], open);
  return ok;
}

/** Move `paths` (samples or folders) into `folder` ("" the top level). */
export function moveInto(paths: readonly string[], folder: string): Promise<boolean> {
  return moveSamples(paths.map((p) => [p, folder ? `${folder}/${nameOf(p)}` : nameOf(p)] as const));
}

/** ADR 0362 item 4: a renamed or moved folder keeps its colour (and its subfolders theirs) in the project's settings. */
function followFolderColours(moves: readonly Move[]): void {
  const doc = openMixDocument(currentProject.peek());
  if (!doc || doc.readOnly) return;
  const before = doc.value.peek();
  const next = moves.reduce((p, [from, to]) => moveFolderColours(p, from, to), before);
  if (next !== before) doc.edit(next, { label: "Folder colour" });
}

/** ADR 0362 item 4: set or clear a folder's colour, one step of `audio.json`'s history. */
export function editFolderColour(folder: string, colour: string | null): void {
  const doc = openMixDocument(currentProject.peek());
  if (!doc) return;
  const before = doc.value.peek();
  applyEdit(setFolderColour(before, folder, colour), colour === null ? "Clear folder colour" : "Folder colour", (next, label) => doc.edit(next, { label }), before);
}

/** Owner decision 2: no question first; the file goes to the project's trash and the toast's Undo brings it back. */
export async function deleteSample(project: EditorProject, path: string): Promise<void> {
  const open = openSamplePath.peek() === path;
  const uses = usesOf(path, project.files, (p) => project.assets.get(p));
  const r = await trashSample(project, path).catch((err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }));
  if ("refused" in r) {
    status.value = { kind: "info", text: `Can't delete ${nameOf(path)}: ${r.refused}.` };
    return;
  }
  if (open) openSample(null);
  toasts.show({
    text: `Deleted ${nameOf(path)}${uses.length ? ` · ${uses.length} use${uses.length === 1 ? "" : "s"} left without audio until it's back` : ""}`,
    undo: () =>
      void restoreSample(project, r.trashed).then((back) => {
        if ("refused" in back) status.value = { kind: "info", text: `Can't bring ${nameOf(path)} back: ${back.refused}.` };
        else if (open) openSample(path);
      }),
  });
}

/** Delete a folder after asking, moving what's in it up a level first. */
export async function deleteFolder(project: EditorProject, folder: string): Promise<void> {
  const plan = moveUpPlan(folder, project.files, project.folders);
  const up = folderOf(folder) || project.name;
  const ok = await confirmInEditor({
    title: `Delete folder ${nameOf(folder)}?`,
    message: plan.length ? `Its ${plan.length} item${plan.length === 1 ? "" : "s"} move up to ${up}; nothing is removed from the project.` : "It's empty.",
    confirmLabel: "Delete folder",
  });
  if (!ok.ok) return;
  if (plan.length && !(await moveSamples(plan, "Moved"))) return;
  try {
    await project.deleteFolder(folder);
    docVersion.value++;
    toasts.show({ text: `Deleted folder ${nameOf(folder)}` });
  } catch (err) {
    status.value = { kind: "error", text: `Couldn't delete ${folder}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** A duplicate of `path` in `folder`: a new sample with the same edits; no audio is copied (Paste here, Duplicate). */
export async function duplicateInto(project: EditorProject, path: string, folder: string): Promise<void> {
  const session = sampleSession(project, path);
  const to = freeSamplePath(project, folder, `${stemOf(path)}_copy`);
  try {
    await writeDerived(project, to, deriveSample("duplicate", path, session.source.peek(), session.edits.peek()));
    toasts.show({ text: `Duplicated ${nameOf(path)} as ${nameOf(to)}${folder !== folderOf(path) ? ` in ${folderCrumbs(folder, "the top level")}` : ""}` });
    openSample(to);
  } catch (err) {
    status.value = { kind: "error", text: `Couldn't duplicate ${nameOf(path)}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Copy a sample (Ctrl+C, the menu's Copy) for Paste here. */
export function copySample(path: string): void {
  copiedSample.value = path;
  toasts.show({ text: `Copied ${nameOf(path)} · Paste here (Ctrl+V) makes a duplicate` });
}

/** A file's sample edits (its sidecar's, when it has any) or a derived sample's asset. */
function editsOf(project: EditorProject, path: string) {
  if (isDerivedSamplePath(path)) return { edits: null, derived: parseDerivedSample(project.assets.get(path), path).sample };
  const meta = sidecarPath(path);
  if (!project.files.includes(meta)) return { edits: null, derived: null };
  try {
    const s = parseImportSettings(project.assets.get(meta), meta).settings;
    return { edits: s.sample || s.loopStart !== null ? sampleEditsFromSidecar(s) : null, derived: null };
  } catch {
    return { edits: null, derived: null };
  }
}

/** A row's meta line (kind, length, edits) and its file chip ("2 cues · loop": what was read from the WAV). */
export function sampleMeta(project: EditorProject, path: string): { line: string; chip: string | null } {
  const { edits, derived } = editsOf(project, path);
  return { line: metaLine(path, edits, derived ? null : lengthOf(project, path), derived), chip: fileChip(edits) };
}
