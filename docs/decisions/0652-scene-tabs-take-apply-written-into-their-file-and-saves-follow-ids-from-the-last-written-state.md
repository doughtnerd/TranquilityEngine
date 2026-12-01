# 0652. Scene tabs take Apply written into their file, and saves follow ids from the last written state

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0027, 0087, 0122, 0302, 0611, 0645, 0648

## Context

A second look at the editor document core and project-wide file edits (wave 34) found four faults:

1. **Apply into a prefab open in a tab was lost.** Apply (ADR 0087) folds an instance's overrides into the prefab file
   on disk. A tab holding that prefab neither showed the change nor knew of it, so its next save wrote the old nodes
   back over the applied overrides. Project file edits (ADR 0645) already change open tabs' documents instead.
2. **Change Id after a save made mid-gesture wasn't followed.** A save while a group holds edits leaves the history's
   saved state at -1 (ADR 0611). The next save read id changes from `stack.saved`, found no state, and followed none
   (ADR 0648), so instances elsewhere kept the old ids.
3. **Nested instances kept a prefab's old contents.** A project file edit that rewrote a prefab on disk rebuilt only the
   open scene's direct instances of it (by exact path), not instances of prefabs that nest it.
4. **The Editor World drifted from a build** (found by the extended WorldSync property test): a scene node moved into a
   prefab instance was placed before the instance's own children (a build puts it after them), and an instance root's
   name or active override lost to its entry's own after a Rename or Activate (a build applies the override last).

## Decision

- **`sceneTabEdits.ts`** owns open scene tabs as owners of outside edits: `sceneTabsByPath()` (one tab per path, the
  active one first, moved out of `projectFileEdits.ts`), `editSceneTab(tab, change, label)` (one `ReplaceDocument`
  step) and `followInSceneTab(path, change, label)`: the file at `path` was just written with `change`; its tab, if
  open, takes the same change as one undo step, its unsaved edits kept; a tab with no unsaved edits stays saved.
  `projectFileEdits.ts` and Apply (`prefabs.ts`, step "Apply to p.prefab.json from a.scene.json") go through it.
- **`CommandStack.written`**: the state last passed to `markSaved`, kept when the write took an open group's edits
  (those are the next step), -1 once pruned; restored history sets it to the matched state, `clear` to the root.
  `saveOpenScene` follows ids from `written` to the state being written instead of from `saved`.
- Project file edits rebuild the open scene's instances whose prefab is the changed file or nests it (`wouldNest`).
- `WorldSync` places document children of an instance after its inner children (count of World children whose path is
  longer than one id), and rebuilds an instance on a name or active change when an override on its root sets that.

## Alternatives considered

- **Refuse Apply while the prefab is open in a dirty tab** — safe, but blocks a common flow; following the change
  keeps both the tab's edits and the applied overrides.
- **Write Apply only into the tab (unsaved) when open** — the scene's instances would lose their overrides and show
  the prefab without them until the tab is saved.
- **Make a mid-group save mark the pre-group state saved** — the file isn't that state, so dirtiness would be wrong
  (ADR 0611's reason); a separate "written" state answers only what changed since.

## Consequences

**Positive**
- No tab saves over applied overrides; follow-ups of Change Id survive mid-gesture saves; nested instances refresh.
- The WorldSync property test covers prefab instances and overrides, Change Id, component lists, whole-document
  replacements, groups (ended and cancelled), throwing commands and missing components.

**Negative / costs**
- A prefab tab gets an undo step it didn't make; undoing it there and saving takes the applied overrides out again
  (the same rule as project file edits).
- Ids changed in steps pruned away (more than `HISTORY_LIMIT` steps since the last write) still aren't followed.
- Renaming an instance whose root has a name override rebuilds the instance rather than renaming in place.

## Deprecates

`sceneTabs()` in `projectFileEdits.ts` (now `sceneTabsByPath()` in `sceneTabEdits.ts`).

## Open questions

- A project file edit of a closed scene's file still sets its saved history aside on the next open (hash no longer
  matches, `historyPersistence.ts`); rewriting each state as asset documents do (`TextHistory.rewrite`) would keep it.
- Instances among another instance's `addNodes` overrides aren't rebuilt when a prefab they use changes on disk.

## References

- `src/editor/sceneTabEdits.ts`, `src/editor/document/CommandStack.ts` (`written`), `src/editor/project.ts`,
  `src/editor/document/WorldSync.ts`; tests in `sceneTabEdits.test.ts`, `instanceIdChanges.test.ts`, `WorldSync.test.ts`.
