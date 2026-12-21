# 0813. A draw sets textures only when its own are behind, caster rows are set only when they change, and fog reads at most three virtual shadow levels

- **Status:** Proposed
- **Date:** 2026-12-21
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0735, 0737, 0741, 0782, 0786, 0809, 0811, 0812

## Context

A review of 0811 and 0812 for frame rate found work done every frame that changed nothing, and work whose size grew
with the scene. None of it was measured on a GPU; each item below is what the code did.

1. **Every full bind set every texture (0811).** 0811 forces Babylon's rebind whenever a full bind writes to another
   material context than the last one. On WebGPU each draw has its own context, so that is nearly every full bind. A run
   of draws sharing one material (water, skin, graphs, deformed meshes: the ones 0735 can't keep) set all its textures
   again for every draw, every pass, every frame.
2. **Casters that always move had every row set every frame (0812).** The feed counted a row that is a mover for any
   reason as "still settling", so a skinned or wind-driven caster, or one on the Babylon path, was written and handed to
   the caster table each frame though nothing about it changed. A batch with one member settling after a move wrote all
   its rows for the 30 to 480 settle frames.
3. **A render-origin rebase made every caster a mover** (0786 §3.2). The caster table moves its rows by the origin's
   move; the feed kept the old space's worlds and saw every mesh as moved, so every page was drawn into the composite
   pool for the settle frames after each rebase.
4. **A thin-instance count change rebuilt the batch.** A caster batch that gained or lost one member released every
   caster and made them again. A batch of thousands overflowed the table's 4,096 dirty boxes, which invalidates every
   map.
5. **Fog walked every level on a miss (0812).** `mycoVsmSun` tries each level from the froxel's to the last. A froxel
   whose page isn't in yet (a new view, a moved sun, the cap reached) read up to all of them, each a page-table read
   and four depth compares, for every froxel of the grid.
6. **Froxel marking did its depth maths twice** (each slice boundary as one slice's end and the next one's start, with
   the grid's constant scale worked out each time), **and ran when the fog doesn't read the sun** (no sun, a black sun,
   `sunScale` 0).
7. **The tech demo's `IndoorFog` looked up every Fog each frame per zone**, an array and a closure a frame, to set values
   that hadn't changed.

## Decision

Per-frame work is done for what changed. Nothing here changes what a settled frame draws; the one case where a frame
may differ while pages stream in is in §3.

1. **A full bind is forced only when the draw's own textures are behind** (`babylon/steadyMaterials.ts`). The module
   records the last full bind: its material, shader, frame, render, pass and material context. A later full bind of the
   same material and shader in the same pass skips the force when its own context holds, for every texture and sampler
   name the shader declares, what that context holds. Babylon's `_mustRebind` skip is then as right as it is with one
   shared context. A context that is behind differs in a name and is forced: a new environment (0811's case), a texture
   loaded since, a draw never bound, a per-mesh texture (bones, morph targets).
2. **A caster's row is set only when it changes** (`babylon/virtualShadowCasters.ts`).
   - An entry lists its rows that are movers by their own motion. A frame with nothing else to write steps only those,
     and sets one again when it turns still. A caster that always moves lists nothing.
   - The feed follows the render origin (`OriginFollower`, a fourth constructor argument; `virtualShadowTask.ts` passes
     the scene's). On a rebase it moves its rows' worlds and boxes by the origin's move, as `VsmCasterTable.rebase`
     does, and a row then found within 1 mm of where the rebase put it has not moved.
   - A thin-instance count that changes alone keeps the casters of the instances still in the buffer. Instances are
     matched by world matrix, since a batch lists its members in order and one leaving moves every later one up. The
     rest are added or removed. When the table is too full for the added ones, the casters are made again as before.
3. **Fog reads the froxel's level, the next one, then from the coarse level on** (`mycoVsmSunOrCoarse` in
   `vsm/receiver.ts`; the coarse level returns to `VsmMaterialState` and rides in `mycoVolVsm.w`). The coarse level
   covers the whole shadow distance from its first frame, so a miss costs three levels where it cost up to all of them.
   Materials keep `mycoVsmSun`, unchanged: one level's lookup is now `mycoVsmSunAt`, which both share. A frame differs
   from 0812's only where a froxel's own level and the next are not in but one strictly between them and the coarse
   level is: the fog there is shadowed from the coarse page until its own arrives.
4. **A froxel column walks its slice boundaries once** (`MARK_FROXELS_KERNEL`; `vsmSliceScale` and `vsmSliceAt` in
   `vsm/rules.ts`, which `vsmSliceDepth` is now made of). It requests the same pages as before.
5. **Froxels mark pages only when the fog reads the sun** (`BabylonVolumetricView.vsmFroxels` is null without a sun the
   fog scatters).
6. **`IndoorFog` sets the Fogs when its thinning or the tier changes**, and looks again every half second while the
   camera is inside, so a Fog made or switched to analytic then is still thinned.

## Alternatives considered

- **Mark every other froxel column or slice each frame** — halves the marking. Not chosen: pages would arrive a frame
  late along shaft edges, which is a visible change.
- **Compare texture stamps or an epoch, not the textures** — cheaper than walking the shader's names. A stamp doesn't
  cover textures a plugin binds for the view, and an epoch needs every writer to bump it.
- **Keep thin rows by index on a count change** — simpler. A member leaving shifts every later index, so those rows
  would read as moved and go to the composite pool.
- **Rebase the feed by re-reading every mesh without tolerance** — a rebase rounds a place anew, so exact compares
  call most rows moved.

## Consequences

**Positive**
- Draws of a shared material that can't be kept set their textures once a pass.
- Skinned and wind casters, and settled batches, cost nothing in the feed while they stand.
- A rebase and a batch's count change no longer redraw the shadow pages under every caster.
- Fog's cost on a miss is bounded.

**Negative / costs**
- `steadyMaterials.ts` now also relies on `WebGPUMaterialContext.textures` and `.samplers`, and on
  `shaderProcessingContext.textureNames` and `.samplerNames`: re-check on each Babylon upgrade.
- A count change matches instances with a hash over their matrices: one pass over the batch on that frame.
- None of this was measured on a GPU, and no e2e spec has run on it.

## Deprecates

Nothing.

## Open questions

- On Low, `IndoorFog` still thins the scene's Fog indoors, and the sky's lighting is still baked again on each crossing
  (0809, at most once per `rebakeInterval`). Removing it means the sky's bake stops following the zone, which changes
  Low's indoor ambient light. That stays the separate decision 0812 named.
  *Answered by [0814](0814-indoor-fog-is-an-engine-component-and-the-sky-bake-keeps-the-authored-fog.md), which also replaces the sample script §6 changed with an engine component.*

## References

- `src/engine/render/babylon/steadyMaterials.ts`, `src/engine/tests/steadyMaterials.test.ts`
- `src/engine/render/babylon/virtualShadowCasters.ts`, `virtualShadowCasters.test.ts`
- `src/engine/render/vsm/receiver.ts`, `rules.ts`, `marking.ts`; `src/engine/render/babylon/froxelPasses.ts`, `volumetricFog.ts`
- `samples/techdemo/scripts/behaviors/IndoorFog.ts`, `src/engine/tests/techdemoStations.test.ts`
