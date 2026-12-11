# 0722. Bloom and colour grading work on the exposed image, bloom is an energy-conserving mip chain, and automatic exposure meters centre-weighted

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0051's bloom and colour grading fields, and closes 0686's open question on a metering mask)
- **Related:** 0051, 0111, 0686, 0707, 0718

## Context

Since ADR 0686 scenes are lit in physical units: the sun is about 100,000 lux, the sky thousands of nits, and the
colour buffer holds luminance in nits until the finish pass multiplies by the exposure (EV100, `exposureScale` in
`finishShader.ts`). An audit found three post-processing steps still written for the old unitless scale:

1. **Bloom's threshold compared raw nits.** `postChain.ts` built Babylon's `FrameGraphBloomTask` with threshold 0.9.
   Babylon's extract-highlights shader compares `luminance × exposure` with the threshold, and that `exposure` uniform
   (`ThinExtractHighlightsPostProcess._exposure`) stays 1, so in a physically lit scene every pixel passed: the whole frame
   bloomed, a global haze with lifted blacks. The blur was a single Gaussian at half size whose size didn't follow the
   screen, added on top (`colour + blur · weight`), so the glow also added light.
2. **Colour grading ran on raw nits, before exposure.** `gradeColor` did `source + brightness` and contrast as
   `(c − 0.5) · k + 0.5`, on values in the thousands: brightness did nothing visible and contrast acted as a gain. There
   was no white balance.
3. **Automatic exposure weighted every pixel the same**, so a bright sky across the top of the frame pulled the exposure
   down (0686 left "a metering mask (centre-weighted, spot)" open).

HDRP and Unreal Engine 5 grade after exposure (Unreal on pre-exposed colour; HDRP in ACEScc log space, contrast around
mid grey, with white balance by temperature and tint), use a threshold-less (or exposed-value threshold) bloom built from
a mip pyramid whose levels are screen-relative and blended by a scatter, and meter exposure centre-weighted by default
(HDRP) or through a 10–90 % histogram band with optional weighting (Unreal).

## Decision

**Bloom** (`render/bloomShaders.ts`, run by `render/babylon/bloomPass.ts`; Babylon's `FrameGraphBloomTask` is no longer used).

- A prefilter takes the camera's image (after depth of field and motion blur, as before) to half size with Jimenez's
  13-tap filter and keeps the light above `bloomThreshold` through Unity's quadratic soft knee (half the threshold wide).
  The threshold is compared with the **exposed** colour: the prefilter applies the exposure the finish pass applies
  (`tone.x`, times 1 / (1.2 · 2^EV) of automatic exposure's adapted EV, bound the way the finish pass binds it). A
  threshold of 1 is a surface the exposure shows as white; **0 is threshold-less**, as HDRP's and Unreal's default.
- Downsamples halve it down to at most six levels (1/2 to 1/64 of the camera's size: screen-relative, as Unreal's), then
  upsamples come back up, each `mix(level, tent3x3(level below), scatter)`. `bloomRadius` 0–1 maps to a scatter of
  0.05–0.95 (HDRP's mapping). The weights sum to one at every level, so the chain moves light, never adds it.
- There is no merge pass: the finish pass composites the half-size result, bilinearly, before exposure:
  `c + weight · (bloom − own)`, where `own` is the pixel's own share above the threshold (the same knee) and
  `weight = 0.3 · bloomIntensity` (clamped to 0–1; intensity 1 scatters 30 %, close to the old default's look). The light
  the glow spreads is the light the bright pixels give up: **energy conserving**; with threshold 0 it is HDRP's
  `lerp(colour, bloom, intensity)`.
- No Karis average: in the kernels' tests it lost half a highlight's energy, which the composite would then take from the
  pixel without giving back. The chain reads the image after TAA, which steadies lone bright texels, and the colour buffer
  is clamped at half-float range (0707).

**Colour grading** (`render/colorGrading.ts`, KSL compiled into the finish pass). Order in the finish pass: bloom
composite → exposure → grade → vignette → tone mapping (AgX unchanged) → sRGB → LUT.

- `brightness` is a gain in stops after exposure (HDRP's post-exposure): `c · 2^brightness`, 0 unchanged.
- `contrast` is a slope in log2 space around mid grey 0.18: `0.18 · (c / 0.18)^(1 + contrast)`, clamped to −1…1;
  0 unchanged, mid grey never moves.
- `saturation` and `hue` are as before, now on exposed values.
- New fields `temperature` and `tint` (−100…100, default 0, serialized like every `@field`, shown in the Inspector with
  descriptions) white-balance in LMS space with Unity's `ColorBalanceToLMSCoeffs`: the white point moves from D65 along
  the daylight locus (temperature) and across it (tint); positive temperature warms, positive tint turns magenta. The
  coefficients are worked out on the CPU (`whiteBalanceCoefficients`) and passed as the finish pass's `balance` uniform.
  A settings object without them (older code building `PostSettings`) reads as neutral.

**Metering** (`render/exposure.ts`, `render/exposureShaders.ts`, `render/babylon/autoExposure.ts`).

- New field `autoExposureMetering: "centerWeighted" | "average"`, default **`centerWeighted`** (HDRP's default). A
  pixel's weight is `1 − clamp(d, 0, 1)` with `d` its distance from the screen centre in pixels over half the screen's
  width plus height (HDRP's centre-weighted formula; about 0.28 in a 16:9 corner). `average` is the old behaviour.
- The luminance pass writes the weight beside the EV (red EV × weight, green weight; the EV texture becomes RG). On
  WebGPU each texel adds its weight, in 1/256ths, to its histogram bin, so the percentile band (`autoExposureLowPercent`
  / `HighPercent`, unchanged) is a band of weighted pixels. On WebGL2 the reductions average both channels and the adapt
  step aims at red / green.
- The pure rule is `meteringWeight` in `exposure.ts`; the kernels repeat it and are tested as JavaScript against it.

## Alternatives considered

- **Keep Babylon's bloom and feed its `_exposure`.** The uniform is a CPU float on an underscore member; the adapted EV
  lives on the GPU (read back a frame or two late on WebGPU only, 0718), so on WebGL2 the threshold would stay in raw
  nits, and the single Gaussian would still not be screen-relative or energy conserving.
- **A threshold-less bloom only (no threshold setting).** HDRP and Unreal both still offer a threshold; with the knee on
  exposed values `bloomThreshold` keeps its meaning (1 = white) and 0 gives the threshold-less look.
- **Additive composite (`colour + bloom · intensity`).** Unreal's; it adds light, which on a threshold-less bloom
  brightens the whole frame. The energy-conserving form costs one extra knee evaluation per pixel.
- **Contrast in ACEScc (HDRP).** ACEScc is log2-based, so a slope around mid grey there is the same power curve around
  0.18 in linear; log2 directly needs no colour space round trip.
- **Spot metering, or a mask texture.** Left for later; centre-weighted is the default both engines' users expect.

## Consequences

**Positive**
- A physically lit scene no longer blooms everywhere; threshold, intensity and radius mean what they do in HDRP/Unreal.
- Grading looks the same at any light level: contrast 0.06 is a gentle slope, not a 6 % gain on thousands of nits.
- White balance without a LUT.
- A sky across the top of the frame sways automatic exposure less.

**Negative / costs**
- Bloom is now up to 11 small passes per camera (prefilter, ≤5 downsamples, ≤5 upsamples) instead of 4, all at half size
  or smaller; the full-size merge pass is gone (the finish pass composites).
- Scenes tuned for the old behaviour look different: bloom is much weaker in physically lit scenes (it was blooming every
  pixel), and grading values act on exposed colour. The tech demo's values (threshold 0.9, intensity 0.6, contrast 0.06)
  were kept; they now read as intended.

## Deprecates

Babylon's `FrameGraphBloomTask` in the post chain (removed). The old meaning of `brightness` (an additive offset) and of
`contrast` (a scale around 0.5), both on raw colour.

## Open questions

- Spot and mask-weighted metering; a bloom tint and lens dirt (HDRP).
- Exposing the soft knee's width.

## References

- J. Jimenez, "Next Generation Post Processing in Call of Duty: Advanced Warfare", SIGGRAPH 2014 (13-tap downsample, tent upsample)
- Unity HDRP `Bloom` (scatter 0.05–0.95, quadratic threshold), `ColorUtils.ColorBalanceToLMSCoeffs`, `ExposureCommon.hlsl` (centre-weighted metering)
- Unreal Engine 5 bloom and eye adaptation (screen-relative mips, histogram band)
- `src/engine/render/bloomShaders.ts`, `src/engine/render/colorGrading.ts`, `src/engine/render/exposure.ts`, `src/engine/render/babylon/bloomPass.ts`, `src/engine/render/babylon/finishShader.ts`, `src/engine/render/babylon/postChain.ts`
