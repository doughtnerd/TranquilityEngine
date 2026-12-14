# 0746. A cascade's sources outlive the time between its redraws

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0396, 0542, 0663, 0738, 0740, 0741

## Context

A CPU profile of the tech demo showed shadow-cascade source meshes being built all the time. Since ADR 0741 a cascade's still casters are drawn again only every 240 frames, about 8 seconds at 30 frames a second. The mesh batches threw a pass's sources away after 3 seconds without a draw. So about once a second one cascade found its sources gone and built about 190 meshes in one frame. Each also had its vertices read back to work out bounds nothing uses.

That frame took 130 to 290 ms: a visible hitch.

The same profile showed smaller work repeated for no reason every frame.

## Decision

- **Cascade sources and their queries are kept 30 seconds without a draw** (`CASCADE_RETAIN_SECONDS`, `meshBatches.ts`). Other passes keep their 3 seconds. 30 seconds covers 240 frames down to 8 frames a second.
- **A cascade no caster of a batch reaches gets no source for that batch.**
- **Babylon doesn't work out a cascade source's bounds.** Only the cascade's own list holds it, after culling.

And, where the same answer was worked out every frame:

- **A line or trail is built and uploaded only when its points, widths, colours or look of its shape changed.**
- **What probes capture is asked for when one captures.** `FeatureSyncContext.probeMeshes` is a function. A mesh's layer is looked at once, when the mesh is new.
- **A water height is found to 5 micrometres and finished along the surface's slope** instead of summing the waves once more.
- **`Math.hypot` is gone from the loops over every group, point and line.** It allocates.

## Alternatives considered

- **Redraw a cascade's still casters more often than sources expire.** Draws shadows nobody needs, to keep a cache warm.
- **Never expire cascade sources.** A light or a camera that went would leave its meshes for the batch's life.

## Consequences

**Positive**
- The slowest 1 % of frames: 136 and 171 ms before, 42 and 44 ms after in the harbour; 170 and 294 before, 45 and 51 after in the town.
- Mean frame time, paired: harbour −3.4 ± 1.8 ms, town −2.7 ± 2.5 ms.

**Negative / costs**
- All cascades' sources exist at once, not only the recently drawn. They share vertex buffers, but each has its own index buffer.
- The typical (median) frame gains only about 1 ms of JavaScript.

## Deprecates

Nothing.

## Open questions

None.

## References

- Build log, "JavaScript time" (2026-12-14).
