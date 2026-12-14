# 0744. Lights that don't reach a pixel aren't worked out for it

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0079, 0688, 0707, 0222

## Context

Clustered lights (0079) are listed by screen tile and depth slice. Seen from far away a tile and slice hold many lights that don't reach a given pixel. Babylon's loop worked out the whole reflection for each, then multiplied it by a falloff of zero. In the harbour this was about 3 ms of the main pass.

The sun's soft shadow (PCSS) first searches for anything in the way with 16 samples, then filters with 32. Babylon took the 32 even when the search found nothing, and then returned "lit".

## Decision

Two patches to Babylon's shader text, with the others in `babylonShaderFixes.ts`, in WGSL and GLSL.

- **The clustered loop reads a light's position and range first** and skips the light when the pixel is out of range.
- **The cascades' PCSS returns after a search that finds nothing**, as Babylon's single-map PCSS already does.

Both give the same result as before. The first applies only with glTF falloff, which the engine's materials use and which is zero past the range.

## Alternatives considered

- **More tiles or depth slices.** More memory and more work to fill them, for a looser test.
- **Also skipping lights behind the surface or outside a spot's cone.** Measured: no further gain.

## Consequences

**Positive**
- Main pass redrawn with and without the range test: harbour 10.5 → 8.5 ms, town 9.9 → 9.5 ms.
- The PCSS change: town's lit meshes 6.7 → 6.2 ms. No gain in the harbour.

**Negative / costs**
- Two more patterns to check at each Babylon upgrade. Their tests fail if the text changes.

## Deprecates

Nothing.

## Open questions

- Area lights have no range, so every pixel works out all three (0.8 ms in the town).

## References

- Build log, "The main pass's GPU cost" (2026-12-14).
