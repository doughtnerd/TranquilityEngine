// The Playlists screen's file actions (ADR 0343, 0349, 0517): new playlist, sequence and folder, rename, duplicate,
// move, make shared and unlink, the delete confirmations (a playlist with children or links, a folder keeping what's
// inside) with their Undo, and the tree's drops. Moves, renames and deletes go through the Studio's asset operations
// (`boot/studioAssetOps.ts`, ADR 0341, 0554: the editor's lock decides who rewrites references), so references follow,
// and the open path follows a moved file; refusals go to the status bar.
import { audioProject } from "../../shell/audioProject";
import { signal } from "@preact/signals";
import { assetDocumentsDeleted } from "../../../editor/assetDocuments";
import { whyNotDeletable } from "../../../editor/assetDelete";
import { folderEntry } from "../../../editor/assetEntry";
import { assetUsers, movedPath } from "../../../editor/assetReferences";
import { splitExtension } from "../../../editor/freePath";
import { errorStatus } from "../../../editor/messages";
import { createAsset } from "../../../editor/assetKindHost";
import { duplicateAssets, newFolder } from "../../../editor/assetOps";
import { deleteStudioAssets, moveStudioAssets, moveStudioAssetsTo, removeStudioReferences, renameStudioAsset, type AssetMove } from "../../boot/studioAssetOps";
import { docVersion, status } from "../../../editor/state";
import { isSidecarPath, sidecarAsset, sidecarPath } from "../../../engine/scene/importSettings";
import { defaultEntryUse, emptyPlaylist, emptyPlaylistBody, formatPlaylist } from "../../../engine/audio/playlist/format";
import { PLAYLIST_FORMAT, type PlaylistAsset } from "../../../engine/audio/playlist/types";
import { applyEdit } from "../../../editor/sdk/editResult";
import { toasts } from "../../shell/studioServices";
import { linkEntry, unlinkEntry } from "./playlistEdits";
import { bodyAt, editAt, entryName, filePath, pathTarget, playlistTitle } from "./playlistPaths";
import { clipsPlaylist } from "./clipsPlaylist";
import { childrenToKeep, deleteEntry, folderContentsUp, moveAcrossFiles, moveWithinFile, insertEntries, planDelete, replaceLinks, takeEntry, type ChildrenChoice, type DeletePlan, type DeleteTarget, type LinksChoice } from "./structureEdits";
import type { DropPlan } from "./treeDrop";
import { starterTracks } from "./sequence/sequenceEdits";
import { docFor, editContext, editFile, editOpen, linkedBy, loadPlaylist, openBody, openName, openPath, openPlaylist, renamingOpen, target } from "./playlistsScreen";

/** The delete confirmation's plan (null: closed). */
export const deleting = signal<DeletePlan | null>(null);

const folderOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** New playlist: inside the open playlist when it holds entries (an embedded Queue), else a file in `folder`. */
export async function newPlaylist(folder: string | null, nested: boolean): Promise<void> {
  const body = openBody.peek();
  if (nested && body && body.type !== "clip" && body.type !== "sequence") {
    const name = target.peek() ? openName.peek() : "";
    const n = body.entries.length;
    if (editOpen(`New playlist in ${name}`, (b) => insertEntries(b, [], n, [{ kind: "embedded", embedded: emptyPlaylistBody("queue"), ...defaultEntryUse() }], editContext.peek()))) {
      openPlaylist([...openPath.peek()!, { entry: n }]);
    }
    return;
  }
  const path = await createAsset<PlaylistAsset>("playlist", { folder: folder ?? "", name: "New playlist", value: emptyPlaylist("queue") });
  if (!path) return;
  openPlaylist(filePath(path));
  renamingOpen.value = true; // it opens with its name field in rename mode (W2.5)
}

/**
 * "Create playlist from clips": a new playlist file of `samples` (a Clip for one, a Queue for several; `clipsPlaylist`),
 * opened here. A file isn't an undo step of any document, so the toast's Undo deletes it (the editor's delete, which
 * asks first when the user has it ask).
 */
export async function newPlaylistFromSamples(samples: readonly string[]): Promise<string | null> {
  const made = clipsPlaylist(samples);
  if (!made) return null;
  const path = await createAsset<PlaylistAsset>("playlist", { folder: made.folder, name: made.name, value: made.value });
  if (!path) return null;
  openPlaylist(filePath(path));
  const what = samples.length === 1 ? "1 sample" : `${new Set(samples).size} samples`;
  toasts.show({
    text: `Created ${playlistTitle(path)} from ${what}.`,
    undo: () => {
      void deleteStudioAssets([path]).then((gone) => {
        if (gone && openPath.peek()?.some((s) => "file" in s && s.file === path)) openPath.value = null;
      });
    },
  });
  return path;
}

/** New sequence: a Sequence playlist file in `folder` (its timeline is edited from M5). */
export async function newSequence(folder: string | null): Promise<void> {
  const value = emptyPlaylist("sequence");
  const seq = value.sequence!;
  const path = await createAsset<PlaylistAsset>("playlist", { folder: folder ?? "", name: "New sequence", value: { ...value, sequence: { ...seq, tracks: starterTracks(seq) } } });
  if (path) openPlaylist(filePath(path));
}

export const newPlaylistFolder = (parent: string): Promise<string | null> => newFolder(parent);


/** Rename a playlist file (references follow); the open path follows. */
export async function renamePlaylistFile(path: string, name: string): Promise<void> {
  const clean = name.trim().replace(/\.playlist\.json$/i, "");
  if (!clean) return;
  const next = `${folderOf(path) ? `${folderOf(path)}/` : ""}${clean}.playlist.json`;
  if (await renameStudioAsset(path, `${clean}.playlist.json`)) followMoves([[path, next]]);
}

/** Rename a folder (references follow); an open playlist inside it follows. */
export async function renameFolder(path: string, name: string): Promise<void> {
  const clean = name.trim();
  if (!clean || clean === path.slice(path.lastIndexOf("/") + 1)) return;
  if (await renameStudioAsset(path, clean)) followMoves([[path, `${folderOf(path) ? `${folderOf(path)}/` : ""}${clean}`]]);
}

/** Move playlist files and folders into `folder` ("" the top level); the open playlist follows. */
export async function moveToFolder(paths: readonly string[], folder: string): Promise<void> {
  followMoves(await moveStudioAssetsTo(paths, folder));
}

export async function duplicatePlaylistFiles(paths: readonly string[]): Promise<void> {
  const made = await duplicateAssets(paths);
  if (made.length === 1) openPlaylist(filePath(made[0]!));
}

/** After `moves`: the open playlist's files follow (a file inside a moved folder moves with it), so it stays open. */
function followMoves(moves: readonly AssetMove[]): void {
  const path = openPath.peek();
  if (!path || moves.length === 0) return;
  const moved = movedPath(moves);
  if (path.some((s) => "file" in s && moved(s.file) !== null)) openPlaylist(path.map((s) => ("file" in s ? { file: moved(s.file) ?? s.file } : s)));
}

/** "Make shared": write an embedded entry's playlist to a file of its own beside its parent and link it there. */
export async function makeShared(file: string, parent: readonly number[], index: number): Promise<void> {
  const root = loadPlaylist(file);
  const e = root ? bodyAt(root, parent)?.entries[index] : undefined;
  if (!e || e.kind !== "embedded") return;
  const path = await createAsset<PlaylistAsset>("playlist", { folder: folderOf(file), name: entryName(e, index), value: { format: PLAYLIST_FORMAT, ...structuredClone(e.embedded) } });
  if (!path) return;
  editFile(file, "Make shared", (r) => editAt(r, parent, (b) => linkEntry(b, index, path)));
}

/** "Unlink": a linked entry becomes an embedded copy (later edits to it change only this one). */
export function unlink(file: string, parent: readonly number[], index: number): void {
  const root = loadPlaylist(file);
  const e = root ? bodyAt(root, parent)?.entries[index] : undefined;
  if (!e || e.kind !== "linked") return;
  editFile(file, `Unlink ${playlistTitle(e.playlist)} in ${playlistTitle(file)}`, (r) => editAt(r, parent, (b) => unlinkEntry(b, index, loadPlaylist(e.playlist))));
}


/** Ask before deleting: with children or links the confirmation offers the prototype's choices. */
export function askDelete(target: DeleteTarget, name: string): void {
  const plan = planDelete(target, name, (p) => loadPlaylist(p), (p) => linkedBy.peek().get(p) ?? []);
  if (!plan) return;
  if (target.kind === "entry") {
    const root = loadPlaylist(target.file);
    const e = root ? bodyAt(root, target.parent)?.entries[target.index] : undefined;
    if (e?.kind === "linked") return removeLinkEntry(target.file, target.parent, target.index);
  }
  deleting.value = plan;
}

/** Remove a linked entry (the linked file stays), with an undo toast. */
export function removeLinkEntry(file: string, parent: readonly number[], index: number): void {
  const root = loadPlaylist(file);
  const e = root ? bodyAt(root, parent)?.entries[index] : undefined;
  if (!e || e.kind !== "linked") return;
  const label = `Remove link to ${playlistTitle(e.playlist)} from ${playlistTitle(file)}`;
  if (editFile(file, label, (r) => editAt(r, parent, (b) => deleteEntry(b, [], index, "all", editContext.peek())))) {
    toasts.show({ text: `${label}.`, undo: () => docFor(file)?.undo() });
  }
}

/** Carry out a confirmed delete with the choices made. */
export async function confirmDelete(plan: DeletePlan, children: ChildrenChoice, links: LinksChoice): Promise<void> {
  deleting.value = null;
  const t = plan.target;
  if (t.kind === "entry") {
    const label = `Delete ${plan.name}`;
    if (editFile(t.file, label, (r) => deleteEntry(r, t.parent, t.index, children, editContext.peek()))) {
      toasts.show({ text: `Deleted ${plan.name}.`, undo: () => docFor(t.file)?.undo() });
      const path = openPath.peek();
      if (path && pathTarget(path).file === t.file && pathTarget(path).indices.length > t.parent.length) openPlaylist(filePath(t.file));
    }
    return;
  }
  const p = audioProject.peek();
  const doc = docFor(t.path);
  const body = loadPlaylist(t.path);
  if (!p || !doc || !body) return;
  const refused = whyNotDeletable(p, [t.path]);
  if (refused) {
    status.value = { kind: "info", text: `Can't delete ${plan.name}: ${refused}.` };
    return;
  }
  // What Undo puts back: the file as it is now (edits included) and its sidecar.
  const text = formatPlaylist(doc.value.peek());
  const side = p.textOf(sidecarPath(t.path));
  // Children up: each embedded one becomes a file of its own beside it.
  const made: string[] = [];
  if (children === "up") {
    for (const c of childrenToKeep(body)) {
      const e = body.entries[c.index]!;
      const path = await createAsset<PlaylistAsset>("playlist", { folder: folderOf(t.path), name: entryName(e, c.index), value: { format: PLAYLIST_FORMAT, ...structuredClone(c.body) } });
      if (path) made.push(path);
    }
  }
  // Links: unlink every copy (each keeps its own playlist) or remove them from every playlist; each one undo step.
  const relinked = plan.linkedBy.filter((f) =>
    editFile(f, links === "unlink" ? `Unlink ${plan.name} in ${playlistTitle(f)}` : `Remove link to ${plan.name} from ${playlistTitle(f)}`, (r) => ({ next: replaceLinks(r, t.path, links, body) })),
  );
  // Scenes and settings naming it lose the reference (as the engine's delete does); Undo writes them back.
  const users = (await assetUsers(p, t.path)).filter((u) => p.files.includes(u) && !plan.linkedBy.includes(u));
  const before = new Map(users.flatMap((u) => { const s = p.textOf(u); return s === undefined ? [] : [[u, s] as const]; }));
  try {
    await p.deleteFile(t.path);
  } catch (err) {
    status.value = errorStatus(`Couldn't delete ${plan.name}`, err);
    return;
  }
  await assetDocumentsDeleted([t.path]);
  const cleaned = await removeStudioReferences(p, t.path, `Remove references to ${plan.name}`).catch(() => [] as string[]);
  docVersion.value++;
  const path = openPath.peek();
  if (path?.some((s) => "file" in s && s.file === t.path)) openPath.value = null;
  toasts.show({
    text: `Deleted ${plan.name}.`,
    undo: () => void restoreDeleted(t.path, text, side, made, relinked, cleaned.filter((f) => before.has(f)).map((f) => [f, before.get(f)!] as const)),
  });
}

/** Undo a playlist delete: the file and its sidecar back, the children kept as files gone, the links and references back. */
async function restoreDeleted(path: string, text: string, side: string | undefined, made: readonly string[], relinked: readonly string[], cleaned: readonly (readonly [string, string])[]): Promise<void> {
  const p = audioProject.peek();
  if (!p) return;
  try {
    await p.writeFile(path, text);
    if (side !== undefined) await p.writeFile(sidecarPath(path), side);
    for (const [f, s] of cleaned) await p.writeText(f, s);
    for (const f of made) {
      if (!p.files.includes(f)) continue;
      await p.deleteFile(f);
      await assetDocumentsDeleted([f]);
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't bring ${playlistTitle(path)} back`, err);
  }
  for (const f of relinked) docFor(f)?.undo();
  docVersion.value++;
  status.value = { kind: "info", text: `Brought back ${path}.` };
}

// --- folders ---------------------------------------------------------------------------------------------------------

/** The folder delete's confirmation: the folder, how many items move up and where to (null: closed). */
export const deletingFolder = signal<{ readonly path: string; readonly items: number; readonly to: string } | null>(null);

/** What deleting `folder` moves up a level, in the open project. */
function contentsUp(folder: string): [string, string][] {
  const p = audioProject.peek();
  if (!p) return [];
  return folderContentsUp(folder, { files: [...p.files, ...p.scripts.keys()], folders: p.folders }, splitExtension, (f) => (isSidecarPath(f) ? sidecarAsset(f) : null));
}

/** Delete folder…: ask first, saying how many items move up and where. */
export function askDeleteFolder(folder: string): void {
  deletingFolder.value = { path: folder, items: contentsUp(folder).length, to: folderOf(folder) };
}

/**
 * Delete a folder, keeping what's inside: its files and folders move up to its parent (references follow, names taken
 * there get a number), then the empty folder goes. The toast's Undo puts the folder back and moves them into it again.
 * Resolves to whether it was deleted.
 */
export async function deleteFolderKeepingContents(folder: string): Promise<boolean> {
  deletingFolder.value = null;
  const p = audioProject.peek();
  if (!p) return false;
  const refused = whyNotDeletable(p, [folderEntry(folder)]);
  if (refused) {
    status.value = { kind: "info", text: `Can't delete ${folder}: ${refused}.` };
    return false;
  }
  const moves = contentsUp(folder);
  if (moves.length && !(await moveStudioAssets(moves))) return false;
  followMoves(moves);
  try {
    await p.deleteFolder(folder);
  } catch (err) {
    status.value = errorStatus(`Moved what was in ${folder} up, but couldn't delete the folder`, err);
    docVersion.value++;
    return false;
  }
  docVersion.value++;
  const where = folderOf(folder) || "the top level";
  status.value = { kind: "info", text: `Deleted ${folder}.` };
  toasts.show({
    text: `Deleted folder ${folder.slice(folder.lastIndexOf("/") + 1)}${moves.length ? `; ${moves.length === 1 ? "1 item" : `${moves.length} items`} moved to ${where}` : ""}.`,
    undo: () => void restoreFolder(folder, moves),
  });
  return true;
}

/** Undo a folder delete: the folder back, and what moved up moved into it again. */
async function restoreFolder(folder: string, moves: readonly (readonly [string, string])[]): Promise<void> {
  const p = audioProject.peek();
  if (!p) return;
  try {
    await p.createFolder(folder);
  } catch (err) {
    status.value = errorStatus(`Couldn't bring ${folder} back`, err);
    return;
  }
  const back = moves.map(([from, to]) => [to, from] as const);
  if (back.length && (await moveStudioAssets(back, "Moved back"))) followMoves(back);
  docVersion.value++;
}

/** Carry out a tree drop's plan (its refusal goes to the status bar). */
export async function runDrop(plan: DropPlan, label: string): Promise<void> {
  const ctx = editContext.peek();
  switch (plan.kind) {
    case "refused":
      status.value = { kind: "info", text: `Can't ${label.charAt(0).toLowerCase()}${label.slice(1)}: ${plan.reason}.` };
      return;
    case "moveFolder":
      await moveToFolder([plan.path], plan.to);
      return;
    case "moveFile":
      await moveToFolder([plan.path], plan.to);
      return;
    case "link":
      editFile(plan.into.file, label, (r) => insertEntries(r, plan.into.indices, plan.at, [{ kind: "linked", playlist: plan.path, ...defaultEntryUse() }], ctx));
      return;
    case "moveEntry":
      if (plan.from.file === plan.into.file) {
        editFile(plan.from.file, label, (r) => moveWithinFile(r, plan.from.indices, plan.index, plan.into.indices, plan.at, ctx));
        return;
      }
      {
        const source = docFor(plan.from.file)?.value.peek();
        const targetRoot = docFor(plan.into.file)?.value.peek();
        if (!source || !targetRoot) return;
        const r = moveAcrossFiles(source, plan.from, plan.index, targetRoot, plan.into, plan.at, ctx);
        if ("refused" in r) return void applyEdit(r, label, () => {});
        editFile(plan.into.file, label, () => ({ next: r.next.target }));
        editFile(plan.from.file, label, () => ({ next: r.next.source }));
      }
      return;
    case "extract": {
      const source = loadPlaylist(plan.from.file);
      const taken = source ? takeEntry(source, plan.from.indices, plan.index) : null;
      if (!taken || "refused" in taken) return;
      const e = taken.next.entry;
      if (e.kind === "embedded") {
        const path = await createAsset<PlaylistAsset>("playlist", { folder: plan.folder, name: entryName(e, plan.index), value: { format: PLAYLIST_FORMAT, ...structuredClone(e.embedded) } });
        if (!path) return;
      }
      editFile(plan.from.file, label, () => ({ next: taken.next.root }));
      return;
    }
  }
}
