# 0769. Render features warm up content they make after the load's warm-up

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0080 (amended), 0154, 0616 (amended), 0698, 0700, 0761

## Context

A scene load warms the pipelines its content will need (0080): each render feature turns the content it draws into
warm items (`BabylonFeature.warm`, 0154), and readiness waits for them (0616). That covers what the load can see.

Some content only exists later. A terrain's detail layer (grass, flowers, rocks, 0761) makes its kinds' meshes and
materials once the terrain asset and the detail models have loaded, after the load has collected its warm items. Before
this hook those kinds compiled on first draw: on WebGPU the draw was skipped while it compiled (0698 §5), on WebGL2 Babylon
skipped it while the program linked (0700), so plants appeared a few frames late, and any variant compiled only when
first seen.

Unreal handles the same case by precaching a component's pipeline states when the component is created (PSO
precaching, 5.2+); Godot 4.4 compiles a material's pipelines in the background as soon as it is loaded. Unity leaves it
to warm-up collections the developer records.

## Decision

**A feature reports content it made late through its host.** `BabylonFeatureHost.warm(items: readonly WarmItem[])`
(`render/babylon/feature.ts`), called as soon as the content exists. The renderer passes the items to
`PipelineReadiness.warmUnwarmed`:

- **Once per key:** an item whose `warmKey` was warmed already is dropped (a blended item still warms over an unblended
  one, which it covers), so calling it on every rebuild costs nothing.
- **Drawn hidden, compiled in the background:** the items join the warmer's queue and are drawn once, off screen, as the
  load's are (async pipelines on WebGPU, 0080; at the background speed once the load is done, 0698).
- **Readiness waits for them:** a load or activation still waiting for readiness (0616 §1) also waits for these.
- **Tier changes warm them again,** like everything else in the warm-up's history.
- **A renderer that warms nothing** (a thumbnail's) ignores them.

**User:** the terrain plugin (`plugins/terrain/runtime/terrainFeature.ts`) calls it for each detail kind as its meshes
and materials are made. The hook is internal (`@internal`), for render features and plugins; scripts never see it.
Draws whose pipelines still aren't ready keep the existing rule: skipped until ready (0698 §5, 0700), as Unreal's
`r.PSOPrecache.ProxyCreationWhenPSOReady`.

## Alternatives considered

- **Leave late content to compile on first draw.** It already doesn't stall (0698 §5), but it shows late every time and
  readiness can't wait for it. Unreal precaches at creation for this reason.
- **Unity's approach: rely on the preload list.** Works for what was recorded, needs the developer to record it, and
  misses content that depends on data. The preload list stays for what nothing can predict.
- **Godot's approach: draw with a general shader while the specific one compiles.** Babylon makes a separate shader
  per material setup and has no general one to fall back to.
- **Hold a whole object until all its pipelines are ready** (Unreal's proxy-level hold) instead of skipping per draw.
  Its gain is avoiding a frame or two of mismatched passes (a depth pass drawn without its colour pass leaves an
  object-shaped hole); its cost is objects waiting for their slowest variant and more reliance on Babylon internals.
  Not seen in the demo; left as an open question.

## Consequences

- **Positive:** content made after a load compiles in the background as soon as it exists, and a load waits for it
  where the content is ready in time; any feature can use it with one call.
- **Negative / costs:** a feature that reports many items late adds background compile work during play; the warm
  queue is shared, so a large late batch delays other late items.

## Deprecates

Nothing.

## Open questions

- If mismatched passes ever show (holes for a frame), tie an object's depth and colour passes together: both draw or
  neither.
- An Unreal-style stand-in material for content that must never be missing (characters).

## References

- `src/engine/render/babylon/feature.ts` (`BabylonFeatureHost.warm`), `BabylonRenderer.ts`, `pipelineReadiness.ts`
  (`warmUnwarmed`), `warmUp.ts` (`addUnwarmed`), `src/plugins/terrain/runtime/terrainFeature.ts`.
- Commit `3c2912e37` (built with ADR 0761).
