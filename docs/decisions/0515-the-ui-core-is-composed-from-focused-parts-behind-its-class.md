# 0515. The UI core is composed from focused parts behind its class

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0076, 0385, 0422, 0426, 0427, 0428, 0429, 0432, 0434, 0449, 0505

## Context

`src/engine/ui/UICore.ts` was the biggest file in `src` (2219 lines, 26 imports). One class did eight jobs: mirroring a World's UI components into entries and layout nodes, passing fields to Taffy, measuring text, reading the computed layout (boxes, clips, transforms, filters, inline runs, atomic inline boxes, draw and hit order), working out scroll state and scrollbars, publishing `canvases()`/`elements()` with change detection, hit-testing for the pointer and the editor, editing `contentEditable` text, and routing the pointer and keyboard with all of its gesture state. Each job read the others' private fields. The flex keyword lists were copied between `components.ts` (field choices) and the core (validation), the "point into an element's own frame" expression was written out eight times, and the Node text estimate's 0.55 em was spelled in three places.

## Decision

We will keep `UICore` as the one class callers use (its interface, `UICoreLike` and `UICoreDriver`, is unchanged) and make it compose focused modules beside it in `engine/ui/`, each taking what it needs as constructor parts or parameters:

- `coreEntries.ts` — the `Entry`/`CanvasEntry`/`Placement`/`ClipStep` shapes and the pure walks over them (`up`, `pathOf`, `scrollChain`, `pickScroller`, `handlerOf`, `hittable`, `directionOf`, `toLocal`, `inClips`, `onDrawnBox`, `withClip`, `drawnBounds`, `localClip`…).
- `coreTree.ts` — `UIEntryTree`: `entries`, `canvases`, `rebuild(world, tree, release)`, `remove(c)`.
- `coreProperties.ts` — `applyCanvas(canvas, width, height)`, `applyProperties(entry)`, `gutterOf`, `SCROLLBAR_WIDTH`.
- `coreText.ts` — `UITextMeasure(host, atomSizes)`: `runWidth`, `measureText`, `layoutRuns`, `updateRun`, `measureNode`.
- `coreScroll.ts` — `scrollOf(e, client, bl, bt, text, settle)` and snap areas; `ScrollSettle` is how the routing core snaps again and writes offsets back (null in a passive core).
- `corePlacement.ts` — `UILayoutReader`: `layoutAtoms`, `readLayout(canvas, tree)` (with inline placement, paint order and hit order).
- `coreResults.ts` — `UILaidOut`: `publish(world, canvases, editingOf)`, `version`, `canvases`, `elements`, `screens`.
- `coreHitTest.ts` — `UIHitTester`: `hit`, `canvasPoint`, `pickAll`, `pickCanvases`, `cornersOf`.
- `coreEditing.ts` — `UIEditableText`: `state`, `editableOf`, `indexAt`, `begin`, `end`, `check`, `shownOn`.
- `corePointer.ts` — `UIPointerRouter`: `route(raw, world, keys, interactive)`, `noteScrolls`, `holdsScroll`, `forget`; it owns the press, hover, click and gesture state.
- `layoutKeywords.ts` — the flex keyword lists and `oneOf`, used by both `components.ts`'s field choices and `coreProperties.ts`.

`layout.ts` exports `ESTIMATED_CHAR_EM` for the Node estimate. None of these is a contract for other domains: they are the UI core's internals.

## Alternatives considered

- **Leave it whole** — the jobs are separable (each needs a handful of the others' values), and every change to routing or scrolling meant reading 2000 lines.
- **Split by ADR wave (0426, 0427, 0429…)** — the waves cut across jobs; a split by job gives each module one reason to change.
- **Move the parts into a subfolder** — `ui/core/` would read like `engine/core`; flat `core*.ts` files sit next to the class that composes them.

## Consequences

**Positive**
- `UICore.ts` 2219 → 297 lines, 26 → 21 imports (11 outside its own parts); the largest part, `corePointer.ts`, is 554 lines.
- One list of flex keywords, one `toLocal`, one 0.55 em constant.
- Two bugs fixed, each with a test in `engine/tests/uiCoreParts.test.ts`:
  - An atomic inline box (an inline block, a control) on an `rtl` text didn't inherit the text's `direction`: `directionOf` walked layout parents only, and an atom's node is a root. Its row now lays out right to left (and its scrollbar gutter takes the left side), as CSS's inherited `direction` does.
  - The editor's `cornersOf(...).layoutPoints` for an inline run or atomic inline box ignored the text's transform (its parent frame), because it read `parent` instead of the element events go up through.

**Negative / costs**
- Parts receive callbacks into each other (the settle function, the release hook); the wiring lives in `UICore`'s constructor.

## Deprecates

Nothing.

## Open questions

- `coreResults.ts`'s change check doesn't compare `filter` or `backdrop` (as before): see the implementation-status row.

## References

- As built: `src/engine/ui/UICore.ts`, `src/engine/ui/core{Entries,Tree,Properties,Text,Scroll,Placement,Results,HitTest,Editing,Pointer}.ts`, `src/engine/ui/layoutKeywords.ts`.
- Tests: `engine/tests/uiCoreParts.test.ts`, and every existing UI core test (`uiCore`, `uiInlineText`, `uiInlineRuns`, `uiTransforms`, `uiFilters`, `uiScrollSnap`…).
