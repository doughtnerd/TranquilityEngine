# 0720. Cloud shadows count forward-scattered sunlight and trace from where the ray enters the shell

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** 0703 (where the trace starts)
- **Related:** 0689, 0703, 0713

## Context

Volumetric clouds (0689) dim the sun by their shadow at the camera, read back from a top-down cloud shadow map. Two
things made that shadow wrong:

- **Pure Beer–Lambert.** The shadow kernel let `exp(-opticalDepth)` through. Cloud droplets absorb almost nothing and
  scatter strongly forwards (g about 0.85), so most light taken out of the beam keeps travelling close to the sun's
  direction. Counting all of it as lost put the sun out under thin cloud: the tech demo's old layer let 0 lux through
  from 8° up. The march already lit the clouds' interior with a long multiple-scattering tail
  (`max(exp(-od), 0.7·exp(-0.25·od))`), so a cloud's lit base and the ground under it disagreed.
- **A cliff at low sun.** 0703 capped the trace at 15 km measured from the ground. Once the shell's bottom was more
  than 15 km along the ray (below about 6° for a 1.5 km base) nothing was traced and the ground jumped back to full
  sun. The shell was also treated as flat, with the sun's height clamped to 0.1.

Unreal's `ShadowTracingDistance` (15 km) is a distance traced through the cloud volume, starting where the light's ray
enters it. Frostbite and Unreal light clouds with Wrenninge's multiple-scattering octaves; the delta-Eddington scaling
for a forward-peaked phase, σ(1 − g²), gives about a quarter of the extinction.

## Decision

- **`cvSunTransmittance(od)`** (`render/clouds/cloudShader.ts`) is the sunlight left after optical depth `od`:
  `max(exp(-od), 0.7·exp(-0.25·od))`. The march's Beer–Powder term and the shadow kernel both use it.
- **The shadow kernel traces from the shell's entry:** the sun's ray from the ground meets the curved shell
  (`cvShellSpan`, as the march does), and up to `CLOUD_SHADOW_TRACE` (15 km) of the shell is traced from there. Sample
  heights follow the planet's curve. A sun at or below the horizon traces level.

## Alternatives considered

- **Trace the whole shell, however far.** Physically the fullest, but 8 samples over up to 140 km of shell undersample
  it, and Unreal keeps the 15 km limit; kept.
- **A cloud-shadow strength setting** (HDRP's shadow opacity). A tuning knob over a wrong model; may be added later as
  an artistic control over the right one.

## Consequences

**Positive**
- Thin cloud dims the sun without putting it out, and the ground's light matches how lit the clouds' bases look.
- A sinking sun dims continuously; a solid overcast hides even a sun near the horizon.

**Negative / costs**
- Once the 15 km trace is capped, a lower sun reaches less of the shell's middle and can get slightly brighter, as in
  Unreal.
- A scalar at the camera still dims the whole scene's sun; projected cloud shadows on the ground are separate work.

## Deprecates

0703's trace measured from the ground; its 15 km limit stays.

## References

- `src/engine/render/clouds/cloudShader.ts`, `src/engine/render/clouds/clouds.test.ts`
- Wrenninge, *Oz: The Great and Volumetric* (2013); Hillaire, *Physically Based Sky, Atmosphere and Cloud Rendering in
  Frostbite* (2016); Joseph, Wiscombe & Weinman, *The delta-Eddington approximation* (1976).
