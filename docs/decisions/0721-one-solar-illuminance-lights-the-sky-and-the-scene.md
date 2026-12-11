# 0721. One solar illuminance lights the sky and the scene

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0493, 0686, 0704, 0705, 0719

## Context

A physical sky (0686) draws its radiance and drives the scene's sun in lux. The two came from different suns:

- The atmosphere integral (`skyShader.ts`) scattered a sun of `SUN_RADIANCE = 30` sky units, an artistic constant
  chosen so a clear noon zenith read about 0.4 before physical units existed. Times `SKY_PHYSICAL_SCALE` that is a
  1,000,000 lux sun above the atmosphere; the real one is about 128,000 lux.
- The scene light is `sunIntensity` 3, 100,000 lux at noon on the ground.

The sky was therefore about eight times too bright for its own sun. At the tech demo's 11° sun the sky lit level
ground with about 35 klx against 8.6 klx of direct sun, where a clear sky gives roughly as much diffuse light as direct
at that angle (the CIE clear-sky zenith at 11° is about 0.8 kcd/m²; ours was 4.5). Once 0704 removed Babylon's ambient
clamp this washed out sun shadows and lit the fog too brightly; it was much of what 0719 chased.

The sun light's colour also differed from the atmosphere's: its transmittance was normalised to its brightest channel,
multiplied by `0.5 + 0.5 × the disc colour`, and its intensity scaled by the mean channel. At 11° that left it about 30 %
dim and tinted twice.

HDRP and Unreal give the sky and the sun one solar illuminance, and the sun light's colour is the atmosphere's
transmittance; the disc's look is cosmetic.

## Decision

- **`sunRadiance(sky)`** (`sky/skyMath.ts`) is the sky integral's sun. With physical units it is `sunIntensity` over
  the mean noon-zenith transmittance of the sky's own atmosphere (`transmittance(90, rayleigh, mie)`): the sun above the
  atmosphere that gives `sunIntensity` at noon on the ground. Without physical units it stays the artistic 30, so
  artistic skies look as before. `packSkyUniforms` writes it into `sunTint.w`.
- **An atmosphere sky's sun light is its transmittance alone:** colour `t / max(t)`, intensity `sunIntensity × max(t)`
  (with `t` the transmittance over the noon zenith's), so intensity × colour is `sunIntensity × t` per channel. The disc
  colour tints only the drawn disc. A gradient sky, which has no transmittance, keeps taking the disc's colour.

## Alternatives considered

- **Lower `SKY_PHYSICAL_SCALE` for the sky only.** Two scales for one sun; the next sky change would drift again.
- **Keep the constant and dim the environment light.** HDRP's and Unreal's skies are not tuned that way, and the drawn
  sky would still disagree with the light it casts.
- **A multiple-scattering LUT (Hillaire 2020) now.** Adds the 10–30 % light single scattering misses and bluer twilight;
  left for later work on the sky model (see Open questions).

## Consequences

**Positive**
- The sky's light and the sun's stand in the measured proportion: sun shadows read, fog is lit by a plausible sky.
- The sun light is as bright and as coloured as the atmosphere makes it.

**Negative / costs**
- Physical skies draw about eight times darker; automatic exposure compensates, but authored fixed exposures and
  lightmaps baked under a physical sky must be redone (the tech demo is rebaked).
- Single scattering alone is a little dark and saturated near the zenith.

## Deprecates

`SUN_RADIANCE` (`render/babylon/sky/skyUniforms.ts`), removed; the disc colour on an atmosphere sky's light.

## Open questions

- Multiple scattering and ozone in the atmosphere integral (Hillaire 2020).

## References

- `src/engine/sky/skyMath.ts`, `src/engine/render/babylon/sky/skyUniforms.ts`, `src/engine/tests/sky.test.ts`
- CIE S 011/E:2003 clear-sky luminance; Hillaire, *A Scalable and Production Ready Sky and Atmosphere Rendering
  Technique* (2020).
