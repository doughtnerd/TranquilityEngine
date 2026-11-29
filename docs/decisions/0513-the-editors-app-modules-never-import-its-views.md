# 0513. The editor's app modules never import its views

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0059, 0083, 0237, 0318, 0341, 0349, 0506, 0507

## Context

`npm run deps -- metrics` listed 14 mutual dependencies among the editor's folders and root modules. Nine were app
modules at `src/editor/`'s root importing a view in `src/editor/ui/` that also imported them back: actions asked
`ui/ConfirmDialog.tsx`, `ui/NewScriptDialog.tsx`, `ui/dialogState.ts` or `ui/input/inputDialogIntent.ts`; the session
mounted `ui/PlayStats.tsx`'s play tools and took `ui/ScenePanel.tsx`'s viewport elements; `uiViewStrings.ts` read a type
from `ui/localisation/textFit.ts`. Several of these "views" were models (signals, a pure calculation) that only lived in
`ui/`. Five more were root pairs: `createMenuTree.ts`↔`menuBar.ts` (the `MenuEntry` type), `nodeInsertion.ts`↔`prefabs.ts`
(`wouldNest`), `playMode.ts`↔`state.ts` (types), `editorProjectWatch.ts`↔`session.ts` (`reloadScripts`), and the session
and the Studio hand-off ↔ `launcher/` (the `Bus` and the editor window's side of the Projects window).

## Decision

We will keep one direction: **views (`editor/ui/`) depend on app modules (models, actions, the session); app modules
at the editor's root never import a view.** `src/editor/appImports.test.ts` enforces it for root `.ts`/`.tsx` files
(static, side-effect, re-export and dynamic imports), except the wiring files that put the two together: `main.tsx`
(the entry), `corePanels.ts` (built-in panels and settings sections), `assetKinds.builtin.ts` (built-in asset kinds and
their lazily loaded views) and `testing.ts` (the test harness). Stylesheets and images under `ui/` aren't modules and
don't count.

How app code reaches a view without importing it:

- **A dialog's question is a model.** `dialogRequest.ts`: `dialogRequest<Q, A>(dismissed)` returns
  `{ current: ReadonlySignal<Q | null>, ask(q): Promise<A>, answer(a) }`. `confirm.ts` (`confirmInEditor`,
  `ConfirmOptions`, `ConfirmResult`, `confirmRequest`) and `newScriptRequest.ts` (`askNewScript`, `newScriptRequest`)
  are built on it; `ui/ConfirmDialog.tsx` and `ui/NewScriptDialog.tsx` read `current` and call `answer`.
- **Models move out of `ui/`.** `dialogState.ts`, `inputDialogIntent.ts`, `textFit.ts` and `viewportElements.ts` live at
  the root.
- **The entry passes the view in.** `session.setPlayViewTools(mount)`; `main.tsx` hands it `ui/PlayStats.tsx`'s
  `mountPlayTools` when the layout loads.
- **Root pairs move the shared piece down or pass a callback:** `menuEntry.ts` (`MenuEntry`, `SEPARATOR`),
  `prefabNesting.ts` (`wouldNest`), `PlayOptions.scene` typed as `{ path, doc }`, `startProjectWatch(project, reloadCode)`
  and `applyProjectChanges(project, changes, reloadCode?)`, `eventBus.ts` (`Bus`, `tauriBus`) shared by
  `launcher/handoff.ts` and `studioHandoff.ts`, and the editor window's side of the Projects window moves from
  `launcher/editorWindow.ts` to `desktopEditorWindow.ts`.

With the cycles gone, `session.ts` splits along its seams: `editorOpening.ts` (what the start screen, File menu and
Projects window open: `openProject`, `pickProjectLocation`, `openPickedProject`, `openTestProject`, ending in the
session's `loadProject`) and `codeFiles.ts` (`saveCodeFile`, `saveScript`, `openScriptExternally`, which reload through
the session). Both depend on the session; it depends on neither.

## Alternatives considered

- **Re-export the moved names from their old `ui/` paths** — keeps importers unchanged but leaves two paths per name and
  hides the direction; importers were updated instead.
- **A global dialogs registry keyed by id** — more indirection than two typed questions need.
- **Exempt the session from the guard** — it was the biggest offender (five view imports); passing the play tools in
  costs one setter.

## Consequences

**Positive**
- Editor mutual dependencies 14 → 0; `editor/ui` incoming folders 19 → 4 (`main.tsx`, `corePanels.ts`, `assetKinds.builtin.ts` and `editor/stories`).
- `session.ts` 426 → 303 lines, fan-out 45 → 37.
- The studio and launcher import `confirmInEditor` from `editor/confirm.ts` and the bus from `editor/eventBus.ts`, not
  from the editor's UI folder.

**Negative / costs**
- More small root modules. The play view's tools are mounted only once `main.tsx` has set them (before the layout
  renders, so before Play can be pressed).
- No behaviour change was intended. `dialogRequest`'s `current` holds the caller's question object (the confirm dialog
  used to copy it), so asking the same options object again while it shows keeps the checkbox's state.

## Deprecates

`ui/ConfirmDialog.tsx`'s `confirmInEditor`/types, `ui/NewScriptDialog.tsx`'s `askNewScript`, `ui/ScenePanel.tsx`'s
`viewportElements`, `menuBar.ts`'s `MenuEntry`/`SEPARATOR`, `prefabs.ts`'s `wouldNest`, `launcher/handoff.ts`'s
`Bus`/`tauriBus`, and the session's opening and code-file functions: moved (above), old exports removed.

## Open questions

- `assetKinds.builtin.ts` still imports `ui/localisation/stringsKind.ts` (an asset format, a model) statically; it is a
  wiring file, so the guard allows it, but the format could move out of `ui/`.

## References

- `src/editor/appImports.test.ts`, `npm run deps -- metrics` (editor folders).
