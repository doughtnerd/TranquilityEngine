# 0730. The top tiers render at native resolution, ambient occlusion runs at half, and the device gets every adapter feature

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** — (changes values chosen in 0111 and the default tiers of 0055)
- **Related:** 0055, 0111, 0675, 0677, 0698

## Context

The tech demo's Cinematic tier ran at 6.5 fps on a 3440×1440 screen with an AMD Radeon 8060S (153 ms a frame). We measured it in Edge, on the built editor, using per-pass GPU timestamps and traces of Chrome's GPU process:

- **Resolution.** Ultra rendered at 1.25 and Cinematic at 1.5: supersampling, at 1.6× and 2.25× the pixels. On that screen, Cinematic drew about 7 megapixels. At a render scale of 1, the frame took 88 ms. Unreal's Epic and Cinematic scalability levels both draw at 100% screen percentage.
- **Ambient occlusion.** High and ultra ran SSAO and its two blur passes at full resolution, with 32 and 48 samples. That cost 7.6 ms of a 3-megapixel frame; half resolution saved 5.4 ms of it. Unreal's and HDRP's ambient occlusion run at half resolution and upsample.
- **Volumetric fog.** The demo's Fog used `jitteredSupersampled` sampling (ADR 0677): four media points per froxel each frame. `jittered` evaluates one point and leaves the averaging to the temporal blend, as Unreal's volumetric fog does. It saved about 9 ms of frame time.
- **Device features.** Babylon's `WebGPUEngine` requests no optional features unless asked. The device had none of the adapter's features: BC texture compression, filterable and blendable 32-bit float textures, timestamp queries.

## Decision

- **Render scale.** The default Ultra tier and the demo's Ultra and Cinematic tiers render at a scale of 1. Quality above native will come from temporal upscaling, not from supersampling.
- **Ambient occlusion.** Every AO quality runs and blurs at half resolution (`AO_SETTINGS` ratio 0.5). Quality differs by sample count only: 8, 16, 32 and 48.
- **The demo's volumetric fog** uses `jittered` sampling.
- **Device features.** `createEngine` passes `enableAllFeatures: true`, so the WebGPU device gets every feature its adapter supports, as native engines use what the hardware offers.

## Alternatives considered

- **Keep supersampling and add dynamic resolution.** Dynamic resolution would scale the render down under load, but the top tiers would still ask for 2.25× the pixels on any large screen. A tier's own scale should be the one it can usually hold.
- **Lower the volumetric fog grid on Ultra and Cinematic.** Unreal's grid is as fine as ours. The cost was in evaluating four points per froxel, not in the grid.

## Consequences

**Positive**
- After all three changes, the demo's Cinematic frame on the same screen went from 153 ms to about 62 ms.
- WebGPU timestamp queries work on the device, so per-pass GPU timing can be measured (Babylon's `enableGPUTimingMeasurements`).

**Negative / costs**
- Half-resolution AO can bleed slightly at depth edges. The bilateral blur keeps most of it off.
- Jittered fog relies on the temporal blend: fog that changes fast can shimmer a little more than with four points.

## Deprecates

Nothing.

## Open questions

- About 40–50 ms of each frame is still CPU-bound. The renderer's main thread and the GPU process's `Queue::Submit` are both nearly saturated, at about 730 draws, 100 render passes, 40 submits and 1,700 buffer writes a frame. Of the draws, 416 are the sun's four shadow cascades; 33 of the submits are GPU particles; most of the buffer writes are instance matrices that Babylon uploads again for every pass.
- Temporal upscaling (as Unreal's TSR) for render scales below 1 on the top tiers.

## References

- Build log, "Cinematic frame rate" (2026-12-11).
