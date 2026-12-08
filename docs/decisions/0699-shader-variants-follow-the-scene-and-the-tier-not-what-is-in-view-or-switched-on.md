# 0699. Shader variants follow the scene and the tier, not what is in view or switched on

- **Status:** Accepted, amended by 0700 (a parked point or spot light keeps its shadow map)
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0053, 0080, 0691, 0697, 0698

## Context

ADR 0698 made the tech demo's Play load meet its 15 s deadline. Playing its tour afterwards, with the background variants
given two minutes to finish, still logged 205 "wasn't warmed up" lines (`[myco] … drew a shader variant that wasn't
warmed up`), almost all at once as the camera reached the village. Bursts of about 50 materials compiling together, each
mesh drawn late (WebGPU, ADR 0698 §5) or stalling the frame (WebGL2). There were three causes:

- **Skin's subsurface pass followed visibility.** ADR 0691 §2 gives the opaque pass a second target while a skin draw is
  visible, and every PBR material in the opaque and geometry passes then draws another variant
  (`PREPASS_COLOR`, `PREPASS_IRRADIANCE`, `SCENE_MRT_COUNT 2`; the geometry pass adds albedo). The first character
  in view recompiled the scene; it did again each time characters entered or left the view.
- **A shadow-casting Light that was off had no shadow map.** `BabylonLighting` keeps a Light that's off enabled at zero
  intensity so the materials it lights keep their variant (`parked`), but cleared its `shadowEnabled` and asked for no
  map. Turning it on (the tour's lanterns and the lighthouse's beams) added `SHADOWn SHADOWCUBEn` to every material
  it lights.
- **One material asset had two builds.** `AssetMaterials` keyed builds by the reference as written:
  `asset:materials/x.material.json` (scene data, the warm set) and `materials/x.material.json` (some batches) were
  two Babylon materials. The warm-up warmed the build the scene didn't draw. This was a bug and is fixed without a
  decision (`AssetMaterials.get` keys by `normalizeAssetPath`).

Unreal and Unity avoid the first two by design. Unreal's GBuffer layout is set by the project's settings and its
shading model, not by what is on screen. Unity's forward renderer (URP) turns additional-light shadows on with a global
keyword per quality level, and each light takes a slot in a shared atlas. A light coming into view or switching on picks
no new variant in either engine.

## Decision

**1. Skin's subsurface targets follow the scene, its blur follows visibility.** `SkinScene.frame` hands the frame the
subsurface input while the scene has skin and the tier runs the pass, whether or not skin is in view. `drawn` says
whether a skin draw was visible in the last rendered frame (or the warm-up draws). Without it the subsurface task skips
its blur (`prepare(null)`; the opaque image already holds the lit colour). The graph isn't rebuilt and no material
changes variant when characters come and go. Skin first appearing in a scene with none still rebuilds once, warmed by
`PipelineReadiness.subsurfaceRuns`.

**2. A shadow-casting Light keeps its shadow map while it's off.** `BabylonLighting.syncLights` asks for a map for
every shadow-capable Light (`castShadows`, a tier with shadows), on or off, and keeps its `shadowEnabled`. `ShadowRequest.drawn`
is false for one that's off, and its task is `disabled` (Babylon's empty pass): the map isn't drawn, and the light's
zero intensity leaves its shadow term unused. Turning the Light on draws the map and recompiles nothing.

**3. The warm-up draws the undrawn maps.** While the warm-up draws (`PipelineReadiness.warming`) the renderer sets
`BabylonFrame.drawUndrawnShadows`, so the maps of Lights that are off are drawn too and the warm meshes' shadow-depth
variants for those lights compile with the rest, as Unreal precaches shadow-depth PSOs for every light type a mesh can
be drawn in.

## Alternatives considered

- **Warm both subsurface layouts.** Doubles every PBR material's variants, and the switch still changes the frame graph
  each time skin enters or leaves the view.
- **Warm every subset of shadowed light slots.** One variant per combination of slots: grows with the lights. Unity's
  fixed keyword is the same idea without the combinations.
- **Drop the off light's request and keep only `shadowEnabled`.** Babylon defines `SHADOWn` only when the light has a
  shadow generator, so the variant would still change.

## Consequences

**Positive**
- The tech demo's tour logs 2 "wasn't warmed up" lines instead of 205 (e2e, Chromium, after Play's warm-up; the one left
  is a LOD crossfade variant the background warm-up hadn't reached in 120 s under software GL).
- A character entering the view, or a lantern lit at dusk, costs no compile.

**Negative / costs**
- **Subsurface while no skin is in view:** a scene with skin writes the diffuse target, and its geometry pass the albedo,
  every frame, whether or not skin is in view.
- **Off lights:** each shadow-casting Light that's off keeps its shadow map's memory (a cube map for a point light),
  undrawn.
- **During the warm-up:** off lights' maps are drawn too, while it runs.

## Deprecates

Nothing; ADR 0691 §2's "while a skin draw is visible" now applies to the blur only.

## Open questions

- A Light that only exists later (spawned) still adds its slot's shadow variant when it arrives: parked point lights carry
  no shadow map.

## References

- `render/babylon/skinMaterial.ts` (`SkinScene.frame`), `render/subsurface.ts` (`SubsurfaceFrameInput.drawn`),
  `render/babylon/subsurfacePasses.ts`, `render/babylon/frameGraph.ts`
- `render/babylon/lighting.ts` (`syncLights`), `render/babylon/shadowPasses.ts` (`ShadowRequest.drawn`, `updateShadowTasks`),
  `render/babylon/BabylonRenderer.ts`
- `render/babylon/assetMaterials.ts` (the two-builds fix)
- Tests: `tests/skinMaterial.test.ts`, `tests/eyeMaterial.test.ts`, `tests/babylonLighting.test.ts` (an off light's map),
  `tests/babylonFrame.test.ts` (skipped without a rebuild, drawn while warming), `tests/materialLibrary.test.ts`
- Unreal: GBuffer layout and PSO precaching (`FShadowDepthPassMeshProcessor` collects shadow-depth PSOs); Unity URP:
  `_ADDITIONAL_LIGHT_SHADOWS` and the additional-lights shadow atlas
