# 0636. Plugin drags follow the press through the SDK, and a project switch clears the Studio route

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0133, 0174, 0226, 0231, 0349, 0510, 0603, 0634

## Context

Wave 30 found follow-ups in code reviewed before:

- ADR 0603 put every editor drag on `followPointer` (`src/editor/pointerGesture.ts`): only the pressing pointer, and one
  list of endings (release, Escape, a cancelled pointer, the window losing focus). Plugins import the editor only
  through the SDK (`myco/editor`, ADR 0510), which didn't offer it. So plugin drags kept their own listeners: the tile
  shape editor's point and rectangle drags ignored Escape (a point drag) and kept following after the window lost focus;
  the blend-space editor and the particle graph's block drag wrote their own listener sets without the blur ending; the
  particle graph's coalescing gesture listened on the main `window` (wrong in a detached panel window) and stayed open
  when the release never came, so later edits kept coalescing into one undo step.
- The Studio router kept the route's `asset` and `select` when another project opened (ADR 0634's open question). The
  generator screen (`followGeneratorRoute`) opened whatever generator path the route named, in a project that need not
  have it.

## Decision

**`followPress` in the editor SDK.** We will export one function and its types from `myco/editor`:

```ts
followPress(press: PointerEvent, handlers: PointerGestureHandlers, options?: PointerGestureOptions): () => void
// PointerGestureHandlers: move(e), end(how: "release" | "escape" | "pointercancel" | "blur", e?), escapes?()
```

It is `followPointer` on the press's own window (`eventWindow`, a detached panel window's own) and pointer. Plugin
drags use it instead of hand-written window or element listeners. ADR 0231's rule for drags that make one undo step
applies: only Escape reverts.

**A project switch clears the route.** `StudioRouter.clear()` drops the asset and selection and keeps the screen. It
writes no history entry, so Back doesn't lead to the old asset. `src/studio/shell/projectSwitch.ts` owns the rule for
"another project" (`sameProject`: the same file system and root, or the same sample name). `followProjectSwitch(fn)` runs
on each switch (Profiler and Take recordings close through it, `projectRecordings.ts`), and `clearRouteOnProjectSwitch(router)`
clears the route when a project closes or another one replaces it. Opening the first project (none was open: a reload,
`?project=`) keeps the route, so a reload opens the same place. A hand-off's own screen and asset come after its project
opens, so they stay.

## Alternatives considered

- **Export `followPointer` itself**: plugins would need the press's window, and the SDK doesn't offer `eventWindow`.
  `followPress` takes the press and finds the window.
- **Check membership in each screen** (the generator screen asks whether the asset is in the project): every screen
  would carry the check. Clearing at the switch covers all of them at once. A typed URL can still name a missing asset
  (see Open questions).

## Consequences

**Positive**
- Plugin drags end the way editor drags do. In the tile shape editor, Escape puts a dragged point or a rectangle being
  drawn back, and the window losing focus ends the drag.
- The particle graph's gesture ends on a lost focus and follows the press's window.
- A project switch no longer leaves the last project's asset in the Studio route.

**Behaviour changed on purpose**
- Tile shape editor: a cancelled pointer used to throw a point drag or rectangle away. Now it keeps it, like a release
  (ADR 0231: only Escape reverts). An Escape during a rectangle drag cancels it and leaves the rectangle tool, as before.
- Blend-space editor: losing focus mid-drag puts the sample back, as Escape and a cancelled pointer already did. Losing
  pointer capture no longer ends the drag (the window's listeners still hear the release).
- Particle graph block drag: Escape cancels it (it used to be left to the graph, which cleared the selection).
- Wave 30 also fixed these, each with a test that fails without its fix:
  - The clipboard's paste check is per copier (by payload format): a graph copy that failed no longer makes a node paste
    ignore newer node text.
  - `renameLayout` refuses, with a status message, when one of the layout's copies is in a read-only project. Before,
    the rename left the old file and name beside the renamed copy (or, when the project held the only copy, renamed
    nothing but changed the active layout).
  - Detached windows: `mainClosing` resets on `pageshow` with `persisted`.
  - The World's query row buffers are weakly keyed (`WeakMap`). A replaced system's query and an engine system's inline
    `_query([...])` array (new each call) no longer stay in the map. The inline arrays used to add an entry every frame
    until the next script swap.

**Negative / costs**
- One more `myco/editor` export to keep stable.

## Deprecates

Hand-written pointer listener sets in `TileShapeEditor.tsx`, `BlendSpaceEditor.tsx` and the particle `GraphEditor.tsx`
(removed).

## Open questions

- A typed URL or a stale hand-off can still name an asset the open project lacks. The generator screen doesn't check
  that the asset is in the project.

## As built

- `src/editor/pointerGesture.ts` (`followPress`), re-exported by `src/editor/sdk/index.ts`; test `src/editor/sdk/followPress.test.ts`;
  guide `docs/wiki/guide/plugins.md`.
- `src/studio/shell/route.ts` (`clear`), `src/studio/shell/projectSwitch.ts`, `projectRecordings.ts`, `src/studio/main.tsx`; test in
  `src/studio/shell/shell.test.ts`.
- `src/editor/clipboard.ts` (+ `clipboard.test.ts`), `src/editor/layout/savedStore.ts` (+ `savedStore.test.ts`),
  `src/editor/layout/detached.ts` (+ new `detached.test.ts`), `src/engine/core/worldData.ts` (checked by reading: what it
  fixes is garbage collection, which no public interface can see).
