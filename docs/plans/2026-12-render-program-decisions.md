# Render program: decision log

## Summary for the owner

Everything is on `claude/serene-archimedes-d4piom`; nothing is merged to master (your instruction). Progress per
milestone is in the plan (`2026-12-render-program.md`) and the build log (`-log.md`).

- **On the branch now:**
  - ADRs 0779–0786 (render queues, upscaling and the benchmark, GPU clusters, virtual shadow maps, many lights, dynamic
    GI, the HDRP gaps, world scale), all accepted under your "I trust you" (D1–D12).
  - M1 wave 1: one surface description (`opaque`/`cutout`/`transparent`, blend, depth prepass, priority, sorting
    offset) resolved in one module; every queue decision goes through `render/babylon/queues.ts` (a guard test keeps
    it there); Godot's queue sort.
  - The night-city sample (`samples/nightcity`) and its benchmark: frame stats (`Graphics.frameStats`), the in-game
    stats overlay, the bench scripts, the runner and the comparer; a software baseline.
- **Also merged:**
  - M1 wave 2, the pass order. Sky last, decals in their own pass, a scene-colour copy and a transmissive queue: glass
    and graph Refraction outputs refract. Transparents that ask for it draw a depth prepass.
  - M2 waves 1 and 2: the FSR 2.2 port in the frame (it replaces TAA on TAA cameras), the dynamic-resolution
    controller, GPU timing on demand, mip bias, viewport-aware AO/SSGI/fog, the player's upscaling setting
    (`Graphics.upscaling`, saved) and sharpening.
  - M3 waves 1 and part of 2, GPU clusters: builder, pages and BVH, file format, GPU pool and tables, culling kernels,
    pulled vertex inputs (a Babylon patch), the baked `.mycoclusters` file, the import switch, counters. Not drawn yet.
  - M7 wave 1: planar reflection maths, light cookies and their atlas, disc and tube area lights, lens-flare assets,
    Panini, film grain, diffusion profiles, the decal buffer packing.
  - Two WebGL2 breaks that the merges introduced were found by the e2e run and fixed, each with a guard (log).
  - M1 complete except LOD fade in shadows (moved into M3's shadow task): fog once per pixel, graph cutouts in shadows,
    water casts none (D21).
  - M3 wave 2: clusters draw in the game view on WebGPU (not yet run on a real GPU).
  - M7 wave 1 complete: settings, components, the baker's disc and tube lights; lumen area lights now give their
    stated power for every shape.
  - M2 wave 3: dynamic resolution on, auto quality, the upscaling e2e spec. M3 wave 3 so far: two-phase occlusion,
    LOD fade in shadows, cluster shadows in the sun's cascades.
  - M7 wave 2 so far: frame contracts, light cookies, disc and tube area lights, DBuffer decals (decals change
    albedo, normal, roughness and AO before lighting), planar reflections. All unit-tested in both shader languages;
    none run on a real GPU yet. One real-device bug was caught at merge: disc and tube lights' shader hook matched only
    the spelling used without uniform buffers (fixed, log).
- **Running:** M7 post effects (Panini, lens flares, screen-space flares, grain) and diffusion profiles; M3's cluster
  debug views (cluster, triangle and LOD-level colours in the editor).
- **Decisions to glance at:** D28–D32 (point-cookie panorama, cookie priority, decal normals only with a normal map,
  DBuffer only while decals draw, planar views' shared scale and box mips).
- **Your first GPU results (2026-12-16, AMD 8060S):** the spike kit says the new shadow, lighting and GI designs
  fit the High tier's 8 ms (D33; per-choice entries D34–D39). The bench says the game is **CPU-bound**: the main
  thread takes 60 ms a frame against the GPU's 24 ms, about 15 fps at Ultra 1440p native (D40). A profiling task is
  on it.
- **Needs you:**
  1. **One more laptop run once the CPU fix lands:** the bench at High with upscaling, with `--cpu-profile` (the
     command is in the log when it lands). It settles High's budget and checks the CPU fix on your machine.
  2. D12's first point (double-precision core positions) is the one call that changes the engine's core data. It's
     accepted but not built (M8 wave 1), so a "no" costs nothing yet.
- **Biggest calls so far:** D1–D12 below.

### Running the benchmark on your laptop

From the repository root on this branch, after `npm ci`:
1. `node tools/nightcity-bench/run.mjs --open --update-baseline`. This exports the night city, opens it in your
   installed Chrome on the GPU at 2560×1440, flies the camera path and writes
   `bench/nightcity/baseline-<your GPU>.json`. Later runs without `--update-baseline` compare against it and exit 1
   on a regression.
2. Options:
   - `--browser msedge` uses Edge.
   - `--tier Ultra` (or `Low`, `Medium`, `High`) picks a quality tier.
   - `--size 1920x1080` sets the resolution.
   - `--sample techdemo` benches the tech demo instead.
   - `--serve` only serves the page and prints an address to open in any browser; the page sends its report back.
3. Send back the printed report, or commit the baseline file. The first lines give CPU and GPU ms (p50/p95), draws and
   triangles.

In the editor, the Stats toggle on the play bar shows the same numbers live during Play.

### Running the GPU spike kit on your laptop (3–5 minutes)

`npm run spikes:g0` (or `node tools/g0-spikes/run.mjs`). It opens Chrome with WebGPU (Edge, then Playwright's
Chromium if Chrome is missing) and runs 11 micro-benchmarks: indirect draws, cluster draws, overshading, depth pyramid,
virtual shadow pages, light grids, screen traces, distance-field writes and rays, and post effects. Then it writes
`spikes/g0/results/<date>-<GPU>.json`. **Send that file back:** it decides whether the GPU-culling, shadow, lighting
and GI designs (ADRs 0781–0784) fit the High tier's 8 ms (D10). If it reopens with a window, keep that window in
front. For Safari or Firefox, use `--serve`, open the printed address, and press "Copy report JSON".

- **Proposal (public API, needs a yes):** `Graphics.clusters: boolean` (get/set, default true), the A/B switch for cluster
  meshes. Built as internal `Graphics._clusters`; making it public needs an ADR line in 0781.

## Decisions

1. **D1. ADR 0779 accepted by the coordinator** (2026-12-16), under the owner's "build it all … I trust you to make
   decisions".
   - *Why:* it is the frame's foundation; every later milestone adds passes to it.
   - *Revert:* set ADR 0779 back to Proposed.
2. **D2. Godot 4 Forward+ is the reference for frame structure; Unreal's papers and docs for the Unreal-class systems
   (M3–M6).**
   - *Why:* Godot is MIT, so its code can be read and ported. Unreal's source is under Epic's EULA, so it is used for
     ideas only.
   - *Revert:* n/a.
3. **D3. Program order: queues, then upscaling and the benchmark, then GPU-driven geometry, virtual shadow maps, many
   lights, dynamic GI, the HDRP gaps, world scale.**
   - *Why:* upscaling and GPU culling buy the frame time that everything after them spends.
   - *Revert:* reorder the plan's table.
4. **D4. ADR 0780 accepted** (temporal upscaling as an FSR 2.2 port, dynamic resolution, the night-city benchmark).
   *Why:* upscaling is the largest frame-time lever; the benchmark is the program's gate. *Revert:* set 0780 to Proposed.
5. **D5. Mip bias 0 at Native AA, FSR 2's `log2(ratio) − 1` while upscaling** (the designer proposed −1 at native too).
   *Why:* −1 at native sharpens textures beyond today's TAA look and can shimmer, with no resolution to recover.
   *Revert:* the bias line in ADR 0780's mode section.
6. **D6. The benchmark (0780 wave 1 D, E, F) is built before M1 wave 2**, so the owner can measure on 2026-12-17.
   *Why:* the owner asked to measure tomorrow; the bench only needs frame stats, the sample and the harness.
   *Revert:* n/a.
7. **D7. ADR 0781 accepted as designed** (on Fable): forward bins rather than a visibility buffer, pixel error measured
   at internal resolution, clusters opt-in per model with classic LOD levels kept, a TypeScript builder with one vendored
   meshoptimizer file, `indirect-first-instance` required, skinning and morphs out of scope, uncompressed vertices first.
   *Why:* each one is measured or reasoned in the record and has a gate to revisit it (wave-0 spikes, G0).
   *Revert:* set 0781 to Proposed; nothing is built yet.
8. **D8. ADR 0782 accepted as designed:** virtual shadow maps on WebGPU (16k levels in 128² pages, one cached pool,
   SMRT soft shadows replacing PCSS there, up to 16 shadowed local lights per camera), cascades kept on WebGL2; Sundial
   (MIT) is a reference, not a dependency. Default tiers: Low off, Medium to Ultra on.
   *Why:* Unreal's shape, with the texel argument for 16k levels made in the record; the cache generalises ADR 0741.
   *Revert:* set 0782 to Proposed; nothing is built yet.
9. **D9. ADR 0783 accepted as designed** (on Fable): a light pre-pass of per-pixel stochastic samples with traced
   visibility; visible light lists rather than ReSTIR reservoirs unless spike S4 says otherwise; unknown rays count as lit
   before M6; new `Light.shadowMethod` and tier field `manyLights` (High `medium`, Ultra `high`); the sun stays on 0782.
   *Why:* MegaLights' published shape and its case against ReSTIR; the forward clustered path stays for what can't be
   screen-sampled. *Revert:* set 0783 to Proposed; nothing is built yet.
10. **D10. ADR 0784 accepted as designed** (on Fable): Lumen's software path (mesh SDFs from a Rust core, 4 global
   clipmaps, voxel hit lighting, world probes, screen probes, field-traced reflections); GI on means lightmaps and baked
   probes aren't read (per-scene `baked` opt-out); mesh fields on by default for static models.
   **Program frame-budget gate (new):** the designs add up to 11–13 ms at High (0782 2.2 + 0783 5.0 + 0784 3.8–5.8)
   before geometry, shading and post. Each record's G0 measures its share on the owner's machine; if the three exceed
   8 ms at High (960p internal, 60 fps target), the High tier steps down first: GI `low` (probes only), many lights
   `low`, and only then fewer shadow pages. Ultra keeps the full set.
   *Why:* Cyberpunk-class High means 60 fps on a mid GPU; the designs were each budgeted alone.
   *Revert:* set 0784 to Proposed; drop the gate line.
11. **D11. ADR 0785 accepted as designed:** planar reflections ranked above SSR and traced rays where they apply
   (HDRP ranks SSR first; a planar view is exact, so it should win where present); a DBuffer pre-pass for decals rather
   than Godot's clustered decals; additive decals become emissive; 8-bit sRGB cookie atlas; disc lights in real time;
   16 diffusion profiles. *Why:* reasons in each §; the DBuffer also closes audit #3. *Revert:* set 0785 to Proposed.
12. **D12. ADR 0786 accepted as designed:** world partition (static rows that never become entities, actor
   fragments, 128/320/256 m defaults, generated not committed), HLOD layers, **double-precision core positions**
   (`tPos`/`tWorld` become `Float64Array`; public API unchanged) with a render origin snapped to 1,024 m,
   single-precision physics within ±4 km, client-local crowds simulated in TypeScript.
   *Why:* Unreal's Large World Coordinates are doubles too; an 8 km single-precision cap doesn't fit a Cyberpunk-scale
   city. *Revert:* set 0786 to Proposed; nothing is built until M8 wave 1 (after M3 wave 3 and M4 wave 2).
13. **D13. The FSR 2.2 port keeps FSR's own choices where ADR 0780's text differs** (M2 wave 1):
   - 3×3 Lanczos taps, not 16.
   - The masks target is RGBA8, with a third channel for the accumulation mask.
   - A 4-frame luma history target, for luma instability.
   - The history's alpha holds FSR 2.2's temporal reactive factor.
   *Why:* FSR 2.2's shipped shaders do it this way. The extra targets still fit WebGL2's 4 draw buffers.
   *Revert:* per item in `upscalerShaders.ts`. The record gets an "As built" note at M2's end.
14. **D14. GPU timing runs only while someone reads `frameStats.gpuMs`, and stays on for 1 s after the last read.**
   *Why:* timestamp queries cost GPU time and stall some drivers. The bench and the Stats overlay read it every
   frame, so it's on when it's watched. The first frames of a read may show NaN.
   *Revert:* set the linger time in `BabylonRenderer.ts` to infinite.
15. **D15. Starting M3 waves 0 and 1 before M1 and M2 finish.** ADR 0781 says to start after them. Its contracts and
   wave 1 (builder, file, pool, kernels, import setting) touch no file M1 or M2 is editing, and it's the longest
   milestone.
   *Why:* time; the record's reason was file overlap (`meshBatches.ts`, `replayedDraws.ts`), which wave 1 doesn't touch.
   *Revert:* n/a. Wave 2, which wires the frame, still waits for M1 and M2.
16. **D16. All glass is transmissive** (M1 wave 2): it refracts the scene-colour copy, so a scene with glass splits the
   render pass and pays for the copy. Godot and HDRP make refraction opt-in.
   *Why:* a city at night is mostly glass, and refraction is the look. Glass with near-zero thickness looks as before.
   The copy costs one blit plus mips per frame with glass in view, about 22 MB at 1080p.
   *Revert:* in `glass.ts`, stamp `transmissive` only when thickness > 0.
17. **D17. `depthPrepass` transparents cast dithered shadows** (alpha as coverage), not a cut at 0.99. Babylon's
   shadow shader can't run the material's alpha.
   *Revert:* skip them in `shadowPasses.ts`, as before.
18. **D18. The M3 cluster builder has no sloppy fallback:** a group that won't drop below 85 % is terminal, as ADR 0781
   §1 says. `clodDefaultConfig` turns the sloppy fallback on. A 1M-triangle sphere had no stuck groups; real scans may.
   *Revert:* add `simplifySloppy` on a stuck group in `build.ts`.
19. **D19. Cookie atlas capacity at the 512² limit is 1, 9 or 49 cookies** (atlas 1024², 2048² or 4096²). Each cookie
   reserves its own 4-texel border, as HDRP's atlas does; smaller cookies fill the leftover strips.
   *Revert:* shared borders in `cookieAtlas.ts` (bleeding between neighbours at low mips).
20. **D20. Upscaler defaults (M2 wave 2):**
   - RCAS sharpening is 0.25 by default (FSR 2's sample default is 0.8, which looks oversharpened next to TAA).
   - Composited overlay cameras keep TAA, because the upscaler's output alpha is 1.
   - `Graphics.upscaling` (ADR 0780 §1.7) is the player's override.
   *Revert:* `DEFAULT_SHARPENING` in `postEffects.ts`; `resolveUpscale`'s composited rule.
21. **D21. Water receives shadows and casts none, opaque or transparent** (M1 wave 3).
    - *Why:* its waves move in the vertex shader and a caster would redraw cached cascades every frame (ADR 0741);
      nothing is visible under opaque water. Godot's rule is the same with `cast_shadow` off.
    - *Revert:* `waterFeature.ts`'s caster flag, and its test in `babylonWater.test.ts`.
22. **D22. The dynamic-resolution controller keeps W3-A's vsync hold and probe-with-back-off** when no GPU timer exists.
    - *Why:* without GPU time, a vsync-capped frame looks GPU-bound at every scale. Probing a step up and backing off on
      a miss is feedback, not a model, so it adapts to fast machines (the project's rule).
    - *Revert:* the hold and probe branches in `render/dynamicResolution.ts`.
23. **D23. Auto quality must also step down when the CPU alone misses the budget** (to build in M2 W3-C).
    - *Why:* W3-A steps the tier down only at the resolution floor. A CPU-bound game keeps GPU time low, so the scale
      never reaches the floor and the tier never drops, though a lower tier (draw distance, LOD bias) cuts CPU work.
    - *Revert:* keep W3-A's floor-only rule.
24. **D24. The night city's tiers carry every new field explicitly, with dynamic resolution off.**
    - *Why:* a tier written with a name only loads with the values from before ADRs 0780 and 0785 (every pixel, no
      planar reflections, cookies or lens flare), so the showcase would never show M7. Dynamic resolution is off so the
      bench measures a fixed cost per upscaling mode, as game benchmarks do.
    - *Revert:* `samples/nightcity/project.json`'s tier entries.
25. **D25. The upscaler's reactive composition (G) is written in the geometry pass, not a separate depth-equal pass.**
    - *Why:* the geometry pass already draws every opaque and cutout surface once with the same vertex code and depth;
      writing `Surface.reactive` into its linear-velocity blue costs no extra draw, compile or variant (4 B/px more on
      upscaling cameras, ≈6.5 MB at 1707×960). ADR 0780 §1.4 proposed the separate pass.
    - *Revert:* `reactiveMask.ts`'s `compositionTexture` and the `linearVelocityBlue` point.
26. **D26. M7's planar views run after the geometry pass and the DBuffer, before the render pass** (W2-F).
    - *Why:* graph order; the views read none of the camera's targets.
    - *Revert:* the slot order in `frameGraph.ts`.
27. **D27. Cluster shadow bins for moving casters are allocated up front** (two per surface: still and moving).
    - *Why:* a caster that starts moving never needs a bin mid-frame, so nothing allocates per frame. A bin is a few
      words of arguments per view, so doubling them is cheap next to the cluster buffers.
    - *Revert:* allocate moving bins on demand in `ClusterDraws.acquire`/`settleCasters`.
28. **D28. Point-light cookies from a 2D image are read as an equirectangular panorama** (longitude around +Y from +Z),
    converted to the octahedral atlas layout (W2-B).
    - *Why:* the `cookie` field takes 2D textures only; a panorama is the common authoring form for point gobos.
    - *Revert:* the point branch in `render/lights/cookieTexels.ts`.
29. **D29. Cookie lights over the tier cap keep directional lights first, then the nearest to the camera** (W2-B; the
    ADR says only "nearest first").
    - *Why:* a directional cookie (cloud shadows, a canopy) covers the whole view; dropping it is the most visible loss.
    - *Revert:* the sort in `lighting.ts`'s cookie pick.
30. **D30. A decal writes normals only when it has a normal map** (W2-A).
    - *Why:* otherwise a decal flattens the surface's own bumps; Godot blends no normal without a texture.
    - *Revert:* the `affectsNormal` define in `babylon/decals.ts`.
31. **D31. The DBuffer is allocated only while alpha or multiply decals draw, plus 120 frames** (W2-A). Starting or
    stopping decals rebuilds the frame graph once.
    - *Why:* no memory or bandwidth cost in scenes without decals; the hold stops flicker-rebuilds.
    - *Revert:* `DBufferDecals.request` returns the tint whenever the decals feature is loaded.
32. **D32. Planar views render at the largest live probe's scale for all of a camera's views, ignore dynamic
    resolution, and mip with the GPU's box chain** (W2-C; the ADR asks for a Gaussian blur).
    - *Why:* one atlas, one sampler (WebGL2's 16-sampler limit); Gaussian blur is a follow-up.
    - *Revert:* per-probe scale in `planarReflections.ts`'s `request`.
33. **D33. The program frame-budget gate (D10) passes on the owner's GPU, provisionally** (AMD Radeon 8060S, RDNA 3.5,
    spike kit 2026-12-16, `bench/spikes/2026-12-16-amd-8060s.json`). At High's 1707×960 internal resolution the measured
    pieces sum to about 5.3–7.8 ms against 8 ms:
    - 0782 shadows: page marking 0.13 ms, raster of 256 pages 0.56 ms, compose 0.10 ms; about 0.8–1.0 ms (budget 2.2).
    - 0783 lights: grid, sampling and lists 0.43 ms (520 lights) to 0.55 ms (1,000), hierarchical screen traces
      0.33 ms, 1.6 M field shadow rays 1.1–1.9 ms; about 2.0–2.8 ms (budget 5.0).
    - 0784 GI: not measured whole; its field writes (0.04 ms a scroll step, 0.07 ms for 40 movers) and radiance rays
      (0.1–0.13 ms a batch) sit under the design's figures, so the 2.5–4 ms estimate stands.
    - *So:* no High step-down now. M4, M5 and M6 start with the per-choice entries below. Recheck the sum on the
      integrated passes.
    - *Revert:* apply D10's step-down order.
34. **D34. Shadow pages are marked at stride 2 and clipped by discard, not clip distances** (0782).
    - *Why:* marking costs 0.13 ms at stride 2 against 0.45 ms at stride 1, for 6% fewer pages. Page raster with
      discard is 1.8× faster than with clip distances on RDNA 3.5.
    - *Revert:* the stride and clip constants in 0782's tier table.
35. **D35. Screen traces are hierarchical** (0783).
    - *Why:* 3.5× faster than linear at 16 steps (0.33 against 1.18 ms), with fewer unresolved rays (12% against 52%).
    - *Revert:* the trace mode setting.
36. **D36. The distance field is written by storage writes; High uses 192³ clipmaps, Ultra 256³** (0784).
    - *Why:* render-slice writes are 4× slower for movers. 1.6 M shadow rays cost 1.4 ms at 192³ and 1.9 ms at 256³.
      The sparse page table adds 23%, so it waits until memory needs it.
    - *Revert:* the tier field sizes.
37. **D37. The light grid caps cell lists; High is sized for 1,000 lights, Ultra 2,000** (0783).
    - *Why:* at 4,000 lights 32k cells overflowed and the grid pass took 1.06 ms. 1,000 lights cost 0.55 ms in all.
    - *Revert:* the tier counts.
38. **D38. Clusters keep pulled, unindexed draws, and the culling's indirect dispatches stay few** (0781).
    - *Why:* pulled vertices cost 2× indexed off-screen but the same on-screen (1.50 against 1.47 ms for 2 M
      triangles), as the record accepted. `dispatchIndirect` costs 1.6 µs a command against 0.13 µs for
      `drawIndirect`, so the culling dispatches a few times per level, never per instance. `multiDrawIndirect` gives
      nothing over plain indirect draws, and needs developer flags.
39. **D39. The visibility-buffer gate (0781 §5) is half met; no record is written yet.**
    - `atomic-vec2u-min-max` is exposed in Chrome 159's default flags on this device. That is one device, not "most
      users".
    - 1-pixel triangles overshade 2.8× (2-pixel 2.0×), so the cluster cut's 1-pixel error is the cost to watch on
      the cluster station.
40. **D40. The main thread is the night-city bench's bottleneck** (Ultra, 2560×1440 native, WebGPU).
    - CPU p50 60.2 ms against GPU 24.2 ms; frame 67.5 ms, about 15 fps; 850 draws and 363k triangles p50.
    - A CPU profiling task runs now and adds `--cpu-profile` to the bench.
    - High's 60 fps needs a High run with upscaling before the base scene's GPU cost is judged. An estimate from
      Ultra native puts it near 10–11 ms of GPU before 0782–0784's 5–8 ms, which is over 16.7 ms.
41. **D41. A subsurface sample landing on another profile's pixel contributes the centre's own light × the border
    colour** (W2-E). Black reproduces the old dropping exactly, and face and sclera no longer bleed into each other.
    - *Revert:* the border branch in `subsurfaceShaders.ts`.
42. **D42. `thick` transmission reads the thickness map until shadow maps carry thickness** (W2-E). Babylon's PCF
    maps on WebGL2 can't be read as depth; the VSM pools (M4) can.
    - *Revert:* none needed; it is the fallback the ADR names.
43. **D43. Many lights' screen traces take 12/16/24 hierarchical steps at low/medium/high** (8/8/12 alongside the
    distance field), not the ADR's 16/24/32 (M5 wave 1, from D35).
    - *Why:* hierarchical traces resolve more in fewer steps; 16 steps cost 0.33 ms at 960p.
    - *Revert:* the step counts in `manyLightRules.ts`.
44. **D44. Grid overflow: each cell keeps its first N lights, and cells draw from an index pool of cells × N/2–N
    entries (low 16, medium 24, high 48), filled nearest slab first, so far cells lose lights first** (M5 wave 1).
    - *Why:* a global cap would starve near cells, where errors show; far cells are coarse and dim.
    - *Revert:* `gridMath.ts`'s pool rule.
45. **D45. Many lights is off on Low and Medium by default, `medium` on High, `high` on Ultra.** It needs TAA or the
    upscaler.
    - *Revert:* the tier defaults in `core/graphics.ts`.
46. **D46. VSM page placement, as built in M4 wave 1.**
    - **Placement:**
      - The sun's level uses `floor`, so a texel is ½–1 of the pixel footprint: sharper, at more pages.
      - Coarse pages are `shadowDistance / 3.5` wide, so 8×8 pages reach `shadowDistance` from an off-centre camera.
    - **Per frame:**
      - `pagesPerFrame` applies per view.
      - A dirty-box overflow invalidates every map, which is safe but costly once.
    - **Why:** each is the simplest rule that keeps the shadow correct; budgets get tuned on the bench.
    - *Revert:* the constants in `vsm/rules.ts` and `pageMath.ts`.

47. **D47. Mesh distance fields aren't built at model import until GI reads them** (`BUILD_MESH_FIELDS = false` in
    `models/distanceField/cache.ts`; M6 wave 1). The builder, the `.sdf` format and baked v8 are merged and tested.
    - *Why:* a build takes 4–8 s per 100k-triangle mesh at 64³, and model loading waits for it; nothing reads the
      fields until M6 wave 3.
    - *Revert:* set `BUILD_MESH_FIELDS` to `true` (M6 wave 3 does).
48. **D48. Cluster tier defaults: pixel error 2/1.5/1/1 and pool budget 256/256/512/1024 MB** (M3 wave 4). Pool
    capacity grows lazily up to 4 GB, capped by the device; the tier's MB is the budget, and a mesh is refused only when
    its root pages don't fit.
    - *Why:* Nanite's default is 1 px; lower tiers trade detail for draw and memory; budgets fit the 8060S's shared memory.
    - *Revert:* the tier rows in `core/graphics.ts`.
49. **D49. Quantised cluster vertices: one 21-bit position grid per mesh, 16-bit UVs per cluster** (M3 wave 4).
    Position error ≈ 9.5 µm over 20 m; a UV two clusters share may differ by half a step (below a texel while a
    cluster's UVs span under 64 repeats of a 2048² texture).
    - *Why:* 37% smaller vertex data, crack-free positions.
    - *Revert:* per-mesh UV ranges in `models/clusters/quantize.ts`, or write v1 (still read).
50. **D50. A mesh opened by range draws nothing until its root pages land**, rather than drawing classic meanwhile.
    - *Revert:* draw classic until `streaming` reports the roots resident.
51. **D51. Many lights compiles container lights out of PBR with a `lightSkip` point** (M5 wave 2), not the G0
    fallback of zeroing them; uniforms stay declared. *Revert:* `manyLightsMaterial.ts`'s `lightSkip`.
52. **D52. While the many-lights pass runs, shadow-casting point and spot lights join the container and are traced**,
    with no shadow maps. Extra-lobe materials and ineligible cameras see them unshadowed until the extra-lobe ratio
    lands. *Revert:* `lighting.ts`'s routing keeps shadowed lights out of the container.
53. **D53. Many-lights outputs are `rgba16float`, the shadow ratio in diffuse alpha** (~95 B/px); rg11b10 later.
54. **D54. The global field needs `texture-formats-tier1`;** without it GI and the field views are off with a reason.
55. **D55. The VSM mask is `rgba8unorm`** (a storage texture), **the min/max a storage buffer.**
