# 0613. Inspector and list reorder drags use the one gesture, and form dialogs share one Enter rule

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0022, 0124, 0174, 0266, 0433, 0455, 0603

## Context

A wave 25 review of the editor panels (Inspector, component cards, Add Component, runtime Hierarchy and Inspector, layout dialogs, Add Panels, sortable list) found the same knowledge copied in several views, each copy with a bug:

- The Inspector's component-card grip and the sortable list (ADR 0433) each wired their own pointer listeners instead of the editor's one press-and-drag gesture (`pointerDrag.ts`, ADR 0455/0603). The card's grip treated `pointercancel` as a release, so a cancelled pointer moved the component to wherever the line was; neither handled Escape or the window losing focus.
- Save Layout, Add Panels and New Script confirmed on any Enter inside the dialog, so Enter on the focused Cancel button saved, added or created. New Project had the right rule (not from a button) written inline with `instanceof HTMLButtonElement`, which is wrong in a detached panel window (ADR 0174).
- The live Hierarchy (ADR 0124) kept collapsed nodes by entity number. The World reuses entity numbers after a destroy, and each World and play session numbers its own, so a new node could open collapsed, and collapsing a node in one World collapsed the node with the same number in another.
- A viewport tool's Edit toggle (ADR 0266) ended editing on Remove only when the edited node was the active (last) one of a multi-selection.

## Decision

- **Reorder drags are the one gesture.** `ui/componentCardDrag.ts` owns the card drag: `componentDrop` (the landing line every card reads) and `dragComponentCard(e, self, cards, drop)`, built on `startPointerDrag`; `drop` runs only on a release over a landing place. `SortableList` calls `startPointerDrag` too. A release drops; Escape, a cancelled pointer and a lost focus put the item back. A press becomes a drag past the shared 5 px threshold.
- **Form dialogs share one Enter rule.** `widgets/dialogKeys.ts`: `confirmsDialog({ key, target })` is true for Enter unless the target is a button, link or text area (read by tag name, so it works in any window). Save Layout, Add Panels, New Script and New Project use it.
- **Collapsed live nodes are the nodes.** `liveRows(world, collapsed)` takes `{ has(node: GameObject) }`; the live Hierarchy keeps a `WeakSet<GameObject>` (a finished session's Worlds aren't held) with a version signal to redraw.
- **The Edit toggle's removal rule covers every node Remove takes the component from.** The component card passes `onRemove` the paths it actually removes from (the removable ones); the toggle ends editing when the mode names that component on any of them.
- Manage Layouts: an emptied name field goes back to the layout's name on Enter or blur instead of staying blank (`renameLayout` already refused an empty name).

## Alternatives considered

- **Patch each view's listeners** (map `pointercancel` to cancel, add an Escape listener) — keeps four copies of the gesture's end rules that ADR 0603 put in one place.
- **Key collapsed live nodes by `world:entity:generation`** — correct, but a string key per node for what object identity already says; the WeakSet also drops the marks with the session.

## Consequences

**Positive**
- Every editor drag now ends the same four ways; reorder can be cancelled with Escape.
- Enter on Cancel cancels in every form dialog.
- The live tree's collapse state follows nodes, not recycled numbers.
- The drag and Enter rules are tested headless (`componentCardDrag.test.ts`, `dialogKeys.test.ts`); `componentEditToggle.test.ts` and `runtimeInspect.test.ts` cover the other two fixes.

**Negative / costs**
- A click-and-tiny-move on a grip no longer starts a drag (the 5 px threshold), as everywhere else.
- `liveRows`' second parameter changed type (one caller, the live Hierarchy).

## Deprecates

The grip's and the sortable list's own pointer listeners (removed); New Project's inline `instanceof` Enter check (replaced).

## Open questions

Save Layout As with a name that already exists saves a second layout of that name (a numbered file); whether it should offer to overwrite is left to the owner.

## References

`src/editor/ui/componentCardDrag.ts`, `src/editor/widgets/dialogKeys.ts`, `src/editor/runtimeInspect.ts` (`liveRows`), `src/editor/componentEditToggle.tsx`.
