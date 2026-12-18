# 0806. Skinning dispatches once a frame

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0370 "Rendering": the WebGPU executor)
- **Related:** 0370, 0371

## Context

On WebGPU each skinned mesh had its own kernel: its tables, its output buffer and one dispatch a frame, all recorded
into one compute pass. Night City's 250 walkers (370 vertices each) took 0.65 ms of GPU time. The same 250 dispatches
over an eighth of the vertices still took 0.60 ms: each small dispatch waits out its memory reads before the next
starts, so the cost was the dispatch count, not the work. Unity's batched GPU skinning dispatches every skinned mesh
at once; Unreal's skin cache runs its dispatches without barriers between them, which WebGPU cannot ask for.

## Decision

`WebGpuSkinRuns` batches:

1. Every run's tables are ranges of buffers shared by every run of its influence count: the vertex and morph tables
   (one copy per geometry, so a crowd of one model reads one copy), the params and a `runs` table (each run's first
   rows and first output vertex). A table grows by doubling and copies what it holds on the GPU.
2. A run's output is a range of a shared output buffer of 65,536 vertices (`SkinOutputRange`: buffer and byte offset;
   a larger mesh gets its own), made by the renderer's factory as before. Vertex 0 is never handed out, so every run
   is bound at an offset and Babylon gives every skinned mesh the same vertex layout (one pipeline).
3. `dispatch` queues the run; `flush` writes each output buffer's work table (two words per workgroup of 64: the
   run's `runs` row and its first vertex) and records one dispatch per output buffer (`skinBatchWgsl`, which runs the
   unchanged `mycoSkin` with each `in_` read offset by the run's rows).

WebGL2 (transform feedback) and the CPU executor are unchanged.

## Consequences

- Night City (Ultra): skinning 0.65 -> 0.02 ms, the frame about 24.6 -> 23.9 ms; the walkers draw as before (the same
  `mycoSkin` maths).
- Babylon binds each skinned attribute as its own vertex buffer at an offset instead of one interleaved layout.
- An output buffer's freed ranges are reused but the buffer is kept until the backend is disposed.
