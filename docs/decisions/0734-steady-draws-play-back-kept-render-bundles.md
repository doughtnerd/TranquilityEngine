# 0734. A steady draw plays back its kept render bundle

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-13
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0244, 0698, 0732, 0733

## Context

On WebGPU, Babylon looks up the pipeline and sets every buffer and bind group again for each draw of each pass, though most draws are the same as last frame's. Its non-compatibility mode keeps one render bundle per draw context and plays it back instead. ADR 0733 tried it: the GPU refused the frames, because kept bundles used instance buffers that had since been replaced.

Babylon drops a kept bundle only when the draw's uniform buffers, textures or samplers change. It leaves vertex and index buffers, pipeline state, pass formats and the index range to the application. The engine changes all of them.

## Decision

- **Every WebGPU engine runs in non-compatibility mode.** `createEngine` (ADR 0244) turns it on through `keepDrawBundles` (`render/babylon/drawBundles.ts`).
- **A bundle is played back only if the draw would record the same commands.** Before each draw we compare its effect, pipeline state, formats, sample count, range, instance count, index buffer and the GPU buffer behind each vertex attribute with what the bundle recorded. Any difference drops the bundle.
- **Instanced meshes draw directly.** In this mode Babylon makes every instanced draw indirect, so that a bundle survives a new instance count. WebGPU has to validate each indirect draw's arguments, so only draws that ask for one are indirect; a new count records again.

## Alternatives considered

- **Drop bundles where buffers are replaced.** Cheaper per draw, but buffers are replaced in several places in Babylon and the engine, and one missed place breaks the whole frame.
- **Babylon's snapshot rendering** (one bundle per pass, for a scene that doesn't change). It would save far more, but objects that appear, move between levels of detail or change material would need the pass recorded again.
- **Stay in compatibility mode.** Simpler; see the costs below.

## Consequences

**Positive**
- About 95% of draws play back their bundle with a still camera.
- Frame times, old and new builds run three times each in balanced order: town 54.6 → 52.9 ms, harbour 61.1 → 60.5 ms. No GPU errors with a still or a circling camera.

**Negative / costs**
- **The gain is small:** about 3% in the town and within the noise in the harbour view. Encoding was only about 4 ms of a 58 ms frame, and the comparison takes back part of that. Most of a draw's cost is binding its material and uploading its uniforms, which bundles don't touch.
- With the camera circling, draws whose instance count changes record again (about 40 a frame).
- It reads more of Babylon's internals, to check again on each upgrade. A pipeline state Babylon adds later must be added to the comparison.

## Deprecates

Nothing.

## Open questions

- Whether a material that hasn't changed can skip its binding. That costs about 11 ms a frame in the harbour view and is the largest part of a draw.
- The e2e specs haven't run on this mode. Occlusion queries take another path in it.

## References

- Build log, "Kept render bundles" (2026-12-13).
