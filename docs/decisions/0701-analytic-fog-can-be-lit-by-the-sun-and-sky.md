# 0701. Analytic fog can be lit by the sun and sky (`Fog.colorMode: "lit"`)

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0071, 0110, 0672, 0675, 0686

## Context

Analytic fog (distance fog 0071, height fog 0110, fog volumes 0672 and the sky's fade) blends toward `Fog.color`, a constant
0–1 colour. Volumetric fog (0675) instead lights its media with the sun and the ambient light. In a scene lit in physical
units (0686: a 12,000 lux sun, automatic exposure), a constant colour of about 0.7 is thousands of times darker than the
surfaces it covers, so the fog paints the scene black. Volumetric fog hides this on the tiers that have it, but it uses
analytic fog beyond its grid and is off at Low. The tech demo at Low rendered all terrain and buildings black (the user's
report; bisected to `volumetricFog: "off"`).

Unity HDRP's fog has a "Sky Color" mode that tints the fog with the sky's light. Unreal's exponential height fog takes its
inscattering from the sky and the directional light, in luminance.

## Decision

- **`Fog.colorMode`**: `constant` (the default, unchanged) or `lit`. When `lit`, every analytic fog colour (`Fog.color` and
  each FogVolume's colour) is multiplied by the light reaching the fog: the ambient radiance (hemispheric
  lights plus the environment's average irradiance) plus each enabled directional light's colour × intensity / 4π (an
  isotropic phase). There is no phase lobe or shadow: analytic fog has neither.
- **`render/babylon/fogLight.ts`** holds `ambientRadiance` (moved from `volumetricFog.ts`, which now imports it) and
  `fogLight`. The fog feature (`fog.ts`) and `setFogVolumes` (`heightFog.ts`) apply it. Volumetric media aren't tinted:
  they light themselves.
- **The sky's fade** to the fog colour takes the lit colour too, as nits: `BabylonSky` marks the fog frame `lit`, and
  `packSkyUniforms` then doesn't scale it by the physical sky's scale (0686 scales a constant colour, "a colour lit like
  the sky"). The horizon meets the fogged geometry there. A first version tinted the colour and kept the scale, which made
  the horizon billions of nits.
- **The tech demo's Fog** uses `lit`, and its height fog density goes from 0.012 to 0.0025 per metre. 0.012 left an 80 m
  mean free path at sea level, so the bay disappeared at every tier. Unreal's default height fog is about 0.002 per metre.

## Alternatives considered

- **Make `lit` the default.** This would change every existing scene with a hand-picked fog colour (pirates, flappy). Scenes
  not lit in physical units look right with `constant`.
- **Turn the colour into nits** (an intensity field beside `color`). The fog would go stale whenever the sun or sky changes
  (time of day), which `lit` follows for free.
- **Use volumetric fog everywhere.** Too costly at Low, and it still needs an analytic fog beyond its grid.

## Consequences

**Positive**
- Fog keeps up with the light at every tier and time of day. Low and Medium no longer turn the scene black.

**Negative / costs**
- Each frame walks the scene's lights twice more (fog, sky). There are only a few, so this costs microseconds.
- Lit analytic fog doesn't darken inside shadows. Volumetric fog does.

## Deprecates

Nothing.

## Open questions

- Should `lit` become the default for projects with `physicalUnits` lights?

## References

- `src/engine/render/babylon/fogLight.ts`, `fog.ts`, `heightFog.ts`
- `src/engine/tests/renderFeatureAdapters.test.ts`
