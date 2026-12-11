# 0729. Height fog fogs the sky by its optical depth

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** 0071 (its whole-sky fog amount, while height fog is on)
- **Related:** 0071, 0110, 0701, 0726

## Context

The Fog's `skyboxFog` blends the fog colour over the whole sky by one amount (0071), as Unity's built-in fog does.
With a hazy scene that turns the zenith the same beige as the horizon, so the sky never reads blue overhead. Unreal's
exponential height fog fogs the sky by the fog's own integral along each view ray: thick at the horizon, thin
overhead, since height fog thins with height.

## Decision

- While the Fog's height fog is on, the sky is fogged by `skyboxFog × (1 − e^−τ)`, τ the height fog's optical depth from
  the eye along the view direction out to 20 km (`SKY_FOG_DISTANCE`, `render/sky/skySource.ts`): its density at the
  eye's height over its falloff times the direction's height, closed form. `BabylonSky` hands the density at the active
  camera's height and the falloff in `SkyFrame.fog.height` (`fogShape.zw`).
- Without height fog, `skyboxFog` still covers the whole sky (distance fog has no height to thin with).

## Alternatives considered

- **Leave the uniform amount and lower `skyboxFog` per scene.** Then the horizon loses its haze too.

## Consequences

**Positive**
- A hazy scene keeps a blue sky overhead and its haze at the horizon, where fogged geometry meets it.

**Negative / costs**
- The sky's fog follows the camera's height: a camera rising out of the fog sees the sky clear, as it should.

## Deprecates

Nothing.

## References

- `src/engine/render/sky/skySource.ts`, `skyUniforms.ts`, `src/engine/render/babylon/sky/BabylonSky.ts`;
  `src/engine/tests/skyFog.test.ts`
