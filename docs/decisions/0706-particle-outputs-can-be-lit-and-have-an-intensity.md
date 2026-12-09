# 0706. Particle outputs can be lit by the scene and have an intensity

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0096, 0126, 0673, 0686, 0701

## Context

A 3D particle output without a material asset draws its texture × its colour, unlit, at 0–1. In a scene lit in physical
units (0686: a sun of tens of thousands of lux, automatic exposure around EV 13), a colour of 1 is about one nit, so
alpha-blended smoke, spray and mist draw as black shapes. The user reported black squares near the tech demo's pirate
ship. Additive flames and sparks are as dim, so they don't show at all.

Unreal lights translucent particles from the scene (its volumetric non-directional lighting mode) and gives emissive
particles a strength in nits. Unity HDRP has lit particle shaders, and unlit ones with an emission intensity.

## Decision

- **`lighting`** on an output: `unlit` (the default, not written) or `lit`. A lit output's colour is multiplied by the
  light reaching it: `fogLight` (`render/babylon/fogLight.ts`, the same light as a lit Fog in 0701), that is the ambient
  radiance plus each directional light ÷ 4π.
- **`intensity`** on an output (default 1, not written): multiplies the colour, lit or not. In a physically lit scene,
  an unlit output's intensity is its brightness in nits.
- Both apply to kernel draws without a material asset (quads, stretched, flat, meshes, trails). The fragment shader
  multiplies by a `klight` uniform. A lit output sets it each frame; otherwise it is the intensity, set once. Material
  assets light themselves, and 2D systems have their own lighting.
- The particle editor shows **Lighting** and **Intensity** on the output.
- **The tech demo:** smoke, spray, mist, feathers and spindrift are lit. The brazier's flames are 6,000 nits and its sparks
  15,000.

## Alternatives considered

- **Light every alpha-blended output by default.** Existing effects in scenes not lit in physical units (pirates) would
  change look.
- **Follow exposure** (HDRP's exposure weight on unlit). Smoke would be the same grey in sun and shade; lighting follows
  the time of day for free.
- **Per-pixel lighting with the PBR material.** Material assets already do this; most effects don't need its cost.

## Consequences

**Positive**
- Smoke and spray take the scene's light at every tier and time of day, and flames glow at a brightness that holds up
  under physical exposure.

**Negative / costs**
- Lit particles don't darken in shadow or show a phase lobe toward the sun, the same as lit analytic fog.
- A lit output walks the scene's lights once a frame per draw.

## Deprecates

Nothing.

## Open questions

- Shadowed lighting for lit particles (sample the cascades per particle).

## References

- `src/engine/scene/particleGraph.ts`, `particleGraphFormat.ts`, `render/particles/gpu/kernelShader.ts`,
  `render/babylon/gpuParticles.ts`, `plugins/particles/editor/particleGraph/graphEdit.ts`, `ui/particleGraph/ContextView.tsx`
- Tests: `tests/particleGraphFormat.test.ts`, `plugins/particles/editor/particleGraph/graphEdit.test.ts`,
  `tests/particleKernelShaderText.test.ts`
