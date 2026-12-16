# 0775. Decal projectors fade raggedly at their edges, and the eaves' stains darken the wall

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0395, 0759

## Context

The tech demo's houses carry dirt streaks under their eaves: a `DecalProjector` per long wall showing ambientCG's
Leaking012A. Users reported three faults after ADR 0759:

1. **The whole stain popped on and off** with the view's angle and distance. Each projector's node sat 0.25 m out from
   the wall with `pivot` z 0.5 and `size` z 0.5, so its box ran from 0.25 m to 0.75 m behind the node: the wall lay
   exactly on the box's front face. The shader keeps a surface only where `|local| <= 0.5`, and the rebuilt surface on
   that face reads 0.5 plus or minus rounding, which changes with the view: the whole wall in or out at once. ADR 0759
   blamed the half-float view depth; the 32-bit depth narrowed it but could not fix a surface on the box's boundary.
   The square's posters had the same placement, turned 3 to 4 degrees, so part of each poster lay outside its box.
2. **A hard rectangle.** The streaks ended along the box's straight bottom edge, and the back wall's `uvScale` y of 1.1
   wrapped the texture's top back in at the bottom. Nothing faded a decal by its position in the box: only by angle,
   distance and opacity (as Unity's `DecalProjector`, which leaves edge softening to the material).
3. **Pale streaks on dark walls.** The decals blended `alpha`: lit, with a dark brown colour, but decal volumes receive
   no shadows (ADR 0395), so under the eaves, in the roof's shadow, the grime was lit by the sun and drew lighter than
   the shaded timber or brick it sat on. Real staining darkens the surface; Unreal and HDRP weathering decals multiply
   the albedo (DBuffer) rather than paint a colour over it.

## Decision

- **Edge fade.** `DecalProjector` gains `edgeFade` (Vector3, default 0, 0, 0: hard edges as before), and
  `Decals.project` an `edgeFade` option: fractions of the box over which the decal fades in at each side (x, up to
  0.5), from its bottom (y, local -Y) and from its top (z). The shader multiplies the decal's fade by
  `smoothstep(0, band, t * (1 + n))` per edge, `t` the distance from that edge as a fraction of the box and `n` two
  octaves of value noise along the edge in texture repeats, so the line where the decal reaches full strength wavers
  between half the band and the band, and a stain ends raggedly. It is 0 at the edge itself, so no box edge shows.
- **No new attribute.** The decal's five interleaved per-instance attributes already make 16 with velocity on
  (WebGPU's limit a pipeline). The edge fade rides in the angle fade's spare z and w: z the sides' band, w the bottom's
  and top's packed as 10-bit whole numbers (`bottom * 1023` times 1024 plus `top * 1023`), exact in a 32-bit float;
  the shader rounds before unpacking, so interpolation can't flip a bit. `DecalBatch.setInstances` takes the edges as
  an optional sixth array, 3 floats a decal.
- **Content.** The eave stains blend `multiply` (they darken whatever is under them, shaded or not, and pale or dark),
  opacity 0.6 and 0.65, `edgeFade` (0.08, 0.7, 0.04), `uvScale` y 1, and `pivot` z 0.25, so the wall runs through the
  middle of the 0.5 m deep box. The posters take `pivot` z 0.25 too. `tools/village.mjs` writes both; the prefabs and
  the scene's poster nodes were edited to match.

## Alternatives considered

- **A tolerance on the in-box test.** It would hide the coincident face for this content but blur every box's depth
  bound, and Unity and Unreal leave placement to the author too. A box should straddle the surface it projects on.
- **Bake the fade into the texture.** The sheet repeats across the wall (`uvScale` x above 1), so the side fades
  can't be baked, and every reuse of the sheet would carry this one placement's fade.
- **Shadow the alpha decals.** Babylon works shadow coordinates out per vertex from the box, which the decal replaces
  with the surface behind it; doing it per pixel is a larger change, and a stain should darken rather than replace the
  surface's colour anyway.
- **A separate edge-fade attribute.** Over WebGPU's 16 vertex attributes with velocity on.

## Consequences

**Positive**
- Stains stay put from every angle and distance; they end raggedly down the wall and soften at the sides; they read as
  grime on every wall, in shadow or sun.
- Any decal can now lose its box's outline (puddles, scorch marks, posters' wear) without a custom material.

**Negative / costs**
- A few ALU per decal pixel (four smoothsteps, up to eight hashes).
- Multiply decals are unlit: the stain doesn't change the wall's roughness or normal, only darkens its lit colour
  (specular included), as the wet patches do.

## Deprecates

Nothing.

## Open questions

- Per-pixel shadows (and lightmaps) on `alpha` decals, so lit decals under eaves match the surface.
- A DBuffer-style path (albedo, roughness and normal written before lighting) for weathering that also raises
  roughness, as Unreal's and HDRP's do.

## References

- `src/engine/render/babylon/decals.ts` (`decalCode`, `packEdges`), `src/plugins/decals/runtime/` (`DecalProjector.edgeFade`).
- `samples/techdemo/tools/village.mjs` (`houseNodes` dirt decals, posters).
