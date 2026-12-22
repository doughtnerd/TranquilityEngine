# 0783. On WebGPU, local lights are sampled per pixel and their shadows traced: a few lights chosen by importance from a light grid and last frame's visible lights, traced through screen depth, virtual shadow pages and the global distance field, and denoised into lighting textures that opaque materials read; clustered lights stay for blended surfaces and WebGL2

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; budgets provisional until the wave-0 spikes; S4 decides visible lists vs ReSTIR); amended by 0821 (a draw compiles the pass in by its camera's plan, not by the pass's first output)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** — (on WebGPU with the tier's `manyLights` on, it replaces 0079's clustered loop in opaque materials,
  0782 §5's local-light masks and §7's "unshadowed past 16", 0688's contact-shadow channels and area-light cap for local
  lights, and the fog's 8-light loop; all stay in force on WebGL2 and with the setting off)
- **Related:** 0010, 0079, 0109, 0250, 0675, 0686, 0687, 0688, 0696, 0707, 0709, 0730, 0743, 0759, 0767, 0771, 0779,
  0780, 0781, 0782

## Glossary

- **Local light:** a point, spot or area Light. The sun and ambient lights are not local and are not part of this record.
- **Stochastic light sampling:** each pixel lights itself from a few lights picked at random each frame, with the
  probability of each pick known, so the average over frames is the full sum. Cost per pixel is fixed, whatever the
  number of lights.
- **Sample:** one picked light (and a point on it) for one pixel, with its weight (1 / probability / sample count).
- **Visibility ray:** the segment from the pixel's surface to the sample's point on the light. A blocked ray's sample
  adds nothing.
- **Light grid:** for each cell of the view (a screen tile × a depth slice), the list of lights that reach it.
- **Visible light list:** per 8 × 8-pixel screen tile, the lights whose rays reached the tile's pixels last frame.
- **Guiding:** spending most samples on the visible light list, a fixed share on the rest.
- **Reservoir sampling:** picking one item from a stream by weight in one pass, without storing the stream.
- **ReSTIR:** resampling that carries each pixel's best sample across frames and neighbours in a per-pixel reservoir.
- **Demodulated:** lighting stored without the surface's colour (diffuse without albedo, specular without the
  material's reflectance term), so filtering it blurs no texture detail.
- **Depth chain:** a mip pyramid of the view depth; each texel holds the nearest (and farthest) depth under it.

## Context

**What exists** for local lights (WebGPU and WebGL2 alike):

- **Unshadowed point and spot lights are clustered** (0079): one Babylon `ClusteredLightContainer`
  (`babylon/lighting.ts:228-235, 636-666`). Babylon bins them on the CPU into 64 × 64 screen tiles drawn as a mask
  texture, with the light data in a 5-texel-per-light texture (`clusteredLightContainer.pure.js:184-194, 266-278`).
  Every lit material loops its tile's lights.
- **Shadowed local lights are the scene's own lights**, one Babylon map each, limited by the texture budget (0709) and
  the tier. 0782 (accepted, not built) gives the 16 nearest a virtual shadow map per camera, turns them into 4-bit
  screen masks, and lights the rest unshadowed (§7). Its open questions ask whether M5 replaces that.
- **Area lights** (0688) are Babylon rect lights shaded with LTC tables, unshadowed, and only the tier's `areaLights`
  nearest (0, 4, 8, 16; `core/graphics.ts:237`), because each costs every lit pixel (`lighting.ts:426-429`).
- **Spot lights with an IES profile can't cluster** (the container's shader has none, `lighting.ts:641`).
- **Contact shadows** (0688) march the view depth 16 steps toward at most 4 lights (`lights/contactShadowMarch.ts:19`,
  `lightRules.ts:105`).
- **Volumetric fog** scatters the 8 point and spot lights nearest the camera, unshadowed
  (`babylon/froxelPasses.ts:20`, `volumetricFog.ts:8-9`).
- **Every light reaches every mesh.** 0709 tried per-mesh light sets and withdrew them (instances share one set;
  warm-up can't predict them). Light layers (0696) restrict a light to meshes by layer mask.
- **The geometry pass** gives each camera, before its render pass and at internal resolution (0780): view depth
  (32-bit on WebGPU), view normals, velocity, and reflectivity (specular colour and roughness) when a screen effect asks
  (`babylon/geometryPasses.ts:148-159`). Opaque draws then shade each pixel once (0743).
- **The night city** (0780 Part 3) has about 400 point and 120 spot lights without shadows and 16 shadowed spots.

**The gap.** The program's measure is a Cyberpunk-class night street: hundreds of lamps, signs and windows, each
casting shadows. Today 16 lights can. The cost of the rest is a loop over every light in the tile for every lit pixel.

**What the platform allows:** compute, storage buffers and atomics on them, read-only storage buffers in fragment
shaders; no hardware ray tracing; optional `subgroups` and `rg11b10ufloat-renderable`; read-write storage textures only
in `r32` formats (0782's table).

**References read for this record** (2026-12-16):

- **Narkowicz and Costa, "MegaLights: Stochastic Direct Lighting in Unreal Engine 5"**, SIGGRAPH 2025 Advances in
  Real-Time Rendering in Games (slides with notes; page numbers are the PDF's). The main reference:
  - *Why sampling* (p. 4–7): per-light work doesn't scale; of 50 lights at a pixel 15 are visible and one gives 80 % of
    the energy; a fixed number of rays per pixel toward chosen lights.
  - *Why not ReSTIR at this budget* (p. 9–11): reuse needs 2–3× the traces of 1 sample per pixel (Wyman 2021);
    candidates need about 20 % of the light list evaluated per pixel; weighting by BRDF lets strong hidden lights
    dominate; repeated samples correlate, and "denoisers don't like correlation".
  - *Guiding* (p. 14–17): a sorted visible light list per 8 × 8 tile built from last frame's visible samples,
    reprojected, looked up with a stochastic bilinear pick; at most 20 % of samples go to lights not on it (50 % after
    a failed reprojection), by clamping a second reservoir's weight.
  - *Picking* (p. 19–22): weighted reservoir sampling (Efraimidis 2006) with weight `log2(luminance(BRDF)) + 1`;
    spatio-temporal blue noise with sample warping (Ogaki 2021) so one random number serves the whole loop; all lights
    of the visible list and every *N*-th light of the grid cell are weighed; samples under an exposure-relative
    threshold are dropped.
  - *Fewer rays* (p. 24, 30, 31): 4 samples for every 2 × 2 pixels on a jittered pattern, upsampled by a stochastic
    bilinear pick weighted by depth and normal; duplicate rays traced once; rays shared between neighbours below 1 ray
    per pixel.
  - *Sun* (p. 26): it dominates sampling; capped at 50 % of samples. Unreal's documentation leaves directional lights
    off by default.
  - *Area lights* (p. 28–29): a 2 × 2 visibility bitmask per listed light steers the point picked on the light.
  - *Shading* (p. 32): visible sample weights are summed per light and multiplied by the light's analytic
    (pre-integrated) irradiance, IES and light function. This separates shadowing from shading (Heitz 2018), is less
    noisy, and looks the same as the non-stochastic lights.
  - *Denoising* (p. 33–39): diffuse and specular apart, demodulated; a temporal filter with luminance moments, a 5 × 5
    neighbourhood clamp in YCoCg and a confidence that shortens the history; one sparse spatial pass, rotated per pixel,
    only where relative variance is high; the upscaler smooths the rest. Lighting accumulated at render resolution
    blurs under temporal upscaling (p. 37); per-light ratio estimators suffer less. **Shading confidence** (p. 39):
    where most of a pixel's energy was sampled from the visible list, filtering is reduced.
  - *Tracing* (p. 46–51): screen traces first, against a depth pyramid (Uludag 2014), short (about 20 cm), with a low
    assumed thickness, at most 50 steps, and the minimum of point and bilinear depth (Stachowiak 2024); then world
    traces. **Virtual shadow maps are an option per light**, with page marking during the sampling pass (p. 49).
  - *Light grid* (p. 53–54): froxels; a coarse then a main culling pass; packed lists; cells behind the depth pyramid
    skipped; 0.6 ms to under 0.2 ms.
  - *Volumes* (p. 57–63): the same pipeline per froxel; sampling and tracing shared by fog and the translucency
    volume; more samples per voxel than per pixel. *Forward-shaded translucency* (p. 64) reruns the pipeline for the
    front layer or reads the volume.
  - *Cost* (p. 66): PlayStation 5, 1080p, 1 sample per pixel, 941 area lights on screen (20–80 per pixel), all
    shadowed: sampling 0.7 ms, screen traces 0.47, hardware rays 1.35, shading 0.55, visible lists 0.05, denoising
    0.96; with fog and translucency 5.51 ms in all.
- **Unreal Engine documentation, [MegaLights](https://dev.epicgames.com/documentation/en-us/unreal-engine/megalights-in-unreal-engine):**
  it replaces shadow maps, distance field shadows, deferred light evaluation, volumetric fog lighting and VSM
  projection for local lights; a per-light Shadow Method (Ray Tracing or Virtual Shadow Map; the map "can only
  approximate area shadows" and adds per-light cost); "incompatible with the Forward Renderer"; cost follows internal
  resolution, `r.MegaLights.DownsampleMode` and `r.MegaLights.NumSamplesPerPixel`; views: Light Complexity,
  `r.MegaLights.Debug`, `r.MegaLights.Visualize`.
- **Unreal Engine documentation, [Distance Field Soft Shadows](https://dev.epicgames.com/documentation/en-us/unreal-engine/distance-field-soft-shadows-in-unreal-engine):**
  a ray through the scene's signed distance fields toward each light; "the closest distance to an occluding object is
  used to approximate a cone trace for about the same cost"; rigid meshes only; half resolution with a depth-aware
  upsample; penumbra from Source Radius. Unreal's source is under Epic's EULA and was not read (0779 §6).
- **Bitterli et al., "Spatiotemporal reservoir resampling for real-time ray tracing with dynamic direct lighting"**
  (ReSTIR DI, ACM TOG 39(4), 2020): 32 initial candidates per pixel, one visibility ray for the chosen one, temporal
  reuse with the history's count clamped to 20× the current, spatial reuse of 5 neighbours within 30 pixels over 2
  passes (biased) or 3 neighbours in 1 pass with extra rays (unbiased), neighbours rejected past 25° of normal or 10 %
  of depth. **Wyman and Panteleev, "Rearchitecting Spatiotemporal Resampling for Production"** (HPG 2021): the
  production form, and the 2–3× trace cost the MegaLights talk quotes.
- **Godot 4** (MIT), `master` at `06540d0`, the light-list side:
  `servers/rendering/renderer_rd/cluster_builder_rd.h:193-195` (32-pixel tiles, rasterised at a quarter of the screen), `cluster_builder_rd.cpp:293-300` (a bitfield of elements per tile and type
  plus 32 depth slices), `shaders/cluster_store.glsl:60-115` (per slice, the min and max element index),
  `shaders/forward_clustered/scene_forward_clustered.glsl:551-567` (the lookup: tile, a slice linear in `z_far`, the
  bitfield clipped to the slice's range), `renderer_scene_render_rd.cpp:1790` (`max_clustered_elements`). Godot
  rasterises light shapes to fill it (`cluster_render.glsl`).
- **Denoisers.** NVIDIA NRD (`NVIDIA-RTX/NRD` at `006f37a`, README): REBLUR, RELAX (built for RTXDI) and SIGMA (a
  per-light shadow denoiser, 0.40 ms at 1440p on an RTX 4080 against 2.55 ms for REBLUR diffuse and specular). Its
  licence is the NVIDIA RTX SDKs licence, not MIT: read for ideas, nothing ported. AMD's FidelityFX SDK (`7539ae8`) now
  ships its denoiser as a signed D3D12 binary (FSR Ray Regeneration, machine-learned): not usable here.
- **Heitz, Hill, McGuire, "Combining Analytic Direct Illumination and Stochastic Shadows"** (I3D 2018): shade
  analytically, estimate only the ratio of shadowed to unshadowed light stochastically, denoise the ratio.

## Decision

On WebGPU, with the tier's `manyLights` on, **every local light is lit and shadowed by per-pixel stochastic sampling**,
in the shape of MegaLights with our tracers. Per camera, before its render pass and at internal resolution: build a
light grid; pick a few lights per pixel by importance, guided by last frame's visible lights; trace each pick's
visibility through the view depth, then the light's virtual shadow map if it has one, then M6's global distance field
when it exists; shade the visible picks into demodulated diffuse and specular lighting; denoise. **Opaque and cutout
materials read the two lighting textures and run no local-light loop.** Blended surfaces, non-standard lobes, WebGL2
and cameras without the pass keep the clustered loop (0079). The sun keeps 0782's path.

The engine-side code is a renderer-neutral, raw-WebGPU module, `src/engine/render/manyLights/`, beside `render/vsm/`
(0782) and `render/clusters/` (0781), on `render/gpuKernels/`. The Babylon side is a frame-graph task, a light feed and
the receiver plugin.

### 1. The form: lighting textures in a forward renderer

Unreal's MegaLights needs its deferred path. We are forward with a geometry pass, so the pass is a **light pre-pass**:
it shades from the geometry pass's normal, roughness and specular colour, and writes
- **`lightsDiffuse`**: the local lights' shadowed diffuse irradiance (no albedo);
- **`lightsSpecular`**: their shadowed specular radiance (GGX with the pixel's roughness and specular colour);
- **`lightsRatio`** (one channel): shadowed over unshadowed luminance of the same samples, the average local-light
  visibility at the pixel (Heitz 2018's ratio, summed over lights).

Who reads what:

| Surface | Local lights |
|---|---|
| Opaque and cutout, standard lobes (built-in PBR, graphs, models, terrain, skin's diffuse before subsurface) | `albedo × lightsDiffuse + lightsSpecular`; the clustered container and the listed lights are compiled out of the material |
| Opaque with lobes the pass can't evaluate (hair, eye, clear coat, sheen, anisotropy, skin's back-light, 0767) | the standard lobes as above; the extra lobes loop the clustered lights and multiply by `lightsRatio` |
| Lit decals | the clustered loop × `lightsRatio` of the surface they mark |
| Transmissive and transparent queues, water, particles (0779: no geometry-pass depth) | the clustered loop; a light with a virtual shadow map is shadowed by 0782's forward lookup; the rest are multiplied by the froxel ratio (§7), or unshadowed without volumetric fog |
| Other-size targets (probe captures, render-texture cameras, half-res transparents), orthographic and MSAA cameras, the WebGL2 path | as today: clustered, shadows per 0782 or Babylon |

- **The BRDF and falloff are Babylon's** (glTF falloff, its GGX and diffuse normalisation), so a light looks the same
  with the setting on and off (the talk's "backwards compatible", p. 32). A unit test shades one light through both.
- **Why textures and not a ratio everywhere.** A ratio keeps the forward loop, whose cost grows with lights per pixel;
  the talk's count is 20–80 (p. 66). The textures make shading cost fixed. The ratio stays for what the pass can't
  shade.
- **Requires** the geometry pass with normals and reflectivity, and antialias `taa` (the upscaler, 0780): the pass's
  noise is finished by the upscaler's accumulation. With `manyLights` on, the plan asks for reflectivity.

### 2. The light table and the light grid

- **Light table** (`manyLights/lightTable.ts`, a storage buffer, one 96-byte row per local light, uploaded when a row
  changes): position, range, colour × intensity in the frame's light units (0686), type, direction and cone, source
  radius, the rectangle's half-axes, IES row, cookie rectangle (M7), flags (casts shadows, has a virtual map and its map
  index). 4,096 rows to start; it grows by doubling. Fed from the lighting rig (`babylon/manyLightsFeed.ts`).
- **Which lights are in it:** every enabled point, spot and area Light whose layer mask is everything and that the rig
  lights at runtime (a `baked` light with lightmaps active is not, `lighting.ts:581-583`). `castShadows` decides only
  whether its samples trace a ray.
- **A light with a restricted layer mask** (0696) stays a forward light for every material, as today: the pass can't
  tell a pixel's layer. Unreal stores lighting channels in its G-buffer; see Open questions.
- **IES profiles** are rows of one atlas texture built from `render/lights/ies.ts` (`render/lights/iesAtlas.ts`), since
  compute can't bind a texture per light. **Cookies** (M7) will be rectangles of one atlas, Unreal's light function
  atlas; the row's field exists now and is empty.
- **Light grid** (`manyLights/lightGrid.ts`, compute, per view): 32-pixel tiles at internal resolution (Godot's tile,
  `cluster_builder_rd.h:193`) × 32 depth slices spaced as the froxel grid's (0771); 54 × 30 × 32 = 51,840 cells at
  960p. Two passes as in the talk (p. 53): lights into a coarse 8× grid, then each cell tests its coarse cell's lights
  (sphere, cone or the rectangle's front half-space against the cell's box). Cells wholly behind the depth chain's
  farthest depth are skipped. Output: per cell an offset and count into one index pool, **indices ascending**, so two
  lists merge by index (§3). Capacity 1 M indices; overflow truncates the farthest cells and raises a counter.
- **Babylon's container is not reused:** its bins are a CPU-built mask texture private to its class, and it holds no
  shadowed, IES or area lights. It stays as the forward path's own structure.

### 3. Sampling and guiding

`manyLights/sampling.ts` and `guiding.ts`, compute. This is the talk's method, not ReSTIR's reservoirs; see
Alternatives.

- **Sample pixels.** One pixel of each 2 × 2 cell picks `samples` lights (tier, §9); which pixel rotates over 4 frames
  with a per-cell offset (p. 24). At `medium` that is 4 samples per 2 × 2: one ray per internal pixel.
- **Candidates,** per sample pixel: every light of its tile's visible list (≤ 16), then every *N*-th light of its grid
  cell, at most `gridLights` (tier), skipping lights already weighed; *N* shrinks after a failed reprojection (p. 22).
  The two lists are walked together by ascending index.
- **Weight:** `log2(luminance(unshadowed diffuse + specular at the pixel)) + 1`, clamped at 0, computed in grey with
  white albedo (p. 19, 22). Lights whose pre-exposed (0707) contribution is under a threshold are dropped.
- **Two reservoirs** (Efraimidis 2006), each with its own random number: listed lights and unlisted lights. The
  unlisted reservoir's weight sum is clamped to 20 % of the total (50 % after a failed reprojection or on a tile with
  an empty list) before the merge (p. 16), so a strong hidden light can never take more than a fifth of the rays.
- **Random numbers:** a scalar spatio-temporal blue-noise mask (64 × 64 × 32, generated by a repo tool with void and
  cluster over space and time, committed as data), with sample warping so one number serves the reservoir loop, and
  dithered offsets for several samples (p. 19–21).
- **The point on the light:** point and spot lights, a point on a sphere of `sourceRadius × shadowSoftness / 0.3` (the
  scale 0782's SMRT uses); area lights, a point on the rectangle, steered by the list's 2 × 2 visibility bitmask
  (p. 28–29). Two samples of a pixel toward one light whose penumbra is under a pixel share one ray (p. 30).
- **Visible light lists** (`guiding.ts`): after tracing, each 8 × 8 tile (one workgroup) writes the ascending list of
  lights that had a visible sample in it, with the area bitmask. The talk sorts with `WaveActiveMin`; without
  `subgroups` each round is an `atomicMin` on a workgroup variable, 16 rounds. A pixel reads last frame's list at its
  reprojected position, picking one of the four nearest tiles at random by bilinear weight (p. 14). Lists hold at most
  16 lights (8 at `low`): the count is bounded by a tile's visible samples (p. 15).
- **What is reused across frames and space** is therefore knowledge of which lights are visible, shared per tile; each
  frame draws fresh, uncorrelated samples from it.

### 4. Visibility rays

`manyLights/trace.ts`. A ray is traced only for a sample whose light casts shadows. Three sources answer in order, each
returning *blocked*, *clear* or *unknown*; the first that knows decides (the talk's order, p. 51).

**a. Screen trace** (always first; it is pixel-exact and removes self-shadowing by the coarser sources, p. 46):
- **Depth chain** (`manyLights/depthChain.ts`): mips of the geometry pass's view depth with the nearest and the
  farthest depth (`rg32float`), built in compute each frame. 0781's pyramid is a 512 × 256 buffer of farthest depths
  for culling (`visibility/gpuCulling.ts:55`); a ray march needs nearest depths at full resolution.
- **March:** from the pixel, offset along the geometric normal (from depth differences) by the pixel's footprint,
  toward the sample point, stepping through the chain's levels (Uludag 2014), at most `screenSteps` iterations,
  testing the minimum of point and bilinear depth (p. 47).
- **Answer:** a step within `thickness` behind the scene's depth is *blocked*. A ray that reaches the light, or its
  length limit, always in front of the scene is *clear* up to there. A ray that passes behind a surface by more than
  `thickness`, or leaves the screen, is *unknown* from there on.
- **Length:** with the distance field present, 0.2 m or two of the field's voxels at the pixel, whichever is longer,
  and thickness 0.05 m (the talk's short, thin traces). **Before M6, the whole ray**, with thickness growing from
  0.05 m to 0.25 m along it, because nothing else can answer for most lights. Both thicknesses are estimates for spike
  S2.

**b. Virtual shadow map** (0782), for a sample whose light has a map: the ray is marched through the light's pages in
`vsmSteps` steps at the receiver's mip, coarser where a page is missing (its last mip is always resident). This is
0782's SMRT with the ray count set by the samples, so the penumbra comes from the sampled point. Pages are requested by
the samples: the sampling pass sets request bits for the pages its picks will read (p. 49), in place of 0782 §2's
"every pixel in the light's range".

**c. Global distance field** (M6), when present and the receiver is inside it: a sphere trace from the end of the
screen trace to the sample point. See §8 for what M5 needs from it.

**Still unknown** (no map, no field, the screen trace didn't see): **lit**. That is what the light looks like today,
so no pixel is worse than without the pass, and contact shadows use the same rule (0688).

**How this composes with 0782:**

| | 0782 alone | With `manyLights` on |
|---|---|---|
| The sun | Clipmap levels, SMRT, `vsmSun` mask | Unchanged |
| Local lights with a map, opaque pixels | `vsmLocal` masks, 4 bits a light, 16 lights | The mask pass doesn't run; samples trace the pages |
| Local lights with a map, blended draws | Forward lookup | Unchanged |
| Shadow-casting lights past the map slots | Unshadowed | Screen-traced, and distance-field-traced with M6 |
| Marking of local pages | Pixels in range | Sampled pixels only |
| Which lights get a map (§7 of 0782) | The 16 nearest | The same rule, ordered by the new `Light.shadowMethod` first |

- **`Light.shadowMethod: "auto" | "shadowMap" | "traced"`** (new field, Unreal's per-light Shadow Method). `shadowMap`
  lights are first in line for 0782's slots, `traced` lights never take one, `auto` follows 0782's nearest-first rule.
  It has no effect on WebGL2.
- **The slot count stays 0782's 16.** The masks no longer limit it (samples read pages directly), page-table memory
  does (1 MB a point light); raising it is an open question for after G0.
- **With `virtualShadows` off** and `manyLights` on, no local light has a map of any kind: all are traced.
- **Babylon makes no local shadow maps** under `manyLights`: no generators, tasks or shadow samplers for local lights.

### 5. Shading and denoising

- **Shade** (`manyLights/shade.ts`, internal resolution): each pixel takes the samples of one of its four nearest
  sample pixels, chosen at random by bilinear weight × depth and normal agreement (p. 24); sums visible weight per
  light; multiplies by the light's analytic irradiance at this pixel, IES and cookie (p. 32); area lights use the LTC
  integral of 0688 times the visible share. It writes noisy diffuse and specular (pre-exposed), the unshadowed
  luminance of the same samples (for the ratio), and the share of the list's energy that was sampled. A pixel with no
  agreeing sample pixel keeps its reprojected history unclamped (p. 24).
- **Temporal filter** (`manyLights/denoise.ts`): reproject with the geometry pass's velocity; reject on depth and
  normal against the pass's own copy of last frame's; accumulate diffuse, specular and their luminance moments;
  clamp history to the 3 × 3 neighbourhood's variance box in YCoCg, and shorten the history by how far it had to be
  clamped (the talk's confidence, p. 34–35; it clamps 5 × 5 from shared memory, we start at 3 × 3 for cost). Specular
  is divided by the environment BRDF of the pixel before filtering and multiplied back after (p. 33).
- **Spatial filter:** one pass, a sparse kernel of `spatialTaps` rotated per pixel, edge-stopped by depth, normal and
  variance (SVGF's weights, Schied 2017), only where variance over lighting passes a threshold; wider for the first 4
  frames after a disocclusion (p. 36). It runs after the history is written, so the history is never blurred twice.
- **Shading confidence** (p. 39): where the sampled share of the list's energy is high, the history is shortened and
  the spatial filter skipped, so a pixel lit mostly by one sampled light stays sharp for the upscaler.
- **The upscaler** (0780) is the last filter: materials write the lighting into the internal colour, and its
  accumulation at output resolution smooths the kernel's holes. The denoiser's history is at internal resolution, which
  blurs lighting under upscaling (p. 37); shading confidence is the answer for now.
- **Formats.** Lighting textures are `rg11b10ufloat` with stochastic quantisation (p. 34) where the adapter has
  `rg11b10ufloat-renderable` (the passes that write them are render passes), else `rgba16float`; moments
  `rgba16float`. All are allocated at the upscaler's `maxScale` and viewport-aware (0780 §2.2); history reads use the
  previous scale.
- **History resets** on a cut (`render/temporalHistory.ts`), as the upscaler's. The editor's scene view reprojects by
  velocity like any camera.

### 6. What it replaces

On WebGPU with `manyLights` on, for cameras that have the pass:
- **0079's loop in opaque materials.** The engine's PBR plugin sets a per-light define for each light the table holds
  (as `shadowBudget.ts` decides per light when defines are prepared), and the light block compiles out. Every light
  reaches every mesh (0709), so this adds no variant per placement. The clustered container itself stays: blended
  draws and extra lobes use it, and under `manyLights` it also holds shadow-casting and IES spots (as plain cones
  there) so those draws see them.
- **0782's local masks** (§5 of 0782, 0.5 ms) and "unshadowed past 16".
- **0688's contact-shadow channels for local lights:** the screen trace is the contact shadow. The sun keeps its
  channel.
- **0688's area-light cap for opaque surfaces:** area lights are sampled like the rest, and gain soft shadows. Forward
  consumers keep the tier's nearest `areaLights`.
- **The fog's 8 nearest lights** (§7).
- **Nothing on WebGL2**, with the setting off, or in WebGPU compatibility mode.

### 7. Volumetric fog and blended surfaces

- **Froxels** (`manyLights/volume.ts`, per view, half the froxel grid on each axis): each sampling froxel picks
  `volumeSamples` lights from its grid cell with the same two reservoirs, weighted by the phase function (p. 58–62);
  rays use the screen trace from the froxel's point, then the map's **coarse** page (0782 §2), then the field; the
  froxel pass (`froxelPasses.ts`) adds the shaded in-scatter in place of its 8-light loop, each froxel gathering from
  its nearest sampling froxels (p. 63), and its existing temporal blend (0771) accumulates it.
- **The froxel ratio:** the same pass writes shadowed over unshadowed in-scatter per froxel into one extra channel
  volume. Blended and transmissive materials multiply their clustered local lights by it at their own position. It is
  coarse (a froxel wide) but puts smoke, glass and particles in the shade of an alley. Without volumetric fog on the
  tier there is no ratio volume and those lights are unshadowed on blended surfaces, as today.
- **A front-layer pass for glass** (the talk reruns the pipeline for the first translucent layer, p. 64) is not
  built: it roughly doubles the cost where glass fills the screen.

### 8. What M5 needs from M6's global distance field

The record for the field is M6's. M5 asks for this contract, and fills it with a stub that answers *unknown* until
then (`manyLights/visibility.ts`):

- **A WGSL function** `traceDistanceField(origin, target, coneTan) → { blocked: f32, known: bool }`, a sphere trace
  that also returns the smallest `distance / travelled` along the ray (the cone approximation Unreal's distance field
  shadows use), with its bind-group entries declared by a layout object M5 can append to its own group.
- **The voxel size at a world position**, so the screen trace covers the first two voxels (§4a).
- **Its extent** around the camera; beyond it a ray is *unknown*.
- **What is in it.** M5 assumes static and rigid moving meshes, and that skinned meshes are not (Unreal's are rigid
  only). Characters then cast local-light shadows through the screen trace and through maps only; see Open questions.
- **A budget:** about 1.6 M rays a frame at 960p of at most 64 steps within 1.2 ms on the owner's GPU (the talk's
  hardware rays take 1.35 ms on a PlayStation 5).

Until M6 lands, the path is §4a and §4b only: shadows from what is on screen and from the mapped lights; lit where
neither knows.

### 9. Settings and budgets

**`QualityTier.manyLights: "off" | "low" | "medium" | "high"`** (`ScreenEffectQuality`, `core/graphics.ts:30`).
Defaults: Low and Medium `off` (Medium's antialias is SMAA), High `medium`, Ultra `high`. A stored tier reads `off`, so
projects look as they do; it migrates through `RENDERING_KEYS` (`core/graphics.ts:324`). The rest follows from it
(`render/lights/manyLightRules.ts`):

| | Sample pixels | Samples each | Rays per pixel | Screen steps (before M6 / with) | List | Grid lights weighed | Spatial taps | Fog |
|---|---|---|---|---|---|---|---|---|
| `low` | 1 in 2 × 2 | 2 | 0.5, shared with neighbours (p. 31) | 16 / 8 | 8 | 8 | 8 | today's 8 lights |
| `medium` | 1 in 2 × 2 | 4 | 1 | 24 / 12 | 16 | 16 | 8 | sampled, 1 per sampling froxel |
| `high` | every pixel | 2 | 2 | 32 / 16 | 16 | 32 | 12 | sampled, 2 |

**Time budget, estimates** (GPU, the owner's Radeon 8060S of 0730, 1440p output, upscaling Quality so 1707 × 960
internal, `medium`, about 1,000 shadow-casting lights in view). Basis: the talk's PlayStation 5 figures at 1080p
(p. 66), taken as they are: 21 % fewer pixels here, set against WebGPU's missing wave operations and packing.

| Step | Before M6 | With M6 | Basis |
|---|---|---|---|
| Light table and grid | 0.3 ms | 0.3 | Talk: 0.6 ms before its two-pass build, under 0.2 after |
| Depth chain | 0.15 | 0.15 | 6 levels of 1.64 M texels |
| Sampling | 0.7 | 0.7 | Talk: 0.7 |
| Screen traces | 0.8 | 0.45 | Talk: 0.47 for short traces; ours are whole rays until M6 |
| Virtual-map traces | 0.2 | 0.2 | Mapped lights' samples only, 4 steps |
| Distance-field traces | — | 1.2 | M6's to confirm (§8) |
| Shading and upsample | 0.55 | 0.55 | Talk: 0.55 |
| Visible lists | 0.1 | 0.1 | Talk: 0.05 with wave operations |
| Denoising | 1.0 | 1.0 | Talk: 0.96 |
| **Opaque total** | **≤ 4.0 ms** | **≤ 5.0 ms** | |
| Fog froxels and ratio | 0.6 | 0.8 | Talk: 1.43 for two volumes |

It is meant to be **flat in the number of lights**: only the grid build and the table upload grow with them. What it
removes is not yet measured: the clustered loop in opaque materials at 520 and 1,000 lights (spike S3), 0782's local
masks (0.5 ms budgeted), the local contact-shadow channels and the area lights' per-pixel cost.

**CPU (render thread):** ≤ 0.2 ms: changed light rows, one parameter block, a fixed list of dispatches; no per-frame
allocation.

**Memory, estimates,** at 1707 × 960: samples 13 MB; noisy, history and output lighting 3 × 13 MB (`rg11b10ufloat`) or
3 × 26 MB; moments 13; last frame's depth and normal 13; depth chain 17; grid, lists, ratio and noise 8: **about
105 MB, or 145 MB without `rg11b10ufloat-renderable`**. At native 1440p (Ultra's default), 2.25 times that.

### 10. Debug views and counters

- **Views** (`DebugView`, `renderPolicy.ts:63`, the editor's view menu; `babylon/manyLightsDebugView.ts`):
  - `lightsComplexity`: lights in the pixel's grid cell, as a heat map (Unreal's Light Complexity);
  - `lightsPicked`: the light each pixel sampled, as a hashed colour;
  - `lightsListed`: the tile's visible-list length, and the share of energy sampled from it;
  - `lightsTrace`: which source answered each ray: screen blocked, screen clear, virtual map, distance field, or
    unknown and lit (the leak map);
  - `lightsNoisy`: the lighting before denoising; `lightsHistory`: accumulated frames and confidence;
  - `lightsRatio`: the ratio texture.
- **Reference mode** (bench and editor only): on a still camera, accumulate 64 frames with the filters off (Unreal's
  `r.MegaLights.Reference.NumShadingPass`), to compare a frame against.
- **Counters** (`manyLights/counters.ts`, read back late): lights in the table, grid indices and overflow, samples,
  rays by answering source, rays skipped as duplicates, pages requested, mean list length, history resets. Profiler
  rows, and `RenderStats.sampledLights` for games and the benchmark. GPU time per step where the adapter has
  timestamp queries.

### 11. How it is measured on the night city (0780 Part 3)

- **Content:** the generator's lamps, signs and windows get `castShadows`, and a constant raises the light count for
  one avenue to 1,000 or more. On paths without the pass they are unshadowed past the slots, as today.
- **A/B flag:** `lights=sampled|clustered` in the bench URL, same tier, runs paired with their spread (0740's method).
- **Stations added:**
  1. still plaza, about 520 lights (convergence and steady cost);
  2. street walk at 1.5 m/s with the crowds (skinned casters: screen and maps only);
  3. a car at 15 m/s along an avenue (disocclusion);
  4. a 180° turn in 0.5 s (lost history: frames until 90 % of the reference's energy);
  5. the neon block with a third of its signs flickering (response to changing lights);
  6. the 1,000-light avenue (flatness: cost against station 1);
  7. the fog street (froxel sampling).
- **Recorded:** frame, CPU and GPU ms (p50, p95, p99), GPU ms per step, the counters, and at still poses the error
  against reference mode (relative RMSE of the lighting textures), recorded and not gated until a first run sets it.
- **Gates:**
  - **Container (SwiftShader):** table rows, grid indices and requested pages at the 8 fixed poses within ±3 % (fixed
    seeds make them deterministic); `cpuMs` p50 ≤ ×1.25 baseline.
  - **Owner's machine:** the steps' total within §9 at stations 1–3; station 6 within 15 % of station 1; at most 8
    frames to 90 % at station 4; `sampled` no slower than `clustered` at station 6.
  - **Look:** e2e captures of the plaza and the avenue in both modes and of `lightsTrace`, compared by eye by the
    coordinator for leaks, false shadows, ghosting and blur (run once, by the coordinator).

## Alternatives considered

- **A tiled shadow atlas with a tile for every light** (HDRP, URP, Godot's atlas quadrants). Every light needs its
  casters drawn (six faces for a point light) and a tile's memory; at 1,000 lights that is thousands of depth draws to
  fill and whenever something moves, and a fixed resolution per light. It gives off-screen shadows the screen trace
  can't, which is its one advantage until M6. Rejected as the general answer: cost per light is what the milestone
  removes.
- **Virtual shadow maps for every light.** 0782's pages cache well, but each point light costs 1 MB of page table and
  at least six always-resident pages, and High's pool is 1,024 pages of which the sun's frame takes about 670. Unreal
  says the same of MegaLights with maps: per-light cost, "use sparingly", in practice the sun only (p. 49–50). Kept for
  16 lights.
- **Switching to deferred shading.** MegaLights' own form. It would rebuild every material source (graphs, hair, skin,
  eye, water, terrain) on a G-buffer and undo 0779's forward queues. The light pre-pass gets the fixed cost for local
  lights from the geometry pass we already draw.
- **ReSTIR DI reservoirs** (Bitterli 2020), the plan's wording for this milestone. Not chosen, for the talk's reasons
  (p. 9–11), which bind harder here: reused samples need extra visibility rays (2–3× traces) or reused, lagging
  visibility; our rays are screen and map lookups that fail often, so repeated samples repeat their failures; and its
  correlated output works against the one cheap denoiser we can afford. Visible light lists reuse the same knowledge
  for the cost of a list build. Spike S4 measures the two at equal rays before the build commits; `guiding.ts` is the
  one file that would change.
- **Stochastic shadows only** (keep the forward loop for every material; the pass writes only a per-colour ratio).
  Sharper and exact for every lobe, and the mode Heitz 2018 describes. Its shading cost still grows with lights per
  pixel. Kept as the path for non-standard lobes, and as an open question for Ultra.
- **A light hierarchy** (Stochastic Lightcuts, Yuksel 2019). It samples by energy without knowing visibility (p. 7),
  and needs a tree rebuilt as lights move.
- **Lights as emissive surfaces for GI to find** (p. 6). BRDF sampling struggles with small lights; M6's problem is
  hard enough.
- **NRD or FidelityFX denoisers.** NRD's licence isn't MIT and its shaders target native backends; AMD's is now a
  binary. Our filter follows the talk and SVGF, which are published.
- **A software BVH traced in compute.** Possible on WebGPU, and the pixel-exact answer for off-screen casters; it
  needs builds and refits for moving geometry and is M6's world representation to choose, not a second one here.
- **Reading Babylon's cluster textures** for the grid. They are private, built on the CPU, and hold only unshadowed
  point and spot lights.

## Consequences

**Positive**
- Every local light can cast shadows; shading and shadow cost per pixel is fixed, whatever the light count.
- Area lights lose their cap on opaque surfaces and gain soft shadows; IES spots stop being special.
- Soft shadows from source size for every light, for the cost of the samples.
- Opaque materials lose the light loop, the local shadow samplers and the mask reads.
- Fog is lit by every light, with shadows, in place of 8 unshadowed ones; blended surfaces get a coarse shadow.
- 0782's maps go to the lights that need them, and their pages are requested only where sampled.

**Negative / costs**
- **Before M6, off-screen and thick occluders don't shadow unmapped lights.** A lamp behind a wall lights the far
  side when the wall's other face is all the screen shows. `lightsTrace` shows where. The interim thickness can also
  cast false shadows behind thin on-screen objects.
- **Noise and lag.** Many equally strong lights at one pixel, large area lights and fast motion exceed a fixed sample
  budget: blur, ghosting, then noise (the talk, p. 74–75; Unreal's docs say to merge small lights). Flickering lights
  lag by the history's length.
- **Blur under upscaling** (p. 37): lighting detail on normal-mapped surfaces is softer than the forward loop's.
- **Lighting from geometry-pass data only:** one roughness and specular colour per pixel, standard GGX. Extra lobes
  get only the average visibility.
- **Blended surfaces don't get per-pixel traced shadows**, and their IES spots are plain cones.
- **Layer-restricted lights** stay forward and unshadowed by this path.
- **About 105–145 MB** at 960p internal, on top of 0782's pools.
- **A third large raw-WebGPU module** with about 14 kernels, checkable only in a browser beyond its pure maths, and a
  second light structure beside Babylon's container.
- **Two looks to keep alike** (sampled and clustered), with captures in both.
- **A new public field** (`Light.shadowMethod`) and tier field.

## Deprecates

On WebGPU with `manyLights` on, for cameras with the pass: the clustered loop in opaque materials, 0782's local mask
projection and its pixel-range marking of local pages, the local contact-shadow channels, the fog's nearest-8 loop,
Babylon shadow maps for local lights. All stay for WebGL2, for the setting off and for cameras without the pass;
nothing is removed.

## Open questions

- **ReSTIR against visible lists:** S4 decides; a temporal reservoir for Ultra may still pay with M6's cheaper rays.
- **Skinned casters and the distance field:** capsules in the field, more map slots, or screen traces only.
- **The slot count** for mapped local lights once masks no longer limit it.
- **Light layers in the geometry pass** (Unreal's lighting channels), so layer-restricted lights can be sampled.
- **A history at output resolution** (the talk's wish, p. 38), or handing the noisy signal to the upscaler (p. 77).
- **An exact mode for Ultra:** the forward loop × a per-colour ratio for every material.
- **Transmission** (the talk's back-side tracing for foliage, p. 65) for cutout leaves and skin.
- **A front-layer pass for glass.**
- **The sun in the sampler** for dim suns (Unreal's `r.MegaLights.DirectionalLights`), capped at 50 % (p. 26).
- **Sharing the depth chain with 0781,** whose open question asks for a mip chain in place of its 512 × 256 buffer.
- **Emissive meshes as lights:** M6.
- **Babylon's container at 1,000–4,000 lights:** its CPU binning cost for the forward path is unmeasured (S3).

## Build plan

Needs 0779's split render pass and 0780's upscaler, `ViewportScale` and benchmark. Waves 1 and 2 need neither 0781 nor
0782. Wave 3 needs 0782's wave 4. Wave 5 needs M6's field.

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`; numbers to the build log).
- **S1, grid and sampling:** table, grid and the two-reservoir pick at 520, 1,000 and 4,000 lights at 960p; which of
  `subgroups`, `rg11b10ufloat-renderable` and `timestamp-query` the target browsers expose.
- **S2, screen traces:** the depth chain and march at 960p; step counts; the thickness rule; leak and false-shadow
  captures in the night city.
- **S3, receivers:** opaque PBR reading two lighting textures with the listed lights compiled out by a per-light
  define; today's clustered loop at 520 and 1,000 lights (the cost this replaces); the container's CPU cost.
- **S4, guiding:** visible lists against ReSTIR DI's temporal reservoir (count clamped at 20×, reused visibility) at
  equal rays: error against reference, and stability after the same filter.
- **Gate G0:** the coordinator corrects §9, picks the guiding, and confirms the compile-out. If lights can't be
  compiled out per light, the fallback is zeroing them at the `lightShadow` point (the loop's cost stays), as an
  amendment.

**Contracts** (the lead commits these before wave 1):
- `render/manyLights/layout.ts`: every record (light row, cell, sample, list entry, params, counters) as words, and the
  WGSL structs generated from them, with a test.
- `render/manyLights/index.ts`: the port the Babylon side calls (`ManyLights`: `setLights`, `encodeView`, `outputs`,
  `counters`).
- `render/manyLights/visibility.ts`: the WGSL contract of §4 and §8 (`traceScreen`, `traceVirtualShadow`,
  `traceDistanceField`, each returning blocked and known), with stubs that answer unknown.
- `render/lights/manyLightRules.ts`: the tier table's type, which lights the table holds, `LightShadowMethod`.
- `core/graphics.ts`: the `manyLights` field's type only.
- `render/passPlan.ts`: `PassKind` `manyLights` and `CameraPassPlan.manyLights` (types; body in T17).

**Wave 1** (parallel; no file shared; renderer-neutral or new files):

| Task | Files | Model |
|---|---|---|
| T1 Layout and WGSL structs | `manyLights/layout.ts`, test | **Small** |
| T2 Light table: rows from light descriptions, change tracking, growth | `manyLights/lightTable.ts`, test | Large |
| T3 Light grid: coarse and main passes, lists, depth skip | `manyLights/lightGrid.ts` | Lead |
| T4 Depth chain | `manyLights/depthChain.ts` | Large |
| T5 Sampling maths, pure and mirrored in WGSL: reservoirs, the 20 % clamp, warping, weights | `manyLights/samplingMath.ts`, test | Large |
| T6 Light evaluation in WGSL with a JavaScript mirror tested against Babylon's formulas: falloff, cone, GGX, IES, LTC rectangle | `manyLights/lightEval.ts`, test | Large |
| T7 The blue-noise mask: generator tool and data | `tools/blue-noise/`, `manyLights/noise.ts` | **Small** |
| T8 Tier field, parsing, migration, inspector | `core/graphics.ts` (one writer), tier inspector | **Small** |
| T9 Rules and tier table | `render/lights/manyLightRules.ts`, test | **Small** |
| T10 Counters and readback | `manyLights/counters.ts` | **Small** |
| T11 IES atlas | `render/lights/iesAtlas.ts`, test | **Small** |
| T12 `Light.shadowMethod` and its inspector text | `render/components.ts` (one writer) | **Small** |

**Wave 2: opaque surfaces, screen traces only** (parallel):

| Task | Files | Model |
|---|---|---|
| T13 Sampling and visible lists | `manyLights/sampling.ts`, `manyLights/guiding.ts` | Lead |
| T14 Screen tracer and ray dispatch | `manyLights/trace.ts` | Lead |
| T15 Shading and upsample | `manyLights/shade.ts` | Large |
| T16 Temporal and spatial filters, histories, the ratio | `manyLights/denoise.ts` | Lead |
| T17 The frame-graph task and wiring; the plan's body | `babylon/manyLightsTask.ts`, `frameGraph.ts`, `passPlan.ts` (one writer each) | Lead |
| T18 The light feed from the rig; the container's contents under `manyLights` | `babylon/manyLightsFeed.ts`, `lighting.ts` (one writer) | Large |
| T19 Receivers: the lighting read, the per-light compile-out, the ratio for extra lobes | `babylon/manyLightsMaterial.ts`, `pbrInjection.ts` (one writer) | Lead |

Exit: opaque surfaces lit and screen-shadowed by the pass on WebGPU; the first A/B on the night city in the build log.

**Wave 3: maps, area lights and tooling** (after 0782 wave 4; parallel):

| Task | Files | Model |
|---|---|---|
| T20 The virtual-map source and sample-driven page requests | `manyLights/vsmSource.ts`, `vsm/index.ts` (one port addition, 0782's lead writes it) | Lead |
| T21 `shadowMethod` in the slot rule | `render/lights/virtualShadowRules.ts` | **Small** |
| T22 Skip the local mask projection and pixel-range marking under `manyLights` | `babylon/virtualShadowTask.ts` (one writer) | Large |
| T23 Area lights: rectangle points, the 2 × 2 bitmask, LTC | `manyLights/sampling.ts` (after T13), `manyLights/lightEval.ts` | Large |
| T24 Debug views and reference mode | `babylon/manyLightsDebugView.ts`, `renderPolicy.ts` (one writer) | Large |
| T25 View menu entries and Profiler rows | `editor/sceneTools.ts`, `editor/ui/SceneTools.tsx`, the Profiler's rows | **Small** |
| T26 Benchmark: generator constants, stations, the `lights=` flag, gates | the night-city generator and bench scripts, `tools/nightcity-bench/compare.mjs` | **Small** |

**Wave 4: fog and blended surfaces** (parallel):

| Task | Files | Model |
|---|---|---|
| T27 Froxel sampling, tracing, shading and the ratio volume | `manyLights/volume.ts` | Lead |
| T28 The froxel pass reads it in place of its light loop | `froxelPasses.ts`, `volumetricFog.ts` (one writer, after 0782's T17) | Large |
| T29 Blended materials multiply by the froxel ratio | `babylon/manyLightsMaterial.ts` (after T19) | Large |
| T30 Hair, skin and eye extra lobes multiply by `lightsRatio` | `hairMaterial.ts`, `skinMaterial.ts`, `eyeMaterial.ts` | **Small** |

**Wave 5: the distance field and the finish** (after M6): T31 the field's source behind `visibility.ts` and the short
screen trace (`manyLights/sdfSource.ts`, `manyLights/trace.ts`; Lead); warm-up of the module's pipelines (0698); the
e2e captures, run once by the coordinator; §9 re-measured; implementation status; the gates recorded.

**Hotspots (one writer each):** `frameGraph.ts`, `passPlan.ts`, `lighting.ts`, `core/graphics.ts`, `renderPolicy.ts`,
`pbrInjection.ts`, `volumetricFog.ts`, `froxelPasses.ts`, `render/components.ts`, `vsm/index.ts`,
`virtualShadowTask.ts`, `virtualShadowRules.ts`, `manyLights/sampling.ts`, `manyLights/trace.ts`. The first five are
also hotspots of 0780–0782: M5's edits to them wait for those records' writers to have merged.

**Small-model tasks** are those whose contract fixes the answer: T1, T7, T8, T9, T10, T11, T12, T21, T25, T26, T30.
Kernels, filters, receivers and anything in the frame graph stay with leads.

**Guard:** `render/manyLights/` imports no Babylon (the `babylonImports` guard, extended to the folder).

## As built (2026-12-17, wave 3: T19's rest, T23, T26, the jitter)

- **T19, extra lobes.** A material with a lobe the pass doesn't shade (clear coat, sheen, anisotropy, iridescence,
  translucency) defines `MYCO_MANY_LIGHTS_RATIO`: the container's lights stay in its loop and each one's `shadow` is
  multiplied by the ratio in the diffuse texture's alpha (D53), appended at the `lightShadow` point after the contact
  shadows (`manyLightsRatioPerLight`). §1's table says the standard lobes come from the textures and only the extra
  lobes take the ratio; as built, the **whole light** takes it (Heitz, Hill and McGuire 2018's "stochastic shadows
  only"), because those lobes change the base layer per light too (clear coat's 1 − F over it, anisotropic and
  iridescent GGX), so the textures' isotropic base would be wrong for them. Babylon multiplies every lobe by `shadow`.
- **T19, ineligible cameras.** The rig traces shadow-casting point and spot lights in the container (D52) only while
  some camera's draws read the pass (`anyManyLightsView`); until then they keep their shadow maps. Not yet handled: in a
  frame where the main camera runs the pass, probes, planar reflections and render-texture views still see those
  lights unshadowed.
- **T23, area lights.** The tier's lit area lights (rectangle, disc, tube; `areaLights` nearest) are fed to the pass
  while every one of them can be: one with a cookie or a restricted layer mask keeps them all forward lights, so the
  materials' compile-out (`MYCO_MANY_LIGHTS_AREAS`, `AREALIGHT{X}`) is one switch. Sampling picks one of the light's
  2 × 2 cells from the visible list's mask, a hidden cell at a quarter of a lit one's weight
  (`AREA_HIDDEN_SHARE`, `mlAreaCellPick`), and divides the sample's weight by the cell's probability × 4; the trace
  aims at a point of that cell (`mlAreaPoint`, the twin of `areaShapes.ts`'s sampler); shade evaluates the whole light
  with the engine's LTC tables, copied once into a storage buffer (`ManyLights.setAreaTables`). Importance weighs an
  area light by its unshadowed diffuse form factor with the identity LTC (no table in sampling). Babylon has no area
  falloff, so an area light's range is unbounded in the grid.
- **T26 and 0782 T21, the bench.** The A/B switches are public, like `Graphics.clusters` (0788):
  `Graphics.virtualShadows` and `Graphics.manyLights`, unsaved, `Graphics.tier` reading the fields off while they are
  off. **A public API change this record didn't list; it needs the owner's review.** The night city's tiers set both
  per §9 and 0782 §9. The generator writes the stations' views (`BenchStations`) and a 1,000-light avenue, inactive but
  for its view; `FeatureStation.ts` runs §11's seven views in pairs; `compare.mjs` gates them, skipping the counter,
  step-budget and convergence gates with their reasons while the frame stats carry no counters, per-pass GPU times or
  reference mode. §11's content line ("lamps, signs and windows get `castShadows`") is a generator constant left off:
  off the pass the rig has no cap on shadowed point lights, so 400 would each be a scene light with a cube map.
- **Jitter.** The geometry pass draws jittered with the render pass, so the surface rebuild and the screen march take
  this frame's jitter out (`mlPixelPosition`, `mlViewPixel`; `PARAMS.JITTER`, published per camera by TAA and the
  upscaler, `cameraJitter`). The history reprojects through the motion vectors alone, which carry none.

## As built (2026-12-17, T24 and T25: debug views, reference mode, Profiler rows)

- **Debug views (T24).** After Unreal's MegaLights visualisations (`r.MegaLights.Debug`) and its Light Complexity view.
  One compute pass at the end of the scene camera's view, after the filters, colours an `rgba16float` image at internal
  resolution (`manyLights/debug.ts`; the colours are KSL, so a test runs the maths the kernel compiles). A raw WebGPU
  full-screen pass draws it over the canvas in the camera's rectangle after the frame's passes, as the virtual shadow
  maps' views do (`babylon/manyLightsDebugView.ts`). Seven views: complexity (lights in the pixel's cell over the cap,
  as heat), picked (the first light picked, as a hashed colour), lists (the tile's visible-list length, dimmed by the
  share sampled from it), rays (the source that answered: screen blocked or clear, virtual map, distance field, unknown
  and lit, so leaks show), before denoising, history (length and confidence), shadow ratio. Overlays are translucent;
  the lighting views are opaque; sky is clear. The image and its kernel are made the first time a view is chosen.
- **Reference mode (T24).** On a still camera, the lighting the materials read is the plain mean of up to 64 frames of
  shaded lighting with the filters off (`manyLights/reference.ts`; sums of 32 B a pixel, made on demand). Unreal takes
  `r.MegaLights.Reference.NumShadingPass` passes in one frame; this accumulates over frames, which costs one frame's
  shading and converges in about a second. A cut, a camera move or the mode turning on resets the sums. A pixel with no
  agreeing sample pixel adds nothing (no estimate is not a zero one).
- **View menu and Profiler (T25).** The View menu has eight entries: the seven views and "Lights reference". They are
  disabled, with the reason, on WebGL2 and on a tier whose local lights aren't sampled
  (`manyLightsViewsUnsupported`). The Profiler gains two rows, Sampled lights and Light rays (`playStats.ts`). Their
  data is `RenderStats`' 15 new counters, summed over the views that ran the pass and read back from the GPU a few
  frames late.
- **Public API unchanged.** The debug views are editor draw modes (`DebugView`, internal), and the counters are on the
  editor's `RenderStats`, not on `Graphics.frameStats`.
- **The bench gates stay skipped for that reason.** `compare.mjs` still skips the counter, step-budget and convergence
  gates (T26 above). Un-skipping them needs two owner decisions: public `FrameStats` counters (the 15 above, or a
  subset), and a way for the bench to turn reference mode on (a public switch, or a bench-only route through the
  player).

## As built (2026-12-17, waves 3–5: T20–T22, T27–T31, the public counters)

- **T20, the virtual map as the rays' second source.** A sample of a light with a 0782 local map requests the page
  under its origin in the core's request mask; the maps' page work and raster run between the requests and the trace,
  and the trace marches the light's pages in a kernel variant (`TRACE_VARIANT`). `VirtualShadows.localMap` gives a
  light's first map row (the one port addition).
- **T21, `Light.shadowMethod` in the slot rule.** `shadowMap` lights rank before `auto` ones (nearest first in each);
  traced lights take no slot; a holder of a better method keeps its slot, one of the last slot's method within the
  hysteresis.
- **T22, sampled lights skip the local mask.** The rig gives the shadow-casting spot and point lights the pass holds
  virtual shadow requests marked `sampled` (one six-line block in `babylon/lighting.ts`). Their slots carry an empty
  rectangle, so no view marks their pixels and the local mask never holds them. The pass's task pulls its camera's
  virtual shadow work before its samples request pages, then records the page work and raster between requests and
  trace. Deviation: the volume (T27) reads only resident pages of these maps; its froxels request none.
- **T27, the froxel volume.** `manyLights/volume.ts`: half the fog's grid on each axis, in the fog's atlas layout. Each
  sampling froxel picks the tier's `volumeSamples` lights by reservoir sampling over a strided walk of the table (the
  light grid holds surfaces' cells, not the air in front of them), weighed by in-scatter luminance (glTF falloff, cone,
  Henyey–Greenstein). It traces them through the screen, the virtual map's coarse mips and the field, and writes the
  shadowed in-scatter and the lit share. Deviation: area and IES lights don't light the fog through the volume.
- **T28, the fog reads it.** Under `VOL_MANY_LIGHTS` (WebGPU, a camera whose pass samples a volume) the media pass reads
  the local lights' in-scatter from the volume, bilinear in a tile and blended between its two nearest slices, in place
  of its eight-light loop. The loop stays for WebGL2 and the frames before the volume exists. The media pass now binds
  about 15–16 textures (a GPU check against the adapter's per-stage limit).
- **T29, blended draws.** The fog's task registers the camera's volume with the material plugin
  (`setManyLightsFroxels`). Blended draws by that camera compile `MYCO_MANY_LIGHTS_FROXEL` and multiply each container
  light's shadow by the volume's ratio at the fragment (`babylon/manyLightsFroxel.ts`, KSL: the fog's projection and
  slice distribution, blended between the two nearest slices).
- **T30, hair, eye and skin.** The plugin reads the built-in shaders' defines (`MYCO_HAIR`, `MYCO_EYE`,
  `MYCO_SKIN_PREINTEGRATED`, `MYCO_SKIN_DUAL`, `MYCO_SSS_POWER`) as extra lobes, so their own per-light lobes stay and
  take the ratio; their materials' files are untouched. Deviation from §1's table: skin always takes the ratio path,
  because the skin shader always defines its second specular lobe.
- **T31, the distance field as the third source.** `manyLights/sdfSource.ts` puts the field's trace library behind the
  visibility contract; the trace and volume kernels' field variants bind its clipmaps, uniforms and counters after the
  maps. With the field at the receiver the screen trace is short (`SCREEN_REACH` 0.2 m or two voxels, with a thin
  5 cm thickness), a clear answer from it is only "clear so far", and the field traces on from its end (after Unreal's
  MegaLights, which hands short screen traces to distance-field or hardware rays). The field now runs for many lights
  alone (`distanceFieldRules.ts`). Not built: a separate `screenStepsWithField` budget, and the pipelines' warm-up
  (0698) for the new variants. The trace variants bind 10–11 storage buffers per stage; WebGPU guarantees 8 and the
  engine requests the adapter's maximum, so this is a GPU check.
- **Public counters (§10–11; the owner's decision of 2026-12-17).** `Graphics.frameStats` gains six flat numbers, as
  0788's do: `sampledLights`, `lightGridIndices`, `lightPagesRequested`, `lightEnergy`, `lightReferenceFrames` and
  `lightCountersLate`. All but `sampledLights` and `lightReferenceFrames` are read back from the GPU and lag the frame by
  `lightCountersLate`. `lightEnergy` is the mean luminance of the sampled lights' lighting, from a compute pass after
  the filters that adds each 8 × 8 block's luminance into a counters word (`manyLights/energy.ts`). It runs only while
  the field is read, as GPU timing does.
- **The bench's route to reference mode.** Not public API: the player installs `globalThis.__mycoBench.lightsReference`
  only on a page opened with `?bench=` (`lights/manyLightsBench.ts`), and reference mode then runs on the game's first
  camera. The lights station's turn, with the lights sampled, holds its last pose and records the energy, then reference
  mode's energy after 64 frames, with the city's clock stopped. `compare.mjs` now gates the counters at each sampled
  view (within ±3 % of the baseline) and the turn (at most 8 frames to 90 % of the reference). It still skips the frame
  time and step-budget gates, which need per-pass GPU times.

## References

- **Narkowicz, Costa**, [MegaLights: Stochastic Direct Lighting in Unreal Engine 5](https://www.advances.realtimerendering.com/s2025/content/MegaLights_Stochastic_Direct_Lighting_2025.pdf),
  SIGGRAPH 2025 Advances in Real-Time Rendering in Games; PDF pages as cited in Context and §1–§11.
- **Unreal Engine documentation:**
  [MegaLights](https://dev.epicgames.com/documentation/en-us/unreal-engine/megalights-in-unreal-engine),
  [Distance Field Soft Shadows](https://dev.epicgames.com/documentation/en-us/unreal-engine/distance-field-soft-shadows-in-unreal-engine),
  [Virtual Shadow Maps](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine).
- **Bitterli, Wyman, Pharr, Shirley, Lefohn, Jarosz**, "Spatiotemporal reservoir resampling for real-time ray tracing
  with dynamic direct lighting", ACM TOG 39(4), 2020. **Wyman, Panteleev**, "Rearchitecting Spatiotemporal Resampling
  for Production", HPG 2021.
- **Heitz, Hill, McGuire**, "Combining Analytic Direct Illumination and Stochastic Shadows", I3D 2018.
- **Schied et al.**, "Spatiotemporal Variance-Guided Filtering", HPG 2017. **Efraimidis, Spirakis**, "Weighted random
  sampling with a reservoir", Information Processing Letters 97(5), 2006. **Ogaki**, "Vectorized Reservoir Sampling",
  SIGGRAPH Asia 2021. **Wolfe et al.**, "Spatiotemporal Blue Noise Masks", EGSR 2022. **Uludag**, "Hi-Z Screen-Space
  Cone-Traced Reflections", GPU Pro 5, 2014. **Yuksel**, "Stochastic Lightcuts", HPG 2019.
- **Godot 4** (MIT), [godotengine/godot](https://github.com/godotengine/godot) at `06540d0`:
  `servers/rendering/renderer_rd/cluster_builder_rd.h:193-195`, `cluster_builder_rd.cpp:293-300`,
  `shaders/cluster_store.glsl:60-115`, `shaders/cluster_render.glsl`,
  `shaders/forward_clustered/scene_forward_clustered.glsl:551-567`, `renderer_scene_render_rd.cpp:1790`.
- **NVIDIA NRD**, [NVIDIA-RTX/NRD](https://github.com/NVIDIA-RTX/NRD) at `006f37a`: `README.md` (denoisers, timings),
  `LICENSE.txt` (NVIDIA RTX SDKs licence; ideas only). **AMD FidelityFX SDK**,
  [GPUOpen-LibrariesAndSDKs/FidelityFX-SDK](https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK) at `7539ae8`:
  `Kits/FidelityFX/docs/techniques/denoising.md`.
- **Babylon.js 9.32.0:** `Lights/Clustered/clusteredLightContainer.pure.js:184-194, 266-278`.
- **This repo:** `render/babylon/lighting.ts:228-235, 426-429, 581-583, 636-666`, `geometryPasses.ts:148-159`,
  `contactShadowPass.ts`, `froxelPasses.ts:20`, `volumetricFog.ts:8-9`, `frameGraph.ts:468-477`,
  `render/lights/contactShadowMarch.ts:19`, `lightRules.ts:105`, `render/visibility/gpuCulling.ts:55`,
  `render/components.ts:179-254`, `render/passPlan.ts:15`, `render/renderPolicy.ts:63`,
  `core/graphics.ts:30, 237, 310-313, 324`; ADRs 0779 (§4, §6), 0780 (§1.1, §2.2, Part 3), 0782 (§2, §5, §7);
  [the render program](../plans/2026-12-render-program.md).
