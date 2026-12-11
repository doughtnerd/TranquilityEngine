# 0686. Exposure can follow the scene's luminance or a physical camera, and lights can be set in physical units

- **Status:** Accepted, amended by 0722 (centre-weighted metering)
- **Date:** 2026-12-06
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0043, 0051, 0112, 0114, 0393, 0685

## Context

`PostProcessing.exposure` is a plain multiplier and `Light.intensity` is unitless (1 = full brightness for a
directional light, inverse-square from 1 m for point and spot). Walking from a sunlit exterior into an interior needs a
script to change exposure, and lights can't be copied from real fixtures or from Unreal/HDRP scenes, which use lux for
the sun, lumen or candela for local lights and EV100 for exposure. The procedural sky (ADR 0112) already has its own
`exposure`, tuned to the same unitless scale.

## Decision

**Exposure modes.** `PostProcessing` gains `exposureMode: "manual" | "physical" | "automatic"` (default `"manual"`,
today's behaviour).
- `manual`: `exposure` multiplies, as now.
- `physical`: exposure from a camera's `aperture` (f-stop, 16), `shutterSpeed` (seconds, 1/100) and `iso` (100):
  EV100 = log2(N² / t · 100 / S), exposure = 1 / (1.2 · 2^EV100). `exposureCompensation` (EV, 0) adds on top.
- `automatic`: eye adaptation. A luminance pass after the render pass (and TAA, ADR 0685) reduces the camera's colour
  to a 64-bin log2 histogram of luminance between `autoExposureMin` and `autoExposureMax` (EV100, −4 and 16). The
  average of the bins between the `autoExposureLowPercent` (50) and `autoExposureHighPercent` (95) percentiles is the
  scene EV; exposure adapts towards it at `adaptationSpeedUp` (3 EV/s) and `adaptationSpeedDown` (1 EV/s), plus
  `exposureCompensation`. The colour is first written as EV100 (log2 luminance + 3) into a 256×256 texture. On WebGPU
  the histogram is a compute shader and a second one adapts into a storage buffer and a 1×1 storage texture; on WebGL2
  a chain of 4×4 reductions (256 → 1, the average EV, no percentiles) stands in, adapting into a 1×1 history texture
  that the finish pass reads one frame behind. The result stays on the GPU: the finish pass reads a 1×1 texture of the
  adapted EV100 and multiplies by 1 / (1.2 · 2^EV), so there is no read-back stall. Adaptation is linear in EV,
  clamped to the range; the first frame after a build jumps straight to the metered value.
- The pure rules (EV100, the percentile average, adaptation steps) live in `render/exposure.ts`, renderer-neutral and
  unit-tested; the shaders (`render/exposureShaders.ts`, KSL plus WGSL compute) repeat them, and the KSL kernels are
  tested as JavaScript. Babylon (`render/babylon/autoExposure.ts`) only runs the passes. `manual` is unchanged.

**Physical light units.** `Light` gains `unit: "legacy" | "lux" | "lumen" | "candela" | "nits"` (default `"legacy"`).
Directional lights take `lux`; point and spot `lumen` or `candela`; area lights (ADR 0688) `lumen` or `nits`; any other
pairing reads as `legacy`. The shader's scale is Babylon's own photometric one (its automatic intensity mode reads a
directional light's intensity as lux, a point or spot light's as candela, and an area light's as nits), so lux, candela
and nits pass through unchanged and only lumen is converted (1 / 4π for point and spot, as Babylon's luminous-power
mode and Unreal do; 1 / (π · width · height) for a Lambertian area light), in `render/exposure.ts`; Babylon's
`intensityMode` is left automatic. A 100,000 lux sun with a physical camera at f/16, 1/100 s, ISO 100 reads as a sunny
day. `legacy` keeps every existing scene unchanged (its values read as those units, a very dim scene that manual
exposure 1 suits). A spot light with an IES profile in `candela` shines at the profile's peak candela times its
`intensity`. The sky asset gains `physicalUnits` (false, written only when on): on, its radiance (sun disc, moon, sky,
clouds, and its horizon's fog blend) is in nits and the light it drives in lux, both `SKY_PHYSICAL_SCALE` (100,000 / 3)
times the unitless values, so the default noon sun (`sunIntensity` 3) is a 100,000 lux sun.

**Tiers.** Automatic exposure is always allowed (its cost is one small pass); the tier gains nothing.

## Alternatives considered

- **Read luminance back to the CPU** — simple, but a GPU→CPU read stalls or lags a frame per camera; keeping exposure
  on the GPU is how Unreal and HDRP do it.
- **Switch every scene to physical units** — matches Unreal, but breaks every existing scene and sample; opt-in per
  light keeps them working.
- **Average luminance only (no histogram)** — one fewer shader, but a bright sky or a lamp dominates; percentiles are
  what make eye adaptation usable. WebGL2 falls back to it.

## Consequences

**Positive**
- Interior/exterior transitions without scripts; lighting values portable from real fixtures and other engines.
- Exposure state stays on the GPU.

**Negative / costs**
- Two code paths for the histogram (compute on WebGPU, mip chain on WebGL2).
- Mixed `legacy` and physical lights in one scene are easy to misbalance; the inspector warns under a Light when its
  scene mixes them (an Inspector section, ADR 0131).
- The WebGL2 path averages without percentiles and lags a frame.

## Deprecates

Nothing. `exposure` keeps its meaning in `manual` mode.

## Open questions

- A metering mask (centre-weighted, spot) for automatic exposure.
- The World's Fog colour stays unitless: with physical units, fog on meshes needs a matching colour scale.
- A physical camera component shared by depth of field (aperture → bokeh) once ADR 0051's depth of field is reworked.

## References

- Lagarde & de Rousiers, "Moving Frostbite to Physically Based Rendering 3.0", SIGGRAPH 2014 (EV100, exposure)
- `src/engine/render/postEffects.ts`, `src/engine/render/babylon/finishShader.ts`, `src/engine/render/babylon/lighting.ts`
- Babylon `Light.intensityMode`, `FrameGraph/Tasks/Misc/computeShaderTask`
