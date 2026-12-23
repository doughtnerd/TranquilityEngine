# 0780. Cameras render at an internal resolution that a temporal upscaler (FSR 2's algorithm) reconstructs to the output, dynamic resolution moves that resolution by GPU time, and a night-city sample gates frame time

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; the Native AA mip bias is 0, see below); amended by 0824 (dynamic resolution's budget is the active tier's target frame rate, else the project's)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0685: its "Temporal upscaling (deferred)" paragraph is built here, and the TAA resolve is
  replaced; answers 0730's open question)
- **Related:** 0050, 0055, 0079, 0109, 0111, 0244, 0250, 0274, 0322, 0673, 0675, 0685, 0686, 0687, 0691, 0693, 0698,
  0707, 0730, 0743, 0754, 0762, 0764, 0771, 0779

## Context

The render program's M2 ([plan](../plans/2026-12-render-program.md)) buys the frame time that M3–M8 will spend. The
owner's measure is a Cyberpunk-2077-class game at its High setting. That game renders below native resolution and
reconstructs the image temporally (DLSS, FSR, XeSS), and so do Unreal (TSR) and HDRP (TAAU, FSR, DLSS). We render
every pixel.

**What exists:**

- **Render scale is the canvas's.** `QualityTier.renderScale` (`core/graphics.ts:161`) multiplies the drawing
  buffer's pixel ratio (`appliedPixelRatio`, `RenderSurface.ts:142`, applied in `BabylonSurface.ts:136` and by
  `setHardwareScalingLevel` in `BabylonRenderer.ts:393`). Everything scales with it, the UI and the editor overlay
  included, and the browser stretches the result. ADR 0730 set the top tiers to 1 and said quality above native will
  come from temporal upscaling.
- **TAA is ours.** ADR 0685 as built replaced Babylon's TAA task with `FrameGraphMycoTAATask`
  (`babylon/temporalAA.ts`) and a KSL resolve (`babylon/taaShaders.ts`). The resolve does the following:
  - It picks the longest motion vector of the 3×3 neighbourhood.
  - It reads the history with a 5-tap Catmull-Rom filter.
  - It clips the history in YCoCg to one standard deviation around the mean.
  - It blends in a tonemapped space, on pre-exposed colour (ADR 0707).

  The jitter is 8 Halton (2, 3) offsets, put into the materials only while the camera's own passes draw
  (`babylon/taaJitter.ts`). Cuts reset the history (`render/temporalHistory.ts`). The history and the output are
  sized to the source (`temporalAA.ts:130-136`). That is why ADR 0685 deferred upscaling: it needs a resolve whose
  output is larger than its input.
- **Every camera texture is the camera's size.** `viewSize` (`babylon/cameraView.ts`) sizes everything. The geometry
  pass (`geometryPasses.ts`), the render pass (`scenePasses.ts`), AO at half (`ambientOcclusionPass.ts`, ADR 0730),
  SSR and SSGI at their ratios (`screenSpacePasses.ts`, `ssgiPasses.ts`), the froxel grid (ADR 0771), half-res
  particles (`lowResTransparency.ts`, ADR 0673), the post chain and the finish pass (`postChain.ts`) all use it. One
  number feeds the whole camera. The graph rebuilds when a camera's size changes (`frameGraph.ts`, the layout key).
- **The pass order is fixed** (`passPlan.ts`, ADR 0779 §2):
  render → subsurface → SSGI → SSR → volumetric apply → transparents → low-res composite → `taa` → exposure → DoF →
  motion blur → bloom → chromatic aberration → finish (→ FXAA).
- **Nothing measures frames headlessly against a stress scene with Cyberpunk-class content.** `tests/e2e/render-bench.spec.ts`
  measures draws, triangles and frame ms of procedural forests and cities (ADR 0542, 0543) from the editor's Stats
  readout. It has no lights, fog, skinned crowds, glass or wet reflections, and no GPU time. ADR 0730 measured GPU time
  once, by hand, with Babylon's timestamp queries (`createEngine` asks for every adapter feature).
- **Automatic quality steps whole tiers down** (`autoQuality.ts`, ADR 0322) in the first seconds, and only then.

**References read for this record** (2026-12-16):

- **AMD FidelityFX Super Resolution 2.2** (MIT), `GPUOpen-Effects/FidelityFX-FSR2` at `1680d1e`. Its README is the
  algorithm's specification. Its shaders (`src/ffx-fsr2-api/shaders/`) run six stages: luminance pyramid, reconstruct
  and dilate, depth clip, create locks, reproject and accumulate, and RCAS. They are compute shaders, and two stages
  scatter: the previous depth is rebuilt with `InterlockedMax`, and locks are written at output positions.
- **Godot 4's FSR 2.2 integration** (MIT), `master` at `06540d0`. `servers/rendering/renderer_rd/effects/fsr2.cpp`
  wraps the FSR 2 library. `renderer_viewport.cpp` sizes the internal resolution, the jitter phases (`:279-286`) and
  the mip bias (`:294`). Godot's Compatibility (GL) renderer falls back to bilinear scaling (`:156-160`).
- **Unreal Engine's documentation:**
  - [Temporal Super Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/temporal-super-resolution-in-unreal-engine):
    the history is at display resolution or above, and DoF runs before TSR. Motion blur, bloom and the tonemapper run
    after it at display resolution. Shading rejection and flickering heuristics are `r.TSR.ShadingRejection.*`.
  - [Dynamic Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/dynamic-resolution-in-unreal-engine):
    targets are allocated at `r.DynamicRes.MaxScreenPercentage`. The view draws at the current, smaller percentage.
    The heuristic works from GPU timings against `r.DynamicRes.FrameTimeBudget`, with headroom, a change threshold, a
    minimum change period, a history size, a CPU-bound percentage and an over-budget panic. Only the primary
    percentage changes dynamically, so the TAA history never resizes.

  Unreal's source is under Epic's EULA and was not read (ADR 0779 §6).

## Decision

We will render each perspective canvas camera at an **internal resolution** and reconstruct it to the camera's
**output resolution** with one engine-owned temporal upscaler. It ports FSR 2.2's algorithm (MIT, with attribution)
to KSL fragment passes that run on WebGPU and WebGL2 alike. **Native AA** (internal = output) replaces today's TAA
resolve. A dynamic-resolution controller moves the internal scale every frame, inside max-size targets, from GPU time.
A "night city" sample with a fixed camera path and a headless report is the frame-time gate for this milestone and
those after it.

### Part 1: temporal upscaling

**1.1 Where it sits.** The upscaler takes the `taa` pass's place in the plan, as one pass kind, `upscale`. Before it,
everything runs at the internal resolution (FSR 2's "post processing A"):

- the geometry pass (depth, normals, velocity), contact shadows, AO, the froxel grid
- hair's prepass, the render pass, subsurface, SSGI, SSR, the volumetric apply
- the scene-colour copy and the transmissive and transparent queues (ADR 0779)
- the half-res composite: half of the *internal* size

After it, everything runs at the output resolution (FSR 2's "post processing B", Unreal's after-TSR passes):

- automatic exposure's metering, DoF, motion blur, bloom, chromatic aberration
- the finish pass, FXAA (never planned with `upscale`)
- the editor overlay, screen UI and the preview inset: they draw on the backbuffer, as now

DoF differs from Unreal, which runs it before TSR. Our DoF and motion blur are Babylon tasks that read depth and
velocity through UVs over the whole texture. So they stay after the upscaler, as FSR 2's table places them, and read
output-size guides (1.6).

World-space canvases are scene draws, so they draw at internal resolution. Their text softens at low scales, as in
Unreal.

**1.2 Modes.** The ratios are FSR 2's (`ffx_fsr2.cpp:1135-1142`). The jitter phase count is FSR 2's
`8 × ratio²`, truncated (`ffx_fsr2.cpp:1187-1192`), the same rule Godot copies (`renderer_viewport.cpp:283`).

| Mode | Ratio (per axis) | Internal scale | Pixels drawn | Jitter phases | Mip bias |
|---|---|---|---|---|---|
| `nativeAA` | 1.0 | 1.0 | 100 % | 8 | −1.0 |
| `quality` | 1.5 | 0.667 | 44 % | 18 | −1.58 |
| `balanced` | 1.7 | 0.588 | 35 % | 23 | −1.77 |
| `performance` | 2.0 | 0.5 | 25 % | 32 | −2.0 |
| `ultraPerformance` | 3.0 | 0.333 | 11 % | 72 | −2.58 |

- The mip bias follows FSR 2's README ("Mipmap biasing"): `log2(internal / output) − 1` while upscaling, and 0 at
  Native AA, as today's TAA (accepted change: −1 at native risks shimmer for no gain in resolution), plus the project's
  `textureMipBias` offset (Godot's `texture_mipmap_bias`, default 0).
- Native AA keeps 8 phases, as today's TAA does. Godot uses 16 (`:286`).
- With dynamic resolution, the phase count and the bias follow the current scale. A growing count steps up by one a
  frame, as FSR 2 does (`ffx_fsr2.cpp:916-930`), so the sequence never jumps.

**1.3 The passes.** The module is `render/babylon/upscaler.ts`, the task `FrameGraphMycoUpscaleTask`. Its shaders are
`render/babylon/upscalerShaders.ts`, written in KSL (ADR 0250), which compiles to WGSL, GLSL and JavaScript for the
tests. Every pass is a full-screen fragment pass, with no compute, so both backends run one shader set.

1. **Prepare** (internal resolution, MRT). Ports FSR 2's reconstruct-and-dilate and depth clip
   (`ffx_fsr2_reconstruct_dilated_velocity_and_previous_depth.h`, `ffx_fsr2_depth_clip.h`). It writes:
   - **dilated depth** (R16F linear view depth): the nearest depth of the 3×3 neighbourhood
   - **dilated velocity** (RG16F): the velocity of that nearest pixel
   - **lock luma** (R16F): exposed luminance
   - **masks** (RG8):
     - *reactive*: the reactive mask (1.4), dilated
     - *disocclusion*, from three tests:
       - **Depth:** the pixel is reprojected through its dilated velocity, and its depth is compared with the
         previous frame's dilated depth there. FSR 2's Akeley separation sets the threshold (`ComputeDepthClip`,
         `:27-77`).
       - **Velocity:** FSR 2's motion divergence against the previous frame's dilated velocity
         (`ComputeMotionDivergence`, `:79-106`).
       - **Depth divergence** (`:108-133`).

   **One deliberate difference:** FSR 2 scatters the previous depth with atomics. Core WebGPU has no texture atomics,
   and WebGL2 has no compute. So we **gather**: the dilated depth and velocity are history textures
   (`isHistoryTexture`, as the TAA history is today), and this frame reads last frame's.
2. **Accumulate** (output resolution, MRT). Ports `ffx_fsr2_accumulate.h`, `ffx_fsr2_upsample.h`,
   `ffx_fsr2_reproject.h` and `ffx_fsr2_postprocess_lock_status.h`. Per output pixel:
   - **Upsample:** a Lanczos-2 upsample of the internal colour around the jittered sample positions (16 taps,
     `Lanczos2ApproxSq`, `ffx_fsr2_sample.h:127-165`), with deringing.
   - **History:** the previous output is read through the dilated velocity with the Catmull-Rom read we already have.
   - **Rectification:** in YCoCg against the neighbourhood's variance box, as today's resolve does, weakened where
     the pixel holds a lock.
   - **Locks:** FSR 2's thin-feature locks (`ffx_fsr2_lock.h:38-115`). FSR 2 creates them in a scatter pass; we
     evaluate the lock test at the output pixel's nearest internal pixel, inside this pass. That is a gather of the
     same test.
   - **Luma instability:** FSR 2's (`ComputeLumaInstabilityFactor`, `:136-191`).
   - **Weights:** the disocclusion and reactive masks lower the history's weight. Disocclusion resets it to the
     current frame. Reactive scales it toward the current frame, clamped at 0.9 as FSR 2 recommends.

   It writes the new history (RGBA16F, its alpha the accumulated weight) and the lock status (RG16F history). It also
   writes the guides (1.6) when the plan needs them. It works on pre-exposed colour (ADR 0707) with the
   NaN/half-float sanitising of `taaShaders.ts`, which moves here.
3. **Sharpen** (output resolution). RCAS, ported from `ffx_fsr1.h:637-760` (`FsrRcasF`, `FSR_RCAS_LIMIT`), with FSR
   2's sharpness remap (`ffx_fsr2.cpp:1004`). It reads the history and writes the upscaler's output. With
   `sharpening` 0 the pass is disabled (Babylon's disabled-pass mechanism, as TAA's copy is now), and the output is
   the history handle, with no copy.

**Not ported:**
- **FSR 2's luminance pyramid.** It feeds FSR 2's own exposure and its shading-change mip. We have automatic exposure
  (ADR 0686, the adapted EV texture the resolve reads today), and shading change is taken from the 3×3 neighbourhood.
- **The transparency-and-composition mask as a separate input.** Its role is the reactive mask's G channel (1.4).
- **FSR 2's 16-bit (`FFX_HALF`) paths.**

**1.4 Reactive mask** (R8G8 at internal resolution, `render/babylon/reactiveMask.ts`):

- **R, reactive.** The surfaces that write no velocity reach the history only through the clip: transparent queues,
  particles, ribbons, world canvases, the half-res composite (ADR 0779 §4). R is FSR 2's auto-generated reactivity:
  `max3(|final − opaque|) × scale`, clamped at 0.9 (`ffx_fsr2_autogen_reactive_pass.glsl:85-90`, README defaults:
  scale 5, max 0.9). `opaque` is ADR 0779's scene-colour copy, taken before the transmissive queue. With `upscale` in
  the plan, the copy and the split render pass are always made, not only when a transmissive draw is visible. The
  autogen pass runs after the half-res composite.
- **G, composition** (FSR 2's T&C mask). Opaque or cutout surfaces whose material sets `reactive` above 0 draw their
  value into G in a small pass after the render pass. The pass tests depth for equality against the geometry pass's
  depth. G removes the pixel's lock and its luma-instability term, as FSR 2's T&C mask does. It is for animated
  textures: scrolling signs, video screens, flipbook emissives.
- **The `reactive` field.** `Surface.reactive` is a number, 0–1, default 0. It is added to ADR 0779's surface
  description (`render/renderQueue.ts`) and authored on built-in, graph, shader-asset and model materials. On a
  transparent surface it raises R above the auto value for its pixels, through the same pass. Particles and decals
  get it through their materials.

**1.5 Textures and jitter.**
- **Mip bias.** WebGPU samplers have no LOD bias, and Babylon has no per-texture bias. So the bias is a per-frame
  uniform, `mycoMipBias`, applied in the material shaders:
  - **The module:** `render/babylon/mipBias.ts`, a material plugin registered with the engine's plugins.
  - **Babylon materials:** it rewrites the fragment stage's material-texture samples (albedo, normal, metallic,
    roughness, emissive, detail and terrain layers) to biased samples: `textureSampleBias` in WGSL, `texture(…, bias)`
    in GLSL. It uses Babylon's plugin replacement points.
  - **Left unbiased:** lookups (environment, shadow maps, LUTs, lightmaps, render targets, the froxel grid).
  - **Graph materials:** they get the bias in their KSL texture-sample node.
  - **Cost:** changing the bias is a uniform write, with no recompile, so dynamic resolution may move it every frame.
  - **Guard test:** it compiles the PBR fragment shader with the plugin and asserts every material sampler is biased
    and no lookup is.
- **Jitter.** Halton (2, 3), as now, with the phase count of 1.2. Offsets are in internal pixels:
  `2 · offset / internalWidth`. The Halton function moves from `temporalAA.ts` to `render/upscaling.ts` (renderer-neutral,
  tested), which also holds the mode table, the phase count, the bias and the internal-size rounding.
  `taaJitter.ts` is unchanged: it carries the offset into the materials around the camera's own passes.

**1.6 Output-size guides.** When the plan has DoF or motion blur, the accumulate pass also writes, at output
resolution:
- linear view depth: nearest-depth upsample of the dilated depth
- motion-blur velocity: the `blurVelocity` encoding, from the nearest internal texel

`postChain.ts` hands these to DoF and motion blur in place of the geometry pass's textures. So the post chain only
ever sees output-size inputs, and doesn't care about the internal viewport (Part 2).

**1.7 Settings.**
- **Tier, `QualityTier.upscaling: UpscaleMode`.**
  - It applies only where the tier's `antialias` is `"taa"`. With `taa`, the upscaler always runs, `nativeAA` at
    least.
  - Defaults: Low `nativeAA` (unused: its antialias is `off`), Medium `nativeAA` (SMAA, unused), High `quality`,
    Ultra `nativeAA`.
  - A tier written before this reads `nativeAA`, so stored projects look as they do now. It migrates through
    `RENDERING_KEYS` (`core/graphics.ts`).
- **`renderScale` keeps its meaning:** the canvas's share of the screen. It is Unreal's secondary screen percentage,
  and the upscaler's is the primary. The settings UI explains both. A tier with upscaling should keep `renderScale` at 1.
- **Player override, `Graphics.upscaling: UpscaleMode | null`.**
  - Saved under `graphics.upscaling` in the settings namespace, like `Graphics.quality`.
  - Null follows the tier.
  - Games expose it in their options menus, as FSR 2's README asks: the same names and ratios.
- **Camera, `PostProcessing.sharpening`** (0–1, default 0.25; RCAS strength). It is artistic, per camera, as Unreal's
  `r.Tonemapper.Sharpen` and HDRP's sharpness are.
- **Project, `graphics.textureMipBias`** (−2…2, default 0): the offset in 1.2.
- **Which cameras upscale:**
  - **Upscale:** perspective canvas cameras on a `taa` tier.
  - **Native AA:** render-texture cameras (ADR 0109); their texture is the output and they are not upscaled.
  - **SMAA, as now:** orthographic cameras (0685 as built).
  - **The editor's scene view:** Native AA, without dynamic resolution. Its history resets on every navigation step,
    so an upscaled view would show bare, unaccumulated internal pixels while it moves. The game view in play mode
    follows the tier.

**1.8 Renderer-neutral / Babylon split.**
- **Renderer-neutral, pure and tested:**
  - `render/upscaling.ts`: modes, ratios, phases, Halton, bias, internal size
  - `render/dynamicResolution.ts`: the controller (Part 2)
  - `render/passPlan.ts`: the `upscale` pass, the `reactive` pass and the forced scene copy. `CameraPassPlan.upscale`
    is `{ mode, maxScale, guides }`. The key holds `maxScale` and `guides`, never the current scale.
  - `render/postEffects.ts`: resolves the mode from tier, override and camera
  - `render/frameStats.ts` (Part 3)
- **Babylon:** `upscaler.ts`, `upscalerShaders.ts`, `reactiveMask.ts`, `mipBias.ts`, `viewportScale.ts` (Part 2) and
  `gpuTiming.ts` (Part 2), plus edits to the frame-graph modules.
- **Public API:** `UpscaleMode`, `Graphics.upscaling`, `Graphics.frameStats`, `QualityTier.upscaling`,
  `dynamicResolution` and `dynamicResolutionMin`. Nothing Babylon appears in it (ADR 0010).

**1.9 WebGL2.** The same passes run on WebGL2, because nothing is compute. Godot falls back to bilinear on GL; we
don't need to.

- **Requirements:** RGBA16F, RG16F and R16F colour targets. WebGL2 renders to these with `EXT_color_buffer_float`,
  which the HDR pipeline already needs. Also R8/RG8, and four MRT attachments (WebGL2 guarantees four draw buffers).
- **Shaders:** `texture(s, uv, bias)` is valid in the fragment stage.
- **GPU time:** WebGL2 has it only with `EXT_disjoint_timer_query_webgl2`, which most browsers withhold. Dynamic
  resolution then uses frame time (Part 2).
- **Fallback:** a WebGL2 device without float colour targets falls back to `fxaa` and no upscaling. The renderer
  warns once.

### Part 2: dynamic resolution

**2.1 Max-size targets, a moving viewport.**
- **Allocation.** When a camera's plan has `upscale` with `dynamic`, every internal-resolution target is allocated at
  `maxScale × output`, Unreal's `MaxScreenPercentage`. This covers the geometry pass, the render pass, AO, SSR, SSGI,
  contact shadows, half-res transparents, subsurface, the scene copy, the reactive mask and the prepare pass's targets.
  Ratio targets are allocated at their ratio of that size.
- **Drawing.** Each frame the camera draws into the bottom-left `scale / maxScale` of those targets:
  - The object renderers set Babylon's viewport from `camera.viewport` (`objectRenderer.js:497`), so the geometry,
    hair and render passes need only the camera's viewport set to `(0, 0, s, s)`, relative.
  - Aspect and projection don't change, because both axes scale.
- **No rebuild.** Changing the scale never changes the plan key, so the graph is never rebuilt.

**2.2 Viewport-aware passes.**
- **`render/babylon/viewportScale.ts`.** One `ViewportScale` per camera holds the current and previous scale and the
  internal size in pixels. It also provides:
  - a KSL helper, `mycoViewUv(uv)`: scales the UV into the sub-rectangle and clamps it half a texel inside, so
    bilinear taps never read stale texels outside it
  - `mycoPrevViewUv(uv)`, for history reads
  - `bindViewportScale(effect)`, the uniform setter
- **Every full-screen pass before the upscaler** draws into the sub-rectangle and reads through these. Each pass's
  `add*` options gain `viewport: ViewportScale`. Per-pixel constants follow the internal size: SSR's
  `ssrStepPixels`, the contact-shadow march, the AO and SSGI kernels in pixels.
- **Temporal passes** reproject their history with the previous scale: SSGI's accumulation and the froxel grid's
  temporal blend. The froxel grid is addressed in screen fractions (ADR 0771), so only its build size is the max size.
- **A pass that isn't viewport-aware blocks dynamic resolution** for that camera. The plan leaves `dynamic` off, and
  the camera renders at the mode's fixed scale. Today that is Babylon's `FrameGraphSSRRenderingPipelineTask`. Its
  shaders are already patched in `ssrShaders.ts`, and wave 2 makes them viewport-aware there.
- **The upscaler itself is scale-independent.** History is at output size. Prepare reads the previous dilated depth
  and velocity through `mycoPrevViewUv`. Accumulate maps output pixels to internal ones with the current scale.
- **A scale change** doesn't reset the history. It changes the jitter phase count gradually (1.2).

**2.3 The controller.** `render/dynamicResolution.ts`, `DynamicResolution` class. It is pure, holds its own fixed
buffers and allocates nothing per frame (the owner's zero-allocation goal). It follows Unreal's documented heuristic:

- **Budget.** `budget = 1000 / GraphicsSettings.targetFrameRate` ms. The target GPU time is `budget × (1 − headroom)`,
  with headroom 10 %.
- **Input, each frame.** `step(gpuMs | NaN, cpuMs, frameMs): number` returns the next scale.
  - **GPU time comes first.** `render/babylon/gpuTiming.ts` reads Babylon's `EngineInstrumentation.gpuFrameTimeCounter`:
    WebGPU timestamp queries (the device has the feature, ADR 0730), or WebGL2's timer query when exposed.
    Results arrive 1–3 frames late; the controller takes the latest.
  - **Without GPU time, frame time is used.** A frame whose render-thread CPU time is over 90 % of its frame time
    counts as CPU-bound and holds the scale (Unreal's `CPUBoundScreenPercentage` idea: lowering pixels can't help).
- **Model.** GPU cost scales with pixels, so with the scale squared. The wanted scale is
  `s · sqrt(target / median(last 6 GPU times))`, clamped to `[min, max]`.
- **Hysteresis:**
  - A change needs at least 0.02 of scale (Unreal's `ChangePercentageThreshold`).
  - At least 8 frames must pass between changes (`MinResolutionChangePeriod`).
  - Upward steps are at most 0.05 per change.
- **Panic.** 3 consecutive frames over `budget × 1.2` drop the scale by 0.1 at once and clear the history window
  (`MaxConsecutiveOverbudgetGPUFrameCount`).
- **Quantisation.** The internal width and height round to whole pixels, and to even ones so half-res targets stay
  exact.
- **Bounds.**
  - `max` is the mode's scale.
  - `min` is the tier's `dynamicResolutionMin`: 0.33–1, default 0.5, Unreal's `MinScreenPercentage` default.
  - `QualityTier.dynamicResolution: boolean`. Defaults: false, false, true, true.
  - One controller per renderer drives every upscaling canvas camera with one scale. Cameras are a frame's shared
    budget.
- **Interaction with automatic quality (ADR 0322).** The `FrameMonitor` steps a tier down only while the controller
  sits at `min`. A pure query on the controller, `atFloor`, feeds `autoQuality.ts`. Resolution goes first and tiers
  second, as Unreal's scalability works.
- **Where it runs.** Where the renderer runs: the main thread today, the render thread under ADR 0754. It is fed by
  the renderer's frame loop (`BabylonRenderer.ts`). The game thread reads the result through `Graphics.frameStats`.

### Part 3: the "night city" benchmark

**3.1 The sample.** `samples/nightcity/` (ADR 0031: data plus `scripts/`, which import `"myco"`).
- **Generation.** `tools/generate.mjs` builds it with a fixed seed, as `samples/techdemo/tools/*.mjs` do. The
  generated scene, prefab, material and model files are committed, and components live in prefabs and scene data,
  not `addComponent` at runtime.
- **Content.** Every count is a constant at the head of `generate.mjs`:

| Stress | Content |
|---|---|
| Many lights | ~400 point lights and 120 spot lights without shadows (clustered, ADR 0079, range-limited, ADR 0709): signs, windows, street lamps, car lights. 16 shadow-casting spots. A moonlit sun with 4 cascades. |
| Emissive signage | ~300 sign meshes with emissive, bloom-driving materials. A third of them scroll or flicker, with `reactive` set (1.4). A few world-space canvases with animated text. |
| Wet reflective streets | Asphalt and puddle materials (low roughness, puddle mask) with SSR high, SSGI, reflection probes per block, and rain ripples as a normal-map flipbook. |
| Dense props | 8×8 blocks with ~600 procedural buildings (window-grid emissive textures made by the tool) and ~6,000 instanced props: cars, bins, AC units, bollards, vending machines, pipes. LOD groups and occlusion on. |
| Volumetric fog | A volumetric Fog with height falloff: lights scatter in it, and the sun's cascades shadow it. |
| Crowds | ~250 skinned characters on deterministic sidewalk loops with 2–3 clips. |
| Transparent glass | Storefront and bus-shelter glass (ADR 0764), transmissive signs (ADR 0779), holographic additive billboards, GPU rain particles (half-res where the tier allows, ADR 0673). |

- **Assets.** Built-in and procedural first. CC0 downloads where reachable, with licences recorded in `CREDITS.md`
  and `LICENSES.md` as the tech demo does.
  - **Crowds:** Quaternius's CC0 animated characters, or the tech demo's MakeHuman (CC0) export.
  - **Asphalt and concrete:** ambientCG or Poly Haven textures.
  - **Fallback:** anything unreachable falls back to procedural.

**3.2 The fixed path.** `samples/nightcity/scripts/bench/BenchPath.ts` drives the main camera along a Catmull-Rom path
by **frame index**, not time. So every run, at any frame rate, sees the same frames: 1,800 frames (30 s at 60) at
street level, through a plaza and up over the rooftops. Crowds and animated signs also advance by frame index
(fixed `dt` = 1/60) while benchmarking.

URL flags: `bench=path` (the whole path) or `bench=poses` (8 fixed poses for slow machines), `modes=nativeAA,quality,performance`,
`dynamic=0|1`, `size=WxH`, `tier=Ultra`.

**3.3 What it measures.** `render/frameStats.ts` defines `FrameStats`. It is public, read-only and reused: one object,
refreshed each frame. Its fields:

| Field | What it is |
|---|---|
| `cpuMs` | The renderer's own frame work: from frame start to submit, on its thread |
| `gpuMs` | GPU time from 2.3, or NaN when unavailable |
| `frameMs` | |
| `drawCalls` | Every pass, from `drawCounter.ts` |
| `triangles` | Every pass, from `drawCounter.ts` |
| `internalWidth`, `internalHeight` | |
| `outputWidth`, `outputHeight` | |
| `scale` | |
| `backend` | `"webgpu"` or `"webgl2"` |

- **Where it is read.** It is `Graphics.frameStats` (games can show it too). The editor's Stats readout reads the same
  object.
- **The report.** The bench script collects per-mode samples after a 60-frame warm-up per mode. At the end it logs one
  line, `[nightcity-bench] {json}`. The line holds:
  - per mode: p50, p95 and p99 of `cpuMs` and `gpuMs`; p50 and max of `drawCalls` and `triangles`; the sizes
  - for the run: the backend, the adapter's `vendor` and `architecture` from `GPUAdapterInfo`, and whether rendering
    was software

**3.4 How it runs, and the gate.**
- **Runner.** `tools/nightcity-bench/run.mjs` (suggested script `npm run bench:nightcity`):
  1. Exports the sample with `npm run export -- samples/nightcity --out test-results/nightcity-player`. This is the
     player, not the editor, so the editor's own cost stays out.
  2. Serves it.
  3. Runs `tests/e2e/nightcity-bench.spec.ts`, which is `@slow` and in the `chromium-slow` project. The spec opens the
     player with the flags, waits for the report line on the console and writes `test-results/nightcity-bench.json`.
     It checks the content through the console only: no internals, no `page.evaluate` property reads.
  4. Compares with a baseline using `tools/nightcity-bench/compare.mjs` (unit-tested), and exits non-zero on a
     regression. `--update-baseline` rewrites the baseline.
- **Container gate (coordinator, every render milestone).**
  - **Setup:** SwiftShader, no GPU. `bench=poses`, `size=640x360`, modes `nativeAA,performance`, `dynamic=0`.
    Baseline: `bench/nightcity/baseline-software.json`.
  - **Gated:**
    - `drawCalls` and `triangles` p50 within ±3 %. They are deterministic, so this catches culling, batching and LOD
      regressions exactly.
    - `cpuMs` p50 at most ×1.25 the baseline. It is noisy on a shared CPU.
  - **Not gated:** GPU time, which software rendering doesn't have. Software frame times say nothing about GPU cost,
    so container numbers are for regressions only, never for targets.
- **Owner's machine** (the real target, the AMD Radeon 8060S of ADR 0730).
  - **Setup:** `bench=path`, `size=2560x1440`, modes `nativeAA,quality,balanced,performance`. Baseline:
    `bench/nightcity/baseline-<machine>.json`.
  - **Gated:** `gpuMs` p95 at most ×1.10, and the content counts as above.
  - **Separate run with `dynamic=1`:** it checks that the controller holds p95 frame time under budget with the scale
    off its floor.
  - **Targets:** the first owner run on Ultra + Quality sets the absolute targets the later milestones aim at. They
    go in the program plan, not here.

## Alternatives considered

- **Port FSR 2 verbatim, as compute** (Godot links the library itself). WebGL2 has no compute. WebGPU's core lacks
  the texture atomics its previous-depth scatter uses, and the scatter could only become a storage-buffer `atomicMax`
  on WebGPU, leaving two implementations. Fragment passes with gathered history run on both, and the difference is
  small (a missed thin occluder in fast motion).
- **Extend today's TAA resolve with an output size (TAAU)**, as ADR 0685 sketched. It is cheaper to write but has no
  disocclusion, locks or reactive handling. At 2× it ghosts on particles and smears thin features: the problems FSR
  2's extra passes exist for.
- **FSR 3.1 / FidelityFX SDK.** FSR 3's upscaler is FSR 2.2's algorithm plus refinements in a larger SDK, built for
  native backends. FSR 3's frame generation needs async compute and the swapchain, which a browser doesn't give us.
  We port 2.2, the documented single-library version, and track 3.1's changes as follow-ups.
- **DLSS or XeSS.** Native vendor SDKs, not available to WebGPU. Revisit on the native path (ADR 0540).
- **Reallocate targets when the scale changes.** A rebuild per change takes frames (`buildWithoutMeshes`, ADR 0697)
  and frees memory mid-play. Unreal allocates at the max for this reason.
- **Dynamic resolution through `renderScale` and the canvas.** It would scale the UI and the overlay, and resize the
  history every change, the same reason Unreal keeps the secondary percentage fixed.
- **A synthetic benchmark generated at test time** (as `render-bench` does). It is good for geometry counts, but
  lights, fog, skinned crowds, glass and wet streets are authored content. A committed sample is also a demo the
  owner can open and inspect.

## Consequences

**Positive**
- **Frame time.** Quality mode draws 44 % of the pixels and Performance 25 %. Everything before the upscaler scales
  with them: render, SSGI, SSR, volumetric apply and transparents. That was most of the 62 ms Cinematic frame of ADR
  0730.
- **Image quality.** Native AA gains disocclusion, locks and reactive handling over today's TAA, so particles and
  signs ghost less, and thin features hold.
- **Steady frame rate.** Dynamic resolution holds the frame rate on heavy views without a tier change, and auto
  quality acts only when resolution can't.
- **One gate.** Every later milestone (M3–M8) is measured on the same scene with the same report.
- **Players get the standard options.** The mode names and ratios are the ones they know from FSR.

**Negative / costs**
- **Memory**, per upscaling camera at 2560×1440:
  - output-size history and lock status, each double-buffered: about 88 MB
  - the sharpened output: about 30 MB
  - output guides when DoF or motion blur run: about 37 MB
  - internal prepare, history and mask targets at Quality: about 30 MB, plus the scene copy at 13 MB

  FSR 2's own figure is 164 MB working set at this size. Dynamic resolution keeps every internal target at the max
  scale.
- **GPU passes.** Three full-screen passes (prepare, accumulate, sharpen), plus reactive autogen. The scene copy is
  now made on every upscaling frame. Expect 0.5–1.5 ms at 1440p on mid GPUs, by FSR 2's table, more in fragment form.
- **Softness.** Internal-resolution world canvases and text soften, and Ultra Performance is soft by nature.
- **Auto-generated reactivity is FSR 2's experimental path.** Per-material reactive writes would be better (FSR 2's
  README says so). That is left open.
- **The mip-bias plugin rewrites Babylon's shader code.** A Babylon upgrade can break its patterns. The guard test
  catches that.
- **Wide change.** The viewport-awareness work touches every screen-space pass module once. Until SSR is aware,
  cameras with SSR don't get dynamic resolution.
- **Comparing tiers.** The editor scene view stays native, so it shows more detail than the game view on upscaling
  tiers.

## Deprecates

- **`render/babylon/temporalAA.ts` and `taaShaders.ts`.** Removed once Native AA matches or beats them in the
  captures (wave 3). Their sanitising and Catmull-Rom history read move into `upscalerShaders.ts`. `taa` remains the
  `AntialiasMode` name, meaning the temporal path.
- **ADR 0685's "Temporal upscaling (deferred)" paragraph.** Replaced by this record. 0685's status becomes "Accepted,
  amended by 0780 (TAA resolve replaced by the upscaler)". The coordinator updates it.
- **The `taa` pass kind in `passPlan.ts`.** It becomes `upscale`, and keys change, so graphs rebuild once on upgrade.

## Open questions

- **Per-material reactive writes for transparent surfaces** (FSR 2's recommendation), instead of auto-generation from
  the opaque copy. Shader materials such as particles and sprites don't take part in Babylon's MRT path
  (`subsurfaceOutput.ts`), so this needs our own particle and sprite shaders to write a second target.
- **The mip bias at Native AA.** FSR 2's formula gives −1, a sharper look than today's TAA (0), which could shimmer on
  high-frequency textures. Godot uses `log2(scale)` alone, which is 0 at native. Decided at acceptance: 0 at Native AA, FSR 2's formula
  while upscaling.
- **The sharpening default** (0.25).
- **A storage-buffer scatter path for the previous depth** on WebGPU (FSR 2 exact) if the gathered disocclusion
  misses too much in the night-city captures.
- **Motion blur from a half-resolution input** (Unreal's `r.MotionBlur.HalfResInput`).
- **Frame generation.** Out of reach in a browser today.
- **The absolute GPU-time targets.** Set from the owner's first run.

## References

- **AMD FidelityFX FSR 2.2** (MIT), https://github.com/GPUOpen-Effects/FidelityFX-FSR2 at `1680d1edd5c0`:
  - `README.md`, sections:
    - Scaling modes
    - Placement in the frame (`:286-303`)
    - Reactive mask
    - Automatically generating reactivity
    - Transparency and composition mask
    - Camera jitter
    - Mipmap biasing (`:429-445`)
    - Reconstruct and dilate
    - Depth clip
    - Create locks
    - Reproject & accumulate
    - RCAS
    - Performance and memory tables
  - `src/ffx-fsr2-api/ffx_fsr2.cpp`:
    - quality ratios `:1135-1142`
    - jitter phase count `:1187-1192`
    - jitter offset (Halton 2, 3) `:1194-1210`
    - phase-count change `:916-930`
    - sharpness remap `:1004`
  - `src/ffx-fsr2-api/shaders/`:
    - `ffx_fsr2_reconstruct_dilated_velocity_and_previous_depth.h`
    - `ffx_fsr2_depth_clip.h` (`ComputeDepthClip :27`, `ComputeMotionDivergence :79`, `ComputeDepthDivergence :108`)
    - `ffx_fsr2_lock.h` (`ComputeThinFeatureConfidence :38`)
    - `ffx_fsr2_accumulate.h` (`RectifyHistory :57`, `ComputeLumaInstabilityFactor :136`, `Accumulate :239`)
    - `ffx_fsr2_upsample.h`, `ffx_fsr2_sample.h` (Lanczos-2 `:127-165`)
    - `ffx_fsr2_reproject.h`, `ffx_fsr2_postprocess_lock_status.h`
    - `ffx_fsr2_autogen_reactive_pass.glsl:85-90`
    - `ffx_fsr1.h` (RCAS `:637-760`)

  Ported code keeps AMD's MIT notice in `upscalerShaders.ts`.
- **Godot 4** (MIT), `master` at `06540d062cb6`:
  - `servers/rendering/renderer_rd/effects/fsr2.cpp:836-878`: dispatch parameters; reactive given, T&C mask not
    implemented
  - `servers/rendering/renderer_viewport.cpp`: GL fallback to bilinear `:156-160`, jitter phases `:279-286`, mip bias
    `:294`
  - `scene/main/viewport.cpp`: `texture_mipmap_bias` property
- **Unreal Engine documentation** (read, not code):
  - [Temporal Super Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/temporal-super-resolution-in-unreal-engine)
  - [Dynamic Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/dynamic-resolution-in-unreal-engine)
  - [Screen Percentage with Temporal Upscale](https://dev.epicgames.com/documentation/en-us/unreal-engine/screen-percentage-with-temporal-upscale-in-unreal-engine)
- **Papers:**
  - Karis, "High Quality Temporal Supersampling", SIGGRAPH 2014
  - Akeley and Su, "Minimum Triangle Separation for Correct Z-Buffer Occlusion", Graphics Hardware 2006: FSR 2's depth
    separation
- **Babylon.js 9.32:**
  - `Rendering/objectRenderer.js:482-521`: the viewport from `camera.viewport`
  - `FrameGraph/frameGraphRenderContext.js:196-247`: full-screen passes reset the viewport unless asked not to
  - `Instrumentation/engineInstrumentation` (`gpuFrameTimeCounter`)
  - `Engines/thinWebGPUEngine.d.ts:53-69` (`enableGPUTimingMeasurements`)
- **This repository:**
  - `src/engine/render/babylon/temporalAA.ts`, `taaShaders.ts`, `taaJitter.ts`, `screenSpacePasses.ts`,
    `postChain.ts`, `frameGraph.ts`, `lowResTransparency.ts`, `cameraView.ts`
  - `src/engine/render/passPlan.ts`, `temporalHistory.ts`, `autoQuality.ts`, `qualityDetect.ts`, `RenderSurface.ts`
  - `src/engine/core/graphics.ts`
  - `tests/e2e/render-bench.spec.ts`

## Build plan

**Prerequisite:** M1 (ADR 0779) wave 2 is merged. The upscaler needs its split render pass and scene-colour copy.

**Wave 0: contracts** (committed by the coordinator or the lead before wave 1; each with its unit test):

| File | Contract |
|---|---|
| `src/engine/render/upscaling.ts` | `UpscaleMode`, `UPSCALE_MODES`, `upscaleRatio`, `internalSize`, `jitterPhaseCount`, `haltonOffset`, `mipBias` |
| `src/engine/render/dynamicResolution.ts` | `DynamicResolution` class signature (`step`, `scale`, `atFloor`, `reset`), options type |
| `src/engine/render/frameStats.ts` | `FrameStats` interface and the shared instance |
| `src/engine/render/babylon/viewportScale.ts` | `ViewportScale`, `bindViewportScale`, KSL `mycoViewUv` / `mycoPrevViewUv` |
| `src/engine/core/graphics.ts` | Tier fields `upscaling`, `dynamicResolution`, `dynamicResolutionMin`; `textureMipBias`; defaults and `RENDERING_KEYS` migration |
| `src/engine/render/renderQueue.ts` | `Surface.reactive` (default 0 in `OPAQUE_SURFACE`) |
| `src/engine/render/passPlan.ts` | `PassKind` `upscale` and `reactive`; `CameraPassPlan.upscale`; key rules (body filled in W2-A) |

**Wave 1** (parallel; renderer-neutral modules and standalone pieces):

| Task | Files (only these) | What |
|---|---|---|
| W1-A Upscaler shaders | `render/babylon/upscalerShaders.ts`, `render/babylon/upscalerShaders.test.ts` | KSL ports of prepare, accumulate and RCAS (1.3); tests run the JS output against values computed from FSR 2's formulas (Lanczos weights, RCAS lobe, depth-clip separation, lock test) |
| W1-B Controller and GPU timing | `render/dynamicResolution.ts` (body), `render/dynamicResolution.test.ts`, `render/babylon/gpuTiming.ts` | 2.3, every rule tested with fed timings: budget, hysteresis, panic, CPU-bound hold, floor |
| W1-C Mip bias | `render/babylon/mipBias.ts`, `render/babylon/mipBias.test.ts` | 1.5; the guard test on the compiled PBR shader, both languages |
| W1-D Frame stats | `render/frameStats.ts` (body), `render/Graphics.ts` (`frameStats`, `upscaling`), `render/babylon/BabylonRenderer.ts` (stats writes only), `render/babylon/drawCounter.ts`, `editor/ui/PlayStats.tsx` | 3.3; publishes stats before the upscaler lands, so the bench baseline of today's renderer exists |
| W1-E Night city content | `samples/nightcity/**` except `scripts/bench/**` | 3.1; a lead with Haiku leaves per generator module (buildings, props, lights, signs, crowds, materials) |
| W1-F Bench harness | `samples/nightcity/scripts/bench/**`, `tests/e2e/nightcity-bench.spec.ts`, `tools/nightcity-bench/run.mjs`, `tools/nightcity-bench/compare.mjs`, `tools/nightcity-bench/compare.test.mjs` | 3.2, 3.4; the coordinator records the pre-M2 software baseline after merge |

**Wave 2** (frame integration; `frameGraph.ts`, `screenSpacePasses.ts` and `passPlan.ts` have one writer, W2-A):

| Task | Files | What |
|---|---|---|
| W2-A Upscale task and frame (lead) | `render/babylon/upscaler.ts`, `render/babylon/reactiveMask.ts`, `render/babylon/screenSpacePasses.ts`, `render/babylon/frameGraph.ts`, `render/babylon/cameraView.ts`, `render/babylon/geometryPasses.ts`, `render/babylon/scenePasses.ts`, `render/babylon/postChain.ts`, `render/passPlan.ts` (body), `render/postEffects.ts`, their tests | 1.1–1.4, 1.6, 2.1; the internal and output sizes; passes `ViewportScale` into every `add*` call |
| W2-B Viewport-aware passes | `ambientOcclusionPass.ts`, `ambientOcclusionMaterial.ts`, `contactShadowPass.ts`, `contactShadowMaterial.ts`, `ssgiPasses.ts`, `ssgiShaders.ts`, `ssrShaders.ts`, `froxelPasses.ts`, `volumetricFog.ts`, `subsurfacePasses.ts`, `subsurfaceShaders.ts`, `lowResTransparency.ts`, `lowResDepth.ts` (all in `render/babylon/` except `lowResDepth.ts`) | 2.2: each `add*` takes `viewport: ViewportScale` in its options; sub-rectangle draws, clamped reads, previous-scale reprojection |
| W2-C Settings, materials and UI | `plugins/post-processing/runtime/index.ts` (`sharpening`), its inspector, `editor/ui/ProjectSettingsPanel.tsx`, `editor/projectSettingsModel.ts` (tier fields), `builtinMaterials.ts`, `graphMaterial.ts`, `shaderGraph/compile.ts` (biased sample node, `reactive`), `modelMaterials.ts`, `scriptMaterials.ts`, the material inspector | 1.4's `reactive` field on every material source; 1.7's settings and their UI (`renderScale` vs upscaling explained) |

**Wave 3:**

| Task | Files | What |
|---|---|---|
| W3-A Dynamic resolution on | `render/babylon/BabylonRenderer.ts` (controller loop), `render/autoQuality.ts` (`atFloor` rule), their tests | 2.3's feed and the auto-quality interplay |
| W3-B Retire TAA | delete `render/babylon/temporalAA.ts` and `taaShaders.ts`; edit the tests that import them | After Native AA's captures match or beat TAA's |
| W3-C Captures and gate (coordinator) | `tests/e2e/upscaling.spec.ts`, `bench/nightcity/baseline-software.json` | Per mode: output size, particle trail and sign ghosting compared by capture; the bench gate on the merged result; implementation status and the 0685 amendment |
