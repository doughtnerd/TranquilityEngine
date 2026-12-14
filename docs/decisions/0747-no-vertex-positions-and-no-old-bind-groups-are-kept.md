# 0747. No vertex positions and no old bind groups are kept

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0080, 0108, 0542, 0736, 0746

## Context

The tech demo's JavaScript heap grew each time the quality tier changed. Sampling what stayed allocated, in the build before this, named two holders, both in Babylon 9.32:

- **Vertex positions.** The first thin-instance matrices a mesh gets make Babylon work out its bounds. Doing so it also keeps every vertex's position as a `Vector3`, in case a ray is cast at the mesh. Each batch source and each of the warm-up's meshes had its own copy, though they share vertex buffers: 240 MB after three visits to Low and 383 MB after six. The warm-up's meshes stay reachable after they're disposed, because Babylon's materials remember the last mesh they drew.
- **Bind groups.** On WebGPU Babylon remembers every bind group it made, by the ids of its buffers and textures, and never forgets one. Each tier switch replaces most of them, and about 4 sets are new each frame even with no switch. That was about 10 MB a visit.

## Decision

- **Bounds are worked out without keeping positions.** `setThinInstanceMatrices` does it before Babylon would, and the warm-up now goes through it too. Lines and trails do the same. Babylon makes the positions itself if a ray is cast at such a mesh.
- **Babylon's memory of bind groups starts over past 8192 sets** (`bindGroupLimit.ts`). A draw holds its own bind groups, so only those that change are made again.

## Alternatives considered

- **Forget a bind group when its buffer or texture is freed.** Exact, but the memory is a tree keyed by every id in turn, so finding one means walking all of it.
- **Turn Babylon's memory of bind groups off.** Draws that alternate between a few sets would make them again each time.
- **Clear the materials' last mesh when the warm-up disposes one.** Reaches into every material, and the meshes are small once the positions are gone.

## Consequences

**Positive**
- Unminified build, heap at the first visit to Low: 640 MB before, 440 MB after.
- Growth: before, 919 to 1126 MB from the third visit to the eighth. After, it levels off: 510 to 525 MB over four visits after about ten.
- Starting the memory over costs no measurable frame time: 26 forced restarts, 24 to 33 ms a frame, the same as the frames between.

**Negative / costs**
- Two more places rely on how Babylon works inside. Both say so, and need a look at each upgrade.
- The first visits still add a few MB each, until every shader variant of both tiers has been compiled once.

## Deprecates

Nothing.

## Open questions

None.

## References

- Build log, "Heap growth over tier switches" (2026-12-14).
