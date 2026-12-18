# 0791. GPU time counts every pass, mirrored views share and cull, and Ultra's many lights sample like Unreal's

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0780 §3.3's GPU timing, 0783 §9's `high` table row and 0785 §1's one view per probe)
- **Related:** 0735, 0737, 0780, 0783, 0785

## Context

The Night City bench ran at about 47 ms a frame at Ultra (1920 × 1080, no vsync, AMD 8060S). `Graphics.frameStats`
reported about 36 ms of CPU and 18 ms of GPU, so the frame looked CPU-bound. A CPU pass followed (replayed draws for more
materials, batched frame commands, change logs for mesh syncs, incremental visibility), and it brought the frame down to
about 47 ms, but no lower than the GPU work allowed. Two things were measured wrongly:

- `gpuMs` summed only Babylon's render passes. GI, many lights, virtual shadows and the fog's many-lights volume run in
  compute passes: about 23 of the frame's 40 GPU ms read as nothing. Timing every pass showed the GPU busy for the
  whole frame. Babylon's own pass timing also read each pass back with its own command encoder, submit and buffer map,
  about 50 extra submits a frame.
- `cpuMs` includes time the main thread is held back while the GPU is behind (at 960 × 540 it falls from 26 ms to
  15 ms).

With the whole GPU frame visible, three costs stood out that were not the features' own:

- Planar views culled through their oblique projection, whose far plane is skewed (Lengyel 2005), so the shop windows
  and mirror drew the walkers and signs of the whole street, about 840 draws a frame.
- Babylon's clustered light container drew its tile mask again for each scene renderer of a view (opaque, transparent,
  decals), rewriting the light data and flushing the command buffer each time, with all 1,521 lights.
- Ultra's many lights (`high`) sampled every pixel twice: 2 rays a pixel and 4.7 ms, where Unreal's MegaLights traces 1
  ray a pixel at every scalability level (`r.MegaLights.DownsampleFactor` 2, `NumSamplesPerPixel` 4).

## Decision

We will:

1. **Time every pass.** `GpuPassTimer` (`render/babylon/gpuPassTimer.ts`) marks the device's command encoders and, while
   timing runs, adds timestamp writes to every render and compute pass that has none of its own. It resolves the
   frame's queries once, after the frame's last submit, into one of four mappable buffers, and `gpuMs` is the sum of the
   frame's pass durations. Frames whose slot is still being read back go untimed. Dynamic resolution and the Stats view
   read this time. This is the one-query-set-per-frame read-back that Unreal does.
2. **Cull mirrored views at their far distance.** A planar view culls with the plain projection's four side planes, the
   mirror as its near plane and a far plane at the probe's `far` (else the camera's), along the mirrored view's forward
   axis. Coplanar probes whose views would match (far, layers, clip offset, resolution, refresh) share one view, as
   Unreal's planar reflections render one view per plane.
3. **Build each view's light grid once.** The clustered container's tile mask is drawn once per camera and frame (a
   renderer drawing the same camera's mask again in the same frame is skipped). Each view lists only the lights whose
   range reaches inside its frustum and far distance, and the lights' values are read once a frame rather than once a
   view (`render/babylon/clusteredLightCulling.ts`, over Babylon 8's `_updateLightData`).
4. **Sample many lights on a 2 × 2 grid at every quality.** `high` takes 4 samples on each 2 × 2 cell (1 ray a pixel,
   as Unreal's MegaLights) and keeps its longer traces, larger lists and wider spatial filter.

## Alternatives considered

- **Keep Babylon's pass timing and add compute passes by hand.** That needs a hook at each of 17 compute-pass sites and
  keeps one submit per timed pass. The encoder mark covers every pass, Babylon's included.
- **Time the frame's span** (an empty compute pass at each end). The span counts the time the GPU waits between submits,
  so a CPU-bound frame would read as GPU-bound and dynamic resolution would drop the scale for nothing.
- **Leave `high` at 2 rays a pixel and lower its resolution with dynamic resolution.** The bench and the tier keep
  native resolution; Unreal's MegaLights never samples every pixel, so the extra rays bought nothing it ships with.

## Consequences

**Positive**
- `gpuMs` and dynamic resolution see the whole GPU frame. The bench at Ultra went from about 47 ms to about 34 ms, with
  GPU and main thread now about level.
- The planar views draw about 75 draws a frame instead of about 840; the tile mask costs 0.8 ms instead of 3.1 ms.

**Negative / costs**
- The timer relies on WebGPU encoders being objects it can mark (a symbol property) and on patching their prototype's
  `beginRenderPass` and `beginComputePass` once; the light culling relies on Babylon 8's container internals.
- Ultra's many lights are noisier before denoising than they were (half the rays); the denoiser and the upscaler's
  history hide it as they do at `medium`.

## Deprecates

Babylon's `enableGPUTimingMeasurements` path in `GpuPassTimer` (removed). One planar view per probe (§1 of 0785; probes
on one plane now share).

## Open questions

- The fog's integration is still ⌈log₂ Z⌉ full-screen passes (1.8 ms at 128 slices). Unreal integrates each froxel
  column in one compute pass.
- The world step's visibility (occlusion raster 3 ms, `fillInput` 2.4 ms a frame on the main thread) could run off the
  main thread with a frame's latency, as Unreal's occlusion reads the previous frame.

## References

- `bench/nightcity/` and the render program log, 2026-12-17 entries.
- Unreal Engine 5 source, `ManyLights.cpp` (MegaLights' predecessor): `r.ManyLights.NumSamplesPerPixel` defaults to 4, "samples (shadow rays) per half-res pixel … 4 - 1 trace per pixel", laid out 2 × 2 (cvar wiki: https://indxzero.github.io/ue544cvarwiki/articles/r.manylights.numsamplesperpixel). The MegaLights downsample factor's default of 2 is from Epic's forums, not confirmed in source.
- Unreal's volumetric fog at Epic (`ShadowQuality@3`): `GridPixelSize` 8, `GridSizeZ` 128, as our `high`.
- E. Lengyel, "Oblique View Frustum Depth Projection and Clipping", 2005.
