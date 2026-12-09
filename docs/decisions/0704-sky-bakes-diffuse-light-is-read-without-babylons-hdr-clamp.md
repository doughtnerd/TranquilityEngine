# 0704. A sky bake's diffuse light is read without Babylon's HDR clamp

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0686, 0701

## Context

The scene's diffuse ambient light comes from the sky bake's spherical polynomial. Babylon works it out in
`CubeMapToSphericalPolynomialTools`, which clamps every texel at `MAX_HDRI_VALUE` (4096) so that a photographed sun
can't swamp an HDRI's few coefficients. HDRIs are in relative units. A sky in physical units (0686) is tens of thousands
of nits. In the tech demo every texel was clamped: the polynomial's x² and y² terms both read exactly 4,096, against about
15,000 and 11,000 unclamped. The ambient light came out three to four times too dark, and surfaces facing away from the
sun drew black under a bright sky.

The tech demo looks into a 6° sun from most stations, so nearly everything in view rendered black. Fog lit by the
unclamped sun (0675, 0701) then glowed over it. This is the user's "barely make out details", and the black terrain and
buildings at Low.

The engine's sky bakes leave the sun disc out (the sun is a Light), so there is nothing for the clamp to guard against.
Unreal's sky light and HDRP's ambient probe don't clamp.

## Decision

- **`unclampedDiffuse(texture)`** (`render/babylon/prefilterGuard.ts`, beside the guard already wrapped around the
  conversion) marks a cube. Its polynomial is then worked out with `MAX_HDRI_VALUE` lifted for that one synchronous call,
  and restored straight after.
- **Sky bakes** (`BabylonSky` `bake`) mark their texture. Every other cube (HDRIs, environment maps, reflection probe
  captures) keeps the clamp.

## Alternatives considered

- **Raise `MAX_HDRI_VALUE` globally.** HDRIs with a photographed sun would ring and over-light.
- **Scale the clamp by `SKY_PHYSICAL_SCALE`.** The clamp has no purpose on a cube without a sun, at any scale.
- **Compute the polynomial ourselves.** It would duplicate Babylon's code for one constant.

## Consequences

**Positive**
- Physically lit scenes get their full sky light: shaded surfaces at golden hour read as lit rather than black. The lit
  fog's ambient term (0701), which reads the same polynomial, comes up with them.

**Negative / costs**
- Reflection probe captures in physical scenes still clamp. A capture can include the sky's sun disc, so lifting the clamp
  there would count the sun twice.

## Deprecates

Nothing.

## Open questions

- Reflection probe captures in physically lit scenes: draw them without the sun disc, then read them unclamped.

## References

- `src/engine/render/babylon/prefilterGuard.ts`, `sky/BabylonSky.ts`
- `src/engine/tests/unclampedDiffuse.test.ts`
- Babylon.js `Misc/HighDynamicRange/cubemapToSphericalPolynomial.js` (`MAX_HDRI_VALUE`)
