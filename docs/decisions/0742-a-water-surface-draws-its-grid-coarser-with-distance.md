# 0742. A water surface draws its grid coarser with distance

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0072, 0663

## Context

A water surface is one grid mesh moved by its vertex shader. The tech demo's sea is 1024 × 1024 vertices over 2 km: 2.1 million triangles, drawn in full in the main pass and again in the depth write-back. In the harbour that cost about 5 ms and 2.5 ms of the GPU, nearly all of it vertices, and most triangles were smaller than a pixel. Unreal's water and HDRP's water both draw theirs coarser with distance.

## Decision

The mesh keeps its vertices and draws fewer of them (`water/waterGrid.ts`).

- **The grid is cut in blocks of 32 × 32 cells.** Each block uses every vertex, every 2nd, 4th, and so on to every 32nd.
- **A block is as coarse as 1.5 pixels of error allow.** The error is how far a straight edge can be from the waves, worked out from their greatest curvature (amplitude × wave number², summed) plus an allowance for wakes.
- **A block's sides snap to the coarser neighbour**, so there are no cracks.
- **Only the index buffer is rewritten, and only when a block's step changes.** A block keeps its step until the view is 10 % past the limit.
- **The main view chooses.** Other views (shadows, probes, previews) draw the same triangles. Blocks out of view are still drawn.

## Alternatives considered

- **A camera-centred mesh**, as Unreal and HDRP draw. Vertices slide over the waves as the camera moves, and the surface's own size and resolution lose their meaning.
- **Separate meshes per block.** More draws, and every block's material to bind.
- **A smaller `resolution` in the demo.** Near waves would lose their shape.

## Consequences

**Positive**
- Harbour: 2,093,058 → 480,208 triangles. Main pass 19.5 → 15.7 ms, depth write-back 2.5 → 0.7 ms.
- It works on WebGL2 too.

**Negative / costs**
- Normals and foam are worked out per vertex, so the far sea is a little smoother.
- A second camera near water that the main view sees from afar gets the coarse water.

## Deprecates

Nothing.

## Open questions

None.

## References

- Build log, "The main pass's GPU cost" (2026-12-14).
