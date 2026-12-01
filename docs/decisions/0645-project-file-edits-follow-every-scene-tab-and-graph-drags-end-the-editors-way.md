# 0645. Project file edits follow every scene tab, and graph drags end the editor's way

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0148, 0228, 0259, 0534, 0603, 0618, 0620, 0636

## Context

A second review of the plugin SDK, the shared graph editor and the widget kit (wave 32) found four defects.

- `editProjectFiles` (behind `editor.assets.rewrite`, asset moves and deletes, and settings-name renames) gave the
  active scene tab's document the change as an undo step, but treated every other open tab (ADR 0026: its document,
  history and dirty state kept while put aside) as a plain file: it wrote the file underneath the tab and left the tab's
  document as it was. Coming back to the tab showed the old contents, and saving it overwrote the change.
- The graph canvas's own drags (`startPointerDrag`: group titles, note bars, the Worlds graph's pan; `startBoxSelect`)
  listened on the pressed element for move and release only. A cancelled pointer or a window losing focus left a drag
  open (the box drawn, items drawn where they were dragged), and Escape didn't end them. ADR 0603 gave the editor one
  list of endings; graph drags were its listed gap.
- `createNodeDrag` kept the positions of the previous node drag: a drag that crossed the threshold and was released
  before its first position update committed the old drag's positions again (after an undo, nodes jumped back), and an
  xyflow-aborted drag (the node removed mid-drag) never ended, leaving the items drawn at their drag positions.
- The graph keyboard block selected the copies Ctrl+D made and cleared the selection on Cut and Delete even when the
  file is read-only and the document refused the edit, so the selection held items the graph lacks or lost its own.
  Ctrl+D on nothing copyable cleared the selection.
- `SliderField`'s and `ColorField`'s number boxes kept the typed text when the edit didn't change the value (a refused
  edit, or a typed value clamped to the one held: typing 7 at the slider's maximum showed 7).

## Decision

- **Scene tabs.** `editProjectFiles` and `projectFileUsers` take the scene tabs, one per path, the active one first
  (`openScene`, then `openScenes`). No tab's file is written; each tab whose document the edit changes takes it as one
  undo step labelled with the edit's label and is reported as `"<path> (unsaved)"`. A tab put aside has no nodes in the
  Editor World, so only its document changes; its nodes are built from it when it's shown. Prefab instances follow a
  changed prefab in the active tab as before. `editor.assets.rewrite`'s contract says so (additive: same names).
- **Graph drags.** `startPointerDrag` and `startBoxSelect` follow the press with `followPress` (ADR 0603, 0636).
  Escape ends a pointer drag at offset 0 (no change) and puts a box's selection back; a release, a cancelled pointer or
  a lost focus keeps what was done (ADR 0231's rule).
- **Node drags.** Each `createNodeDrag` drag starts with no positions (`onDragStart`), ends once, and ends on xyflow's
  abort too (`updateNodePositions(…, false)` with no stop after it). `useGraphSelection` commits nothing for a drag with
  no positions.
- **Read-only keys.** `useGraphSelection` changes the selection after Duplicate, Cut and Delete only when the file is
  editable (the edit still goes to the document, which says why it refuses); a Duplicate that copies nothing keeps it.
- **Number boxes.** Both boxes read their text with `takeValue` (ADR 0534): the box shows the value again, and an
  accepted new value re-renders it.

## Alternatives considered

- **Write open tabs' files and reload the tabs** — would drop each tab's unsaved edits and history, which ADR 0026 keeps.
- **Refuse a rewrite while a tab put aside would change** — blocks renames for no reason; the active tab already
  takes such changes as an undo step.

## Consequences

**Positive**
- A move, rename or `assets.rewrite` reaches every open tab the same way; no tab saves over a changed file.
- Graph drags end the same four ways as every other editor drag.

**Negative / costs**
- A tab put aside becomes dirty when an edit changes it (as the active one does): saving it keeps the change.
- Escape now ends a graph group, note or pan drag (before, it was ignored until release).

## Deprecates

Nothing.

## As built

`src/editor/projectFileEdits.ts` (`sceneTabs()`), `src/editor/sdk/project.ts` (contract text),
`src/editor/graph/canvas.tsx`, `src/editor/graph/xyflow.ts`, `src/editor/graph/selection.ts`,
`src/editor/widgets/valueControls.tsx`. Tests: `src/editor/sdk/assetsRewrite.test.ts`, `src/editor/graph/canvas.test.ts`,
`src/editor/graph/selection.test.ts`; stories `valueControls.stories.tsx` (UnchangedValue) and
`ShaderGraphPanel.stories.tsx` (ReadOnlyKeys, Duplicate keeps the selection). The node-drag fix has no headless test
(xyflow's drag needs d3 pointer events on a laid-out DOM); it was checked against `@xyflow/system`'s `XYDrag`: the
threshold-crossing event sets `lastPos` to the pointer, so its own update is skipped and a release right after it
reached `onDragStop` with the previous drag's map.
