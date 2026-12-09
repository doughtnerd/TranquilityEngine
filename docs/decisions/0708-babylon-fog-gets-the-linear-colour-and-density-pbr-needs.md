# 0708. Babylon's scene fog gets the colour and density PBR surfaces need

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0071, 0701, 0707

## Context

The Fog component's distance fog is Babylon's scene fog. The engine set `scene.fogColor` to the Fog's colour in linear
space. Babylon takes `scene.fogColor` as sRGB and turns it linear again for PBR (`BindFogParameters(…, linearSpace)`),
and the PBR fragment raises the fog factor to the power 2.2 (`fog = toLinearSpace(fog)`). Both date from gamma-space
rendering. So fog colours were darkened twice, and fog was thicker than its density: for exponential-squared fog,
density × √2.2.

With the lit fog colour of 0701 in nits (about 7,800 for the tech demo's red channel), the second linear conversion
raised it to about 10⁸, past half-float range. Any distance fog at all then saturated the frame. The tech demo's bay and
village drew as flat white at Low; with the fog's density at 0 they drew in full detail.

## Decision

- **Colour:** `FogFeature` keeps the fog's linear colour (lit when `lit`) and hands Babylon its sRGB form
  (`toGammaSpaceToRef`, with the engine's exact-sRGB setting), so that Babylon's conversion gives the linear colour back.
  Height fog takes the linear colour directly, as before.
- **Density:** for `exponential` (Babylon's EXP2) the density given to Babylon is the Fog's ÷ √2.2, so PBR's power gives
  back `exp(-(d × density)²)`. Linear fog has no exact correction and is left as it is.

## Alternatives considered

- **Replace Babylon's fog with the engine's own** (as height fog is). The cleanest end state, but every material plugin
  and variant would change. Correcting the inputs fixes the numbers now.
- **Keep the colour 0–1 and multiply after.** Babylon has no hook between its fog and the clamp; the inputs are the only
  lever.

## Consequences

**Positive**
- PBR surfaces fog to exactly the Fog's colour, lit or constant, at exactly its density. Existing scenes' fog gets lighter
  (its colour was darkened twice) and thinner (as authored).

**Negative / costs**
- Non-PBR Babylon materials (StandardMaterial, a few unlit helpers) now get the sRGB form as their fog colour and the
  thinner density. They were already inconsistent with PBR.

## Deprecates

Nothing.

## Open questions

- Move distance fog into the engine's fog shader with height fog, and drop Babylon's scene fog.

## References

- `src/engine/render/babylon/fog.ts`
- `src/engine/tests/renderFeatureAdapters.test.ts`
- Babylon.js `Materials/materialHelper.functions` (`BindFogParameters`), `ShadersInclude/fogFragment`
