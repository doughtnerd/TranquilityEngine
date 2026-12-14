# 0743. The render pass draws into the geometry pass's depth

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** 0685 in part (the geometry pass is now jittered)
- **Related:** 0109, 0663, 0674, 0685, 0691

## Context

A camera with effects first draws a geometry pass (depth, normals, motion) and then its render pass. Each had its own depth buffer. So the render pass lit every surface it drew before a nearer one covered it. Unreal and HDRP light over the depth their prepass already drew.

TAA shifts the picture by part of a pixel each frame. Only the render pass was shifted, so the two passes' depths didn't match.

## Decision

The render pass tests and writes the geometry pass's depth buffer, and has none of its own (`addViewTargets`, `geometryPasses.ts`).

- **TAA shifts the geometry pass and its write-back too.** Motion vectors don't contain the shift.
- **Both passes' shaders give a vertex exactly the same position** (Babylon's `ForceVertexOutputInvariant`).
- **The test stays less-or-equal and depth writes stay on**, so what the geometry pass leaves out still draws correctly.
- **Hair's prepass stays**, and draws over the shared depth. The geometry pass already tests hair's alpha with the same noise.
- **The render pass keeps its own depth** when it is multisampled (the geometry pass isn't), and in the overdraw view, which has to count hidden layers.

## Alternatives considered

- **A separate depth-only prepass.** Every mesh drawn a third time for depth the engine already has.
- **An equal test with depth writes off.** Needs each mesh to be known to be in the geometry pass. Nothing was left to gain: redrawing the town's pass over its finished depth takes the same time as the pass itself.

## Consequences

**Positive**
- No hidden surface is lit. Town's main pass went from 14.7 to 8.7 ms together with 0744.
- Ambient occlusion, contact shadows and fog now line up with the picture: far ridges that were stepped are smooth.
- One depth buffer less per camera.

**Negative / costs**
- While a mesh's lit shader is still compiling but its geometry shader is ready, the clear colour shows where the mesh will be, not what is behind it.
- A material whose two passes cover different pixels would leave holes. None was found: with the clear colour set to bright magenta, none showed in the harbour or the town.

## Deprecates

Nothing.

## Open questions

None.

## References

- Build log, "The main pass's GPU cost" (2026-12-14).
