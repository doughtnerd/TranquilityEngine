# 0736. Passes take a mesh's instances as one group

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0542, 0732, 0733, 0735

## Context

Before each pass, Babylon walks every mesh of the pass's list: is it ready, which level of detail, is it masked by layer, which queue does it draw in. In the tech demo's harbour view the cameras' list holds 1,458 meshes, of which 1,393 are instances of only 204 meshes. The walk took about 5 ms a frame over all passes. The instances of one mesh draw together, so Babylon works out the same answers for each of them, in each pass.

Keeping the camera passes' lists from the last frame outright saved 4 to 6 ms in the harbour view and nothing measurable in the town. That is the most this could save there.

## Decision

- **One instance answers for its mesh.** `render/babylon/instanceGroups.ts` wraps `ObjectRenderer._prepareRenderingManager` on WebGPU. It gives Babylon a list with one instance of each mesh, then adds the others to the instances that mesh draws in the pass.
- **A camera's list is grouped once a frame**, for all the passes that share it. A list a pass chooses for itself (shadow cascades, the hair prepass) is grouped for that pass.
- **Instances that could be answered for differently are not grouped.** If one is on another layer, mirrored, outlined, shows its bounding box, is kept out of the scene depth or draws at half resolution, all instances of its mesh go through Babylon one by one. So do meshes with Babylon's own levels of detail.

## Alternatives considered

- **Keep each pass's list while it is the same as last frame's.** It saves more for a still camera, but the list changes every frame when the camera moves, and in the harbour view it already did with a still one.
- **Thin instances for static meshes.** Babylon would see one mesh instead of hundreds, but each instance would lose its own culling, lightmap placement and fade.

## Consequences

**Positive**
- Harbour 51.0 → 49.4 ms, switched on and off within one page over four launches; the same test on the old build differed by up to 0.5 ms. The more instances a view has, the more it saves.
- Frames with it on and off differ no more than two frames of one build do.

**Negative / costs**
- No measurable gain in the town (42.4 → 42.3 ms), whose lists are shorter.
- An instance enabled, disabled or moved to another layer between two passes of one frame over the same list is seen only in the next frame.
- A new per-mesh rule in a pass's `customIsReadyFunction` has to be added to `alike`, or one instance answers for others that differ.
- It relies on more of Babylon's internals, to check again on each upgrade.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "Instances as one group" (2026-12-14).
