# 0693. The Babylon frame graph is composed from pass-group modules that `BabylonFrame` orchestrates

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0274, 0533, 0691

## Context

`src/engine/render/babylon/frameGraph.ts` was the biggest file in the repository (1,411 lines, `npm run deps -- metrics`;
39 Babylon module imports, 22 local ones). It held five custom frame graph task classes (screen UI draw, editor overlay, 2D
lights, depth write-back, scene renderer), the scene-depth registry and its eight exported lookups
(`requestSceneDepth`, `sceneDepth`, `sceneDepthBehind`, `keepOutOfSceneDepth`, `lights2DTextures`, `lowResDepth`,
`contactShadowMask`, `hasSceneFrame`), submesh release after split passes, cascade culling, and `BabylonFrame`, whose
~780 lines built every camera's passes inline (targets, culling, geometry pass, write-back, 2D lights, contact shadows,
volumetric fog, render and transparent passes, half-res particles, SSGI, SSR, TAA, exposure, AO, depth of field, motion
blur, bloom, chromatic aberration, finish, FXAA) and updated their values each frame in one long method.

ADR 0691 (accepted) adds a `subsurface` pass after the render pass and before SSGI/SSR. Added to this file, it would grow
it further and mix one more concern into `viewTasks` and `update`. ADR 0533 composed the renderer itself from focused
parts; the frame graph was left whole. ADR 0274's pass plan already decides each camera's passes; only their building
was in one place.

## Decision

We will split `frameGraph.ts` into modules that each own one group of passes or one concept, with no change of
behaviour, task names, task order or public names:

- **`cameraView.ts`:** `CameraView` (a camera's input to the frame) and `viewSize(view, engine)`, its drawing-buffer size.
  Importers (`cameraRig.ts`, `viewVisibility.ts`, `BabylonRenderer.ts`) import it from here.
- **`sceneDepthRegistry.ts`:** what render code holding only the Babylon scene asks of its frame graph: the eight
  lookups above, their types (`SceneDepth`, `SceneMask`, `SceneDepthRequest`), the meshes kept out of or written back
  into the scene depth (`keptOutOfSceneDepth`, `writtenBack`, `hasWriteBacks`), and a port, `SceneFrame`, which
  `BabylonFrame` implements and registers with `registerSceneFrame(scene, frame)`. The registry depends on no frame code,
  so there is no cycle. Importers (particles, decals, water, fog, effects, the lit 2D and contact-shadow materials) import
  from here.
- **`shadowPasses.ts`:** `ShadowRequest`, `addShadowTask(graph, request, i, camera, casters)` and
  `updateShadowTasks(tasks, requests, expander)` (filter, bias, cascade reach and per-cascade caster culling).
- **`geometryPasses.ts`:** `addViewTargets` (colour, depth and their clears, the geometry pass's depth buffer),
  `addGeometryPasses` (cull task, geometry pass, ADR 0663's depth copy and write-back task) and `wrapSceneDepth`.
- **`lights2DPass.ts`:** a camera's 2D light textures, their task, and `wrapLights2D` (ADR 0399).
- **`scenePasses.ts`:** the render pass and, given `splitTransparent` (ADR 0675's volumetric fog), the opaque/transparent
  split with its submesh release.
- **`screenSpacePasses.ts`:** SSGI, SSR and TAA with their shared camera-cut detector; `add…` and `update…`.
- **`postChain.ts`:** exposure metering, AO, depth of field, motion blur, bloom, chromatic aberration, the finish pass and
  FXAA; `addPostChain` and `updatePostChain`.
- **`canvasLayerTasks.ts`:** the screen-UI draw task and the editor-overlay task.
- **`frameGraph.ts`** keeps `BabylonFrame`: the rebuild key, build and retry (ADR 0641), the per-view lookups, and
  `viewTasks`, which calls each group in order and wires their outputs (contact shadows, volumetric fog and half-res
  particles stay inline there, as they are already built by their own modules).

Rules that follow:

- Each builder takes the graph, the scene if it needs it, and a small options object of exactly what it reads (camera,
  size, plan, upstream textures, shadow tasks, callbacks); none receives `BabylonFrame`. Each returns its tasks and its
  output texture, and its per-frame update takes those tasks and the `CameraView`.
- No re-export shims: callers import from the module that owns the name.
- A new pass group (ADR 0691's `subsurface`, in `subsurfacePasses.ts`) is a new module of this shape, called from
  `viewTasks` between the half-res particles and `addScreenSpacePasses`.

## Alternatives considered

- **Keep one file and only move the task classes out.** Removes ~250 lines, but `viewTasks` and `update` would still
  hold every pass group, and 0691 would add to both.
- **A shared "view build context" object handed to every builder.** Less typing per call, but each builder could reach
  everything (a god context); explicit options show each group's real inputs.
- **Re-export the moved names from `frameGraph.ts`.** Callers would not change, but every importer of a lookup would
  keep depending on the whole frame; the importers were few (13 files), so they were updated.

## Consequences

**Positive**
- No file over 466 lines (`frameGraph.ts`, now 13 Babylon imports); the largest new module is 220 (`geometryPasses.ts`). A pass group's
  build and per-frame update sit together.
- Render code that only needs the scene depth or a mask depends on the 175-line registry, not on the frame graph.
- 0691's subsurface pass, and later passes, land as their own module.

**Negative / costs**
- Ten files instead of one; following a camera's passes means reading `viewTasks` and then the group modules.
- `BabylonRenderer.ts`'s fan-out rises by one (43 → 44) as it imports `CameraView` from `cameraView.ts`.
- `babylonWater.test.ts` spies on `sceneDepthRegistry`'s namespace instead of `frameGraph`'s.

## Deprecates

Nothing removed. `frameGraph.ts` no longer exports `CameraView`, `ShadowRequest`, `SceneDepth`, `SceneMask`,
`SceneDepthRequest`, `Lights2DTextures` or the eight lookups; they moved to the modules above, with every importer updated.

## Open questions

- `viewTasks` still builds contact shadows and volumetric fog inline (a few lines each, over modules that already own
  them); they could move into a "before the render pass" group if more passes join them.

## References

- `src/engine/render/babylon/frameGraph.ts`, `cameraView.ts`, `sceneDepthRegistry.ts`, `shadowPasses.ts`,
  `geometryPasses.ts`, `lights2DPass.ts`, `scenePasses.ts`, `screenSpacePasses.ts`, `postChain.ts`, `canvasLayerTasks.ts`
- Tests: `src/engine/tests/babylonFrame.test.ts`, `renderTextures.test.ts`, `babylonWater.test.ts`,
  `babylonLighting.test.ts`, `babylonLights2D.test.ts`, `volumetricFog.test.ts`, `contactShadows.test.ts`,
  `lowResParticles.test.ts`, `particleFogOutput.test.ts`
