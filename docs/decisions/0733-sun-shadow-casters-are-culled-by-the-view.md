# 0733. A sun shadow caster whose shadow can't reach the view isn't drawn

- **Status:** Proposed (built, as Unreal does it: awaiting acceptance)
- **Date:** 2026-12-13
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0542, 0702, 0710, 0732

## Context

After ADR 0732 the tech demo's Cinematic frame is still limited by the main thread. CPU and allocation profiles in three situations (the harbour view, street level in the town, the camera circling) showed a different leader in each. At street level the sun's four cascades were the largest pass: about 12 ms for 435 draws. A cascade is a box around a ball that holds its part of the view, so most of what it draws is beside or behind the camera, and its shadow falls there too.

The profiles also showed about 5.5 MB of garbage a frame, much of it from working out the same answer for each renderer, light, particle or physics body.

Unreal culls whole-scene shadow casters by the view frustum extended towards the light.

## Decision

- **The rule.** A caster is left out of a cascade when its world box is wholly outside one of the view's four sides and the light doesn't shine in through that side: its shadow only gets further out. The sides are moved out by 2 m, for soft shadows, normal bias and blurs (`shadowedSides`, `render/babylon/shadowCulling.ts`). Thin batches test each instance by the same planes.
- **When.** Only while one camera reads the map. With several cameras, while a probe captures, and while the warm-up draws, every caster in the cascade's box draws, as before. A directional light's single map (tiers without cascades) isn't culled by the view.
- **Casters of local lights** are read from Babylon once a frame (`LocalCasters`, `render/babylon/localShadows.ts`), not once a light.
- **Materials.** Within one sync, renderers of the same model and material that have nothing of their own (no slot materials, assigned Materials or property overrides) share one answer (`BabylonMaterialLibrary.meshMaterials`).

## Alternatives considered

- **Cull by the slice of the view a cascade covers.** It would drop more, but the volumetric fog reads the first cascade whose box holds a point, at any depth, so it would lose shadows.
- **Update the far cascades on alternate frames.** It saves more, at the cost of shadows that lag. It stays possible.

## Consequences

**Positive**
- In the town the sun's cascades make about 343 draws instead of 436, with the same picture.
- Frame times, old and new builds run three times each in balanced order: town 59.2 → 53.8 ms. The harbour view, which sees most of the casters, stays the same within the noise (63.2 → 61.9 ms). Garbage fell by about a quarter.

**Negative / costs**
- It is about 9% of the frame at street level and next to nothing in a wide view. The limit is still the cost of each draw.
- The cull reads the camera's projection as it was last worked out, like Babylon's own cascade fitting. Asking Babylon for it while the square shadow map is bound changes the camera's projection, and the view then loses meshes at its edges; a unit test guards this.
- Anything new that reads the cascades from another viewpoint has to say so (`BabylonFrame.shadowsReadElsewhere`), or it misses shadows.

## Deprecates

Nothing.

## Open questions

- Babylon's non-compatibility mode (one render bundle kept per draw) is the next candidate. A trial took 27–39 ms a frame, but its picture was broken: kept bundles used instance buffers that had since been replaced, and the GPU refused those frames. The time means little until that is fixed.

## References

- Build log, "Culling sun shadows by the view" (2026-12-13).
