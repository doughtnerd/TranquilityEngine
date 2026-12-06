# 0687. Indirect light comes from light probe volumes, with screen-space reflections and screen-space GI on top

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0053, 0054, 0110, 0222, 0274, 0685

## Context

Indirect light today is the environment's image-based lighting, optionally replaced inside reflection probes' boxes
(ADR 0054, 0110). That gives one ambient colour per probe box: a room lit by a sunlit window is as bright in its dark
corner as by the window, and a red wall casts no red. There is no reflection of nearby geometry except what a probe's
cube captured from its centre. Unreal (Lumen) and HDRP (Adaptive Probe Volumes, SSGI, SSR) answer both. A real-time GI
solution like Lumen needs ray tracing or signed distance fields that WebGPU and WebGL2 can't run at frame rate; probe
volumes are what HDRP ships on every platform, and the screen-space effects add what the volumes are too coarse for.

## Decision

**1. Light probe volumes.** A `LightProbeVolume` component (in the `environment` plugin) fills its node's box (`size`,
metres) with a grid of probes `spacing` metres apart (2; at most 64 per axis, 32,768 per volume). Each probe stores
irradiance as L1 spherical harmonics (4 RGB coefficients) and a validity (the share of its rays that didn't start inside
geometry).
- *Baking.* For each probe the scene is rendered into a 16-pixel cube (direct light, sky, emissive; the existing probe
  capture of ADR 0054 at another size) and projected to SH. `bounces` (2) repeats the bake with the previous result
  lighting the scene, so light bounces. Invalid probes (validity < 0.5) take their valid neighbours' average.
- *Refresh.* `refresh: "baked" | "onLoad"`. `baked` stores the result next to the scene
  (`<scene>.probes/<node-id>.lpv`: a small binary, header plus half floats) and loads it; the editor's **Bake light
  probes** command (Scene menu and the component's inspector) writes it. `onLoad` bakes on the GPU when the scene loads,
  spread over frames, so editor play and exported games behave alike without a build step.
- *Sampling.* The SH are uploaded as three RGBA16F 3D textures per volume. The PBR shader (through `pbrInjection.ts`, a
  new `irradiance` point) replaces the environment's diffuse irradiance inside a volume with the trilinearly
  interpolated SH, weighted by validity and offset along the normal (`normalBias`, 0.3 × spacing) against leaks, and
  blends to the environment over `blendDistance` (1 m) at the box's faces. Up to 4 volumes per camera (the nearest);
  overlapping volumes take the smaller one. Specular stays with reflection probes.
- The rules (grid layout, SH projection and evaluation, validity fill, the file format) live renderer-neutral in
  `render/probeVolume/`, unit-tested; the Babylon side bakes and binds.
- *As built (2026-12-06).* The component's fields are `size` (10×5×10), `spacing` (2), `bounces` (2), `refresh`
  (`onLoad` by default), `normalBias` (0.3, a share of the spacing), `blendDistance` (1) and `bakedData` (the `.lpv`
  file, asset kind `lightProbes`); `bake()` bakes now and resolves with the file's bytes (what the editor saves). The
  box is axis-aligned at the node's world position (the node's rotation and scale don't turn or stretch it, as with
  reflection probes). The three channel textures are one RGBA16F 3D texture per volume (`3·nx × ny × nz`, the
  channels' slabs side by side; the shader clamps to texel centres inside a slab), so each volume costs a material one
  sampler and all 4 nearest volumes are bound. Stored SH are pre-convolved (`c0 + c1·n` is irradiance over π, what
  Babylon's environment irradiance holds). Validity: 16 rays per probe, as long as the grid's step, picked against the
  captured meshes (a back face first counts as inside; thin-instance batches aren't hit); it acts at bake time through
  the fill, and the shader interpolates the filled probes without a per-texel validity weight. Baking captures 8
  probes a frame and waits until every captured mesh's material is ready for the capture; a bake again over an earlier
  one starts from it (its first bounce is lit by the old probes). The **Bake light probes** command is the
  component's Inspector button only: the editor SDK has no Scene-menu contribution point for plugins.

**2. Screen-space reflections.** `PostProcessing` gains `screenSpaceReflections` (off), `ssrIntensity` (1),
`ssrMaxDistance` (50 m), `ssrThickness` (0.5 m). Babylon's `FrameGraphSSRRenderingPipelineTask` runs after the render
pass, before TAA (so TAA resolves its noise), reading the geometry pass's depth, normals and a new reflectivity target.
Rays that miss fall back to the probe or environment reflection already in the image. The tier gains
`ssr: "off" | "low" | "medium" | "high"` (step count and resolution: low half-res 32 steps, medium half-res 64,
high full-res 128).
- *As built.* The pass runs after SSGI (so reflections show the bounced light) and reads linear view depth and signed
  view-space normals (Babylon's defaults). A ray's stride is set each frame so its steps cross half the image's longest
  side (`render/ssr.ts`), with hits refined between steps; reflections are weighted by Fresnel on the reflectivity
  target's specular colour, and the reflectivity threshold is 0.02 so dielectrics (F0 0.04) reflect too. Strength,
  distance, thickness and steps are per-frame values; the resolution is in the pass plan's key. SSR keeps no history,
  so it needs no motion vectors.

**3. Screen-space GI.** `PostProcessing` gains `screenSpaceGI` (off), `ssgiIntensity` (1), `ssgiRadius` (5 m). A
`ssgi` pass traces short rays in the depth buffer from each pixel (cosine-weighted, `rays` per pixel by tier) and
gathers the previous frame's lit colour where they hit, accumulates over frames through the velocity buffer (ADR 0685),
denoises with a depth- and normal-aware blur, and adds the result times albedo (a new geometry-pass target) to the
image before TAA, fading where rays leave the screen so the probes' irradiance stays. The tier gains
`ssgi: "off" | "low" | "medium" | "high"` (low: quarter-res, 1 ray; medium: half-res, 1 ray; high: half-res, 2 rays).
- *As built.* The parameters and the per-frame R2 ray samples are renderer-neutral in `render/ssgi.ts`; the passes'
  shaders are KSL (`render/babylon/ssgiShaders.ts`: trace, accumulate, a separable 7-tap depth- and normal-weighted
  blur, composite) and the task is `render/babylon/ssgiPasses.ts`. Each ray takes 8 quadratically spaced steps out to
  `ssgiRadius` and hits where it passes behind the depth buffer by less than a tenth of the radius. The "previous
  frame's lit colour" is a history copy of the SSGI pass's own output (before SSR and TAA) at the trace's resolution.
  The accumulation keeps 0.9 of its reprojected history, rejected off screen, where its stored depth differs by over
  10 % (disocclusion) and on a camera cut (the TAA cut detector of ADR 0685, which in the editor's scene view resets on
  each navigation step). The albedo target is 8-bit `PREPASS_ALBEDO`; the composite upsamples bilinearly (not
  depth-aware). The result is added to the image's lighting, which already holds the probes' irradiance.

**Tiers.** Defaults: Low `ssr off, ssgi off`; Medium `low, off`; High `medium, low`; Ultra `high, medium`. Light
probe volumes run on every tier (their cost is three texture reads).

## Alternatives considered

- **Lightmaps** — highest quality for static scenes, but need a UV2 unwrap at import, a CPU or GPU path tracer and a
  baked-asset pipeline per scene; probes cover dynamic objects too and bake in seconds. Kept as an open question.
- **DDGI (ray-traced probes updated each frame)** — needs hardware ray tracing (not in WebGPU) or SDF tracing.
- **Voxel cone tracing** — large 3D textures and leaks; Babylon's IBL shadows voxelise for occlusion only.
- **Store L2 SH** — 9 coefficients (7 textures) for sharper directional irradiance; L1 is HDRP's default and costs 3.

## Consequences

**Positive**
- Rooms get dark corners and colour bleeding; dynamic objects pick up the same indirect light.
- Reflections of nearby geometry; GI detail finer than the probe grid where it's on screen.

**Negative / costs**
- A bake step (seconds per volume) and a binary asset per volume when `baked`.
- Screen-space effects miss what's off-screen; they fade to the probes there.
- SSR and SSGI add two geometry targets (reflectivity, albedo) and several passes on High and Ultra.

## Deprecates

Nothing. Reflection probes keep specular; the environment remains the fallback.

## Open questions

- Lightmaps for fully static scenes.
- Moving or streaming probe volumes for open worlds.
- Light probe volumes' contribution to volumetric fog (ADR 0675) ambient.

## References

- Ramamoorthi & Hanrahan, "An Efficient Representation for Irradiance Environment Maps", 2001
- Unity HDRP Adaptive Probe Volumes documentation; Wronski, "Volumetric Fog", 2014 (validity)
- `src/engine/render/babylon/probes.ts`, `probeCapture.ts`, `pbrInjection.ts`, `frameGraph.ts`
- Babylon `FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask`
