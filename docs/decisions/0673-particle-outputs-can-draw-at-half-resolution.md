# 0673. Particle outputs can draw at half resolution, composited with a depth-aware upsample

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0051, 0056, 0075, 0096, 0109, 0126, 0274, 0670

## Context

Large soft particles (smoke, fog, dust, steam) are fill-bound (ADR 0670's context: the fog clouds cost in proportion
to the pixels they cover times their layers). Cutouts, camera fade and screen caps (ADR 0670) cut what each particle
covers; rendering such effects at a quarter of the pixels cuts the rest by about 4× and is what both big engines
offer: Unity HDRP's **Low Resolution** transparent pass, chosen per material or VFX output, and Unreal's separate
translucency at a reduced screen percentage, one renderer-wide setting.

The frame graph (`render/babylon/frameGraph.ts`, ADR 0075) draws each camera into its own HDR texture, with a
geometry pass (linear view depth) planned by `render/passPlan.ts` (ADR 0274) when something reads depth (soft
particles, ambient occlusion, depth of field). Kernel draws already sample that depth for soft particles (ADR 0096,
`SceneDepth`).

## Decision

We will let an output opt in to drawing at half resolution (the owner chose a per-output choice, as Unity's, over a
global switch, so sharp effects stay sharp).

**The setting.** Output setting `resolution: "full" | "half"` (default `full`, not written), on kernel quad and
stretched outputs without a material asset. The Particle Graph shows it as "Resolution". Quality tiers can force
everything to full: the tier field `halfResParticles` (ADR 0050's tier table; default on for low and medium, off for
high, where half-res outputs draw full).

**The passes** (per camera, planned by `passPlan.ts`: a camera whose scene has any visible half-res output gets a
`lowres` pass after `render`, and the geometry pass, for its depth):
1. **Downsampled depth.** The geometry pass's view depth is reduced to half size taking the *nearest* (minimum)
   depth of each 2×2 block, so a particle behind a thin edge is hidden rather than bleeding over it.
2. **Half-res draw.** A half-size RGBA16F target cleared to transparent black; the half-res outputs' meshes are
   drawn there only (kept out of the full-res render pass by a layer mask), blending in premultiplied form so
   layers accumulate correctly, with a manual depth test in the fragment shader against the downsampled depth
   (`discard` when behind; the soft-particle fade uses the same depth).
3. **Composite.** A full-screen pass blends the half-res target over the camera's HDR texture (premultiplied
   `ONE, ONE_MINUS_SRC_ALPHA`) with a **depth-aware upsample**: of the four nearest half-res texels, take the one
   whose depth is closest to the full-res pixel's depth (bilateral "nearest depth"), else bilinear when all agree
   within 10%. Runs before the camera's effects (ambient occlusion, bloom, depth of field), so bloom and tone
   mapping treat the particles as the full-res ones.

**Order and limits.** Half-res particles composite after every full-res transparent draw of the camera, so a
half-res effect always shows over full-res transparent objects (glass, water, full-res particles) at the same
place. Authors keep such effects full-res. Render textures (ADR 0109) and the editor's camera preview inset get the
pass too (same plan); 2D layered particles (ADR 0415) don't take the setting.

**One module.** The passes are built by `render/babylon/lowResTransparency.ts` (the tasks and their shaders), which
the frame graph calls per camera; the frame graph learns only "add the low-res tasks for this camera's half-res
meshes".

## Alternatives considered

- **Renderer-wide reduced translucency (Unreal)** — one setting, but it blurs every transparent draw, including
  sharp sparks, UI-like effects and water. Per-output is what authors need.
- **Plain bilinear upsample** — halos where particles meet near geometry; the nearest-depth upsample is the standard
  fix (HDRP uses the same family).
- **Quarter resolution** — more savings, much more visible blur and edge artefacts; can be added as a third value.

## Consequences

**Positive**
- About 4× fewer pixels shaded and blended for the effects that need it most.
- Authors choose per output; tiers turn it off where the GPU has room.

**Negative / costs**
- One more pass per camera (and the geometry pass, if nothing else needed it) whenever a half-res output is visible.
- Half-res effects always sort over full-res transparents.
- Thin details in half-res effects blur; edge artefacts remain possible where depth changes inside a 2×2 block.

## Deprecates

Nothing.

## Open questions

- Quarter resolution; a per-camera override.
- Sorting half-res and full-res transparents together (would need per-object compositing).

## References

- Unity HDRP Low Resolution Transparent; Unreal separate translucency screen percentage.
- `src/engine/render/babylon/frameGraph.ts`, `src/engine/render/passPlan.ts`, `src/engine/render/babylon/gpuParticles.ts`.
