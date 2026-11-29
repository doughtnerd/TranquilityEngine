# 0550. The Assets, Hierarchy and menu bar views render, and their rules live in app modules

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0022, 0086, 0174, 0241, 0278, 0383, 0423, 0468, 0513, 0526, 0533

## Context

After wave 13 the editor views with the highest fan-out were `ui/MenuBar.tsx` (426 lines, fan-out 29), `ui/Assets.tsx`
(666, 27) and `ui/Hierarchy.tsx` (513, 26). Each held state, rules and actions beside its rendering, against the
pattern of ADR 0513/0526/0533 (app modules outside `ui/` own state, rules and actions; views render and call them).

Copied knowledge found:
- **When a node command is available** was written three times, three ways: the commands themselves
  (`whyNotCopyable`, the edit gate, the paste rule), the Edit menu (`MenuState.sceneEditBlocked`, `hasSelection`,
  `selectionInPrefab`, `pasteBlocked`) and the Hierarchy's row menu. They disagreed: the Edit menu disabled Delete for
  nodes inside a prefab instance although Delete removes them as overrides (ADR 0086) and the row menu and the Delete
  key allowed it; with only a UI view element selected, Edit's Cut and Copy were enabled and then refused.
- **A click in a list with a Shift anchor** was written three times: `assetSelection.clickSelection` (with its own
  range helper), the Hierarchy's `selectRow` and the refine list's `choose` (both on `selectionModel.rangeBetween`).
  The two `rangeBetween` copies kept a Shift anchor whose row had gone (deleted, filtered out): every later
  Shift+click selected just the row clicked, until a plain click.
- The Assets entry encoding (`folder/name` plus `/` for a folder) was rebuilt in the view for both in-place renames,
  though `assetEntry.ts` says it alone knows it; "put a key in a signal set or take it out" was written four times.
- The menu bar read the Hierarchy view module (`ui/HierarchyMenu.tsx`) for the Create items, and the About dialog's
  open signal lived in its view.

## Decision

We will keep each view's name and props and move what isn't rendering into app modules (none imports `ui/`):

- **`selectMode.ts`** gains `clickSelection(items, selected, anchor, item, { shift, toggle }) → { selected, anchor }`,
  the one list click rule (ADR 0468's module). The Assets panel, the Hierarchy and the refine list use it;
  `assetSelection.clickSelection` and `selectionModel.rangeBetween` are deleted. A Shift+click with no anchor among
  the items acts as a plain (or Ctrl/Cmd) click, so the clicked item becomes the anchor.
- **`hierarchyActions.ts`** gains `whyNotNodeCommand(id, at?)` for `cut | copy | paste | paste-child | duplicate |
  delete`: the commands' own rule (edit gate with the command's wording, then `whyNotCopyable` / the paste rule; a
  selected UI view element by `whyNotEditViewElement`). **`deleteSelection.ts`** gains `whyNotDeleteSelected()`, the
  rule `deleteSelected` itself applies (inner nodes alone go as overrides; mixed with others is refused).
- **`menuBar.ts`**: `MenuState.nodes: ClipboardReasons` replaces the four node fields; `assets` has the same shape.
  **`menuBarLive.ts`**: `liveMenuState(host)`, `liveMenus(host)` with `MenuBarHost { newProject(); assetsFocused() }`;
  it wires the editor's commands and fills both reason sets from the commands' rules. `ui/MenuBar.tsx` keeps the
  focus, keys and drawing. `aboutOpen` moves to `dialogState.ts`.
- **`hierarchyMenus.ts`**: the Hierarchy's menus as data (`createMenuItems`, `openHierarchyMenu`,
  `openUIViewElementMenu`, `openCreateMenu(x, y, owner)`, `hierarchyMenu`, `HIERARCHY_TREE`, `uiTreeKey`); its
  clipboard items use `whyNotNodeCommand`. `ui/HierarchyMenu.tsx` keeps only the component.
- **`hierarchyView.ts`**: `HierarchyView` (open sets, search filter, `shown`, `selectRow`, `selectForMenu`, `viewsAt`),
  `selectionInside`, `dropMode`, `BONE_ROW`. The tree view's adapters are their own views: `ui/HierarchyNodeRows.tsx`
  (scene and inner nodes, flags), `ui/HierarchyBoneRows.tsx`, `ui/HierarchyElementRows.tsx` (UI view elements and
  their drag ghost); `ui/Hierarchy.tsx` is the panel.
- **`assetPanel.ts`**: `AssetsView`, `showBrowser`/`markLastUsed` (the last-used panel), `isDropFolder`, the context
  menu (`assetMenu`, `assetMenuItems`, `openAssetMenu`, `openFolderMenu`), `renameInPlace`/`renameTile`/
  `renameFolderRow`, `addAssetToScene`. **`assetGestures.ts`**: `pressAsset`, `clickAsset`, `boxSelect`,
  `assetListKey`. `assetEntry.renamedEntry(entry, name)`, `assetSelection.listedSelection(listed)` and
  `signalSets.setMember(set, key, member)` hold the copied pieces. The views: `ui/Assets.tsx` (shell, grid, box,
  keys), `ui/AssetTile.tsx`, `ui/AssetFolderTree.tsx`; the views pass the panel's view state as a prop instead of a
  context.

## Alternatives considered

- **Keep each menu's own wording for node commands** — the point is that a menu says what running the command
  would; keeping three rules is how they drifted. The commands' wording wins ("select something first",
  "stop playing to cut nodes").
- **Fold the menu bar's live state into `menuBar.ts`** — that module is pure and unit-tested on a `MenuState`;
  reading signals and wiring commands is a different job.

## Consequences

**Positive** (lines / fan-out, `npm run deps`):
- MenuBar.tsx 426/29 → 270/5 (menuBarLive 170/22).
- Assets.tsx 666/27 → 283/20 (AssetTile 163/17, AssetFolderTree 48/7, assetPanel 153/14, assetGestures 98/7).
- Hierarchy.tsx 513/26 → 114/13 (HierarchyNodeRows 197/16, HierarchyBoneRows 48/8, HierarchyElementRows 94/11,
  hierarchyView 101/12); HierarchyMenu.tsx 158 → 12/2 (hierarchyMenus 142/13). No new cycles or SDP violations.

**Behaviour changed on purpose (bug fixes)**
- Edit › Delete is enabled for nodes inside a prefab instance selected on their own, as Delete and the row menu were
  (`hierarchyActions.test.ts`); Edit's Cut and Copy say "select something first" with only a UI view element selected.
- A Shift+click whose anchor row is gone makes the clicked row the anchor, in the Hierarchy and the refine list as in
  the Assets panel (`hierarchyActions.test.ts`, `selectMode.test.ts`). Ctrl+Shift+click with no anchor toggles.
- Menu tooltips and Delete's refusal use the commands' wording: mixed inner and other nodes say "can't delete nodes
  inside a prefab together with others" (status: "Can't delete: …"); a paste while playing names the edit gate
  before "nothing copied".

**Negative / costs**
- More files per panel; the menu bar's view hands `newProject` and the focus question in through `MenuBarHost`.

## Deprecates

`assetSelection.clickSelection`/`Modifiers`, `selectionModel.rangeBetween`, `MenuState.sceneEditBlocked`/
`pasteBlocked`/`selectionInPrefab`/`hasSelection`, `AssetClipboardReasons` (now `ClipboardReasons`): removed.

## Open questions

- `Hierarchy`'s and `Assets`' remaining fan-out is the editor's breadth (drag, visibility, prefabs, scripts); a
  further split would pass most of it back in.


**As built (coordinator):** the split-out `ui/AssetFolderTree.tsx` reads `docVersion` and `scriptsVersion` itself. Its props (the panel view, the project, the folder showing) stay the same while the project's folder list changes in place, and Preact signals skip drawing a component whose props are unchanged, so a new folder didn't appear in the tree (`assetbrowser.spec.ts` "the right-click menu makes folders…").
