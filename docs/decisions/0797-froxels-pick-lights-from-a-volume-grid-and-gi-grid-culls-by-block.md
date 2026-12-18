# 0797. Froxels pick lights from a volume light grid; GI's light grid culls by block

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends ADR 0783 §7's deviation and ADR 0784 T25's grid build)
- **Related:** 0783, 0784, 0791

## Context

Per-kernel GPU timing of Night City at Ultra (27 ms of GPU work a frame) put two light-culling costs high:

- **The many-lights froxel volume (1.26 ms).** ADR 0783 §7 had each sampling froxel walk the whole light table with
  a stride (569 lights: every 9th, 64 candidates), because the surfaces' light grid skips the air in front of them.
  Most candidates can't reach the froxel, and the few that can are scaled by the stride. This also showed as blotchy,
  too-bright fog near lights. With every light weighed (stride 1), the fog matched the new result, not the old one.
- **GI's world light grid (0.50 ms, every frame while lights move).** Each of the 16,384 cells tested all 569 lights.

Unreal's MegaLights volume picks each froxel's lights from that froxel's cell of the light grid. Unreal's light grid
and Godot's clustered builder both cull per cell only from lights that a coarser pass found reaching a wider region.
Our many-lights surface grid already works that way (coarse cells, then fine ones).

## Decision

1. **A volume light grid.** The volume kernel gets a `grid` entry dispatched before `main` in the same pass: one
   workgroup a cell of 8 × 8 × 8 sampling froxels lists, in light order (a workgroup scan), the points and the spots
   without an IES profile that reach the cell's view-space box (sphere, then cone). It lists at most 511 a cell. `main`
   walks its cell's list with the same stride rule (64 candidates at most). A light outside the list can't reach the
   froxel and weighed 0 before, so the estimator is unchanged in expectation and far less noisy.
2. **GI's light grid culls by block.** One workgroup of 64 threads handles a 4 × 4 × 4 block of cells: the lights
   reaching the block are listed first, in light order, into workgroup memory (256 at most; a fuller block tests every
   light). Each cell then tests only those, keeping the first `cellLights` in light order as before.

## Consequences

- Night City at Ultra: the volume went from 1.26 to 0.30 ms and GI's light grid from 0.50 to 0.11 ms. GPU work fell
  from 26.9 to 26.0 ms (A/B, four rounds each). The fog near lights is no longer blotchy, which changes how it looks:
  it is darker where the old stride over-scaled a nearby light.
- The volume's grid buffer is 2 KB a cell (about 2 MB at Ultra's fog grid). The volume kernel binds one more
  read-write storage buffer; the engine asks the device for its adapter's limits.
- A volume cell that more than 511 lights reach keeps its first 511.

## Alternatives considered

- **Reuse the surfaces' coarse cells for the fog:** their slabs are deep (four over the view), so far froxels would
  still weigh hundreds of lights, and the volume would depend on the surface grid's pass order.
- **Fewer spatial denoise taps (Unreal's `r.MegaLights.Spatial.NumSamples` 4, not our 12):** measured −0.1 ms GPU;
  not worth the extra noise. Kept.
