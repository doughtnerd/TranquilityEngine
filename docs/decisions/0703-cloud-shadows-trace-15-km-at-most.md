# 0703. Cloud shadows trace 15 km along the sun's ray at most

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0689 (amends its cloud shadows)

## Context

Volumetric clouds (0689) shadow the ground through a top-down shadow map. Each texel marches the sun's ray through the
whole cloud shell. A low sun's ray crosses tens of kilometres of the layer: 24 km at 6° through a 2.5 km shell. That much
cloud absorbs almost all of the light, so the camera's `sunShadow` was about 0. The tech demo's golden-hour sun (6°) went
out at High and above, the tiers with volumetric clouds. Automatic exposure then raised the ambient-lit fog until it
glowed, which matches the user's report that the fog "glows too much".

Unreal's VolumetricCloud traces shadows for `ShadowTracingDistance`, 15 km by default.

## Decision

- **`CLOUD_SHADOW_TRACE = 15000`** (`render/clouds/cloudFrame.ts`): the shadow kernel stops at `min(shell exit,
  CLOUD_SHADOW_TRACE)` metres along the ray. It is passed as `cvShadow.y` (`BabylonClouds.ts`, `cloudShader.ts`).
- When the sun is high, the shell exit comes first, so nothing changes.

## Alternatives considered

- **Fade cloud shadows as the sun sets.** This hides real shadows from a cloud right above at sunset, and the 15 km limit is
  physically grounded.
- **Let the clouds' sun dimming come only from the sky's transmittance.** That loses the cloud shadows on the ground.

## Consequences

**Positive**
- A low sun keeps its light through a thin cloud layer (6°: 59% gets through, not 0). At 4° the shadow map lets it all through.

**Negative / costs**
- Cloud more than 15 km away along the ray no longer shadows. Unreal accepts the same limit.

## Deprecates

Nothing.

## References

- `src/engine/render/clouds/cloudFrame.ts`, `cloudShader.ts`, `render/babylon/sky/BabylonClouds.ts`
- `src/engine/render/clouds/clouds.test.ts` (the 6° and 4° shadows)
