# 0726. Lit height fog scatters the sun through its anisotropy

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** 0701 (its isotropic analytic fog, for height fog)
- **Related:** 0110, 0675, 0701, 0723

## Context

A lit Fog (0701) tints its colours by the light reaching it: the ambient and environment light plus every directional
light through an isotropic phase. 0701 chose isotropic because analytic fog "has no view direction to aim a phase lobe
with". Height fog does have one: it is evaluated per fragment along the ray from the eye. Without a lobe there was no
glow towards a low sun beyond the volumetric fog's range, and a seam where volumetric fog (which scatters through the
Fog's anisotropy) hands over to the analytic fog. Unreal's exponential height fog adds "directional inscattering", a
lobe towards the sun, for this.

## Decision

- `fogSunShare` (`render/babylon/fogLight.ts`) splits the directional lights' share out of the lit colour and gives the
  way towards the brightest one.
- Lit height fog's colour is its ambient part (`mycoHeightFogColor`) plus the sun's share (`mycoHeightFogSun`, w the
  Fog's `anisotropy`) times a Henyey–Greenstein lobe normalised to average 1 (`mycoHeightFogLit`, `heightFog.ts`), with
  the direction in `mycoHeightFogSunDir`. The froxel passes' beyond-range term and custom shaders get the same uniforms.
- Distance fog (Babylon's own, one colour) stays isotropic.

## Alternatives considered

- **Unreal's separate inscattering colour and exponent.** Another set of settings for the same physics; the Fog's
  anisotropy already describes it, and volumetric fog uses it.

## Consequences

**Positive**
- Height fog glows towards the sun and matches volumetric fog where they meet; its average brightness is unchanged.

**Negative / costs**
- Two more uniforms in fogged materials.

## Deprecates

Nothing.

## References

- `src/engine/render/babylon/heightFog.ts`, `fog.ts`, `fogLight.ts`; `src/engine/tests/heightFog.test.ts`
- Unreal Engine, Exponential Height Fog: Directional Inscattering.
