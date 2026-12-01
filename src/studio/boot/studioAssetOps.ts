// Moving, renaming and deleting assets in the Studio (ADR 0341, "One app owns each file; both watch"; ADR 0554: every
// Studio screen goes through here). A move or a delete changes what scenes, prefabs and project.json name, files the
// editor owns, so who rewrites them depends on whether the editor has the project open (its lock,
// `.myco/locks/editor.json`):
//
// - **No editor holds it:** the Studio rewrites every reference itself, through the engine's asset machinery
//   (`moveAssets`: files on disk, open documents and their histories, references in scenes, prefabs, project.json and
//   other JSON files; `deleteAssets`: asks first, then takes references out of scenes, prefabs and project.json).
// - **The editor holds it:** the moves are written to `.myco/locks/pending-moves.json` first (`recordPendingMoves`, so a
//   watcher that sees the files move finds them waiting), then the files move and the Studio rewrites references only
//   in the files it owns (asset JSON other than scenes, prefabs and project.json, its open documents through their whole
//   history, ADR 0302). The editor applies the pending moves to its documents, scenes and prefabs and deletes the file.
//   A stale editor lock (an editor that crashed) only delays those rewrites to the editor's next open (decision log D6).
//   A delete removes the files and leaves the editor's files as they are: scenes and prefabs that name a deleted file
//   keep the reference (the editor shows it missing; bringing the file back, as a Studio Undo does, mends it).
import { fileName } from "../../editor/projectPath";
import { assetDocumentsDeleted, assetDocumentsMoved } from "../../editor/assetDocuments";
import { deleteAssets, filesIn, whyNotDeletable } from "../../editor/assetDelete";
import { entryPath, folderEntry, isFolderEntry } from "../../editor/assetEntry";
import { moveAssets, whyNotMovable, whyNotValidName } from "../../editor/assetOps";
import { assetUsers, movedPath, removeReferences } from "../../editor/assetReferences";
import { confirmInEditor } from "../../editor/confirm";
import { askBeforeDeletingAssets } from "../../editor/preferences";
import { withMovedAssets } from "../../editor/assetRefValues";
import { errorStatus } from "../../editor/messages";
import { editProjectFiles } from "../../editor/projectFileEdits";
import { otherAppHolds, PENDING_MOVES_FILE, recordPendingMoves } from "../../editor/projectLocks";
import { isWithin, joinPath, type EditorProject } from "../../editor/projects";
import { currentProject, docVersion, status } from "../../editor/state";
import { taken } from "../../editor/freePath";

/** A move: a project path (a file or a folder) and its new path. */
export type AssetMove = readonly [from: string, to: string];

/**
 * Rename or move files and folders from the Studio. Checks them all first; resolves to true once they moved (the
 * status bar says what happened, or why not).
 */
export async function moveStudioAssets(moves: readonly AssetMove[], verb = "Moved"): Promise<boolean> {
  const project = currentProject.peek();
  moves = moves.filter(([from, to]) => from !== to);
  if (!project || moves.length === 0) return false;
  // Two items bound for one path (`a/x.ogg` and `b/x.ogg` dropped into one folder): the second would replace the first
  // on disk (a rename overwrites), so nothing moves.
  const clash = moves.find(([, to], i) => moves.findIndex(([, other]) => other === to) !== i);
  if (clash) {
    status.value = { kind: "info", text: `Can't move: two items would be ${clash[1]}.` };
    return false;
  }
  if (!(await editorHolds(project))) return moveAssets(moves, verb);
  return moveLeavingEditor(project, moves, verb);
}

/** Whether the scene editor has `project` open (its lock), so scenes, prefabs and project.json are its to rewrite. */
async function editorHolds(project: EditorProject): Promise<boolean> {
  const fs = project.fileSystem, root = project.root;
  if (!fs || !root) return false;
  return (await otherAppHolds(fs, root, "studio").catch(() => null)) !== null;
}

/** The editor holds the project: leave it the moves, move the files, rewrite only the Studio's own files. */
async function moveLeavingEditor(project: EditorProject, moves: readonly AssetMove[], verb: string): Promise<boolean> {
  const fail = (text: string) => ((status.value = { kind: "info", text }), false);
  const refused = whyNotMovable(project, moves.map(([from]) => (project.folders.includes(from) ? folderEntry(from) : from)));
  if (refused) return fail(`Can't move: ${refused}.`);
  for (const [from, to] of moves) {
    if (isWithin(to, from)) return fail(`Can't move ${fileName(from)} into itself.`);
    if (taken(project, to)) return fail(`Can't move ${fileName(from)}: ${to} already exists.`);
  }
  const fs = project.fileSystem!, root = project.root!;
  const pendingPath = joinPath(root, PENDING_MOVES_FILE);
  // What was already waiting for the editor, to put back if a move fails partway.
  const waiting = await fs.readText(pendingPath).catch(() => null);
  try {
    await recordPendingMoves(fs, root, moves.map(([from, to]) => ({ from, to })));
  } catch (err) {
    status.value = errorStatus("Couldn't leave the moves for the editor, so nothing moved", err);
    return false;
  }
  const done: [string, string][] = [];
  try {
    for (const [from, to] of moves) {
      await project.move(from, to);
      done.push([from, to]);
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't move ${fileName(moves[done.length]![0])}`, err);
    // The editor must not apply moves that never happened: leave it what was waiting plus the moves made.
    try {
      await (waiting === null ? fs.remove(pendingPath) : fs.writeText(pendingPath, waiting));
      await recordPendingMoves(fs, root, done.map(([from, to]) => ({ from, to })));
    } catch (undoErr) {
      console.warn("[studio] couldn't take the failed moves out of the editor's pending moves:", undoErr);
    }
  }
  if (done.length === 0) return false;
  const histories = assetDocumentsMoved(done);
  const updated = await rewriteOwnReferences(project, done);
  docVersion.value++;
  await histories;
  if (done.length < moves.length) return false;
  const label = done.length === 1 ? `${done[0]![0]} to ${done[0]![1]}` : `${done.length} items`;
  status.value = {
    kind: "info",
    text: `${verb} ${label}.${updated.length > 0 ? ` Updated references in ${updated.join(", ")}.` : ""} The editor has the project open and updates its scenes and prefabs.`,
  };
  return true;
}

/** References to the moved paths in the Studio's own files: asset JSON other than scenes, prefabs and project.json. */
function rewriteOwnReferences(project: EditorProject, moves: readonly AssetMove[]): Promise<string[]> {
  const rename = movedPath(moves);
  const froms = moves.map(([from]) => from);
  return editProjectFiles(
    project,
    {
      mentioned: (text) => froms.some((f) => text.includes(f)),
      scene: () => null, // the editor's (pending moves)
      settings: () => null, // project.json: the editor's
      json: (value) => {
        const result = withMovedAssets(value, rename);
        return result.changed ? result.value : null;
      },
    },
    `Update references to ${moves.length === 1 ? fileName(moves[0]![1]) : `${moves.length} moved files`}`,
  );
}

/** Rename the file or folder `entry` (a project path, or a folder entry ending in "/") to `name` in the same folder. */
export async function renameStudioAsset(entry: string, name: string): Promise<boolean> {
  const path = entryPath(entry);
  if (name === fileName(path)) return false;
  const reason = whyNotValidName(name);
  if (reason) {
    status.value = { kind: "info", text: `Can't rename ${fileName(path)}: ${reason}.` };
    return false;
  }
  const slash = path.lastIndexOf("/");
  return moveStudioAssets([[path, `${slash < 0 ? "" : `${path.slice(0, slash)}/`}${name}`]], "Renamed");
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Move files and folders (project paths, or folder entries ending in "/") into `folder` ("" the top level); one inside
 * another that moves goes with it, and one already there stays. Resolves to the moves made (none when nothing moved).
 */
export async function moveStudioAssetsTo(entries: readonly string[], folder: string): Promise<AssetMove[]> {
  const paths = entries.map(entryPath);
  const top = paths.filter((p) => !paths.some((q) => q !== p && isWithin(p, q)));
  const moves = top.filter((p) => folderOf(p) !== folder).map((p): AssetMove => [p, folder ? `${folder}/${fileName(p)}` : fileName(p)]);
  return moves.length > 0 && (await moveStudioAssets(moves)) ? moves : [];
}

/**
 * Delete files and folders (folder entries end in "/") from the Studio, asking first as the editor's delete does. With
 * no editor holding the project, references in scenes, prefabs and project.json are taken out (`deleteAssets`); with
 * the editor holding it, those files are the editor's and keep naming what was deleted. Resolves to whether they were
 * deleted.
 */
export async function deleteStudioAssets(entries: readonly string[]): Promise<boolean> {
  const project = currentProject.peek();
  if (!project || entries.length === 0) return false;
  if (!(await editorHolds(project))) return deleteAssets(entries);
  return deleteLeavingEditor(project, entries);
}

/** The editor holds the project: delete the files, rewrite nothing it owns. */
async function deleteLeavingEditor(project: EditorProject, entries: readonly string[]): Promise<boolean> {
  const name = entries.length === 1 ? fileName(entryPath(entries[0]!)) : `${entries.length} items`;
  const refused = whyNotDeletable(project, entries);
  if (refused) return ((status.value = { kind: "info", text: `Can't delete ${name}: ${refused}.` }), false);
  const folders = entries.filter(isFolderEntry).map(entryPath);
  const loose = entries.filter((e) => !isFolderEntry(e) && !folders.some((f) => isWithin(e, f)));
  const deleting = new Set([...loose, ...folders.flatMap((f) => filesIn(project, f))]);
  const users = (await assetUsers(project, [...deleting])).filter((u) => !deleting.has(u));
  const keep = users.length === 1 ? `${users[0]} keeps its reference` : `${users.length} files keep their references`;
  if (askBeforeDeletingAssets.peek()) {
    const answer = await confirmInEditor({
      title: `Delete ${name}?`,
      message:
        users.length > 0
          ? `It's deleted from disk, which can't be undone. The editor has the project open, so ${keep} to it (the editor shows it missing).`
          : "It's deleted from disk, which can't be undone. Nothing in the project uses it.",
      items: users,
      confirmLabel: "Delete",
      optionLabel: "Don't ask again",
    });
    if (!answer.ok) return false;
    if (answer.option) askBeforeDeletingAssets.value = false;
  }
  // Things may have changed while the question was open.
  if (currentProject.peek() !== project || whyNotDeletable(project, entries)) return false;
  const gone: string[] = [];
  try {
    for (const folder of folders) {
      await project.deleteFolder(folder);
      gone.push(folder);
    }
    for (const path of loose) {
      await project.deleteFile(path);
      gone.push(path);
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't delete ${name}`, err);
  }
  const histories = assetDocumentsDeleted(gone); // open asset documents are dropped with their undo
  docVersion.value++;
  await histories;
  if (gone.length < folders.length + loose.length) return false;
  const label = entries.length === 1 ? entryPath(entries[0]!) : `${entries.length} items`;
  status.value = { kind: "info", text: `Deleted ${label}.${users.length > 0 ? ` The editor has the project open, so ${keep} to it.` : ""}` };
  return true;
}

/**
 * After a Studio screen deleted `path` itself (a delete with its own Undo): take it out of scenes, prefabs and
 * project.json when no editor holds the project (`removeReferences`); with the editor holding it they're the editor's
 * and nothing is rewritten. Resolves to the files cleaned.
 */
export async function removeStudioReferences(project: EditorProject, path: string, label: string): Promise<string[]> {
  return (await editorHolds(project)) ? [] : removeReferences(project, path, label);
}
