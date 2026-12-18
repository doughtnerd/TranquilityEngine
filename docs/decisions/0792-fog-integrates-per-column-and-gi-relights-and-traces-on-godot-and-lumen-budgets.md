# 0792. Fog integrates per column, and GI relights and traces on Godot's and Lumen's budgets

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0675's pass 3 on WebGPU, and 0784 §4's voxel relight periods and §6/§9's probe trace distance)
- **Related:** 0675, 0771, 0784, 0791

## Context

With every pass timed (ADR 0791), the Night City bench at Ultra (1920 × 1080, AMD 8060S) spent about 34.6 ms of GPU a
frame. Timing GI's kernels one by one put its world and view passes at about 10.6 ms: the screen probes' trace 3.3 ms,
voxel relighting 2.8 ms, world probe tracing 2.0 ms, the rest under 1 ms each. The fog's integration ran as 6–7
full-atlas prefix-scan passes, 1.8 ms.

What the references do (confirmed in source or cvar registrations):

- **Godot** (`servers/rendering/renderer_rd/shaders/environment/volumetric_fog_process.glsl`, `MODE_FOG`): one compute
  invocation per froxel column walks its slices front to back and stores each. SDFGI relights its cascades every few
  frames (`frames_to_update_lights`, default every 4) and spreads each probe's rays over a history window.
- **Unreal**: the surface cache's direct lighting updates 1/32 of its texels a frame
  (`r.LumenScene.DirectLighting.UpdateFactor` 32, radiosity 64). Lumen's screen probes are 16 px apart with 8 × 8
  octahedral maps (`r.Lumen.ScreenProbeGather.DownsampleFactor` 16, `TracingOctahedronResolution` 8): ours already are.
  Its world radiance cache traces 300 probes of 32 × 32 rays a frame at Epic (`NumProbesToTraceBudget`,
  `ProbeResolution`), about our 4,096 × 64. The SIGGRAPH 2022 Lumen talk (Wright, Narkowicz, Kelly) shortens screen
  probe traces and interpolates the world cache on a miss; the cache is "solving lighting further than two meters".

Ours differed in three places: a log₂ Z scan instead of a column walk; relighting the nearest voxels every 2 frames;
and screen probe rays tracing the field 16 m before the world probes answered. Timing variants showed the trace
distance was most of the screen probes' cost (16 → 4 m: 3.3 → 1.75 ms; 32 → 8 screen steps saved only 0.56 ms).

## Decision

We will:

1. **Integrate fog per column on WebGPU.** `VOLUMETRIC_INTEGRATE_WGSL` (`froxelPasses.ts`): one invocation per (x, y)
   column, 8 × 8 a workgroup, forms each froxel's segment (`mycoFroxelSegment`) and composes it onto the running total
   (`mycoFroxelCompose`), storing each slice into a storage `rgba16float` atlas the view owns and imports into the graph
   (`volumetricFog.ts`). Same maths and same atlas, so every reader is unchanged. WebGL2 keeps the scan.
2. **Relight GI's voxels every 4, 8, 16 and 32 frames** by clipmap (`worldSchedule.ts`' `VOXEL_PERIODS`, was 2, 4, 8,
   16), Godot's default cadence for the nearest; Unreal amortizes further.
3. **Stream a face's light reservoirs together** (`worldKernels.ts`' `voxelLight`): each light in the cell's list is
   evaluated once and offered to every pick's reservoir, instead of the list being walked once per pick. Same
   distribution, a quarter of the evaluations at Ultra.
4. **Trace screen probe rays 4 m** before the world probes answer (`giRules.ts`' `probeTraceDistance`, `medium` and
   `high`, was 16 m): two world-probe cells in clipmap 0 (1.6 m apart), as Lumen hands its screen probes to its world
   cache past about 2 m.

## Consequences

- At Ultra, A/B against the previous build: GPU 34.6 → 30.3 ms; the frame 34.5 → 33.6 ms. The fog's integration is
  0.3 ms (was 1.8); GI's voxel relighting 1.3 ms (was 2.8); the screen probes' trace about 1.75 ms (was 3.3). The frame
  is now bound by the main thread, not the GPU.
- Light changes reach the voxel lighting up to 4 frames late nearby, 32 frames far away, as in Godot. Bounce light
  from 4–16 m away now comes from the world probes rather than the field trace: softer, and coarser where the probes are
  1.6 m apart.
- The fog integration relies on a plain frame graph pass, which declares no textures: the task names its input in its
  `dependencies` so the graph keeps it alive.

## Alternatives considered

- **A cheaper scan (radix 4).** Fewer passes (about 0.7 ms saved), still a full atlas each; the column walk is what
  Godot and Unreal do and costs 0.3 ms.
- **Fewer world probes a frame or fewer rays a probe.** Ours already match Unreal's Epic budget; kept.
- **HZB screen traces.** Unreal's help text calls them about 3× slower than fixed steps; the field trace, not the screen
  steps, was the cost.

## References

- Godot `volumetric_fog_process.glsl` (MODE_FOG), `gi.cpp` / `sdfgi_integrate.glsl`, `rendering_server.cpp` project
  settings: https://github.com/godotengine/godot
- Unreal cvars (UE 5.4 cvar wiki): https://indxzero.github.io/ue544cvarwiki/articles/r.lumenscene.directlighting.updatefactor,
  `r.lumen.screenprobegather.radiancecache.numprobestotracebudget`, `…radiancecache.proberesolution`,
  `r.lumen.screenprobegather.downsamplefactor`, `r.lumen.screenprobegather.screentraces.hzbtraversal`.
- D. Wright, K. Narkowicz, P. Kelly, "Lumen: Real-time Global Illumination in Unreal Engine 5", SIGGRAPH 2022 Advances:
  https://advances.realtimerendering.com/s2022/
