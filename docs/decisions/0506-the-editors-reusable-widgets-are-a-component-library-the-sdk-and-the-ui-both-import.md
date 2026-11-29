# 0506. The editor's reusable widgets are a component library that the SDK and the editor UI both import

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0083, 0133, 0145, 0174, 0219, 0282, 0349, 0447

## Context

The plugin SDK (`src/editor/sdk/`, what `myco/editor` resolves to, ADR 0133) is imported by 29 editor folders and files
and by every plugin's editor half, so it has to be stable. It re-exported its building blocks (Panel, settings
controls, EmptyState, curve and gradient fields, popovers, ContextMenu, KitDialog and the rest of the kit, ADR 0349) from
`src/editor/ui/`, the editor app's busiest and least stable folder (I = 0.84, 130 outgoing dependencies): 31 file edges
from `sdk/` into `ui/`, and with them folder cycles `sdk <-> ui`, `fields <-> ui`, `layout <-> ui` and
`debugLink <-> ui`. Most of those widgets need nothing of the app; a few read the open project, the undo history or the
thumbnails.

## Decision

We will keep the editor's reusable widgets in **`src/editor/widgets/`**, a component library that depends on nothing
app-level. The SDK, the editor UI, the layout, the fields and plugins import from it; it imports none of them.

- **What lives there.** Components and their models that take what they need as props: `Panel` and its per-instance
  state (`panel/`), `settingsControls`, `valueControls`, `NumberInput`, `EmptyState`, `Chip`, `SegmentedControl`,
  `ContextMenu`, `KitDialog`, `MoveToDialog`, `TreeView`, `UndoToast`, `KeyboardShortcutsDialog`, `InfoTip`,
  `RenameField`, `FloatingPortal`, `popover`, `draftText`, `lazy`, `keyCombo`, the undo tree (`undoTree/`, with its
  layout model), the curve editor (`curves/`) and the gradient field (`gradients/`), with their CSS (`kit.css`,
  `tree.css`, `contextMenu.css`, `settingsControls.css`, `undoTree.css`, …) and their stories and tests beside them.
- **What it may import.** Preact, `@preact/signals`, the engine, `src/editor/windows/`, and a short list of pure editor
  leaf modules: `projectPath`, `fieldValues`, `panelHistory`, `editHistory`, `preferences`, `selectMode`, `colorMath`.
  Never `state`, `session`, `activeHistory`, asset documents, thumbnails, `ui/` or `sdk/`.
  `src/editor/widgets/widgetImports.test.ts` checks this, and that no `sdk/` file imports `ui/`.
- **App-bound pieces the SDK exposes are app modules, not widgets.** The ones that read app state moved out of `ui/`
  to the editor's root beside the modules they wrap: `assetPreview.tsx` (thumbnails, the open project),
  `assetPicker.tsx`, `assetDocumentFrame.tsx`, `historyPopover.tsx` (+ `historyPopoverModel.ts`), `fieldDrag.ts` and
  `inspectorSections.tsx` (the Inspector section registry).
- **Panel-local undo histories are their own module.** `panelHistory.ts` holds `UndoHistory`, `HistoryTree`,
  `providePanelHistory`, `usePanelHistory` and `focusedPanelHistory`; it depends only on the editor focus.
  `activeHistory.ts` resolves the active history and asks it first. The curve editor dialog registers its history
  through it, so it is a widget.
- **`myco/editor` names are unchanged.** `sdk/index.ts` re-exports the same names from the new paths.

## Alternatives considered

- **Move the app-bound components into `sdk/`.** The SDK would then depend on `thumbnails/` (I = 0.71) and own 700
  lines of UI that change with the app; not chosen.
- **Pass app state into every SDK component as props.** Changes the props of exported `myco/editor` components (public
  API); not chosen for this change.
- **Move the SDK's contribution registries (`contributions.ts`, `registry.ts`) out of `sdk/`.** Would break the
  remaining folder-level `sdk <-> app module` pairs (app modules read the registries; the SDK's facade wraps those
  modules), but it is a larger, separate decision; left open.

## Consequences

**Positive**
- `sdk -> ui` file edges: 31 to 0. Folder cycles removed: `sdk <-> ui`, `fields <-> ui`, `layout <-> ui`,
  `debugLink <-> ui` (editor mutual pairs 28 to 24). The file cycle `sdk/contributions.ts <-> projectSettingsModel.ts`
  is gone (the SDK takes `ProjectSettingsDraft` from the engine's settings module). The widgets are outside the
  editor's big file-level cycle.
- `editor/widgets` has I = 0.42 (8 out, 11 in); `editor/ui` loses 5 incoming folders and keeps its app role.

**Negative / costs**
- `fields -> widgets` is still flagged as stable-to-less-stable (0.22 to 0.42) because the widgets' few pure leaf
  dependencies are root files, each counted separately.
- For the same reason the SDK's outgoing count rises from 42 to 49: the one `ui` node becomes `widgets` plus the
  root modules it reached through `ui` (`assetPreview`, `assetPicker`, `assetDocumentFrame`, `historyPopover`,
  `fieldDrag`, `inspectorSections`, `panelHistory`). Its I goes from 0.59 to 0.63, but none of its targets is `ui`.
- Styles that other menus borrow (`.context-menu`) now live in `widgets/contextMenu.css`; the menu bar, the dock menus
  and the scene tabs import it.

## Deprecates

Nothing. Files moved (no shims).

## As built

- `ui/{Chip,ContextMenu,EmptyState,FloatingPortal,InfoTip,KeyboardShortcutsDialog,KitDialog,MoveToDialog,RenameField,
  SegmentedControl,TreeView,UndoToast}.tsx`, their stories, `ui/{contextMenuModel,keyCombo,moveToModel,segmentedModel,
  shortcutListModel,undoToastModel,draftText,popover}.ts`, `ui/{lazy,settingsControls,valueControls}.tsx`,
  `ui/{kit,tree,valueControls}.css`, `ui/panel/Panel.tsx`, `ui/undoTree/UndoTree.tsx`, `ui/curves/*`, `ui/gradients/*`
  → the same names under `widgets/`. `layout/instanceState.ts` → `widgets/panel/instanceState.ts`.
  `fields/NumberInput.tsx` → `widgets/NumberInput.tsx`. `historyLayout.ts` (+ test) → `widgets/undoTree/`.
- `ui/AssetPreview.tsx` → `assetPreview.tsx`, `ui/AssetPicker.tsx` (+ story) → `assetPicker.tsx`,
  `ui/AssetDocumentFrame.tsx` (+ story) → `assetDocumentFrame.tsx`, `ui/HistoryPopover.tsx` (+ story) →
  `historyPopover.tsx`, `ui/historyPopoverModel.ts`, `ui/fieldDrag.ts`, `ui/inspectorSections.tsx` → the editor root.
- New: `panelHistory.ts` (split from `activeHistory.ts`), `widgets/{contextMenu,settingsControls}.css`,
  `widgets/undoTree/undoTree.css` (rules moved out of `ui/assets.css`, `ui/worlds.css`, `ui/history.css`),
  `widgets/widgetImports.test.ts`.
