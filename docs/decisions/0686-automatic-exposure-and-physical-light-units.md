# 0686. Exposure can follow the scene's luminance or a physical camera, and lights can be set in physical units

- **Status:** Accepted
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
  `exposureCompensation`. On WebGPU the histogram is a compute shader; on WebGL2 a mip chain of log luminance
  (average, no percentiles) stands in. The result stays on the GPU: the finish pass reads a 1×1 exposure texture, so
  there is no read-back stall.
- The pure rules (EV100, the percentile average, adaptation steps) live in `render/exposure.ts`, renderer-neutral and
  unit-tested; Babylon only runs the passes.

**Physical light units.** `Light` gains `unit: "legacy" | "lux" | "lumen" | "candela" | "nits"` (default `"legacy"`).
Directional lights take `lux`; point and spot `lumen` or `candela`; area lights (ADR 0688) `lumen` or `nits`. Babylon's
light `intensityMode` and our conversion constants turn them into the shader's radiometric scale, so a 100,000 lux sun
with a physical camera at f/16, 1/100 s, ISO 100 reads as a sunny day. `legacy` keeps every existing scene unchanged.
The sky asset gains `physicalUnits` (false): on, its sun disc and sky radiance are in nits, matching a lux sun.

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
- Mixed `legacy` and physical lights in one scene are easy to misbalance; the inspector warns when a World mixes them.

## Deprecates

Nothing. `exposure` keeps its meaning in `manual` mode.

## Open questions

- A metering mask (centre-weighted, spot) for automatic exposure.
- A physical camera component shared by depth of field (aperture → bokeh) once ADR 0051's depth of field is reworked.

## References

- Lagarde & de Rousiers, "Moving Frostbite to Physically Based Rendering 3.0", SIGGRAPH 2014 (EV100, exposure)
- `src/engine/render/postEffects.ts`, `src/engine/render/babylon/finishShader.ts`, `src/engine/render/babylon/lighting.ts`
- Babylon `Light.intensityMode`, `FrameGraph/Tasks/Misc/computeShaderTask`
