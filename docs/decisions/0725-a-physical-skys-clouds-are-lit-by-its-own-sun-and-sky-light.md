# 0725. A physical sky's clouds are lit by its own sun and sky light

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0689, 0721

## Context

Clouds, flat and volumetric, take two lights from `cloudLight` (`sky/skyMath.ts`): `lit`, the sun, at 0.9 × the sun's
brightness against noon, and `ambient`, a hard-coded blue ramp. Both were tuned by eye against the old artistic sun of
30 sky units. 0721 made a physical sky scatter its real sun, about eight times less, so the clouds were left far too
bright against the sky around them. And the blue ambient never took on the sky's colour: at golden hour the clouds'
undersides stayed blue-grey under a warm sky.

Unreal lights its volumetric clouds with the sun's illuminance through the phase function and with the sky light's
spherical harmonics, both in the scene's units.

## Decision

With physical units:

- **`lit`** is the sun's illuminance through the atmosphere, in sky units, over 4π (the march multiplies it by the phase
  function × 4π, so a cloud's radiance is E · phase · transmittance). No cloud cover dims the light on the clouds
  themselves.
- **`ambient`** is the radiance of the sky's upper hemisphere, read from the last sky bake's irradiance polynomial
  (`BabylonSky.skyAmbient`) and handed to both the drawn sky's flat clouds (`SkyFrame.skyAmbient`) and the volumetric
  march (`CloudFrameInput.skyAmbient`). Before the first bake it is the artistic blue scaled by the sky's sun over the
  artistic one.

Artistic skies keep their values.

## Alternatives considered

- **Scale the artistic values by the sun's ratio.** Keeps the blue ambient; the clouds still wouldn't take the sky's
  colour.
- **Integrate the sky's radiance on the CPU.** Duplicates the shader's atmosphere; the bake already holds it.

## Consequences

**Positive**
- Clouds sit in the sky at the right brightness and take its colour: warm undersides at golden hour.

**Negative / costs**
- The clouds lag the sky by one bake (the bake includes the clouds, so the loop settles within a few bakes).

## Deprecates

Nothing.

## References

- `src/engine/sky/skyMath.ts`, `src/engine/render/babylon/sky/BabylonSky.ts`, `skyUniforms.ts`,
  `render/clouds/cloudFrame.ts`, `sky/BabylonClouds.ts`; `src/engine/tests/sky.test.ts`
- Hillaire, *Physically Based Sky, Atmosphere and Cloud Rendering in Frostbite* (2016).
