# 0648. Saving a prefab follows its changed node ids into its instances' overrides

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0086, 0122, 0280, 0604, 0645, 0174

## Context

Change Id (`RenameNodeId`, ADR 0604) follows a node's new id through its own document: children's parents, `{"$node"}`
references, the selection, hidden and locked flags. A prefab's (or sub-scene's) nodes are also named from outside:
each instance's override `target` names one id per instance level (ADR 0013, 0280). Changing an id in a prefab tab left
every override in other scenes and prefabs pointing at the old id, so the game skipped them (wave 23 C, open since).

Two smaller faults in the same area: the Hierarchy's open and closed rows were one set per panel, keyed by node id, so
collapsing `player` in one scene tab collapsed `player` in every other tab; and a Hierarchy node drag kept the keys of
the scene it started in, so a drop after the open scene changed would move another document's nodes of the same ids.

## Decision

We will follow id changes **when the file is saved**, not when the id changes:

- `idChangesBetween(states, from, to)` (`editor/document/idChanges.ts`) reads the edit history between two states (the
  saved one and the one being written; up through undone steps, down through redone ones) and returns each id of the
  saved file whose node has another id now. A step counts as a Change Id when it removed one node entry and added the
  same entry under another id (references remapped as `RenameNodeId` does). Removed nodes, and new nodes that later
  take a removed node's id, aren't followed; chains and swaps are.
- `saveOpenScene()` writes the file, then hands that map to `followIdChanges(project, path, ids)`
  (`editor/instanceIdChanges.ts`), which runs one `ProjectFileEdit` through `editProjectFiles` (ADR 0645): every scene
  and prefab that instances the saved file, directly or through nested prefabs (and instances among an instance's own
  `addNodes`), gets its override targets changed. Files on disk are written; scenes open in tabs take it as one undo
  step ("Follow id a → b in x.prefab.json"), to save. `saveOpenScene` returns the files changed and the status bar
  names them. Undoing the Change Id and saving again follows the ids back.
- `writeSceneFile` moved from `project.ts` to `sceneFileWrite.ts` so the file edit loop no longer imports the save
  module (which now imports it).

Also: `HierarchyView.collapsed` and `.expanded` are `KeyedSets` (`signalSets.ts`), one set per scene tab path; and
`startNodeDrag` refuses a drop (problem "the drag started in another scene") once the open scene isn't the one the
drag started in.

## Alternatives considered

- **Rewrite at Change Id time, as one undo step with the rename.** Other files would name ids the prefab on disk
  doesn't have until it's saved, and discarding the prefab's changes would leave them broken.
- **A log of renames kept beside each tab.** Lost when the editor restarts with a restored history; the history
  already holds every step, so reading it covers undo, redo, branches and restored histories alike.

## Consequences

**Positive**
- A Change Id in a prefab no longer silently breaks overrides elsewhere; the files on disk always agree with each other.

**Negative / costs**
- The follow happens only on save; a history whose saved state is unknown (`stack.saved === -1`, a save mid-group, a
  pruned state) follows nothing.
- Hidden and locked flags and Hierarchy row state stored for other scenes under `instance/oldId` keys aren't followed.

## Deprecates

Nothing.

## As built

- `src/editor/document/idChanges.ts`, `src/editor/instanceIdChanges.ts`, `src/editor/sceneFileWrite.ts` (moved from
  `project.ts`); `saveOpenScene` returns `Promise<string[]>`.
- Tests: `instanceIdChanges.test.ts` (disk, nested, open tab, undo-then-save, swap, deleted id), `sceneTabs.test.ts`
  (rows per tab), `nodeClipboard.test.ts` (drag across a scene change).
