# 0801. Planar views take their camera's levels; visibility and occlusion keep what didn't change

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0785 §1.2: a planar view's levels come from its camera's view, one coarser, not from its
  own screen height; amends 0795's request layout)
- **Related:** 0542, 0543, 0785, 0793, 0795, 0800

## Context

After ADR 0800 the Night City bench at Ultra was within ~1.6 ms of its GPU time. The visibility stage's remaining main
thread cost, per frame: each selecting view (the main camera and its planar reflections) ran the full LOD selection
over ~8,800 groups, then scattered five values per renderer by walking member, group and component objects; occluder
candidates read their material asset (`Assets.get`) every run; and the worker's request copied every occluder's
triangles twice.

Unreal's shadow and other dependent views take the LOD their main view chose; its render side keeps a primitive's data
until the game thread says it changed.

## Decision

1. **A view with `levelsFrom: "parent"` follows the view it is drawn for** (`followLevels` in `visibility/select.ts`):
   the parent's levels plus its `levelOffset` (clamped; forced and culled levels kept), its fades and casters; only its
   frustum test is its own. `VisibilityService.select` takes the parent's result. Planar reflection views use it, one
   level coarser. Shadow views already took the main view's caster levels.
2. **A view's results are scattered from flat per-member arrays** (slot, group index, casts shadows) kept by the
   service, made again on a membership rebuild and updated for renderers that reported a change.
3. **Occluder facts are checked against the material once an epoch**: the epoch grows when `Assets._version` (new:
   grows when a source is added or removed, compiled modules are set, or a change is reported) moves or the change log
   fell behind; renderers that reported a change are checked again. The Inspector's role query checks at once.
4. **The worker keeps occluders by id.** A request lists its occluders' ids; ones the worker hasn't been sent come with
   their triangles; ids no request used for 120 sends are dropped. The worker lays them out for its core.

## Consequences

- A/B at Ultra (six alternating rounds): frame 27.7 -> 26.0 ms, CPU 21.5 -> 20.2 ms; GPU 25.6 ms. The bench is now
  GPU-bound.
- A planar reflection's levels no longer depend on the mirrored camera's distance: what is near the mirror plane (most
  of what it shows) is nearly the same; objects far above it may draw a level finer or coarser than before.
- `Assets._version` is internal, for caches of asset values.
