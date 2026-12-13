# 0731. GPU particle work is recorded into the renderer's frame

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Chris Carlson
- **Supersedes:** — (changes how 0094 and 0126 submit their work)
- **Related:** 0094, 0126, 0370, 0730

## Context

Each GPU particle system submitted its own work, up to three times a frame: the simulation step, the depth sort and the copies into textures that material draws read. The tech demo made 42–48 submits a frame, about 35 of them from particles. wgpu's guidance is 1–5 submits a frame, and NVIDIA's for D3D12 is 5–10. In Dawn's D3D12 backend every submit executes its own command list and signals a fence.

A trace of Cinematic spent 27 ms a frame in `Queue::Submit` in the GPU process, only about 11 ms of it CPU time: the rest was waiting.

## Decision

- Particle steps, sorts and copies are recorded through `GpuCommands` (`render/gpuKernels/commands.ts`). On Babylon's WebGPU engine that is `FrameCommands`, which records into the engine's own upload encoder. Babylon submits it before the draws of the same flush, so particles add no submits. Tools with no frame use `ImmediateCommands`, which submits each piece.
- Recorded work runs at the submit, but `queue.writeBuffer` takes effect before everything in that submit. A system stepped twice in a frame would see the second step's uniforms in both. So contents that recorded work reads are written with `GpuCommands.write`, which stages them and records a copy in order.
- A buffer that recorded work uses is destroyed or mapped from `GpuCommands.submitted`, after the frame's last submit.

## Alternatives considered

- **One shared encoder and submit for all particles.** It needs an explicit flush before every submit Babylon makes, including its mid-frame ones, because sorts also happen while the frame is being drawn. Babylon's upload encoder already has that order.
- **Flush when a system is stepped twice.** Prewarming steps a system hundreds of times, with a submit each.

## Consequences

**Positive**
- The demo makes about 7.5 submits a frame instead of 42–48, and spends about 5.5 ms in them instead of 27.

**Negative / costs**
- The frame rate doesn't change yet: the main thread's JavaScript takes about 60 ms of each Cinematic frame and is the limit.
- A particle command that fails validation now fails the frame's submit, not only that system's.
- The alive count is mapped at the end of the frame, not right after the step.
- It relies on a private Babylon field (`_uploadEncoder`), as the kernels already do on `_device`.

## Deprecates

`GpuKernel.dispatch`'s `after` callback (`encode` on an encoder replaces it).

## Open questions

- Skinning still makes one submit of its own a frame (`GpuComputeBatch`); it could record here too.

## References

- [wgpu do's and don'ts](https://wgpu.rs/doc/wgpu/documentation/best_practices/dos_and_donts/index.html), [NVIDIA on command buffers](https://developer.nvidia.com/blog/advanced-api-performance-command-buffers/).
- Build log, "GPU particles in the frame's submit" (2026-12-13).
