# 0577. Saves mark the state they wrote, and file moves hold asset document writes

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0027, 0133, 0145, 0174, 0226, 0302

## Context

A wave-19 review of the editor's core services (undo/redo histories, the panel layout, Code buffers, the clipboard and the asset documents' write queue) found four bugs where async work and state disagreed:

1. `saveOpenScene` read the document, awaited the write, then marked the stack's *current* state saved. An edit made while the file was being written was marked saved but wasn't on disk: the scene looked clean, and closing it lost the edit without asking.
2. An asset document's queued write reads its path when it runs. `moveAssets` and `deleteAssets` call `assetDocumentsMoved` / `assetDocumentsDeleted` only after the disk work, so a write in flight, or one queued while the files were moving (a burst's timer firing), landed at the old path. That brought back a file at the old path, and the moved file was missing the edit. A delete could bring back the deleted file.
3. `clipboardForPaste` used the system clipboard's text over this editor's copy while that copy's `writeText` was still pending. The text there was older than the copy.
4. `closeWindow` closed every panel in a detached window, including one whose type can't be closed. The catalog's rule is that such a panel is always in the layout.

## Decision

- **A save marks the state it wrote.** `CommandStack.markSaved(seq = current)` takes the state to mark. `saveOpenScene` reads `stack.current` before it starts writing and marks that state, so later edits stay dirty. Asset documents already worked this way (`write` marks the seq it was queued for).
- **Moves and deletes hold document writes.** `holdAssetDocuments(paths): Promise<() => void>` (assetDocuments.ts) ends a pending burst for each open document at or inside `paths` and resolves once the writes it had queued have landed. Writes queued after that wait until the returned release is called, and outside changes aren't read in the meantime. `moveAssets` and `deleteAssets` take the hold just before their disk work. They release it right after `assetDocumentsMoved` / `assetDocumentsDeleted`, or after a failure, so held writes go to the new path, or nowhere once the document is dropped. `followMoves` now takes the `histories` promise from its caller, so `moveAssets` can release between the documents following the move and the reference rewrite. The rewrite flushes the documents, so releasing any later would deadlock.
- **A pending clipboard write counts as not having arrived.** A paste takes this editor's own copy unless that copy is known to have reached the system clipboard (`reached === true`).
- **Closing a window keeps panels that can't close.** `closeWindow` moves each such instance back to the main window, beside its neighbour (the same placement `addPanel` uses), and closes the rest.

## Alternatives considered

- **Capture the path when a write is queued.** This sends the write to a path that is gone. It doesn't stop the write landing during the move.
- **Flush the documents before a move, with no gate.** This doesn't cover a write queued while the move is still running.
- **Skip marking anything when the document changed during the save.** That leaves the scene dirty even after the user undoes back to what was written.

## Consequences

**Positive**
- An edit made during a scene save is kept and still prompts before discard. Moved or deleted asset files don't come back at the old path, and the moved file holds the latest edit.

**Negative / costs**
- A move or delete now waits for the affected documents' writes to land before it touches the disk. These are local writes of small files, so the wait is short.

## Deprecates

Nothing.

## Open questions

- Moves another app already made on disk (`followMovedAssets`) can't be held, because they happened before the editor heard about them.
- A Code panel buffer stays marked unsaved when the file on disk changes to match its text, until the next keystroke.

## As built

- `src/editor/document/CommandStack.ts` (`markSaved(seq)`), `src/editor/project.ts`. Test: saving.test.ts "keeps an edit made while the file is written unsaved".
- `src/editor/assetDocuments.ts` (`Document.hold`, `holdAssetDocuments`), `src/editor/assetOps.ts`, `src/editor/assetDelete.ts`. Tests: assetDocuments.test.ts "lands a write in flight when its file is moved…", "writes an edit made while its file is being moved at the new path", "lands a write in flight when its file is deleted…".
- `src/editor/clipboard.ts`. Test: clipboard.test.ts "takes this editor's copy while its write to the system clipboard is still pending".
- `src/editor/layout/model.ts` (`closeWindow`). Test: layout/model.test.ts "closing a detached window closes its panels but sends one that can't close back to the main window".
