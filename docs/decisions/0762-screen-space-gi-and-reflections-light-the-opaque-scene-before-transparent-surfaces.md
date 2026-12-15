# 0762. Screen-space GI and reflections light the opaque scene before transparent surfaces

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0687 (amends: where SSGI and SSR run), 0675 (volumetric fog's split render pass), 0685 (TAA), 0693 (the frame graph's modules), 0698 §5 (draws skipped while their pipeline compiles), 0716 (render pass ids reused)

## Context

ADR 0687 ran screen-space GI and then screen-space reflections over the camera's whole drawn image, after the render
pass and its composites, before TAA. That image already holds the transparent surfaces: with volumetric fog (ADR 0675)
or skin's subsurface pass (ADR 0691) the transparent pass draws into the same target after the opaque one, and
otherwise one pass draws everything. Both effects read the geometry pass (view depth, normals, albedo, reflectivity),
which describes only the opaque surfaces. So over a transparent pixel SSGI's composite added the bounce light times the
albedo of the surface *behind* it, and SSR added that surface's reflection. In the tech demo on the Cinematic tier the
world-space UI boards (alpha-blended, unlit) were washed out with blurry blue and yellow blobs, and distant signs
flickered as the effects' noise moved over them.

Two more faults showed on the same tier:

- **SSGI fireflies.** The trace gathers last frame's lit colour and held it only finite (65000). A ray that found the
  sun's glint on the water or an emissive window gathered thousands of times the light around it; whole surfaces near
  such a pixel turned white and pulsed as rays found and lost it.
- **A stale image after a quality change.** Setting `Graphics.quality` to High and back to Cinematic (a frame graph
  rebuild) and then moving the camera left the old view under the opaque scene for seconds, with only the transparent
  surfaces and the emissive glows drawn fresh over it.

Unreal and HDRP apply screen-space GI and reflections to the opaque scene, before translucency, and clamp the indirect
radiance they gather.

## Decision

**1. GI and reflections light the opaque image.** We will run SSGI, then SSR, inside the render pass's split
(`splitTransparent`), on the opaque image, before the transparent pass draws over it. The render pass splits whenever
the plan has either of them (as it did for fog and skin). Inside the split the order is: the subsurface pass, SSGI, SSR,
volumetric fog's apply (fog over the lit surfaces, as Unreal), then the transparent pass. TAA stays after everything.
`passPlan.ts` orders the passes so: `render, subsurface, ssgi, ssr, volumetricApply, lowres, taa`.

SSGI and SSR each write a texture of their own, and the transparent pass draws into the opaque target (with its depth
buffer, multisampled or not), so their result goes back into that target: with fog, its apply pass reads their result
and writes the fogged image into the target (no copy of the opaque image is made then); without fog, one copy pass
(`litOpaque<i>`) does.

**2. What a ray gathers is held under the exposure.** Each sample the trace gathers is held to a luminance of
`SSGI_MAX_GATHERED` (4, a few times paper white) after the camera's exposure, its hue kept: the limit before exposure is
`4 / exposure`, with the exposure computed as the finish pass and TAA do (the manual one, or with automatic exposure the
compensation over last frame's adapted EV, read from the same 1x1 texture). A Karis-style luminance weight was the other
choice; it darkens bright bounce everywhere (it weights by `1 / (1 + luma)`, so a sunlit wall bounces less than it should)
and needs the clamp's exposure anyway to be scene-independent, while a limit only touches the outliers.

**3. Histories start clean after a rebuild, and nothing stale is written back.** Every draw of a World takes ADR 0698
§5's path: a draw whose pipeline isn't made yet is skipped while it compiles asynchronously, and after a rebuild the GPU
process works through the new passes' pipelines, so a full-screen pass can be skipped for many frames. A skipped pass
leaves its target as it was. The volumetric fog's copy of the opaque image is a transient texture whose memory the
frame graph shares with other textures; when the copy was skipped and its apply wasn't, the apply wrote an older frame
back into the opaque target, and the transparent surfaces drew fresh over it. That matches the reported stale view;
it was found by reading the code and has not been reproduced on a GPU. So:

- A pass that writes back into the opaque target (the fog's apply, the lit copy) draws only in frames where no draw was
  skipped since the render pass finished (`skippedDraws`, as the cascade cache already checks). Otherwise the opaque
  image stays as the render pass drew it for that frame (no GI, reflections or fog), which is fresh.
- TAA's history reset is cleared only once a resolve has actually drawn; SSGI counts as fresh (no history kept, nothing
  gathered from last frame's colour) until all of its passes have drawn in a frame after it recorded, and on every
  camera cut. Each rebuilt graph has a new camera-cut detector, so its first frame is a cut.

## Alternatives considered

- **Keep SSGI and SSR on the whole image and mask transparent pixels** (a stencil or a coverage target written by the
  transparent pass). Transparent surfaces would get no GI or reflections at all, as now, but the mask needs another
  target in the transparent pass and every transparent material to write it; and the surface behind a window still
  wouldn't get its bounce light and reflections seen through the glass. Lighting the opaque image first does both.
- **Run SSGI and SSR before the render pass and have opaque materials sample the result** (as Unreal feeds Lumen's
  screen probes into the base pass). Needs last frame's image and a material change in every lit shader; a much larger
  change for the same visible result here.
- **Draw the transparent pass into SSR's output.** Saves the copy, but the transparent pass needs the opaque pass's depth
  buffer, which must match its target's sample count; with MSAA it can't draw into a single-sampled texture.
- **Compile full-screen passes blocking** (never skip them, as Unreal never skips its global shaders). The cleaner rule
  for stale targets, but blocking compiles during a World's first frames are what ADR 0120 removed; the guard on the
  write-back fixes the visible fault without touching that.

## Consequences

**Positive**
- Transparent surfaces (UI boards, signs, windows, water decals, particles) are no longer lit with the bounce light and
  reflections of what's behind them; the opaque surfaces seen through glass get theirs.
- Fog now covers the bounce light and reflections too, as it should.
- Bright sources light their surroundings without blowing them out; the limit follows the exposure, so it holds from
  night to noon.
- After a rebuild the screen shows the current view; histories start clean.

**Negative / costs**
- With SSGI or SSR and no fog or skin, the render pass splits: one more object-renderer pass for the transparent meshes
  (Babylon walks the camera's blended meshes again, ADR 0732 keeps that list short, and re-clusters the lights for it)
  and one full-resolution copy (`litOpaque`): an estimate of 0.1–0.2 ms at 1440p on a desktop GPU, not measured. With fog there is no extra
  copy: the apply reads the lit image directly, one copy fewer than fog alone needs.
- A frame in which a pass between the render pass and the write-back was skipped shows the opaque scene without GI,
  reflections and fog. That happens while pipelines compile after a rebuild, and only then.
- The SSGI trace binds one more texture (the adapted EV) and reads it once per pixel.

## Deprecates

ADR 0687's placement of SSGI and SSR after the render pass's composites; the rest of ADR 0687 stands.

## Open questions

- Whether `SSGI_MAX_GATHERED` should be a per-World setting (HDRP exposes its clamp). 4 is a fixed engine choice for now.
- Whether other full-screen passes that feed a history (bloom's, auto exposure's) should take the same skip guard.

## References

- `src/engine/render/babylon/screenSpacePasses.ts` (`addScreenSpaceLighting`, `addLitCopyBack`), `frameGraph.ts`
  (the split's hook), `scenePasses.ts`, `volumetricFog.ts` (`addApply`), `ssgiPasses.ts`, `ssgiShaders.ts`,
  `temporalAA.ts`, `render/passPlan.ts`, `render/ssgi.ts`.
- Tests: `src/engine/tests/passPlan.test.ts`, `babylonFrame.test.ts`, `volumetricFog.test.ts`,
  `screenSpaceLighting.test.ts`.
