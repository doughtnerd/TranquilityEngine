# Tech demo build log ("Golden Hour Harbour")

What was built per milestone of [plan.md](plan.md), what was found, and the reasons for any gate raised. Newest first.

## Impostors and a defect round: shafts, shopfront, foam, rope, clouds, eaves, pier, plaques (2026-12-15)

- **Impostors (ADR 0770):** Unreal's octahedral impostors as a model's last LOD level, baked in the editor (import
  panel: Generate impostor, Bake Impostor). `island_tree_01` is baked (hemisphere, 16 × 16 frames, 2048 px; the bake took
  about 2 minutes). The card is drawn as one renderer, lit as PBR, on WebGPU and WebGL2; its variants are warmed with the
  mesh. The impostor's screen size (a frame's pixels on a 1080-line view) wins over finer mesh levels, as Unreal's
  impostor LOD does (the trees switch at about 260 m). First looks closed the canopies up: a fixed half-coverage
  cutoff on averaged mips makes a sparse canopy solid, and coverage-keeping mips did too. Now each frame bakes at 4×
  and is averaged down, and the card masks coverage with a dither that moves each frame (Unreal's DitherTemporalAA),
  which TAA blends: at 400 m the impostor trees match the meshes. Forced up close they look soft, as impostors do.
- **Tavern shafts** were blocky: the froxel grid was fixed. ADR 0771 sizes it from the view (8 px froxels, 128 slices at
  high), with Unreal's depth distribution and jitter across each froxel. Smooth at high and medium; low is still coarse.
  Not measured: the cost at 1440p high (about 7.4 M froxels, ~300 MB of atlases).
- **Curio shop window (ADR 0778):** blended PBR lost its alpha under physical units, so reflections covered the glass;
  the bay is rebuilt as a shopfront (fascia, sign, pilasters, brick riser). The interior reads dark from outside: its probe
  (`scenes/main.probes/curio_shop.env`) needs a rebake.
- **Shore foam (ADR 0772)** is born at the run-up front and decays behind it, with drifting grain: it moves with the swash.
- **Crane rope (ADR 0773):** two-sided lighting flipped its normal as it swayed; now steady over frames.
- **Clouds (ADR 0774):** the layer's coverage cut away all the noise below about 0.2, so nothing drew. Coverage is now the
  share of the shell holding cloud; the sky is retuned (0.4 coverage). Separate issue: stars show at golden hour.
- **Eave streaks (ADR 0775):** the wall lay on the decal box's face (depth flicker); projectors fade raggedly at their
  edges and the stains multiply. No rectangles or odd colour near or far.
- **Pier vanishing and shifting (ADR 0776):** a node-space mesh kept its LOD levels and bounds in model space. Fixed.
- **Plaques at a distance (ADR 0777):** the canvas draws with a depth bias in depth steps; steady at 200 m.
- **Checked by eye on WebGPU:** all the above. **On WebGL2:** tavern, impostor trees, shopfront; no shader errors.
- **Size tripwire 60 → 75 MB:** the folder is now 64 MB; the tree's impostor atlases are 13.9 MB of PNG (colour
  5.9 MB, normal and depth 8.0 MB; the dilated fill and depth noise don't compress). A lossy format would shrink them
  but would blur coverage and depth; raised rather than trading the impostor's quality (CLAUDE.md: gates are tripwires).
- `techdemoLightmaps` "has an entry for exactly the scene's static renderers" fails, as on master.

## Check round: swash, roofs, hair glint (2026-12-15)

- **Swash** read as an opaque pale plate: three foams each covered the whole run-up sheet. ADR 0768 narrows the lace,
  keeps contact foam off the bed and fades shore-line foam up the beach. Blue water now runs up with a thin lace.
- **Harbour master's office and the keeper's cottage** showed a dark diamond (triangle) at each gable: a single roof
  cube turned 45° overhung the end walls. Both now have a plaster gable inside the walls and two roof slabs, as the
  village houses do (`tools/office.mjs`, `tools/lighthouse.mjs`, prefabs edited to match).
- **Hair's pale blotches** on the sunlit back of the head were the low sun's R glint on the noisy flow, not a pipeline
  fault (same on WebGL2; transmission and the environment change little). `c_hair` primary roughness 0.3 → 0.6.
- **Blended built-in materials** get dilated colour mips too (0766's open item).
- **Checked, no change:** plaques stable at distance; tavern walls clean; the tavern floor's bright streak is the
  sunlit window in the polished floor (clearcoat, SSR), as designed. WebGL2: water, skin, hair, office and tavern
  render with no errors.

## Skin and hair (2026-12-15)

ADR 0767, amending 0691:

- **Skin** was far too red: Babylon's translucency dims the front light by `1 − translucencyIntensity` and adds the
  environment through the skin. Skin now keeps the whole front light and adds only lights' back-light (Unreal's
  subsurface profile). Two new PBR points switch the environment part. Seen natural from the front and from behind.
- **Hair's pale sheet** beyond the scalp was volumetric fog: the prepass left the material's `disableDepthWrite` set
  after the render pass, so the next geometry pass skipped that hair and the fog read sky depth there. Depth writes now
  go off on the engine per draw and come back on unbind. Hair's hashed threshold is centred on its cutoff, and hair
  draws with invariant positions.

Not checked: WebGL2. Seen but not changed: pale, mottled highlights on the top of the hair against the low sun.

## Bug round: glass, parallax, swash, signs, hair, bunting (2026-12-15)

Ten reported bugs, five agents on disjoint files plus fixes here (ADR 0762 to 0766):

- **Glass** (0764): transmission draws as thin, blended glass with reflections over it; windows show what is behind
  them. Shader graphs with a Transmission input do the same, per pixel.
- **Walls, roofs, paving** (0763): parallax is capped and fades at grazing angles and with distance. The streaks ("dirt
  lines", smeared roofs, stretched paving) came from sampling the composed normal + height map as a render target on
  WebGPU at lower mips; the map is now read back into an ordinary texture at load. Seen clean on the walls.
- **Swash** (0765): waves run up the shore and drain back; buoyancy follows the same height.
- **Signs, plaques, the harbour board** (0766, 0762): world canvases build linear mips in a worker and use the tier's
  anisotropy; the board faces the yard and its texts fit. SSGI and SSR light the opaque scene before transparent
  surfaces, and SSGI's gathered light is capped, which took the blue and yellow blobs off the board.
- **Hair** (0766): transparent texels take their neighbours' colour (no white or black halo). A pale sheet beyond the
  scalp still shows; the hashed threshold ignores `alphaCutoff` (ADR 0691).
- **Bunting:** only the first of the four lines had its material; the others drew Babylon's default white (the pale
  bands). Every mesh on a shared look now takes its material (`dynamicMeshes.ts`). The lines face sideways
  (`transformZ`), so the pennants hang down from either side.

Found, not fixed: skin is far too red (`skinMaterial.ts` maps translucency 0.7 to Babylon's `translucencyIntensity`,
which dims the front lighting by 0.3 and adds red back-light); blended built-in materials don't ask for dilation yet.
Not checked on a GPU: the run-up at a beach, tavern speckles, distant plaque flicker, WebGL2.

## Cutout and plant follow-ups (2026-12-15)

The open items of ADR 0760 and 0761, built by two agents on disjoint files and merged here:

- Plants warm their pipelines at load (main, geometry and shadow passes); the scene load no longer reaches its 15 s
  shader deadline.
- The sway is in the motion vectors (last frame's time and wind place the previous position).
- A plant's material copy is rebuilt when its material, model or textures change; copies keep the engine's plugins,
  and a shader graph's material copies with its graph, so graph plants fade and sway.
- Graph alpha clips use the cut-out modes and their alpha textures get coverage mips; cut-out textures survive a WebGL
  context loss; a material that stops being hair gets the cut-out test back.

Seen: WebGL2 (TAA and MSAA) matches WebGPU; MSAA on WebGPU; grass by the village steps. The meadow measured 3–4 ms of CPU
with plants on against off (noisy run; the terrain feature's sync is 0.2 ms).

## Cutouts and the meadow: coverage mips, grass, plants and a sea breeze (2026-12-15)

ADR 0760 (cutouts keep their coverage) and ADR 0761 (terrain layers grow grass and plants) built, then checked in the
demo on WebGPU at Cinematic:

- **The island tree was bare even up close.** Not the mips: meshopt's simplifier (with Prune) deleted whole leaf cards
  to reach the triangle budget. `prepare-assets.mjs` now thins a surface listed in `cards` by whole card (a fixed hash,
  kept cards grown by up to 1/√keep, as SpeedTree does); the tree is 138k triangles with its leaves' real alpha.
- **The terrain drew only its coarsest patch in a game.** The renderer set the main view after the content phase, where
  the terrain picks its patches and grows its details; it now sets it before too (`BabylonRenderer.resolveView`).
  124 patches instead of 1.
- **No grass drawn**, three causes: chunk bounds stayed at their local place (frozen bounds need the world matrix),
  so every chunk was culled; the grass chunks shared one `Geometry`, where Babylon keeps thin-instance buffers, so they
  overwrote each other's and a chunk drew past its buffer (WebGPU dropped the pass: a black frame); and each chunk now
  hands Babylon its previous matrices (the plants don't move) instead of a copy after every draw.
- **Plants as packs.** Poly Haven's grass, flower, fern and shrub files hold a row of variants: a detail naming the file
  drew all of them at each instance (17 meshes for the grass). Each detail now names one variant (`#mesh`, node space).
  The sorrel (one plant in eleven parts, eleven draws per chunk) was dropped.
- **Cost.** Detail draws aren't replayed and bind in full, about 40 µs of CPU each, two passes. With 6 model kinds plus
  the grass, the meadow costs about 2–4 ms of a 20 ms frame; 176 meshes (all variants, sorrel) had cost 13 ms. The frame's
  camera, time and wind are now view values (`mycoWind*`), so a detail draw's own values stay the same from frame to frame.
- **Sea Breeze**: a `WindZone` (3 m/s, turbulence 0.5, 0.2 Hz pulse) blowing along +x; the grass sways (6% of the
  meadow's pixels change between frames 0.7 s apart, the dirt none).

Not checked: the WebGL2 (GLSL) path, MSAA cutout edges, the village's grass.

## Bug round: walls, villagers, bunting, plaques, water, trees, Escape, lanterns (2026-12-15)

Engine fixes:

- **Flickering arcs on house walls** (ADR 0759): the eaves' dirt decal drew its reflections over its transparent
  texels (Babylon's specular and radiance over alpha), opaque at grazing angles, and rebuilt its normal from a
  half-float view depth that steps 3 cm at 40 m, which TAA's jitter moved each frame. Decals now fade everything with
  alpha; the view depth is 32-bit float where the device can filter it.
- **Bunting turning over from the other side** (ADR 0757): a view ribbon's side +1 now points towards world up.
- **Waves cutting through the beach** (ADR 0755) and **churn under the docked ship** (ADR 0758): the wave sum is
  attenuated at the shore as a whole and never moves sideways past the shore line; a disturber's depth caps the
  ship's real submersion instead of replacing it (the six points jumped 2 m between frames). Wall spray samples 2 m out.
- **Escape menu reopening** (ADR 0756): a held key reads as not pressed when a mapping gains it, until released.
- **Model surfaces ignoring their texture's alpha**: Babylon reads a texture's alpha only when told it has one; a
  glTF BLEND or MASK surface now says so (`modelMaterials.ts`, test in `modelTextures.test.ts`).

Scene fixes:

- **Villagers half in the ground**: `tools/life.mjs` wrote clips in the glTF frame; keys are now in engine space,
  the pelvis at its rest height plus the bob.
- **Floating trees**: each tree sits on the lowest ground of a ring around its trunk (`tools/scene.mjs`).
- **Plaques**: dark matte bronze, light text (contrast ≥ 5.4:1), turned to face the viewpoint (`tools/ui.mjs`,
  `ui/Plaque.svelte`).
- **Black lanterns**: Lantern_01 has no emission and its glass shares the brass maps (metal, opaque). A flame
  (`lantern_flame`) now sits in each house and pier lantern with the light just above it, and the glass draws with
  `street_lamp_glass` (the model's sidecar, `prepare-assets.mjs` `surfaces`).
- **Dirt streaks clamped**: `Leaking012A.webp` repeats (its import settings), as the decal's `uvScale` of `w / 3`
  meant.
- `prepare-assets.mjs` merged a Poly Haven alpha map with sharp's `joinChannel`, which wrote no alpha; it now
  interleaves by hand. The island tree's leaves therefore never had alpha. Regenerating it gives correct leaves that
  thin to specks under mipmapping (alpha-tested coverage is lost in the small mips), so the committed tree is left as
  it was until mipmaps keep coverage.

## JavaScript after the GPU work (2026-12-14)

Profiled on Cinematic after ADR 0750–0752, unminified, profiler on. JavaScript a frame:

| ms | Town | Harbour |
| --- | --- | --- |
| Drawing (frame graph) | 11.9 | 12.4 |
| Syncing the scene into Babylon | 6.5 | 4.8 |
| Scripts and fixed steps | 4.9 | 3.8 |
| Visibility (occlusion, LOD input) | 2.3 | 0.9 |

No single item is over 1 ms outside drawing. The biggest: particle stepping 1.8, mesh renderers' change checks 1.0,
occlusion 0.9 (wasm), the wave sum for buoyancy and wakes 0.9, UI 0.7, rope lines 0.6, water wakes 0.6. In drawing:
the main pass 5.4 (replayed draws 1.2, Babylon's own draws 2.5), shadow maps 3.0, the rest of the passes 3.5.

GPU particle effects can now be culled: fixed bounds follow the node (ADR 0753), and the chimney smoke, brazier sparks
and water bursts have them. The town's splashes out of view are no longer drawn, but the two views see nearly every
chimney, so frame time is the same (paired, minified, 60 s a view: harbour 23.9 → 23.8 ms, town 23.0 → 23.0 ms).

On a quiet machine, minified, the frame is 23–24 ms in both views (42 fps), JavaScript 21–22 ms.

## The town's GPU time (2026-12-14)

Every pass was timed with GPU timestamps, then parts of the dearest ones were switched off in the running page. Three were doing
work that nobody saw. Sum of all passes, Cinematic: town 29.7 → 19.8 ms, harbour 23.0 → 17.6 ms.

| GPU ms | Town before | Town now | Harbour before | Harbour now |
| --- | --- | --- | --- | --- |
| Main lit pass | 8.1 | 6.4 | 8.1 | 8.0 |
| Geometry pass | 4.3 | 0.9 | 1.7 | 1.5 |
| Volumetric fog, media (ADR 0750) | 4.3 | 0.6 | 4.1 | 0.6 |
| Screen-space reflections (ADR 0752) | 4.0 | 2.8 | 2.7 | 0.9 |

The geometry and main passes gained from parallax occlusion that stops at the hit (ADR 0751).

Paired whole frames, 60 seconds a view, frame limit off:

| | Before | After | Difference |
| --- | --- | --- | --- |
| Harbour | 32.8 ms | 27.8 ms | −4.8 ± 0.7 |
| Town | 32.3 ms | 28.6 ms | −4.0 ± 0.7 |

**JavaScript limits both views again,** at 26 to 27 ms a frame. No GPU errors. With WebGPU switched off, every shader compiled
and the demo ran on Cinematic.

**The look changed:** the paving no longer shines as if wet, and the bunting keeps its colours in front of the houses.

What's left on the GPU in the town: the main pass 6.4 ms, reflections 2.8, ambient occlusion 1.9, contact shadows 1.1 (half of
it for an area light 119 m away), clouds 1.0.

## Drawing JavaScript (2026-12-14)

Lit draws that still went through Babylon each frame: 95 → 22 in the harbour, 39 → 10 in the town. See-through, refracting and
moving draws are now played back (ADR 0749), and decals are no longer written to the GPU again every frame.

Paired, 60 seconds a view, Cinematic, frame limit off:

| | Before | After | Difference |
| --- | --- | --- | --- |
| Harbour, frame | 33.7 ms | 30.4 ms | −2.9 ± 0.6 |
| Harbour, JavaScript | 31.9 ms | 28.4 ms | |
| Town, frame | 32.2 ms | 31.9 ms | 0.0 ± 0.5 |
| Town, JavaScript | 28.4 ms | 26.9 ms | |

Other work was running on the machine, so both sides are slower than in the entry below. The town's frame didn't follow its
JavaScript down: something else, probably the GPU, limits it there now.

What's left in the town's drawing: shadow maps 2.7 ms, about 25 particle draws, full-screen passes 1.3. The eleven chimney
smokes and the splashes are drawn and simulated even out of view, because a GPU effect in world space has no bounds to cull by.

## Particle JavaScript (2026-12-14)

Particles took 3.3 ms of JavaScript a frame in the town and 3.4 in the harbour. Now they take 1.8 and 1.9 (ADR 0748; unminified
build, profiler on). Eleven chimney smokes were copied for a fog that reads four, each sort took 37 dispatches, and the
JavaScript sort and bounds did more than they had to.

Paired, 60 seconds a view, Cinematic, frame limit off:

| | Before | After | Difference |
| --- | --- | --- | --- |
| Harbour, frame | 28.7 ms | 26.4 ms | −2.1 ± 0.2 |
| Harbour, JavaScript | 26.9 ms | 24.5 ms | |
| Town, frame | 32.2 ms | 31.0 ms | −1.3 ± 0.2 |
| Town, JavaScript | 23.8 ms | 21.5 ms | |

The machine was quieter than for the entries below, so compare only within the table. On a real GPU (Edge, D3D) every row of
the particle parity check agrees, the sorts included. The mismatches its README lists are SwiftShader's.

## Heap growth over tier switches (2026-12-14)

Switching between Low and Cinematic made the JavaScript heap grow each time. Babylon kept a `Vector3` for each vertex of
each batch and warm-up mesh, and every WebGPU bind group it ever made. Neither is kept now (ADR 0747). Heap after a forced
collection, at Low:

| | Before | After |
| --- | --- | --- |
| First visit (unminified build) | 640 MB | 440 MB |
| Third visit | 919 MB | 483 MB |
| Later visits | 1126 MB at the eighth, still growing | 510 to 525 MB over four more, level |

The minified build after the change: 413, 450, 473, 487, 496 and 492 MB over six visits. What the first visits still add is
shader variants compiled for the first time. Median frame 25.6 ms and 99th percentile 40 ms over 150 seconds in the harbour.

## JavaScript time (2026-12-14)

About once a second a frame took 130 to 290 ms: a sun cascade rebuilt about 190 meshes that had been thrown away between two
of its redraws. They are now kept, and a few things worked out every frame for nothing aren't (ADR 0746). Cinematic, against
the previous build, camera still, two runs each of 32 seconds:

| Slowest 1 % of frames | Before | After |
| --- | --- | --- |
| Harbour | 171 and 136 ms | 42 and 44 ms |
| Town | 170 and 294 ms | 45 and 51 ms |

Paired, frame limit off: mean frame 36.7 → 33.4 ms in the harbour (−3.4 ± 1.8) and 38.2 → 34.1 ms in the town (−2.7 ± 2.5).
The median frame's JavaScript fell by only about 1 ms, to 30.4 and 28.9 ms.

**JavaScript is now what limits the frame.** The GPU needs about 24 ms in the harbour. A town frame's JavaScript, with the
profiler on: drawing 13.5 ms (opaque 3.1, shadow maps 2.6, transparent 2.0), bringing the scene up to date 7.8 (particles
2.8, meshes 1.5), simulation 5.5, visibility 1.9. No single function takes more than 1 ms.

**GPU time after tier switches:** 23.9 ms before, then 24.5, 25.2 and 25.3 ms after three visits to Low. The 2.5-fold
slowdown seen before the leak fix is gone.

## Quality tier switches leave nothing behind (2026-12-14)

Each switch of quality tier left textures and buffers alive for the engine's life. What held on, and where it's fixed:

| Left behind | Fix |
| --- | --- |
| The sun cascades' copies (ADR 0741), up to 4 of 4096²: 67 megatexels, most of the memory | `cascadeCopy.ts` asked the shadow map for its engine after the map had let go of it |
| A full-size texture per history (TAA, SSGI, fog), by chance of which of the pair was drawn last | Babylon miscounts their holders: `historyTextureGuard.ts` |
| 156 texture objects of the warm-up's blended copies | `warmUp.ts` frees them with the copy |
| 4 buffers per WebGPU particle run | `gpuParticles.ts` disposes the run |
| Uniform and indirect buffers of shader-graph shadow draws | `graphMaterial.ts` frees the draws of a shadow generator that went |
| The view values of passes that went (ADR 0737) | `viewValues.ts` sweeps every pass, not only the one drawn |

Tech demo on WebGPU, headless, switching between the two tiers. Before: at the first, second and third visit. Now: over
six visits to Low and five to Cinematic.

| | Low before | Low now | Cinematic before | Cinematic now |
| --- | --- | --- | --- | --- |
| Babylon textures | 1433, 1589, 1745 | 1199 | 1541, 1627, 1783 | 1236 to 1237 |
| GPU textures | 290, 298, 302 | 280 | 373, 379, 379 | 357 to 361 |
| GPU megatexels | 189, 323, 390 | 153 | 524, 597, 597 | 360 to 427 |

Cinematic's range isn't a drift: a cascade is copied only once something moves in it. The JavaScript heap at Low still rose
by about 14 MB from visit to visit (1416 to 1476 MB over visits two to six; about 100 before), not traced.

**Grows once and then stays, on purpose:** materials go from about 260 to 545 a minute or so into play without any switch:
the warm-up makes the copies reflection probes draw with, and keeps them (ADR 0080). Compiled shaders are kept too, so
their count rises until each tier has been seen (about 840). Uniform buffers are pooled, so their count settles after two
or three switches.

## Levels of detail (2026-12-14)

The dense scanned models already had generated levels, but chose them by the furthest any one point strays, so most drew
at full detail far away. They now go by what 99 % of the surface stays within, and the pier, lamps, barrels and buoys got
the `LODGroup` they lacked (ADR 0745). On Cinematic the harbour's levelled models draw 1.52 instead of 2.62 million
triangles. Screenshots of the trees, cliffs and ship show no difference.

**The gain is about 1 ms, and too small to see in the frame time here.** Switching old and new levels in one page, eight
times, with another benchmark running at times: main pass 10.7 → 9.3 ms and geometry pass 2.6 → 2.2 ms (medians). The
new levels were faster in the first five rounds and slower in the last three. Two paired frame benchmarks, both disturbed,
gave −0.9 ± 2.0 and +0.7 ± 2.8 ms in the harbour. The town sees almost none of these models.

Trees are 1 of the 1.5 million triangles left. Simplifying one drops leaves, and a lower `lodBias` made the far canopies
visibly thinner, so Cinematic keeps its 2.

## The main pass's GPU cost (2026-12-14)

Three changes: the sea is drawn coarser with distance (ADR 0742), surfaces hidden behind others are no longer lit (ADR
0743), and lights that don't reach a pixel are skipped (ADR 0744). Paired, frame limit off, Cinematic, 2359 × 1327:

| | Before | After |
| --- | --- | --- |
| Harbour, camera still | 42.3 ms | 34.0 ms (−8.2 ± 1.4) |
| Town, camera still | 42.4 ms | 35.1 ms (−7.4 ± 0.7) |
| Town, camera circling | 54.1 ms | 45.9 ms (−9.1 ± 9.9) |

The main lit pass went from 19.5 to 9.6 ms in the harbour and from 14.7 to 8.7 ms in the town. JavaScript measured 1 to
1.5 ms higher. The uploads per frame are the same and no function stands out, so the cause isn't known.

**What's left in the main pass.** In the harbour 2.5 of the 9.6 ms are the vertices of a few scanned models drawn in full
detail however far away: cliffs (120,000 triangles), rocks (60,000 to 90,000) and trees (87,000). The geometry pass draws
them again. In the town it is lighting: the sun's shadow, clustered lights and area lights take about 1 ms each.

## Cached sun shadows (2026-12-14)

On WebGPU the sun's cascades keep what their still casters drew, and only what moves is drawn over it (ADR 0741). Paired,
frame limit off, Cinematic, against the previous build:

| | Before | After |
| --- | --- | --- |
| Harbour, camera still | 42.4 ms | 42.4 ms (−0.2 ± 0.7) |
| Town, camera still | 43.4 ms | 40.7 ms (−2.7 ± 0.4) |
| Town, camera circling at 8 m/s | 49.3 ms | 51.9 ms (+1.0 ± 2.5) |

With the world stopped, all four cascades were read back and compared with the same ones drawn whole: no texel differed.

**The earlier timings measured the wrong thing.** The benchmark timed how often JavaScript started a frame. With the frame
limit off the GPU fell up to 1.6 s behind, which that doesn't show. It now waits for the GPU after each block. By that
measure, everything since ADR 0736 (0737 to 0741) together gave:

| | ADR 0736 | Now | JavaScript |
| --- | --- | --- | --- |
| Harbour, camera still | 57.7 ms | 43.8 ms (−14.3 ± 1.4) | 54.9 → 33.1 ms |
| Town, camera still | 50.3 ms | 41.8 ms (−8.5 ± 1.0) | 46.9 → 29.1 ms |
| Town, camera circling | 61.2 ms | 51.7 ms (−6.7 ± 5.0) | 56.7 → 35.4 ms |

**The frame now waits for the GPU, not for JavaScript.** At 2359 × 1327 the GPU needs about 40 ms. At 400 × 225 the town
runs at 23 ms. The largest passes, in ms:

| | Town | Harbour |
| --- | --- | --- |
| Main lit pass | 14.5 | 19.7 |
| Volumetric fog, media | 4.0 | 4.1 |
| Geometry pass | 4.0 | 2.1 |
| Reflections (SSR), trace | 2.8 | 1.8 |
| Depth write-back | 2.1 | 2.5 |
| Ambient occlusion | 1.5 | 0.8 |
| Contact shadows | 1.1 | 1.1 |

**Found on the way:** each change of quality tier leaves some 90 materials and 230 textures behind.

## Batches culled on the GPU (2026-12-14)

On WebGPU a compute pass now finds which instances each camera and cascade draws, and the draws read their count from it
(ADR 0740). The main camera's instances are also tested against last frame's depth. Paired, frame limit off, Cinematic:

| | Before | After |
| --- | --- | --- |
| Harbour, camera still | 38.3 ms | 38.0 ms (−0.9 ± 1.4) |
| Town, camera still | 35.0 ms | 36.7 ms (+1.5 ± 1.7) |
| Town, camera moving | 45.2 ms | 42.2 ms (−5.1 ± 3.8) |

The machine was slower during this run than during earlier ones; compare only within a row. No GPU errors. The gain with the
camera moving comes from the software occlusion buffer, which took 6.9 ms and can be coarse now.

**Found on the way:** of some 500 draws a frame that still run Babylon's code in the town, 345 are the sun's four cascades.
They are drawn again each frame with the camera still.

## Shadow casters culled in WebAssembly (2026-12-14)

The boxes of all shadow casters are tested against a cascade in one WebAssembly call, and a cascade whose casters are the
same keeps its instances (ADR 0739). Handing the harbour's four cascades their casters went from 0.9 to 0.4 ms. Paired
frames: harbour 32.4 → 31.6 ms (± 1.1), town 32.4 → 30.6 ms (± 1.8). No GPU errors.

## Kept render scene (2026-12-14)

The mesh feature now syncs a renderer, and lists it for a view, only when something it's drawn from changed (ADR 0738).
Paired in one run with the previous build, frame limit off, Cinematic:

| | Before | After |
| --- | --- | --- |
| Harbour frame | 35.6 ms | 33.5 ms |
| Town frame | 34.5 ms | 31.7 ms |

The harbour's difference is within its noise (± 3.4 ms). No GPU errors. Also fixed: the two default lights were switched
off again every frame, and each time every mesh looked its lights up again (0.5 ms).

## Played-back draws (2026-12-14)

Opaque draws that haven't changed since the last frame no longer run Babylon's drawing code, and the editor's game view
draws in batches as the exported game does (ADR 0737). Paired in one run with the previous build, frame limit off,
Cinematic:

| | Before | After |
| --- | --- | --- |
| Harbour frame | 48.8 ms | 38.5 ms |
| Town frame | 40.8 ms | 35.2 ms |

No GPU errors. **A lighting bug went with it:** one-mesh-per-object instances shared a single lightmap placement, so the
town's house fronts were almost black in the editor's game view but not in an exported game.

**Measuring:** the benchmark now stops the background shader warm-up first. It runs for minutes after a load and adds
about 10 ms a frame, and every earlier figure in this log was taken during it. A paired run of two views takes about
three minutes.

## Instances as one group (2026-12-14)

The harbour view's 1,458 meshes include 1,393 instances of 204 meshes, and Babylon checked each one again for every
pass. Now one instance answers for its mesh and the others join it (ADR 0736). Switched on and off within one page, over
four launches, frame limit off, Cinematic:

| | Off | On |
| --- | --- | --- |
| Harbour frame | 51.0 ms | 49.4 ms |
| Town frame | 42.4 ms | 42.3 ms |

The town's difference is within the noise. The picture matches in both views, with no GPU errors.

**Next:** repeated work now gives small gains; most of the frame is spread over individual draws. Measure what fewer
draws would save, such as materials merged so that more objects draw together.

## Kept material values (2026-12-14)

A draw whose material, mesh and lights haven't changed is no longer bound again. It keeps its values on the GPU and
takes only the view's from the pass's first draw (ADR 0735). Switched on and off within one page, over four launches,
frame limit off, Cinematic:

| | Off | On |
| --- | --- | --- |
| Harbour frame | 57.1 ms | 51.3 ms |
| Town frame | 44.0 ms | 41.9 ms |
| Harbour material binds | 489 | 70 |
| Town material binds | 168 | 37 |

No GPU errors, also with the camera circling and in Low, High and Ultra. The picture matches, also after live edits. An
earlier attempt, which skipped repeated settings inside each bind, gained nothing measurable and was dropped.

**Measuring:** separate launches of the old and new builds, timed while recording a GPU trace, showed no gain (harbour
57.8 and 57.7 ms). The same build varied by up to 12 ms between launches. Switching a change on and off in one page,
with a control launch where the switch does nothing, gave steady results.

## Kept render bundles (2026-12-13)

Each WebGPU draw now keeps its recorded commands and plays them back while nothing it recorded changes (ADR 0734). The
trial below broke because Babylon doesn't notice replaced vertex buffers or changed pipeline state; those are now
compared before each draw. Three runs of each build, in balanced order, frame limit off, Cinematic:

| | Before | After |
| --- | --- | --- |
| Harbour frame | 61.1 ms (59–62) | 60.5 ms (59–62) |
| Town frame | 54.6 ms (53–56) | 52.9 ms (51–58) |
| Draws played back, still camera | none | about 95% |

No GPU errors, also with the camera circling and in Low, High and Ultra. The trial's 27–39 ms came from frames the GPU
refused. The gain is small because encoding a draw was only about 4 ms of the frame.

**Next:** binding materials, about 11 ms of the harbour frame, which is repeated for draws whose material hasn't changed.

## Culling sun shadows by the view (2026-12-13)

CPU and allocation profiles in Cinematic at the harbour view, at street level in the town and with the camera circling.
In the town the sun's cascades, not the lit passes, were the largest pass (12 ms, 436 draws). Casters whose shadow can't
reach the view are now left out (ADR 0733), and repeated work in the sync, shadow checks, particles, water and physics
is gone. Three runs of each build, in balanced order, frame limit off:

| | Before | After |
| --- | --- | --- |
| Harbour frame | 63.2 ms (60–66) | 61.9 ms (61–63) |
| Town frame | 59.2 ms (57–62) | 53.8 ms (52–55) |
| Town sun cascades | 436 draws, 11–14 ms | 343 draws, 8.5–9 ms |
| Garbage, sampled over 6 s | about 600 MB | about 460 MB |

The harbour view sees most casters, so it gains next to nothing.

**Measuring:** one build's town frame varied from 44 to 57 ms between runs. Compare builds only over several runs in
balanced order, and look at the picture each time: an earlier version of this change ran faster because it lost meshes
at the edges of the view.

**Next:** Babylon's non-compatibility mode, which keeps a render bundle per draw. A trial took 27–39 ms a frame but drew a broken
picture: kept bundles used instance buffers that had been replaced, so the GPU refused the frames. Its time means little
until that is fixed.

## Less JavaScript per frame (2026-12-13)

The geometry pass draws without lighting, and draws that are the same as last frame skip Babylon's repeated work
(ADR 0732). Old and new builds were alternated in the harbour view, Cinematic, with the browser's frame limit off:

| | Before | After |
| --- | --- | --- |
| Geometry pass | 19 ms | 12 ms |
| Transparent pass | 3.3 ms | 2.4 ms |
| All passes | 43 ms | 35 ms |
| Frame | 65–69 ms | 58–63 ms |

With the frame limit on, an earlier build without the transparent-pass change gained less: 61–62.5 ms against
62–65.5. Shadow cascades, named as the next limit in the entry below, take only 4.4 ms. What is left is spread out:
about 50 µs a draw, 10 ms of world sync and 6 ms of simulation.

## GPU particles in the frame's submit (2026-12-13)

Particle steps, sorts and copies are recorded into Babylon's own frame (ADR 0731). Cinematic went from 42–48 submits a
frame to about 7.5, and from 27 ms in `Queue::Submit` to about 5.5. The frame time stayed at about 62 ms: the main
thread's JavaScript takes about 60 ms of it. That is the limit to work on next (shadow cascades, instance uploads).

## Cinematic frame rate (2026-12-11)

Cinematic ran at 6.5 fps (153 ms) on a 3440×1440 screen with a Radeon 8060S. Measured in Edge on the built editor
with per-pass GPU timestamps and GPU-process traces (ADR 0730):

- **Supersampling** was the largest cost: Cinematic drew at 1.5× and Ultra at 1.25×. Both now draw at 1, as Unreal's
  top scalability levels do.
- **Ambient occlusion** at full resolution took 7.6 ms of a 3-megapixel frame; every quality now runs at half.
- **Volumetric fog** evaluated four media points per froxel (`jitteredSupersampled`); `jittered` saves about 9 ms.
- The WebGPU device now gets every adapter feature (BC compression, float32 filtering, timestamp queries).

Cinematic on the same screen now takes about 62 ms (16 fps). The rest is CPU-bound: the renderer's main thread and
the GPU process's `Queue::Submit` are both nearly saturated, at about 730 draws (416 in the four sun cascades), 100
render passes, 40 submits (33 from GPU particles) and 1,700 buffer writes a frame. That is the next step.

## Lighting closer to HDRP and Unreal (2026-12-11)

An audit against HDRP and Unreal found the sky about ten times too bright, bloom on every pixel, and clouds that only
dimmed the whole sun. Fixed in the engine (ADRs 0720–0729):

- **Clouds:** the sun's cloud shadow counts forward-scattered light and starts at the cloud layer (0720), falls on surfaces
  as a projected map rather than one value for the whole view (0723; a WebGPU read-back bug had pinned it at 0.2), and
  the clouds are lit by the sky's own sun and sky light (0725).
- **One solar illuminance:** the sky scatters the same sun that lights the scene (0721); it was about 8× too bright and
  tinted the sun twice. A physical sky now scatters more than once and has ozone (0727).
- **Post:** bloom and grading work on the exposed image, bloom is an energy-conserving mip chain, metering is
  centre-weighted (0722). Geometric specular anti-aliasing on lit materials (0724).
- **Fog:** height fog glows towards the sun (0726) and fogs the sky by its optical depth, so the zenith stays blue (0729);
  volumetric fog takes its ambient from the light probe volumes (the tavern no longer glows) and the sun through the
  cloud map per froxel (0728).
- **Demo:** golden-hour Mie 1.2 → 5: with the real sky, clear air left the sky light at a third of the CIE clear-sky
  values; at 5 it is close. The lightmaps and probes are rebaked: the bake now sees the drawn sky (0727), and its old
  stand-in was 5–10× brighter, which flattened the meadow and the house fronts.

## Golden hour retuned for shadows (2026-12-11)

- **Why the ground showed no shadows:** a 6° sun through mie 2.2 haze gave 8.4 klx, and flat ground takes a tenth of
  that; the sky's light swamped it. The sun (the Sun node, which places the sky's sun) is now 11° up and the haze mie
  1.2. The lightmaps are rebaked for the new sun.
- **Clouds took the gain back:** the volumetric layer's shadow at the camera dims the sun (ADR 0689). At 6° the sun's
  path met the cloud layer outside the cloud shadow map, so it was never dimmed; from about 8° up it crosses the map,
  and the old layer (coverage 0.42, 1400–3600 m) let nothing through. The layer is now sparser and thinner (coverage
  0.2, density 0.3, 1400–2000 m): about 11 klx reaches the ground at the market, against 54 klx above the clouds. The
  step at 8° is an engine issue, not fixed here.
- **AO:** `aoIntensity` 1.4 → 4 and `aoRadius` 1.5 → 2.5 on every PostProcessing, now that AO only darkens sky light.
- **Shadow reach:** the demo's High tier 80 → 120 m, Ultra 120 → 200 m, as the engine's defaults.

## Shadows on the ground and ambient occlusion (2026-12-11)

- **AO drew over everything:** it was a post effect after TAA, so it darkened sunlit faces and the plaques as much as
  the shade, and at the strength it ran at it barely showed. It now runs before the render pass and lit materials
  darken only their ambient and sky light with it, as HDRP and Unreal do (ADR 0719). Ground under the stalls, barrels
  and plaque posts now darkens; the plaques' faces don't.
- **Low's sun shadows banded:** one 512 map over the sun's 250 m box, half a metre a texel. The sun's single map now
  follows the camera out to the tier's 30 m, at least 1024 texels, snapped to texels, with a normal bias that grows
  with the texel: about 6 cm texels and no bands.
- **High's cascades stopped at 80 m** while tour shots stand 50–70 m off: the engine's High default is now 120 m and
  Ultra's 200 m (the demo's own tiers are retuned with the sky, below).

## Market fixes: bunting, wet patches, navigation drawing (2026-12-11)

- **Bunting drew as grey bands:** three faults. A material asset whose texture had loaded already (for another use) got
  it in a promise callback, after the line's look had copied the material, so the copy had no texture
  (`assetMaterials.ts` now puts a loaded texture on at once). The bunting and rope textures clamped (the import default)
  though their lines tile them: they get sidecars with `wrap: "repeat"`, as Unity needs Repeat for a Tile line. And the
  bunting's `textureScale` was its total repeat count, while Tile repeats per metre: 23 strips a metre mipmapped to mud.
  Now one five-flag strip every 1.6 m.
- **White splotches:** the wet-patch decals multiply, and height fog's in-scattered light was added to their factor.
  Multiply and additive decals are no longer fogged; alpha ones still are.
- **Cyan lines:** the editor's navigation debug drawing (agents' paths) drew in the play view by default. The play
  view's Gizmos menu now has Navigation off by default (Unity's Game view draws no debug until asked); it can be ticked
  on there. Navigation code itself is untouched (frozen).

## Station plaques readable (ADR 0718) (2026-12-11)

- **Blank white plaques:** the world-space UI drew with Babylon GUI's StandardMaterial, whose colour is clamped to 1
  (black under an EV100 of 14.7) and fogged before its gamma conversion (the fog's nits raised to the power 2.2: white).
  Canvases now draw unlit PBR at the inverse of the view's exposure; the plaques read as brass with dark text at High
  and Low, and the dock office's board shows too.

## Frame graph rebuilds stop growing (ADR 0716) (2026-12-11)

- **The owner's profile** (Zen, a Firefox build, Ryzen AI Max+ 395, tour): main thread 91 % busy, frames 55–85 ms under
  the profiler; about 35 frame graph rebuilds in four minutes, 0.1–1.5 s each and longer as the session went on.
- **Cause:** Babylon's render pass ids only grew (about 70 per rebuild), and every light change walks per-pass arrays as
  long as the highest id for every sub-mesh. Fixed by reusing released ids: 131 ids after a tour instead of 2,028, and
  rebuilds stay at about 100 ms (headless Edge, Low) instead of rising from 92 to 750 ms.
- **Camera cuts keep the graph (ADR 0717):** canvas views draw through stable view cameras, so the tour's cuts no longer
  rebuild it. Over 200 s of the tour at Low, 5 rebuilds remain: the first quality switch and the arcade cabinet's
  screen camera waking or sleeping (150–540 ms hitches each). Median frame 20 ms at Low (headless Edge).
- **Firefox only:** each `GPUQueue.writeBuffer` makes and unmaps a shared-memory section there (about 7 % of the main
  thread, mostly per-draw uniform updates). The desktop builds run on WebView2 (Chromium), where it doesn't happen.

## Draw caching tried and dropped (ADR 0714, 0715) (2026-12-10)

- **Render bundles for static shadow casters (0714 phase 1), as a spike:** about 140 of 170 sun-shadow draws a frame
  replayed Babylon's per-draw bundles, and the cascades read back texel-identical to uncached ones. The sun's cascades
  went from 2.07 to 1.63 ms, and the frame didn't change (45 ms median at High, tavern, built editor, headless Edge).
  Not merged (0715).
- **Babylon's WebGPU non-compatibility mode** (its own per-draw bundles) measured no gain either.
- **Where the frame goes, warm-up finished:** all frame-graph passes together are about 12 ms of 45; the main thread
  is never idle. The rest is per-object work over 1,866 scene meshes (1,409 `InstancedMesh` props) in sync, culling
  and lighting loops, each item 1–4 %. Earlier profiles (93 ms) were taken while the High tier's shaders were still
  warming up, and under the profiler, which inflated per-draw costs.
- **Thin-instance batches in play mode:** the editor's play view draws every prop as its own `InstancedMesh`
  (`drawPolicy: "perObject"`, for picking). Switched to batched at runtime (no `InstancedMesh` left, 1,906 → 1,275
  scene meshes) the frame didn't change (45.6/46.2 ms per-object, 47.9/46.8 ms batched). Not changed.
- **Skipping unchanged instance-buffer refills** (a Babylon patch keeping each pass's last instance list): within
  noise (45.2–46.6 ms either way paused, 29–32.6 ms playing). Not kept.
- **What hiding the static meshes saves, by profile difference:** their opaque draws (~12 % of the main thread),
  shadow draws (~5 %) and instance refills inside those draws. Spread over Babylon's per-draw path; every single
  lever tried (draw caching, batching, refill skipping) moved the frame by 1 % or less.
- **Static mesh merging (Unity's static batching), as a runtime spike:** static opaque props merged per material, first
  per 24 m cell (1,150 meshes into 186), then across the whole map (1,276 into 128, 2.2 M vertices). Neither changed
  the frame (44.7–47.5 ms merged, 45.2–46.4 ms original, alternating). Babylon already draws a source's visible
  instances in one call, so the colour pass had about as many draws before as after; the draw count's floor is the
  number of materials. Not built.
- **Not GPU-bound:** a quarter of the resolution took the frame from about 45 to 41–42 ms.

## Red artifacts, foggy tavern, black lamps and ropes, head at Low, frame cost (ADR 0712, 0713) (2026-12-10)

The user reported, after 0710 and 0711: red and yellow artifacts in the ship and head shots above Low, the tavern far too
bright at Low, no fog, a distorted head at Low, black boxes on the street lamps, odd lines with shadows between them,
and 25–50 fps at Low, about 20 elsewhere. Checked in headless Edge (WebGPU) on the dev server.

- **Red tiles over the sea and sky (High, Ultra):** screen-space GI. Read back, its trace and history held NaN in green
  and blue with red finite; TAA's sanitising turned the NaN to 0, so whole quarter-resolution tiles drew red (yellow
  where only blue was lost). The trace gathers last frame's colour and the composite adds to colour already near
  half-float's top, so a non-finite value fed itself back each frame. Every colour SSGI reads, keeps and writes is now
  held in [0, 65000] (`mycoSsgiFinite`, as TAA holds its reads). Read back after the fix: no NaN in any SSGI texture.
- **The yellow lines on the water in the head shot** were the pier's rope rails, now lit (below): the shot stands on the
  pier between them. Their tint is neutral now (the texture is already tan; tinted again they read as yellow).
- **Tavern at Low:** the room haze and window-shaft fog volumes, made for volumetric fog, were drawn analytically with
  the outdoor light (analytic fog isn't shadowed), a bright murk. They are volumetric-only now (ADR 0712). The
  scene's own distance and height fog filled the room the same way; a new `techdemo.IndoorFog` behaviour on the room
  haze node thins every Fog to 5 % while the main camera is inside the room's box, as an HDRP local volume overrides
  fog indoors (checked: the tavern at Low draws clear, the walls and tables in their own light). The baked
  reflection probes were also off at Low (the tier's `reflectionProbes: off` turned off baked ones too); a baked probe
  costs no capture, so it now lights on every tier, as Unity keeps baked probes.
- **The lightmap bake went stale** (the emission and material edits are bake inputs): re-baked with
  `node tools/bake-lightmaps.mjs samples/techdemo`.
- **Untextured ropes:** a line renderer's material asset was copied before its textures loaded, and the copy never got
  them (`SharedLooks` marked an asset copy ready at once). It is now copied again once loading is done (ADR 0713).
- **No fog:** ADR 0708 took away Babylon's 2.2 power on the fog factor, which the demo's densities were tuned under, and
  0701 had cut the height fog to 0.0025. Distance fog 0.0006 → 0.0009 (× √2.2), height fog 0.0025 → 0.005 (a 200 m
  mean free path at sea level): a visible warm haze on the far water and the stacks.
- **Street lamps:** `street_lamp_01` has no emission, so its glass box and bulb drew black against the golden-hour
  exposure. The prefab overrides its glass and bulb slots with emissive materials (3,000 and 40,000 nits).
- **The "wires":** the pier's rope rails, the mooring lines and the market's bunting are line renderers with the
  built-in line material, which is unlit at about 1 nit: black lines. They have lit materials now (`rope_line`,
  `bunting_line`). Several emissive materials (windows, lanterns, candles, the lighthouse lamp, arcade lights) were a
  few nits, black at this exposure; their emission is now in nits (2,500 for a lit window, 20,000 for a lantern).
- **White flash at camera cuts:** automatic exposure jumped to the metered value only on the first frame after a graph
  build, so a cut from the quay into the tavern stayed white for seconds. It now jumps on a camera cut too (a move
  further than TAA's reset distance), as HDRP and Unreal reset exposure on a cut.
- **Failed pipelines retried every frame:** an async pipeline compile the device rejects was started again on every
  draw (`asyncPipelines.ts`); it now stays skipped and is warned about once per message. (In this worktree that showed as
  about 120 failing compiles a second, but those came from a half-applied Babylon patch in its own `node_modules`; with
  the patch applied there were none.)
- **Head at Low ("eyeballs outside the model"):** the skin wasn't drawn. Lit by several shadowed lights, its PBR shader
  needed 17–21 samplers, over WebGPU's 16, and the pipeline was rejected; the pier, ship, crates, cliffs, water and buoys
  failed the same way. Shadow-map samplers are now shared in the Babylon patch (ADR 0713): no sampler warnings left,
  and everything draws at Low.
- **Low too bright, orange hair:** the sun is dimmed by the clouds' shadow, computed by the volumetric clouds, which Low
  doesn't draw: the sun was 30,067 at Low against 8,421 at High. The clouds' shadow kernels now run on tiers without
  volumetric clouds (every few frames); the sun is 8,421 on both. The hair's transmission lobe now fades where the hair
  faces the light (Unreal's Backlit), and masked and hair textures say they have alpha, so they cut out (they never
  did). Left: on Medium and High a pale fringe of sparse strands shows against the sky.
- **Frame rate (built editor, headless Edge, tour at Low):** the tavern 12–15 → 17–22 fps, the quay 25–33 → 28–36.
  Fixed: lines and ribbons rewritten each frame re-prepared every submesh's defines in every pass (~235 a frame;
  Babylon patch); sprite batches were never culled, so the arcade's sprites were drawn by every camera; the arcade woke
  by the free-roam camera's distance, which can sit next to it all tour (now `Camera.main`). High is 8–18 fps headless.
  What's left is CPU spread across draws, sync, scripts, particles and physics, with no single cause; more needs
  render bundles or fewer draws.

## Point-light cube faces (ADR 0711) (2026-12-10)

- **The brazier's cube map, the real cause:** not the flicker (0702's key has no intensity) but the townsfolk walking within
  its 11 m: a skinned caster in reach redraws the map every frame, and Babylon draws a cube's whole render list into all
  six faces (about 192 casters × 6 at Low).
- **Built (0711):** each face gets only the casters its frustum reaches, and a face whose casters didn't change keeps what
  it drew (no draws, no clear). Then, as Unreal does for movable lights, static casters are cached: a face with a walking
  figure is restored from a cache cube and only the figure is drawn over it (blend `min` on the stored distances). A
  SwiftShader WebGL page (one light, six boxes and a moving one) matched a full redraw exactly, 12 draws a frame against
  56. Not measured in the demo yet: this session had no GPU, and WebGPU is unchecked.
- **Point and spot maps used the camera's near and far** to scale their stored distances (Babylon's default when a light
  sets none): kept maps were wrong after a cut to a camera with another far plane, and short lights' precision was spread
  over 6 km. They now use 5 cm to the light's range.

## Frame rate: what the frame costs, and the first fixes (ADR 0710) (2026-12-09)

- **Exported games drew nothing on WebGPU:** every frame threw "Invalid call to enableEffect: the materialContext
  property is empty!" in the sun's shadow pass (Babylon clears a submesh's material context when its material changes
  during a shadow pass, and the shadow generator reuses that wrapper). Fixed by `drawWrapperGuard.ts`. The export's
  "50 fps" before the fix was frames that threw early.
- **Where the time goes** (headless Edge, WebGPU, Ryzen AI Max+ 395 / Radeon 8060S): the page's main thread runs
  JavaScript 2.9 s in 3 s while the GPU process is busy 1.3 s, so frames are bound by the CPU cost of drawing: about
  25 µs of JavaScript per draw in Babylon (material readiness, binding, instance buffers) plus the browser's WebGPU
  encoding ("(program)", a quarter of the profile). The title view draws 777 times a frame at Ultra (prepass 242, main
  222, far cascade 175); the exported game is no faster than the editor's play mode at the same view (14.6 vs 17 fps).
  Turning Ultra's effects off one at a time at the title view moved it from 18 to about 22 fps: the cost is the draws,
  not the effects.
- **Small casters cast no sun shadow (0710):** Low's sun map drew 192 of 397 draws; with Unreal's radius threshold it
  draws 10 at the title view, and the pier went from 31 to 46 fps at Low. Ultra's far cascade halved (175 to 86).
- **Shadow budget:** fitted only dirty defines (it ran on every draw every frame, about 1 ms).
- **Next:** per-draw cost (the geometry prepass draws everything a second time at High and up; far cascades could
  update every few frames; distant static props could merge), then the per-frame sync (8 ms at Ultra: mesh material
  resolution, particles, lines).

## WebGL2: shadow maps within the texture budget (ADR 0709) (2026-12-09)

- **Built:** ADR 0709's texture budget (`shadowBudget.ts`, `shadowFit.ts`): a PBR draw counts its declared fragment
  samplers and, past `maxTexturesImageUnits`, lights the farthest shadowed lights unshadowed. Edge without WebGPU: **0
  shader errors** at the tech demo (680 before), and the tavern draws. Range culling per mesh (§1) wasn't built: Babylon
  instances share their source's light set, and placement-dependent variants defeat warm-up (the record's Building it).
- **Local shadow maps (§4):** spot maps at half the tier's size, cube faces at a quarter. WebKit lost its WebGL context
  during the Ultra load with full-size maps; it keeps it now at load.
- **Context loss:** the frame graph now rebuilds after a restored context, but recovery is incomplete: after a restore
  the shadow passes never become ready and the view draws only the fog colour.
- **Still failing:** the WebKit tech demo specs. Playwright's Windows WebKit runs the tech demo's web default (Ultra) at
  about 5 s a frame and loses its context about 80 s in, which the engine can't recover from yet.
- **WebGL on Windows is compile-bound:** in Edge without WebGPU, 82% of the main thread at Ultra is
  `getUniformBlockIndex`, where ANGLE's D3D11 backend waits for its shader compile; 407 programs linked in the first
  150 s (about 0.4 s each). The editor can be unresponsive for over 30 s while they compile.
- **Fire Light's cube map draws every frame** (192 draws × 6 faces at Low): its flicker counts as a change for ADR 0702's
  cached shadow maps. Not changed yet.

## Black surfaces, glowing fog, shadow cost (ADRs 0701-0708) (2026-12-08)

The user reported: abysmal frame rates at every tier, fog too thick or glowing, all terrain and buildings black at Low,
and black squares (probably a particle effect) near the pirate ship.

- **Black surfaces, the root cause (0704):** Babylon clamps every texel at 4,096 when it turns a cube into the
  spherical polynomial behind diffuse ambient light. A physical sky is tens of thousands of nits, so the ambient terms read
  exactly 4,096 against about 15,000 unclamped. Sky bakes (which leave the sun disc out) are now read unclamped.
- **Fog (0701):** a constant 0–1 fog colour is thousands of times darker than a physically lit scene, so analytic fog
  painted it black wherever volumetric fog didn't cover (all of Low). `Fog.colorMode: "lit"` multiplies the colour by the
  light reaching the fog. The demo's height fog went from 0.012 to 0.0025 per metre (an 80 m mean free path hid the bay).
  A first version also tinted the sky's fade, which the physical sky already scales: the horizon went to billions of nits
  and the sky bake saturated. Taken out.
- **Shadows (0702):** point and spot maps draw only casters in reach (range, then cone), and only when the key changes.
  The display light and the bar spot now draw once; the tavern fire redraws while the walking figure is in reach.
- **Cloud shadows (0703):** the trace stops at 15 km, so a 6° sun isn't put out by tens of kilometres of layer.
- **Warm-up:** `VariantReport` counted effects by key and missed new effects created under an existing key. It now tracks
  effects by identity.
- **Measured (headless Edge, WebGPU, after the fixes):** Low 7–13 fps, High 4–10 fps depending on station. The frame is
  CPU-bound (about 80–120 ms of script per frame): about 800 draws and 1,700 buffer writes, Babylon's per-pass mesh
  evaluation, PBR `_prepareDefines` every frame, and instanced-mesh buffer uploads. The overlay's draw-call figure adds
  up across frames (a separate bug). The bigger fixes (frozen materials, static merging, cached instance buffers) need a
  record of their own.
- **Black squares (0706):** the effects' 3D particles were unlit, about 1 nit in a scene of thousands, so smoke, mist,
  spray and feathers drew as dark quads. Outputs without a material now take `lighting: "lit"` (tinted by the light
  reaching fog, as 0701) and an `intensity`; the demo's smoke and spray are lit, and the brazier's flames and sparks are
  emissive at 6,000 and 15,000 nits.
- **Ground half of the sky (0705):** the bake's lower half was the fog colour times the physical scale (about 13,000
  nits), so ambient light came as strongly from below as from above. The ground is now lit as a level surface by the sun
  and the sky (about 225 nits), and bakes leave it unfogged.
- **Flat surfaces, the last cause (0707):** Babylon's PBR clamps its output at 30, so every surface brighter than 30 nits
  drew the same flat colour, which the exposure then darkened: the flat grey at every tier and the black at Low. Found
  with environment intensity 0.001 (detail came back) and an exposure scan. The clamp is now 65,000, the top of
  half-float range: with no clamp at all, sun glints on the water became +Inf (see the TAA entry).
- **White fog (0708):** Babylon takes the scene's fog colour as sRGB and turns it linear again for PBR, and raises the
  fog factor to the power 2.2. With the lit fog colour in nits, the second conversion went past half-float range, and
  any distance fog turned the frame white. Babylon now gets the sRGB form of the linear colour and a density ÷ √2.2.
  Low at station 1 now shows the bay, boats and village in sunlight.
- **Black frame at High (subsurface, 0691):** whenever a skin draw was on screen, the subsurface pass overwrote the
  whole opaque image with 0 off skin, so High and Ultra showed only what draws after it (fog, particles). The pass asks
  the full-screen draw to add (one, one), but Babylon's `EffectWrapper.bind()` then sets the wrapper's own alpha mode,
  which was the default (off). The wrapper now carries the additive mode. Found by moving Low's tier toward High one
  setting at a time (`subsurface` turned it black).
- **Black patches on the water at High (TAA, 0685):** with the clamp gone, sun glints on the water pass half-float
  range and are stored as +Inf. TAA's tonemap `c / (1 + max(c))` turned them into NaN, and the 3×3 neighbourhood and
  the history spread it. The resolve now holds every colour read and each history tap to [0, 65000] (HDRP and Unreal
  sanitise TAA's input the same way); taps one by one, because the Catmull-Rom filter's negative lobes make Inf − Inf.
- **Haze and dark water at High (TAA in nits, 0707):** TAA's resolve tonemaps `c / (1 + max(c))` to weigh its blend,
  which assumes values about 1. In nits every colour sat at 0.999, the neighbourhood box collapsed and the untonemap
  capped everything near 10⁴: the sky's clouds flattened into haze and the water darkened in large patches. Found by
  elimination: SMAA was clean, and so was TAA with its history bypassed. The resolve now works on pre-exposed colour
  (the finish pass's exposure, last frame's adapted EV), as Unreal and HDRP do.
- **Contact shadows on blended surfaces (0688):** the mask is marched from the opaque depth, so a blended surface took
  the shadow of what is behind it. Blended materials now compile without it, as Unreal's contact shadows skip
  translucency.
- **Overlay draw calls:** Babylon's draw counter only rolls over each frame with instrumentation on; the renderer now
  rolls it itself, so the overlay shows one frame's draws.
- **Frame time, measured (Edge, WebGPU, 1600×900, in the editor; source-mapped CPU and allocation profiles):** the main
  thread is busy 98% of the frame and the GPU about 30%, so the cost is script. Found and fixed:
  - Every line and trail renderer built a new Babylon mesh every frame (a fresh index array never matched the last
    one), so its shader defines were prepared again in every pass. Dynamic meshes now compare indices by content and
    keep grow-only buffers (degenerate triangles past the geometry), as Unity's trail renderer does.
  - The editor's live Hierarchy rebuilt and diffed all ~1,700 rows every 300 ms (2–3% of the frame and most of its
    garbage). It now redraws when the World's structure, the selection or a collapse changes, and every 2 s otherwise.
  - Mesh sync checked each renderer's material asset (path, file stamp, dependencies) once per renderer per frame; it
    now checks each asset once per sync.
  - Ruled out by measurement: range-culling lights per mesh (every mesh had all 12 lights, 7 shadowed; culling them
    changed nothing, the GPU isn't the limit), emptying the shadow casters, and frozen materials (+10%, but Babylon's
    freeze ignores later colour and light changes, so not taken).
  - fps before → after, by station: Low 22 → 30 (1), 20 → 28 (6); High 12.5 → 15–18 (1), 16 → 22.5 (6). Now: Low
    28–31, Medium 17–28, High 15–23, Ultra 14–16. Garbage collection went from 25% of the frame to 7%. With nothing
    drawn the frame still costs about 20 ms (renderer sync 5, native WebGPU calls 5, frame-graph passes 3, scripts 2);
    the rest is Babylon's per-draw cost (about 30 µs a draw, 550–600 draws a frame).
- **WebGL2 is broken (found by the WebKit spec, predates today; record 0709 proposed):** every mesh gets all 12 lights,
  7 shadowed, and the PBR shader needs more than the 16 textures WebGL2 allows. Babylon's fallbacks drop one shadow per
  try. 680 programs failed in Edge without WebGPU, and the tavern's walls and roof don't draw at all.

## LOD fades, WebGL2, backdrop blur, parked shadow maps (ADR 0700) (2026-12-08)

- **LOD fade at load:** the tour's last miss (`coast_land_rocks_02`, `MYCO_LOD_FADE`) was a fade variant the background
  warm-up hadn't reached. A mesh's own fade is now drawn in its load batch. Compiling the fade into every LOD mesh's main
  shader (Unreal's dithered transitions) was turned down: with no depth prepass, every LOD mesh pixel would lose early
  depth testing.
- **WebGL2:** checked, and nothing to do. Edge exposes `KHR_parallel_shader_compile` on WebGL2, and Babylon links
  through it and skips a submesh until its program has linked. The earlier note that WebGL2 stalls on a miss was wrong
  for browsers with the extension.
- **Backdrop blur (Edge, CPU canvas, `blur(10px) saturate(1.3)`):**

  | Size | Full size | Shrunk 4× |
  | --- | --- | --- |
  | 1280×800 | 6.2 ms | 2.6 ms (down 0.4, blur 0.3, up 1.9) |
  | 1920×1080 | 13.7 ms | 5.2 ms (down 0.7, blur 0.6, up 3.9) |

  Only the tech demo's frosted panels use a backdrop filter; the pirates sample has none, so its HUD pays nothing.
- **Parked shadow maps:** a shadow-casting point or spot light that goes away parks with its map, undrawn, and the
  next such light takes it. No slots are reserved ahead of time: one point light's cube map at High is about 150 MB.

## Vitest on Windows: the failures it carried (2026-12-08)

Ten tests failed on this Windows machine at HEAD as well. Their causes, and the fixes:

- **Plugin import direction (`plugins/plugins.test.ts`):** it took a resolved import for a project file when it started
  with `/`, which no Windows path does, so the scans found nothing. It now asks `isAbsolute`.
- **esbuild-wasm's two thread tests (`loudnessSource.thread`, `profilerSource.thread`):** esbuild-wasm's launcher deletes
  every environment variable but four before the Go runtime starts, `SystemRoot` among them. Without it Node's OpenSSL
  can't seed its random generator on Windows (`ERR_OSSL_ENTROPY_SOURCE_STRENGTH_TOO_WEAK`), and the Go runtime asks for
  random bytes as it starts. `patches/esbuild-wasm+0.28.2.patch` keeps `SystemRoot`, matched without case (Git Bash
  spells it `SYSTEMROOT`). The export's package bundling (`node/packages.ts`) runs esbuild-wasm the same way.
- **The loudness capture test's timeout:** its in-process Worker delivered each message with a 0 ms timer, a whole
  15.5 ms timer tick on Windows, and 170 requests took longer than 5 s. A Worker message is a task, so the stand-ins
  (`loudnessSource.test.ts`, `cpuTrack.test.ts`, `cpuCountersTestSupport.ts`) use `setImmediate`.
- **Plural categories' order:** Node 26 lists `Intl.PluralRules` categories in CLDR's order, Node 22 alphabetically.
  `pluralCategories` sorts them into CLDR's order, so "Arabic needs zero, two, few and many" reads the same everywhere.
- **The pirates HUD's scoreboard:** keyed by team, it had two rows of one team for a moment after a player left (their
  ship still replicated, the bot that took the slot already there): Svelte's `each_key_duplicate`. Rows are keyed by the
  ship's entity.
- **The WebRTC shared port:** libjuice binds the shared UDP port with `SO_REUSEADDR`, which on Windows admits any later
  bind, so the test's "a second bind fails" check can't see the holder there. On Windows it reads `netstat`'s UDP table.
  Checked for its security cost: another process binding the server's port mid-session caught 21 stray packets in 60 s
  while the open lane still delivered 1,867 of 1,868 datagrams; it can catch a connecting client's packets, whose lane
  then times out onto the WebSocket (covered by "gives up on a lane that doesn't open in time"). The traffic is DTLS and
  ICE-authenticated. The multiplayer guide now warns against hosting on a shared Windows machine; libjuice not asking
  for `SO_EXCLUSIVEADDRUSE` is for upstream.
- **The desktop export's SDL3 lines:** compared with `src-tauri/Cargo.toml` as checked out, CRLF under Git for Windows.
  The comparison is by lines.

## Play's warm-up and the load deadline (ADR 0698) (2026-12-07/08)

Play's load against ADR 0616's 15 s deadline, at Cinematic. Measured in Edge (DXC, as WebView2) on the built editor
with one-off Playwright scripts (CPU profiles over CDP, Chrome traces), not committed. The dev server isn't used for
this: Svelte 5's dev build patches `Array.prototype.indexOf`, about 6 s of the window in `mesh.isReady`.

### Built
- Async compiles for every draw while a load waits, and 256-mesh warm batches behind the loading screen (ADR 0698 §1).
- Babylon's processed shader code and `#if` trees remembered across engines; KSL translations remembered (§2).
- Dirty marking skipped where it can't reach anything, one submesh walk for many materials, no mark for a texture's
  first matrix, batched observer removals (§3).
- graphics.spec: the Quality select is found by its exact name (the hair quality select matched too).
- The 2D light task's disabled pass draws into what its last pass draws (`render/babylon/lights2DPass.ts`). It drew into
  the first light texture, and Babylon refuses a graph whose task disables into another target: with several light or
  shadow textures the frame graph never built ("output texture of the task lights2d0 is different when it is enabled
  or disabled", the fly-through e2e at Low after the credits). Test: `tests/babylonLights2D.test.ts`.

### Measured
| Change | Warm-up draws left at the deadline | Warm-up done (after Play) |
|---|---|---|
| ADR 0697 only | 171–185, at 5–8 frames a second | long after |
| §1 (async during load, 256-mesh batches) | 187 | ≈ 28 s |
| + processed-effect and `#if` caches | 187 | ≈ 28 s, longest frame 6.0 → 5.3 s |
| + §3 and KSL translations | 112 | ≈ 25.4 s (deadline at ≈ 24.8 s) |
| + §4 two speeds (as Unreal), §5 frame draws wait for pipelines | 0 (ready ≈ 9–10 s after the load starts) | variants in the background after |

- The editor's World prepared only 142 of Play's ~475 effects, so the cross-engine cache helps less on the first Play
  than expected; the warm-up's variants (blend copies, probe copies, shadow passes) are the rest.
- Chrome trace of the load window: the GPU process's main thread spends 10.6–11.2 s in `APICreateShaderModule` for
  ~925 modules (about 12 ms each), and the renderer waits on it in `DawnClientSerializer::GetCommandSpace` (3.9 s). Once
  §2 and §3 were in, the page's own native calls (`writeBuffer`, `createBuffer`) took the waiting time instead.
- Tried and dropped: one warm batch of everything (6.4 s frame, done later); shared shader modules by code without
  Babylon's define comments (925 of 950 still distinct).

- §4/§5 modelled on Unreal (owner's guidance: when in doubt, do what Unreal or Unity does). Making every draw async at
  first broke the LOD and animation e2e specs: one-time draws outside the frame (Babylon's environment and BRDF lookup
  textures) were skipped once and never redrawn, so lit surfaces drew black. Only the frame's draws are async now.
- After the load the background variants keep frames at 150–200 ms for about 20 s in headless Edge (about 90 ms before
  Play): the GPU process parses their shader modules.

- Background batches paced as Unreal's background mode (4 meshes, once no compile is pending): frames after Play's load
  115–145 ms in headless Edge, from 150–200 ms.

## The tour's warm-up misses (ADR 0699) (2026-12-08)

The tour, played after Play's warm-up with two minutes for the background variants (a temporary e2e spec counting
"wasn't warmed up" lines):

| Change | Misses |
|---|---|
| ADR 0698 | 205 |
| + skin's subsurface targets while the scene has skin (§1) | 127 |
| + one build per material asset (`asset:` and bare references were two) | 127 |
| + an off shadow-casting Light keeps its map (§2), drawn while warming (§3) | 2 |

- Most misses came at once as the camera reached the village: its lanterns light (each turning on added a `SHADOWn`
  variant to every lit material) and the first character came into view (the subsurface layout).
- The one left: `coast_land_rocks_02`'s LOD crossfade variant on a batch, which the background warm-up hadn't reached
  in 120 s under the e2e browser's software GL. It draws a few frames late.
- `techdemo-sample.spec.ts` "plays to its title" failed 4 of 4 single-worker runs at HEAD; 4 of 6 pass with this work.

### Open
- `techdemo-sample.spec.ts` "plays to its title" is still flaky: the title shot changes too few pixels between captures
  under software GL in some runs. (Fixed 2026-12-08: its check counts finer colour steps; see ADR 0700's section.)
- WebGL2 has no asynchronous compiles: a variant the warm-up misses still stalls a frame there. (Wrong: Babylon compiles
  in parallel there too, ADR 0700 §2.)

## Baked reflection probes, capture culling, frame-graph builds without the materials' wait (ADR 0697) (2026-12-07)

The previous entry's freeze after a tier switch, done the way Unity and Unreal do it (ADR 0697). Checked with one-off
Playwright scripts against the dev editor (WebGPU, `?sample=techdemo`), not committed.

### Built
- **The two reflection probes are baked** (the tavern's, the curio shop's bay window), at 512 (Ultra), lightmaps
  loaded: `scenes/main.probes/tavern.env` (1.8 MB) and `curio_shop.env` (2.4 MB), `refresh: "baked"` in the prefabs
  and in `tools/tavern.mjs` and `tools/village.mjs`, listed in `LICENSES.md`. Opening the scene and switching tiers
  capture nothing now. Re-bake them with each probe's **Bake** button in the Inspector when the scenery around them
  changes (on a copy of the sample: the sample opens read-only).
- **A runtime capture skips meshes under 4 px** on a face of its resolution (`probeCapture.ts`): of the harbour's 1,514
  meshes a probe's capture drew about 1,150–1,210.
- **A frame-graph build no longer waits for every material** (`frameGraph.ts`): it waits for its passes' effects and
  the shadow maps, and the object renderers skip a mesh until its material is ready.
- **A bake waits for its faces' shaders**, since a frame graph no longer compiles everything first.
- **A tier change's pipelines compile asynchronously** (ADR 0697 §5, `pipelineReadiness.ts`): every draw whose pipeline
  is missing is skipped until its compile finishes, until a frame skips nothing new. The first switch to a new tier
  had stalled 9–15 s because one frame compiled hundreds of pipelines in the GPU process, and the next readback waited
  for all of them.

### Found while building
- **The probe copies of the parallax materials never drew** (the tavern's floor, walls, bar, sills): Babylon's
  `Material.clone` copies a texture by loading its URL again, and a parallax material's composed normal-and-height map
  has none, so the copy's normal map never loaded and the material was never ready. They were missing from the view
  inside the probe boxes and from every capture. Material copies now share such a texture (`materialClone.ts`).
- **Shadow maps drawn before their casters were ready** bound none of the terrain's textures (its material draws its
  own depth): "Texture "mycoHeight" not found in the material context" right after each tier switch. The build waits
  for shadow maps again.
- **A backdrop filter's scratch canvases were on the GPU** while the UI texture's canvas is on the CPU (ADR 0697 §6,
  `uiDrawnControl.ts`): drawing one back read it back from the GPU process, behind every compile there. One upload of
  the UI texture waited up to 11 s during Play's load (CPU profile: `getImageData`). They're CPU canvases now.
- **The swap-buffer error came from the parallax compose** (ADR 0697 §7, `parallax.ts`): between frames it went back
  to the canvas, opening a render pass on a texture the browser then presented. It only unbinds now.

### Measured (dev editor, WebGPU, Cinematic, headless Chromium on the GPU)
| | Before (previous entry) | Now |
|---|---|---|
| Longest frame, switch back to a tier seen before | 3.8 s (graph waiting), 71 s first probe capture | 0.4–0.8 s |
| Longest frame, first switch to a tier not seen yet | 12–20 s | 0.8 s (High), 0.8 s (Medium); 15.4 s and 9.0 s without §5 |
| GPU errors and binding warnings over open + 4 switches | the swap-buffer one | none |
| Longest UI readback during Play's load | 11 s | under 50 ms |
| Play's warm-up at the 15 s deadline (built editor too) | 188 draws left | 179–185 draws left |

### Still open
- **Play's warm-up still misses its 15 s deadline**, in the built editor as well. The window holds about 7 frames of
  1.5–2.8 s (the scene's setup and its own effects), because Play's World has its own engine and prepares every effect
  and compiles every pipeline again. Bigger warm batches behind the loading screen didn't fix it (one batch of
  everything made a 9 s frame and still finished after the deadline), so they were dropped. The candidates are a
  prepared-shader cache shared across engines, or reusing the editor's engine for Play. Either needs a record (ADR
  0697's open questions). The dev server adds Svelte 5's dev-only `Array.indexOf` patch (about 6 s in `mesh.isReady`):
  measure on a built editor.
- **Warm-up gaps:** spot and point lights' shadow-map variants (the warm mesh is outside the lamps' shadow frustums)
  and the subsurface pass's prepass variants (`PREPASS_*`, `SCENE_MRT_COUNT`). Most of the 152 "wasn't warmed up"
  lines are items the unfinished warm-up hadn't reached yet.

## WebGPU fixes: the editor at Cinematic, tier switches (2026-12-07)

The editor (Tauri, WebGPU) couldn't draw the harbour at Cinematic, and switching tiers threw every frame. Each cause
was found with a temporary e2e that opened the sample at Cinematic, switched tiers and pressed Play, logging the
console (removed afterwards).

### Fixed
- **"Vertex buffer count (10) exceeds the maximum (8)".** WebGPU allows 8 vertex buffers per pipeline; Babylon gives
  each attribute stream its own unless they're consecutive views of one buffer. A model mesh had position, normal,
  uv, uv2 and colour apart, plus world, previous world (velocity at Cinematic), lightmap placement and LOD fade.
  `modelVertices.ts` now uploads a model mesh's streams interleaved in one buffer (`getVerticesData` still reads them
  per stream), and decals (`decals.ts`) pack their five per-instance attributes into one instanced buffer.
- **"The number of samplers (17) in the Fragment stage exceeds the maximum per-stage limit (16)".** A lightmapped,
  area-lit material with five shadowed lights inside a probe volume. The probe volumes' samplers now compile out of
  lightmapped variants (`probeVolumePlugin.ts`), whose lightmap replaces them anyway (ADR 0690 §7).
- **"Trying to bind a null gpu texture … name=mycoVolumetricFog" and "A frame threw: Required member is undefined"**
  after a tier switch. Babylon's `FrameGraph.dispose` only resets its tasks; their owner disposes them. Ours didn't,
  so after every rebuild the old graph's volumetric fog task kept publishing the camera's grid from a released
  texture (and TAA stayed hooked, and every task's effects leaked). `frameGraph.ts` disposes the tasks with the graph.
  Separately, the fog plugin binds the atlas by what the *drawn* effect was compiled with (`effectDefines.ts`), as the
  lightmap plugin does: while Babylon hot-swaps to a new variant the old effect keeps drawing, and it declares the
  sampler even when the material's defines say fog is off. The froxel view also re-wraps its graph texture when the
  graph reallocates it.
- **"Write range (size 4096) does not fit in [Buffer … size1024]".** On WebGPU Babylon keeps an instanced mesh's
  registered per-instance attributes (lightmap placement, LOD fade) in one buffer per render pass, and when the
  instance count grows it replaces only the current pass's buffer; the other passes then overflow theirs every
  frame. `instancedBufferGuard.ts` drops a pass's buffer that is smaller than the data, so Babylon makes it again.
- **"Blending is enabled but color format (RGBA32Float) is not blendable".** The particle fog sphere copy and the
  wake field's GPU passes drew with whatever blend state the last draw left; they now turn blending off.
- **Every reflection probe capture marked every material dirty.** Babylon's linear `ReflectionProbe` turns image
  processing off around each face through `applyByPostProcess`'s setter, so each face made every mesh recompute its
  defines in every pass (seconds of the Play world's load, and a large share of its garbage collection).
  `probeCapture.ts` turns it off the way Babylon's object renderer does, without marking anything.
- **Each reflection probe had a drawing cube of its own**, six render passes each, and on WebGPU every pass gives every
  mesh a draw context with a uniform buffer per effect. The captures of one resolution now share one drawing cube
  (each probe keeps its own map), so a capture after the first reuses those passes.

### Still open
- **The first capture after a tier switch freezes the editor.** Measured with the harbour at Cinematic in the e2e
  browser: the first reflection probe capture after a switch took 71 s (later first captures 7 s and 31 s, and the next
  ones about 0.3 s), almost all of it in native `createBuffer`/`writeBuffer`. That capture draws 1,508 meshes into six
  face passes with effects that are new after the switch, and Babylon 9.32's WebGPU engine makes a uniform buffer per
  draw context per effect, plus per-pass instance buffers. Turning off its owner-keyed uniform slots made no difference.
  Ways forward: cull small meshes from 256–512 px probe faces, capture with fewer passes, or spread a recapture over
  frames.
- **Play's warm-up misses its 15 s deadline** (about 188 warm-up draws left). Play's World has its own engine, so
  nothing the editor compiled carries over, and its first frame graph build waits for every mesh's material in every
  pass (34 s after the fixes above, 40 s before). The warm-up draws nothing while the graph builds.
- "Destroyed texture … SwapBufferProvider used in a submit" still appears once, on an early editor frame.

## M9b: MakeHuman head (station 4) (2026-12-07)

### Built
- **Sources (plan §4.4 option B, the owner's choice), all CC0, fetched with plain curl into a scratch folder:**
  - MakeHuman's repository at commit `a8bc2d54ff0ac92e78ff71431b1023eda42bf482` (raw.githubusercontent.com): `makehuman/data/3dobjs/base.obj` (hm08) and the macro targets `caucasian-male-young` and `universal-male-young-averagemuscle-averageweight`. The repository's `LICENSE.md`/`LICENSE.ASSETS.md` and each file's header ("explicitly released as CC0 in september 2020") say CC0.
  - The MakeHuman system assets pack, `https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip` (its page lists every asset used as CC0): eyes `high-poly` with `brown_eye.png`, `eyebrow001`, `eyelashes02`, hair `short02`, skin `young_caucasian_male`. `prepare-assets.mjs` checks for the CC0 statement in every text file taken and in the `.mhmat` beside every image, and stops otherwise.
- **`tools/makehuman.mjs`** (run by `prepare-assets.mjs --only makehuman`): parses the OBJ, the targets and the `.mhclo` proxies; applies the targets; crops the body to head, neck and shoulders (8980 of ~26.7k triangles, no decimation, UVs kept); fits eyebrows, eyelashes and hair with MakeHuman's own proxy fitting (barycentric + scaled offset); repacks the skin's kept UV islands into a 1536² atlas at the texture's native resolution (`textures/makehuman/skin_color.jpg`); builds each eyeball from `meshkit.mjs`'s eye mesh (UV (0.5, 0.5) at the pupil) fitted to the high-poly eye's cornea box, with the iris edge measured from `brown_eye.png` (25.6°, stored as `irisUv` in the GLB's node extras for `c_eye.irisRadius`); re-cuts the eye texture into `iris.png`/`sclera.png`; and derives the strands' flow maps from a structure tensor (signs propagated along the most coherent neighbours), bleeding colour under transparent texels.
- **`tools/materials.mjs`:** bakes curvature, thickness (ray cast), specular and a pore normal map (3D noise over the baked positions) from `makehuman_head.glb` at 1024²; materials `c_skin`, `c_eye`, `c_hair`, `c_eyebrows`, `c_eyelashes` (hashed alpha through `alphaCutoff`), `c_plinth`. The prefab is a plinth with the head on it, yawed 14°; the fill area light (contact shadows) in front at the face, the sun behind for the rim. The eyes stay in the head (the cushion eyes and the hair tuft are gone: they didn't read beside a whole head), and the marble bust placeholder is removed from station 4. The viewpoint and plaque moved to frame the face; station 4's features caption changed in en, fr and de (`tools/ui.mjs`).
- **`tools/credits.mjs`** (run by `ui.mjs`): writes `CREDITS.md` and `ui/creditList.ts` from LICENSES.md's third-party table, so the credits can't drift from the licences; the Rigged Figure (CC BY 4.0, © 2017 Cesium) comes first under "Attribution required".
- Removed: `models/closeup_eyeball.glb`, `models/closeup_hair_tuft.glb`, `textures/closeup/{iris,sclera,hair_strands,hair_flow}.png`, `bust_normal.webp`, materials `c_stand_wood`, `c_brass`, `c_velvet`.

### Asset budget (tripwire 60 MB)
The sample folder is **45.6 MB**: the MakeHuman meshes 0.58 MB (head 206 KB, eyes 266 KB, hair 87 KB, eyelashes 11 KB, eyebrows 6 KB) and its textures 1.62 MB (the largest the hair flow map 490 KB and the iris 435 KB), the skin bakes 1.45 MB (`skin_specular.png` 1.0 MB, noise that PNG can't shrink; a JPG or WebP would be a third of it if the budget gets tight). Under the tripwire.

### Engine gaps found (reported, not worked around in engine code)
1. **The `eye` shader wants its own eyeball UV layout** (UV (0.5, 0.5) at the pupil, iris radius in UV), so MakeHuman's eye mesh can't be used as is: the tool builds a new eyeball and re-cuts the texture. An `eye` option for a planar iris texture on an imported mesh would take character packs directly.
2. **Strands are hashed alpha only (no alpha-to-coverage or blended pass):** eyebrows, eyelashes and the hair cap use `alphaCutoff`, so their edges rely on TAA at the close-up distance; MakeHuman's hair cap is one layer.
3. **The area light casts contact shadows only** (no shadow map), so the fill doesn't shadow the nose and brows onto the face beyond contact range.

### Not checked
The GPU look (no browser here): skin tone and scattering, ear translucency, iris size and refraction, the brows (MakeHuman's eyebrow texture is near black against the brown hair), the hair cap's hairline, the flow-map highlights, the plaque and viewpoint framing, tour shot 4.

## M10a: README, e2e smoke, web export, size check (2026-12-07)

### Built
- **`samples/techdemo/README.md`:** what the demo is, how to open it (`npm run dev`, `/editor.html?sample=techdemo`: the sample id is the folder name, which the `myco:samples` plugin in `vite.shared.ts` lists from every folder with a `project.json`, so nothing needed wiring; `src/editor/sampleTypes.ts` registers only Flappy's types for editor unit tests), the controls read from `input/*.input.json` and `FreeFlyCamera`, the station table with ADRs (from the `Station` components' `adrs`, plus 8, 9 and 12, which have no plaque), the tiers, the debug-link steps for an exported build (ADRs 0376, 0379, 0403 and `docs/wiki/guide/debug-link.md`: a web build with `--debug-listen --debug-lan` paired by room code, or `--debug-link 7790` to the desktop editor on the same machine), the tools' run order, and the credits with the CC BY 4.0 Rigged Figure named.
- **`sample.json`:** the start screen's description no longer says "in progress"; it names Play, the tour and the controls.
- **`tests/e2e/techdemo-sample.spec.ts`** (plan §5.1; not run here, the coordinator runs it):
  - fast: `openEditor(page, { sample: "techdemo" })`, Play, the top `UIScreens` screen goes from `loading` to `title`, `Graphics.tier.name` equals `Graphics.defaultQuality`, which equals `project.json`'s `platformDefaults[Graphics.platform]` (web → Ultra), the game view changes between captures at least 2 s and 2 frames apart for 10 s, no `pageerror` or console error.
  - `@slow`: Watch the tour (the title's `#tour` button focused through `UIView.query` + `UIButton.focused`, then Enter, as `ui-navigation.spec.ts` drives game UI), `Time.timeScale = 4` once the screens clear (the 200 s fly-through plus the finale's 36 s to the credits cue would otherwise take far longer under software GL), wait for the `credits` screen, then `timeScale` 1, `Graphics.quality = "Low"`, Back to the title, 10 s of changing captures at Low, Stop, no errors. Timeout 15 min. Run it with `--project=chromium-slow`.
  - Everything goes through the public `myco` API, the editor UI and captures. `fixtures.ts`'s `play()` takes an optional `startTimeout` (as `playWithAudio` does), because Play type-checks the sample's ~30 scripts in a cold worker.

### Web export (`npm run export -- samples/techdemo --out <scratch> --target web`)
- **Succeeds** in 5 min 42 s (the player built with `npm run build:player` first). 444 project files, 37 scripts. The 23 WAVs encode to Vorbis: 9.6 MB → 0.8 MB. `node serve.mjs` serves it (index, `game.json`, `myco.js`, the scene answer 200). The fly-through in the exported build wasn't watched (no browser here).
- **Size: 120 MB** (project 95.5 MB, of which the baked `.mycomesh` files are 65.3 MB beside the 14.8 MB of `.glb` they came from; player assets 24.1 MB; code 0.45 MB). This is plan §4.5's owner decision 2: `.mycomesh` stores float copies, not the meshopt streams, so the models grow about 4×; island_tree_01 alone is 10.1 MB baked from 2.8 MB.
- Warnings: `models/RiggedFigure.glb: its bone map wasn't guessed (the Animation plugin isn't active)` although the project enables every plugin (apparently the Node export doesn't apply the project's plugins to model import; not investigated; harmless here, the ragdoll and graphs list their bones explicitly). `clips/arcade_gull_flap.anim.json` (a `Skeleton2D` clip) is also compiled "for models/RiggedFigure.glb#Skeleton" (0 B raw → 304 B), because ADR 0371's export compiles every bone-track clip once per skeleton the build references; the runtime picks the one its Animator uses, so it only wastes the file.
- **The export ships `tools/`** (the generator scripts, 0.44 MB of `.mjs` and `sources.json`) under `project/tools/`: the exporter copies every non-script file and has no per-project exclude list.
- In this worktree the export first failed with `"svelte" isn't installed` (31 errors): `nodeUIRuntimeSource` reads Svelte's runtime from `<checkout>/node_modules/`, and a git worktree has none (Node's own resolution walks up to the main checkout's, the UI bundle's reader doesn't). A symlink to the main checkout's `node_modules` fixed it; not an issue in a normal checkout.

### Asset budget (tripwire 60 MB)
The sample folder is **40.5 MB** (38.6 MiB), under the tripwire: models 15.6 MB (26 GLBs), textures 10.1 MB, music 6.2 MB and audio 3.9 MB (all 22 kHz WAV), scenes 1.5 MB (the scene JSON 0.5 MB, the shore map 1.0 MB), prefabs 0.6 MB, tools 0.4 MB, terrain 0.4 MB, levels 0.3 MB, everything else under 0.1 MB a folder. By type: `.glb` 14.8 MB, `.wav` 9.6 MB, `.jpg` 5.9 MB, `.png` 2.3 MB, `.webp` 1.9 MB, `.json` 1.4 MB, `.waterdepth` 1.0 MB. Against plan §4.5: geometry 15.6 MB is over its 10 MB line (the scans decimated less than planned), textures and terrain are under theirs, audio 10 MB is over its 8 MB line as WAV but ships as 0.8 MB of Vorbis; lightmaps (M8) aren't in yet.

### Engine gaps found (reported, not worked around in engine code)
1. **Exports carry both a model's `.glb` and its baked `.mycomesh`**, and the bake is float data (owner decision §4.5 (2)): the web build is 3× the sample folder.
2. **No way to keep a project folder out of an export** (here `tools/`).
3. **The Node export reports the Animation plugin inactive** for a model's bone-map guess in a project that enables it.
4. **`Skeleton2D` clips are compiled against 3D model skeletons** at export (harmless, wasted bytes).
5. The animation guide (`docs/wiki/guide/animation.md`, "Debug link") still says no shipped editor can accept a connection; 0379 and 0403 built that. Not changed here (outside the sample).

### Tests
`npm run typecheck` is clean (it covers `tests/e2e`). The five techdemo Vitest files and `src/editor/samples.test.ts` pass (35 tests). `npm run test:quick -- related` found no tests for the changed files. No Playwright run.

### For the coordinator
- Run `npx playwright test --project=chromium techdemo-sample` and `npx playwright test --project=chromium-slow --trace off techdemo-sample` (the `@slow` test is skipped under `chromium`).
- Watch for: console errors the heavy scene raises under SwiftShader (any `console.error` fails both tests); the fast test's 90 s allowance for the loading screen and the frame waits (60 s for 2 frames) if software GL draws Ultra very slowly; the tour at 4× game speed reaching `credits` within 12 min.
- Manual (plan §5.1): serve the web export and watch the fly-through; a desktop export wasn't tried.

## M9: materials (2026-12-07)

### Built
- **Parallax occlusion (ADR 0691 §1).** `tools/prepare-assets.mjs` now writes the ambientCG displacement map (greyscale 1k WebP, `textures/materials/<set>_height.webp`) for Plaster001, PaintedPlaster017, Bricks105, RoofingTiles013A, PavingStones151 and Planks037A (plain curl, from the same 1K-JPG zips). `PARALLAX_HEIGHTS` in `tools/scenekit.mjs` holds each set's `heightScale` (cobbles 0.05, roof tiles 0.045, bricks 0.04, planks 0.03, painted plaster 0.025, lime plaster 0.02), and `pbrMaps(pbr)` (used by `Tool.material` and by `village.mjs`'s own helper) adds `heightMap` + `heightScale`, so every generator keeps parallax on a re-run. `tools/materials.mjs` added the same to the 34 existing material files drawing those sets (market square and cargo yard paving, every house's walls, gables and roofs, plinths, retaining and quay walls, chimneys, the lighthouse, the office, the tavern's walls, roof and floor, the gate, the regatta boats' decks); `parallax` stays at its default, `occlusion`.
- **The pier and the Dutch ship.** Poly Haven publishes no displacement map for `modular_wooden_pier` or `dutch_ship_medium`, so prepare-assets (`MODEL_PARALLAX`) derives a height from each surface's ambient occlusion (the pier's `planks_ao`, the hull's `hull_arm` red; blurred, stretched over its 2nd–98th percentile, half size), copies the surface's own colour, normal and metal/rough images out of the committed `.glb` unchanged (`textures/models/`), writes `materials/pier_planks.material.json` / `ship_hull.material.json`, and maps the surface to it in the model's sidecar `materials` (ADR 0089), so every instance draws it with no prefab change. Both surfaces are atlases of small UV islands, so their scales are small (0.015, 0.008).
- **Tiers** (`project.json`, written by `materials.mjs`): `parallaxSteps` Low 0 (offset parallax), Medium 8, High 16, Ultra 32, Cinematic 64 (the plan said 32; Cinematic is the screenshot tier above Ultra elsewhere too); `subsurface` off / low / medium / high / high. The plan's `sssSamples` is the engine's `subsurface` choice (32 samples at `high`).
- **Station 11:** two cobble tiles on the curio shop's bay floor, the same PavingStones151 maps at `heightScale` 0.08 with parallax occlusion (`gallery_pom`) and with `parallax: "off"` (`gallery_pom_flat`), side by side. Added to `village.mjs` and patched into its prefab and licence block without re-running it.
- **Station 4, the close-up (placeholder, plan §4.4 option D)** — `tools/materials.mjs`, nodes `c-`, prefab `prefabs/closeup/character_study.prefab.json` at the pier's west end (`c-study` at (−66.3, 1.75, 12), facing east along the pier, the low sun behind it), viewpoint `c-station-4` 4 m back at eye height. No head asset was picked or downloaded.
  - Back row: Poly Haven's `marble_bust_01` on a plinth, and beside it the same mesh drawn with `skin` (`c_skin`: scattering `#d1593a` / 3 mm, translucency 0.7, dual-lobe specular at the defaults). Its maps are baked by the tool from the bust's decoded mesh: curvature (red, mean normal turn per edge over welded seams), thickness (green, a ray cast through the head against the normal: ears and nostrils are thin), a generated specular map (oily patches, pores), and the bust's own normal map copied out of its `.glb`.
  - Front row: two eyeballs (`c_eye`) on a velvet cushion, 3× life size (the iris depth scales with the mesh, ADR 0691 §4). The eyeball is a generated mesh (`models/closeup_eyeball.glb`: 12 mm, a 0.7 mm cornea dome, UVs an azimuthal projection so UV (0.5, 0.5) is the pupil and the iris edge is at UV radius 0.086); procedural iris (fibres, collarette, crypts, pupil) and sclera (warmer toward the back, branching vessels) textures; `irisDepth` 2.5, limbal ring 0.12, `pupilScale` 1.1. A hair tuft (`c_hair`) on a brass clamp: 30 generated cards in two layers (`models/closeup_hair_tuft.glb`), a 4-variant strand strip with alpha and a flow map (strand direction, RG), double-sided, warm `rimTint` for the backlit glow; hashed alpha comes with TAA.
  - A fill area light (15 000 nits, 0.9 × 0.6 m) from the viewer's upper left with contact shadows; the sun is the rim.
  - **Plaque and fly-through:** `ui.mjs` now lists station 4 (plaque on the pier's north edge facing the deck, ADRs 0691 · 0688 · 0685; strings `station.4.*` en/fr/de; a 22 s shot whose DoF focus is keyed to the study). Re-running `ui.mjs` moved its `u-` nodes after the lighthouse's and office's in `main.scene.json` (content unchanged) and made the fly-through 200 s (9 shots). The pause menu's station list includes it.
- Run order: `prepare-assets.mjs` → `materials.mjs` → `ui.mjs`.

### Asset budget (tripwire 60 MB)
About +3.7 MB: the station 4 textures 1.9 MB (the hair strip PNG is 0.85 MB), the pier/hull images copied out of the models 1.1 MB, six height maps 0.5 MB, two generated meshes 0.16 MB. The sample is now ≈ 39 MB.

### Engine gaps found (reported, not worked around in engine code)
1. **Parallax on atlas surfaces samples across UV islands** (trim sheets such as the ship's hull): there is no per-island clamp, so the model surfaces' scales are kept small. Same for any glTF model's own material: there is no way to add only a height map to a model's material; the surface has to be replaced by a material asset (here through the sidecar).
2. **`builtin:sphere` can't carry the eye shader**: its UVs are latitude/longitude, but the eye wants UV (0.5, 0.5) at the pupil with a round iris; the study uses a generated eyeball. A built-in eyeball mesh (or an eye UV option) would help anyone trying the shader.
3. **No depth of field in free roam at a station:** only the fly-through's shot cameras key focus; the main camera's DoF is off and there is no focus volume or autofocus component. Station 4 is in focus only during the tour.
4. Area lights cast no shadow maps (contact shadows only), so the fill doesn't shadow the busts beyond the contact range.
5. Unchanged from 0691's notes: the skin maps ignore tiling; baked lightmaps aren't blurred by the skin pass; thickness from shadow-map depth isn't built.
6. Navigation (frozen) wasn't touched.

### Tests
- New `src/engine/tests/techdemoMaterials.test.ts` (5 tests): the parallax materials parse with height maps, draw occlusion, keep `heightScale` ≤ 0.08 and resolve every map in the project, and no material drawing a set with a height map misses it; the curio shop's tiles (with and without parallax); the pier's and ship's sidecars parse and name a surface their decoded models have; the tiers' `parallaxSteps` and `subsurface`; station 4's prefab carries the marble bust, the skin bust, two eyes and the hair tuft with their materials (skin maps, iris and sclera, flow map), a fill area light with contact shadows, the eyeball's pupil vertex is its most forward one after import, the station's plaque, viewpoint and en/fr/de captions; headless, the scene loads with no warning and draws the study's materials.
- `techdemoUi.test.ts`: the stations list now includes 4. `techdemoSample.test.ts`: four area lights (the tavern's three and the fill). Every techdemo test passes; `npm run typecheck` is clean.

### Check by eye (in a browser: `?sample=techdemo`, viewpoint "Station 4: The Character Study", then the village)
1. **Parallax:** the market cobbles, brick walls, roof tiles and plaster at grazing angles, Low (offset) against Ultra; swimming or stair-stepping; whether 0.05 on the cobbles is too much where the tiling is large; the pier's planks and the ship's hull for seams bleeding at UV island edges (lower `heightScale` in `MODEL_PARALLAX` if so); the tavern floor's SSR with parallax.
2. **Curio shop:** the two tiles side by side read as "with and without".
3. **Station 4:** whether the busts face the viewer (the bust is assumed to face +Z); the skin bust's colour, scattering and the ears glowing against the sun; whether the bust's carved normal map reads as skin or stone (lower `normalScale`); the eyes' refraction as the camera moves, the limbal ring, the vessels, the cornea highlight, and that they look at the viewer; the hair tuft's two highlights, backlit glow, cut-out edges with TAA; the fill's strength against the auto exposure; the plaque's placement on the pier edge; the tour's station 4 shot and its focus.

## M8: lightmaps (stations 6 and 7) (2026-12-07)

### Built
- **What bakes** (`contributeGI`, all set in data; the generator tools say the same, checked by rerunning `village.mjs`, `life.mjs` and `tavern.mjs` into a scratch copy, whose prefabs and GI nodes came out byte-identical):
  - **The tavern** (`t-tavern`, set up in M5): every static shape, the floor now at `lightmapScale` 1.5 (was 2) and the ceiling at 0.6, plinth and roof 0.5 (see the cube UV2 gap below). Lights as in M5: the sun, window area lights, the IES spot, the hearth and the candles `mixed`, the four lanterns `baked`.
  - **The market fronts:** the square's paving (0.25: a 6 m box mostly underground), retaining wall (0.35) and steps (0.5) in `main.scene.json` (the only scene edits besides `settings.lightmapping`); the house prefabs `house_a`–`d` (every built-in shape at 0.25, plinths 0.15; this covers all 13 houses, the 9 round the square and 4 elsewhere, since the prefab is shared); the three stall prefabs and the fish stall's frame (not its fish or gull); and the market's props `Barrel_01`, `wooden_crate_01`, `wicker_basket_01` (prefab-level; every instance is in the market). The curio shop's shell stays out (station 11's own lighting).
  - **UV2:** built-in shapes carry their hand-written UV2; the three prop models get theirs from the import's `lightmapUVs: "auto"` (xatlas; default, so their sidecars needed no change).
- **Settings** (`settings.lightmapping` in `main.scene.json`): `bounces` 4, everything else the default: `texelsPerUnit` 20, `maxAtlasSize` 2048, `samples` 256, `directional` on, `denoise` on, bilinear. Plan §4 asked for 1024 samples and 40 texels/m in the tavern; with the single-threaded wasm baker that is a 4–5 h bake (below), so 256 samples with the denoiser, and density by `lightmapScale`.
- **The bake, for real and headless:** `node tools/bake-lightmaps.mjs samples/techdemo` (new repo tool; documented at its head and in `docs/design/lightmaps/build-log.md`). It drives `src/plugins/lightmaps/editor/bake.ts`, the Lighting panel's own orchestration, with the committed wasm core in Node: the project read with `readProject`, the scene in an Editor World (`instantiateDocument`, as `npm run nav:bake` does), lightmap UVs generated inline, the panel's settings and mesh versions. `--status` prints whether the committed bake is current; `--licences` rewrites its `LICENSES.md` block (the bake does too).
  - **Result:** 673 renderers in one 2048 × 1024 atlas (≈ 2.0 M chart texels: tavern 1.14 M, houses 0.42 M, square and stalls 0.43 M), plus the tavern's light probe volume (15 × 5 × 13 = 975 probes) traced by the same baker. 3,653 M rays in 4,185 s (70 min; 0.87 M rays/s, one thread, container load 2–8 from other agents). The re-bake after the RGBD fix took 3,988 s (66 min, 0.92 M rays/s; deterministic seed, so the same texels, only encoded with the scale).
  - **Files:** `scenes/main.lightmaps/light-0.png` (2.1 MB), `dir-0.png` (1.9 MB), `lightmaps.json` (114 KB, `scale` 64), `scenes/main.probes/probes.lpv` (25 KB). `tools/bake-lightmaps.mjs --status` reads **current** (input hash `78b4eedd7aa27051`).
- **Probe volume:** the tavern's `LightProbeVolume` is now `refresh: "baked"`, `bakedData: "asset:scenes/main.probes/probes.lpv"` (prefab and `tavern.mjs`), so it no longer cube-bakes on load. The reflection probe stays `onLoad` (it captures after the lightmaps load, ADR 0690 §7).
- `LICENSES.md`: a `lightmaps` block written by the tool.

### Asset budget (tripwire 60 MB)
About 4.3 MB added (the atlases and the json). The sample is now ≈ 38 MB (39.8 MB counted by the size test's rule), under the tripwire; not raised.

### Engine fixes
- **RGBD lightmaps clipped light in physical units** (`render/lightmaps/rgbd.ts`, `format.ts`, `worldLightmaps.ts`, `babylon/lightmapPlugin.ts`, `plugins/lightmaps/editor/bake.ts`). RGBD holds at most 255, and the first bake of this scene (a 12,000 lux sun, lamps in lumen) clipped there in more than half its lit texels. An atlas entry now has an optional `scale` (a power of two fitting the brightest channel, `rgbdScaleFor`), written by the bake and multiplied back in the shader through a per-atlas define (`MYCO_LIGHTMAP_SCALE`). Additive (`myco.lightmaps@1`; older files read as scale 1). ADR 0690 §6 as-built note; tests in `lightmaps.test.ts` and `lightmapShader.test.ts`. The scene was baked again with it.

### Engine gaps found (reported, not worked around in engine code)
1. **The wasm baker is single-threaded and Node can't reach the native one.** 0.87 M rays/s here; 1024 samples (plan §4) would be ≈ 4.6 h. wasm threads (ADR 0690 §3, open) or a Node binding of `lb-core` with `threads` would make the plan's settings practical.
2. **Built-in cube UV2 gives every face the same cell**, whatever the cube's scale: a thin slab (floor, ceiling, walls) spends two thirds of its chart on its edges, so its big faces get ≈ 0.6 of the target density. The tavern's floor alone took 0.76 M of 1.6 M texels in the first trial bake. An area-proportional unwrap for scaled cubes (or packing by face) would fix it.
3. **Physical light units bake very bright values**, so dim texels in a bright atlas lose precision (RGBD's floor is about `scale / 2000`); BC6H or half-float storage (ADR 0690 open question) would avoid both this and the scale.
4. **The Lighting panel's atlas preview** shows stored values, not times `scale`, and its exposure is fixed at 1: for a physically lit scene it reads almost all white.
5. ~~**The warm-up warms only scale-1 lightmap variants**, so the first lightmapped draw of this scene compiles its scaled variant.~~ Closed 2026-12-07: warm meshes carry the atlas scale (`docs/design/lightmaps/build-log.md`).
6. **A prefab-level `contributeGI` lightmaps every instance**: there is no per-instance "don't bake" short of an override per renderer, so the 4 houses away from the square bake too (cheap at 0.25).
7. **Materials bake as constant colours** (ADR 0690 §8 as built): the tavern's planks, plaster and the houses' textures bounce their tint only.

### Tests
- New `src/engine/tests/techdemoLightmaps.test.ts` (4 tests, headless): the committed `lightmaps.json` parses as `myco.lightmaps@1` with no problems, its atlases decode at their recorded size, carry a scale, are lit (> 20 % of texels) with nothing non-finite and nothing clipped; its renderer keys are exactly the scene's static renderers (tavern, square, houses, stalls, a model prop) and its input hash is the scene's as the panel computes it (`lightmapStatus` reads `current`); the tavern volume is `baked` and its `.lpv` loads through `loadProbeVolumeFile` with the volume's grid and the bake's bounces, most probes valid and lit; in the running game (headless) every lightmapped renderer gets its atlas slot, the World's lightmaps read as active (so `baked` lights stop lighting in real time), and nothing warns about lightmaps or probes.
- `techdemoSample.test.ts`: the tavern probe expectation is now `refresh: "baked"` with its `bakedData`.
- Run: `npm run typecheck`; `npm run test:quick -- related` over the changed tests (techdemo, lightmaps, lightmap shader, mesh batches, the lightmaps plugin); `src/editor/samples.test.ts`. No Playwright.

### Check by eye (in a browser: `?sample=techdemo`, viewpoints "Station 6" and "Station 7")
1. **Brightness against the real-time light:** baked bounce in the tavern and under the market's awnings and eaves should match the probes on moving things (the fiddler, townsfolk) and not look washed out or dark. The units go through the new `scale`: if everything baked is ~16× too dark or bright, that's the scale path.
2. **The lanterns (baked):** they light nothing in real time once the lightmap is active; their pools on tables and floor come from the lightmap only. Check they're there and soft.
3. **Seams and leaks:** cube faces of walls, beams and the bar (built-in UV2 cells), light leaking under walls at floor level, dark lines between tavern floor and walls (dilation), and the houses' plinth tops at ground level.
4. **Directional lightmaps on normal-mapped planks and plaster:** relief should still shade under baked light.
5. **The props' xatlas UV2:** barrels, crates and baskets lightmapped without blotches; in the editor (import worker) and the game (inline) they should be identical.
6. **Density:** View > Draw mode > Lightmap texel density at both stations (the floor and the houses read low, by design).
7. **Exposure at the tavern door** with the baked interior.
8. **A few small charts read speckled** in a log-scaled look at the atlas (some props and window frames): the denoiser at 256 samples leaves noise on tiny charts. More samples need gap 1.

## M6: the arcade (2026-12-07)

### Built
- **Station 8, the arcade (`tools/arcade.mjs`, nodes `a-`).** One tool writes the art, the LDtk level, the import, the prefabs and the scene nodes; rerunning it is idempotent. Plan §8 named `tools/sprites.mjs` and a shader graph; the art went into `arcade.mjs` with the rest, and the screen uses a hand-written shader, as the brief asked.
  - **The cabinet** (`prefabs/arcade/cabinet.prefab.json`): built-in shapes (Wood098 sides, a lacquered body, bezel, control panel with joystick and two buttons, coin door, a marquee from a generated `marquee.png`) in the tavern's north-west corner (`a-cabinet`, a child of `t-tavern` at local (−5.35, 0, 5.05), screen facing into the room), a cyan point light for the screen's glow, and an `Arcade Controls` node with an `InputContext` (`input/arcade.input.json`, priority 20) that stays inactive until the viewer stands at the cabinet. Viewpoint `a-station-8`.
  - **The CRT screen:** `shaders/crt.shader.json` (`myco.shader@1`, lit target) with `crt.wgsl` and `crt.glsl`, both hand-written: barrel curvature (black outside the tube), scanlines at the render texture's 270 lines, an RGB aperture mask, a vignette and a 59 Hz flicker. The picture is emission (`Brightness` 5.5), so it glows in the dark room and feeds bloom. The glass is near-black with roughness 0.15, so SSR shows the room in it. Its `Screen` texture property is `textures/arcade/arcade.rendertexture.json` (480×270, LDR, point, clamp). A `FlipY` property (0) is there in case the render texture comes out upside down on one backend (check by eye).
  - **Harbour Runner** (`prefabs/arcade/harbour_runner.prefab.json`, instance `a-minigame` at (2400, 1100, 2400): far off the bay, high above the height fog, as spike 1 advised). Its orthographic camera (size 8.4375 = 270 px at 16 px per unit, near 0.5, far 20, `pixelPerfect` and `pixelSnapping`, `targetTexture` the render texture) frames a full-frame opaque backdrop (a dithered dusk with a sun and stars, `ArcadeBackdrop` layer), so nothing behind it can show. Sorting layers `ArcadeBackdrop`, `ArcadeSky`, `ArcadeWorld`, `ArcadeActors` (Y-sorted), `ArcadeFront`; shadow layer `Arcade`.
    - **Sprites:** `harbour_tiles.png` (128×96: 16 auto-tile quay-wall blobs, planks, barrel, bollard, rope, net, 4 wave frames, 4 sea-body frames, clouds, roofs, lighthouse, lamp, sign, grass, flag) and `harbour_sprites.png` (128×64: the sailor's idle/run/jump/fall frames, a crate, the gull's body and two wings, three splats), each with a generated normal map (`*_n.png`, the sidecar's `secondaryTextures.normalMap`), outlines on the runner and crate slices, and flipbooks `idle` (3 fps), `run` (10 fps), `jump` and `fall`. Everything is drawn by code (seeded), 16 px per unit, point-filtered.
    - **The level, authored in LDtk:** `levels/harbour-runner.ldtk` (LDtk 1.5.3 JSON: a 120×18 level with an IntGrid `Collision` layer (1 Solid, 2 Platform) whose auto-layer tiles are baked (662), a `Decor` tile layer (43 tiles) and 16 entities: PlayerStart, 8 crates, 2 gulls, lamps, the goal). It went through the engine's importer, `parseLdtkProject` + `writeNative` (ADR 0438, bundled into the tool with esbuild), with Solid → `full` and Platform → `oneWay` collision. The output is `levels/HarbourTiles.tileset.json`, `levels/harbour-runner.intgrid.tileset.json`, `levels/harbour-runner/Quay.prefab.json` (tilemaps, an invisible IntGrid tilemap with a `ShapeCollider2D`, the entities as `MapObject`s) and `World.world.prefab.json`. A test re-runs the import and compares it with the committed files.
    - **Native tilemaps** (`levels/harbour.tileset.json`): the sea is painted with the engine's own auto-tiler (`paintTerrain`): a surface tile (neighbour pattern, 4 animated wave frames) over a body of two weighted variants (plain and weed, each animated, random start), drawn in front at 0.88 opacity. Clouds (parallax 0.3) and the town skyline (parallax 0.55) sit on `ArcadeSky`.
    - **2D lights:** a global dusk light, four quay lamps (point lights with shadows, accurate normal maps, volume 0.18, flickering by `techdemo.ArcadeFlicker`), a freeform window glow, a sprite light through a lattice cookie (`lamp_cookie.png`), and a lantern on the runner. Shadow casters: a `CompositeShadowCaster2D` on the level and a `ShadowCaster2D` (shape `collider`) on the imported IntGrid walls, both added by override on the level instance. Crates and the runner cast sprite-shaped shadows.
    - **2D physics:** the runner is a `CharacterController2D` (`techdemo.HarbourRunner`: coyote time, jump buffer, short hops, Down + Jump calls `dropThrough()` on the planks, knockback); 8 crates in three stacks are `RigidBody2D` + `BoxCollider2D` that the runner shoves (and that come back if shoved into the sea); the planks are one-way IntGrid cells.
    - **2D skeletal animation:** two gulls with a `Skeleton2D` (bones body, near wing, far wing, from the sheet's `gull_body` skin) and skinned wing sprites, an Animator playing `clips/arcade_gull_flap.anim.json` (bone rotation tracks, 0.42 s loop), flown back and forth by `techdemo.ArcadeGull`. Touching one knocks the runner back.
    - **Decals:** 5 `Decal2D` splats in the prefab; at run time `Decals.stamp` adds gull splats and a tar splash where the runner falls in (8 s lifetime, 1.5 s fade).
    - **Sound:** 6 blip generators (`audio/arcade/*.generator.json`: jump, land, coin, hit, splash, start), played only while someone plays.
  - **Play:** `techdemo.ArcadeCabinet` wakes the mini-game (sets the instance active) when the free-fly camera comes within 22 m, and puts it back to sleep beyond 25 m, so its camera, lights and bodies cost nothing elsewhere. Asleep, it draws nothing into the render texture (what the screen shows then is check-by-eye item 11). Within 1.8 m the Arcade context switches on; **Enter** (Start) disables the `FreeFlyCamera`, seats the camera in front of the screen and hands the controls to the game (arrows/A-D or the stick, Space/Up/South to jump, Down + Jump to drop). **Escape** (Backspace, East) gives the camera back. Nobody playing means attract mode: the runner runs and jumps by itself (at walls, before gaps, now and then), the title shows and "PRESS ENTER" blinks.
  - `project.json`: the five arcade sorting layers (`ArcadeActors` Y-sorted), `lighting2D` (shadow layers Default and Arcade, the default Multiply blend style), and the `input/arcade.actions.json` action set. Nothing else changed.

### Asset budget (tripwire 60 MB)
About 0.5 MB added (the level, its import and the tileset ≈ 330 KB, all art 84 KB). The sample is still ≈ 29 MB.

### Engine fixes
None needed.

### Engine gaps found (reported, not worked around in engine code)
1. **Cameras have no layer or culling mask** (spike 1, still open): the skybox and analytic fog also draw in render-texture cameras. The mini-game hides this by sitting high above the fog with an opaque full-frame backdrop and a short far plane. It needs a camera-layer ADR; nothing was changed.
2. **The LDtk importer writes every tile layer on the `Default` sorting layer and ignores LDtk's layer parallax**; it has no option for either. The tool sets the level prefab's sorting layers after the import, and the parallax layers are native tilemaps.
3. **Imported LDtk tiles carry no animation, terrain or variants**, so the animated, auto-tiled sea is a native tileset beside the import. An importer mapping for LDtk enum tags (or custom tile data) to tile animation would close this.
4. **The `.ldtk` file's auto-layer tiles are baked, with an empty rule group**: the import reads them, but if someone edits the level in LDtk itself, LDtk regenerates nothing. Writing real LDtk auto-rules is LDtk's job; the tool owns the file.
5. **Per-call allocation in script APIs:** `InputPlayers.get()` and `this.input` build a new `PlayerInput` each call (the scripts cache one); `Transform.worldPosition` allocates and has no out-parameter form (read once in `start`); `Physics2D.raycast` allocates its hit (the attract pilot casts at most 10 times a second); `Animator.play` returns a new Promise (called only when the pose changes).
6. **`GameObject.findObjectOfType` has no `includeInactive`**, so a component on a sleeping node is found only through a reference (the test reaches Harbour Runner through the cabinet's `game` field).
7. **Headless, once loads settle between steps**, the Subtitles `UIView` warns that `@myco/ui/Subtitles.svelte` doesn't exist (no compiled Svelte UI in Vitest). Not arcade-related; the arcade test filters it next to the LOD note.

### Tests
- New `src/engine/tests/techdemoArcade.test.ts` (4 tests). (1) The prefabs carry every row-8 component: ortho camera with `pixelPerfect` and the render texture, all four `Light2D` types, shadow casters including the collider-shaped one on the tile walls, composite, `RigidBody2D`, `CharacterController2D`, `Skeleton2D`, flipbook and skeletal clips, `Decal2D`, a parallax layer, and the CRT material and input context on the cabinet. (2) The `.ldtk` re-imports through the engine's importer to exactly the committed files, with no warnings; the tilesets parse; the sea has animated, weighted variants. (3) The render texture, the CRT shader (parsed and compiled from both sources with no problems), materials, sprite sidecars (normal map, gull skin, outlines), clip, generators, input assets and `project.json` settings all parse cleanly. (4) Headless run: the game sleeps until the camera nears the cabinet, then wakes. In attract mode the gulls fly and the wing bone turns, and the top crate settles on the stack, which rests on the imported collision. Enter → playing, free-fly off. With no input the runner stands; the right arrow moves it more than 3 units with the run flipbook, and the left arrow flips it. Escape gives the camera back, walking away puts the game to sleep, and nothing warns.
- `techdemoSample.test.ts`, minimal edits: it registers the three arcade behaviours the scene now names, and expects the second action set.
- Run: `npm run typecheck`; `npm run test:quick -- related <changed scripts and tests> --run` (19 passed); the new file; `src/editor/samples.test.ts`, `audioSamplesParse.test.ts`, `audioFiles.test.ts` (scan every sample: 34 passed). No Playwright.

### Check by eye (in a browser: `?sample=techdemo`, viewpoint "Station 8: The Arcade")
1. **Render texture orientation on WebGL2 and WebGPU:** if the picture is upside down on one backend, set the CRT material's `FlipY` to 1 (and report it as an engine bug: a render texture should sample the same way on both).
2. **The CRT look:** curvature, scanline and mask strength, brightness against the room's exposure and bloom, whether 59 Hz flicker reads as flicker or as noise; the screen glow light.
3. **Pixel-perfect output:** 480×270 with no shimmering while the camera follows; sprites and tiles on whole texels.
4. **2D lights:** lamp shadows off the quay walls (composite caster), normal-mapped relief on tiles and the sailor, the cookie light, the window freeform, the dusk global level. Also check that `Sprite-Lit-Default` really is lit in this render texture camera.
5. **The gull's bones:** wing pivots and rotation direction (the rotation tracks assume CCW-positive degrees, Unity-style), the skinned wings joining the body, mirroring when it turns.
6. **Tilemaps:** auto-tiled quay walls, wave animation speed, weed variants, the parallax drift of clouds and skyline, Y-sorting of crates against the decor.
7. **Isolation:** nothing from the bay (sky, fog, sun, 3D lights) reaching the mini-game; the main camera never sees the mini-game at (2400, 1100, 2400).
8. **The cabinet:** its placement in the north-west corner (clear of the bar, tables and the window shafts), scale against the room, the marquee, and the seat position Enter moves the camera to.
9. **Respawning teleports the `CharacterController2D` by setting its transform:** check that the runner really reappears at the start after a fall or the goal (not headless-tested).
10. **Feel:** jump height (≈ 4.5 units) against the platforms, the attract pilot not getting stuck at the first wall, crate shoving.
11. **The screen while the game sleeps** (beyond 22 m, or before the first visit): black, or the last frame; seen through the tavern door it should not look broken.

## M7a: UI, interactive music, cinematics (stations 0 and 13) (2026-12-07)

### Built
- `tools/ui.mjs` (run by hand after `tavern.mjs`; scene nodes `u-`, its own `LICENSES.md` block). Outside its own files it touches only: `project.json` (appends `input/tour.actions.json` to `input.actionSets`), `audio.json` (`ducking`), the main camera (a `techdemo.Viewer`).
- **Svelte UI** (`ui/`): `Title` (Watch the tour / Explore / Settings / Credits, over station 0), `Loading` (progress bar: saved settings, terrain heights, 30 warm-up frames), `Pause` (resume, the station list that teleports, settings, back to the title), `Settings` (tabs Graphics: tier select and a switch per effect, greyed where the tier has it off; Audio: a slider per bus; Language: en/fr/de; Controls: shows a `UIControlMapper` (rebinding) with translated title and action names; Accessibility: subtitle size and background, reduced motion), `Caption` (station number, name, features, ADRs), `Credits` (from `ui/creditList.ts`, which the tool writes from `LICENSES.md`'s third-party table; the CC BY 4.0 Rigged Figure first, in a frame), `Stats` (F3: smoothed frame time and fps, `Graphics.tier`, the current station), `Plaque` (world space), `Compass` (inline SVG), `Theme` (shared global styles: frosted glass, brass buttons, form controls). Every string is a key in `strings/ui*.strings.json` or `strings/tour*.strings.json` (en, fr, de).
- **Stations:** a `techdemo.Station` data component on a plaque node per built station (1, 2, 3, 5, 6, 7, 10, 11) under `u-stations`: a brass plaque prefab (`prefabs/stations/plaque.prefab.json`) with a world-space `UIView` (600 × 340 at 2 mm per pixel, 4 updates a second) facing its station's viewpoint. `scripts/systems/stations.ts` (`StationSystem`, a class system) measures the active `Viewer` camera's distance to each plaque and switches heavy parts with `setActive` only when that changes (station 6: the brazier, the fish stall's mist and the two vendors within 70 m; station 7: the fiddler within 40 m), marks the station near (the plaque glows, the caption shows in free roam), and picks the music area. The tavern's candles and lanterns are deliberately not heavy parts: its probe volume bakes when the scene loads, and would bake them dark.
- **Game flow:** `scripts/behaviors/TourGame.ts` on `u-game` (with the `Tour` data component and the FreeRoam input context): loading → title (the `u-title-cam` high wide shot) → the fly-through → the finale → credits, or free roam (FreeFly, from the last station saved, else the pier foot) with the pause menu (holds the game with `Time.timeScale`). Outside free roam the free camera's node follows the camera that draws, so its `AudioListener` hears from there. `scripts/settings.ts`: per-effect switches (gate `PostProcessing` and `Fog` fields, never above what the scene authored), bus volumes and the last station saved with `Storage` (`techdemo.settings`); tier, language, subtitles and reduced motion through `Graphics`, `Locale`, `Subtitles` and `UIPreferences`, which save themselves.
- **Interactive music** (`scripts/systems/presentation.ts` `MusicSystem`): `music/harbour.playlist.json`, a Switch playlist on an `Area` parameter (exterior, market, tavern, finale; bar-quantised 4-beat crossfades, 8 beats into the finale) over generated stems (100 bpm, 8-bar 19.2 s loops; pad and harp outside, plus frame drum, shaker, bass and penny whistle in the market, a quiet drone bed in the tavern under the fiddler's spatial jig, strings and bells for the finale). The plan's `music/harbour.music.json` predates ADR 0343, which made interactive music a playlist; the file is a `*.playlist.json`. Two stingers (a bell arpeggio at each fly-through cut, a swell into the finale) are Clip playlists the timelines' audio tracks play. `audio.json`: the Voice bus ducks Music (−8 dB) and Ambience (−5 dB).
- **Fly-through** (`cinematics/flythrough.timeline.json`, 178 s, director `u-flythrough`): a 22 s shot per station dollying toward its viewpoint, alternating between two shot cameras (`Shot A`, `Shot B`) cut by activation tracks; DoF focus distance and range keyed per shot; a caption cue node per station (`techdemo.CaptionCue`, switched by an activation track; the caption card shows its station); a stinger at each cut; markers naming each station. The Cinematic input context (`u-ctx-cinematic`): Escape / east button skips to free roam, Space / Start pauses and plays.
- **Finale** (`cinematics/finale.timeline.json`, 42 s, director `u-finale`, station 13): the camera pulls back west and up over the bay; the sun's intensity falls to 8 % (its `"Sun"` tracks are bound to the scene's sun with `bindingTracks`; its direction isn't keyed) while the exposure rises; four groups of dusk lanterns (`prefabs/stations/dusk_lantern.prefab.json`) light west to east (pier, cargo yard, market, the curio shop's lane); a cue node (`techdemo.ScreenCue`) opens the credits at 36 s (`ScreenCueSystem`). `TourGame` puts the sun's intensity back when the finale ends.
- Input: `input/tour.actions.json` (action set `techdemo.TourInput`: tourPause, tourStats, tourSkip, tourPlayPause), `input/freeroam.input.json`, `input/cinematic.input.json`.

### Asset budget (tripwire 60 MB)
Added about 6.4 MB, almost all the generated music (7 stems and 2 stingers, 22 kHz mono 16-bit WAV). The sample is now ≈ 35 MB.

### Engine gaps found (reported, not worked around in engine code)
1. **Timelines don't deliver `event` keys, and `marker` keys make no runtime records**, so a caption marker or a "marker → Credits" can't reach a script. Worked around in data: cue nodes switched by activation tracks, read by a system (`CaptionCue`, `ScreenCue`). The markers stay in the files as labels.
2. **A plain `.css` file a component imports isn't registered under Vitest**: `hostSheets()` listed the component's own CSS but not `ui/theme.css`, and every `var(--…)` from it was reported undefined. (Vitest likely serves `.css` imports itself, before the UI plugin's `resolveId`.) Not checked in the editor or a game build. The theme is a component instead (`ui/Theme.svelte`, `:global` rules), which registers on import in every host.
3. **No per-field tier override.** The Graphics tab's effect switches can only turn off what the tier allows, by gating `PostProcessing`/`Fog` fields on every camera and fog; there is no API to override one tier field (say, SSR on Medium).
4. **`TimelineDirector` has no public playing / paused state**; `TourGame` tracks its own plays to make play/pause a toggle.
5. **`GameObject.findObjectsOfType` skips inactive nodes**, so settings applied at load miss the cinematic cameras (inactive until their shot); `TourGame` applies them to its camera list when a timeline starts.
6. **`Transform.worldPosition` / `worldRotation` allocate** and have no into-variant: the free camera following the drawing camera outside free roam costs two small objects a frame. The `StationSystem` reads local positions (plaques and cameras sit under unmoved groups), so it allocates nothing per frame.
7. **`UIControlMapper`'s own words (`text`) are English** unless a script sets them; the demo translates its title and action names, not its status lines and buttons.
8. **Action set ids share a namespace with data components**: an action set called `techdemo.Tour` was refused because the `Tour` data component has that id. Renamed `techdemo.TourInput`; the warning was clear.
9. **The frosted glass blurs only the UI below it**, not the 3D scene behind the screen (`backdrop-filter` doesn't sample the rendered scene).
10. The `Station` row first came to 261 bytes (over the 256-byte warning); `adrs` is a `str32` now.
11. Navigation (frozen) wasn't touched; the market test passes with the vendors switched off and on again.

### Tests
- `src/engine/tests/techdemoUi.test.ts` (new, 4 tests): every view's component exists and every string key the screens and scripts use (literal keys, the keys built from tab, size, bus, effect and action lists, every station's) is in en, fr and de, and the credits name the CC BY figure; both timelines, every music playlist and `audio.json` parse with no problems, every track names a child of its director (or a bound track), every audio key's file exists, the finale keys only the sun's intensity, the Switch has the four areas, Voice ducks Music and Ambience, every input mapping names an action; headless with the compiled Svelte UI: loading reaches the title, Watch the tour shows Shot A and station 1's caption, a seek near the end hands over to the finale, a seek near the finale's end lights the last lantern group and opens the credits, back to the title, with no warning; the StationSystem switches the market's heavy parts off at the meadow and on at the market, shows the near station's caption and picks the market music; the pause menu holds the game; the settings and the last station are saved through `Storage`.
- `techdemoSample.test.ts`: the game now starts at the title (free camera off), so the village, cargo-yard and market tests call `TourGame.explore()` first (the market test from station 6, where its heavy parts are on); it imports the new scripts and serves the sample's Svelte UI; the action-set check allows the tour's set.

### Not done in M7a (M7b and later)
- The lighthouse, the harbour master's office and the regatta (M7b); the finale's lighthouse sweep and fireflies come with the lighthouse.
- Free roam still flies (`FreeFlyCamera`); the plan's `CharacterController` walker isn't built. No intro video, no glyph prompts, no `scripts/systems/lanterns.ts` (the finale's lanterns are switched by its timeline).
- The fly-through visits the built stations only (1, 2, 3, 5, 6, 7, 10, 11).
- Nothing was seen in a browser. Check by eye: the plaques' placement (some may sit inside props or face oddly) and readability; the title shot; each fly-through shot (station 7's camera trucks inside the tavern; station 2's plaque is on the pier deck, 30 m from its viewpoint); DoF focus; the cuts; the finale's pull-back, dusk exposure and lantern positions (some may clip walls); the screens' layout at 1080p (the rebinding screen draws over the Settings card's right side); the frosted glass; the music's mix and crossfades against the jig and the barks; the ducking; Escape closing a menu without reopening the pause menu.

## M7b: the lighthouse, the harbour master's office and the regatta (2026-12-07)

### Built
- **Station 9, the lighthouse (`tools/lighthouse.mjs`, nodes `lh-`):** `prefabs/lighthouse/lighthouse.prefab.json` on the north headland at (−196, 38, 198), built-in shapes only: a stone plinth, a white tower with red bands (19.2 m), an iron gallery with posts and rails, a glazed lantern room (panes don't cast shadows), a copper dome, the keeper's cottage. The lens carriage (`techdemo.LighthouseLens`) turns once per 12 s on a looping linear tween (0424) of an angle field (a quaternion tween can't turn 360°); it carries the lens (`physical`: transmission 0.9, IOR 1.52, iridescence 0.6), iridescent prism rings and bull's-eyes, the lamp, and two opposed volumetric spot beams (candela 180 000, 7°, `volumetricIntensity` 5, PCSS shadows, tilted 1.5° down) that sweep with it. A `FogVolume` hangs over the cliff edge, `effects/lighthouse_wind.particles.json` blows spindrift across the headland, and `techdemo.WindZone` gives the camera's `CameraShake` the `handheld` noise (faded by distance, restored outside 45 m). Strings `lighthouse.*` en/fr/de; viewpoint `lh-station-9`.
- **Station 12, the harbour master's office (`tools/office.mjs`, nodes `h-`):** `prefabs/office/office.prefab.json` on the beach south of the cargo yard at (16, 2.55, −46), clear of the yard and the tavern: plinth, plaster walls, a 45° tiled roof, door, lit windows, a generated "HARBOUR MASTER" sign, a wall lantern, a signal mast with three flags. In front stands the board: `UIView` mode `world` (`ui/HarbourBoard.svelte`, 800×600 at 3 mm a pixel), `techdemo.HarbourBoard`, and the office's `InputContext` (`input/office.input.json`: L latency, P loss, B rebind; the d-pad left/right/up). Its action set `input/office.actions.json` is in `project.json` `input.actionSets`.
- **The regatta:** `project.json` `bootstrap` declares Main, RegattaServer (`server`, `sendRate` 20) and RegattaClient (`client`), neither rendering nor taking input, both loading `scenes/regatta.scene.json`: two sailboats (`net.Replicated` in group `regatta`: blue `predicted`, red `interpolated`; `techdemo.RegattaBoat`) and three course marks, the far one `Replicated` with `relevantDistance` 24 (interest, 0121). `scripts/systems/regatta.ts` holds class systems (`@system`, `ISystem`): an autopilot helm writing a `defineInput` rudder for the boat the client owns, the move in `PredictedSimulationSystemGroup` (the server runs every boat, the client predicts its own), ownership (lane 0 goes to the first open connection, which also `Interest.join`s "regatta"), and two presentation systems that copy the server's truth and the client's view into a shared, preallocated mirror (no per-frame allocation). The Main World shows the **client's view**: `techdemo.RegattaView` poses the two display sailboats (`prefabs/office/sailboat_*`, kinematic Buoyancy, WaterWake) from the client World, a glowing marker over each (`server_marker_*`) from the server World, and lights the far mark's lamp while the client is sent it. So the predicted blue boat sails level with (or ahead of) its marker, the interpolated red boat trails its marker by the latency plus the buffer, and the lamp goes dark when the blue boat leaves the far mark's range.
- **The board:** Latency (20 ↔ 220 ms ± 30) and Loss (0 ↔ 10%) buttons or keys; it shows the client's measured round trip, whether the blue boat is predicted, whether the far mark is relevant, the rebinding prompt (`PlayerInput.prompt` / `rebind`), the debug-link instructions and a note on split-screen. Every string is by key (`office.*`, en/fr/de). It refreshes four times a second and rebuilds its props only when the text changed.

### Choices
- **Client view, not split view.** Only one World renders in a build (0034) and a render texture can't cross Worlds, so the bay shows the client World's boats and the server's truth as markers over them, instead of a second picture.
- **Link conditions by recreation.** No game-code call changes a running link's simulated conditions (the editor's network sliders reach inside the session), so the board unloads the client World and creates a template (`RegattaClient Calm/Lag/Lossy/Storm`) whose declared loopback link has the conditions, each on its own path. The server keeps racing; the new client is handed the blue boat within a round trip.
- **Shadow quality.** The plan's `shadowQuality: "high"` doesn't exist; the beams use `pcss`, the highest.
- **Prefab folders.** Per area (`prefabs/lighthouse/`, `prefabs/office/`), as M2–M5 did, not the plan's `prefabs/stations/`.

### Asset budget (tripwire 60 MB)
About 130 KB: JSON prefabs, scenes, materials, strings, one generated 512×128 sign. The materials reuse the ambientCG sets already in the sample. The sample is still ≈ 29 MB.

### Engine gaps found (reported, not worked around in engine code)
1. **No public call to change a running link's conditions** (latency, jitter, loss). The editor's net tools do it internally. A `WorldHandle.setLinkConditions(options)` (or a `Connection`-level one) would let the board change them in place instead of recreating the client World, and keep the connection's prediction history.
2. **No way to show another World's view in the rendering World** (a render texture or a camera from a non-rendering World). A split "server | client" picture would need it.
3. **Script modules outlive Worlds and Engines**, so module state the regatta Worlds share with Main (the mirror) has to be reset by hand on the next Play (`resetRegattaMirror`, called by the board's `start`). A per-Engine shared-data channel between Worlds would avoid it.
4. **A quaternion tween can't turn a full circle** (0° and 360° are the same rotation): the lens tweens a number and sets its yaw. A `tween(transform, "eulerAngles.y", …)` or an angle-axis tween would do it directly.
5. **`tween(this, "field", …)` doesn't type-check inside a class** (`TweenField<this>` stays deferred); `this as Class` works.
6. **Headless, a sample's Svelte UI warns** (`"ui/HarbourBoard.svelte" isn't a compiled Svelte component`) unless the test serves compiled modules (`serveSampleUI`); the same as gap 5 of M4/M5 for the built-in subtitles.
7. Plan items not available: the lighthouse models the plan mentions (caged hanging light, signal flashlight) weren't prepared; the lighthouse is shapes. Cloud shadows wait on 0689.

### Tests
`techdemoStations.test.ts` (5 tests, headless, public API): the lighthouse prefab's spot beams (volumetric, PCSS) are under the turning carriage, the lens material is physical with transmission and iridescence, every material parses, the fog volume, wind effect and wind zone are there; the office prefab's world UIView, board and input context, the regatta scene's predicted/interpolated boats in the `regatta` group, its marks equal to `REGATTA_MARKS` and the far mark's relevance; `project.json`'s bootstrap validates and its templates and links match `REGATTA_LINKS`; both stations' strings in en/fr/de. Running (one virtual clock for the loopback link and the Worlds): the three Worlds boot with their tags, the server's blue boat sails more than 8 m in 4 s, the client sees both boats within 3 m of the server, predicts the blue one and interpolates the red one, the bay's display boat follows the client; the board's Svelte view shows its title and "Latency: 20 ms"; its latency toggle replaces RegattaClient with RegattaClient Lag, which reconnects, predicts the blue boat again and measures a round trip over 350 ms, and the board says 220 ms. The lens turns 30° a second with its beams, and the wind zone sets the camera's noise to `handheld` near the lighthouse and restores `none` away from it. `techdemoSample.test.ts`: imports the new scripts so the regatta scene loads, the action-set expectation now allows the office's set, and the harbour has 4 wakes (the two regatta boats).

### Not done in M7b
- **Split-screen** (two local players): not built; the demo has one camera and one view, and the board says so.
- The station system that pauses the regatta Worlds away from the office (plan §2.2) isn't there yet: the regatta runs all the time.
- The board's stats overlay (bytes, snapshots) beyond the round trip.
- Nothing was seen in a browser. Check by eye: the beams' volumetric sweep and PCSS shadows from the gallery posts, the lens's iridescence and transmission, the cliff fog's placement, the spindrift's direction, the camera shake's strength on the headland; the office's roof (a 45° cube) and sign, the board's legibility and orientation (it faces north, toward the yard), its buttons by mouse, the rebinding flow; the sailboats' look and wakes, whether the markers over them read as "server", the lamp on the far mark, and how the boats behave with Lag/Lossy/Storm (snaps of the blue boat, the red boat's lag).

## M4 + M5: market life, the tavern (2026-12-07)

### Built
- `tools/scenekit.mjs`: what `life.mjs` and `tavern.mjs` share (a `Tool` that owns one id prefix and one `LICENSES.md` block and merges only its own scene nodes; quaternion and scene-node helpers; generated sprites; mono WAV writing, speech-like babble, loop crossfades). `village.mjs` predates it and is unchanged.
- **Station 6, market life (`tools/life.mjs`, nodes `l-`):**
  - Particles: chimney smoke on all 10 house chimneys (effect type `ambient`, half resolution, soft particles, an extra `volumetricFog` output so the smoke lands in the froxel fog), ice mist over the fish stall's ice bed, a brazier (additive flames; sparks that bounce off colliders (`update.collisionColliders`), stretched, with an extra trail output; smoke) with a flickering point light and a spatial crackle, gull feathers (a `burst` effect type, colliding) from a gull perched on the fish stall.
  - Townsfolk: the Khronos Rigged Figure (its only clip is a two-key arm pose) with three clips the tool authors from the rig's rest pose (`clips/townsfolk_{idle,walk,talk}.anim.json`), an Animator graph (`graphs/townsfolk.animgraph.json`: a 1D blend space stand/walk/brisk on `speed`, a state machine Idle/Move/Talk, a rig `lookAt` over the spine and neck), animation LOD by distance. 8 walkers (`NavAgent`, agent type `villager`) stroll between 12 stops on the square's baked navmesh (`NavChunk` → `scenes/main.nav.bin`, 87 polygons, baked with `npm run nav:bake -- samples/techdemo`); the stalls, barrels, lamps, the fish stall and the brazier are `NavObstacle` boxes. `techdemo.Townsfolk` only picks the next stop and feeds `speed`. Two vendors (Maud, Tobias) stand behind stalls. Every figure's look-at goal is the camera, set in scene data (`Animator.ikTargetNodes` override → `{"$node": "camera"}`).
  - Sound (all generated: no source data, nothing to license): the crowd's murmur (an `AudioZone` over the square, heard from its edge), the brazier's crackle, 10 bark voices (babble; the words are in the subtitles). `audio.json` (buses Master/Music/Ambience/SFX/Voice/UI, occlusion layer `Walls`, localised root `audio/vo`). The camera has the `AudioListener`.
  - Barks and subtitles: a line table (`audio/vo/market.lines.json`) whose subtitles live in `strings/barks.strings.json`, dialogue events `market.vendor` (picked by a `topic` argument: fish, fruit, late) and `market.passerby`, the line index, speakers with name keys and colours in `project.json` `subtitles`, one `SubtitleDisplay`. `techdemo.Barker` calls `Audio.say` when the listener comes near and asks the graph for the Talk gesture.
  - Localisation: `project.json` `languages` en (reference), fr, de; every string table (barks, speaker names, the station captions in `strings/stations.strings.json`) has French and German translations.
- **Station 7, the tavern (`tools/tavern.mjs`, nodes `t-`):**
  - `prefabs/tavern/tavern.prefab.json`, a room of built-in shapes on a stone plinth east of the cargo yard (floor 4.8 m): a polished plank floor (Planks037A, roughness 0.3, clear coat) for SSR, whitewashed walls, beams, a crow-stepped gable roof, three west windows the setting sun shines straight through, an open door to the north with steps down, a hearth, a bar with shelves and 37 bottles, tables, stools, barrels. The camera's SSR and SSGI were already on.
  - Lighting: a `LightProbeVolume` (1 m spacing, 2 bounces, `refresh: onLoad`), a box-projected `ReflectionProbe` (`onLoad`), an area light (nits) in each window, an IES-profiled spot over the bar (`lights/tavern_bar.ies`, an LM-63 profile the tool writes: a bright ring at 35°), the hearth's flickering firelight (PCF shadows), 7 candles (flickering point lights) and 4 lanterns (`prefabs/tavern/candle|lantern.prefab.json`), fog volumes along the three window shafts (tilted 6° with the sun) and a faint room haze.
  - Lightmap set-up: every static mesh has `contributeGI: true` (the floor at `lightmapScale` 2, plinth and roof at 0.5); the window lights, the spot, the hearth and the candles are `bakeMode: mixed`, the lanterns `baked`, the sun `mixed`. **The bake itself is the next step** (Lighting > Bake in the editor); until it runs, the baked lanterns still light in real time.
  - Sound: walls and windows are `AudioOccluder`s (concrete; the panes glass) with box colliders on the `Walls` layer; a `room` `AudioReverbZone`; the room's murmur (an `AudioZone` heard inside); the hearth's crackle; a fiddler (the townsfolk figure, idle, looking at the camera) playing a generated 17 s jig (fiddle, drone, foot taps) as a spatial, occluded source on the Music bus.
  - Chimney smoke on the tavern's stack (life's prefab); viewpoint `t-station-7`.

### Asset budget (tripwire 60 MB)
Added about 4.7 MB, almost all generated sound (3.8 MB: crowd murmur, crackle, 10 barks, room murmur, the jig; 22 kHz mono 16-bit WAV), plus the navmesh (60 KB), clips (80 KB), sprites. The sample is now ≈ 29 MB. Compressing the WAVs (the audio importer's encode) would take most of that back.

### Engine fix
- **A project folder read headless couldn't list its files** (`src/node/projectFolder.ts`): its asset source had no `paths()`, so `Locale` found no string tables and every subtitle (`AudioLineHandle.text`) was null in headless runs and the CLI. It now lists them (ADR 0356 finds string tables by name).

### Engine gaps found (reported, not worked around in engine code)
1. **No heat-shimmer / distortion particle output.** The brazier has no heat haze; an output that offsets the scene colour behind it (a screen-space refraction quad) would add it.
2. **The Rigged Figure has no locomotion clip**, and the engine has no procedural walk; the clips are authored by the tool from rest-pose bone turns (a rough walk; check by eye).
3. **The look-at's bone axes are a guess.** The figure's bones come from a Z-up export; `forward [0, 1, 0]`, `up [0, 0, 1]` in the graph's `lookAt` node may turn the head the wrong way. The Animator has no gizmo or warning for that.
4. **Village props have no colliders**, so the navmesh obstacles are separate `NavObstacle` boxes (`l-obstacles`) duplicating the stalls' footprints; moving a stall needs both moved.
5. **`UIView` on the built-in `SubtitleDisplay` warns headless** (`there's no component "@myco/ui/Subtitles.svelte"`): the built-in UI modules aren't registered in a headless World.
6. Navigation (frozen) behaved: the bake, headless loading, paths and agent motion all worked; no navigation bug found. NavGroups weren't used.

### Tests
`techdemoSample.test.ts` (15 tests): the M4 prefabs' components; every effect, clip, graph, line table, dialogue, string table and translation parses with no problems, every bark has its voice and fr/de subtitles; headless, chimney smoke, the crowd zone and the subtitle display load, every figure's look-at follows the camera, the navmesh loads, at least 6 of 8 walkers move more than 3 m in 20 s without a failed path while staying on the paving, the graph reaches Move, and `Audio.say` picks a fish line for Maud whose subtitle changes with `Locale.setLanguage` fr/de; the M5 prefabs' probes, lights (area, IES, bake modes), occluders on the `Walls` layer, reverb, music, the IES file parses; headless, the tavern's probes, lights, flickering candles, fog volumes and audio zones load.

### Not done in M4/M5
- The lightmap bake (next step: bake in the editor, commit the lightmaps and `.lpv`/envmap files, then switch the probes to `refresh: baked` if the load-time bake costs too much).
- Nothing was seen in a browser: the GPU look is unchecked. Check by eye: the walk clip and the look-at axes; the window shafts' fog against the sun; the area lights' direction (the node's +Z, turned east); the IES ring on the bar; candle and hearth flicker; SSR on the floor; whether the roof's gables close the attic; the chimney smoke's volumetric output; the jig and barks' loudness.
- Spatial bark e2e: none (audio e2e kept light).

## M2 + M3: village, pier, harbour, cargo yard (2026-12-07)

### Built
- `tools/village.mjs` (run by hand): writes the materials, prefabs, generated textures, input assets and the villager's graph, and merges its scene nodes into `scenes/main.scene.json`. It owns only nodes whose id starts with `v-` (plus the camera's `CameraShake`), so re-running it never clobbers the M1 layout or hand edits elsewhere. It rewrites its own block of `LICENSES.md`.
- `tools/prepare-assets.mjs` gained ambientCG surface materials (colour, OpenGL normal, packed ARM = AO/roughness/metalness in glTF's layout, so one map feeds `occlusionMap` and `metalRoughMap`; 1k JPG), decal sheets (Leaking012A has no opacity map: alpha comes from its roughness streaks, colour a flat grime tint), and Khronos sample models copied as they are after their `metadata.json` licence is checked (CC0 or CC-BY 4.0 only).
- **Station 3 (pier):** 30 sections of `modular_wooden_pier` (three section meshes, `#name` references), re-based so the deck top is the prefab origin; outer sections stretch their piles to the seabed (y scale). 10 pier lantern posts (point lights), rope rails (LineRenderer, generated rope texture), tar and wet-plank decals, 4 gulls with TrailRenderers (`techdemo.Glide` moves them).
- **Station 6 (market, static part):** a paved terrace at the slope's high point with a brick retaining wall and steps, 5 stalls (wood frames, sheen-cloth awnings over Fabric085), baskets, apples, lemons, crates, barrels (repeated props: automatic instancing), 8 square lamps + 5 road lamps + 3 yard lamps (street_lamp_01 + point lights), 4 bunting lines (LineRenderer with a generated flag strip), puddle decals (multiply), posters (decals, SVG drawn by the tool).
- **Village:** 13 houses from 4 prefabs (6–8 m square, 5–7.6 m high): built-in cubes with ambientCG Plaster001 / PaintedPlaster017 / Bricks105 walls, RoofingTiles013A roofs, Wood098 doors and frames, a stone plinth into the slope, a 45° gable (a cube on its edge), chimney, framed windows (two thirds lit with emission), a wall lantern (point light) and dirt decals under the eaves. No `heightMap` field (parallax waits for ADR 0691). 41 point and spot lights in all (14 wall lanterns, 10 pier lanterns, 16 street lamps, the display spot): clustered.
- **Station 11 (curio shop):** a house with a glass bay window (thin transmission panes), two shelves, a display spot light (PCF shadows) and a box-projected `ReflectionProbe`. Gallery on built-in shapes, no Khronos models needed: solid glass orb and block (transmission, IOR, tinted attenuation), car paint (metallic base + clear coat), velvet cushion (sheen), iridescent shell, brushed metal cylinder and disc (anisotropy over Metal049A), gold, plus the marble bust. A generated "CURIOSITIES" sign.
- **Station 2 (boats):** `dutch_ship_medium` moored on the pier's south side (kinematic Buoyancy, WaterWake, WaterDisturber with impact spray, fenders on spring joints between ship and pier, two mooring lines); `ship_pinnace` (scaled 0.6, about 20 m) sailing an ellipse on the bay (`techdemo.PathSailer` moves it across the water and turns it by the heading's change only, so the kinematic Buoyancy's pitch and roll stay; a slow gust swells the wake; it tunes the bow spray's `emissionScale`). Both wakes have hull footprints baked by the tool from the committed models (meshopt-decoded, rasterised top-down below the waterline). Three lateral sea markers and three ocean buoys are dynamic bodies floated by physics-mode Buoyancy, each tethered to the seabed by a RopeJoint; three crates adrift; a lifebuoy riding the waves (kinematic). Bow spray particles and smoke texture copied from King of Pirates.
- **Station 5 (cargo yard):** a paved quay on the beach south of the pier (static box collider, brick quay wall). Crate pyramids (rigid bodies, box colliders) and barrels (capsules); every crate carries a collision `ShakeImpulseSource`, the main camera a `CameraShake`, so impacts shake the view with no script. Every 3D joint: the crane (jib on a motorised HingeJoint with limits, hook and load on RopeJoints, their ropes drawn by LineRenderers that `techdemo.RopeLine` keeps stretched), the gate (spring hinges that swing shut), the shed's sliding door (SliderJoint with limits), fenders (SpringJoint), a net bag (BallJoint with swing limits and a drive back to hanging). The ragdoll villager: Khronos *Rigged Figure* (CC BY 4.0; credited in LICENSES.md, the M7 credits must name it) with a Skeleton, an Animator graph (`graphs/villager.animgraph.json`: reference pose, `physicalPose`, `physicsBlend`, get-up states that cross-fade back to Idle) and a `Ragdoll` with 12 explicit bodies. A trigger sensor (`techdemo.KnockSensor`) turns it limp when something fast enters, pushes the pelvis, and after 4 s switches it off, which gets up through the graph.
- **Input:** `input/techdemo.actions.json` (listed in `project.json` `input.actionSets`) and the yard's context `input/yard.input.json` (F / gamepad West: throw a crate from the camera; G / North: reverse the crane's motor), switched on by an `InputContext` on the yard node. `techdemo.CargoYard` reads player 0's actions and instantiates `prefabs/yard/thrown_crate.prefab.json` (continuous collision, shake source, water disturber), keeping the last 12.
- Viewpoint nodes for stations 2, 3, 5, 6 and 11 under `viewpoints`.

### Asset budget (tripwire 60 MB)
Added about 3.6 MB: nine ambientCG materials (27 maps, 1k JPG, ≈ 3.3 MB), the Leaking decal sheet (0.2 MB), RiggedFigure (50 KB), generated textures (≈ 0.15 MB). The sample is now ≈ 24 MB.

### Engine gaps found (reported, not worked around in engine code)
1. **Thin instancing can't reach a model's own materials.** `"instancing": "thin"` is a material-asset setting (ADR 0108), so the pier sections and props, drawn with their glTF's embedded materials, can only batch through automatic instancing; plan §2.2 asked for thin instancing on the pier. Either the import sidecar gets an instancing choice or a model's materials can be extracted to assets with their embedded textures.
2. **No per-renderer UV tiling in scene data.** A built-in cube's faces all take the material's `tiling`, and property overrides exist only from scripts (ADR 0049), so every wall size needs its own material (the houses are square for that reason: 4 faces, one tiling). A per-renderer tiling field (or a world-space/triplanar UV option on lit materials) would let blockouts share materials.
3. **Node references can't point into a prefab instance from outside.** `{"$node": id}` resolves within its scope only, so the yard script can't name the crane's jib directly; it takes the crane instance and looks the HingeJoint up with `getComponentInChildren`. A reference with a target path (as overrides have) would fix it.
4. **A joint's connected node must have a RigidBody** (a collider-only static post warns "has no RigidBody"). Static colliders are bodies to Rapier; the posts carry `RigidBody { bodyType: "static" }` to satisfy it. Worth either accepting collider-only nodes or saying so in the joint docs.
5. Ragdoll bodies are listed by hand: the figure has no Humanoid profile mapping, and its bone frames (Z-up export) make the pelvis's front axis a guess (`-y`): check the get-up picks the right state by eye.
6. The ship's mooring lines are world-space and don't follow the bobbing ship (a LineRenderer can't have one end on another node without a script, as the crane's RopeLine does).

### Not done in M2/M3
- The free-roam walker (`CharacterController`, plan M3): the FreeFlyCamera still drives the view; F throws along it.
- Spatial audio at the pier (creaks, reverb under it) waits for M7's audio assets; no `WaterDisturber` gull dive (the gulls glide only).
- Collisions for houses (no colliders yet: the walker needs them).
- Nothing was seen in a browser: the GPU look (materials, decals, transmission, wakes) is unchecked.

## M0 + M1: skeleton, asset pipeline, outdoor base (2026-12-07)

### Built
- `samples/techdemo/`: `project.json` (every first-party plugin on, `plugins.disabled: []`; the four default tiers written out in full plus **Cinematic** above Ultra, plan §3; `defaultTier` Ultra, `platformDefaults` desktop Cinematic / web Ultra / mobile High, `autoDetect` off), `sample.json`, `scenes/main.scene.json`.
- Tools, run by hand (none is part of the build):
  - `tools/prepare-assets.mjs`: downloads with plain curl (Poly Haven API, ambientCG API), decimates with meshoptimizer, compresses with `EXT_meshopt_compression` + `KHR_mesh_quantization`, re-encodes textures to WebP (`EXT_texture_webp`) with sharp, writes `.glb` + import sidecar (LOD levels, occluder), and regenerates the table in `LICENSES.md`. It writes the GLB itself (no gltf-transform, no gltfpack): meshoptimizer and sharp are already dependencies, so no new package and no ADR.
  - `tools/bay.mjs` (the bay's height function), `tools/terrain.mjs` (heightmap, splat, terrain asset, sea shore map), `tools/scene.mjs` (the M1 layout: writes the scene and the scan prefabs; a starting point, not to be re-run over hand edits).
- Scene (stations 1 and 10): terrain (1024 m, 513², four splat layers: ambientCG Ground054 sand, Grass004, Rock064 cliff rock, Ground037 moss; triplanar above 38°; `TerrainCollider`), the sea (`WaterSurface` 2048 m / 1024 verts, calm westerly swell, shore map), the golden-hour sky (sun 6° up due west, volumetric cumulus 1400–3600 m + flat cirrus, physical units), sun `Light` (lux, PCSS, contact shadows, cascades per tier), height + volumetric fog (jittered supersampled) with three `FogVolume` mist banks, sea cliffs (coastal_cliff_01/02) round both headlands, sea stacks, rock shelves, beach rocks, a copse of island_tree_01 on the north headland meadow; every scan is a prefab with `MeshRenderer` (occluder / occludee roles) + `LODGroup` (crossfade). Main camera: AgX, automatic exposure, bloom, AO, SSR, SSGI, vignette, DoF off; TAA, cascades and the rest from the tier. `techdemo.FreeFlyCamera` (WASD, Q/E, right-drag, Shift, wheel).

### Spike 1: is a far-away 2D sub-scene in the same World isolated? (read from the engine code)
**No, not fully.** Three things reach it; 3D lights don't.
- **3D lights: isolated.** 2D draws (sprites, tiles, 2D lines and decals) use an unlit PBR material (`render/babylon/layeredQuads.ts`); only `Light2D`s on their sorting layers light them.
- **Sky / skybox: leaks.** The Environment's skybox (with the procedural sky and volumetric clouds) is one Babylon mesh fitted to *every* camera before it draws (`BabylonRenderer` → `lighting.fit(camera)`, `environmentRig.ts`), render-texture cameras included. `Camera.backgroundColor` only sets the clear colour; the skybox still draws over it. The mini-scene needs a full-frame opaque backdrop to hide it.
- **Fog: leaks.** Distance fog, height fog and fog volumes are scene-wide and applied to sprites and tiles (`heightFog.ts` puts the plugin on every PBR material; `"fog": false` only reaches `MeshRenderer` draws through `materials.fogless`, never 2D draws). Volumetric fog does not leak: the froxel grid is per camera and only cameras with effects (the main one) get one; the render-texture camera falls back to analytic fog (`mycoVolInfo.x = 0`).
  - **"About 1 km below the seabed" (the plan's placement) is the worst place:** height fog grows as `e^(−falloff·(y − base))` below its base, so at y ≈ −1000 m the mini-scene would be fogged solid.
  - Placed high above the bay instead (height fog ≈ 0 there), only distance fog over the ortho camera's ~10–20 m remains: with this scene's exponential density 0.0006 that is about 1 %; linear fog with `near` beyond the camera's reach is 0.
- **2D lights: shared by sorting layer.** A global `Light2D` lights every sprite on its target layers in every camera; give the arcade its own sorting layer (and shadow layer).
- Also: keep the ortho camera's `far` short so it can't see the 3D world, and keep the mini-scene out of the main camera's view (high and far off; the main camera's `far` is 6000 m here).

**Recommendation:** the arcade can ship with the workaround (high placement, opaque backdrop, its own sorting layer), but a clean fix is engine work for M6: a camera culling/layer mask or a per-camera "no environment, no fog" option (the plan's camera-layer ADR), or the fog opt-out extended to 2D materials. Not built here.

### Asset budget (tripwire 60 MB)
After compression: models ≈ 15 MB (23 GLBs, LOD0 decimated: cliffs 120k triangles, rock shelves 50–90k, tree 87k, ships 60–70k, props ≤ 17k), terrain textures ≈ 2.8 MB, terrain + shore map ≈ 1.5 MB: **≈ 20 MB in all**. The raw downloads were ≈ 230 MB. The models decode through the importer headless (`techdemoSample.test.ts`).
- The 1k glTF of island_tree_01 ships the leaves' colour as JPG without alpha; the tool merges Poly Haven's separate `leaves_alpha` map into the WebP and draws the leaves alpha-tested (MASK) rather than blended. Decimating 1.6 M triangles to 87k uses meshoptimizer's `Prune`, which thins the canopy: check by eye.
- Prepared but not yet placed (later milestones): dutch_ship_medium, ship_pinnace, modular_wooden_pier and the props.
- Not used: the per-tier `parallaxSteps` / `sssSamples` fields of plan §3 (ADR 0691 hasn't added them; `parseGraphics` would report them as unknown). The golden-hour LUT (plan §3) is left for a later milestone.

### Engine gaps found (reported, not worked around in engine code)
1. **The shoreline bake ignores terrain.** "Bake shoreline" (`plugins/water/editor/shorelineBake.ts`) casts only against `MeshRenderer`s, so a bay made of `Terrain` bakes as open water. `tools/terrain.mjs` builds the shore map from the same height function with the engine's own `buildWaterDepthMap` instead; the Inspector will call it out of date (its hash isn't the editor's).
2. **2D sub-scene isolation** (spike 1 above): skybox and fog reach render-texture cameras; no camera mask.
3. **Fog opt-out doesn't reach 2D draws** (part of 2).
4. Terrain isn't an occluder (occlusion culling takes `MeshRenderer` occluders only), so the headlands' terrain doesn't hide what's behind it; the cliff scans (role `occluder`) do part of that job.
5. Tier `anisotropy` still not applied by the backend (known, plan §3).

### Not done in M1
- No colliders on the scans (the free-roam walker arrives in M3; a 120k-triangle `MeshCollider` per cliff would be costly; use the occluder/LOD level or simple shapes then).
- The sea is one 2048 m surface with a 512² shore map (4 m texels): surf near the beach is coarse. M3 (surf, wakes) may want a finer bay surface.

### Tavern fog on the virtual-shadow tiers (2026-12-20, ADR 0812)
- **Bright murk in the tavern on Medium and above:** volumetric fog's sun in-scatter wasn't shadowed indoors on virtual
  shadow maps (cascades were right). The tavern's batched walls and roof never drew into the static pages: their rows
  were boxed by the batch's NaN bounds, and every member counted as moving whenever a rowing boat in another batch slot
  moved. Fixed in the caster feed; fog now also marks and reads pages at its froxels' width, as UE 5.7.
- **`IndoorFog`** now thins only analytic fog (Low): on volumetric tiers the walls shadow the fog, so the scene's Fog
  stays as authored and the door no longer rebakes the sky. Checked at 138 s into the tour on every tier.

### The tavern's indoor fog is an engine component (2026-12-21, ADR 0814)
- **`techdemo.IndoorFog` is gone.** The tavern's Room Haze node carries `engine.IndoorFog` (`size` 2 × 2 × 2 under the
  node's scale: the same 13.2 × 3.6 × 11.2 m box, `factor` 0.05). It thins the fog as drawn for a camera inside, where
  fog is analytic (Low), and leaves the scene's Fog as authored.
- **No sky rebake at the door on Low.** The bake keeps the authored fog, so Low's indoor ambient light is now the
  outdoor bake's. Not yet looked at on a GPU.

### The models' mesh distance fields ship with the sample (2026-12-22)
- **`models/*.glb.sdf` (31 files, 1.07 MiB; the folder is 71.6 MiB against the 75 MB tripwire).** The editor opens a
  sample read-only, so it could not store the fields it built at import (ADR 0784 §1): every start built each mesh's
  field again in the import worker while the scene loaded, about 80 s of builds for these 33 models when timed in Node.
  `tools/build-mesh-fields.mjs` (`npm run mesh-fields -- samples/techdemo`) builds them headless with the engine's own
  loader, builder and writer and lists them in LICENSES.md; `--check` loads every model with a builder that refuses and
  exits 1 when a file is missing or out of date. Run it again after changing a model, its import settings, its stored
  lightmap UVs or the LOD pipeline. `RiggedFigure.glb` (skinned) and `Lantern_01.glb` (both surfaces transmissive or
  blended) take no field. Not yet opened in the editor on a GPU.
