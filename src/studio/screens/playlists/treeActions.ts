// What the Playlists tree's rows do (ADR 0343, 0349, 0517): open a row's playlist, the file actions, deletes and drops,
// wired to the screen's state (`playlistsScreen.ts`) and file actions (`playlistFiles.ts`). The tree view renders rows
// and calls these; it holds none of the rules.
import { deleteStudioAssets } from "../../boot/studioAssetOps";
import { openRoute } from "../../shell/studioServices";
import type { TreeActions } from "./PlaylistTreeView";
import { duplicateEntry, removeEntry } from "./playlistEdits";
import {
  askDelete, askDeleteFolder, deleteFolderKeepingContents, duplicatePlaylistFiles, makeShared, moveToFolder, newPlaylist, newPlaylistFolder, newSequence, removeLinkEntry, renameFolder, renamePlaylistFile, runDrop, unlink,
} from "./playlistFiles";
import { editAt, filePath, playlistTitle, type PlaylistPath } from "./playlistPaths";
import { editContext, editFile, loadPlaylist, openPlaylist, target } from "./playlistsScreen";
import { entryKey, fileKey, type PlaylistNode } from "./playlistTree";
import { dropLabel, planDrop } from "./treeDrop";

type EntryNode = PlaylistNode & { kind: "entry" };

/** The path a tree row opens: a file alone, an embedded entry down its indices, a linked entry through its parent into its file. */
function pathOf(n: PlaylistNode): PlaylistPath | null {
  if (n.kind === "file") return filePath(n.path);
  if (n.kind !== "entry") return null;
  const down = n.indices.map((entry) => ({ entry }));
  return n.link ? [...filePath(n.file), ...down.slice(0, -1), { file: n.link }] : [...filePath(n.file), ...down];
}

/** The open playlist's row key in the tree. */
export function openKey(): string | null {
  const t = target.value;
  if (!t) return null;
  return t.indices.length ? entryKey(t.file, t.indices) : fileKey(t.file);
}

/**
 * The entry rows among `nodes`, the last of each parent first, so editing one (an insert or a removal at its index)
 * leaves the indices of those still to edit right.
 */
function entriesLastFirst(nodes: readonly PlaylistNode[]): EntryNode[] {
  return nodes.filter((n): n is EntryNode => n.kind === "entry").sort((a, b) => b.indices.join(".").localeCompare(a.indices.join("."), undefined, { numeric: true }));
}

const filesOf = (nodes: readonly PlaylistNode[]): string[] => nodes.flatMap((n) => (n.kind === "file" ? [n.path] : []));
const parentOf = (n: EntryNode) => n.indices.slice(0, -1);
const indexOf = (n: EntryNode) => n.indices[n.indices.length - 1]!;

export const treeActions: TreeActions = {
  open: (n) => {
    const p = pathOf(n);
    if (p) openPlaylist(p);
  },
  newPlaylist: (folder) => void newPlaylist(folder, false),
  newPlaylistInside: () => void newPlaylist(null, true),
  newSequence: (folder) => void newSequence(folder),
  newFolder: (parent) => newPlaylistFolder(parent),
  renameFile: (path, name) => void renamePlaylistFile(path, name),
  renameFolder: (path, name) => void renameFolder(path, name),
  duplicate: (nodes) => {
    const files = filesOf(nodes);
    if (files.length) void duplicatePlaylistFiles(files);
    // Each copy goes in after its original, so the later ones are duplicated first (their indices stay right).
    for (const n of entriesLastFirst(nodes)) editFile(n.file, "Duplicate entry", (r) => editAt(r, parentOf(n), (b) => duplicateEntry(b, indexOf(n), editContext.peek())));
  },
  remove: (n) => {
    if (n.kind === "file") askDelete({ kind: "file", path: n.path }, n.name);
    else if (n.kind === "entry") askDelete({ kind: "entry", file: n.file, parent: parentOf(n), index: indexOf(n) }, n.name);
  },
  removeMany: (nodes) => {
    // Entries first, the last of each parent first so indices stay right; links lose only the link; then the files.
    for (const n of entriesLastFirst(nodes)) {
      if (n.link) removeLinkEntry(n.file, parentOf(n), indexOf(n));
      else editFile(n.file, `Delete ${n.name}`, (r) => editAt(r, parentOf(n), (b) => removeEntry(b, indexOf(n))));
    }
    // Files are deleted; a folder keeps what's inside, which moves up a level (W2.14), each with its Undo.
    const files = filesOf(nodes);
    const folders = nodes.flatMap((n) => (n.kind === "folder" ? [n.path] : [])).sort((a, b) => b.length - a.length); // inner ones first
    void (async () => {
      if (files.length && !(await deleteStudioAssets(files))) return;
      for (const f of folders) await deleteFolderKeepingContents(f);
    })();
  },
  deleteFolder: (path) => askDeleteFolder(path),
  unlink: (n) => n.kind === "entry" && unlink(n.file, parentOf(n), indexOf(n)),
  makeShared: (n) => void (n.kind === "entry" && makeShared(n.file, parentOf(n), indexOf(n))),
  moveTo: (paths, folder) => void moveToFolder(paths, folder),
  planDrop: (source, t, zone) => planDrop(source, t, zone, loadPlaylist),
  drop: (plan, source, t) => {
    const intoName = plan.kind === "link" || plan.kind === "moveEntry" ? (plan.into.indices.length ? `${playlistTitle(plan.into.file)} › ${plan.into.indices.join(".")}` : playlistTitle(plan.into.file)) : t.kind === "folder" ? t.path : "";
    void runDrop(plan, dropLabel(plan, source.name, intoName));
  },
  openSamples: () => openRoute({ screen: "samples" }),
};
