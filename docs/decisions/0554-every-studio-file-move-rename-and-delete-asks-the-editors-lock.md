# 0554. Every Studio file move, rename and delete asks the editor's lock

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0341, 0342, 0343, 0347, 0552

## Context

ADR 0341 lets the Studio and the scene editor share a project. The editor owns scenes, prefabs and project.json. When
the editor holds the project (`.myco/locks/editor.json`), a Studio move must leave the editor the reference rewrites
(`pending-moves.json`) and must not write those files itself. `studio/boot/studioAssetMoves.ts`'s `moveStudioAssets` did
that, but only the Takes and Captures trees used it. The Samples screen (`libraryActions.ts`), the Playlists screen
(`playlistFiles.ts`, `treeActions.ts`) and the Spatial screen's rename (`sceneFiles.ts`) called the editor's own
`moveAssets`, `moveAssetsTo`, `renameAsset`, `deleteAssets` and `removeReferences`. Those rewrite the editor's files
whether or not the editor has them open (ADR 0552's open item 1). ADR 0341 said nothing about deletes.

Two more items from 0552 belong here:
- `playlistFiles.followMove` followed the open playlist only when that exact file moved. A move or rename of the
  folder holding it, or the folder delete that moves its contents up, left `openPath` naming a file that no longer
  existed, so the playlist closed. A folder rename, and a tree drop of a folder, didn't follow at all. The Takes and
  Captures trees had their own copy of `movedPath` (`movedTo`).
- Breadcrumbs (`split("/").join(" › ")`) were written inline in the Snapshots, Scenes and run-file panels and other
  places. Only the Samples screen used `sampleLibrary.folderCrumbs`.

## Decision

We will route every Studio file move, rename and delete through one module, `src/studio/boot/studioAssetOps.ts`
(renamed from `studioAssetMoves.ts`). Before it rewrites anything the editor owns, it checks the editor's lock:

```ts
type AssetMove = readonly [from: string, to: string];
moveStudioAssets(moves: readonly AssetMove[], verb?: string): Promise<boolean>;      // as before
renameStudioAsset(entry: string, name: string): Promise<boolean>;                   // now takes a folder entry too
moveStudioAssetsTo(entries: readonly string[], folder: string): Promise<AssetMove[]>; // the moves made, for followers
deleteStudioAssets(entries: readonly string[]): Promise<boolean>;
removeStudioReferences(project, path, label): Promise<string[]>; // after a screen's own delete (one that has its own Undo)
```

- **Delete, no editor holding the project:** the editor's `deleteAssets`. It asks first and takes references out of
  scenes, prefabs and project.json.
- **Delete, editor holding the project:** the Studio asks first (following the same preference). The question lists
  the files that name what is being deleted. Then it deletes the files and drops their open documents. It rewrites
  nothing the editor owns, so those references stay and the editor shows them as missing. No pending-deletes channel
  is added. If the file comes back (a Studio Undo writes it back), the references work again.
  `removeStudioReferences` follows the same rule: the Playlists screen's delete with Undo removes references only when
  no editor holds the project.
- A guard test, `studio/boot/studioAssetImports.test.ts`, fails if any Studio module other than `studioAssetOps.ts`
  imports `moveAssets`, `moveAssetsTo`, `renameAsset`, `deleteAssets` or `removeReferences` from the editor.

Every Studio screen that keeps an open file follows a move through `editor/assetReferences`' `movedPath`. A file
inside a moved folder moves with it. Playlists uses `followMoves(moves)`, which updates every file segment of the open
path. Takes and Captures drop `movedTo`, and their folder rename goes through the same path as their other moves.

Breadcrumbs move to `src/studio/folderCrumbs.ts`: `folderCrumbs(folder, top?)` and `crumbsTo(folder, name)`. They are
used by Samples (`sampleLibrary`, `FolderCombo`, `SamplesPanel`, `libraryActions`, `importPlan`), the Snapshots panel,
the Scenes panel and `sceneTree`, and the run files (`RunFileTree`, `runFileActions`, `captureTree`).

## Consequences

**Positive**
- The Studio no longer writes the editor's scenes, prefabs or project.json while the editor has them open, from any
  screen. The guard test keeps it that way.
- Moving, renaming or emptying the folder that holds the open playlist leaves it open. This fixes a bug.
- One breadcrumb format, and one "where did it move" rule.

**Negative / costs**
- A delete made while the editor holds the project leaves references in its scenes that point at nothing. This
  differs from a delete with no editor, which removes them. The question and the status bar both say so.

**Behaviour changes on purpose**
- Samples, Playlists and Spatial moves and renames made while the editor holds the project now leave pending moves and
  no longer rewrite scenes.
- Playlists deletes made while the editor holds the project keep the editor's references.
- The open playlist follows folder moves, renames and folder deletes.

## Deprecates

`studio/boot/studioAssetMoves.ts` (renamed), `sampleLibrary.folderCrumbs` (moved), and `runFileActions.movedTo`
(replaced by `movedPath`).

## Open questions

- Should a Studio delete leave the editor pending deletes, so the editor removes references the way it applies
  pending moves? That would need editor-side work in `editorProjectWatch.ts`.
- Other screens that keep an open file (Dialogue, Mixer snapshots, Packages) don't move files themselves. If another
  screen or app moves one of their files, they rely on the project watch.

## As built

`src/studio/boot/studioAssetOps.ts`. Callers: `samples/libraryActions.ts`, `playlists/playlistFiles.ts`,
`playlists/treeActions.ts`, `spatial/sceneFiles.ts`, `profiler/runFileActions.ts`. `src/studio/folderCrumbs.ts`.
Tests: `studioBoot.test.ts` (Studio deletes), `studioAssetImports.test.ts` (guard),
`samples/libraryActions.test.ts` (moves with the editor lock), `playlists/playlistMoves.test.ts` (the open playlist
follows; the lock), `profiler/runFiles.test.ts` (the open file follows, now through `moveItems`/`renameFolder`).
