# 0766. Transparent texels take their neighbours' colour, and world canvases build their own mips

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0691 (hair), 0760 (coverage-preserving mips), 0076 (world-space UI), 0718 (world canvases' exposure)

## Context

**Colour under the alpha.** A texel with alpha 0 still has a colour, and filtering reads it: bilinear filtering blends
it into the edges of the texels beside it, and every mip level averages it in. Exporters leave whatever was under the
alpha. The tech demo's MakeHuman hair (`samples/techdemo/textures/makehuman/hair.webp`, 1024², alpha-tested at 0.4) is
58% transparent texels, a quarter of them white and most of the rest black; its opaque cap is dark brown. Its edges
took the white (an ordinary texture keeps it) or the black (the cut-out path of 0760 reads the image back through a 2D
canvas, which stores it premultiplied, so a transparent texel comes back black), and the coverage mips of 0760 averaged
the colour in with the same weight as the hair's. Hair's hashed alpha (0691 §3) and TAA make those edges a soft fringe,
so the wrong colour shows as a pale or dark halo around the cap. Unity fixes this in its importer ("Alpha Is
Transparency" dilates the colour of opaque texels into transparent ones); Unreal's and Substance's exporters pad
(dilate) textures.

**World canvases' mips.** A world canvas's texture (`AdvancedDynamicTexture.CreateForMesh`, Babylon GUI 9.32) is
mipmapped and trilinear, its mips the GPU's (`generateMipmap`, regenerated on each update): a box filter of the sRGB
bytes and of straight alpha, where the canvas's transparent texels are black. Thin light strokes average far too dark
(white half covering a texel is sRGB 128 instead of 188), edges against transparency darken further, and the texture's
anisotropy is Babylon's default 4 whatever the tier. A sign at a distance is a darker, blurred copy of itself that
brightens and darkens as the distance moves it across mip levels: the plaques "flicker from darker and blurred to
bright" (the bug report).

## Decision

**1. Transparent texels take their neighbours' colour, and mips weight colour by alpha.**
- `render/textures/dilate.ts` (`dilateTransparent`): every texel whose alpha is under 16/255 (transparent, with lossy
  compression's near-zero noise) takes the colour of the nearest texels at or over it, ring by ring outwards (each
  texel of a ring the average of its filled neighbours among the eight around it). Alpha is untouched; an image with
  no visible or no transparent texels is left as it is.
- `coverageMips` (0760 §1) filters colour weighted by alpha (in linear light, as before): a texel's colour counts as
  much as it shows; four transparent texels keep their plain (dilated) average. Its cutoff may be null: then the levels
  are only filtered (no coverage scaling).
- The level builder (`coverageBuilder.ts`, in its worker) dilates every image before building its levels, so level 0
  is dilated too (bilinear filtering at full size reads the edge's own colour).
- **Which textures:** everything that already took the cut-out path (a mask material's colour, hair's, a graph's
  clipped colour, an imported model's `MASK` surface), and now a blended surface's colour: a new texture use `blend`
  (`textureLoad` gives it `cutoff: null`), which `MaterialTextures` loads through `cutoutTexture` with a null cutoff, and
  an imported model's `BLEND` surface (`modelMaterials.ts`). KTX2 images keep their own mips, as in 0760.
- Hair already loaded through the cut-out path (it is always alpha-tested, `setHair`), so it gets this with no routing
  of its own.

**2. A world canvas builds its own mip levels after each redraw, and samples at the tier's anisotropy.**
- `uiWorldCanvasMips.ts` (`filteredCanvasMips`) wraps the texture's `update`: after a redraw, the canvas is snapshotted
  (`createImageBitmap`, no main-thread readback), sent to the level builder's worker, dilated and filtered without a
  cutoff, and every level is written into the texture (`updateTextureData` per level, as 0760's raw textures are; the
  levels come flipped already, so the engine's flip is off for the write).
- Until a canvas's first levels arrive, Babylon's update runs as before, so the texture is ready and drawn at once.
  After that a redraw keeps the levels shown until the new ones arrive (a frame or two later) rather than flashing the
  GPU's mips between. One build runs at a time; a redraw during it asks for one more, from the canvas as it is then;
  a build older than a GPU update made meanwhile isn't written over it.
- Where the levels can't be built (no `createImageBitmap`, a failed worker, a texture not the canvas's size), Babylon's
  update and mips stay. A restored context rebuilds the texture from the canvas with Babylon's mips until the next
  redraw.
- The texture's `anisotropicFilteringLevel` is the tier's `anisotropy`, set at creation and kept there each frame
  (`setWorldCanvasAnisotropy`, beside `setWorldCanvasExposure`).
- The warm-up's world canvas (`warmWorldCanvas`) is made by the same `worldCanvasPlane`, so it matches (and starts the
  builder's worker early).

## Alternatives considered

- **Premultiplied-alpha textures** — the correct fix for straight-alpha bilinear and mip bleeding, but Babylon's PBR
  material, the alpha test, hashed alpha and every blend mode assume straight alpha; switching would touch every
  shader path. Dilation plus alpha-weighted mips gives the same result where it matters (texels with alpha ≈ 0).
- **Dilate only in the import pipeline (bake into the asset)** — what Unity does at import; but the engine loads
  images as they are (no texture import step that rewrites pixels), and models carry their own images. Doing it where
  the levels are built covers both with no asset changes.
- **World canvases without mips (or GPU mips with an sRGB texture)** — no mips aliases; an sRGB dynamic texture would
  make the GPU filter in linear light, but Babylon's WebGL dynamic-texture upload can't make one, and straight alpha
  would still average the black transparent texels in.
- **Read the canvas back on the main thread and build the levels there** — a synchronous `getImageData` and a few
  milliseconds of filtering on every redraw; the worker and an ImageBitmap snapshot keep both off the frame.

## Consequences

**Positive**
- Alpha-tested, hair and blended textures show their edges in their own colour at every distance; no pale or dark
  fringe whatever the exporter left under the alpha.
- World-space text keeps its brightness at a distance and doesn't change it as the camera moves; it is sharper at
  grazing angles on tiers with more anisotropy.

**Negative / costs**
- Dilation is a pass over the image in the worker per cut-out or blended texture load (linear in its size).
- A blended surface's colour is now its own copy (`#blend`), like a cutout's, when the same image is also used
  unblended.
- A world canvas's redraw shows a frame or two late once it has its own levels; each redraw costs a snapshot and a
  build in the worker, and a write of every level.

## Deprecates

Nothing.

## Open questions

- **Built-in blended materials aren't routed yet.** `builtinTextureSlots` (`builtinMaterials.ts`) picks the base
  texture's use; it gives `cutoutUse` to alpha-tested materials but nothing to blended ones. It needs
  `blend` when `m.transparencyMode === PBRMATERIAL_ALPHABLEND && m.useAlphaFromAlbedoTexture` (left out of this change
  while that file was being changed elsewhere).
- A texture whose import settings turn mipmaps off still loads as an ordinary texture (no dilation).
- Graph colour textures that a graph blends (not clips) keep GPU mips.

## References

- Unity, Texture Import Settings: "Alpha Is Transparency".
- Wyman and McGuire, "Hashed Alpha Testing", I3D 2017 (hair's soft edges, 0691 §3).
- Castaño, "Computing Alpha Mipmaps", 2010 (0760's coverage mips).
