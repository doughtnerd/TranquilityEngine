# 0745. Automatic LOD heights use the error most of the surface stays within

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** 0542 in part (§2, which error the automatic heights come from)
- **Related:** 0542, 0543, 0591

## Context

An `LODGroup` with no heights of its own gets them from each level's measured error: a level may draw once its error is under a pixel (0542). That error is the furthest any one sampled point strays. It says little about how the level looks:

| Model, level | Furthest point | 99 % of the surface |
| --- | --- | --- |
| Cliff, 12,000 of 120,000 triangles | 0.50 % | 0.22 % |
| Rock shelf, 22,500 of 90,000 | 0.29 % | 0.10 % |
| Tree, 44,000 of 87,000 | 3.9 % | 1.1 % |

So in the tech demo's harbour the rock shelves, the ships and some cliffs drew at full detail far away. The pier, street lamps, barrels and buoys always did, because their prefabs had no `LODGroup`.

## Decision

- **Each level also keeps `drawError`**: the distance 99 % of its surface, by area, stays within, taken in both directions. It comes from the samples already drawn for the error, so it costs nothing to measure.
- **Automatic heights use `drawError`.** `pixelError` and `lodBias` keep their meaning.
- **`error` stays the furthest point's**, and the occluder rules (0543) still use it, as they have to be safe for every point.
- **Baked models gain an optional `drawError`.** One without it uses `error`, as before. The editor's level cache is made again.
- **The demo's pier, lamps, barrels and buoys get an `LODGroup`.**

## Alternatives considered

- **Raising `pixelError` or lowering `lodBias`.** It moves every model alike, though the two errors differ by 2 to 4 times from model to model.
- **The average (RMS) error**, 5 to 16 times under the furthest point's. It hides a tree losing its leaves.
- **Levels on meshes without an `LODGroup`**, as Unity 6 does. 0542 decided against it: a model of several meshes has to switch as one.
- **Lowering Cinematic's `lodBias` from 2 to 1.5.** It takes another 450,000 triangles off the harbour, but the far trees get visibly thinner.

## Consequences

**Positive**
- Harbour: the levelled models draw about 2.6 → 1.5 million triangles, with no difference seen in the pictures. The main and geometry passes take roughly 1 ms less; the frame time's change was within the noise.
- Existing projects gain when their models are next imported or baked.

**Negative / costs**
- 1 % of a surface may stray further than `pixelError` when its level changes. The crossfade covers it.

## Deprecates

Nothing.

## Open questions

- Simplifying a tree drops leaves, so its canopy thins and it keeps its full detail longer. Unreal enlarges the leaves that are left. That needs vertices of its own per level.

## References

- Build log, "Levels of detail" (2026-12-14).
