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

### As built (2026-12-02)

- **Setting and tier.** `OutputSettings.resolution` (`"half"` written, `"full"` not), Particle Graph field "Resolution"
  on quad and stretched outputs without a material; `outputHalfRes` (`scene/particleGraph.ts`) is the eligibility
  rule. Tier field `halfResParticles` (Low and Medium on, High and Ultra off; a tier written before it takes the
  same-named default tier's value, else off), a toggle in Project Settings' tier grid. The effect host's
  `halfResParticles()` (the Particles plugin passes the tier's) is part of the effect's build key, so a tier switch
  rebuilds the draws. Scenes no frame graph draws (the Particle Graph preview, thumbnails) always draw full.
- **Rules in KSL.** The downsample's nearest-depth rule and the upsample's weights are `render/lowResDepth.ts`
  (`mycoNearestDepth`, `mycoUpsampleWeights`), compiled into the passes' shaders and run as JavaScript by the tests.
- **Keeping half-res meshes out of the full-res pass** is done by the render pass's readiness check (as ADR 0663's
  geometry pass leaves meshes out), not a layer mask: editor cameras see every layer (`0xffffffff`), so a mask bit
  would still have drawn them at full resolution in the editor.
- **The composite writes a new texture** (the camera's colour with the half-res target blended over it in the shader,
  premultiplied over), which the effects then read, rather than blending onto the camera's colour in place: that
  texture may be multisampled. Same result, one more half-float target per camera with the pass.
- **Half-res draws blend** `ONE, ONE_MINUS_SRC_ALPHA` for colour and alpha (Babylon's `ALPHA_PREMULTIPLIED_PORTERDUFF`)
  for alpha and premultiplied outputs, `ONE, ONE` with alpha kept (`ALPHA_ONEONE`) for additive ones; their fragment
  shader always writes premultiplied colour.
- **Planning.** A scene wants the pass while an enabled half-res mesh exists and for 300 frames after the last one
  goes (`LOW_RES_LINGER_FRAMES`), so effects that come and go don't rebuild the frame graph each time. Opaque meshes
  written back into the scene depth (ADR 0663) are written back for the pass too.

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
