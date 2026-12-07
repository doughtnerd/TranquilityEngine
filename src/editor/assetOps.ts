// File operations in the Assets panel: renaming, moving (dragging onto a folder, or cut and
// paste), duplicating and copying, and new folders. Renames and moves update what refers to the
// files (assetReferences.ts): scenes, prefabs, project.json and other JSON files are rewritten (the
// open scene as one undo step, kept when it's saved), and instances of a changed prefab in the open
// scene are rebuilt; open asset documents take the change in their whole history (ADR 0302), and the Code
// panel's buffers follow their files and take it in their unsaved text (ADR 0308). Scripts and
// model files (.obj, .mtl, .gltf) aren't edited, so ones that name a moved file are listed. Deleting is
// in assetDelete.ts.
// A file's import settings sidecar (`<file>.meta.json`, ADR 0040) moves, copies and deletes with
// it (projects.ts), and references to its slices (`<file>#<slice>`) are updated like the file's.
import { signal } from "@preact/signals";
import { importCompanionAsset, isImportCompanionPath, type ImportSettings } from "../engine/scene/importSettings";
import { readImportSettings, writeImportSettings } from "./assetImport";
import { flipbookPathRenames, flipbookRenames, withoutRenameMarks } from "./flipbookRenames";
import { fileName, folderOf, pathIn } from "./projectPath";
import { assetDocumentsMoved, holdAssetDocuments } from "./assetDocuments";
import { rewriteReferences } from "./assetReferences";
import { filesIn, openScenePaths, whyNotDeletableAsset, whyNotDeletableFolder } from "./assetDelete";
import { entryPath, folderEntry, isFolderEntry } from "./assetEntry";
import { codeBuffersMoved, whyBuffersCantFollow } from "./code/codeBuffers";
import { errorStatus } from "./messages";
import { changesProjectCode } from "./projectCodeChanges";
import { isWithin, type EditorProject } from "./projects";
import { isScriptPath } from "./scriptLoader";
import { reloadScripts } from "./session";
import { currentProject, docVersion, scriptsVersion, status } from "./state";
import { whyNotEdit } from "./editGate";
import { freePath, taken, takenInAnyCase } from "./freePath";

export { freePath, splitExtension } from "./freePath";

/** Files and folders copied or cut in the Assets panel (selection entries: folders end in "/"). */
export const assetClipboard = signal<{ entries: string[]; cut: boolean } | null>(null);


/** Why `name` can't be a file or folder name, or null if it can. */
export function whyNotValidName(name: string): string | null {
  if (name.trim() === "") return "a name can't be empty";
  if (name !== name.trim()) return "a name can't start or end with a space";
  if (/[\\/:*?"<>|]/.test(name)) return 'a name can\'t contain \\ / : * ? " < > |';
  if (name === "." || name === "..") return `"${name}" isn't a name`;
  return null;
}

/** Why `entry` can't be moved or renamed right now, or null if it can. */
function whyNotMovableEntry(project: EditorProject, entry: string): string | null {
  const openPath = openScenePaths();
  const path = entryPath(entry);
  const reason = isFolderEntry(entry) ? whyNotDeletableFolder(project, path, openPath) : whyNotDeletableAsset(project, path, openPath);
  if (reason) return reason.replace("open another scene first", "open another scene to move it");
  return whyBuffersCantFollow([path]); // unsaved Code panel text naming it must take the new path (ADR 0308)
}

/**
 * Why the file and folder entries can't be moved or renamed right now, or null if they can: the
 * check `moveAssets` makes (every open scene tab, play mode, unsaved Code panel text that can't follow), for the Assets
 * panel's Rename and Cut (ADR 0241). With several entries, the reason names the one refused.
 */
export function whyNotMovable(project: EditorProject, entries: readonly string[]): string | null {
  if (entries.length === 0) return "select something first";
  for (const entry of entries) {
    const reason = whyNotMovableEntry(project, entry);
    if (reason) return entries.length === 1 ? reason : `${fileName(entryPath(entry))}: ${reason}`;
  }
  return null;
}

/** Why moving the scripts in `moves` would put one where scripts aren't read (a hidden, dependency or build folder), or null. */
function whyNotScriptMove(project: EditorProject, moves: readonly (readonly [string, string])[]): string | null {
  for (const [from, to] of moves) {
    for (const script of project.scripts.keys()) {
      if (!isWithin(script, from)) continue;
      if (!isScriptPath(to + script.slice(from.length))) return `${script} is a script, and scripts aren't read from hidden, dependency or build folders`;
    }
  }
  return null;
}

/**
 * Why `moves` can't go where they are bound, or null (ADR 0639): two of them bound for one path (`a/x.ogg` and
 * `b/X.ogg` dropped into one folder: the second rename would fail partway, or replace the first file), a folder bound
 * for a place inside itself, or a path a file or folder has already. Paths are compared in any letter case, as Windows
 * and macOS folders see them (ADR 0465), so a project never comes to hold two names that differ only in case; the one
 * exception is an item changing the case of its own name (`bird.png` to `Bird.png`). The rule `moveAssets` and the
 * Studio's moves (`moveStudioAssets`) share.
 */
export function whyNotMoveTo(project: EditorProject, moves: readonly (readonly [string, string])[]): string | null {
  const fold = (p: string) => p.toLowerCase();
  const clash = moves.find(([, to], i) => moves.findIndex(([, other]) => fold(other) === fold(to)) !== i);
  if (clash) return `two items would be ${clash[1]}`;
  const anyCase = takenInAnyCase([...project.files, ...project.folders, ...project.scripts.keys()]);
  for (const [from, to] of moves) {
    if (isWithin(to, from)) return `${fileName(from)} can't go into itself`;
    if (taken(project, to) || (anyCase(to) && fold(to) !== fold(from))) return `${to} already exists`;
  }
  return null;
}

/**
 * Rename or move files and folders: each pair is a project path and its new path (a folder moves
 * with everything in it). Checks them all first, then moves them on disk and updates references.
 * Resolves, once saved edit histories have moved with their files, to true if they moved.
 */
export async function moveAssets(moves: readonly (readonly [string, string])[], verb = "Moved"): Promise<boolean> {
  const project = currentProject.value;
  moves = moves.filter(([from, to]) => from !== to);
  if (!project || moves.length === 0) return false;
  const fail = (text: string) => {
    status.value = { kind: "info", text };
    return false;
  };
  for (const [from] of moves) {
    const reason = whyNotMovableEntry(project, project.folders.includes(from) ? folderEntry(from) : from);
    if (reason) return fail(`Can't move ${fileName(from)}: ${reason}.`);
  }
  const target = whyNotMoveTo(project, moves);
  if (target) return fail(`Can't move: ${target}.`);
  const scriptProblem = whyNotScriptMove(project, moves);
  if (scriptProblem) return fail(`Can't move: ${scriptProblem}.`);

  // Asked before the move, of the old paths: of each move, so a move that stops partway knows whether what moved was code.
  const codeMoves = moves.map(([from]) => changesProjectCode(project, [from]));
  const movedCode = codeMoves.some(Boolean);
  const done: [string, string][] = [];
  const release = await holdAssetDocuments(moves.map(([from]) => from)); // no document write lands mid-move
  try {
    for (const [from, to] of moves) {
      await project.move(from, to);
      done.push([from, to]);
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't move ${fileName(moves[done.length][0])}`, err);
    const histories = assetDocumentsMoved(done);
    release();
    codeBuffersMoved(done);
    if (done.length > 0) await updateReferences(project, done);
    await histories;
    docVersion.value++;
    // The moves made stay made: scripts among them now load from their new paths.
    scriptsVersion.value++;
    if (codeMoves.slice(0, done.length).some(Boolean)) await reloadScripts();
    return false;
  }
  const histories = assetDocumentsMoved(done); // open asset documents and their undo follow their files
  release();
  await followMoves(project, done, movedCode, verb, histories);
  return true;
}

/**
 * Follow moves another app already made on disk (ADR 0341: the Audio Studio's `pending-moves.json`, applied while
 * this editor holds the project): the project follows them without touching the disk, then they're followed as
 * `moveAssets` follows its own: open asset documents and their histories, Code panel buffers, and references in
 * scenes, prefabs, project.json and other JSON files (the open scene's change one undo step). Resolves to whether
 * anything moved.
 */
export async function followMovedAssets(moves: readonly (readonly [string, string])[], by = "Another app"): Promise<boolean> {
  const project = currentProject.value;
  moves = moves.filter(([from, to]) => from !== to);
  if (!project || moves.length === 0) return false;
  const movedCode = changesProjectCode(project, moves.map(([from]) => from));
  for (const [from, to] of moves) await project.followMove(from, to);
  await followMoves(project, moves, movedCode, `${by} moved`, assetDocumentsMoved(moves));
  return true;
}

/**
 * What follows moves made on disk, once open asset documents and their undo have followed them (`histories`, from
 * `assetDocumentsMoved`): buffers and references follow, then the status bar says what happened.
 */
async function followMoves(project: EditorProject, done: readonly (readonly [string, string])[], movedCode: boolean, verb: string, histories: Promise<void>): Promise<void> {
  codeBuffersMoved(done); // so do Code panel tabs and unsaved text, before references are rewritten in them
  const { updated: cleaned, notRewritten } = await updateReferences(project, done);
  docVersion.value++;
  scriptsVersion.value++;
  if (movedCode) await reloadScripts(); // the project's code loads from the new paths
  const label = done.length === 1 ? `${done[0][0]} to ${done[0][1]}` : `${done.length} items`;
  const parts = [
    cleaned.length > 0 ? ` Updated references in ${cleaned.join(", ")}.` : "",
    notRewritten.length > 0 ? ` Files that name the old path weren't changed (scripts aren't rewritten): ${notRewritten.join(", ")}.` : "",
  ];
  status.value = {
    kind: "info",
    text: `${verb} ${label}.${parts.join("")}`,
    ...(done.length > 1 || cleaned.length > 0
      ? { detail: [...done.map(([f, t]) => `${f} → ${t}`), ...cleaned.map((f) => `updated: ${f}`)].join("\n") }
      : {}),
  };
  await histories;
}

/**
 * Point references at the moved files' new paths (the asset reference module): the open scene's
 * change is one undo step. Returns the files updated and the files no one rewrites (scripts) that still name an old path.
 */
function updateReferences(project: EditorProject, moves: readonly (readonly [string, string])[]): Promise<{ updated: string[]; notRewritten: string[] }> {
  return rewriteReferences(project, moves, `Update references to ${moves.length === 1 ? fileName(moves[0][1]) : `${moves.length} moved files`}`);
}

/**
 * Point references to renamed slices of `image` (ADR 0040) at their new names: each pair is an
 * old and a new slice name (or flipbook sub-asset name, `Flip/<name>`, ADR 0656). Like a file move: scenes, prefabs,
 * project.json and asset files are rewritten, and each open scene tab changes as one undo step. Returns the files updated.
 */
export async function renameSliceReferences(project: EditorProject, image: string, renames: readonly (readonly [string, string])[]): Promise<string[]> {
  const moves = renames.filter(([a, b]) => a !== b).map(([a, b]) => [`${image}#${a}`, `${image}#${b}`] as const);
  if (moves.length === 0) return [];
  const { updated: cleaned } = await updateReferences(project, moves);
  docVersion.value++;
  return cleaned;
}

/**
 * Write an edited draft of `image`'s import settings (the Import Settings card's Apply, the Sprite Editor's) and point
 * references at what it renamed: slices by `sliceRenames` (old and new names) and flipbooks the draft renamed
 * (`image#Flip/<name>`, ADR 0656), as one rewrite of the project's files and open scene tabs. Returns the settings as
 * written (the draft without its rename marks, to keep editing) and the files whose references were updated.
 */
export async function applyImportSettings(project: EditorProject, image: string, draft: ImportSettings, sliceRenames: readonly (readonly [string, string])[] = []): Promise<{ written: ImportSettings; updated: string[] }> {
  const renamed = flipbookPathRenames(flipbookRenames(readImportSettings(project, image).settings.flipbooks, draft.flipbooks));
  const written: ImportSettings = { ...draft, flipbooks: withoutRenameMarks(draft.flipbooks) as ImportSettings["flipbooks"] };
  await writeImportSettings(project, image, written);
  const updated = await renameSliceReferences(project, image, [...sliceRenames, ...renamed]);
  return { written, updated };
}

/** Rename a file or folder (a selection entry) to `name` in the same folder. */
export async function renameAsset(entry: string, name: string): Promise<boolean> {
  const path = entryPath(entry);
  if (name === fileName(path)) return false;
  const reason = whyNotValidName(name);
  if (reason) {
    status.value = { kind: "info", text: `Can't rename ${fileName(path)}: ${reason}.` };
    return false;
  }
  return moveAssets([[path, pathIn(folderOf(path), name)]], "Renamed");
}

/** Move selection entries into `folder` (project-relative, "" = the root). */
export function moveAssetsTo(entries: readonly string[], folder: string): Promise<boolean> {
  // Entries inside another moved folder go with it.
  const paths = entries.map(entryPath);
  const top = paths.filter((p) => !paths.some((q) => q !== p && isWithin(p, q)));
  return moveAssets(top.filter((p) => folderOf(p) !== folder).map((p) => [p, pathIn(folder, fileName(p))] as const));
}

/** Why `folder` can't be a drop target for `entries`, or null if it can. */
export function whyNotMoveTarget(entries: readonly string[], folder: string): string | null {
  for (const entry of entries) {
    const path = entryPath(entry);
    if (isFolderEntry(entry) && isWithin(folder, path)) return `${fileName(path)} can't go inside itself`;
  }
  if (entries.every((e) => folderOf(entryPath(e)) === folder)) return "they're in that folder already";
  return null;
}

/** Create a folder named "New Folder" (or "New Folder 2"…) in `parent`. Returns its path. */
export async function newFolder(parent: string): Promise<string | null> {
  const project = currentProject.value;
  if (!project?.canSave) return null;
  const path = freePath(project, parent, "New Folder");
  try {
    await project.createFolder(path);
  } catch (err) {
    status.value = errorStatus(`Couldn't create ${path}`, err);
    return null;
  }
  docVersion.value++;
  status.value = { kind: "info", text: `Created ${path}.` };
  return path;
}

/**
 * Copy selection entries into `folder` (a folder copies everything in it); names that are taken
 * get " copy" (and a number). Returns the new entries.
 */
async function copyAssets(entries: readonly string[], folder: string): Promise<string[]> {
  const project = currentProject.value;
  if (!project?.canSave || entries.length === 0) return [];
  const made: string[] = [];
  try {
    for (const entry of entries) {
      const path = entryPath(entry);
      if (isFolderEntry(entry)) {
        if (isWithin(folder, path)) throw new Error(`can't copy ${fileName(path)} into itself`);
        const target = freePath(project, folder, fileName(path), true);
        // Sidecars and stored lightmap UVs come with their files (ADR 0040, 0695); only strays are copied on their own.
        const all = filesIn(project, path);
        const inside = all.filter((f) => !isImportCompanionPath(f) || !all.includes(importCompanionAsset(f)));
        await project.createFolder(target);
        for (const f of project.folders.filter((d) => isWithin(d, path) && d !== path)) await project.createFolder(target + f.slice(path.length));
        for (const f of inside) await project.copyFile(f, target + f.slice(path.length));
        made.push(folderEntry(target));
      } else {
        const target = freePath(project, folder, fileName(path), true);
        if (project.scripts.has(path) && !isScriptPath(target)) throw new Error(`${path} is a script, and scripts aren't read from hidden, dependency or build folders`);
        await project.copyFile(path, target);
        made.push(target);
      }
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't copy ${made.length === 0 ? fileName(entryPath(entries[0])) : "everything"}`, err);
  }
  docVersion.value++;
  scriptsVersion.value++;
  if (changesProjectCode(project, made.map(entryPath))) await reloadScripts();
  if (made.length > 0 && status.value?.kind !== "error") {
    status.value = { kind: "info", text: made.length === 1 ? `Copied to ${entryPath(made[0])}.` : `Copied ${made.length} items to ${folder || "the project folder"}.` };
  }
  return made;
}

/** Duplicate selection entries beside themselves. Returns the new entries. */
export async function duplicateAssets(entries: readonly string[]): Promise<string[]> {
  const made: string[] = [];
  for (const entry of entries) made.push(...(await copyAssets([entry], folderOf(entryPath(entry)))));
  return made;
}

/**
 * Why the clipboard can't be pasted into `folder` now, or null if it can: a read-only project,
 * nothing copied, a folder copied into itself, or after a cut, what moving there refuses
 * (`whyNotMoveTarget`, `whyNotMovable`). The rule `pasteAssets` and the Assets panel's Paste use (ADR 0241).
 */
export function whyNotPaste(project: EditorProject, folder: string): string | null {
  const clip = assetClipboard.value;
  const gate = whyNotEdit({ kind: "project-files", project }, "paste files"); // read-only (ADR 0247)
  if (gate) return gate;
  if (!clip || clip.entries.length === 0) return "nothing copied";
  if (clip.cut) return whyNotMoveTarget(clip.entries, folder) ?? whyNotMovable(project, clip.entries);
  const into = clip.entries.find((e) => isFolderEntry(e) && isWithin(folder, entryPath(e)));
  return into ? `${fileName(entryPath(into))} can't go inside itself` : null;
}

/** Paste the clipboard into `folder`: copies, or moves after a cut. Returns the pasted entries. */
export async function pasteAssets(folder: string): Promise<string[]> {
  const clip = assetClipboard.value;
  const project = currentProject.value;
  if (!clip || !project) return [];
  const reason = whyNotPaste(project, folder);
  if (reason) {
    status.value = { kind: "info", text: `Can't paste here: ${reason}.` };
    return [];
  }
  if (!clip.cut) return copyAssets(clip.entries, folder);
  if (!(await moveAssetsTo(clip.entries, folder))) return [];
  assetClipboard.value = null;
  return clip.entries.map((e) => (isFolderEntry(e) ? folderEntry(pathIn(folder, fileName(entryPath(e)))) : pathIn(folder, fileName(e))));
}
