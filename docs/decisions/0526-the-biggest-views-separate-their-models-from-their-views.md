# 0526. The biggest views separate their models from their views

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0032, 0034, 0046, 0048, 0228, 0347, 0382, 0513, 0517

## Context

Wave 11's largest view files each held several jobs: `editor/ui/WorldsPanel.tsx` (1096 lines, fan-out 24) held the
graph's node and arrow maths, the link rules, the live-link merge and the node-position cache beside every panel part;
`studio/screens/spatial/SceneView.tsx` (1070) wrote every plan label, read the audition its own way and drew the plan,
the overlays, the height strip and the side view; `studio/screens/spatial/spatialScreen.ts` (854, fan-out 41, the
highest of a non-barrel studio file) held the state, the scene files, the player and the attenuation actions;
`plugins/materials/editor/ShaderGraphPanel.tsx` (1056) held graph edits (a node added from the search, Custom Function
port edits, keyword text) inside its views.

Copied knowledge found:

- Whether a World renders was written three ways: the engine (`renders ?? !server`, ADR 0034, the user guide), and in
  the Worlds panel's badges, its Renders default and `lobbyLinks` as "only the first World renders" (wrong).
- "Muted by hand" (silenced while nothing is soloed) four times in the Scene view; "plays a sound" twice beside
  `sceneEdits.soundOf`; the side view's plan-to-screen x beside `viewTransform.toScreen`/`toPlan`; the heights readout
  twice; "motion while playing" six times.
- A group's frame (margin and title room around its members) copied between the Shader Graph and the Particle Graph.
- A dynamic port's type as a float three times around the node search (`firstInputFor` only checks texture against
  number, so the conversion was never needed).

## Decision

We will keep each big view's state, rules and actions in model modules tested directly, and render them from views that
take props and call actions (the pattern of 0513 and 0517):

- **Worlds panel.** `editor/worldsGraph.ts`: `worldNodes`, `nodePlaces`, `endName`, `whyNotLink`, `drawnLink`,
  `viewBadges`, `rendersDefaultText`, `mergeLiveLinks`, `liveLabel`, `graphArrows`, `placeArrows` (fan-out and pills),
  `projectTickRate`. `editor/worldsNodePositions.ts`: `nodePositionsOf`, `storeNodePositions`, `renameNodePosition`.
  Views: `WorldsPanel.tsx` (layout), `WorldsGraph.tsx`, `WorldsDetails.tsx`, `WorldsLinks.tsx`, over
  `worldsPanelEdit.tsx` (`PanelState`, `edit`, `Problems`). `engine/core/bootstrapTopology.ts` gains
  `wantsToRender(config)`, the one render rule; the Engine and the editor use it.
- **Spatial screen.** `spatialScreen.ts` keeps the state and the edits; `sceneFiles.ts` (open, route, new, rename,
  duplicate, delete, folders), `spatialAudition.ts` (the player, solo, mute, Play all, Listen here), `soundActions.ts`
  (sound picker, attenuation, Make it 3D, rolloff, occlusion curves), `sceneKind.ts` (the document kind).
  `planText.ts`: labels, `heardOf`, `mutedByHand`, `playsSound`, `motionNow`, `auditionText`, `heightText`,
  `edgeCursor`, `planWords`; `elevation.heightAxis`. Views: `SceneView.tsx` (toolbar, palette, viewport gestures),
  `PlanLayers.tsx`, `PlanOverlays.tsx`, `HeightViews.tsx`, `useElementSize.ts`.
- **Shader Graph.** `shaderGraph/graphEdit.ts` gains `addSearchedNode`, `fitsPending`, `PendingWire`,
  `whyNotFunctionPortName`, `addFunctionPort`, `renameFunctionPort`, `setFunctionPortType`, `removeFunctionPort`,
  `keywordNameFrom`, `keywordValuesFrom`; `firstInputFor` takes a dynamic type. Views: `ShaderGraphPanel.tsx` (canvas
  and previews), `ShaderGraphToolbar.tsx`, `ShaderNodeView.tsx`, `ShaderNodeSearch.tsx`, `ShaderGraphSide.tsx`. The
  editor graph layer gains `groupFrame(members)` (SDK, through `editor/graph`), used by both graph panels.

## Alternatives considered

- **Trim the files without new models** — the jobs and the copied rules would stay; nothing new would be testable.
- **One module per panel holding all its maths** — the Worlds graph's link rules and positions, and the Spatial plan's
  labels and the screen's files, change for different reasons; each got its own module.

## Consequences

**Positive** (lines / fan-out, `npm run deps`):
- WorldsPanel.tsx 1096/24 → 96/14 (WorldsGraph 424/14, WorldsDetails 254/9, WorldsLinks 129/5, worldsGraph.ts 197/4).
- spatialScreen.ts 854/41 → 229/17 (spatialAudition 242/15, sceneFiles 171/15, soundActions 211/16, sceneKind 45/4).
- SceneView.tsx 1070/17 → 329/17 (PlanLayers 226/13, PlanOverlays 119/8, HeightViews 290/14, planText 157/11).
- ShaderGraphPanel.tsx 1056/11 → 416/13 (ShaderGraphSide 378/4, ShaderNodeView 163/7, ShaderGraphToolbar 131/4).

**Behaviour changed on purpose (bug fixes)**
- The Worlds panel follows the engine's render rule: every World not tagged `server` renders unless it says no (badges,
  the Renders default "default (yes)" / "default (no: it's a server)", and every drawing start-up World joins a lobby);
  it said only the first World renders, and Spawnable Worlds never (`worldsGraph.test.ts`).
- Renaming a World onto another World's name no longer overwrites that World's stored graph position; renaming back puts
  both where they were (`worldsGraphPositions.test.ts`).
- A Custom Function's input can't take an output's name, nor an output an input's: WGSL refuses a parameter and a `var`
  of one name, and the panel only checked the port's own side (`graphPanelEdits.test.ts`).

**Negative / costs**
- More files per panel; each is named for its job. `ShaderGraphPanel.tsx`'s fan-out rose by two (it now composes its
  views).

## Deprecates

The panels' local copies: `WorldsPanel`'s `endName`/`whyNotLink`/`mergeLiveLinks`/arrow maths and position cache, the
Scene view's label helpers and `axis`, both graph panels' group-frame maths. Removed.

## Open questions

- `ShaderGraphPanel.tsx`'s `GraphEditor` still wires the canvas, selection, find and previews together (416 lines); its
  preview renderer loop could become a hook if another graph wants node previews.

## References

- `npm run deps -- metrics` before and after (wave 11).
