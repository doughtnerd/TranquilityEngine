# 0773. A ribbon is lit from the camera's side, and an upright one keeps its sides by the camera's right

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0396 (amends: the ribbon's lighting), 0757 (amends: the side rule near upright)

## Context

In the tech demo the crane's hook rope (a `LineRenderer` with the double-sided `rope_line` material) flashed between
lit and dark as the hook swayed. ADR 0396 points a camera-facing ribbon's normal at the camera; ADR 0757 then turns
the across vector so side +1 is towards world up. Turning it mirrors the ribbon's triangles, so whether the camera sees
the front or the back face depends on the view and the line's direction. A double-sided material asset has Babylon's
two-sided lighting on, which turns the normal round on a back face (`pbrBlockNormalFinal`): every time the ribbon
showed its back face its normal pointed away from the camera and the sun lit it from behind, dark.

For a near-upright line, 0757's "towards world up" is the up vector with the line's own direction taken out, which
points against the line's lean: as a hanging rope sways through upright it swaps sides every swing, so the turn (and
with it the face, the lighting and the texture's V) flipped back and forth.

## Decision

We will:

1. Turn two-sided lighting off on every material that carries the ribbon plugin (`MycoRibbonPlugin` does it when it is
   added, so material copies and clones keep it). A ribbon's normal already faces the camera from either face; it is
   never turned round for the back face.
2. For a line within 30 degrees of upright (`|direction.y| > 0.866`), turn side +1 towards the camera's right (the view
   matrix's first row) instead of world up. A swaying rope keeps its sides; the texture no longer turns over each swing.
   Lines further from upright (bunting, mooring lines, rails) keep 0757's rule. Both GLSL and WGSL paths do it.

## Alternatives considered

- **Shade the ribbon as a cylinder** (the normal blended from the camera direction to the across vector by side), as a
  tube-shaped Niagara ribbon does. It changes every ribbon's look (bunting, trails), so it wants a per-line option; not
  needed to stop the flashing. Left for later.
- **Give the vertex shader the back-face sign and pre-flip the normal.** The vertex shader would have to predict the
  winding from the side orientation, the mesh's side orientation and the world matrix's handedness: fragile.
- **Smooth blend between world up and the camera's right.** Any continuous blend of two references cancels somewhere and
  flips there; a hard switch at 30 degrees puts the one remaining flip where lines rarely sit.

## Consequences

**Positive**
- A ribbon's lighting depends only on its normal (the camera direction), not on which face is seen.
- A hanging rope keeps its texture's sides while it sways.

**Negative / costs**
- A line that crosses 30 degrees from upright still swaps its sides there (texture only, no lighting change).
- A ribbon material can no longer use two-sided lighting (it had no use: its normal faces the camera).

## Deprecates

0757's fallback to world +X for an exactly upright line (the camera's right covers it).

## Open questions

- A per-line "tube" shading option (cylinder normals) for ropes and cables.

## References

- `src/engine/render/babylon/ribbonPlugin.ts`, `src/engine/tests/babylonDecalsAndRibbons.test.ts`
- Babylon `ShadersInclude/pbrBlockNormalFinal` (the two-sided normal flip)
