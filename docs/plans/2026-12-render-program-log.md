# Render program: build log

## Owner decisions

- 2026-12-16: "Build it all … rivals unreal … I trust you to make decisions." Success means a game like Cyberpunk 2077
  running at High.
- 2026-12-16: Fable may be used for highly complicated tasks or high thinking, "sparingly". Planned use: the M3 (GPU-driven geometry), M5 (many lights) and M6 (dynamic GI) designs only.
- 2026-12-16: Milestones stay on `claude/serene-archimedes-d4piom`; no merges to master. The owner measures on their laptop on 2026-12-17, so the benchmark and its run script should be ready by then.

## M1: render queues (ADR 0779)

- 2026-12-16:
  - ADR 0779 and the audit were committed.
  - Contracts committed: `render/renderQueue.ts`, with a test, and `render/babylon/queues.ts`.
  - Wave 1 launched with T1 (queue decisions and sorting) and T2 (the surface description).
  - The M2 design (ADR 0780: temporal upscaling, dynamic resolution, the night-city benchmark) runs alongside it.

## Designs (all accepted 2026-12-16; decisions D4–D12)

- 0780 upscaling and benchmark, 0781 clusters (Fable), 0782 virtual shadow maps, 0783 many lights (Fable),
  0784 GI (Fable), 0785 HDRP gaps, 0786 world scale.

## M2: benchmark (0780 §3)

- 2026-12-16:
  - Merged W1-E (the night-city sample: 616 buildings, 6,185 props, 536 lights, 300 signs, 250 walkers) and W1-D/F
    (`Graphics.frameStats`, the bench harness, `npm run bench:nightcity`).
  - The software baseline was recorded with Low, 480×270 and poses, in SwiftShader WebGL2. CPU p50 92.8 ms; frame p50
    573 ms; draws 1,324 p50 (max 2,410); triangles 348k p50. These numbers catch regressions only.
  - First look at High: [2026-12-nightcity-first-look.png](2026-12-nightcity-first-look.png). The street reads well
    (wet SSR street, neon, rain, fog). **To tune:** the storefront lit panels are blown out to flat pale green and
    white, so their emission should be lowered (generator constant).
  - Open follow-up: GPU timing runs only while stats are read (given to the M2 wave 1 lead).

## Lessons

- WebGL2 broke twice where WGSL tests passed (ground rule 12): a KSL local named `half`, and a mip-bias replacement
  that left a lone `;`. Both now have guards.

## 2026-12-16: G0 spike kit merged

- `spikes/g0/` (11 WebGPU micro-benchmarks for the wave-0 spikes of 0781–0785, seeded synthetic scenes) and
  `tools/g0-spikes/run.mjs`. Thresholds per spike come from the ADR budgets plus D10's 8 ms gate (`spikes/g0/README.md`).
- Verified in the container on SwiftShader WebGPU only (format check; the numbers mean nothing about a GPU). 25 unit
  tests for the pure helpers pass. 17 spikes need the engine and are listed in every report as "needs integration".
- The kit typechecks with its own `tsconfig.json` and `@webgpu/types` (`npm install --prefix spikes/g0`), so it's not
  in `npm run typecheck`.
- Night city: storefront emission went from 2.4 to 0.9; shops clipped to white. Follow-up: interior textures, so shops
  read as rooms.

## 2026-12-16: M1 wave 2, M2 wave 1, M3 wave 1 merged

- **M1 wave 2:** the pass order (see ADR 0779's "As built"). The merge with M2's pass plan conflicted. Resolved by
  keeping both: the `planCameraPasses` arguments run `…, decals, transmissive, upscale`.
- **M2 wave 1:** the FSR 2.2 port, the controller, GPU timing on demand, mip bias (D13, D14).
- **M3 wave 1:** contracts, then T1–T7 in parallel (6 agents).
  - S1's first number: a 1M-triangle mesh builds in 10.8 s in Node with attributes (6.8 s without). That gives 16,330
    clusters, 1,005 groups, 14 levels, 0 stuck.
  - The GPU cluster record is 64 B, not about 48 (≈128 MB of records at 2M clusters).
  - The kernels pass naga validation (done outside the repo) but have not run on a GPU.
- **Lessons:**
  - Six agents plus the coordinator ran the 15 GB container out of memory. `tsc` was OOM-killed several times; it
    needs `NODE_OPTIONS=--max-old-space-size=6144` under load.
  - The shared `node_modules/.vitest-cache` gives ENOTEMPTY at Vitest startup when runs overlap; rerun.
  - Under load (load average 16), `bloomShaders`, `wakeFieldKernels` and `waterGrid` time out. All three pass alone.
  - Cap: at most 4 agents at once.

## 2026-12-16: M7 wave 1, neutral modules (T1, T5, T6, T7, T9) merged

- Planar maths, lens flare asset and layout, Panini (HDRP crop, Sharpless form), film grain, DBuffer pack: 123 tests.
- **Requirement for W2-A (the decal draw):** `db1` is written premultiplied, `rgb = Σ (n·0.5+0.5)·α`, so it composes
  with the zero clear and `ONE, ONE_MINUS_SRC_ALPHA`. See `decalPacking.ts`.
- KSL contracts changed: there is no `KU4`, so the DBuffer pack and unpack work per word; Panini's Catmull-Rom reads
  `mycoPaniniInput`. `obliqueProjection` assumes standard depth (not reversed).
- `myco.lensflare@1` has no row in `core/formatHeader.ts`, so its format is strict. That's intended for now.

## 2026-12-16: M2 wave 2 (W2-A, W2-B) and M7 wave 1 lights merged

- **W2-B:** SSGI, subsurface, contact shadows, half-res, fog apply and AO are viewport-aware. Babylon's SSAO2 is
  patched per task through `EffectWrapper.RegisterShaderCodeProcessing`, with a guard that throws when Babylon's text
  changes. SSR isn't viewport-aware yet, so dynamic resolution stays off with SSR.
- **W2-A:** the upscaler replaces TAA on TAA cameras, through a reactive mask, then prepare, accumulate and RCAS.
  Internal targets are allocated at maxScale and the per-camera scale moves without a rebuild.
- **Follow-ups for W3-A:**
  - restore `Graphics.upscaling` at boot (`boot/projectBoot.ts`) and export `UpscaleMode`;
  - set `BabylonFrame.textureMipBias` from the project;
  - motion blur from the output-size guide (the guide velocity's alpha holds temporal luma: fix in `upscalerShaders.ts`);
  - the reactive mask's G channel from per-material `reactive` (after W2-C);
  - SSR viewport-aware.
- **M7 T4 / spike S3:** Babylon's `LTC2` table holds the clipped-sphere form factor in `.w` but Babylon never reads it.
  We compute it in closed form (Snyder) instead.
- **Recurring load failure:** `waterGrid.test.ts` timed out at two merge checks (passes alone). Work item: give it a
  longer timeout or a lighter case.


## 2026-12-16: M2 W2-C, M3 T8 and T10–T12 merged; two WebGL2 regressions fixed

- **W2-C** (reactive per material, biased graph samples, sharpening 0.25, `Graphics.upscaling` restored at boot,
  Project panel rows, `UpscaleMode`). `Graphics.upscaling` was on both W2-A and W2-C; W2-C's accessor kept.
- **M3 T8** (the Babylon patch for pulled vertex inputs, `clusterVertexPull.ts`) and **T10–T12** (bake v7 and
  `.mycoclusters`, the import panel switch, counters).
- **Regressions found by the post-merge e2e run** (12 regular and 3 slow specs failed after W2-A):
  - `viewportScale.ts` declared a KSL local `half`, reserved in GLSL: every viewport-patched WebGL2 effect (SSAO2…)
    failed, the frame graph never built. Renamed; KSL now refuses GLSL-reserved names. The guard caught a second one
    at once (`clusterSnorm16(half)` from T8).
  - The mip-bias plugin's regex replacement left each read's `;` on a line of its own; WebGL2 drops it, so every
    biased PBR shader failed (`'albedoOpacityOut' : syntax error`). The match now takes the statement's end.
  - `eyeGraph.test` followed W2-C's `mycoGraphSample`.
- **Checks:** typecheck; unit tests 7,590 engine + 8,014 plugins/editor/tools pass, except `techdemoLightmaps` (fails
  before the program). e2e: chromium postprocessing, graphics, particles, lines-and-decals, physical, lighting,
  shadergraph, shadersubgraph, playstats, lod, occlusion pass (5 skipped, WebGPU-only).
- **Next wave (running):** M2 W3-A (dynamic resolution on, mip bias, motion blur guide, reactive G, SSR viewport,
  terrain bias), M3 T9 (bins as draws), M1 wave 3 (fog twice, LOD fade and graph clip in shadows, water shadows), M7
  T10–T13 (tier fields, components, `receiveDecals`, back-then-front).

## 2026-12-16: M7 T10–T13 merged

- Tier fields parsed, validated and edited in the tier cards; `PlanarReflectionProbe` and `LensFlare` (public per
  0785's [API] marks); `Light` `areaShape`, `cookie`, `cookieSize`, `cookieOffset`; `PostProcessing` Panini, film grain
  and SSLF fields; `MeshRenderer.receiveDecals`; `backThenFront` on every material source, stamped as Babylon's
  `separateCullingPass`. Nothing renders them yet.
- Coordinator check: T13's tests fail 11/15 on the old source; typecheck and 1,055 affected tests pass.
- **Follow-ups (for the M7 wave 2 brief):**
  - register the `lensflare` asset kind in `core/registry.ts` (asset picker);
  - point-light cookies want cube textures; the `cookie` field takes `texture` and `rendertexture` only;
  - the ADR's guard that a replayed draw issues both halves of a back-then-front draw (`drawStamps.ts`,
    `replayedDraws.ts`);
  - `LensFlare`'s occlusion is flat fields (`occlusion`, `occlusionRadius`, `occlusionSamples`, `occlusionOffset`)
    where the ADR groups them; kept for a simpler inspector.
- Lesson: `vitest related` over a broad change can pass 10 minutes; briefs name explicit test lists.

## 2026-12-16: M7 T14, M1 wave 3 and M3 T9 merged

- **M7 T14:** disc and tube emitters in the lightmap baker (uniform area sampling, PBRT), wasm 114,623 → 116,364 B
  (gate 131 KB). Bake and real-time agree per shape (test against `ltcIntegrate`).
  - It found that lumen area lights divided by width × height whatever the shape. Fixed by the coordinator:
    `lightIntensityScale` takes the shape; the pure area formula moved to `render/lights/areaShapeArea.ts` so
    `exposure.ts` stays free of the shader module.
  - Known, for M7 wave 2: the real-time tube is ~4% dim under a thin tube and up to ~15% at grazing angles for a wide one
    (the ADR's thin-cylinder approximation); the bake is exact. Tube bakes are noisier (half the uniform samples face
    away); sampling the visible half would fix it.
- **M1 wave 3:** fog once (the sky fogged itself over the volumetric grid's range: its fog now starts at the grid's
  end); graph clip and hair in shadow maps; water casts no shadow (decision, tested). Coordinator check: the graph tests
  fail 5/22 on the old file.
  - Tickets: LOD fade in shadow maps (given to M3 T14, which owns `meshes.ts` and `shadowPasses.ts`); with volumetric
    fog on, cameras without a grid (probe captures) get no height fog.
- **M3 T9:** cluster bins drawn in the game view on WebGPU, one-phase occlusion. Not run on a GPU. It monkey-wraps the
  engine buffer manager's `releaseBuffer` to keep Babylon from destroying the GPU-written argument buffers when a draw
  context is disposed (logged as a Babylon-internals dependency, with a test).
  - Follow-ups given to T13: follow the `occlusionBuffer` tier, share GpuCulling's pyramid, a lazy `ClusterScene`
    (~20 MB per WebGPU renderer, thumbnails included), pixel error at internal resolution.
- **Process:** three agents broke the no-heredoc rule (no harm found). The rule is restated in bold in every brief.
- **Running:** M2 W3-A, M3 T13 (two-phase), M3 T14 (shadows and LOD fade). M7 wave 2 starts when W3-A frees
  `frameGraph.ts` (W2-F lands its plan first).

## 2026-12-16: M2 W3-A merged

- Dynamic resolution on (`DynamicResolutionFeed` in `BabylonRenderer`: GPU time, or frame time without GPU timing,
  with a vsync hold and a probe-and-back-off; bounds the tier's `dynamicResolutionMin` and the mode's scale). Auto
  quality steps the tier down only at the controller's floor. `graphics.textureMipBias` reaches the frame. Motion blur
  reads an output-size velocity guide from a fourth upscaler pass (lock status RG16F). SSR draws in the internal
  viewport (`ssrViewport.ts`, guarded patch), so dynamic resolution stays on with SSR. Terrain gradients follow the bias.
- Checks: typecheck; 135 tests in the touched areas.
- **Not done:** the reactive mask's G (composition) — given to M7 W2-F, which owns `scenePasses.ts`.
- **Gap:** no renderer-level test fails if `BabylonRenderer` stops passing `textureMipBias` (e2e only).
- Decisions D22, D23.

## 2026-12-16: M3 T13 and M2 W3-C merged

- **M3 T13:** two-phase cluster occlusion (Karis/Stubbe/Wihlidal 2021; Bevy's design): early against last frame's
  pyramid with late queues for what it hides, a late pass after the geometry pass against the rebuilt pyramid, then a
  merge for the render pass. T9's follow-ups: occlusion follows `occlusionBuffer`; one pyramid shared with GpuCulling;
  the `ClusterScene` is created at the first qualifying renderer (now ≈38 MB with six work queues per view); LOD error
  at the internal render height. Contract change accepted: `encodeLate(encoder, view, pyramid)` and `encodeMerge`.
  Kernels naga-validated, not run on a GPU. Checks: typecheck, 256 tests; 16 new tests fail on the old source.
  - **Bug found (pre-existing, now a task):** the depth pyramid reads the whole depth texture, but under dynamic
    resolution only the internal sub-rectangle holds this frame's depth.
- **M2 W3-C:** D23 built (auto quality steps the tier on a CPU-only miss; `FrameMonitor` is now allocation-free);
  `tests/e2e/upscaling.spec.ts`; the bench comparer gates each upscaling mode (internal size against the baseline and
  the mode's ratio). 7 new unit tests and 9 comparer tests fail on the old code.
  - Its question about turning dynamic resolution off for the bench: the night city's name-only tiers already loaded
    with it off, but also with every M7 field off. The coordinator made its tiers explicit (D24).
  - Known gap: editor Play keeps the editor's quality, so the saved upscaling choice is tested only in an exported game.

## 2026-12-16: M7 W2-F and M3 T14 merged

- **M7 W2-F (frame integration):** eight inert pass slots driven by `FeatureRequest`; features plug in through
  `framePasses.ts` providers (`planar`, `dbuffer`, `post`); per-draw geometry flags in the normal target's alpha
  (`geometryFlags.ts`); the DBuffer resolve patches handles for later readers; PBR injection points `surfaceNormal`,
  `areaLighting`, `geometryNormalAlpha`, `linearVelocityBlue` (WGSL and GLSL). With no provider, plans, keys and graphs
  are unchanged. 29 new tests fail on the old source; 329 pass after the merge.
  - **ADR 0780 §1.4's G channel** is written from `Surface.reactive` through the geometry pass's linear-velocity blue
    instead of the ADR's depth-equal pass (D25). Transparent surfaces' `reactive` isn't applied yet.
- **M3 T14:**
  - M1's last ticket, LOD fade in shadow maps, is done: casters draw both fade levels with the main pass's dither in a
    `mycoShadowMap` variant; fading casters count as movers in kept cascades. Godot has no dither in shadows (it
    switches at a threshold); this follows Unreal's documented behaviour.
  - Cluster shadow views per cascade and a merged depth-only draw (`clusters/depthDraw.ts`, `clusterShadows.ts`), wired
    into `shadowPasses.ts` and `meshes.ts`, **not yet attached**: `clusterDraws.ts` must create `ClusterShadows`, give
    instances shadow bins and a `setCasts` (task queued after the pyramid fix, which also edits that file).
  - Follow-up: in-view cluster instances would then cast twice into cascades (clusters and classic) until the expander
    and `shadowCulling.ts` leave them out. Cluster casters always count as still.
  - Merge conflict in `clusterDraws.test.ts` (both sides added tests); T14's test awaited T13's now-async `settle`.
- **e2e after T13 and W3-C:** 11 passed; `graphics` (a tier preview read Low's scale) and `lod` (Play didn't start)
  failed at load 8.5; rerun with W2-F and T14 merged. Slow: upscaling (2) and the night-city bench pass.
- **Running:** the depth pyramid under dynamic resolution; M7 W2-A (DBuffer decals), W2-B (cookies, area shapes),
  W2-C (planar reflections).

## 2026-12-16: depth pyramid under dynamic resolution fixed

- Both pyramids (instance culling and clusters) reduce only the rectangle the camera drew into this frame
  (`PyramidSource`, `drawnRect` from the viewport recorded while the camera draws); level sizes never change, so a
  scale change rebuilds nothing. 4 new tests fail on the old source; 63 pass after the merge.
- e2e with W2-F and T14 merged: 26 passed, 4 skipped (WebGPU-only). The earlier `graphics` and `lod` failures were
  load (they pass now).
- **Running:** M7 W2-A, W2-B, W2-C; M3 cluster shadows attached (with no double casting into cascades).

## 2026-12-17: M3 cluster shadows attached

- `ClusterDraws` attaches `ClusterShadows` with its lazy scene; each surface gets a still and a moving shadow bin at
  acquire (blended none; a UV2 cutout or full bins make the instance cast classic, all or nothing); `setCasts`
  replaces the outside helper; cascades that draw clusters leave those instances out of their classic caster lists
  (point, spot and non-cascaded maps keep classic); cluster movers reach kept cascades through `CascadeCache.moreMovers`.
- 8 new tests fail on the old source; 151 pass after the merge; typecheck clean. Not run on a GPU.
- Decision D27 (moving bins up front). Open for the GPU check: a possible one-frame gap or double shadow when cluster
  casting starts or stops; a cutout whose texture is loading casts neither way until it loads.
- Lesson: `npm run typecheck` was OOM-killed at 6 GB while four agents ran; `npx tsc` per config passes.


## 2026-12-17: M7 W2-A, W2-B and W2-C merged

- **W2-B, cookies and disc/tube lights:**
  - `render/lights/cookieTexels.ts` builds each cookie's slot and mips.
  - `babylon/cookieAtlas.ts` is one sRGB atlas with mips, sized by the tier's `cookieAtlas`; it evicts the least
    recently used cookie.
  - `babylon/cookieLights.ts` applies cookies forward at `lightShadow`, with an explicit mip level. The tier's
    `cookieLights` caps them: directional first, then nearest. Cookie lights stay out of the cluster.
  - `babylon/areaLightShapes.ts` shades disc and tube at `areaLighting`, picked by `vLightData.w`.
  - Fog lights carry their cookie rows; the froxel read is T22.
  - **Coordinator fix:** W2-F's `areaLighting` pattern matched only `vLightData{X}`, Babylon's spelling without
    uniform buffers. Every real device spells it `light{X}.vLightData`, so disc and tube lights would never have
    drawn. The pattern now takes both spellings, and the two uniform-buffer tests run as ordinary tests.
  - Spot-check: the fog test fails on the old `fog.ts`.
- **W2-A, DBuffer decals:**
  - `babylon/decalBuffer.ts`: the DBuffer provider, the decal draw in the geometry configuration, an MRT resolve and
    a packed `rgba32uint`.
  - `babylon/decalSurface.ts`: PBR materials read albedo, normal, metal and roughness, and AO.
  - Projector channels, maps and normal blend; `MeshRenderer.receiveDecals` sets the mesh's decal bit. A renderer
    that refuses decals doesn't instance and draws classic, not in clusters.
  - Spot-check: `receiveDecals` fails on the old `meshes.ts`.
- **W2-C, planar reflections:**
  - `babylon/planarReflections.ts` fills the `planar` slot: up to the tier's count of ranked probes render as
    mirrored oblique views (`obliqueProjectionFor`, both depth conventions) into a per-camera atlas with mips.
  - Receivers are a global plugin (`babylon/planarReceiver.ts`) running KSL `render/planarSample.ts`.
  - Water is left out of the views.
- **Checks:** typecheck clean; 65 + 164 + 263 tests across the merges. e2e after W2-B (Chromium): lighting, graphics,
  lod, occlusion 13 passed; rendering-features (slow) passed. (A first run also launched WebKit, which isn't
  installed here; always pass `--project`.)
- **Follow-ups:**
  - `viewValues.ts`: list `mycoCookies` and `mycoCookieAtlas`.
  - Name a `pbrInjection.ts` point after the reflectivity AO, in place of W2-A's `NdotVUnclamped` regex.
  - `DrawKey.receiveDecals`, so renderers that refuse decals can instance together.
  - Transmittance-only fog for additive decals.
  - The graph `decal` target and its Emission output.
  - `Decals.project` options.
  - Planar: a Gaussian mip blur (box mips now), the receiver-share term, a planar visibility view, the skybox at the
    mirrored eye, and SSR deferring to planar (reads `GEOMETRY_FLAG_PLANAR_RECEIVER`).
  - The water graph target waits on ADR 0664 (Proposed).
  - Render-texture cookies and area-light cookies are not built.
- **Lesson:** a NullEngine has no uniform buffers, so an injection pattern tested only there can miss the spelling
  real devices use. Shader tests force `supportsUniformBuffers` on (in the W2-E brief).
- **Running:** M7 W2-D (post), W2-E (diffusion profiles); M3 T15 (id pass and debug views).

## 2026-12-17: M3 T15 and T17, M7 W2-D merged; the owner's first GPU results

- **Owner's first GPU results** (AMD 8060S; files in `bench/`): decisions D33–D40.
  - The spike kit fits the High budget.
  - The bench is CPU-bound: 60 ms main thread against 24 ms GPU at Ultra 1440p native.
  - A CPU profiling task is running.
- **M3 T15, cluster id pass and editor views:**
  - `render/clusters/idPass.ts`: an r32uint target holding `slot << 7 | triangle`, with its own depth, drawn on
    demand only (8 B/px while a view is on).
  - A KSL resolve colours each cluster, each triangle, or each LOD level on a ramp.
  - `readId` exposes one pixel's id, for wave 5's picking.
  - The level lives in `CLUSTER.PACKED` bits 24–30.
  - Three draw modes, disabled with a reason on WebGL2.
  - Coordinator line in `meshes.ts`: the scene camera gets a cluster view while a cluster draw mode is on.
  - Naga-validated; not run on a GPU.
- **M3 T17, the cluster station:**
  - `scenes/station.scene.json`, with On/Off twins (801 instances, about 400k source triangles each).
  - `run.mjs --station clusters` prints PASS or FAIL; `compare.mjs` gates frame time, on not slower than off, and
    triangles within 1.5×.
  - The main scene is byte-identical to before.
  - **Open, needing public API (proposal):** a clusters switch (T21), cluster counters and per-pass GPU time on
    `FrameStats`. Until then the gates skip with a printed reason.
- **M7 W2-D, post effects:**
  - Panini (Catmull-Rom).
  - Lens flares: `postFeatures.ts`; GPU occlusion before the upscaler; one instanced draw plus one per image texture.
  - SSLF from bloom mip 1, composited inside the finish pass.
  - Grain in the finish pass, at 7 hashes a pixel instead of 12.
  - The `lensflare` asset kind.
  - Conflict in `BabylonRenderer.ts` with W2-C's planar feature: both kept.
- **Lesson:** a WGSL reserved word (`from`) passed every GLSL check. KSL now refuses WGSL's reserved words as well
  (ground rule 12); no existing KSL name used one.
- **Checks:** typecheck clean; 223 + 167 + 32 + 208 tests.
- **Running:** W2-E (diffusion profiles), the CPU profiling task. Next: M4 wave 1.

## 2026-12-17: M7 W2-E merged; M4, M5, M6 wave 1 started

- **W2-E, diffusion profiles:**
  - A 16-row profile table; past 16 profiles the nearest one is used, with a warning.
  - Golubev's adaptive sample count: none under 1 px, the tier's count as the ceiling.
  - The border colour; the post and pre/post texturing modes; the mask in the diffuse target's alpha.
  - The profile's ior sets F0.
  - `skin.diffusionProfile` (empty keeps the inline values); the sclera takes a profile.
  - A new `subsurface` shader and graph target, with scatter and transmission modes.
  - Skin, Foliage and Wax built-in profiles; the inspector's "Save as profile".
  - Spot-check: 4 of `subsurfaceGraph`'s 6 tests fail on the old `compile.ts`. 303 tests pass after the merge.
- **Follow-ups:**
  - Thick transmission from shadow-map thickness: it needs the `lightShadow` point (VSM, M4) and depth-readable maps
    on WebGL2.
  - Register the `diffusion` asset kind (W2-G).
  - `subsurfaceSampleCount` is a JS export only tests call: move it under the KSL mirror (no test-only exports).
- **Started:** M4 wave 1 (VSM core), M5 wave 1 (many lights core) and M6 wave 1 (mesh SDFs and GI foundations),
  each lead briefed with the spike numbers (D34–D37) as requirements. `core/graphics.ts` and `passPlan.ts` have three
  writers adding separate fields; the coordinator merges them.

## 2026-12-17: M5 wave 1 merged (many lights, renderer-neutral core)

- **Contracts:** the layout with generated WGSL, the `ManyLights` port, and visibility stubs that answer unknown.
- **T1–T12:**
  - the light table (96 B rows, only the changed span uploaded);
  - the light grid: coarse pass, near-first depth slabs with depth skip, a per-cell cap plus an index pool, and
    visible lists;
  - the depth chain, a 6-level buffer;
  - sampling maths (reservoirs, the 20% clamp) and light evaluation, both in KSL and tested against Babylon's formulas;
  - void-and-cluster blue noise (a generator and its data);
  - the tier field, its migration and inspector;
  - rules, counters, the IES atlas, `Light.shadowMethod`.
- **Checks:** naga accepts every kernel. 22 of 22 rule mutations are caught; reverting `graphics.ts`, `passPlan.ts`
  or `components.ts` fails their tests. 439 tests pass after the merge; typecheck clean.
- **Budget corrections (8060S, 1707×960):**
  - grid, sampling and lists: 0.43–0.55 ms;
  - depth chain: 0.06 ms (budget 0.15);
  - medium traces: 0.33 ms (budget 0.8);
  - field rays: 1.4 ms at 192³ (budget 1.2).
  - Memory at 960p: chain 17.7 MB, pool 5 MB, lists about 3.5 MB.
- **For wave 2:**
  - Check the depth chain's sky convention against the engine's depth direction: it treats depth ≤ 0 as sky, which
    holds only under reversed depth.
  - Lists read last frame's samples without reprojection.
  - T17 writes the grid params and keys `pipelineTierKey` on `manyLights`.
  - `wgslStruct` should move from `clusters/layout` to a shared kernels module.

## 2026-12-17: M4 wave 1 merged (virtual shadow maps, renderer-neutral core)

- **Contracts:** `vsm/layout.ts`, `index.ts`, `pageMath.ts` and `virtualShadowRules.ts`, plus the tier field
  `virtualShadows` (Low off, Medium to Ultra on; tiers stored before it read off).
  - Renames: `PAIR.POOL` (WGSL reserves `target`), `LISTS.CULL`, one `items` buffer, and a separate `dispatch` buffer
    for indirect arguments.
- **Rules:** every kernel decision is KSL in `vsm/rules.ts`, compiled into 19 kernels (naga-validated); the tests run
  the same text as JS.
  - Page management: 13 kernels (LRU reclaim, free stack, render cut at `pagesPerFrame`).
  - Marking: stride 2, per D34.
  - Caster table and invalidation; pair culling and binning; counters.
  - 6 indirect dispatches per view, and no allocation on steady frames.
- **Proofs:** 28 of 28 rule mutations caught; reverting the migration fails its tests.
- **Merge:** conflicts with M5 in the tier field, its migration, `OTHER_KEYS`, `TierValueKey`, the tier inspector and
  their tests; both sides kept. 482 tests pass; typecheck clean.
- **Memory:**
  - The static pool is 16, 64 and 128 MB on Medium, High and Ultra.
  - The page table is 18.6 MB.
  - Caster rows are 112 B each.
- **For wave 2:**
  - Reading Babylon's vertex and index `GPUBuffer`s per bin (`underlyingResource`) is unverified: G0's S1 and the
    Babylon half of S2/S3 never ran. Check it first.
  - Marking expects linear view depth.
  - Point faces are in Babylon's order.
  - `pipelineTierKey` needs `virtualShadows`.
  - The night city's tiers lack the field (D24), so they read as off.
- **Open for the owner** (deviations from the ADR, logged as D46):
  - `floor` for the sun level;
  - coarse pages `shadowDistance/3.5`;
  - `pagesPerFrame` per view;
  - a dirty-box overflow invalidates every map;
  - the band rule leaves levels 11 and up unredrawn on light turns.
- **Started:** M3 wave 4 (streaming, range fetches, vertex compression, tier settings and the public clusters switch).

### M6 wave 1: mesh distance fields and GI foundations (ADR 0784)

- **Landed:** the mesh distance-field builder (Rust in `native/meshsdf/`, compiled to wasm; `npm run build:meshsdf`),
  the `.sdf` companion file and baked model format v8, the GI tier fields `globalIllumination` and `tracedReflections`
  (`GI_BEFORE` migration), `passPlan` `gi`, and the GI rules' renderer-neutral modules.
- **Lightbake wasm** rebuilt after the shared `bvh.rs` change: 116,364 B of the 131 KB gate.
- **Merge:** conflicts with M4 and M5 in the tier fields, migrations, `OTHER_KEYS`, `TierValueKey`, the tier
  inspector and `passPlan`; resolved key by key. 354 tests in 28 files pass; typecheck clean.
- **Gated (D47):** builds at import are off until wave 3 reads the fields.
- **Budget corrections for the ADR:** a camera cut costs about 1.8 ms spread over ~2 frames; the High field is about
  32 MB at 192³; builds take 4–8 s per 100k-triangle mesh at 64³ (a threaded or native build is a follow-up).
- **Follow-ups:** the export ships a redundant `.sdf` beside baked v8; faster builds.

### M7 W2-G: editor tools (ADR 0785)

- **Landed:** the planar probe gizmo, the `diffusion` asset kind, the lens-flare and diffusion-profile asset editors
  (with stories), and Create-menu entries for both assets and the probe.
- **Checks:** 18 files, 179 tests (its tests, the guards and the editor tests); typecheck and `check:filenames`
  clean. e2e and stories run after merge (below).

### Lesson

- **Never `git stash` during an uncommitted merge:** it drops `MERGE_HEAD`, and the commit becomes a plain commit.
  It happened twice. Check fails-before in a scratch worktree instead. Recovery: `git rev-parse <branch> >
  .git/MERGE_HEAD`, then commit.

- **Started:** M5 wave 2 (many-lights passes, screen traces) and M6 wave 2 (the global field, traces, debug views),
  in parallel with the CPU profiling agent and M3 wave 4. Both add a task to `frameGraph.ts`; the coordinator merges.
- **e2e after W2-G and M6 wave 1** (chromium: assetbrowser, assets, hierarchy-create, inspector-fields, lod, projectsettings, graphics, shaderassets): 42 passed. Stories for the two new inspectors: 4 passed.

## 2026-12-17: M3 wave 4 merged (cluster streaming and memory, ADR 0781 §6)

- **T18 residency:** the cluster pass marks DRAWN and WANTED groups after its counters (read back 2–3 frames late,
  `GRACE = 4`); `render/clusters/streaming.ts` loads top-down, pins roots, evicts least-recently-drawn and finest first
  within the tier's budget; a page with no room is dropped and the coarser cluster keeps drawing (no holes).
  - The cluster pass was at WebGPU's 8 storage buffers, so `counters` became raw `array<atomic<u32>>` read through
    `counterWord`; the marks live after them. Any future cluster kernel uses `counterWord`.
- **T19 range fetches:** `models/clusters/pageSource.ts` (HTTP Range, Blob, memory); `serve.mjs` already answered
  ranges with 206, now under test.
- **T20 `.mycoclusters` v2:** positions on a 21-bit per-mesh grid (crack-free), UVs 16-bit per cluster: 20 B a vertex
  with normals, tangents and UVs against 32; a test grid's file is 0.685 of v1. v1 still read. `CLUSTER.COLOR` became
  `CLUSTER.GROUP`; `CLUSTER_BUILDER_VERSION` 2.
- **T21:** tier fields `clusterPixelError` (2/1.5/1/1) and `clusterMemory` (256/256/512/1024 MB, `CLUSTERS_BEFORE`
  1 px and 256 MB); the switch is internal `Graphics._clusters` until a public form is accepted.
- **Merge:** tier-field conflicts with M6 resolved key by key. 409 tests in 32 files; both typechecks clean.
  Fails-before spot-check: the old `clusterDraws.ts` fails 7 of its tests.
- **Open:** loaders don't yet open `.mycoclusters` by range (`openClusterFile` → `addMesh(mesh, source)`), so streaming
  works by budget from memory; the public `Graphics.clusters` (proposal below); page fetches allocate a promise each.
- **Agent hygiene:** it edited with heredoc and `sed` scripts against rule 3; committed content unaffected.
- **Started:** M4 wave 2 (VSM raster, task, casters, projection, forward lookups); `lighting.ts` lines wait for M5's merge.
- **e2e after M3 wave 4:** chromium (projectsettings, graphics, lod, playstats) 17 passed; chromium-slow (nightcity-bench, export) 13 passed.

## 2026-12-16: M5 wave 2, M6 wave 2, M4 wave 2 and the CPU fix merged

- **M5 wave 2 (0783 T13–T19):** sampling with reprojected visible lists, hierarchical screen traces (12/16/24), stride-2
  shade, temporal and spatial filters, the task, the light feed and the receivers. Container lights compile out of PBR
  through the new `lightSkip` point (no G0 fallback); the pass's textures enter at `lightTotals`. Fixed wave 1's grid
  row direction and the depth chain's sky. `pipelineTierKey` keys on many lights on/off. 415 + 639 tests.
- **M6 wave 2 (0784 T16–T21):** the global field (4 r8unorm clipmaps by storage writes: High 192³ 32.3 MB, Ultra 256³
  76.5 MB; a cut fills in 2 frames; steady frames record nothing), the trace library (tested against an exact march),
  the feed (stored fields only, D47), the task, the `fieldDistance`/`fieldMeshes`/`fieldUpdate` views and the Stats
  row. 994 tests on M5 + M6.
- **M4 wave 2 (0782 T11–T15):** G0 answered: raw pipelines read Babylon's vertex and index buffers (0 of 65,536 texels
  wrong on SwiftShader). Raster with bundles over GPU-written arguments, projection with min/max blocks and hard PCF,
  receivers at `lightShadow` (WGSL), the caster feed, the task; the coordinator wired the sun's request in
  `lighting.ts`. The guard `renderQueueDecisions` caught the caster feed deciding cutout by `needAlphaTesting`; it now
  asks the queue. 959 tests.
- **CPU fix:** two per-frame dirty-marking loops removed (material overrides re-set alpha/blend each frame; queue lists
  pushed into Babylon's observed `renderList`), plus a `mipBias` bug that wrote "undefined" into bump-mapped PBR
  shaders. Container profile at Ultra: JS 720 → 415 ms a frame. `--cpu-profile` added to the bench.
- **e2e on the merged result** (chromium: graphics, lighting, postprocessing, playstats, probes, upscaling,
  projectsettings, scene-tools; slow: nightcity-bench): all pass.
- **Owner rule:** no timing benches in the container (ground rules); the laptop is the check.
- **Open:** M5's extra-lobe materials (clear coat, sheen…) and ineligible cameras show shadow-casting point and spot
  lights unshadowed while the pass runs (ADR's "ratio for extra lobes" not built); outputs are rgba16float (~95 B/px);
  TAA jitter ignored. M6: terrain doesn't call `setTerrain`; ray counters stay 0; `visibility.ts` needs a `texture3d`
  kind for `fieldVisibilitySource`. M4: a stale composite index in `vsm/manage.ts` (guarded downstream); the y
  convention and Babylon internals are unchecked on a GPU; the night city's tiers don't set `manyLights` or
  `virtualShadows`. CPU: warm-up during measured frames, `prepareViews` allocates ~0.9 MB a frame.

## 2026-12-16: owner's run after the CPU fix (AMD 8060S, WebGPU, High, 2560×1440)

| Mode | CPU p50/p95 | GPU p50 | Frame p50/p95 | Draws p50 |
|---|---|---|---|---|
| native | 36.1 / 63.6 ms | 17.3 ms | 44.1 / 73.3 ms | 820 |
| quality (1706×960) | 35.3 / 51.1 ms | 8.4 ms | 43.3 / 60.4 ms | 830 |

- Still CPU-bound: upscaling halves GPU time and leaves the frame unchanged. About 43 µs of main-thread time per draw.
- Not a clean before/after: the first run was Ultra (CPU 60.2 ms), this one High. The CPU profile wasn't uploaded yet.
- File: `bench/nightcity/runs/2026-12-16-amd-8060s-high-1440p-native-quality-cpufix.json`.

### Same tier, before and after the CPU fix (Ultra, 2560×1440, WebGPU, AMD 8060S)

| | CPU p50 | GPU p50 | Frame p50 / p95 |
|---|---|---|---|
| before (first run) | 60.2 ms | 24.2 ms | 67.5 ms |
| after, native | 44.8 ms (−26%) | 26.3 ms | 54.1 / 76.7 ms |
| after, quality (960p) | 36.5 ms | 11.9 ms | 45.0 / 63.1 ms |

- Still CPU-bound. The laptop profile (`bench/nightcity/runs/2026-12-16-amd-8060s-ultra-cpuprofile-summary.txt`):
  49 ms of JS a frame under the profiler, 5.2 MB allocated a frame. `meshes.ts` is 16% of JS (`unchanged`,
  `sameChoice`, `sync`, `prepareViews`) and the top allocator; then Babylon's uniform buffers (13 s), visibility input
  (7 s), per-frame readiness checks, shadow-map draws (22 s total) and main-pass draws (47 s total). Sent to CPU pass 2.

## 2026-12-16: CPU pass 2 merged

- Mesh feature steady frames allocate nothing (60-renderer test: 20 KB a frame → 0; `viewChoices.ts` replaces
  `sameChoice`, `refill.ts` fills lists in place; material library, probe copies and script materials stamp entries
  instead of rebuilding maps). Warm-up's blend copy no longer marks every submesh. The DBuffer task keeps the frame's
  shadow maps instead of toggling every shadowed light (each toggle rebuilt defines). 798 tests.
- **V8 lessons:** code run once a frame stays in early tiers for thousands of frames, where `for…of` over a Map/Set
  allocates an iterator and a closure-holding function allocates a context per call: use `forEach` with a callback made
  once. `Map.clear()` allocates; `length = 0` then push discards storage.
- **Not found:** the night city's ~270 light-define recomputes a frame (needs the frame graph, which NullEngine can't
  run). Open: cross-sync look caching, cached shadow-generator readiness, `owns`, `shadowPasses` allocations,
  `refillCasters`; whole-group bundle replay needs an ADR.

### Owner's `--dirty-counts` run (Ultra, laptop, before CPU pass 3)

- Steady frames mark no lights dirty, but every frame re-checks readiness: `pbr.isReadyForSubMesh` 810, `shadow.isReady`
  155, `_prepareShadowDefines` 168. That repeated checking is the cost, not define rebuilds.
- Warm-up keeps re-warming the cars' probe, fade and blend variants (`car_glass`, `rubber`, `headlight`) in bursts every
  ~7–12 frames, each with 35–101 PBR define rebuilds and up to 1,106 shadow define preparations.
- File: `bench/nightcity/runs/2026-12-16-amd-8060s-ultra-dirty-counts.json`. Sent to CPU pass 3.

## 2026-12-16: CPU pass 3 merged (`4d616cbe4`)

- **Shadow readiness** is kept per draw and generator until its define inputs change (`shadowReadiness.ts`). This targets
  the laptop's 155 `shadow.isReady` calls and 168 `_prepareShadowDefines` calls a frame.
- **Warm-up** moves meshes onto the Default layer before they draw. Before, each batch was marked light-dirty and rebuilt
  a batch later.
- **View object lists** keep the meshes no view owns until the scene loses a mesh or the drawings change.
- **Shadow passes and casters** have no per-frame closures, lists or keys.
- **Material library:** plain renderers keep their materials from one sync to the next.
- **`--dirty-counts`** counts define work, lists the warm-up batches, waits on the warmer, and walks the page's objects
  with a bound (the deeper walk ran the page out of memory).
- **Checks:** 866 of 867 tests in the merge's set pass; both typechecks are clean; 49 node tests pass.
- **Known flake:** `shadowPasses.test.ts` (zero allocation) fails in about 6 of 10 runs, on the branch alone too.
  - About 16 bytes a frame show in `sizeFor` or `updateShadowTasks`.
  - With `--trace-opt`, every run passes.
  - Ruled out: the stores in `sizeFor` (number-typed initial fields, comparing before storing) and the `shadowFilter`
    reads.
  - Not tried: keying on the request object. `lighting.ts` rebuilds every `ShadowRequest` each frame, so it would help
    only the test. Those per-frame request objects are themselves an allocation to remove.
- **Open:** probe copies of hologram materials rebuilt every other frame; ~20 KB of material-library allocation over 240
  frames; `afterPhase`'s `onDefaultLayer` scan; closures in `viewVisibility.apply`; a cache for `shadowDepthWrapper`;
  whole-group bundle replay (needs an ADR).

### Owner's `--dirty-counts` run after CPU pass 3 (Ultra, laptop, 1280×720)

- Steady frames (796–836), compared with the run before pass 3:
  - `_prepareShadowDefines`: 168 → 0.
  - `shadow.isReady`: 155 → 130.
  - `pbr.isReadyForSubMesh`: 810 → 806–812. These are fast-path calls.
- Light marks and light rebuilds: 0.
- Define work: two first-time builds (`no-defines`) for the walker proxy bodies (`walker_wine` and `walker_olive`) at
  frames 826 and 831. These are walkers' proxy LOD drawing for the first time; warm-up didn't cover them. The tool's
  strict limit (`maxDefineWork 0`) reports `pass: false` because of them.
- Warm-up: one foreground batch (155 items) at frame 16, then 309 background batches, one every ~2 frames, until frame
  662. The earlier re-warm bursts (35–101 PBR rebuilds, up to 1,106 shadow define preparations) don't appear.
- **Open:**
  - Warm the walker proxy variants.
  - Each frame still asks readiness of 130 shadow draws and ~810 PBR draws. Skipping those checks is the next CPU step
    (whole-group bundle replay, needs an ADR).
  - The warm-up's ~650-frame tail.
- File: `bench/nightcity/runs/2026-12-16-amd-8060s-ultra-dirty-counts-cpu3.json`.
## 2026-12-16: the upscaler's stripes were two projections (night-city defects A and B)

- **Cause.** Babylon's object renderer computes a pass's projection in `initRender`, before the frame graph binds the
  pass's target, from the size of whatever target is still bound. After an object renderer that's the output
  (2560×1440, aspect 1.7778); after a full-screen pass at internal size it's 1706×960 (1.7771). So under upscaling the
  geometry pass and the render pass drew the camera with two projections, and the render pass's less-or-equal test
  against the geometry pass's depth (ADR 0743) failed in long staircased rows on grazing ground. Facades lost whole
  windows to the same failure and showed interleaved noise (defect B). Native draws everything at one size, so it never
  showed. 1440 × ⅔ = 960 exactly: the mismatch is horizontal (2560 × ⅔ = 1706.7, rounded to an even 1706).
- **Evidence** (stripe metric on `--capture` frames, quality, High):
  - base 109.6 / 39.0 (f820/f821), 9.3 / 2.3 (f900/f901).
  - Bisect, none of which removed it: locks off 120; history off 189; jitter zero 10–15; no sub-rectangle 109.6; mip
    bias 0 still 397 on the raw internal image; AO, contact shadows, SSGI, GI, many lights, particles, shadows, SSR,
    fog, planar all off: still 240–277 on the raw internal image.
  - The raw internal image (accumulate replaced by a nearest read of the colour, jitter zero) was striped at 165.
    The render pass given its own cleared depth instead of the geometry pass's: 2.5–2.9. At 2556×1440 (internal
    1704×960, the same aspect): 2.5–2.9; at 2560×1440 in the same run: 165.
  - Native at renderScale ⅔ (the canvas itself smaller, one size everywhere): 1.7–2.3.
- **Fix** (`upscaler.ts`, `freezeProjection`): while each of the camera's internal passes draws, its projection is
  Babylon's own (`camera.js:726-751`) at the output's aspect, frozen, so every pass draws the frustum the upscaler maps to
  the output whatever target was bound before it. Prepare's Kfov uses the same aspect. Allocates nothing.
- **After** (quality, High, 2560×1440): f820/821 2.0/1.9, f900/901 2.7/2.7; all ten default frames 0.9–5.1 (the highest
  are the crosswalk frames, 150 and 450, as in native). Also clean: Ultra quality (dynamic resolution) 1.7–2.4;
  quality and performance at 2559×1301 1.7–3.1. Facades keep every window.
- **Test:** `upscalerFrame.test.ts`, "draws every internal pass with the output's projection, whatever target was bound
  before it": the geometry and render passes' projection with the output and then the internal target bound, at Quality,
  Performance, Balanced and Quality with dynamic resolution. Fails before the fix (aspect 1.7764 against 1.7778).
- **Defect C** (native, stripes on the wet street): not reproduced. Native street frames 150–450, with and without SSR,
  at 2560×1440, 2560×1301 and 2559×1301: no stripes on the street; the metric's peaks are the crosswalks. The sidewalk's
  reflections at 250 have jagged edges (planar reflections at half resolution), not stripes. The same mismatch could
  reach native where a full-screen pass at another aspect runs right before an object renderer; none was seen.
- **Not done:** `postprocessing.spec.ts:40` (the pirates scene view under fog) fails at HEAD as well, before this change.

## 2026-12-16: CPU pass 4 merged (the shadow-passes flake, lighting's steady frame)

- **The flake had two causes.**
  - (a) `biasCascadesByTexel` received the cascaded light's normal bias as a number. Whenever V8 didn't inline that
    call, the number was boxed: 16 B a frame. It now reads the request object.
  - (b) The test's 5,000-frame warm-up sometimes measured `sizeFor` while it was still unoptimised. The warm-up is now
    20,000 frames.
  - Green 20/20 and 30/30. `--execArgv=--max-inlined-bytecode-size=76` makes the old code fail every run (checked
    3/3 at merge).
- **Lighting:**
  - `syncLights` keeps one `ShadowRequest` per light entry and updates it in place.
  - The request, cascade and virtual-shadow lists are refilled.
  - Also gone: Map and array iterators, the `Set.clear` table, the volumetric sun object, the environment's frame
    object, three-argument `Math.hypot` boxing, and setter calls for unchanged spot and point values.
  - `lightingSteadyFrame.test.ts`: about 1.4 KB a frame before, 0 after.
- **Local shadows:** `LocalCasters.read` refills by index (about 152 B a frame before).
- **Checks:** typecheck clean; 18 files, 169 tests green.
- **Lessons** (Node 22, V8 12): in hot code,
  - don't pass fractional numbers to a call that may not be inlined: pass the object, or compare before setting;
  - no three-argument `Math.hypot` (about 48 B a call);
  - no `for…of`;
  - a once-a-frame function can stay unoptimised for thousands of frames: allocation tests warm up about 20k frames;
  - the inlining flags make such flakes reproduce every run.
- **Open:**
  - `cascadeCache.test.ts` flakes about 4 runs in 12 (`cascadeCache.ts:read`, about 500 B a frame).
  - `localShadowFrame` allocates about 1.9 KB a frame (`length = 0`, then pushes, per face).
  - In `lighting.ts`: `fitShadowArea` arrays (about 320 B per plain-map sun), `cascadeNormalBias` arguments, `Math.hypot`
    in `unitColumn`/contact shadows/`lightDirection`, and the virtual-shadow request object.
  - `clusterShadows.follow` passes fractional numbers to a call that isn't inlined.

## 2026-12-16: the scene view under fog was the virtual shadows' zero-size bindings

- **Symptom:** `postprocessing.spec.ts:40` (the pirates scene view under fog) failed (118 varied pixels, needs >200):
  the view showed only the fog colour and the editor's helpers.
- **Since:** 99cccf56b, the M4 wave 2 merge (ADR 0782); first-parent bisect: 193a46c60 passes, 99cccf56b fails, and so
  does 903cfdc23. The M4 wave 2 entry's "postprocessing: all pass" was wrong.
- **Cause:** `virtualShadowTask.ts` wrapped the virtual shadow core's buffers as `new WebGPUDataBuffer(buffer)`, which
  has a capacity of 0, and Babylon binds a storage buffer's capacity. Every lit mesh's bind group was invalid
  ("Binding size for [Buffer 'vsm page table'] is zero"), its render bundle failed, and on WebGPU at Medium and above
  (`virtualShadows` on) every lit mesh vanished.
- **Fix:** `rawStorageBuffer.ts` wraps a GPU buffer at its real `size` (and throws without one);
  `virtualShadowTask.ts` uses it.
- **Test:** `rawStorageBuffer.test.ts` builds the bind group through Babylon's `WebGPUCacheBindGroups.getBindGroups`
  and checks the bound size; with the old construction 2 of its 4 tests fail (0 against 4096).
- **Gap:** the spec fails only on console errors, and WebGPU validation arrives as warnings; only the pixel count caught it.

## 2026-12-16: the stripes on the ground at Ultra were the fog atlas's twelfth slices (night-city defect C)

- **Symptom:** at Ultra, native and upscaled alike, faint horizontal bands across the street and sidewalks, wider near
  the camera (the owner's recording, path frames ~60 and ~220), seen intermittently as the camera moved.
- **Bisect** (captures at 1920×1080, frame 220): still there with SSR off, shadows off, virtual shadows off, GI, traced
  reflections, AO, reflection probes, contact shadows, SSGI and many lights off. Gone with `volumetricFog` low or medium.
  Ultra's high is 8-pixel froxels × 128 slices: with 12-pixel froxels and 128 slices still striped; 8-pixel × 96 slices
  clean. 128 slices tile the atlas 12 × 11 (64 and 96 are 8 × 8 and 10 × 10).
- **Cause:** the atlas maths floored float quotients of whole numbers: `floor(k / tilesX)` in the lookup (and `px /
  columns`, `py / rows` in the passes). The GPU divides with an approximate reciprocal, so k / 12 for k = 12, 24… can land
  just under the whole number; slice 12 then read past the end of the first tile row, and every twelfth slice was a band.
  Division by 8 is exact, which is why the lower qualities were clean.
- **Fix:** `froxelLookup.ts` takes the row as `floor((k + 0.5) / tilesX)`; `froxelPasses.ts` does the same for a froxel's
  tile from its atlas texel and for the GPU cells' tile, row and system.
- **Test:** `volumetricFog.test.ts`, "finds a slice's tile when the division by the tiles across rounds just below a
  whole number" (12 × 11 tiles, every slice and a hair under it). Fails before the fix (slice 12 in tile (12, 0)).
- **After:** frames 60 and 220 at Ultra, native and quality: no bands.
- **Also tried:** temporal interleaved-gradient-noise SSR march offsets (the earlier experiment's idea): no change to the
  bands, not kept.

## 2026-12-16: the sidewalks, road and facades sampled clamped textures (night city)

- **Symptom:** the owner, flying from the start position: the sidewalk's texture smeared into long streaks down its
  length, in a band along the curb; "like the walls in the golden hour demo" (that was the eaves decal, whose texture
  also clamped until `village.mjs` gave it a repeat sidecar).
- **Bisect** (the owner's pose, native, Ultra): streaks with SSR, planar reflections, AA, post-processing off and
  anisotropy 1; a test pattern on the sidewalk drew as one colour; the sidewalk's UVs scaled into 0–1 drew normally.
- **Cause:** an image clamps unless its import settings say otherwise (ADR 0040's default). The night city's ground and
  facade maps had no sidecars, and their surfaces take UVs in metres (0–20 on a sidewalk, up to ~75 on the road, several
  tiles on any facade over 24 m × 28 m), so everything past the first tile read the edge texels: the sidewalk's
  streaks, a road without its puddle map (smooth mirror everywhere), tall facades without their upper windows.
- **Fix:** `generate.mjs` writes `wrap: "repeat"` sidecars for the asphalt, concrete and facade maps.
- **Test:** `nightcitySample.test.ts`, "repeats every texture a surface reads past one tile": every scene mesh whose
  UVs leave 0–1 has only repeating textures in its material. Failed before the fix on all 18 maps.
- **After:** the owner's pose and bench frame 1: concrete and asphalt texture down the whole street, puddles in the
  road's reflections. The bench's images and baselines change with it (the road's roughness map now applies).

## 2026-12-17: no-GPU program W1-A merged (CPU pass 4's open allocations)

- **Cascade cache:** a caster's `movedAt` started at `-Infinity`, a double field boxed on every load while `read` ran
  unoptimised (the flake); now an integer. Green 12/12, inline size 76 3/3, `--no-opt` 2/2.
- **`localShadowFrame`:** about 4.9 KB a frame to 0 (Refill lists, keys by index, cone and face tests written out).
- **Lighting** with a plain-map sun and contact shadows: about 2.2 KB a frame to 0 (a kept shadow fit, light rules by
  index, no `for…of` or 3-argument `hypot`, normal bias and PCF kernel recomputed on change, a kept virtual-shadow
  request). `shadowFit` and `poseArea` use `sqrt` (results within 2e-13; no texel snap changed).
- **`ClusterShadows.follow`** takes a settings object: 33 B a frame to 0.
- **Tests:** `lightingPlainMapSteadyFrame.test.ts`, `shadowPassesClusterFollow.test.ts` (own isolates, see below), and
  extended local-shadow, virtual-shadow and shadow-fit tests; each fails on the base source. Allocation tests measure
  up to 5 times, waiting 50 ms and 2,000 frames between tries.
- **Lessons:** `--no-opt` makes "boxed while unoptimised" flakes fail every run; a second lighting set-up in one isolate
  makes `syncLights` allocate 200–400 B a frame (re-optimisation aborts on deprecated maps). Open, worth its own pass:
  tier switches and editor previews could hit it.
- **Open:** `fitShadowArea`'s Babylon setters box about 30 B under `--no-turbo-inlining` only; `virtualShadowRules.ts`
  keeps one 3-argument `hypot`.

## 2026-12-17: no-GPU program W1-B merged (master's failing tests, hygiene)

- **Create menus:** `assetActions.test.ts` and `shellContributions.test.ts` were stale after M7 W2-G's deliberate
  entries (Lens Flare under Rendering; Planar Reflection Probe and Lens Flare after Reflection Probe). Expectations
  updated; Particle System still follows Reflection Probe.
- **Tech demo lightmaps:** the lantern flames added on 2026-12-15 copied `contributeGI: true` from the house parts (13
  extra statics); now false. The input hash also moved with ADR 0774's cloud retune (the bake's sky includes the
  clouds), so the lightmaps and probes were re-baked on the CPU: 673 renderers, 2,645 s, hash `c3bdf5ac9d3d87c9`.
  Owner: set the flames back to contributing and re-bake (~45 min) if their emission should bake.
- **Follow-ups closed:** `subsurfaceSampleCount` removed (tests run KSL `mycoSssCount`); `viewValues.ts` lists
  `mycoCookies`/`mycoCookieAtlas`; the `lensflare` and `diffusion` asset kinds were already registered (W2-G).

## 2026-12-17: no-GPU program W2-A merged (CPU pass 3's open list)

- **Probe steady frame:** 35.9 KB a frame → 0 (`meshesProbeSteadyFrame.test.ts`, 240 frames after 20k warm-up).
  - Renderers with property overrides (the night city's holograms) were synced again every frame; they're now kept,
    and their probe copies follow a changed override once (about 19 KB a frame). The "rebuilt every other frame"
    premise didn't reproduce.
  - Material library about 125 B a frame, model and asset lookups about 0.75 KB, `prepareViews` about 15 KB: all 0.
- **`viewVisibility.apply`:** about 1.8 KB a frame with two views → 0 (`CascadeUnion` replaces `cascadesOf`).
- **Default-layer sweep** (`DefaultLayerSweep`, `layerMasks.ts`) reads only meshes added since the last sweep.
- **Shadow readiness** keeps draws that write their own shadow depth (graphs, terrain): about 445 B per caster per map
  per frame → 0.
- **`DrawKey.receiveDecals`:** renderers that refuse decals instance together in their own batches.
- **Not done:** the walker "proxy" define builds are first draws of individual skinned bodies in two passes, not
  warm-up misses ("Body:Proxy" is a mesh name); preparing them ahead needs an ADR. `SkinnedMeshRenderer` isn't in the
  warm set (`scene/warmUp.ts`): an ADR 0080 extension.
- **Open:** `visibility/views.ts` `cameraView`/`makeView` (about 400 KB over 240 frames), the visibility service
  (`run`, `select`, `occlude`, `selectLevels`, `pixelRect`/`pixelGrid`), `BabylonProbes.captures()`,
  `applySlotOverrides`'s iterator, water splash and impact events; a probe copy of an override copy doesn't follow
  late textures; `CopyTextures.follow` misses `emissiveTexture`.

## 2026-12-17: no-GPU program W2-B merged (ADR 0788, cluster ranges, GI leftovers)

- **ADR 0788** (built, awaiting acceptance): `Graphics.clusters` public; `FrameStats` gains `clusterInstances`,
  `clusters`, `clusterTriangles` (0 off, on WebGL2 and headless). The cluster station flips the switch on the "Clusters
  On" twin; `compare.mjs` gate 3 checks the off side drew no cluster triangles. Laptop: `npm run bench:nightcity --
  --station clusters --update-baseline` once, then without `--update-baseline`.
- **Clusters by range:** games open `.mycoclusters` over HTTP Range (whole read for `file:`/`blob:`/`data:`, whole-file
  fallback on a 200); meshes stream from their own `pageSource`; page reads are callback-shaped with slot arrays (no
  promise per fetch). The baked JSON gains `residentHash` without a version bump (an older v8 bake opened by range
  warns and draws classic). Owner: bump the baked version or not.
- **GI leftovers:** terrain heightmaps enter the field (`setSceneFieldTerrain`); the trace library fills the ray
  counters behind `COUNT_RAYS`, only on frames that read counters (atomic adds: owner to judge the cost on a GPU);
  `visibility.ts` gains `texture3d`/`storage` kinds, and `fieldVisibilitySource` checks against the contract (not yet
  wired into the renderer's many-lights path). The export leaves out `.sdf` when the baked v8 file carries every field.
- **Merge:** `BabylonRenderer.ts` merged with W2-A cleanly; typecheck clean; 70 tests across both sides pass.
- **Follow-up:** remove the "Clusters Off" twin from the generator and station scene.

## 2026-12-17: no-GPU program W3-B merged (0783 T19/T23/T26, 0782 T21, ADR 0789)

- **T19:** extra-lobe materials (`MYCO_MANY_LIGHTS_RATIO`) multiply each container light's shadow by the pass's ratio
  (the whole light, not only the lobes: those lobes change the base layer per light; owner to review). Shadow-casting
  point and spot lights join the container only while some camera reads the pass.
- **T23:** area lights in the pass: fed only while every lit area light can go (a cookie or layer mask keeps them all
  forward), 2×2 cell picking from the visible-list mask, traced to a point in the cell, shaded with the engine's LTC
  tables in a storage buffer. The LTC addressing is WGSL-only and untested on the CPU.
- **Bench:** `FeatureStation` (`station=shadows`, `station=lights`, on/off pairs), `BenchPath` `shadows=`/`lights=`,
  `compareFeatureStation`, per-station baselines; the generator adds `BenchStations` and an inactive "Light Avenue" of
  1,000 point lights; the "Clusters Off" twin and its 59 files are gone. Public switches `Graphics.virtualShadows` and
  `Graphics.manyLights` recorded as ADR 0789 (built, awaiting acceptance).
- **Tiers:** the night city sets `virtualShadows` (Low off) and `manyLights` (off, off, medium, high).
- **Jitter:** surface rebuild and march take this frame's jitter (`cameraJitter`); direction tested against a model of
  the rasterizer, to confirm on a GPU (`lightsTrace` capture).
- **Owner:** ADR 0789; a cap on shadowed local lights off the pass so the generator's `LOCAL_SHADOWS` can be on; the
  whole-light ratio.
- **Laptop:** `npm run bench:nightcity -- --station shadows --update-baseline` and `--station lights
  --update-baseline` once per machine, then without; path A/B with `--shadows cascades` / `--lights clustered`.
- **Checks:** typecheck clean; 396 tests in 27 files; 61 node bench tests; naga validates the seven kernels.

## 2026-12-17: no-GPU program merged 0782 wave 3 (T10, T16–T20)

- **T10:** the mover rule is `lights/casterMotion.ts`, shared by the cascade cache and the VSM caster feed; the feed's
  settle-frame doubling now fires (a first move settles for 60 frames, as cascades do: owner to confirm).
- **Stale composite index** in `vsm/manage.ts`: cleared at frame start and on reclaim.
- **T20:** a band angle per level (`bandLevel` re-bases one level a frame; a turn over 1° re-bases all); pool pressure
  (`vsm/pressure.ts`) from read-back counters through `PARAMS.PRESSURE_BIAS`. Under D46's ranges, levels 14 and up
  never re-base on a sun turn alone (owner).
- **T16 SMRT** (`vsm/project.ts`): golden-angle spiral rotated by IGN, geometric steps to `MAP.CASTERS_NEAR`, coarser
  fallback, lit skip; cone ≤ 10°; rays × steps Medium 2×4, High 4×6, Ultra 8×8; only for `pcss`.
- **T17:** the media pass reads the sun through `mycoVsmSun` at 1.5 × the coarse texel (`VOL_SUN_VSM`, WGSL only).
- **T18/T19:** views `vsmLevel`, `vsmPage`, `vsmCache`, `vsmPool`, `vsmRays` (raw WebGPU pass after the frame; colours
  in KSL `vsm/debugColours.ts`); View menu entries in `drawModes.ts`; a "Shadow pages" Profiler row. `RenderStats`
  has six flat `vsm*` fields.
- **To tune on a GPU:** `SUN_JUMP_DEGREES`, `VSM_MAX_CONE_DEGREES`, lit-skip reach, first step, pressure constants,
  rays and steps per tier, the fog's texel factor, debug colours; whether the views' mask comes out upside down.
- **Not built:** per-step GPU timestamps, view legends, invalidated/evicted/pairs counters in the Profiler row.
- **Checks:** 255 tests in 23 files; naga 27/27; merged with W2-B and W3-B cleanly, typecheck clean.

## 2026-12-17: no-GPU program merged 0784 wave 3 (T22–T32, D47)

- **Built:** GI material rows and feed (`giMaterialFeed.ts`), the world light grid (`giLightFeed.ts`, 32×16×32 cells,
  32 lights a cell), voxel lighting in field bricks, world probes (84 words a probe) that publish to the probe volume,
  the probe-volume source port, lightmaps inactive under GI, `Environment.indirectLighting`, `giWorldTask`, the
  `--station gi` gates in `compare.mjs`; `BUILD_MESH_FIELDS = true` (D47).
- **Memory:** voxel lighting 21 MB at 48³, 50 MB at 64³; world probes 1.9 or 4.4 MB.
- **Deviations (owner):** voxel sizes 48/48/64, not 48/64/80 (a lighting voxel is a whole number of field voxels);
  a new `DistanceField.merge` port; the GI station's page side waits for a public `Graphics.globalIllumination` switch.
- **Limitations:** movers in stashed bricks are not voxel-lit; area lights as points; preExposure fixed at 1; no
  counter read-back; probe priority round-robin.
- **To tune on a GPU:** light-grid size, cell lights, hysteresis 0.9, voxel sizes, terrain albedo 0.25, sun cone,
  sky mip rule, SH scale. Check the plaza at GI low on WebGPU: sun bounce, sign emissive, wall leaks, probe blotches.
- **Checks:** typecheck clean after merge; 58 tests in 14 files; 62 node bench tests; naga on the new WGSL.

## 2026-12-17: no-GPU program merged 0782 wave 4 (T22–T24)

- **T22:** local clip matrices in `vsm/pageMath.ts` from typed-array poses; KSL `vsmLocalBounds` (fixes a bug: a box
  corner behind the light took the whole face).
- **T23:** `vsm/locals.ts` (`VsmLocalLights`, `VsmViewLocals` 16 slots a camera, `VsmLocalMaps`); the task runs with
  local lights and no sun; `rg32uint` local mask, 4 bits a slot; local SMRT capped at 30° or 3×3 PCF; materials bind
  `mycoVsmSlots0/1`.
- **T24:** with `Graphics.virtualShadows` on WebGPU, shadowed spot and point lights get VSM requests, no Babylon map.
- **Found:** the VSM sun path allocated ~50 B a frame (request numbers re-stored, a fractional helper return); fixed,
  caught by a new `lightingVirtualSteadyFrame.test.ts` (must stay in its own file). `contactShadows.test.ts` fails 2
  tests at base `41178bb1` (pre-existing).
- **Owner:** blended and probe draws get unshadowed local lights under VSM (no local forward lookup); 16 local maps
  across cameras; the sun's SMRT cone lacks the /0.3 that 0688 and 0783 imply; only a mesh's first 8 lights get slots.
- **To tune on a GPU:** local cone cap, `LOCAL_NEAR` 0.05 m, `LOCAL_FRONT`, local bias and step, rays and steps,
  capacity, slot-rectangle widening. Check face seams, spot edges, slot swaps without flicker.
- **Checks:** typecheck clean after merge; 176 tests in 18 files; naga 27/27.

## 2026-12-17: no-GPU program merged 0783 T24/T25 and the CPU allocation open list (W4-A)

- **0783 T24/T25:** seven views, reference mode, eight View entries, two Profiler rows, 15 counters. MegaLights
  citations corrected to Narkowicz and Costa (SIGGRAPH 2025). Gates still skipped: counters aren't on public
  `FrameStats` (owner: add them, and how the bench enables reference mode).
- **Allocations (steady-frame tests, each failing with its source reverted):** visibility with two occluding cameras
  22.4 KB → ~165 B a frame (bounded 256 B: `performance.now()` boxing, the sort under Vitest's module runner);
  probes 4.5 KB → 0; animated slot override 5.4 KB → ~600 B (Babylon's decorated getters, bounded 1 KB); water
  events 70–90 KB → ~6.5 KB (sampler residue ~70 B a sample, bounded 8 KB, owner).
- **New:** `core/sortIndices.ts` (stable index sort); water `*Into` samplers; `takeWater*` return pooled objects valid
  until the next take.
- **Fixes:** `CopyTextures.follow` fills emissive, metallic and ambient maps; probe copies follow late textures.
- **Not done:** `core/behaviourLifecycle.sendMessage` allocates a Set and a copy per event (core, left alone).
- **Owner:** debug image 8 B a pixel and reference sums 32 B a pixel, both on demand.
- **Checks:** typecheck clean after merge; 354 tests in 39 files.

## 2026-12-17: owner decisions

- **Yes:** many-lights counters go on public `FrameStats` and the `compare.mjs` gates are un-skipped (queued to the
  0783 waves 3–5 lead); water events' ~6.5 KB a frame residue accepted for now; on-demand debug image (8 B a pixel)
  and reference sums (32 B a pixel) accepted.

## 2026-12-17: no-GPU program merged the VSM local-light forward lookup (owner asked)

- `vsm/receiver.ts` `mycoVsmLocalLight`: face, mip from footprint, first valid page, bias, 2×2 bilinear compare;
  KSL `VSM_LOCAL_MAPS` (`vsmLocalReaches`: no maps or out of range reads lit). Per-light forward rows in
  `VsmBuffers.lights` from `VirtualShadows.firstForwardLight`; the material binds them where the mask doesn't fit.
- **Fix:** a draw into a target of another size computes its own footprint (also changes the sun's forward lookup).
- **Cost:** ~17 buffer reads and 4 depth loads per shadowed local light per forward pixel, up to 8 lights a mesh.
- **Limits:** probe captures read the previous frame's maps; forward draws mark no pages; no soft forward filtering.
- **Checks:** typecheck clean after merge; 166 tests in 14 files; naga 28/28.

## 2026-12-17: no-GPU program merged 0784 waves 4–5 (T33–T46, T48) and wave-3 leftovers

- **Kernels** in `render/gi/`: screen probes, ray maths, probe trace, filter, gather, history, view kernels (ten entry
  points), reflection rays, reflections, reflection denoise; WGSL valid under naga.
- **Wiring:** `gi` frame-pass slot (`GiFramePasses`), `giCameraPlan`, plan passes (SSGI out; SSR out with traced
  reflections), `giMaterial.ts` at layer 2, colour history copied before the transparent pass, nine GI views.
- **Public:** `Graphics.globalIllumination`, `Graphics.tracedReflections`; ADR 0789 extended while still proposed.
- **Deviations:** linear depth march for the screen trace (`gi/` can't import `manyLights/`); approximated texel solid
  angles (8 storage buffers); outputs linear `rgba16float`, not pre-exposed (0707); two booleans, not a level override.
- **Not built:** T47, the bilateral reflection pass, GI in hair/skin/eye, a GI reason for disabled editor views.
- **To tune on a GPU:** `GI_RAY_GUIDE`, adaptive and plane thresholds, history lengths, screen steps, colour-history
  mips; check row orientation, sky scaling, storage-texture limits, `RawTexture` storage views.
- **Checks:** typecheck clean after merge; 288 tests in 20 files; 63 node bench tests.

## 2026-12-17: no-GPU program merged 0783 waves 3–5 (T20–T22, T27–T31) and the public counters

- **T20** VSM pages as a ray source (`VirtualShadows.localMap`); **T21** `shadowMethod` in the slot rule; **T22**
  sampled lights' requests with empty rectangles; **T27–T29** froxel volume (reservoir-sampled, traced) read by fog
  and blended draws; **T30** hair/eye/skin ratio lobes (skin always takes it: `MYCO_SKIN_DUAL` is always on);
  **T31** the distance field as third source, field runs when many lights alone needs it.
- **Public:** six many-lights `FrameStats` counters (ADR 0788 extended); bench reference mode through a URL-gated
  `globalThis.__mycoBench` in the player. Counter (±3 %) and turn-convergence (≤ 8 frames to 90 %) gates live.
- **Risk on a GPU:** trace variants bind 10–11 storage buffers per stage (WebGPU's guaranteed minimum is 8); fog's media
  pass ~15–16 textures. No 0698 warm-up for the new variants.
- **Merge:** one conflict in the night-city `FeatureStation.ts` (GI's `"gi"` feature and the lights' hold constants).
- **Checks:** typecheck clean; 472 tests in 47 files; 65 node bench tests.

## 2026-12-17: no-GPU program merged 0782 wave 5 (T25, T26) and 0781 wave 5 in part

- **T25:** one cluster shadow view per virtual view (not per map: up to 110 culls a view), no planes or occlusion,
  error from the camera eye at 1/(footprint·2^bias); cutout clusters cast through classic levels under VSM.
- **T26:** Babylon-path casters (graph foliage, alpha clip) into CPU-placed pages (the GPU's page list can't be read
  in the same frame), capped at `babylonPageDraws` (128), taking turns; a ShadowGenerator subclass draws one atlas
  slot per page; merged last into composite pages. Sun only.
- **0781 wave 5:** render-texture cameras and probe captures draw clusters (`clusterCapture`, views 4 → 8).
- **Merge:** conflict in `virtualShadowTask.ts` with 0783 T22's pulled views; the coordinator routed the casters
  through both paths (`encodeCasters`, called from `encodeView` and from `VsmPages.drawPages`).
- **Owner:** editor picking (sync `pick` vs async `readId`: make picking async, add a pick kernel, or keep classic
  meshes for picking); classic casters of cluster instances are drawn twice into VSM (fix needs a `frameGraph.ts` route).
- **Not built:** 0781 local-light cluster shadows with VSM off; Babylon-path draws into local maps.
- **Checks:** typecheck clean after merge; 612 tests in 55 files; naga 39/39 (agent).

## 2026-12-17: no-GPU program merged 0785 wave-2 leftovers, T23 and T24

- **Built:** area-light and cube cookies, decal fog transmittance, graph `decal` target (`ShaderGraphTarget` gains
  `"decal"`), planar Gaussian at read and CPU receiver share, replayed-draw guard, cookies in GI, planar skips rays.
- **Deviations (owner):** planar Gaussian at read time (4 taps a pixel), the chain stays a box chain; receiver share is
  a CPU bounding-box estimate, not last frame's pixels; one Mask Opacity, not HDRP's three; cube cookies are 2D images
  in a cube layout, not a cube asset kind; an additive decal graph emits only Emission.
- **Not built:** render-texture cookies (per-slot mip rendering), thick transmission (needs `skinMaterial.ts`), the
  alpha decal's emissive copy, the planar views.
- **Checks:** typecheck clean after merge; 411 tests in 41 files; naga on the GI, area fetch and planar sample.

## 2026-12-17: no-GPU program merged 0786 contracts and wave 1 (T1–T11)

- **Built:** partition types, cell file and archive, grid, buffer pool, settings and components, service and
  sources, asset residency, render origin maths, crowd lanes/grid/sim and palettes, HLOD `merged` builder.
- **T8 (D12):** f64 `tPos`/`tWorld`; `worldMatrix` keeps an f32 copy (navigation's `worldMatrixAt(): Float32Array`
  is frozen; one line there lets the copy go). Cost +12 B a node for positions, +128 B for matrices, a 16-float copy
  per recompute. Written positions read back exactly; replication's `put` compares the written value.
- **Merge fix:** IK's `worldPose.ts` read the f32 matrix and lost bit-equality with `Transform`; it now reads
  `worldMatrix64` with `Transform`'s scratch types.
- **Not done:** the `gpuKernels/binning.ts` move (clusters were busy); spikes S1–S4 (timing, GPU); record defaults kept.
- **Checks:** typecheck clean; 2,851 tests in 226 files (every test touching transforms, plus net, partition, crowds,
  HLOD).

## 2026-12-17: no-GPU program merged the render leftovers (0781, 0782, 0784)

- **0782:** cluster instances leave the VSM caster feed (`CascadeExpander.castsThroughClusters`, one `frameGraph.ts`
  line); Babylon-path casters into local maps; bug fixed: page-draw slots stored level-local entries, so only the first
  sun level's Babylon-path draws merged.
- **0784:** T47 normalisation (dynamic probe-volume source sets `MYCO_PV_NORMALISE`; non-GI PBR scales
  `environmentRadiance` by world-probe irradiance over the cube's SH, clamped [0, 2]); T45 bilateral; GI serves hair
  R/TRT and skin/eye second lobes; editor GI reasons; `gi/worldSteadyFrame.test.ts` (no allocation found in `gi/`).
- **0781:** depth-draw variants for local lights only; the Babylon wiring is not built.
- **Owner:** `NORMALISE_MAX = 2` (brighten past the capture, or darken only?); a clear-coat injection point so the
  cornea follows GI; raising the culling's view capacity (point lights need 6 views each).
- **Checks:** typecheck clean after merge; 427 tests in 42 files.

## 2026-12-17: no-GPU program merged 0786 wave 2A (T12, T13, T15, T18)

- **Built:** classifier and editor build with a headless `npm run partition` (night city: 42 cells, 15,724 draw rows,
  22,525 static nodes, 1,348 actor nodes, 572 persistent, 375 KB, 3.9 s); cell loader worker (range reads, pooled
  buffers, cancellable); activation within budgets, physics cell colliders and body freezer; crowd culling, binning and
  palette kernels.
- **Contract extended:** `DRAW_FLAGS` (`MATERIAL_SET`, `NO_DECALS`, `NO_DISTANCE_FIELD`, occlusion roles),
  `CellHeader.layerRuns`.
- **Owner:** the classifier's manager rule (a root with a script no longer pulls the city into actors) and the
  `find("…")`-only reference heuristic; `start()` through the normal lifecycle rather than per-cell slices; streaming
  prefab paths with each cell; navigation needs one navmesh tile set per cell (frozen, not built).
- **Coordinator:** added `"partition": "node tools/partition.mjs"` to `package.json`.
- **Checks:** typecheck clean after merge; 104 tests in 20 files.

## 2026-12-17: no-GPU program merged 0785 wave 3 and render leftovers 2

- **0785 wave 3:** cookies through many lights (one packed word; storage buffers unchanged: sampling 8, shade 5) and
  froxels, planar views as culling views, render-texture cookies (WebGPU only), the alpha decal's emissive copy,
  planar debug entries (listed, not drawn), night-city content and bench flags (`compare.mjs` refuses runs whose flags
  differ).
- **Render leftovers 2:** local lights' cluster shadows with VSM off; culling views 8 → 16 (~8 MiB each, ~64 MiB more);
  thick transmission (WGSL; cascades, spot, point cube, sun VSM); `clearcoatRadiance` injection point for GI.
- **Merges:** `drawModes.ts` doc comment and 0785's appended as-built notes conflicted; both kept.
- **Coordinator fix:** `cloudShadows.test.ts` had the same stale 200-character window as contact shadows; now checks
  that only shadow-multiply lines sit between.
- **Owner:** decal and planar items in the warm set; render-texture cookies on WebGL2; the 8-face pool and 16 views as
  tier values; GI clear coat uses the base layer's roughness.
- **Checks:** typecheck clean; 298 tests in 28 files; 66 node bench tests; cloud shadows 2/2.

## 2026-12-17: no-GPU program merged 0786 wave 3 in part (T21, T23, T26, T28, T29, T30)

- **Public:** `WorldPartition` and its types, `Streaming`, `StreamingSource`, `SourcePriority`, `StreamingMode`,
  `CrowdShadows` (ADR 0786 accepted). Ten tier fields: `streamingBudgetMs`, `maxLoadingCells`, `collidersPerFrame`,
  `streamingMemory`, `hlodFadeFrames`, `crowdDensity`, `crowdTierDistances`, `crowdMaxVisible`, `crowdHeroes`,
  `crowdShadows`.
- **Deviations:** one partition per World; scene-load readiness doesn't wait for the first cells (`prepare` with
  `hold`); model release in residency does nothing (no unload in the model cache); partition debug views are an
  overlay popover, not draw modes; ~130 B a frame residue (`performance.now()` boxing, fractional double maths).
- **Owner:** tier defaults (estimates until spikes S1/S4); the "Streaming" Add Component category; a task for the
  crowds plugin manifest and `Crowd` component (not in the build plan; T27 and the crowd profiler need it); whether
  editor play loads through `SceneManager`.
- **Flaky:** `viewVisibilitySteadyFrame.test.ts` "allocates nothing in apply" failed 1 run in 3 alone (16 KB once
  over 20,000 frames, attributed to `apply`), passing 2 of 3; V8 re-optimisation under load, to recheck at the end.
- **Checks:** typecheck clean after merge; 614 of 615 tests in 62 files (the flake above).

## 2026-12-17: no-GPU program merged the render finish (0785)

- Planar debug views drawn; planar views one LOD coarser (`levelOffset`, never culls by it); warm-set `decals` and
  `planar` (a hidden 1 mm zero-opacity box per decal look); thick transmission's GLSL path (PCSS depth textures, point
  cubes; checked with naga's GLSL 450 front end only) and local VSM thickness; the sun VSM thickness now also reads in
  mask mode.
- **Owner:** bind the PCF colour-metric copy on WebGL2 (one texture unit per shadowed light) so thick transmission works
  without soft shadows; the decal warm box heuristic.
- **Owner instruction (same day):** nothing that renders runs in the cloud session; e2e, captures and bakes become
  laptop commands.
- **Checks:** typecheck clean after merge; 165 tests in 13 files.

## 2026-12-17: no-GPU program merged the 0786 renderer tasks (binning move, T16, T17, T14 gather)

- **T16:** render space per World, rebases past 768 m; ~40 drawing modules read matrices through it; the camera-cut
  detector, GI and many-lights previous clips, fog history, auto exposure, height fog, clouds and water wake offset
  follow a rebase. Listeners are pulls (an epoch or `OriginFollower`), not registered objects.
- **T17:** no shader change; VSM sun levels anchored in doubles; a pre-existing GI world steady-frame flake fixed
  (voxel sizes computed once).
- **Gaps:** particles jump by 1,024 m on a rebase; noise pops (water foam, fog-volume noise, wind, grass sway); water
  wakes and wave field stay in world space; distance-field clipmap 3 (409.6 m) re-merges on odd rebases.
- **Owner:** power-of-two clipmap extents (64–512 m) so every clipmap survives any rebase.
- **Not built:** T14 Babylon apply, T19, T22, T25 (queued).
- **Flaky under load:** `meshesProbeSteadyFrame.test.ts` (animated slot override) caught 141 KB once in
  `applyParallaxOverrides` in a 320-file batch; passed 3 of 3 alone.
- **Checks:** typecheck clean after merge; 3,513 of 3,514 tests in 320 files (every test importing a changed module).

## 2026-12-17: no-GPU program merged 0786 wave 4 (T31, T32, T33, T35)

- **T31:** `--world 2` generates in 13 s, partitions in 57 s (142 cells, 63,301 draw rows); the unchanged generator
  reproduces the committed sample byte for byte; the sample gained two crowd views, a LICENSES row and the lanes file
  (no baked data touched). Corner station at (1702, 1.7, 1702): (2400, …) is outside a 6×6 world.
- **T32/T33/T35:** see the status row. Public: `Streaming.recycle`, `Terrain.tile`.
- **Owner:** 16 recycled instances a prefab; `TILE_KEY_LIMIT` 16384; 8× upscaled facade sets standing in for 2048² art;
  recycling resets declared fields only.
- **Coordinator fix:** the Streaming components test now lists `recycle`.
- **Laptop:** `npm run bench:nightcity -- --station partition --open [--update-baseline]` (generates a 6×6 world,
  partitions in ~7 min, exports and serves it).
- **Checks:** typecheck clean after merge; 287 tests in 42 files (export, terrain, partition); 81 node bench tests.

## 2026-12-17: no-GPU program merged 0786 wave 3 rest (crowds plugin, T20, T24, T27)

- **Public:** `Crowd` and `CrowdRaycastHit`, `CrowdReaction`, `CrowdStats`, `CrowdVector`, `CrowdHeroStats`.
- **Deviations:** T20's rays are a TypeScript BVH behind `HlodRayCaster` (lb-core's wasm has no ray query); the normal
  atlas is object space from vertex normals; T24's far mesh is the model's own skinned mesh.
- **Owner:** crowds in the Animation category; `Crowd.range` separate from activation range; set and lane edits apply
  at the next start; a tier change restarts crowds; `CrowdApi.timed` off by default (the clock allocates); HLOD atlas
  cap 1024 at texel ≥ 1, else 2048.
- **Bakes:** tested on tiny synthetic meshes only (no rendering in the cloud session). Laptop: Bake crowd on a
  `*.crowdset.json` in `/editor.html?sample=nightcity`.
- **Checks:** typecheck clean after merge; 450 tests in 57 files.

## 2026-12-17: no-GPU program merged the 0786 cleanup

- HLOD `approximate` routed through the worker (`materialSampler.ts`, editor `hlodMaterials.ts`, `hlodBuild.ts`,
  `proxyFile.ts`); albedo and emissive atlases now sRGB, normal atlas object space; textures capped at 256² for baking;
  proxies use LOD 0; the partition hash includes the HLOD description (every cache rebuilds once).
- Editor Export ships partitions; terrain welds (neighbour welds not in undo history); recycler stats.
- Night city: `crowd/walkers.crowdset.json` and an inactive "Crowd Agents" node (capacity 6000, range 900), generated;
  `CrowdStation.ts` (`station=crowds`). No hero prefab (a hero needs a lane-following mover), so the hero-refusal gate
  passes trivially; "pool misses" counts frames the lanes asked for the whole capacity.
- **Owner:** when to make the Crowd the default over the walkers; a hero prefab.
- **Checks:** typecheck clean after merge; 347 tests in 51 files; 83 node bench tests.

## 2026-12-17: no-GPU program merged the 0786 renderer rest (T14 apply, T19, T25, T22 draw path)

- **Patch:** `MYCO_CROWD` added to `patches/@babylonjs+core+9.32.0.patch` (WGSL processor only); applies cleanly to a
  pristine 9.32.0. **This checkout's `node_modules` is not re-patched** (the agent's write was blocked), so
  `crowdVertexPull.test.ts` fails 2 here until `npx patch-package` runs; a fresh `npm install` patches it.
- **Costs:** each frame uploads last frame's crowd rows too (~160 KB); palettes 2 × capacity × stride × 48 B.
- **Deviations:** crowds draw in the main view only, no WebGL2; LOD1 draws LOD0; full palette at tier 2; morph targets
  and non-skinned parts skipped; joint order assumed equal to bone order; crowd shadows stop past
  `shadowMovesDistance`; the cluster path's `pyramidClip` has no rebase.
- **Needs:** the crowds plugin keeps agents in stable rows (motion vectors); the crowd bakes ship with the export.
- **Flaky (pre-existing, also at base):** `meshesSteadyFrame` and `viewVisibilitySteadyFrame` under load.
- **Checks:** typecheck clean after merge; 560 of 562 tests in 70 files (the 2 above need the patched Babylon).

## 2026-12-17: 0786 last gaps merged

- **Built:** stable crowd rows (motion vectors), rebase of particles/trails, water events, grass gusts and fog volumes; HLOD proxy stand-ins into 0543 occlusion, proxy fields into 0784, coarse-level-only proxy casting, shrinking sun depth range.
- **Not changed, on purpose:** the cluster path's `pyramidClip` (previous matrices and the pyramid share last frame's render space on a rebase frame); an invariant test guards it.
- **Deviations:** WebGL2 trail history clears on a rebase frame; a paused particle system shifts at its next step; fog and grass add the full origin, wake grain the origin mod 10 km; proxy occluders use the triangle budget left after renderers; merged `model:` proxies don't occlude; a fading proxy is in the field before it occludes.
- **Owner decisions:** fading-proxy timing; the 192 m shrink slack; proxy field resolution (64).
- **Checks:** typecheck clean; 343 tests in 21 files.

## 2026-12-17: unit suite green again on the owner's Node 26 after the 0786 merges

- **Symptom:** `npm test` on master (Node 26.13) failed 23 tests in 20 files; on Node 22 (CI's) 14 in 12.
- **Guard tests the 0786 merges broke:** crowds imported Animation's `runtime/public` (now `runtime`); crowd sets wrote
  their own JSON layout (now `formatJson`); `crowdBakePaths` stripped `asset:` itself (now `withoutAssetScheme`); the
  partition build's `textHash` wrote its own FNV-1a (now `fnv1aUtf16`, `fnv1aWord`, `hex32`, same values); the partition
  panel and overlay imported the plugin SDK (now editor state and `liveWorlds`); VSM page draws pass Babylon's
  `isTransparent` (listed as setup, as the shadow generator's copy); `crowds.Step` joined the expected update orders;
  `myco.exports.txt` records the WorldPartition and Crowd public names.
- **Tech demo lightmaps:** f64 world matrices (ADR 0786 T8) changed the bake's input hash by float rounding, so the
  committed bake read as out of date. The same rounding moved the tavern's probe grid 0.5 µm down: its bottom layer sat
  exactly on the floor's top and fell under it (valid probes 600 → 457, two dark). The grid is now 10 cm off the floor
  and ceiling (`tavern.mjs`, prefab size 3.4 m; 706 valid). Rebaked on the new pool (below).
- **Pooled bakes (ADR 0790, owner asked for fast bakes everywhere):** the wasm bake runs on a pool of workers (browser
  Workers, Node worker threads in `tools/bake-lightmaps.mjs`); tiles cross as the core's bytes, one worker stores and
  finishes. The tech demo bakes in 124 s on 32 threads (29 M rays/s; one thread took ~44 min); texels and probes are
  byte-identical to one thread's. The wasm grew to 124,367 B (gate 131 KB).
- **Zero-allocation tests on Node 26:** V8 14 takes thousands of calls to optimise code that Node 22 optimises in
  hundreds, so "best of five" samples never came back empty. `allocationsIn` takes `{ tries, ignore }` and samples again
  until a sample is empty; the zero tests pass `tries: 40`. Real per-frame allocations Node 26 showed, fixed:
  `shadowDepthRange` (a `number | undefined` local, boxed), the partition tick passing the frame time to
  `StreamingSources.update` (now read inside, kept in a Float64Array; `track` takes the matrix and offset), queues'
  `track` (a dispose closure's context made every call), `selectMeshes`' `find` closure, and `normalizeAssetPath`
  slicing a prefixed reference every call (answers kept, cleared at 4096). The slot-override test's Babylon residue
  also lists `applyParallaxOverrides` (Babylon's `expandToProperty` accessors box when V8 doesn't inline it).
- **Node 22:** the mesh feature's frame clock (`tick`) stayed marked for optimisation but never compiled, so the
  interpreter boxed its doubles every frame; it now runs inside `sync`. The mesh-field wasm was rebuilt for the new
  `lb-core` (its source hash covers it; same bytes). The crowds zero-allocation test samples with `tries: 40` like the
  others (it missed under full-suite load).
- **Checks:** full Vitest suite on Node 26 and Node 22; typecheck clean.

## 2026-12-17: Night City at Ultra, 47 -> 34 ms (CPU pass, then the GPU measured whole)

Bench: `?bench=path&size=1920x1080`, Chrome with `--disable-gpu-vsync --disable-frame-rate-limit`, AMD 8060S. A/B
runs load fresh pages alternately from two exports (the first page of a browser is a warm-up and is dropped).

- **CPU pass (merged earlier today):** frame commands write once per frame and defer their copies; per-pass material
  contexts and view values; GI-lit materials without probe copies; replayed draws for refraction and probe-blend
  materials (`keptValues`) and animated materials keep their bundles (ADR 0737); meshes and the GI material feed follow
  a change log; incremental visibility input and planar receivers. About 55 -> 47 ms.
- **The GPU was mismeasured (ADR 0791):** `gpuMs` summed only Babylon's render passes; timing every pass showed 37-40 ms
  of GPU work against the 16-18 reported, and the old per-pass read-back cost about 50 submits a frame. `cpuMs` also
  holds waits on the GPU (960 x 540: 26 -> 15 ms). Frame -> 40 ms with the one-read-back timer.
- **Planar views culled through the oblique far plane:** about 840 draws a frame in the mirrored views -> about 75.
- **Clustered tile mask:** drawn once per camera and frame from the lights reaching the view: 3.1 -> 0.8 ms GPU.
- **Many lights `high` on a 2 x 2 grid** (Unreal's MegaLights budget): GPU 37.6 -> 34.6 ms, frame 35.2 -> 34.1 ms.
- **Tried, no gain:** flushing the command buffer after GI's world update (to start the GPU earlier), the occlusion
  buffer at `low` with 10,000 occluder triangles.
- **Where the frame goes now (GPU, ms):** GI 11 (world 5.8, view 5.4), many lights 6, fog 5.3 (media 2.9, 7 scan
  passes 1.8), virtual shadows 2.7, main pass 2.3, transparent 1.3, upscaler 1.3. Main thread: frame graph 16, renderer
  sync 8, visibility 8 (occlusion raster 3, `fillInput` 2.4), scripts 2.7.
- **Reported, not fixed:** the WebGL2 decal-with-bump shader fails to compile; the clusters station's cluster triangles
  read 0.
- **Checks:** typecheck; Vitest for the touched modules (gpuPassTimer, drawCounter, planar reflections, lighting, many
  lights).

## 2026-12-17: fog column integration and GI on Godot/Lumen budgets (ADR 0792)

Per-kernel GPU timing (each GI kernel in its own pass, a profiling build only) put GI at 10.6 ms at Ultra: screen probe
trace 3.3, voxel relighting 2.8, world probe trace 2.0. Changes: fog integrates each froxel column in one compute pass
(1.8 -> 0.3 ms, Godot's MODE_FOG); voxel relight periods 4/8/16/32 (Godot's default 4; Unreal's surface cache 1/32 a
frame) and one light evaluation for all of a face's reservoirs (2.8 -> 1.3 ms); screen probe rays trace 4 m, not 16,
before the world probes answer (Lumen shortens them, 3.3 -> ~1.75 ms). World probe tracing already matches Unreal's
Epic budget (300 x 32^2 vs 4096 x 64). A/B at Ultra: GPU 34.6 -> 30.3 ms, frame 34.5 -> 33.6 ms; the frame is now
main-thread-bound.

## 2026-12-17: steady frames read only what changed (ADR 0793)

A CPU profile of the main-thread-bound frame put the visibility membership fill (~2.2 ms) and the distance field feed
(~1.5 ms) among the largest per-frame walks, over ~8,800 groups that rarely change. A World transform change log, a
model load counter and `distanceField` as a reported field let both read only what moved or changed (Unreal's dirty
marks). A/B at Ultra: CPU 23.6 -> 22.0 ms, frame 34.4 -> 31.8 ms.

## 2026-12-17: Night City fog samples one jittered point a froxel

Per-pass timing with real names (a profiling build) put the fog's media pass at 2.8 ms: the Fog's default `stable`
sampling (ADR 0677) reads four points a froxel. Unreal reads one jittered point and lets the temporal blend average it;
so does ADR 0677's `jittered`. Night City's scenes now choose it (the engine default stays `stable`): media 2.8 ->
1.05 ms; A/B at Ultra GPU 30.0 -> 28.3 ms, frame 33.0 -> 31.6 ms; screenshots unchanged. Tried and reverted: Ultra's
many-lights volume at 1 sample a froxel (-0.2 ms only).

## 2026-12-17: virtual shadow compose pages cull only the movers (ADR 0794)

A Chrome trace showed the main thread busy the whole frame (~33 ms; `cpuMs` reads 22), so the Ultra frame is
main-thread bound; GPU work continued anyway. VSM per-view work timed kernel by kernel: `CULL` 1.16 of 1.37 ms, most
of it every caster tested against every compose page though only movers take one. `CULL_MOVERS` walks the movers'
ids: the view's page work 1.37 -> 0.23 ms, GPU sum 28.1 -> 27.2 ms. Tried and dropped: planar views without MSAA
(GPU unchanged).

## 2026-12-18: occlusion on a worker, one frame behind (ADR 0795)

The visibility stage takes about 8 ms of the main thread at Ultra; the occlusion core's raster and tests are 2.5 ms
of it and need nothing from the World. A playing World now sends them to a module Worker (arrays transferred) and
applies last frame's answer, as Unreal's software occlusion does. A/B: frame 32.4 -> 30.1 ms, GPU unchanged, the same
~1037 groups occluded. Selection and membership stay on the main thread.

## 2026-12-18: main thread measured again; probe-reflecting renderers steady (ADR 0796)

CPU profiles undercount the main thread by about 16%, spread evenly (`(program)` samples are sampler gaps): wall-clock
phase timing (temporary, not committed) gave update 2.3, visibility 4.3, sync 7.6 and render 17.4 ms of a 32.7 ms
frame; GC 0.1 ms, WebGPU calls 2.8 ms. 720 renderers reflecting a probe were checked every quiet sync: now steady, as
Unreal caches a primitive's reflection capture. Fog parsed its built-in graph every frame: now once. A/B: frame 30.2
-> 28.9 ms. Light sync push-model left for its own record (Light fields aren't reporting accessors).

## 2026-12-18: froxels pick lights from a volume grid; GI light grid culls by block (ADR 0797)

Per-kernel GPU timing at Ultra (27 ms): GI world 3.9 (probe trace 2.0, voxel light 1.3, light grid 0.5), GI view 3.7
(screen probe trace 1.75), many lights 5.6 (sampling 1.6, denoise 1.5, shade 1.3, volume 1.3), main pass 3.0. The
froxel volume walked the whole table with a stride; it now picks from its own 8³-froxel light grid, as Unreal's
froxels pick from their light grid cell: 1.26 -> 0.30 ms, and the fog near lights is no longer blotchy (it matches
the stride-1 reference). GI's light grid culls by 4³ block first: 0.50 -> 0.11 ms. A/B: GPU 26.9 -> 26.0 ms; the frame
(~28.5 ms) is main-thread bound again. Tried and dropped: Unreal's 4 spatial denoise taps (-0.1 ms only).

## 2026-12-18: lights report their changes (ADR 0798)

CPU left after 0797: render ~17 ms (draw recording 6.6, extra views 3.1), sync ~6 (lights 1.65), visibility ~4
(occlusion gather 1.9). Lights now report field writes (accessors, as Unreal's `MarkRenderStateDirty`); the rig
re-mirrors a point, spot or area light only when its version, node, colour, state or the rig's epoch changed. A/B:
CPU 21.4 -> 20.8 ms, frame 28.7 -> 28.0 ms.

## 2026-12-18: LOD groups report their changes (ADR 0799)

A fresh profile: the membership fill re-read every `LODGroup`'s settings each steady frame (~1 ms, half of it explicit
levels). They now report writes to `LODGroup._changes` (in-place edits of `levels` need an assignment, as Unity's
`SetLODs`). Draw stamps read a geometry's buffers by index rather than `for…in`. A/B: frame 29.8 -> 29.3 ms.

## 2026-12-18: occlusion keeps which groups can be hidden (ADR 0800)

The occludee gather walked every member of every group each run (~0.66 ms). It keeps a flag per group, updated from
`MeshRenderer._changes` (`occlusion` is now an accessor). A/B: frame 27.6 -> 27.3 ms, GPU 25.7 ms: the frame is within
~1.6 ms of the GPU. Not done: the planar receiver flags (~0.6 ms, a walk of every Babylon mesh with no change signal
to read) and moving the occluder gather into the worker (it would need a mirror of the scene there).

## 2026-12-18: dependent planar views, flat scatter, kept occluders (ADR 0801)

Planar views take their camera's levels (Unreal's dependent views); results scatter from flat per-member arrays;
occluder facts skip `Assets.get` between changes; the worker keeps occluders by id. A/B: frame 27.7 -> 26.0 ms, GPU
25.6 ms: GPU-bound now.

## 2026-12-18: what CPU occlusion still buys, and what was left

Measured Ultra with the CPU occlusion off (the GPU depth test of ADR 0740 still culls batched instances): CPU 20.4 ->
25.1 ms, GPU 25.6 -> 25.9 ms. The CPU raster culls the draws the GPU test can't reach, which saves far more draw
recording than its gather costs. Replacing it with a GPU depth-pyramid test read back a frame late would add GPU time
to a frame that is now GPU-bound, to remove ~1 ms of CPU the GPU already hides: not built. Merging static props into
bigger HLOD groups (fewer per-group walks) is likewise CPU-only and left for when the CPU is the limit again.

## 2026-12-18: GPU breakdown at Ultra, and what the knobs buy

Kernel passes are now labelled (`GpuKernel` passes its spec's label), so captures and timestamp queries name them.
Ultra, Night City path, 1920 × 1080, GPU 26.0 ms: GI 7.5 (world probe trace 2.0, voxel lighting 1.5, screen probe
trace 1.7, gather 1.3), many lights 5.5 (sampling 1.6, denoise 1.5, shade 1.3, grid 0.55), opaque 1.9, transparent
1.2, fog 1.8, planar views 1.6 + their tile masks 0.5, TAA 1.2, SSAO 0.9. Measured, not taken: 8 × 8 tile thread
order in the many-lights screen kernels (no gain: they are ALU-bound); grid candidates 32 -> 16 (-0.55 ms); voxel
relight every 8/16/32/32 frames (-0.4 ms); spatial taps 12 -> 8 (-0.06 ms); voxel lights 4 -> 2 (-0.1 ms). Each
pass costs about what its Unreal or Godot counterpart does; larger cuts are quality choices for the owner.

## 2026-12-18: same-image GPU work only (owner: no quality trade-offs)

GI voxel faces relight in blocks of 4,096 neighbours (ADR 0802): voxelLight 1.51 -> 1.26 ms, same faces, same rate.
Checked and found nothing to cut without changing the image: the main view's light tile mask (the lit, blended
holograms and the transparent queue read it; planar views draw with the clustered loop), and world probes in empty
space (far probes already trace one frame in four, probes stuck in geometry are skipped).

## 2026-12-18: Godot and Unreal compared, same-image only

Read Godot master's renderer_rd (fog, SDFGI, cluster builder, forward clustered, TAA, SSAO) and Unreal's Lumen,
MegaLights, TSR docs and talks. Already here: one candidate loop feeding every reservoir, spatial filtering only on
young or noisy history, the fog's empty-froxel early-out and per-column integration, light and probe updates spread
over frames, far probes one frame in four. The owner's adapter (RDNA 3.5) has `shader-f16` and `subgroups`.
Left, each exact and each sizeable: (1) trace only world probes a reader used last frame (Lumen's radiance cache
marking; needs every probe reader to mark), (2) compact unfinished rays between the screen and field traces and
dispatch indirectly (Lumen), (3) shared-memory neighbourhoods in the many-lights temporal filter and TAA (TSR, Godot's
taa_resolve), (4) 16-bit maths for colour, weights and clamps (TSR's 16-bit VALU; near-exact, not exact). Not useful
here: Godot's subgroup-merged tile atomics (our mask has one raster pixel a tile, so a wave's lanes never share one).

## 2026-12-18: the three same-image candidates, tried

- Shared-memory 3 × 3 neighbourhood in the many-lights temporal filter: 1.53 -> 1.49 ms, not kept. The temporal
  filter alone is 0.89 ms and reads ~170 bytes a pixel: it is bound by memory traffic, which the cache already serves;
  TAA's fragment passes would gain less. Not built.
- Reading GI's counters for ray compaction found the field had no inside (ADR 0803): no radiance ray hit anything.
  Fixed. Now a screen probe's rays end about 9 % on screen, 9 % in the field, 79 % at the world probes, 3 % at the
  sky, every lane doing the same screen-then-field walk: little divergence for compaction to remove. Not built.
- Tracing only the world probes a reader used: voxel lighting reads the probes beside every lit face in the clipmap,
  so the probes near surfaces are all used; far probes already trace one frame in four and probes in walls are skipped
  (about 700 of the 4,096 a frame). Not built.
- Still open, optional: 16-bit maths (near-exact).

## 2026-12-18: GI updates what was read (ADR 0804)

Owner: light a few frames old where nothing read it is fine. Lumen-style feedback: readers stamp the voxels and
probes they read; what nothing read in 64 frames relights on one turn in 8 (voxels) or after 128 frames (probes).
89 % of the faces whose turn came were unread. Ultra, Night City, three runs against a control build: voxel
lighting 1.2 -> 0.85 ms, world-probe trace 1.75 -> 1.22 ms, frame 25.7 -> 24.9 ms; screenshots match. Probes in
the two near clipmaps count as read for the fog and blended draws (0.3 ms of the probe saving left on the table).

## 2026-12-18: trace split and fused filters, tried

- Screen-probe trace split as Lumen splits its tracing (choose rays; trace, a ray a thread with nothing else live;
  resolve the texels), so the trace kernel holds only the trace's registers. Three kernels: 0.22 + 1.59 + 0.19 =
  2.00 ms; choose, then trace and resolve together: 0.22 + 1.69 = 1.91 ms; one kernel as built: 1.89 ms. At Ultra
  every lane already traces (64 rays, 64 threads) and the trace's own registers set the occupancy: not kept.
- Many-lights filters tiled and fused: the temporal filter reads and writes about 88 unique bytes a pixel (raw,
  surface, velocity, history and geometry, both written back): 180 MB a frame at 1080p, its 0.89 ms at about
  200 GB/s. Shared memory saves only repeated reads, which the cache already serves (measured: -0.04 ms); the
  spatial taps reach 4-8 pixels, so fusing it into the temporal tile would recompute more than it saves. Not built.

## 2026-12-18: the probe volumes' readers mark their views (ADR 0805)

GI is told the cameras' side planes; a probe within a cell of a camera's view counts as in use, so the two near probe
clipmaps no longer do by themselves. World-probe trace 1.22 -> 1.01 ms, frame 24.9 -> 24.7 ms; screenshots match.

## 2026-12-18: 16-bit maths, sized before building

The many-lights sampling kernel with every light's importance maths replaced by a constant (the light records still
read): 1.61 -> 1.40 ms. The maths 16-bit floats could speed up is at most 0.2 ms of it; the rest is reading light
records, lists and samples. Halving that maths' cost would save under 0.1 ms, and the importance's range (inverse
square falloff, pre-exposed) overflows half floats near a light. The shade kernel's GGX terms cancel catastrophically
in half floats at low roughness, which would change mirror-like highlights. GI's traces wait on 3D texture reads.
Not built.

## 2026-12-18: skinning dispatches once a frame (ADR 0806)

The 2.2 ms of unlabelled compute, labelled: skinning's batch pass 0.65 ms, virtual shadow maps 0.49 (project) +
0.60 (three passes), colour history 0.14, particle sort 0.04, the rest 0.25. Skinning ran one dispatch per mesh
(250 walkers of 370 vertices); an eighth of the vertices in the same 250 dispatches still took 0.60 ms, so each
dispatch waited out its memory latency in turn. Batched as Unity's batched GPU skinning: shared tables, every
output a range of one buffer, one dispatch a frame. Skinning 0.65 -> 0.02 ms, frame about 24.6 -> 23.9 ms;
walkers draw as before.

## 2026-12-18: small dispatches audited; single-pass mip chains, tried

Every compute pass counted over 270 frames: about 104 dispatches a frame, none of them many small independent ones
like skinning was. The chains left depend on the step before (virtual shadow maps: about 20 dispatches, 0.6 ms) or are
large (many-lights grid). The three mip chains were built as single-pass downsamplers (Unreal's HZB, AMD's SPD): the
depth pyramid in two dispatches (16 × 16 tiles reduced in shared memory, then one workgroup for the top), the depth
chain in one (a workgroup a grid tile), the GI colour mips in two (levels 1-3, then 4-5, half floats quantised as
stored). Bit-exact against the old kernels on the GPU, but against a control build: pyramid 0.18 -> 0.18 ms (its
cost is reading the full-resolution depth into level 0), depth chain 0.11 -> 0.10 ms, frame within noise. Not kept.

## 2026-12-18: main thread after the GPU work: draw replay, visibility, light data

Profiled on an unminified player build (about 15 % slower). The frame loop runs about 28 ms of script, and added
main-thread work lengthens the frame by about 0.6 ms a millisecond: CPU and GPU limit it together.

- Draw replay: 429 of about 455 draws a frame already play back their commands. Its checks cost about 3 ms (stamp
  reads half). The 25 that go through Babylon are each pass's view leads (16) and the sky, rain and light proxies.
  Leads played back after a full bind: about 0.1 ms, within noise, since the bind is most of a lead's cost. Not kept
  (it also needed the pass key to name the attachments: a decal draws into the D-buffer and then its resolve).
- Visibility, timed in place: 3.4 ms a frame over three views (selection 1.1, occlusion's main-thread side 1.4, the
  rest spreading groups to slots and counting statistics). Statistics are now counted when asked (the diagnostics),
  and a run no longer clears the slots every member writes: 3.4 -> 3.1 ms. Reading members' group indices from a
  typed array before their records, in occlusion's candidate gather: no change, not kept.
- Clustered light data: once per view (three), 0.42 ms each over 1,521 lights (values 0.08 a view, cull 0.06,
  sort 0.06, slices 0.08, flush 0.05, upload 0.09). A typed stable sort and a copy without subarrays: no change; a
  skip for a camera's second pass in a frame never applies (each view asks once). Not kept.

## 2026-12-19: the golden hour demo's empty gallery, black eaves and mirrored fruit

Reported by the owner in the tech demo (Ultra, WebGPU). Each traced in the editor's Play view by headless Edge.

- **The curio shop's gallery (station 11) drew empty shelves.** Engine: occlusion judged a material asset opaque from
  its alpha mode and colour alone, so the bay window's glass (`shop_window`, physical, `transmission` 1) occluded,
  and every item behind it was culled (they showed with `occlusionCulling` off). Glass and hair no longer occlude;
  a material asset's surface is resolved once, for the renderer and occlusion (`render/materialSurface.ts`).
- **The dirt decals under the eaves drew as black, mirror-smooth boxes.** Engine: on WebGPU, Babylon's prepass copies
  its `fragData` array into the named outputs before `CUSTOM_FRAGMENT_MAIN_END`, so the DBuffer planes the decal
  material wrote there were never output: a multiply decal wrote its own colour with no weight (black) and the
  reflectivity plane's roughness 0 (rainbow reflections of the bunting). The planes are copied again after they are
  written. Every alpha and multiply DBuffer decal on WebGPU had it, the night city's manholes included. The streaks
  now show as authored: faint (opacity 0.6 over a texture whose alpha averages 0.14).
- **The fruit drew smeared, hard-edged copies of their neighbours.** Two causes. Sample data: the lemon's roughness
  map holds roughness in red with green black, and glTF reads green, so the lemons were mirrors; `prepare-assets.mjs`
  copies red into green for it (`redRoughness`) and `models/lemon.glb`'s map was rewritten the same way (its source
  isn't cached here). Engine: SSR weighed a reflection by Schlick's Fresnel towards white, 1 at grazing angles
  whatever the roughness, so a glossy apple's rim became a flat copy of the ground beside the stall; it now takes the
  environment BRDF for the surface's roughness, as Unreal's SSR does. With SSR on, the fruit now looks as with it off,
  less the reflections their roughness gives them.
- **Also tried:** Babylon's roughness blur (`blurDispersionStrength`) and its back-face attenuation (whose WGSL
  doesn't compile in 9.32: `texelFetch` and the GLSL parameter's name): neither changed the fruit once the lemon was
  fixed; not kept.
- **Not adopted: the night city's newer tier fields** (upscaling, planar reflections, cookies, lens flares, virtual
  shadows, many lights, distance-field GI and traced reflections). With them on the tech demo hit engine problems the
  night city (no lightmaps) doesn't: PBR variants with lightmaps, IES and area lights plus many lights, virtual shadows
  or GI declare 17-18 samplers (WebGPU allows 16), so those materials fail to compile; switching `Graphics.
  globalIllumination` off during Play bound null probe-volume textures (`mycoPV1`-`3`) and drew black; switching
  `virtualShadows` and `manyLights` off drew the village in shadow. GI on also looked flatter than the 4-bounce
  lightmaps. The tiers stay as they were until those are fixed.
- **Environment, not engine:** this worktree's `node_modules` lacked the Babylon patch, which showed as 17-18 sampler
  and "vertex attribute slot not present" errors on every PBR draw; `npm install` then `npx patch-package` fixed it.

## 2026-12-19: the golden hour demo under the night city's tiers

Four engine bugs the tech demo (lightmaps, IES, area lights, probe volumes) hit with the night city's newer tier fields.

- **Materials past 16 samplers didn't draw.** Babylon's WGSL declares a sampler beside every texture and builds the
  pipeline layout from the declarations, so textures read only with `textureLoad` (the many-lights and GI view inputs)
  still took one of a stage's 16. The Babylon patch now drops a sampler the stage never reads
  (`MycoDropUnusedSamplers`, as a compiler drops unused resources before D3D reflection gives Unreal its layout), the
  area lights' two LTC tables share one sampler (`MycoShareShadowSamplers`, both bilinear and clamped), and the four
  probe-volume slots share the first's sampler in WGSL (baked and GI volumes are all bilinear and clamped). A blended,
  shadowed, area-lit glass inside four GI clipmaps went from 18 to about 14. Tests: `webgpuSamplers.test.ts`.
- **GI off during Play drew black.** A draw compiled for four volumes bound nothing in slots 2-4 once the scene had
  one, so Babylon reused its cached bind group, which held GI's disposed clipmaps; every submit using it failed (the
  VSM page generator's render bundles included). Every slot a draw compiled in is now bound: the scene's volumes, then
  a volume of no size and weight 0 (`probeVolumePlugin.ts`). Test: `probeVolumeShader.test.ts`.
- **Virtual shadows and many lights off drew the village in shadow.** The same sampler failures (the shadowed
  variants compiled past 16); fixed by the first item, checked on the market view.
- **GI looked flatter than the 4-bounce lightmaps.** The screen gather evaluated each probe's diffuse as L1 SH, which
  can't hold a low sun's sky: a wall turned 90° from a golden-hour sun got about three times the integral of its
  probe's 64 directions, the ground got light from below, and the shaded fronts were lifted. Each screen probe now has
  an octahedral irradiance map (8 × 8 with a border, the 64 directions integrated against each texel's direction, read
  bilinearly at the normal), Lumen's default `IrradianceFormat` (Lumen takes 6 × 6; 8 costs microseconds and cuts the error
  on the terminator by a third). Faces turned from the sun now darken toward the lightmaps. Test: `gatherRules.test.ts`.
  *Left:* walls in deep shade facing open sky are still brighter under GI than in the lightmaps, which draw them
  nearly black; the lightmaps there look too dark rather than GI too bright (a reference comparison would settle it).
- **Adopted:** the tech demo's tiers now take the night city's newer fields tier for tier (`TIER_RENDERING` in
  `tools/materials.mjs`; Cinematic is Ultra with full-resolution planar reflections and 64 cookie lights). Played in
  headless Edge on Ultra with them: no sampler, null-binding or submit errors, GI on and off during Play, and virtual
  shadows with many lights off.

