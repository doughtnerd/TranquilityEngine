# 0749. See-through and moving draws are played back too

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0395, 0732, 0734, 0735, 0737, 0748

## Context

Since 0737 an opaque draw that is last frame's is played back without running Babylon. Counting the draws that still went through Babylon in the tech demo's harbour gave 95 a frame with the lit (PBR) material, at 50 to 90 µs each. The 400 played back cost about 7 µs each. The 95 were:

- **42 see-through draws** (ropes, trails, canvases, lamp glass), in the geometry and main passes: transparent lists weren't played back at all.
- **About 14 for the townsfolk's bodies**, which move: a new place counted as a new draw.
- **About 18 for glass** that refracts.
- **The rest** lead their view, or have a material that doesn't state its values (water, skin, eyes, hair, graphs).

In the town, decals went through Babylon as well. Their plugin hands every decal over each frame, and the renderer wrote them all to the GPU again whether they had changed or not.

## Decision

- **Transparent lists are played back as opaque ones are**, in Babylon's back-to-front order. A material that wants a depth pre-pass still goes through Babylon.
- **A mesh that only moved keeps its draw.** Its matrix is uploaded to the buffer the draw reads, and last frame's matrix where the pass draws motion vectors. A mesh that turns inside out (a negative scale) is recorded again.
- **Stamps cover more materials:** refraction, translucency, and a depth function or depth write of the material's own.
- **Decals are written to the GPU only when they changed.**
- **Each check is made once.** A mesh's buffers are part of its stamp, read once a frame. The state a pass starts from is compared once a list.

**Fixed on the way:** a material given exactly the colours of the one bound before it could keep its old ones on the GPU.

## Alternatives considered

- **Play particle draws back too.** There are about 25 a frame, at 45 µs. Their view values are written per draw, so they would first need the shared view block (0737). Worth doing if drawing matters again.
- **Draw moving meshes as instances.** The townsfolk have six materials between seven bodies, so it would save one draw.

## Consequences

**Positive**
- Lit draws through Babylon: 95 → 22 a frame in the harbour, 39 → 10 in the town.
- Harbour frame −2.9 ± 0.6 ms, paired against 0748.
- Town JavaScript 28.4 → 26.9 ms.

**Negative / costs**
- The town's frame time didn't change (0.0 ± 0.5 ms): JavaScript is no longer what limits it there.
- `replayedDraws.ts` now also relies on how Babylon sorts transparent lists and binds motion matrices. Check both on each Babylon upgrade.

## Deprecates

Nothing. It extends 0737, whose costs listed glass and transparent draws as still going through Babylon.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "Drawing JavaScript" (2026-12-14).
