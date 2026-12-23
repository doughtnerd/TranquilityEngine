# 0823. A terrain casts into the virtual shadow maps as a heightfield the raster lifts

- **Status:** Accepted (2026-12-22: built under the owner's instruction in chat to fix gap 24 of ADR 0821, with
  leave to redesign parts of the renderer; the owner hasn't read this record)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0689 (the terrain's patches and its vertex lift), 0782 (amended: §4's Babylon path no longer
  takes a heightfield), 0812, 0821 (gap 24)

## Context

The virtual shadow maps (ADR 0782) draw casters with their own raster: a vertex stage that reads a position from
the caster's vertex buffer and the caster's world matrix. A page drawn that way is kept in the static pool until a
caster under it changes. A material that moves or makes its vertices in its own shader can't be drawn so, and §4
gave those a second path: Babylon draws each such caster with the material's shadow shader into a scratch atlas,
one draw a caster and page, every frame, at most 128 draws a frame (the tier's `babylonPageDraws`).

The terrain (ADR 0689) is such a material. Its patches are a flat 33 × 33 grid, drawn as thin instances of up to 16
meshes (one a stitch mask), and its vertex stage lifts each vertex to the heightmap. So the terrain took the second
path, whole. Gap 24 of ADR 0821, measured on the tech demo's Cinematic tier on the owner's machine:

- Every one of a frame's page draws was the terrain's: 122 a frame after gap 23, 9.2 million triangles, 4.8 ms of
  the page's thread.
- Its patches need many times the cap, so a frame drew the cap's worth in turn and a page held the terrain's shadow
  on some frames only.
- A patch's box in the caster table was its flat grid's (y from the skirt's depth to 0), not the lifted surface's:
  a hill's pages were found where its footprint is, not where it stands.

The terrain doesn't move. Its vertex stage reads the heightmap unfiltered at a texel's centre and doesn't blend
between levels of detail (`terrain/terrainMaterial.ts`), so the lifted position of a vertex can be had exactly
outside that shader, from the heights texture and the patch's matrix.

## Decision

**A heightfield is a caster kind of the virtual shadow raster.** A bin of kind `heightfield`
(`vsm/raster.ts`, `VsmRasterBin.field`) draws with a third caster program. Its vertex stage does what the
terrain's does: the patch's matrix is the caster's world in the field's space (`toField × world`, `toField` the
inverse of the field's world, in the bin's uniform), the vertex's sample is the one nearest its place in the field,
loaded unfiltered and clamped to the field, and a skirt vertex hangs the patch's y scale below it. The caster's
world then places the lifted vertex, and the rest is any caster's: into the pair's map, into its page, clipped to
the page. The heights are the bin's own bind group (a `texture_2d<f32>`, read in the vertex stage with
`textureLoad`).

**A mesh says it is a heightfield's** (`babylon/heightfieldCasters.ts`): `markHeightfieldCaster(mesh, field)` with
the heights texture, the field's size (extent x and z, height of a full sample, samples a side), a version that
counts up when the samples or the shape change, and each thin instance's height range. The mark promises the
patch's shape (a unit grid at y = 0, skirts at y = −1, an instance matrix of span, corner and skirt depth) and the
lift above. The terrain's drawing marks its meshes (`terrain/terrainDrawing.ts`); the patch selection gives each
chosen patch its node's lowest and highest sample (`PatchSelection.low`, `high`, from the tree's own ranges).

**The caster feed draws a marked mesh raw** (`babylon/virtualShadowCasters.ts`). Its parts never take the Babylon
path. Their bins are `heightfield` bins, set again when the terrain moves or the render origin does (the inverse
world changes). A row's box is the patch's footprint from its skirt below its lowest height to its highest. Its
rows are still like any other's, so the static pool keeps the terrain and a page is drawn when it is made or when a
patch under it changes. A new version is a move of every row (the same patches are another surface); another
heights texture makes its casters again. Until the heights are on the GPU the rows are hidden.

**What changes a terrain's pages.** The patch selection follows the eye, not the view's frustum, so a camera that
turns changes nothing. A camera that moves makes patches split and merge in rings; each one that goes or comes
dirties the pages under its box, which are drawn again with the patches there now. That is what Unreal does for a
landscape that isn't Nanite: its pages are cached and a change of level of detail invalidates them.

**Babylon's shadow maps are as they were.** Cascades and point and spot lights' maps on the tiers without virtual
shadow maps still draw the terrain through its shadow-depth wrapper.

## Alternatives considered

- **Bake each patch's lifted positions into a vertex buffer of its own.** The raster would need nothing new, but a
  hundred buffers are made and dropped as the camera moves, each needs a Babylon mesh or a second way into the
  feed, and each is a bin of its own (a hundred, against the sixteen a terrain needs here).
- **Keep the Babylon path and cache its draws:** merge a still Babylon-path caster into the static pool when its
  page is made. The CPU doesn't know which pages the GPU made this frame; it would need that list read back a frame
  late, and the draw is still one a caster and page with the whole mesh in it. This is the right fix for a graph
  material with a still vertex offset, which stays open (ADR 0821).
- **Raise the cap on page draws.** The terrain's patches would need several hundred draws a frame of 2,560
  triangles a patch and more, every frame, for a surface that doesn't change.
- **Leave the terrain out of the virtual maps.** No cost and no terrain shadow on the tier meant to look best.
- **A fixed, coarse shadow mesh for the whole terrain.** No invalidation as the camera moves, but the shadow
  wouldn't match the surface it falls on: a hill's shadow would start off the hill's own slope.

## Consequences

**Positive**

- The terrain's shadow in the virtual maps is whole on every frame, and drawn only where a page is new or a patch
  changed. The page draws of a scene whose only such caster was terrain go to zero. Measured on the tech demo's
  Cinematic tier on the owner's machine (ADR 0821, gap 24): the title view's page draws 122 → 0 a frame, the
  triangles the CPU asks for 15.5 → 6.3 million, the frame's median 35 → 30 ms; and the hill there casts a shadow
  across the plain, which the page draws didn't show.
- A patch's pages are found by its real box.
- The raster's vertex stage is the terrain shader's lift, statement for statement, so the shadow lies on the
  surface that is drawn.

**Negative / costs**

- Two places hold the lift: `terrainMaterial.ts` and the raster's heightfield program. A change to one (a blend
  between levels of detail, another height encoding) must be made in the other; the mark's contract in
  `heightfieldCasters.ts` says what both rely on.
- A camera that moves dirties terrain pages as patches change level. Sculpting makes every patch of the terrain a
  mover until it settles.
- The raster's per-bin uniform grows from 32 to 112 bytes (of a 256-byte slot), and it compiles one more program.
- `vsm/raster.ts` now knows the heights' encoding (a 16-bit sample in two 8-bit channels).

## Deprecates

Nothing. The terrain's shadow-depth wrapper stays for Babylon's shadow maps.

## Open questions

- A graph material with a still vertex offset, or a cut-out graph, still takes the Babylon path every frame (ADR
  0821's open question).
- Which patches a sculpt changed isn't known to the feed, so all of the terrain's rows move.
- Terrain details (grass, ADR 0761) are other meshes and aren't changed by this.

## References

- `src/engine/render/vsm/raster.ts` (the `heightfield` program), `src/engine/render/babylon/heightfieldCasters.ts`,
  `src/engine/render/babylon/virtualShadowCasters.ts`, `src/engine/render/babylon/terrain/terrainDrawing.ts`,
  `src/engine/render/babylon/terrain/terrainMaterial.ts` (the lift it mirrors),
  `src/plugins/terrain/runtime/quadtree.ts`.
- ADR 0821, gap 24: the measurements.
- Unreal Engine, Virtual Shadow Maps documentation: cached pages and invalidation; landscape without Nanite.
