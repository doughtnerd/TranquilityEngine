# 0705. The sky's ground below the horizon is lit like a level surface

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0686, 0704

## Context

The sky bake's lower half lights surfaces from below. In atmosphere mode the sky draws the ground below the horizon in its ground colour times a made-up factor,
`day × (0.15 + 0.6 × sun height) + 0.01`. The factor doesn't follow the atmosphere's own brightness: at golden hour the
atmosphere is much darker than at noon, but the ground keeps about a quarter of its noon light. Read back in the tech
demo (a 6° sun, physical units), the sky bake's ground face was a flat 13,100 nits against 9,600 for the zenith face.
A ground of albedo 0.07 under that sun and sky should be a few hundred nits.

The bake is the scene's ambient light (0704), so the light came from below as strongly as from above. Its spherical
polynomial was nearly uniform (x², y², z² terms about 15,000, the up–down term about 1,000). Surfaces had no up–down
shading, and fog lit by the ambient light (0701, 0675) outshone the sky.

Unreal's SkyAtmosphere lights its virtual ground as a Lambertian surface of the ground albedo under the sun and the sky.

## Decision

- **Ground radiance** = albedo × (the sky's driven light on a level surface ÷ π + the atmosphere's zenith radiance). The
  first term comes from `skyLight` (the sun, or the moon at night). It is divided by the sky's physical scale and exposure,
  so it is in the atmosphere's units before `skyOut`, and packed in `groundCol`. The second term is evaluated in the
  shader from the albedo in a new uniform, `groundAlb`.
- **A bake leaves the ground unfogged.** The fade to the fog colour (the horizon blend and the whole-sky fog) stops at
  the horizon in bakes. Read back, the tech demo's ground face was the Fog colour at the physical scale (about 13,000
  nits), not the ground. Unreal's sky light keeps its lower hemisphere apart in the same way (by default a solid black).
  The live sky still fades below the horizon.
- Gradient mode is unchanged.

## Alternatives considered

- **Retune the old factor.** It would still not follow time of day, clouds or exposure.
- **Integrate the sky over the hemisphere for the ground's light.** The zenith stands in for it at one extra atmosphere
  evaluation, and only for pixels below the horizon.

## Consequences

**Positive**
- The bake's lower half is dark, as a real ground is. Ambient light comes from above, so surfaces shade top to bottom,
  and lit fog no longer outshines the sky.

**Negative / costs**
- Atmosphere-mode skies show a darker ground below the horizon than before, most at low sun. Scenes usually hide it with
  terrain or water.
- One more atmosphere evaluation for each sky pixel below the horizon.

## Deprecates

The old ground factor.

## Open questions

None.

## References

- `src/engine/render/babylon/sky/skyUniforms.ts`, `skyShader.ts`
- `src/engine/tests/sky.test.ts`
