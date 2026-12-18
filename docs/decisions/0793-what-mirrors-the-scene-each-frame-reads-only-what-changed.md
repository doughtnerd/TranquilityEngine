# 0793. What mirrors the scene each frame reads only what changed

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0542's membership fill and 0784 §2's feed)
- **Related:** 0542, 0737, 0784, 0791, 0792

## Context

After ADR 0792 the Night City bench at Ultra was main-thread bound: about 34 ms a frame against 30 ms of GPU. A CPU
profile put two per-frame walks over every renderer near the top: the visibility stage's membership fill (about 2.2 ms:
each group's members' meshes, transform versions and heights) and the distance field's feed (about 1.5 ms of self time:
every `MeshRenderer`, its mesh and its transform version). Night City has some 8,800 groups; on a steady frame almost
none of them change.

Unreal keeps its render-side copies current from dirty marks: a primitive's `MarkRenderTransformDirty` and
`MarkRenderStateDirty` queue it, and the render thread updates only the queued ones. `core/changeLog.ts` and
`MeshRenderer._changes` already follow that pattern for the mesh sync.

## Decision

1. **The World logs the nodes whose transform moved** (`World._moved`, a `ChangeLog<number>` of 16,384, pushed where
   `markTransformDirty` bumps `tVersion`).
2. **A model load that starts or settles bumps a counter** (`modelLoadVersion()` in `scene/models.ts`): what
   `meshesIfLoaded` returns may have changed.
3. **`MeshRenderer.distanceField` is an accessor**, so turning it off or on is a reported change like `mesh`.
4. **The visibility membership** fills every group's row on a frame with a membership rebuild, a render origin rebase, a
   model load change, or logs that fell behind. On any other frame it rewrites only the groups whose nodes moved, whose
   renderers reported a change, or whose members it can't be told about (another member type, a model not loaded), and
   reads each `LODGroup`'s settings (plain fields, no change is reported).
5. **The distance field feed** reads every renderer on a frame with a structure change, a model load change or logs
   that fell behind; otherwise only the entries whose nodes moved and the renderers that reported a change.

## Consequences

- A/B at Ultra (three alternating rounds, fresh pages): CPU 23.6 -> 22.0 ms, frame 34.4 -> 31.8 ms.
- Anything that changes what these read without a field write, a move, a structure change or a load has to report
  itself in `MeshRenderer._changes`, as the mesh sync already needs.
- A frame where more than the logs' capacity changed falls back to reading everything, as before.

## Alternatives considered

- **Polling with cheaper checks**: the walk itself (8,800 groups, Map lookups, `lodMeshes()` calls) was the cost.
- **Moving visibility to a worker**: larger, and still wants change lists to send; left for later.
