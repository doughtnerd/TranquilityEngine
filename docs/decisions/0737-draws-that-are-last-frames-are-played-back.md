# 0737. Draws that are last frame's are played back, and the game view draws in batches

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0129, 0542, 0544, 0545 (stage 2), 0690, 0732, 0734, 0735, 0736

## Context

This is the first half of 0545's stage 2: what the GPU draws from is kept there, and the main thread handles what changed.

A steady draw already kept its commands (0734), its material values (0735) and its instances (0732). Babylon still walked the material, the bindings and the pipeline state of every draw in every pass to find out that nothing had changed. It also wrote the camera's, lights' and fog's values into every material's block, so a moving camera changed every draw.

The editor's game view drew each object as a Babylon instance of its own, because picking needs that, although nothing in a running game is picked. Exported games already drew in batches (0544).

## Decision

- **View values have a block of their own.** Our patch of Babylon's WebGPU shader processor moves the loose uniforms that `render/babylon/viewValues.ts` names (camera, fog, shadow matrices, jitter) out of each shader's block. One buffer per layout serves every draw of a view in a pass. WebGPU allows 12 uniform buffers a stage and a lit material uses them all, so the block is then a read-only storage buffer.
- **A draw is known by version numbers.** `drawStamps.ts` reads a material, a mesh and the scene's shared state once a frame and gives each a number that grows when something in it changes.
- **An unchanged opaque draw is played back.** `replayedDraws.ts` notes everything a draw's commands depend on: the versions, the view, the buffers, the effect and the pass's state. While they hold, the pass gets the draw's render bundle and Babylon doesn't run. Instances that moved are written into the buffers the bundle reads.
- **The game view draws in batches** until something needs a mesh per object: a pick, a selection, an outline or drawn bounds. It then switches to one mesh per object, as before.
- **A batch writes a pass's buffers only when their contents changed.** `MeshBatches` also supplies last frame's matrices. Babylon copied them itself after a draw, which on WebGPU took effect before the draw, so batched meshes had no motion vectors.

## Alternatives considered

- **Give every draw the view's values separately.** This is what Babylon did. Any camera movement then changes every draw.
- **Snapshot rendering (Babylon's own).** It freezes the whole scene. Objects can't appear, disappear or change material while it is on.

## Consequences

**Positive**
- Cinematic, frame limit off, against 0736, paired in one run: harbour 48.8 → 38.5 ms, town 40.8 → 35.2 ms.
- The geometry pass sends 46 draws a frame through Babylon instead of 234, and the main pass 29 instead of 225.
- The editor's game view now shows what the exported game does.

**Negative / costs**
- More of Babylon's WebGPU layer is patched, to check again on each upgrade.
- Skin, eye, hair, water, glass and graph materials, skinned meshes and transparent draws still go through Babylon.
- Clicking an object while the game runs rebuilds the view's batches once.

**Fixed on the way:** instances drawn one mesh per object shared a single lightmap placement, so the town's house fronts were lit by another instance's part of the lightmap and looked almost black.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "Played-back draws" (2026-12-14).
