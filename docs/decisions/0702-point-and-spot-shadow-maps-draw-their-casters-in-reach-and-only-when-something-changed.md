# 0702. Point and spot shadow maps draw only their casters in reach, and only when something changed

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0542, 0699, 0700

## Context

Babylon's frame-graph shadow task draws its light's whole caster list into the map every frame. For a point light that
means six cube faces. The engine culls casters per cascade for directional lights (0075), but point and spot lights got
everything. The tech demo has about 3,600 shadow casters and six shadow-casting point and spot lights: a brazier, the
tavern's fire and bar spot, a shop's display light, and the lighthouse's two 900 m beams. The user reported abysmal frame
rates at every tier, and in a profile shadow maps took about a fifth of the frame.

Unreal caches the shadow maps of movable lights and redraws one only when the light or a caster inside it moves. Unity
HDRP offers on-demand shadow updates. Both cull casters to the light's range, and to its frustum or cone.

## Decision

- **Casters in reach** (`render/babylon/localShadows.ts`, `localShadowFrame`): the map's `getCustomRenderList` hands Babylon
  only the casters whose bounding sphere reaches the light's range. For a spot light, the sphere must also reach the cone.
- **Drawn on change:** each map keeps a key: the light's position, range, and for a spot light its direction and angle;
  then each caster in reach's id, world-matrix `updateFlag` and thin-instance version. The map is drawn only when the key
  changed, when a caster in reach has a skeleton or morph targets, or when it's a new generator. Otherwise the task is
  disabled and the map keeps what it drew last.
- **Thin batches** bump their mesh's version (`markThinInstancesChanged`) whenever they rewrite instance buffers
  (`meshBatches.ts`).
- **Directional lights are left alone.** Their map follows the camera. `updateShadowTasks` applies the cache only to
  non-cascaded tasks, and `localShadowFrame` answers "draw" for any other light type.
- **Warm-up** (`drawUndrawnShadows`) still forces every map to draw.

## Alternatives considered

- **Per-face culling of point lights** (each cube face's frustum). Worth adding later. Range culling plus caching already
  removes most of the cost.
- **A fixed refresh rate** (Babylon's `refreshRate`). Shadows would lag behind moving things, and still-standing scenes
  would keep paying.
- **Baking point and spot shadows.** Mixed lights already bake indirect light (0690). Dynamic shadows from moving things
  still need the maps.

## Consequences

**Positive**
- A still scene draws its point and spot maps once. The lighthouse beams draw only the few casters in their 7° cones.

**Negative / costs**
- Vertex animation done in a shader (wind) isn't seen: those casters' point and spot shadows hold still until something
  else changes. Unreal's cached shadows have the same limit unless a material says it animates.
- The key costs a walk over the caster list per light per frame: about 1.6 ms for six lights over 3,600 casters in the
  tech demo. A spatial index would cut it.

## Deprecates

Nothing.

## Open questions

- Per-face culling for point lights, and a spatial index for the caster walk.

## References

- `src/engine/render/babylon/localShadows.ts`, `shadowPasses.ts`, `meshBatches.ts`
- `src/engine/tests/babylonLocalShadows.test.ts`
