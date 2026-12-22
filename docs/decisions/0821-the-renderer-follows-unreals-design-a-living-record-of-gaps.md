# 0821. The renderer follows Unreal's design: a living record of gaps

- **Status:** Accepted, living (2026-12-22: the owner's instruction in chat. This one record is updated each time a
  gap is found or closed, instead of a new record per gap; that is the owner's exception to "accepted records aren't
  rewritten", for this record only. A gap that needs a design of its own still gets its own record, listed here.)
- **Date:** 2026-12-22 (last updated 2026-12-22)
- **Deciders:** Chris Carlson
- **Supersedes:** — (corrects 0820's account of when GI changes the materials; amends 0783 and 0784: what compiles
  their passes into a material)
- **Related:** 0080, 0616, 0698, 0699, 0783, 0784, 0816, 0817, 0818, 0819, 0820

## Context

The tech demo on an integrated GPU showed, log after log, the same kind of fault: the renderer deciding a shader, a
pipeline or a pass from what happened to be true in a frame (which camera drew, what was in view, which feature had
loaded, which pass had produced output), so that work done at load was thrown away and done again in play. Unreal's
renderer is built so that this cannot happen, and the owner's direction is to follow it wherever possible, patching
Babylon where it works against that, and to keep closing gaps until the renderer can stand beside Unreal's.

## Decision

**The rules, as Unreal has them.** A gap is a place where the renderer breaks one.

1. **A material's shader follows the material, the pass and the project's (tier's) settings**, never the view, what
   is in view, or whether a system's data is ready yet. A system that is on by the settings is compiled in from the
   first frame and reads neutral data until its own is ready.
2. **A pass's targets and layout follow the settings and the scene's content as data**, not what a camera sees or
   which feature has finished loading.
3. **Everything a scene will draw with is known from its data and compiled behind the loading screen**, which waits
   for it; nothing is compiled because a camera turned.
4. **What can be prepared at build time is** (shader code, distance fields, caches), not at load.
5. **A hitch in play is reported**, with its cause.

**Gaps**

| # | Gap | Unreal | State |
|---|-----|--------|-------|
| 1 | A camera's projection was a shader variant; batches, shadow culls and queue lists followed one view | View data is uniforms; visibility is per view | Closed: 0816 |
| 2 | A load's warm-up drew before the passes were settled, and twice | PSO precaching from data, once | Closed: 0817, 0818 |
| 3 | A load counted as ready at 15 s with shaders still compiling | The loading screen waits for precompilation | Closed: 0819, 0820 rule 3 |
| 4 | Renderers the bake left out were warmed lightmapped; play compiled silently | Precache what is drawn; report hitches | Closed: 0820 rules 1, 4, 5 |
| 5 | **GI and the many-lights pass were compiled into a material only once the pass had its first output for that camera** | Lumen is a setting; a surface's shader doesn't depend on its data being ready | **Closed here, not run on a GPU** |
| 6 | Shaders are preprocessed at every load (about 30 ms each on the measured machine) | Compiled at cook time, cached on disk | Open |
| 7 | A shadow map's light type is three shader variants per caster layout | Light type is data in the depth pass | Open |
| 8 | A camera that joins the views draws its first frame of GI and many lights from black | History is reprojected or the cut is hidden | Open |
| 9 | Lumen's scene data (distance fields) is built at load | Mesh distance fields are built at cook time | Open: not measured |

**Gap 5: what was wrong, and the fix.** 0820 said dynamic GI starts some time into play. That was wrong: GI and its
distance field are made on the first frame, and the scene's lightmaps turn off then. What came late was each pass's
first *output*. `MYCO_GI` and `MYCO_MANY_LIGHTS` were compiled into a material only while the drawing camera had
output textures from the pass (`giView`, `manyLightsView`), and a pass has none until its compute kernels have
compiled, which queue behind the load's several hundred pipelines. So the load warmed every lit material without the
passes, and when the outputs arrived every lit material compiled again as it was drawn: at once for what was in view,
and at each camera change for the rest. Shadow-casting point and spot lights changed with it (forward lights with
shadow maps first, traced by the pass after).

- **The variant follows the camera's plan.** The frame graph tells the materials each frame which cameras' pass plans
  have the gather and the many-lights pass (`setGiPlanned`, `setManyLightsPlanned`, from `planCameraPasses`). A draw
  compiles a pass in when its camera is planned for it. Until the pass's first output the draw reads black (the
  placeholder the plugins already bound for a camera that had lost a pass).
- **A pass's output arriving or going changes no material.** `setGiView` and `setManyLightsView` only keep the
  textures, which are bound at every draw.
- **What follows "a camera reads the pass" follows the plan too**: the lighting rig traces shadow-casting local lights
  from the first frame, and reflection probes' copies are left out for opaque materials from the first frame.
- **A load's lighting phase waits for each planned camera's first output**, as it waits for a probe's capture, so the
  loading screen covers the frames lit from black. 0616's stall rule bounds it if a pass never produces one.
- A pass's task sets its camera's outputs again when they were swept (the camera skipped a frame), not only when the
  pass made new textures: without them the camera's surfaces would stay black.

## Consequences

**Positive**
- On a tier with dynamic GI or many lights, the load warms the variants the scene draws, and the passes' first output
  compiles nothing. Camera changes on such a tier compile nothing for these passes.
- 0820 rule 2 (the passes in the mesh passes' key) now changes only when the plan does: a tier change, or a camera
  that can't run the passes.

**Negative / costs**
- **Not run on a GPU.** The binding of the placeholder with the passes compiled in was already used for one frame
  when a camera lost a pass; it is now used for every frame until the first output.
- Until a pass's first output, its camera's surfaces have no indirect light, or no local lights, from it. Behind a
  loading screen that is covered. In editor play mode after the load's deadline, and for a camera that joins the views
  in play (gap 8), it shows for the frames the pass needs.
- A load on a tier with these passes waits for their kernels.

## Open questions

- Gaps 6 to 9. For 6 and 9 the owner's measures from the tech demo decide the order.
- Whether a camera's sweep (`sweepStale`) should keep its outputs for a few frames, so a cut back to it reads its last
  lighting instead of black for a frame.

## References

- Code: `src/engine/render/babylon/giMaterial.ts` (`setGiPlanned`, `giOutputsPending`),
  `src/engine/render/babylon/manyLightsMaterial.ts` (`setManyLightsPlanned`, `manyLightsOutputsPending`),
  `src/engine/render/babylon/frameGraph.ts` (`planLighting`), `src/engine/render/babylon/giTask.ts`,
  `src/engine/render/babylon/manyLightsTask.ts`, `src/engine/render/babylon/BabylonRenderer.ts` (`lightingReadiness`).
- Tests: `src/engine/tests/giMaterial.test.ts`, `manyLightsMaterial.test.ts`, `babylonLighting.test.ts`.
