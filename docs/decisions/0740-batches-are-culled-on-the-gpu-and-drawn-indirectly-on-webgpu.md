# 0740. Batches are culled on the GPU and drawn indirectly on WebGPU

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0542, 0543, 0545 (stage 4), 0710, 0734, 0737, 0738, 0739

## Context

0545's stage 4 is GPU-driven drawing on WebGPU: the CPU uploads what changed, and the GPU finds what each view draws. Until now each camera and cascade had its own copy of every instance it drew, filled by the CPU and uploaded when the camera or an object moved. Turning the camera also ran the software occlusion buffer (0543), which took 6.9 ms a frame on Cinematic.

## Decision

On WebGPU, a thin batch's instances are culled by a compute pass and drawn with indirect arguments (`visibility/gpuCulling.ts`, `babylon/gpuDraws.ts`).

- **An instance is uploaded once when it changes**, whatever draws it: matrix, last frame's matrix, lightmap placement, fade and world box.
- **The compute pass tests each listed instance** against the camera's or cascade's planes and the smallest size to draw (0710). It writes those that pass into one buffer the draws read, and their number into the draw's arguments. It's recorded into Babylon's upload encoder, so it costs no submit of its own, and it's skipped when nothing changed.
- **The main camera also tests against depth.** The geometry pass's depth becomes a pyramid (512 × 256 and down); an instance behind it everywhere is left out. The test is a frame late, as in Unreal, so a box grows by how far the camera moved, and one reaching outside the old view is drawn. `MeshRenderer.occlusion = "none"`, `Camera.occlusionCulling` and a tier whose `occlusionBuffer` is off are honoured.
- **The software buffer stays, at the Medium tier's size and triangle budget**, for a view the GPU tests. It still answers `LODGroup.visibility` and hides what isn't an instance.
- **The CPU still chooses levels** (0.09 ms), and still says whether a batch has anything to draw.
- **The CPU path stays** for WebGL2, until the shaders have compiled, and for blended materials, local lights' shadows, probe captures and the scene view.
- **Babylon is patched in two places:** a vertex buffer can start at an offset, and an indirect draw can read its arguments at one.

## Alternatives considered

- **`multi-draw-indirect`.** Still experimental in browsers, and it merges only draws of one material.
- **Levels chosen on the GPU.** Every level of every mesh would need a draw in every view, to save 0.09 ms.
- **Without the software buffer.** It would lose `LODGroup.visibility`'s "occluded" and the hiding of skinned meshes.

## Consequences

**Positive**
- With the camera moving: 45.2 → 42.2 ms (paired: −5.1 ± 3.8). Nearly all of it is the smaller software buffer.
- The harbour view draws 1,012 of its 1,369 instances in view, and a view into the town 471 of 678, in each of two passes.
- Turning the camera uploads no instances.

**Negative / costs**
- **With the camera still, nothing is gained**: harbour −0.9 ± 1.4 ms, town +1.5 ± 1.7 ms. Those frames wait on JavaScript, and a played-back draw (0737) was already free.
- `RenderStats.triangles` counts one instance for a draw the GPU culls.
- Two ways to draw a batch have to be kept working.
- The unit tests cover the lists and uploads. The shaders themselves were checked only in the browser, by reading back what they drew.

## Deprecates

Nothing.

## Open questions

- Should `RenderStats.triangles` read the counts back, a few frames late?

## References

- Build log, "Batches culled on the GPU" (2026-12-14).
- [Unreal: visibility and occlusion culling](https://dev.epicgames.com/documentation/en-us/unreal-engine/visibility-and-occlusion-culling-in-unreal-engine)
