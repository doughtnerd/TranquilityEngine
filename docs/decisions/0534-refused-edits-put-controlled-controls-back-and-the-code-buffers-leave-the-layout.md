# 0534. Refused edits put controlled controls back, and the Code panel's buffers leave the panel layout

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0030, 0308, 0373, 0461, 0506, 0510

## Context

Four editor correctness follow-ups from waves 11–12:

1. `npm run deps -- metrics` showed one SDP violation, `editor/code` (I=0.37) → `editor/layout` (I=0.53) ×1:
   `code/codeBuffers.ts` imported `layout/store.ts` only so `openScript` could bring the Code panel forward. The
   buffers' state (tabs, unsaved text) doesn't need the panel layout.
2. Preact writes a controlled checkbox's `checked` or a select's `value` only when it re-renders (it then compares with
   the element's own value). A refused edit (an `EditResult` refusal, a read-only project's asset document, a
   validation rule) changes no state, so nothing re-renders and the control kept showing the refused choice. Wave 12
   fixed two checkboxes in the skeleton profile editor with a local helper; the same bug was in the animation graph
   editor (a parameter's Predicted flag and type, layer root and mode, chooser rows, conditions, transitions and the
   "Add a transition" select), the pose database (Position/Velocity of a bone, Mirror, normalisation), the profile
   editor's selects, the Animation window's row editor (refused under a read-only project) and the SDK's
   `ParameterCard`.
3. The state machine canvas named every priority badge "Transition N", and priorities count within each state, so
   two badges could share "Transition 1".
4. Percentage `rgba()` text was written twice (the UI control mapper's view, the subtitle display).

## Decision

1. `openScript(path, at?)` moves to `src/editor/openScript.ts`, over both the buffers and the layout: it opens the tab
   with `openScriptTab` (the buffers' own operation, `code/codeBuffers.ts`) and calls `showPanel("code")`. Every
   caller imports `openScript` from there; the buffers no longer import `layout/`.
2. One owner of reading a controlled control's change, `src/editor/widgets/controlledInput.ts`, exported through the
   SDK (`myco/editor`):
   ```ts
   takeChecked(e: Pick<Event, "currentTarget">): boolean            // the choice; the box goes back as rendered
   takeValue(e: Pick<Event, "currentTarget">, shown: string): string  // the choice; the element goes back to `shown`
   ```
   Called once per change, before the edit: an accepted edit re-renders the control with the new value (which now
   differs from the element, so Preact writes it); a refused one leaves it showing the document's value. Rule: a
   controlled checkbox, select or field whose change goes through an edit that can refuse reads it with these.
   Project settings sections keep their `refresh()` on refusal, which re-renders and already did this.
3. A transition badge's accessible name is `Transition <priority>: <source> → <target>` ("Any State" for any-state
   transitions), e.g. "Transition 1: Idle → Move"; the visible text stays the priority.
4. `formatCssPercent(rgb, alpha = 1)` in `engine/core/colorSpace.ts` (ADR 0461's colour codec) writes
   `rgba(r%, g%, b%, a)` unrounded; both callers use it.

## Alternatives considered

- **Signal or port for "bring the Code panel forward"** (the layout watches an open request) — indirect for one call
  with ~10 callers that all want the panel; a module over both is plainer.
- **Restore on refusal only** (wave 12's `if (!apply(...)) box.checked = was`) — needs every `apply` to return a
  boolean and the old value passed in; many callers' `apply`/`onApply`/`set` return void, and a read-only document
  refuses without telling. Putting the control back first works whatever the edit path returns.
- **A `Checkbox`/`Select` component** — would change dozens of call sites' markup and styling for the same effect.

## Consequences

**Positive**
- No SDP violations at the editor-folder level; `editor/code` out 7 → 6.
- Refused edits on the fixed controls show the document's value again (story plays in GraphParameters,
  PoseDatabaseEditor and ProfileEditor fail without the fix).
- Screen readers can tell transition badges apart.

**Negative / costs**
- The SDK grows by two functions (`takeChecked`, `takeValue`).
- Text and number fields with refusable edits (renames, the row editor's numbers, the pose database's ranges) mostly
  still read `e.currentTarget.value` directly; the profile editor's renames use `takeValue`. Others are follow-ups.

## Deprecates

The profile editor's local `applyChecked`, replaced by `takeChecked`. `openScript` from `code/codeBuffers.ts` (now
`openScriptTab` there; callers use `editor/openScript.ts`).

## As built

- Audited and found fine: core editor checkboxes bound to preference signals (no refusal); project settings sections
  (refresh on refusal); particles, materials and tilemaps editors (their edits don't refuse, and their controls are
  disabled when read-only); the action set view (disabled when read-only, no refusal); NodeCard's output box and
  AnimGraphEditor's output select (`setOutput` refuses only a missing node).
- Behaviour change on purpose: the fixed controls snap back to the document's value after a refused edit.
