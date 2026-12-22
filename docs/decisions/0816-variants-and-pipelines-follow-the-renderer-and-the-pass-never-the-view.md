# 0816. Variants and pipelines follow the renderer and the pass, never the view; the warm-up asks every pass

- **Status:** Accepted (2026-12-22: the owner asked in chat for the engine to follow Unreal's design here, to build it,
  and to patch Babylon where it works against that); amended by 0817 (a load's warm-up draws once its passes are settled); amended by 0820 (§6: GI and the many-lights pass are part of the mesh passes' key)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0080 and 0698: what the warm-up draws and when it draws again; 0542 §3 and 0544: when
  renderers batch per view; 0691: the subsurface and hair prepass warm-up calls; 0710: warm-up draws are not size-culled;
  0779: where a split pass's lists come from)
- **Related:** 0010, 0075, 0080, 0108, 0542, 0544, 0616, 0691, 0698, 0699, 0710, 0779, 0785, 0815

## Context

ADR 0699 decided that shader variants follow the scene and the tier, not what is in view. ADR 0815 applied it to the
decal buffer. A tour of the tech demo on its Low tier (editor play mode, an integrated GPU, 2026-12-22) then logged 13
variants compiled mid-play, where the run before 0815 logged about 135. They came from five places where something
the view does still decided a shader, a batch or a list:

1. **A camera's projection was a shader switch.** Babylon 9.32 sets `CAMERA_ORTHOGRAPHIC` or `CAMERA_PERSPECTIVE` on
   every material from the scene's active camera (`PrepareDefinesForCamera`). None of its shaders reads either, and
   none of ours. When the arcade's orthographic render-texture camera woke, each material it prepared compiled again.
2. **A view's blended lists were made before the view was culled.** Babylon's `scene.render()` reads every object
   renderer's list while it looks for the main one, before the graph runs. `QueueLists` filled on first read, once a
   frame, so each view's decal and blended lists came from the previous frame's cull, and on the first frame of a
   rebuilt graph from the whole scene. That frame the arcade camera prepared every blended mesh in the village.
3. **How renderers batch followed whether a view was drawn.** The mesh feature drew through per-view thin batches only
   when `prepareViews` had run since the last sync. The tour has no camera for its last two seconds (198 s to 200 s), so
   for one frame every renderer was re-keyed to an instance of its own, and back: other batches, other variants
   (`-THIN_INSTANCES`), and all of it again in the shadow maps. A World's first sync did the same.
4. **Warm-up draws were culled like the scene's.** The warm-up (0080, 0698) draws each item as a tiny hidden mesh in
   front of the camera. A sun map's caster-size threshold (0710) dropped it; a point or spot light's range, cone and
   face tests dropped it unless the light reached that point. Shadow-depth shaders compiled when a real caster first
   entered a map.
5. **Skinned meshes had no warm-up item.** `warmSet` collected mesh renderers, particles, decals and the rest, never
   `engine.SkinnedMeshRenderer`, so a character's first draw compiled its shader: skinning is a compute step (0806), so
   the shader has no bone switches, but the draw has its own vertex layout and is never instanced, which no static warm
   mesh matches. The townsfolk's materials, set by prefab instance overrides on that component, were therefore never
   seen either (overrides themselves were read correctly).

One more is suspected, not confirmed: the first warm-up batch can draw before the scene's first decal batch exists, so
under a geometry pass without the normal target, and nothing drew it again when the target arrived. Subsurface
scattering and hair's prepass each had a call of their own for this (`subsurfaceRuns`, `hairPrepassRuns`); the decal
buffer had none.

**How Unreal avoids these** (its documentation, and as far as we know its source): PSO precaching asks every mesh pass
a component could render in for the pipelines it would need, from the component's data, when it loads, so visibility
never hides a case; a skinned mesh is another vertex factory under the same rule; projection is view data; the
G-buffer and DBuffer layouts are project settings; each view runs its own visibility; instancing does not depend on
views. Unity records the graphics states a play session used and replays them (`GraphicsStateCollection`), which our
warm recording (0616) already resembles.

## Decision

We will hold to one principle, and where Babylon works against it we will patch Babylon: **what a renderer compiles
and how it batches is decided by the renderer and by the passes of the frame, never by which cameras exist, where they
look or what they drew last frame.** The rules that follow from it:

**1. A camera's projection is view data.** The Babylon patch makes `PrepareDefinesForCamera` set nothing. A material
has one shader under a perspective and an orthographic camera.

**2. How a renderer batches is its own.** The mesh feature batches per view (auto batches draw thin, 0544) while the
World runs the visibility stage: from the World's first sync, and through frames that prepare no view. A frame without
a camera changes nothing.

**3. A warm-up draw is drawn by every pass that could draw its renderer.** No visibility rule applies to it. Warm
meshes are marked (`warmDraws.ts`: `markWarmDraw`, `isWarmDraw`) and every cull asks that one question: sun maps list
them whatever their size, cascade or view; point and spot maps list them in every face whatever the light reaches,
without redrawing a face that was kept. Real casters are culled as before.

**4. Every kind of renderer gives warm-up items from its saved data**, with the values the scene gives it, a prefab
instance's overrides included. A renderer kind without a warm item is a bug. Skinned mesh renderers get one
(`WarmSkinnedMesh`): from the saved scene (`warmSet`), from a live World (`liveWarmContent`, found by type id so the
engine doesn't import the plugin) and from the recorded warm file (0616). The Animation plugin's skinning feature draws
each through the backend play uses, so layout and materials match by construction, and into the shadow maps when it
casts.

**5. Every list a view's pass draws from is made from that view's own cull of the same frame.** `QueueLists` is
refilled when the view's cull task has run and makes nothing on read. A pass takes the cull task, not a bare list, so
it cannot be handed a list without what dates it.

**6. The warm-up follows the passes that draw meshes.** `meshPassesKey(plan)` names the first view's mesh-drawing
passes and their targets (the geometry pass's textures, MSAA, the DBuffer, hair's prepass, the render pass's second
target under subsurface scattering, the blended passes split from it). When it changes, everything warmed so far is
warmed again under it. This one rule replaces `subsurfaceRuns` and `hairPrepassRuns` and covers the decal buffer. A
tier change still warms everything again by itself.

**7. The report credits a shared shader to every material that draws with it** (already on master): materials with the
same switches share one effect, and the editor's variant report compared a new variant only with what the first of
them had drawn.

**We keep the warm-up as hidden draws** rather than a pass-by-pass collector, as the form of Unreal's precaching that
fits Babylon: there the pipeline's state (vertex layout, blend, depth, target formats, sample count) is set by the draw
path itself, so the draw is the one place that knows it. Rule 3 gives the draw Unreal's coverage. See the alternative.

## Alternatives considered

- **A collector that never draws** (Unreal's literal design): each pass reports the pipelines a renderer's data needs,
  and they are created with `createRenderPipelineAsync`. It needs each pass's state written a second time, beside the
  draw that sets it, and kept in step with Babylon's draw path on every upgrade. Not chosen now; it is the open question
  with the largest gain, because it would also end the 15-second load deadline's wait for hidden draws.
- **Warm the orthographic variants too.** Twice the main-pass shaders for any project with an orthographic camera, for
  a switch no shader reads.
- **A `dbufferRuns()` call beside the others.** A third call of the same shape, and the next pass would need a fourth.
- **Keep the fallback to instances and warm both instancing modes.** Twice the variants in every pass, and the
  re-keying of every renderer on a frame without a camera stays.
- **Add the tech demo's materials to the scene's `settings.preload`.** It hides the cases in one sample; a preloaded
  material is warmed on an instanced sphere, which a skinned mesh's draw does not match.

## Consequences

**Positive**
- An orthographic camera, a second view waking, a frame without a camera and a World's first frame no longer compile or
  re-batch anything.
- Shadow-depth pipelines for every light type are made while the warm-up draws, for lights on, off or parked (0699).
- A new pass that draws meshes, or a new target on one, is covered by rule 6 without a call of its own.
- Blended and decal lists are a frame fresher in every view.

**Negative / costs**
- **Nothing here was run on a GPU.** Each rule has unit tests on Babylon's NullEngine; the tech demo's tour was not run
  with them.
- The Babylon patch is one more hunk to carry across upgrades (`patches/@babylonjs+core+9.32.0.patch`).
- Rule 6 warms everything again on each change of the mesh passes, which is many hidden draws at the background speed,
  and the variant report is silent while they are pending. The layouts are meant to be steady (0699, 0815).
- Rule 3 adds each warm item to every shadow map's list while it warms.
- Rule 2: a World that starts the visibility stage mid-play (its first `LODGroup`) still switches every auto batch to
  thin once.

## Deprecates

- `PipelineReadiness.subsurfaceRuns` and `hairPrepassRuns` (removed; rule 6).
- The mesh feature's "per view while `prepareViews` ran since the last sync" rule (removed; rule 2).
- `QueueLists` filling on read, and `ScenePassOptions.objects` (now `cull`).
- Babylon's `CAMERA_ORTHOGRAPHIC` and `CAMERA_PERSPECTIVE` material switches (patched out).

## Open questions

- **A collector that never draws**, with asynchronous pipeline creation (the first alternative). It needs a spike on a
  GPU.
- **The warm-up's 15-second deadline on Low** (259 draws and 98 pipeline compiles were pending at it in the measured
  run). Not addressed here.
- **Gaps the shadow work found and left:** off lights' maps are not drawn during background variant batches
  (`drawUndrawnShadows` follows the load warm-up only); a split point map's mover pass (min blend) is never warmed;
  virtual shadow page draws place warm casters by page under a per-frame cap; a kept cascade draws a still-warm caster
  only when it redraws.
- **Skinned renderers:** no blended, keyword or probe-copy variants are warmed for them; a material preloaded on its own
  is still warmed only on a static sphere; decals are not in a live World's warm content.
- **Views other than the first.** Warm meshes sit in front of the first view; a render-texture camera's passes (other
  target formats) are not warmed.
- **Lists still not per view:** the DBuffer's decal boxes, the cluster late pass's carriers, and the shadow tasks'
  caster lists read while a graph builds.
- **The first `LODGroup` mid-play** (rule 2's cost): whether auto batches should draw thin in every World.
- **The suspected first-batch case** (Context) is covered by rule 6 if it is real; it was not confirmed.
- **The tour's two seconds without a camera** are left in the sample: with rule 2 they are harmless.

## References

- Unreal Engine, "PSO Precaching": https://dev.epicgames.com/documentation/unreal-engine/pso-precaching-for-unreal-engine
- Unity, "Introduction to PSO tracing and warming": https://docs.unity3d.com/Manual/shader-pso-introduction.html
- Code: `patches/@babylonjs+core+9.32.0.patch` (`PrepareDefinesForCamera`); `src/engine/render/babylon/meshes.ts`
  (`perView`); `src/engine/render/babylon/warmDraws.ts`, `shadowCulling.ts`, `localShadows.ts`;
  `src/engine/render/babylon/scenePasses.ts` (`QueueLists`); `src/engine/render/passPlan.ts` (`meshPassesKey`),
  `src/engine/render/babylon/pipelineReadiness.ts` (`meshPasses`); `src/engine/render/babylon/warmUp.ts`
  (`VariantReport`); `src/engine/scene/warmUp.ts` (`WarmSkinnedMesh`, `warmSkinnedOf`), `src/engine/render/liveWarmContent.ts`,
  `src/plugins/animation/runtime/features/skinning/` (`warm`, `warms`, `describe`).
- Tests: `src/engine/tests/cameraProjectionVariant.test.ts`, `src/engine/render/babylon/meshes.test.ts` ("the mode
  doesn't follow the views"), `src/engine/tests/queueListsViewCull.test.ts`, `src/engine/tests/babylonShadowCulling.test.ts`,
  `src/engine/tests/babylonLocalShadows.test.ts`, `src/engine/render/babylon/shadowPasses.test.ts`,
  `src/engine/tests/passPlan.test.ts`, `src/engine/tests/pipelineReadiness.test.ts`, `src/engine/tests/warmUpChecks.test.ts`.
