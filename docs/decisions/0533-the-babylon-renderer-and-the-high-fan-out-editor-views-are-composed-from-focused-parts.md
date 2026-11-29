# 0533. The Babylon renderer and the high fan-out editor views are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0128, 0129, 0130, 0154, 0276, 0356, 0433, 0513, 0526

## Context

After wave 11 the highest fan-out non-barrel files were `engine/render/babylon/BabylonRenderer.ts` (916 lines, fan-out
41), `editor/ui/localisation/LocalisationPanel.tsx` (300, 34), `editor/ui/Inspector.tsx` (725, 32) and
`editor/ui/input/InputDialog.tsx` (608, 28).

- The renderer did several jobs: build the scene's services, mirror the World's cameras into Babylon (pose, projection,
  view offset, pixel snap, the frame plan's cameras and views), keep the render feature slots and ask every one of them
  things in loops (sync by phase, warm items, drawn nodes, casters, loaded/settled, UI core, release, diagnostics), plan
  and draw the frame, the editor hooks and thumbnails.
- The Localisation panel held the ignore-file IO, the export download, the import, the fit check, the gathering and three
  copies of "refused → say so; not writable → say so; capitalise the undo label" beside its tabs.
- The Input dialog held its history per project, its view of the project's files, and every set, context and file edit
  inside the component.
- The Inspector held seven views (node, several nodes, scene settings, id field, tags, prefab bar, missing components,
  component card with its Worlds menu and drag reorder) in one file; its models already lived outside it.

Copied knowledge found: the Studio's tables (`studioOwnedTables` over `f.endsWith(".lines.json") || f === "audio.json"`)
and the strings-file-as-JSON read, each twice (panel and Localise control); `".input.json"` beside
`INPUT_CONTEXT_EXTENSION`; a component's display name written nine times under two rules; "same component" (type and
index) five times in the Inspector.

## Decision

We will compose each of these from parts that own one job, keeping callers' names:

- **Renderer.** `render/babylon/cameraRig.ts`: `BabylonCameras({ scene, renderTextures, pixelGrid })` with `syncAll`,
  `babylon(c)`, `has`, `release`, `frameCameras(world, full)`, `viewCameras(world)`, `view(plannedView)`.
  `render/babylon/featureSet.ts`: `RenderFeatureSet(builtIn, plugged, host)` with `syncPhase`, `warm(set, alive)`, `fit`,
  `beforeFrame`, `casters`, `loaded`, `settled`, `holdingFirstFrame`, `uiCore`, `release`, `describe`, `drawn(meshOf)`,
  `diagnose(out, features)`, `dispose`; `PluginFeature` and `loadPluginFeatures` move there (importers updated).
  `BabylonRenderer` keeps its class and methods: it builds the services, plans and draws the frame, and holds the editor
  and thumbnail hooks. No Babylon type leaves the adapter.
- **Localisation panel.** `ui/localisation/localisationActions.ts`: `stringsWrites(project, accessOf)` (one guard for
  table, key-change and translation writes), `downloadExport`, `applyImport`, `checkTextFit`, `gatherFiles`,
  `openReportRow`, `ignoredText`/`readIgnored`/`dismissText`. `projectStrings.ts` gains `tableAccessOf(project)` and
  `stringsFileJson(project, path)`, used by the panel and `UIViewLocalise.tsx`; `localisationData.ts` gains
  `namesStudioTables(path)`, the one rule for which files name the Studio's tables. `ExportChoice` moves to
  `exchangeModel.ts`.
- **Input dialog.** `editor/inputDialogEdits.ts` (an app module, ADR 0513): `inputDialogHistoryOf(project)`,
  `inputDialogView(project, history)`, `inputDialogEdits(project, history, view, ui)` where `ui` is
  `{ say, toast, select, shownKey, renaming }`, `contextUsersIn`, `keyOfSet`. The view keeps the selection, the toasts,
  the panel-history adapter and the layout; `ui/input/InputListEntry.tsx` holds the list entry.
- **Inspector.** `ui/ComponentCard.tsx` (card, Worlds menu, drag reorder, header actions), `ui/NodeSections.tsx` (id
  field, tags, prefab actions, missing components), `ui/SceneSettings.tsx` (read-only note, scene settings); `Inspector.tsx`
  keeps the target switch, bone, node and multi-node views. `editor/componentNames.ts`: `componentTitle` (card titles:
  built-in namespaces dropped), `componentShortName` (messages: any namespace dropped), `sameComponent`; every editor copy
  uses it.

## Alternatives considered

- **Split the renderer's frame (`render`, the preview inset) into a third part** — it reads the cameras, features,
  readiness, lighting, frame graph and fog together; moving it would pass most of the renderer in. It stays.
- **One display-name rule for components** — the card shows `particles.ParticleSystem` while messages say
  `ParticleSystem`; choosing one changes visible text. Both rules now live in one module, named for where they apply.

## Consequences

**Positive** (lines / fan-out, `npm run deps`):
- BabylonRenderer.ts 916/41 → 648/38 (cameraRig 215/9, featureSet 209/11). Its fan-out stays high because it is the
  adapter's composition root: it builds ~20 services.
- LocalisationPanel.tsx 300/34 → 180/24 (localisationActions 166/24).
- InputDialog.tsx 608/28 → 308/14 (inputDialogEdits 339/20, InputListEntry 74/1).
- Inspector.tsx 725/32 → 180/21 (ComponentCard 274/17, NodeSections 191/8, SceneSettings 88/6).

**Behaviour changed on purpose (bug fixes)**
- A line table named with a different case (`Ch1.Lines.json`) now makes its string table the Studio's, as the audio data
  reads it (`isLineTablePath`); the panel and the Localise control matched `.lines.json` case-sensitively and let the
  editor write it while the Studio held the project (`projectStrings.test.ts`).
- The Input dialog's new set ids (New action set, New set from a mapping, Duplicate) come from the sets the dialog lists,
  queued writes and renames included; they read the project's files, so a second new set made before the first file's
  write landed, or after renaming a set to `game.New`, took a taken id (`inputDialogEdits.test.ts`).

**Negative / costs**
- More files per view. The Localise control's table access now reads the Studio's lock at render, not at the click (it
  re-renders when the lock changes).

## Deprecates

`BabylonRenderer.ts`'s exports `PluginFeature`/`loadPluginFeatures` (moved to `featureSet.ts`), `ExchangeView.tsx`'s
`ExportChoice` (moved to `exchangeModel.ts`), the local name helpers in `componentEdits`, `liveEdits`, `overrideWriter`,
`runtimeInspect`, `componentField`, `RuntimeInspector` and `AddComponentMenu`. Removed.

## Open questions

- `ComponentCard`'s rules (removable from which nodes, toggleable, the Worlds badge) could become a model with tests of
  its own if another view needs them.

## References

- `npm run deps -- metrics` before and after (wave 12).
