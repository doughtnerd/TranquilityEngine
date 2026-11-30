# 0552. The sky's turn and the scene view's framing get one owner each, and three Studio views separate their models

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0046, 0112, 0114, 0342, 0344, 0351, 0362, 0393, 0517, 0521, 0530, 0539, 0548

## Context

Master gained ~900 lines outside the architecture waves (PRs #236 camera focus for prefabs and scenes, #237 reflection
probe, sky, sun, light arrow and graph framing fixes; #235 changed no `src`). Reviewed against the architecture skill:

- Dependency direction holds: `engine/render/sunLight.ts` imports `engine/sky` (render → sky, the allowed way); the sky
  plugin reads it as it reads `worldSky`; the probe capture, RGBD encode and guards stay inside `render/babylon/`;
  `editorContext` gains a hook (`lightDirection`) rather than the icons reaching into the lighting rig.
- Copied knowledge: "the World's Environment is its first active one" in four places (`worldSky`, `sunLight`,
  `lighting`, `BabylonSky`); "the Environment's rotation turns the sky's bodies" written inline in `BabylonSky` and
  inverted by hand in `skyPlacedBySun`; the prefab framing in `sceneTabs.ts` re-wrote a box union (`spatial.ts` owns
  boxes) and both of its framing distances spelt out the orbit camera's field-of-view trigonometry; the graph's
  minimum zoom (0.2) in `frameView.ts` beside the pane's own.
- A bug: `Sky.sunDirection`, `moonDirection` and `light` ignored the Environment's rotation, which the renderer lights
  with. With a rotated Environment the component's "direction toward the sun" was off by the turn — also for a Light
  flagged sun, where ADR 0539 says the rotation doesn't move the sun off the light.
- Tests go through real interfaces (`frameView` is a pure module the canvas imports; `sceneTabs.test.ts` opens tabs).

The Studio's highest fan-out views left were `packages/index.tsx` (282 lines, fan-out 28), `mixer/MixerInspector.tsx`
(480, 27) and `samples/SamplesPanel.tsx` (490, 27). Each held its screen's actions or readouts beside its panels.
`SamplesPanel` followed the open sample only when that one row moved: moving or renaming the folder holding it (or
deleting a folder, which moves its contents up) closed it.

## Decision

**Engine and editor.**
- `engine/render/worldSky.ts` owns `worldEnvironment(world)`; every reader uses it.
- `engine/sky/skyMath.ts` owns `turnSky(settings, degrees)` (added to the north offset); `engine/render/sunLight.ts`
  adds `skyInWorld(world, settings)`, the settings in the World's frame. The renderer's sky light, `skyPlacedBySun`'s
  inverse and the `Sky` component's directions all use it.
- `engine/editor/spatial.ts` adds `treeBounds(roots)` (the box around `worldBounds` of nodes and everything under them,
  exported from `engine/editor`). `OrbitCamera` owns framing: `frame(box | null)` (centre, sphere fitted with a 15%
  margin) and `frameHeight(point, halfHeight)` (an orthographic camera's size). `sceneTabs.ts` calls them.
- `editor/graph/xyflow.ts` exports `ZOOM_RANGE`; the pane and `frameView` read it.

**Studio** (the pattern of 0517 and 0530):
- Packages: `packagesScreen.ts` (`packagesScreen()`, `PackagesScreen`, `shownPackage`, `reportFor`,
  `addPackageSelected`, `addProfileSelected`, `renamePackageEverywhere`, `renameProfileEverywhere`, `convertNow`);
  `index.tsx` keeps the panels.
- Mixer Inspector: `inspectorModel.ts` (`levelDrive`, `overrideLines`, `addSendTitle`, `fedBy`, `vcasOf`);
  `InspectorFields.tsx` (name, level, mute — one `MuteField` for buses and returns —, voice limit, bed, colour);
  `InspectorSections.tsx` (effects with overrides, sends, ducking, Used by); `MixerInspector.tsx` composes per kind.
- Samples: `libraryActions.ts` (`moveSamples`, `moveInto`, `renameSample`, `editFolderColour`, `deleteSample`,
  `deleteFolder`, `duplicateInto`, `copySample`, `copiedSample`, `sampleMeta`); `sampleLibrary.ts` gains
  `folderCrumbs` (also used by `FolderCombo`, replacing its copy), `renameSelection`, `renamedSample`, `dropFolderFor`;
  `MiniWave.tsx`. The open sample follows any move through `editor/assetReferences`' `movedPath`.

## Alternatives considered

- **Leave `Sky`'s directions in the sky's own frame and document it** — the component's doc says "towards the sun", the
  renderer lights in the World's frame, and ADR 0539 promises a flagged light's direction; one frame is simpler.
- **A framing helper in `sceneTabs.ts`** — the field of view and its trigonometry are the camera's (`viewHeight` already
  is); the selection's F-key focus can grow into `frame` later.

## Consequences

**Positive** (`npm run deps` fan-out / lines): `packages/index.tsx` 28/282 → 18/209 (`packagesScreen.ts` 17/111);
`MixerInspector.tsx` 27/480 → 12/110 (`InspectorFields.tsx` 13/176, `InspectorSections.tsx` 17/206,
`inspectorModel.ts` 9/80); `SamplesPanel.tsx` 27/490 → 19/344 (`libraryActions.ts` 17/152, `MiniWave.tsx` 4/24). No
folder edges or cycles change.

**Behaviour changed on purpose (bug fixes)**
- `Sky.sunDirection`, `moonDirection` and `light.direction` are in the World's frame, turned with the Environment's
  rotation, as the renderer lights (`sky.test.ts`).
- The Samples panel keeps the open sample open when the folder holding it is moved, renamed, or emptied by Delete folder
  (`libraryActions.test.ts`).
- A snapshot override's "base" value in the Mixer Inspector is rounded and carries the unit, as the override does
  ("base 20000 Hz"; it was the raw number) (`inspectorModel.test.ts`).

**Negative / costs**
- More files per screen, each named for its job.

## Deprecates

`sceneTabs.ts`' inline box union and framing distances, `BabylonSky`'s inline turn, `FolderCombo`'s and
`sampleLibrary`'s private crumb copies, the panels' inline actions. Removed.

## Open questions

- The Samples and Playlists screens move files with the editor's `moveAssets`/`renameAsset`, not
  `moveStudioAssets`, so with the editor holding the project they rewrite scenes and prefabs the editor owns (ADR 0341).
  `playlistFiles.followMove` has the same folder-move gap the Samples panel had.
- Breadcrumbs (`split("/").join(" › ")`) are still written inline in the Mixer's Snapshots panel, the spatial Scenes
  panel and the Profiler's run files.
- `editorIcons.ts`' `perpendicular` duplicates `plugins/physics/editor/jointMath.ts`; a shared vector helper would sit in
  `engine/core/math`.
