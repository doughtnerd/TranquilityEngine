# 0707. PBR output is clamped at half-float range, not at Babylon's 30

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0081, 0222, 0685, 0686, 0704

## Context

Babylon's PBR shader ends with `clamp(finalColor.rgb, 0., 30.0)` when image processing is left to post-processing (which
the engine's frame graph does: the post passes expose and tone-map). The 30 suits relative HDR. In a scene lit in
physical units (0686: a sun of tens of thousands of lux), almost every surface is brighter than 30 nits, so every
surface drew the same flat colour, 30, whatever its texture or lighting. The exposure then darkened it to a dark grey.

This was the tech demo's "all terrain and structures render black" at Low, and the flat, untextured grey under the fog
at every tier. It was found by setting materials' environment intensity to 0.001 (surfaces showed textures and sun
shading again) and by an exposure scan that showed the surfaces clipped before exposure.

Turning the clamp off (`skipFinalColorClamp`) fixed that, and showed why some clamp is needed. A sun glint on calm water
(roughness 0.08) reaches about 10⁷ nits. The scene colour is half-float, which stores that as +Inf, and every later
`c / (1 + c)` (TAA's tonemap, the finish pass) turns Inf into NaN, drawn black: dark specks on the water at Low, and
black patches that TAA's neighbourhood and history spread across the water at High.

Unreal and HDRP don't clamp scene colour to a display range before exposure, but they keep it finite (float16's range)
and sanitise TAA's input.

## Decision

- **The clamp's upper bound is 65,000** (just under half-float's 65,504), set in the compiled PBR shaders by the
  engine's Babylon shader fixes plugin (`babylonShaderFixes.ts`, the regular-expression patches of 0222). Babylon's
  `skipFinalColorClamp` stays off.
- **TAA sanitises its input** (0685): every colour read and each history tap is held to [0, 65000], so whatever reaches
  it from elsewhere (an unlit shader, a particle) can't become NaN and spread.
- **TAA resolves pre-exposed colour** (0685), as Unreal and HDRP do: the colour, its neighbourhood and the history are
  multiplied by the camera's exposure before the resolve's tonemap, clip and blend, and divided by it after. The
  exposure is the one the finish pass applies: the manual exposure, or the compensation over automatic exposure's
  adapted EV, read from the same texture (`BabylonAutoExposure.adaptedEv`); TAA runs before the metering, so it reads
  last frame's. The resolve's tonemap `c / (1 + max(c))` assumes values about 1: on a scene in nits every colour sat at
  0.999, the neighbourhood box collapsed, and the untonemap's floor capped everything near 10⁴. At High that hazed the
  sky (its clouds flattened) and darkened the water in large patches; with the history bypassed both went away.

## Alternatives considered

- **No clamp (`skipFinalColorClamp`).** Tried first: physically lit surfaces came back, and glints became +Inf and NaN.
- **Replace the include in Babylon's shader store.** Works, but the engine already patches Babylon's PBR text in one
  place, with tests that read the compiled shader; a second mechanism would be one more thing to keep in step.
- **Scale scenes down.** That undoes physical units (0686).

## Consequences

**Positive**
- Physically lit surfaces keep their brightness and detail, and the post passes see the real range, up to what the
  scene colour can hold.

**Negative / costs**
- A highlight brighter than 65,000 nits is capped there. After exposure for a sunlit scene (EV 14 to 15) that is still
  far above white, so it only limits how much a glint can bloom.

## Deprecates

Nothing.

## Open questions

- Effects that apply image processing in the material (Babylon's `applyImageProcessing`, without
  `IMAGEPROCESSINGPOSTPROCESS`) saturate at 1. Check which passes draw that way (probe faces, reflections) and whether
  they need HDR.

## References

- `src/engine/render/babylon/babylonShaderFixes.ts`, `src/engine/render/babylon/taaShaders.ts`
- `src/engine/render/babylon/temporalAA.ts`, `src/engine/render/babylon/autoExposure.ts` (`adaptedEv`)
- `src/engine/tests/babylonShaderFixes.test.ts`, `src/engine/tests/temporalAA.test.ts`
- Babylon.js `ShadersInclude/pbrBlockImageProcessing` (`SKIPFINALCOLORCLAMP`)
