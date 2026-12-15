# 0751. Parallax occlusion stops at the hit

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0691, 0732, 0743

## Context

The geometry pass took 4.3 ms in the town and hiding the paving and the house walls took away 2.8 of it. Both have height maps. Babylon's parallax occlusion reads the height at every step of its march for every pixel, 64 on Cinematic, even after it has found the surface: its read works out its own mip, which WGSL doesn't allow inside a loop that ends early. Each read was also filtered anisotropically. The main pass did it all again.

## Decision

`parallax.ts` replaces the march, in both languages:

- **It ends at the hit.** The mip is worked out once before the loop.
- **Heights are read without anisotropic filtering,** as HDRP does, at the mean of the two mips the pixel's footprint asks for.
- **At most two steps per texel the ray crosses** at that mip, between Babylon's least (4) and the tier's most. A distant wall or one seen head-on takes few.

## Alternatives considered

- **Fewer steps on Cinematic.** It would show on near paving and would keep the waste.
- **Fade parallax out with distance,** as HDRP can. The step limit already makes it cheap there, with nothing to tune.

## Consequences

**Positive**
- Town: geometry pass 4.3 → 0.9 ms, main pass 8.1 → 6.4 ms.
- Near paving and walls look the same.

**Negative / costs**
- One more piece of Babylon's shader replaced. If an upgrade changes the original, `parallax.test.ts` fails.
- The Shader Graph's Parallax Occlusion node has its own march and isn't changed.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "The town's GPU time" (2026-12-14).
