# 0735. A material that hasn't changed is not bound again

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0732, 0734

## Context

After ADR 0734, binding materials was the largest part of a draw: about 11 ms of the harbour frame. On WebGPU, Babylon writes a WGSL material's values into one uniform block per shader, shared by every draw with that shader, so each draw of each pass writes all its values again. Yet each draw already has a GPU buffer of its own, which keeps its values from frame to frame.

Skipping every PBR bind, with the view's values frozen, took the harbour frame from 56.8 to 42.2 ms. That is the most this could save. Unity's SRP Batcher and Unreal's cached mesh draws keep material values on the GPU in the same way.

## Decision

- **A steady draw keeps its values.** `render/babylon/steadyMaterials.ts` replaces `PBRBaseMaterial.bindForSubMesh` on WebGPU. Before a bind it compares everything Babylon would read from the material, its textures, the mesh and the scene with what the draw was last bound with. If nothing changed, two binds running, the draw isn't bound.
- **The view's values come from the pass's first draw.** That draw binds in full, which works out shadows, fog, probes, occlusion and jitter. Later draws copy those from it and upload only if they changed. Shaders can share a first draw when they differ only in material and mesh defines.
- **Anything unknown is bound in full.** Each uniform and texture of a shader must be listed as the view's or the draw's own. A name that isn't listed excludes that shader.
- **A material plugin states its own values.** `MycoMaterialPlugin.keptValues` puts each value its binds read that isn't the view's. A plugin without it is always bound. `bindKept` binds textures that differ between meshes with one material (lightmaps).

Water, skin, hair, graph materials, refraction, translucency, detail maps, and moving or deformed meshes bind every time.

## Alternatives considered

- **Skip only the repeated settings within a bind** (compare each texture, sampler and buffer as it is set). Built and measured: harbour 61.5 → 60.8 ms, within the noise. Dropped.
- **A dirty flag on materials.** Cheaper than comparing, but colours are changed in place and textures finish loading later, and one missed place shows old values.
- **Freeze materials** (`material.freeze()`). It leaves the view's values behind as well, so fog, shadows and jitter would stop.

## Consequences

**Positive**
- 419 of 489 material binds a frame are skipped in the harbour view, 131 of 168 in the town.
- Harbour 57.1 → 51.3 ms, town 44.0 → 41.9 ms, switched on and off within one page over four launches. The same test on the old build showed less than 0.5 ms either way.
- Frames with it on and off differ no more than two frames of one build do, also after live edits of colours, texture scale, roughness and textures.

**Negative / costs**
- About 530 lines that rely on Babylon's internals (its binds, the uniform buffer's slots, the WebGPU contexts). Each Babylon upgrade needs them checked: a value Babylon starts to read must be added to `inputs`, or a change to it won't show.
- A new uniform, texture or view define in an engine plugin has to be added to the lists. Forgetting a uniform or texture costs only speed.
- The town gain varied between launches, from none to 4 ms.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.
- Whether water, skin and hair materials should state their values too. They are about 36 binds a frame in the harbour view, with refraction.

## References

- Build log, "Kept material values" (2026-12-14).
