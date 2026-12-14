# 0738. The render scene is kept from frame to frame and follows changes

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0108, 0542, 0544, 0545 (stage 2), 0696, 0733, 0737

## Context

This is the second half of 0545's stage 2. Each frame, the mesh feature worked out every `MeshRenderer`'s meshes, materials, lightmap and probe again, then put every drawable into every view's list again. In the tech demo's harbour view this took about 4.5 ms, nearly all of it for objects that were as they had been the frame before.

## Decision

- **A renderer is synced again only when something it's drawn from changed.** `BabylonMeshes` keeps what each renderer was last synced from: its fields, its node's `tVersion` and layer, and a version for its model and material, which is worked out once a sync for all renderers that share them. One that only moved takes its new matrix.
- **Each view's lists stay in the batches.** `MeshBatches` passes keep their drawables. A renderer is taken out and listed again only when a view's result for it (hidden, level or fade) or its casters' level differs from what it was listed with.
- **Only passes that were touched are uploaded.**
- Renderers that draw with a Babylon mesh of their own, that fade, or that are tinted by a debug view are listed every frame, as before. So is everything in the editor's scene view.

## Alternatives considered

- **Every renderer's state in ECS typed arrays, with Babylon fed from those.** 0545 describes this. The component fields would need change signals they don't have. Comparing them costs about 1 µs a renderer, and most of what typed arrays would save was already saved by keeping the results.
- **Dirty flags set by the components.** A field assigned by a script has no setter today, so a change could be missed.

## Consequences

**Positive**
- Paired in one run against 0737: town 34.5 → 31.7 ms, harbour 35.6 → 33.5 ms (the harbour's noise was larger than its gain). Choosing what the views draw went from 1.7 to 0.4 ms.

**Negative / costs**
- A new input to what a renderer draws has to be added to `Synced`, or a change to it is missed.
- Instances in a batch are ordered by when they were made, not by renderer order.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "Kept render scene" (2026-12-14).
