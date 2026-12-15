# 0750. Volumetric fog reads only the GPU particles near a froxel

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0675, 0677, 0748

## Context

Volumetric fog took 4.1 ms of GPU time a frame on Cinematic, in the town and in the harbour. Turning its GPU particle systems off left 0.4 ms. The grid has 920,000 froxels, and each read every particle of up to four systems (640 in the tech demo). A system's bounds were meant to prevent that, but an effect in world space has none, so a chimney's smoke anywhere cost every froxel.

JavaScript-run systems don't have this problem: their particles are sorted into screen tiles on the CPU (0675).

## Decision

- **A small pass sorts the particles first.** The grid is cut into cells of 8 × 8 columns by 8 slices. For each cell the pass writes one bit per particle: whether its sphere reaches the cell. It tests the box around the cell in view space, so it can list a particle too many but never miss one.
- **A froxel reads only the particles its cell lists.**
- **It's an ordinary full-screen pass into an 8-bit texture**, so WebGPU and WebGL2 run the same code. It's skipped while no GPU system feeds the fog.

## Alternatives considered

- **Bounds for world-space effects.** Unreal and Unity compute them on the GPU. That would skip far systems, but a froxel near one would still read all of it. It's still worth doing for drawing and simulation.
- **Draw each particle into the grid's slices,** as Unreal does. It needs a draw that writes to many slices, which WebGL2 lacks, and gives the same picture.
- **Skip froxels behind opaque surfaces,** as Unreal and HDRP do. Little is left to save now.

## Consequences

**Positive**
- Fog's media pass: 4.1 → 0.6 ms in the town and the harbour. The new pass takes 0.04 ms.

**Negative / costs**
- One more pass and a 960 × 32 texture per camera.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "The town's GPU time" (2026-12-14).
