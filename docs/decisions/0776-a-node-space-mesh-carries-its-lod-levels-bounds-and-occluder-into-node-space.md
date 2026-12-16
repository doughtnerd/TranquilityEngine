# 0776. A node-space mesh carries its LOD levels, bounds and occluder stand-in into node space

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0118, 0542, 0543

## Context

ADR 0118 draws one mesh of a model (`asset:kit.glb#Part`) in its node's space when the sidecar's `pivots` is `"node"` (the default): `nodeSpaceMesh` in `scene/models.ts` runs the mesh's vertices through the inverse of its node pose. ADR 0542 later gave meshes generated levels (`ModelMesh.lods`): LOD0 plus derived meshes that share LOD0's vertex arrays, the levels' bounds and an occluder stand-in (ADR 0543) indexed into LOD0's positions.

`nodeSpaceMesh` copied the mesh with `{ ...mesh, data: nodeSpaceData }`, so `lods` came along untouched: every level above 0 still held the model-space vertices, `lods.levels[0].mesh` was the model-space LOD0, and `lods.bounds` (which the visibility stage culls and measures screen height with, `render/visibility/bounds.ts`) and the stand-in were model-space too. In the tech demo the pier sections are parts of `modular_wooden_pier.glb`, each on a node about 1 m to one side and 3 to 9 m along the pier from the kit's origin. Walking the pier, a section switching to LOD1 jumped sideways and back along the pier by its node offset, and a section whose model-space bounds left the frustum was culled while in view: "the dock disappears and shifts to the left". Tangents were also left in model space, so a turned part's normal maps were lit from the wrong side.

## Decision

We will move everything a mesh carries into node space together, as Unity and Unreal keep every LOD of a mesh in the one space the renderer's transform applies to:

- Every level shares the node-space positions and normals (as level meshes share LOD0's arrays already); `lods.levels[0].mesh` is the node-space mesh itself.
- Tangents go through the inverse pose's linear part (rotation⁻¹, then 1 / scale), their handedness flipped by a mirroring pose.
- `lods.bounds` are the node-space vertices' bounds.
- Errors (`error`, `drawError`, the stand-in's `error` and `triangleErrors`) are fractions of the bounds' diagonal; a turned box has another diagonal, so they are rescaled to keep their length in node units (divided by the pose's mean scale), and automatic transition heights stay what they were.
- A mirroring pose reverses every level's and the stand-in's winding, and the stand-in's edge neighbours follow (edges 0-1, 1-2, 2-0 become 0-2, 2-1, 1-0).

The node-space mesh is still made once per model mesh (a `WeakMap`), so level identities stay stable for batching.

## Alternatives considered

- **Draw levels with the node pose folded into the renderer's matrix** — every consumer (batches, impostors, occlusion, visibility bounds) would need to know which levels are in which space. Rejected: one space per mesh is simpler and what both engines do.
- **Generate levels after the node-space conversion** — LOD generation runs per model at import and is baked into `.mycomesh` once per model, not per reference. Rejected: twice the generation and bake work for the same geometry.

## Consequences

**Positive**
- A part's levels draw where LOD0 does and are culled by bounds that match what is drawn; the pier stays put.
- Normal-mapped parts turned in their kit light correctly.

**Negative / costs**
- One more allocation per node-space mesh with levels (the level wrappers and a bounds array); vertex arrays are still made once.

## Deprecates

Nothing.

## Open questions

- Morph target deltas are still left in model space under a turned or scaled node pose (no shipped content has one).

## References

- `src/engine/scene/models.ts` (`nodeSpaceMesh`), `src/engine/models/lod/import.test.ts`.
