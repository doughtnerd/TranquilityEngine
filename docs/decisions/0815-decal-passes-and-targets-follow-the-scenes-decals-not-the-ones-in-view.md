# 0815. Decal passes and targets follow the scene's decals, not the ones in view

- **Status:** Accepted (2026-12-21: the owner chose this fix in chat, after the diagnosis below)
- **Date:** 2026-12-21
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0785 §6: the DBuffer is asked for while the scene has an alpha or multiply decal batch, not
  while one of its decals is drawn)
- **Related:** 0080, 0109, 0395, 0698, 0699, 0779, 0785

## Context

ADR 0699 decided that shader variants follow the scene and the tier, not what is in view. The decals broke that rule in
three places:

- **A projector's batch followed the view.** `DecalRenderer.sync` (`plugins/decals/runtime/decalRenderer.ts`) skipped a
  `DecalProjector` whose alpha was 0 (past its `drawDistance`, or faded by a script) and disposed a batch no decal used
  that frame.
- **The DBuffer followed the batches' decals.** `DBufferDecals.request` (`render/babylon/decalBuffer.ts`) asked for the
  DBuffer while a batch had a decal to draw, and for 120 frames after.
- **The scene depth followed them too.** `BabylonDecals.updateDepth` held ADR 0109's depth pass while a batch had a decal.

So each time the camera left the last decal's range, the frame's layout changed, and again when it came back:

- The `dbuffer` and `decalResolve` passes came and went, which rebuilds the frame graph (`BabylonFrame`'s layout key).
- On a tier where nothing else reads normals, the geometry pass's normal target came and went with them. The plan's
  `geometry.normals` is ambient occlusion, SSR, SSGI, the DBuffer, the many-lights pass or GI (`render/passPlan.ts`),
  and the tech demo's Low tier has all but the DBuffer off. Every material the geometry pass draws then needs another
  variant (`PREPASS_NORMAL`, `SCENE_MRT_COUNT 2` against `SCENE_MRT_COUNT 1`).
- With no other reader of the scene depth, the geometry pass went as well.
- The batch's material left the scene, so `sceneHasQueue(scene, "decal")` changed (0779's decal-queue pass).

The warm-up (0080) draws a hidden decal per look (0785's warm item), so it warmed the layout with the DBuffer and never
the one without.

**Measured** (the tech demo's tour on Low, editor play mode, an integrated GPU, 2026-12-21): the variant report logged
about 100 lines in one second as the camera left the village, half of them geometry-pass variants with
`SCENE_MRT_COUNT 1`, and 18 more when it came back
(`+PREPASS_NORMAL +PREPASS_NORMAL_INDEX 1 +SCENE_MRT_COUNT 2 -SCENE_MRT_COUNT 1`). The frame rate dropped while they
compiled.

## Decision

**1. A projector keeps its batch while it is active.** `DecalRenderer.sync` asks for the batch of every active
`DecalProjector`'s look and order (`batchOf`), then adds the decal to it if it shows. A batch whose decals are all out
of range is handed over with a count of 0 and is disposed only when no projector uses its look. Spawned decals
(`Decals.project`) keep their batch while one is alive and shows, as before.

**2. The DBuffer follows the scene's batches.** `DBufferDecalSource.drawing()` becomes `present()`: whether the decal host
holds an alpha or multiply batch, with decals to draw or not. `DBufferDecals.request` asks for the DBuffer while it does,
and for 120 frames after the last one goes (unchanged: spawned decals that come and go don't rebuild the graph each
time). The geometry pass's normal target and 0785's passes stay as the camera moves.

**3. The scene depth follows them too.** `BabylonDecals.updateDepth` holds the depth pass while the host has any batch,
from `createBatch` on.

**4. What is drawn doesn't change.** An empty batch's box is disabled, as a hidden one's is. While the DBuffer is there,
its draw (which clears the planes) and its resolve run every frame, as they did on every frame with a decal in range.

## Alternatives considered

- **Warm both geometry layouts.** One more geometry-pass variant for every material on such a tier, and the graph is
  still rebuilt each time the last decal leaves or the first returns.
- **Keep the geometry pass's normal target whenever the decals feature is loaded, and let the DBuffer come and go.** No
  variant changes, but the graph is still rebuilt each time, and a scene with the feature loaded and no decals pays for
  the target.
- **Keep the DBuffer for the renderer's life once it has run.** Simpler in `decalBuffer.ts`, but a World whose decals
  were all removed keeps paying, and placed decals are as steady under this record.
- **Skip the draw and the resolve while no decal is drawn**, as 0699 §1 skips skin's blur. Later passes read the
  resolve's patched normal, so a skipped resolve leaves them a stale target. It needs a copy or a second set of handles;
  left as an open question.

## Consequences

**Positive**
- No pass, target or shader variant changes as the camera moves in and out of range of a scene's placed decals.
- The warm-up's layout is play's layout in a scene with placed alpha or multiply decals: its projectors hold their
  batches from the first sync.
- A decal coming back into range makes no batch, mesh or buffers: the batch it left is still there.

**Negative / costs**
- A scene with alpha or multiply projectors, none in range, now pays each frame for what it paid only with one in range:
  the DBuffer's three or four `rgba8` planes cleared, the resolve's full-screen pass, and, on a tier where nothing else
  reads normals, the geometry pass's `rgba16f` normal target. **Not measured:** this change was made without a GPU.
- Those targets and the packed `rgba32uint` texture stay allocated.
- An empty batch keeps its shared material and textures loaded.
- A scene with only additive projectors keeps the depth pass while one is active.

## Deprecates

`BabylonDecalBatch.drawsInDBuffer` (removed) and `DBufferDecalSource.drawing` (now `present`). 0785's sentence "the
provider asks for the DBuffer while the scene has a DBuffer decal drawn" no longer holds.

## Open questions

- **An idle DBuffer's cost.** Whether to skip its clears and resolve while no decal is drawn (see the alternative), once
  the cost is measured on a low tier.
- **Spawned decals.** The first spawned alpha decal in a scene with none still rebuilds the graph once, and the DBuffer
  goes 120 frames after the last one dies. A project that spawns them can name a decal prefab in the scene's
  `settings.preload`, which warms the look but doesn't hold the DBuffer.
- **Streamed cells.** A cell's static decals hold their batches while the cell is loaded (0786), so the last such cell
  unloading still removes the DBuffer.

## References

- `src/plugins/decals/runtime/decalRenderer.ts` (`batchOf`), `src/engine/render/babylon/decalBuffer.ts`
  (`DBufferDecals.request`), `src/engine/render/babylon/decals.ts` (`present`, `updateDepth`).
- Tests: `src/engine/tests/dbufferDecals.test.ts` ("stays while the scene has an alpha decal that isn't drawn"),
  `src/plugins/decals/runtime/decals.test.ts` ("its batch stays, empty, while the projector is there").
- ADR 0699 §1, the same rule for skin's subsurface targets.
