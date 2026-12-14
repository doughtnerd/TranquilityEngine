# 0748. Particles record less work each frame

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0126, 0670, 0675, 0731, 0747

## Context

JavaScript limits the tech demo's frame rate, and particles took 3.3 ms of it in the town and 3.4 ms in the harbour. The scene has 15 effects: eleven chimney smokes simulated on the GPU, and the spray, fire and spindrift simulated in JavaScript. Profiling showed work that wasn't needed or was recorded in many small pieces:

- **Fog from smoke, 0.8 ms.** Each smoke's particles also thicken the volumetric fog. All eleven were copied for it each frame, though the fog reads only four systems. The four were the first ones made, not the closest. Each copy was a render pass, and the main pass was started again after it.
- **Sorting, 0.5 ms.** Back-to-front order took 37 GPU dispatches a smoke. The JavaScript sort called a comparison function for every pair, dead slots included.
- **Bounds, 0.2 ms.** Finding the largest particle also worked out each one's colour.
- **The node's inverse matrix, 0.1 ms,** was worked out for every effect every frame, though most never move.

## Decision

- **Only the smokes the fog reads are copied: the four nearest each camera.** A camera's fog names them when it asks, and the next step copies them. One that has just become nearest joins a frame later.
- **On WebGPU that copy is a compute dispatch** recorded with the particles' other work (`fogSpheres.ts`). WebGL2 keeps its full-screen pass.
- **The GPU sort runs in blocks of 256 in a workgroup's own memory** (`bitonicPasses`). Up to 256 particles take one dispatch, 1024 take six.
- **The JavaScript sort packs each live particle's depth and slot into one number** and sorts those without a comparison function. The order is the same.
- **Bounds run only the parts of an output that decide its size.**
- **The inverse matrix is kept until the node moves.**

## Alternatives considered

- **Let the fog read more than four systems.** Each one costs every fog froxel another lookup on the GPU.
- **Sort every few frames.** Wrong order shows as flicker when the camera turns.
- **One dispatch for all effects of a kind.** The largest possible saving, but the effects' buffers would have to be shared. Worth its own record if particles matter again.

## Consequences

**Positive**
- Particles cost 1.8 ms in the town and 1.9 ms in the harbour, from 3.3 and 3.4 (unminified build, profiler on).
- Paired frame time, against the build before: harbour −2.1 ± 0.2 ms, town −1.3 ± 0.2 ms.
- The fog now thickens around the nearest chimneys rather than the first four made.

**Negative / costs**
- As the camera moves, which four smokes feed the fog changes, and a distant one can drop out.
- The fog copy now has two implementations, one per backend, over one shared shader function.

## Deprecates

Nothing.

## Open questions

None.

## References

- Build log, "Particle JavaScript" (2026-12-14).
- `bench/particles/parity.ts`: the GPU sorts against the JavaScript one.
