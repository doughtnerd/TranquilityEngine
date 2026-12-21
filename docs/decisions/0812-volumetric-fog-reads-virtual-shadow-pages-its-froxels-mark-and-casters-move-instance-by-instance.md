# 0812. Volumetric fog reads the virtual shadow pages its froxels mark, and casters move instance by instance

- **Status:** Proposed
- **Date:** 2026-12-20
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0675, 0741, 0782, 0786, 0794, 0809, 0811

## Context

On every tier with virtual shadow maps (Medium, High, Ultra, Cinematic), the tavern of the Golden Hour Harbour tour filled
with bright fog. The sun's in-scatter was unshadowed indoors. With `Graphics.virtualShadows` off (cascades), the same fog
showed crisp shafts through the windows and a dark room. The sample's `IndoorFog` hid this by thinning the scene's Fog to
5 % inside the room, and each crossing rebaked the sky's lighting (0809, 0811's open question).

We followed the lookup's two depths (the receiver's and the stored one) in debug builds. Almost every texel the fog read
held no caster at all, not even the floor. The page table said the pages were valid. They were empty because two faults
in the caster feed (`babylon/virtualShadowCasters.ts`) kept the tavern out of them:

1. **A thin-instanced mesh's rows were boxed by the mesh's bounds.** The core culls a caster against a page by its row's
   box (`vsmOverlaps`). Each row's box was the mesh's bounding box through the instance's world. For a thin-instanced
   mesh, Babylon's bounding box covers every instance, and a caster batch (`meshBatches.ts`) doesn't sync its bounds at
   all (`doNotSyncBoundingInfo`), so they are NaN. Rows of the tavern's batched walls, roof and beams had NaN boxes or boxes
   hundreds of metres away, so no static page ever drew them. The casters' union reached 262 km, which set every sun
   level's depth range.
2. **Motion was the mesh's, not the instance's.** A batch's instance buffer is written again whenever any of its
   members moves. The feed counted that as the whole mesh moving, so every instance of the batch became a mover. Movers
   draw only into composite pages, which are composed only for this frame's compose list. Surfaces still looked right
   through the compose list. Fog that read anywhere else found the static pool, with no tavern in it.

The fog's lookup also read the sun's coarse level only (`coarseLevel`: 128 m pages, a 1 m texel on Cinematic). That is
far coarser than the froxels, and Unreal no longer does it. UE 5.7 marks pages from the volumetric fog's froxels
(`GeneratePageFlagsFromFroxels`). Earlier versions marked coarse pages for fog (`r.Shadow.Virtual.MarkCoarsePagesDirectional`).

## Decision

We will make the caster feed's rows right, and have fog read pages at its own resolution, as Unreal does.

1. **A thin instance is boxed by its geometry.** A row of a thin-instanced mesh takes its geometry's extent (Babylon's
   `Geometry.extend`) through its world. A mesh without thin instances keeps its bounding box.
2. **Each row follows its own motion (0741's rule).** A mesh's world matrix or thin-instance version changing only says
   to look. A row moved when its world differs from the one it held, and it becomes a mover (composite pool) by its own
   `CasterMotion`. Its still neighbours stay in the static pool. The `always` causes (skinned, morph targets, a moving
   material, a fade, the Babylon path) are still the mesh's. A row that is settling is stepped every frame until it is
   still again.
3. **Volumetric fog marks its froxels' pages.** A view with a fog grid hands the core its grid
   (`VsmViewState.froxels`: columns, rows, slices, depth range and distribution). After the pixels' marking,
   `MARK_FROXELS` walks each froxel column up to the furthest opaque depth under it (the column's centre and its four
   corners). For each slice there, it requests the sun page at the slice's world point for the froxel's width
   (`vsmFroxelFootprint`, at `vsmSliceDepth`: the fog grid's own slice rule). The fog's lookup reads the level of that
   width with the sun's level bias, and falls back to coarser pages as surfaces do. The coarse pages stay resident within
   `shadowDistance`, as before.
4. **The parameters slot grows to 512 bytes** (`PARAMS.WORDS` 128) for the froxel grid. The cluster pairs keep their own
   256-byte slots.
5. **`IndoorFog` thins only analytic fog**: a Fog that isn't volumetric, or a tier without volumetric fog (Low). Where
   fog is volumetric, the walls and roof shadow it and the scene's Fog is left as authored, so crossing the door no longer
   rebakes the sky there. This answers 0811's open question for the volumetric tiers.

## Alternatives considered

- **Keep reading the coarse level.** It is resident, but a 1 m texel blurs every window shaft. Unreal moved to froxel
  marking for that reason.
- **Mark every page within the fog's distance.** This needs no depth, but it would request pages behind walls the
  camera never sees.
- **Mark from the camera's pixels only** (as before). Air between the camera and a surface would read whatever page a
  surface happened to request.
- **Treat a rewritten buffer as moved only for the rows past the first difference.** Batches refill in a stable order,
  but comparing each row's world is no dearer and doesn't depend on the order.
- **A local fog volume that clears fog indoors** (the earlier plan). Unreal has no subtractive fog volume. Volumetric fog
  is dark indoors because it is shadowed, which this makes true.

## Consequences

**Positive**
- Fog on the virtual-shadow tiers matches the cascade path: shafts through the windows, a dark room.
- Batched static geometry is cached in static pages and drawn once. Before, it was drawn (or missed) as movers each frame.
- The sun's depth range follows the real casters' bounds again, not a NaN- or bounds-inflated union.
- No sky rebake when the camera crosses into the tavern on Medium and above.

**Negative / costs**
- One more marking dispatch a view with fog (`columns/8 × rows/8` workgroups, each walking up to the furthest surface).
- More pages are resident: the air's pages at the froxels' level as well as the surfaces'.
- A batch with a moving member now compares every row's world each frame while its buffer changes (16 floats a row).
- The parameters buffer doubles (512 bytes a slot, five slots).

## Deprecates

The fog lookup's fixed coarse level, and `VsmMaterialState.coarseLevel`, which only it read (removed). The coarse
pages are still marked and kept resident within `shadowDistance`.

## Open questions

- Low still thins the scene's Fog indoors, and so still rebakes the sky on each crossing. Making the sky's bake ignore
  fog changes is a separate decision. (An earlier version of this line said Unreal's sky capture ignores height fog.
  It doesn't: Epic's Sky Light page lists Exponential Height Fog among what Real Time Capture includes, and leaves
  Volumetric Fog out.)
  *Answered by [0814](0814-indoor-fog-is-an-engine-component-and-the-sky-bake-keeps-the-authored-fog.md): `IndoorFog` is an engine component that thins the fog as drawn, and the bake keeps the authored Fog.*

## References

- Unreal Engine, *Virtual Shadow Maps*: https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine
- Epic, *Virtual Shadow Maps in Fortnite Battle Royale Chapter 4*: https://www.unrealengine.com/en-US/tech-blog/virtual-shadow-maps-in-fortnite-battle-royale-chapter-4
- Tests: `vsm/rules.test.ts` (froxel slices and footprints), `vsm/shadows.test.ts` (the froxel dispatch after the
  pixels'), `vsm/layout.test.ts`, `babylon/virtualShadowCasters.test.ts` (thin instances boxed by their geometry, and
  a moving instance among still ones), `engine/tests/techdemoStations.test.ts` (`IndoorFog` per tier).
- Checked on a GPU: the tavern at 138 s into the tour, on every tier.
