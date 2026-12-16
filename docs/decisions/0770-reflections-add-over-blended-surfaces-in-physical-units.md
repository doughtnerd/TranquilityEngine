# 0770. Reflections add over blended surfaces in physical units; the curio shop gets a shopfront

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0764 (glass shows what is behind it), 0707 (the output clamp), 0686 (physical exposure), 0222 and 0225
  (Babylon shader fixes as a plugin)

## Context

The curio shop's bay window (tech demo station 11) "looks atrocious from the outside": a flat, pale, opaque pane in
chunky black and bare-wood pieces.

**The glass.** ADR 0764 draws transmission as thin blended glass and keeps reflections visible with Babylon's
radiance and specular "over alpha". Babylon's `pbrBlockFinalLitComponents` does that by raising the pixel's alpha:
`alpha = saturate(alpha + L*L)`, L the luminance of the reflections and highlights. That rule assumes display-referred
colour (L around 0..1). This engine lights in physical units (ADR 0686): the lit colour is in nits and exposure is
applied after, in the finish pass. A window reflecting a sky of a few thousand nits has L in the hundreds, so alpha
went to 1 and every glass pane (and every other blended PBR surface that reflects anything) drew as an opaque mirror
of the probe: the pale pane in the report, with the probe's horizon across it.

**The bay.** The generator (`samples/techdemo/tools/village.mjs`) built it from a base slab and a top slab in dark
`wood_shelf` that read black in the shade, four bare `wood_frame` posts inset behind the glass (the front-right one
showed through the corner as a stray diagonal plank in the wide-angle view), glass panes floating 2 cm outside the
posts, a base hovering above the plinth, and a sign plate standing on the top slab. The house's wall lantern
(`doorX + 0.95`) hung inside the bay's left side glass.

## Decision

1. **Blended PBR surfaces keep their own alpha and add their reflections over the see-through** (Unity URP's
   "preserve specular lighting", Unreal's thin translucency). A new fix in `render/babylon/babylonShaderFixes.ts`
   replaces Babylon's alpha line, in both languages: the alpha stays the surface's own (for glass, 1 − see-through),
   and the reflection, specular and clear-coat terms that Babylon counted are divided by it, so the blend
   (`src × alpha + dst × (1 − alpha)`) adds them whole. The alpha is raised only as far as keeps the divided
   reflection under the output clamp (luminance ÷ 60,000, below `HDR_OUTPUT_MAX`), and is never below 0.004, so the
   division stays finite. Nothing depends on exposure; the diffuse share is unchanged.
2. **The curio shop's bay is a shopfront**, built as one box on the wall: a brick stall riser reaching into the slope
   (as the plinth does), a painted sill with the glass standing on it, painted corner posts and wall jambs the glass
   is set into (outer faces flush with the box, so front and sides meet at the post), a transom with three glazing
   bars over the top lights, and a fascia carrying the sign under a cornice. Inside: a dark wooden display floor and
   backboard, the two shelves reaching the backboard. New materials: `shop_paint` (deep green satin paint over the
   wood's grain, a normal map only) and `curio_riser` (the plinth's brick at the plinth's scale). The gallery's
   pieces, its light and its probe are unchanged. The shop's lantern hangs left of its door.

## Alternatives considered

- **Scale the over-alpha luminance by the exposure** (Babylon's rule in display units): needs the adapted exposure in
  every blended material's uniforms and still squares the luminance, which no physical model does. Not chosen.
- **A premultiplied blend** (`ONE, ONE_MINUS_SRC_ALPHA`, Babylon's `ALPHA_SRC_DSTONEMINUSSRCALPHA`) with the diffuse
  share multiplied by alpha in the shader: the same result, but it changes the blend mode the draw stamps, sorting and
  warm-up variants key on, and needs a second patch after the colour composition. Dividing the reflection under the
  ordinary blend gives the same output with one replacement.
- **Turn the over-alpha flags off for glass**: the reflections would then be scaled by alpha, near 0 for clear glass,
  and windows would lose their reflections and highlights.
- **Only restyle the bay** (darker glass, a backdrop): the pane would still have been opaque, as every window was.

## Consequences

**Positive**
- Glass, from either side, shows what is behind it with the reflections and the sun's highlight over it, in every
  scene, at every exposure.
- Other blended PBR surfaces (lamp glass, tinted panes) no longer turn opaque wherever they reflect light.
- The shopfront reads as built: frame flush with the wall, glass on the sill and in the posts, no stray pieces.

**Negative / costs**
- A reflection brighter than about 240 nits over fully clear glass raises the alpha a little (the divided value has to
  fit the half-float target), dimming the see-through behind a sun glint, where the glint dominates anyway.
- The shop's baked reflection probe (`scenes/main.probes/curio_shop.env`) was baked with the old bay; it should be baked
  again from the editor.

## Deprecates

Babylon's over-alpha rule (`alpha + L²`) for every PBR material the engine draws.

## Open questions

- None new; ADR 0764's (screen-space refraction for thick glass, per-pixel transmission maps) stand.

## References

- Babylon.js 9.32 `ShadersInclude/pbrBlockFinalLitComponents` (`luminanceOverAlpha`), `pbrBlockFinalColorComposition`.
- Unity URP Lit, Transparent surface with "Preserve Specular Lighting"; Unreal's thin translucent shading model.
