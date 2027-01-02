# 0821. The renderer follows Unreal's design: a living record of gaps

- **Status:** Accepted, living (2026-12-22: the owner's instruction in chat. This one record is updated each time a
  gap is found or closed, instead of a new record per gap; that is the owner's exception to "accepted records aren't
  rewritten", for this record only. A gap that needs a design of its own still gets its own record, listed here.)
- **Date:** 2026-12-22 (last updated 2026-12-22)
- **Deciders:** Chris Carlson
- **Supersedes:** — (corrects 0820's account of when GI changes the materials; amends 0783 and 0784: what compiles
  their passes into a material)
- **Related:** 0080, 0615, 0616, 0698, 0699, 0783, 0784, 0816, 0817, 0818, 0819, 0820

## Context

The tech demo on an integrated GPU showed, log after log, the same kind of fault: the renderer deciding a shader, a
pipeline or a pass from what happened to be true in a frame (which camera drew, what was in view, which feature had
loaded, which pass had produced output), so that work done at load was thrown away and done again in play. Unreal's
renderer is built so that this cannot happen, and the owner's direction is to follow it wherever possible, patching
Babylon where it works against that, and to keep closing gaps until the renderer can stand beside Unreal's.

## Decision

**The rules, as Unreal has them.** A gap is a place where the renderer breaks one.

1. **A material's shader follows the material, the pass and the project's (tier's) settings**, never the view, what
   is in view, or whether a system's data is ready yet. A system that is on by the settings is compiled in from the
   first frame and reads neutral data until its own is ready.
2. **A pass's targets and layout follow the settings and the scene's content as data**, not what a camera sees or
   which feature has finished loading.
3. **Everything a scene will draw with is known from its data and compiled behind the loading screen**, which waits
   for it; nothing is compiled because a camera turned.
4. **What can be prepared at build time is** (shader code, distance fields, caches), not at load.
5. **A hitch in play is reported**, with its cause.

**Gaps**

| # | Gap | Unreal | State |
|---|-----|--------|-------|
| 1 | A camera's projection was a shader variant; batches, shadow culls and queue lists followed one view | View data is uniforms; visibility is per view | Closed: 0816 |
| 2 | A load's warm-up drew before the passes were settled, and twice | PSO precaching from data, once | Closed: 0817, 0818 |
| 3 | A load counted as ready at 15 s with shaders still compiling | The loading screen waits for precompilation | Closed: 0819, 0820 rule 3 |
| 4 | Renderers the bake left out were warmed lightmapped; play compiled silently | Precache what is drawn; report hitches | Closed: 0820 rules 1, 4, 5 |
| 5 | GI and the many-lights pass were compiled into a material only once the pass had its first output for that camera | Lumen is a setting; a surface's shader doesn't depend on its data being ready | Closed, not run on a GPU |
| 6 | Making a material's shader redid every plugin's code injection, for every shader | Shaders are compiled at cook time | Closed for the injection (measured headless); keeping converted code between runs is open (12) |
| 7 | ~~A shadow map's light type is three shader variants~~ | Unreal's shadow depth pass also has a shader per projection kind | **Withdrawn: not a gap** (see below) |
| 8 | A camera cut was guessed from the pose, and GI's screen trace read the last shot | A cut is a signal (`bCameraCut`) that resets every history | Closed, not run on a GPU (restated, see below) |
| 9 | Mesh distance fields, LOD levels and cluster meshes were rebuilt every session for a project that can't save (the samples) | Built at cook time; a derived data cache per machine | Closed: the tech demo ships its fields, and every project keeps its derived model data between sessions (the per-machine store not run in an editor) |
| 10 | A cut to a camera with other post effects rebuilt the frame graph: blank frames, every history dropped | Post settings are per-view data; a cut changes no pass layout | Closed for the image-only passes, not run on a GPU; other differences open (13) |
| 11 | The editor drew the empty World before its scene was in it, so the scene's content changed the passes after the first frames | A level opens loaded | Closed, not run in the editor |
| 12 | A shader's converted code was made again in every run | Cooked shader code; a derived data cache per machine | Closed (the code is the same by test); not run in a browser or the desktop editor |
| 13 | Cameras that differed in ambient occlusion, SSR, SSGI or Panini rebuilt at a cut, and any rebuild blanked its view until built | As 10 | Closed but for anti-aliasing mode and multisampled tiers, where a cut still rebuilds (the picture is kept meanwhile); not run on a GPU |
| 14 | After a cut GI's diffuse showed one frame's estimate with no screen-space filter | Lumen tracks each pixel's accumulated frames and filters harder while a history is new | Closed for GI's diffuse, not run on a GPU; no extra rays on a cut, and specular without traced reflections, still open |
| 15 | GI's material colours decoded every colour texture a second time, in every World and after every save | Derived at import and kept with the asset or in the derived data cache | Closed for a session, between editor sessions and in an exported game; open: an editor's first session per image, compressed textures. Not run in a browser, an export or a game |
| 16 | A script had no way to say "this frame is a cut" (a teleport under 5 m) | `SetGameCameraCutThisFrame` | Closed: `Camera.markCut()`; not run on a GPU |
| 17 | A quality tier chosen in play compiled its shaders during the frames of play: seconds of stutter | Applying a quality setting blocks until it is applied; the last image stays on screen | Built twice. The first build failed on the owner's GPU (the view cleared, the wait cut after 10 s); the second (a kept picture drawn back, a wait that counts shaders made) is not run on a GPU |
| 18 | A load's wait left each material's extra variants (blend, keyword and probe copies) to be compiled during play, a few at a time | A loading screen compiles the bundled cache's pipelines for what it shows; background precompile is for what is not on screen | Closed: the variants are drawn during the wait and it waits for them; not run on a GPU |
| 19 | The warm-up finds pipelines by drawing, so it can't know their number ahead, nor compile what only a later moment of play asks for | The pipeline state cache: every pipeline a run creates is logged with its description, and a later run compiles the log behind the loading screen, by usage mask | Closed in part: listed and made ahead per machine, scene and tier (`gpuPipelineList.ts`); no list is shipped with a game, and compute pipelines aren't listed; not run on a GPU |
| 20 | A frame that ran long couldn't be seen: Stats showed averages and the last frame, and the engine's own notes never reached the editor's log | `stat unit` splits a frame into its threads' times; `stat hitches` lists the frames that ran long | Closed: the renderer's frame is split into parts (`Graphics.frameStats`), Stats keeps the slowest step of the last 5 s with them, and the editor's log shows the engine's info lines |
| 22 | A line or trail that moved built new arrays for its points, widths, colours and ribbon every frame, the dynamic mesh padded each into another new array, and the decals built new instance arrays, looks and keys for every projector every frame (302 typed arrays a frame on the tech demo's title) | Per-frame geometry is written into pooled dynamic buffers and arrays that keep their room (`FGlobalDynamicVertexBuffer`, `TArray::Reset`): a steady frame takes nothing from the heap | Closed for typed arrays: lines, trails and decals keep their arrays and write them in place. Measured on the owner's machine (the tech demo's title on Low, WebGPU): they made 280 typed arrays a frame and make 0.5; the page made 536 and makes 245, the rest in other systems. The 2D hosts' objects are read in the source, not measured |
| 23 | A point or spot light's shadow map chooses and keys its casters by Babylon mesh, and a mesh batch is one mesh for every instance of a model in the scene: a spot light with a reach of 4 m draws 189 of the tech demo's 209 caster batches, whole, and every map is drawn again each frame because some batch somewhere has an instance that moved. On Low's title that is 911 of the frame's 1,479 draws and 5.0 of its 6.6 million triangles | A local light's shadow is set up per primitive within its bounds, a cached map is drawn again only for what moved within the light (`FProjectedShadowInfo`, the static and movable split of `FCachedShadowMapData`), and instanced meshes are culled per instance or cluster for each shadow view | Closed: a batch is tested, keyed and listed by its instances within a face's reach, in a point or spot light's map and in the virtual shadow page draws' plan. Measured on the owner's machine: Low's title 1,479 → 591 draws a frame, 6.6 → 1.9 million triangles, 34 → 52 frames a second with the counters on. Not seen by eye in a local light's shadow (the tech demo's are indoors): unit tests through the real batches and lights |
| 24 | The terrain casts into the virtual shadow maps through page draws (ADR 0782 §4's Babylon path, as its surface is lifted in the vertex shader), which draw every such caster again every frame under a cap of 128 draws. Its patches need many times that, so a frame draws the cap's worth in turn and a page holds the terrain's shadow on some frames only: on Cinematic's title all of the frame's page draws are the terrain's, 122 a frame, 9.2 million triangles and 4.8 ms of the page's thread | A virtual shadow map page keeps what was drawn into it. Still geometry, the landscape included, is drawn into a page when the page is made and again only when something in it changes; only what moves, or a material that offsets its vertices with time within its offset distance, is drawn each frame (cached pages, the static and dynamic pools) | Closed (ADR 0823): a terrain's meshes are marked as a heightfield's and the virtual shadow raster lifts their vertices itself, so its patches are still casters kept in the static pool, each boxed by its own height range. Measured on the owner's machine: Cinematic's title 122 → 0 page draws a frame, 15.5 → 6.3 million triangles the CPU asks for, frame median 35 → 30 ms. Seen in Edge: the title view's hill casts its shadow across the plain, which the page draws never showed |
| 25 | A draw that is last frame's is played back without Babylon's bind (ADR 0735, 0737), but two kinds never were. A cut-out material's edge reads `mycoCutoutParams` (the hashed edge's per-frame salt, and whether alpha covers), which the code that shares a view's values didn't know, so on every tier each cut-out draw (grass, leaves, sails, lines) was bound in full in every pass of every frame; under TAA the salt was also one of each mesh's stamped values, new each frame. The terrain's lightmap scale-offset wasn't known either, and its drawing uploaded every mesh's patches every frame whether or not the selection had changed, which told every draw of it that its instances were new. On Cinematic's title 76 of about 580 draws a frame were bound again for no change, 44 of 540 on Low | A mesh draw command is built once and cached; it is built again when the primitive, its material or its pass changes. What changes every frame for every draw (time, the temporal sample's index a dithered mask reads) is in the view's uniform buffer, written once a view; a landscape's components are cached draws like any mesh's | Closed: the cut-out edge's values are the view's (written by the view's first draw, read by the rest), the terrain's scale-offset is one of the draw's own kept values, and the terrain uploads a mesh's patches, and tells its draws and the shadow maps, only when they changed. Measured on the owner's machine: Cinematic's title 443 → 515 of about 580 draws played back, 9.9 → 7.6 ms a frame inside render passes, 394 → 239 `writeBuffer` calls; Low stays at the display's rate, 5.1 → 4.6 ms |
| 26 | The distance field's merge plans each frame's work on the CPU, and its last step lists, for each brick merged this frame, the instances near it (ADR 0784 §2). It walked, for every instance and clipmap, every brick cell the instance's box covers inside the box the frame's bricks span, twice: once to count and once to fill. A terrain or a sea covers every cell of every clipmap (4 × 32³ at Cinematic's 256³ field), and the frame's bricks, wherever something moved or the view scrolled, span most of a clipmap: 2.6 ms a frame on Cinematic's tour and 0.6 on its title, to list a few hundred bricks | The global distance field culls objects to each clipmap's update bounds, and to a grid inside them, in compute passes: the cost follows what is updated this frame, not what exists | Closed on the CPU: one pass over the instances, each taking whichever is fewer in a clipmap, the cells its box covers or the clipmap's bricks of the frame; the pairs found are then listed by brick. The lists are the same, value for value. Measured on the owner's machine: the cull 2.6 → 0.7 ms a frame on Cinematic's tour, the plan 3.4 → 1.5, the tour's median frame 31.6 → 29.3 ms under the profiler |
| 27 | Draws of hair, skin, eye, impostor and shader graph materials were never played back (ADR 0735, 0737). Their plugins didn't say which values a bind reads, so the materials counted as ones nothing is known about; three of them wrote a number that is new each frame into the material's own values (hair's hashed alpha salt, the impostor's dither index, a graph's time, resolution and main light); and two do something at a draw besides writing values (hair notes that its prepass drew and puts depth writes off after it, skin tells the subsurface pass that skin drew). On Cinematic's title 17 draws a frame were bound in full for that, and in any game every draw of every shader graph material | A material's uniform expressions are evaluated into its own uniform buffer when the material changes, not at a draw. Time, the frame's index and the view's size are in the view's uniform buffer, written once a view. A draw's depth-stencil state is part of its cached mesh draw command for a pass, so a pass that needs another state holds another command | Closed for all but water: each plugin states its values (`keptValues`), the per-frame numbers are the view's (`mycoHairTick`, `mycoImpostorTick`, `uMycoTime` and the rest: written by a view's first draw, read by the others), a graph plugin says which of its shader's names are its own (`owns`), and a plugin says what a draw does besides write values (`keptDraw`), which a kept draw calls and a played-back draw is checked against. Measured on the owner's machine: of those 17 draws 10 are played back and 7 are the first of a view of their own; Cinematic's title 514 → 526 of about 580 draws played back, full binds of lit materials 36 → 25 a frame |
| 28 | A soft shadow's rays (SMRT, ADR 0782 §5) were all shot at every pixel a light reaches: 8 rays of 8 steps for the sun on Ultra, 4 of 6 for each local light, whether the pixel is in a penumbra or not. The projection was the largest single item of Ultra's frame on the GPU: 14.8 ms of 81 at 1080p on the Radeon 860M | Adaptive ray count (`r.Shadow.Virtual.SMRT.AdaptiveRayCount`): fewer rays where a pixel is fully lit or fully shadowed, all of them in penumbrae | Closed: the rays on the disc's rim go first (3 of 8, 2 of 4; `vsmRayProbes`, `vsmRayOrder`, `vsmRaysSettled` in `vsm/rules.ts`), and the rest are shot only where those disagree. Ultra's projection 14.8 → 7.0 ms a frame, its GPU frame 81 → 70 ms, 11.6 → 13.6 frames a second; High's 38.4 → 36.6 ms; Medium has 2 rays and is unchanged |
| 29 | No tier above Low holds a frame rate at a 1080p canvas on the Radeon 860M, and nothing lowers the resolution to hold one: every tier of the tech demo has `dynamicResolution` off, and Medium, Ultra and Cinematic draw every pass at the full 1080p (`nativeAA`). The frame rate is the sum of the GPU's pass times: Ultra 81 ms, High 38 ms (at 720p, upscaled), Medium 32 ms, Low 12.5 ms | A frame-time budget per quality level, held by dynamic resolution between 50 % and 100 % and upsampled by TSR | Closed in part (ADR 0824, accepted 2026-12-23): a tier has its own `targetFrameRate`, and dynamic resolution holds it where the tier upscales. The tech demo's High and Ultra have it on: at a 1080p canvas High 24.7 → 30.9 frames a second and Ultra 13.6 → 22.5, both drawn at the 960×540 floor and both still short of their targets on the Radeon 860M. Low and Medium have no upscaler, so nothing holds theirs |
| 30 | Frames aren't paced to the GPU. When the GPU takes longer than the page, the page keeps submitting frames at its own rate until the browser stops it: High shows frames of 17 to 33 ms and then one of 100 to 180 ms, about twice a second. Frames over 90 ms hold 33 % of High's time, 52 % of Ultra's, 18 % of Medium's, none of Low's | The game thread waits for the render thread at each frame's end and the present blocks while the GPU is behind, so a GPU-bound game runs at even, GPU-long frames | Open. A build that held a frame while two submitted frames were unfinished (`GPUQueue.onSubmittedWorkDone`) was not merged (measured on a Radeon 8060S at a 50 Hz display, 1080p, 2026-12-23): Night City lost frame rate on three tiers (Low 43.3 to 36.1 fps, Medium 45.2 to 37.7, Ultra 37.6 to 25.8; 43.5, 44.6 and 38.0 with it taken out again) and the frames of 90 to 140 ms stayed. A page can't wait as a game thread does: a held frame costs a whole refresh, so a report that comes just after the frame's callback halves the rate. Designed again in the render core (ADR 0827's design, `docs/design/0827-render-core/architecture.md` §7.4): a worker waits on GPU completion with two frames in flight and the page never waits. In scope by the owner's decision (ADR 0828); the proof stage measures it |
| 31 | The colour pass costs the most where the tier is lowest: 12.7 ms on Medium and 8.2 ms on Low (at 1440×810), against 7.1 ms on Ultra, where local lights are shaded in a compute pass. It is two thirds of Low's GPU frame and 40 % of Medium's | The base pass writes surface properties only; lights are shaded in screen passes, clustered | Open: which part of the forward shader costs isn't measured. Not built on Babylon (owner, 2026-12-23): a forward or a deferred base pass is decided once, in the design of the engine-owned render core (ADR 0545 stage 5) |
| 32 | Passes that have nothing to do still draw: a switched-off effect copies its input (`dof0_disabled`, 0.33 ms at 1080p), and Babylon's own canvas pass runs 4 times a frame into a multisampled target (0.9 ms) though the frame graph draws everything off screen | A pass nothing reads is culled from the frame's graph; a disabled feature adds no pass | Open |
| 33 | Where the GPU's time goes can't be seen. `Graphics.frameStats.gpuMs` is one sum of every pass (`gpuPassTimer.ts`); the numbers of gaps 28 to 32 came from a script outside the engine that adds timestamp queries to every pass | `stat gpu` and `ProfileGPU` list each pass's time | Closed (2026-12-23, ADR 0825): `Graphics.frameStats.passMs` lists each pass's GPU time by name, passes of one name summed (`render/passTimes.ts`, `babylon/gpuPassTimer.ts`), and the editor's Stats view shows the ten largest (`editor/passStats.ts`). A pass is named by its frame graph task and its own label; Babylon's own render passes, whose labels count the frame, by their task alone. On the tech demo's Ultra the list has 78 names, and timing them costs nothing that shows (8.9 ms a frame at 960×540 against 9.0 to 9.2 without; measured on a Radeon 8060S at a 50 Hz display, 1080p, 2026-12-23). Open: what draws outside a task with no constant label (the clouds' passes) is one entry, `unnamed` |
| 34 | Volumetric fog's froxel grid was a number of pixels a cell (`VOLUMETRIC_FOG_FROXELS`) of the size the upscaling mode draws at, not of what dynamic resolution draws at this frame. When dynamic resolution took Ultra from 1080p to 960×540, the lit volume stayed a 2880×1485 atlas (240×135 cells, 132 slices) and the fog's passes still cost 4.9 ms of a 38 ms frame, as at 1080p | The grid is a number of view pixels a cell (`r.VolumetricFog.GridPixelSize`), so it shrinks with the internal resolution: the textures are allocated for the largest size (the resource grid) and each frame uses a grid of the view's size within them (the view grid) | Closed (2026-12-23): the textures stay sized for the largest grid, and each frame's grid is laid out from their first texel |
| 35 | Level of detail is measured in the canvas's pixels, not the pixels the frame draws. The terrain's patches (2 pixels of error on `terrainDetail` high), the water's grid (1.5 pixels) and the mesh clusters each take the view's height as the engine's render height times the camera's viewport, and a canvas camera's viewport is the whole canvas: 1080 whether the upscaler draws 720 lines or dynamic resolution 540. On Ultra's title at 960×540 (518 thousand pixels) the colour pass draws 3.84 million triangles in 54 plain draws, the geometry pass 3.35 million, and the sea alone 491 thousand, twice. Both passes are bound by their vertices: a quarter of the pixels took a quarter off their time | Nanite picks clusters by their error in pixels of the view it draws, so the triangles follow the screen percentage; other meshes' and the landscape's levels are a share of the screen, scaled by the quality level | Closed in part (2026-12-23): the water's grid and the mesh clusters measure error in the height the view draws this frame (`babylon/drawnSize.ts`, which the frame graph fills with each view's internal viewport). On the tech demo's Ultra at dynamic resolution's floor (960×540) the frame draws 6.55 M triangles for 7.03 M, and with gap 38 takes 8.0 ms on the GPU for 9.0 to 9.2; at 1080p the frame costs the same (measured on a Radeon 8060S at a 50 Hz display, 1080p, 2026-12-23). Open: the terrain. Its patches are also its casters in the virtual shadow maps (ADR 0823), so a patch that switches detail redraws the pages under it: following the drawn size saved 0.17 M triangles more and took the shadow passes from 0.6 to 4.1 ms at the floor (measured, not merged). The pages must first outlast a switch of detail, as Unreal's landscape invalidates them only past a height error (`NonNaniteVirtualShadowMapInvalidationHeightErrorThreshold`; to confirm in its source) |
| 36 | Every opaque surface is drawn twice through its material (its textures and vertex work, the first time without lighting): into the geometry pass's five targets (depth, normal, reflectivity, albedo, velocity), then again in the colour pass, which shades it. On a tier that shades local lights, indirect light and the sun's shadow in screen passes, the colour pass's own work is the material once more and a sum. The two passes are 9.9 ms of Ultra's 38.8 ms at the floor, a quarter of it and as much as all of dynamic GI | The base pass draws each surface's material once, into the G-buffer; a depth prepass draws positions only; lighting is in screen space | Open. Not built on Babylon (owner, 2026-12-23): decided with gap 31, in the design of the engine-owned render core (ADR 0545 stage 5) |
| 37 | The world probes are traced in a rotation through every probe of a dense grid (32×16×32 a clipmap, 4,096 probes of 64 rays a frame on `high`), wherever the view looks and whether or not a screen probe's ray ends near them. It is the largest single pass of Ultra's frame at the floor (5.5 ms on the title, 6.1 in the tour) and doesn't follow the resolution | The radiance cache places probes where the screen probes' rays end and traces only those, within a budget a frame | Open. A build that lists the probes to trace on the GPU, by where they were read, was not merged (measured on a Radeon 8060S at a 50 Hz display, 1080p, 2026-12-23): it traces probes the rotation never reached (three quarters of the far ones on High and Medium with a still camera), and costs 0.4 to 0.8 ms more a frame on High and Ultra in both samples (the world's pass 1.7 to 2.2 ms on the tech demo's Ultra). The premise above was out of date when it was built: ADR 0804 and 0805 already skip the probes nothing reads. The owner decides whether the fix is worth its time |
| 38 | Volumetric clouds march at half the canvas's size each way, whatever the frame draws at: 960×540 on a 1080p canvas, which is every pixel of the frame at dynamic resolution's floor (1.0 ms on the title, 2.0 ms in the tour) | Clouds are traced at a fraction of the view's resolution (a quarter each way by default) and rebuilt over frames, so they follow the screen percentage | Closed (2026-12-23): the march and its resolve are a fraction of the size the view draws this frame; their targets stay sized for the largest and each frame uses a part of them (`clouds/cloudFrame.ts` `cloudRegion`, `babylon/sky/BabylonClouds.ts`). On the tech demo's Ultra at dynamic resolution's floor (960×540) the clouds' passes fell from 0.84 to 0.44 ms (measured on a Radeon 8060S at a 50 Hz display, 1080p, 2026-12-23) |
| 39 | Many lights picked their samples by `log2(L / threshold) + 1`, a misreading of the talk that gave dim lights nearly as many samples as bright ones, and clamped a pixel's history to nine neighbours that share about four samples: a still picture settled off the lights' sum by the same speckle every time (amends 0783 §3 and §5) | MegaLights weighs a light by `log2(L + 1)`, clamps to 5 × 5 with moments kept over time, and shortens the history by how far it lay outside (Narkowicz and Costa, SIGGRAPH 2025, p. 19, 33 to 35) | Closed (2026-12-31): the same, on 13 of the 25 pixels, those on the pixel's own surface, and with a reach that knows the pixel's noise. The price: in a penumbra a light that goes off can take half a second to fade. Not run on a GPU |
| 40 | A pixel beside an edge that no screen probe stood for was lit by world probes chosen by distance alone, most of them behind the wall, though 0784 §5 says a gather tests what a probe sees; the adaptive probe of its cell was taken whatever surface it was on | Lumen's probes are weighed by the plane of the surface they light, the adaptive ones too, and its radiance cache is read by probes that see the point | Closed (2026-12-31): world probes count by how far in front of the surface they are and whether their rays reach it, adaptive ones by the plane, on `high`. `medium` has no adaptive probes, so an edge there still falls back at times. Not run on a GPU |
| 41 | A screen probe's texel held its last ray's light alone, a reflection's ray was weighed by its own pdf, and the gather's history was clamped to its neighbours: a still picture sparked (amends 0784 §6 and §7) | Lumen doesn't clamp the diffuse's history to its neighbourhood and does clamp the reflections', guides new probes from the radiance cache, and keeps a frame count a texel in its surface cache (Wright, Narkowicz and Kelly, SIGGRAPH 2022, p. 78, 166, 187) | Gather rebuilt as Lumen's (2027-01-02; Wright 2021 s. 43–64 and 98–100): a ray for every direction that can light the surface, spare ones four at a time to the brightest, three passes of the probe filter at 10° with the hit distance clamped to the probe's own, and a flat mean of the pixels' frames with no clamp and no test for a changed light. On the laptop (`gi3d`, 1080p) it takes 2 to 5 % longer than the running means it replaced (23.2 and 27.4 ms at `medium` and `high`) and lights fade evenly. The mean is Lumen's 10 frames since the core has TAA (gap 48). **Gaps:** (a) closed: 644 pixels of 921,600 fall over 5 levels under their mean and 1,087 rise over it at `medium`, 1,010 and 1,429 at `high`, round the lamp, by 14 at most; 20 frames with TAA would leave 22 and 75, and fade a lamp half as fast. (b) `medium` sends 32 rays a probe; Lumen keeps 64 and spaces its lower tier's probes wider. (c) No faster mean where rays hit something fast: hits carry no velocity. (d) No limit on a ray's brightness (Lumen: 40). (e) Each probe moves in its own cell, where Lumen moves the whole grid; simulated, no difference. The reflections keep the balance heuristic over the pixels' lobes, their clamp and 32 frames |
| 42 | Global illumination in the core (0827, D8c3) lights voxels of the distance field, traces in software alone, shades blended surfaces from the world's probes alone, and leaves IES profiles and a tube light's length out of the traced light | Lumen lights surface cards, can trace with the hardware, gives translucency a volume of its own, and its lights keep their profiles and shapes | Open |
| 43 | The many lights' part of the fog was worked out for froxels two of the fog's wide and high (0783 §7): on Medium 24 pixels, as wide as a lamp's beam near the lamp, so a beam was a broad smear that drifted (K134) | MegaLights' volume is coarser than the fog's by a console variable (`r.MegaLights.Volume.DownsampleFactor`); its default was not confirmed from Epic's pages | **We differ**: in the core these froxels are as wide as the fog's and still two slices deep, with half the picks a froxel on High (amends 0783 §7). Four times the froxels; the time is to be measured |
| 44 | The fog held what a froxel remembers between the least and the most of the froxel and its six neighbours of this frame (0771), so that a light put out leaves no trail. A froxel is lit at another place each frame, and a lamp's narrow beam is met in few of them: the frames that missed it threw it away. In a model of one lamp 21 % of its light was lost in the fog's own loop and 41 % in the many lights' volume, nearly all of it close to the lamp | Volumetric fog holds its history to nothing, and its documentation says that fast-changing lights leave trails | **Between the two, in the core**: the history may be four times what stands there now, or a quarter; and a spot lights the part of a froxel's slice that is in its cone, in the fog's loop and in the many lights' volume, so that a beam is met in every frame that crosses it. The model: 93 % of the light in the volume, 98 % in the loop (99 % and all of it with no hold). A light put out in lit air fades over a third of a second from four times what is left |
| 45 | A lamp's fog still shimmered in squares and its glow looked made of blocks (K134, the owner at `c8135e0b0`). Each froxel of the many lights' volume was lit at a place of its own each frame and by a pick of its lamps; a spot's cone was all or nothing at a froxel; and the fog was read between its columns along straight lines, which shows each column | Unreal jitters every froxel alike each frame, bounds a light's inverse square by the froxel's size, and reads the integrated fog with a linear filter | **We go further in the core**: (1) a spot's beam is never thinner than a froxel's spread (three quarters of its width), with the light of the true cone kept at every height; a point light is spread as wide; (2) every froxel is lit at the same place in a frame; (3) the light of every listed lamp is summed, and the picks say only how much of it is blocked, so air that nothing shades has no noise from them; (4) the fog is read across by a quadratic spline, in four reads for one. Amends 0783 §7, and gap 44's beam span, in the core. The price: a glow close to its lamp is softer and its peak lower, each froxel works out all its lamps (at most 64) in full, and the surface's read is four; the time is to be measured |
| 46 | A glowing panel lit the World by how it stood on the lighting voxels' grid, not by its size (K136): a voxel's face, 0.8 or 1.07 m wide, was the panel's or not by its middle | Lumen lights a mesh's own cards, whose texels are far finer than a voxel, emission included | **Closed in the core for the light's amount, by another way**: a face holds the share of it that the emitting instance covers. The light is spread over the faces it touches, so close to a small panel, and in a mirror that sees one off the screen, its edge is as soft as a voxel. Amends 0784 §4's surface word |
| 47 | A thing that moves sent on no light and gave off none until it had stood for 30 frames, and left its colour where it set out (K137; open in 0784 since it was built) | A mesh's cards move with it, and keep their light | **Closed in the core, by another way**: moving things are laid over the still faces of the lighting voxels each frame. A face a thing has just come to is lit at its next turn, where a card brings its light along. Amends 0784 §4 |
| 48 | The core had no anti-aliasing (D10′): edges stepped, and everything that is gathered from few rays had to hide its own noise | Temporal Super Resolution: the picture moved by part of a pixel each frame, the frames put together along the velocity at twice the picture's size, held to the neighbourhood, with an analysis of what flickers, thin geometry told apart, history brought back after it was hidden, and rejected pixels smoothed in space (Epic's TSR documentation; the pass before it in Karis, SIGGRAPH 2014) | **Built in the core after Karis 2014 and TSR's published settings (2027-01-02)**: eight places of Halton (2, 3); samples weighed by exp(−2.29 d²) and by 1/(1 + brightness); the nearest neighbour's velocity; a history read by a Catmull-Rom spline and clipped in YCoCg into a shaped box; at most 16 frames, 4 from a pixel a frame on; begun again where a surface was uncovered. On the laptop it takes 1.6 ms at 1080p (an integrated GPU), and grass, edges and a sliding camera show no trails. What is kept is rounded up or down by chance: Epic's help page says its smaller format has no serious trouble with precision and not how, so this is the usual way, not a copy of theirs. **Upscaling (2027-01-02)**: the canvas's cameras are drawn at the tier's `upscaling` scale, one for the whole canvas as Unreal's screen percentage is a view family's, and the same pass makes the picture the canvas's size: a pixel shown counts what fell near it in its own pixels, keeps a count of samples and not of frames, and is moved over 8 places for each pixel shown in one drawn. **Gaps:** (a) the history has the size shown, as TSR's on High (Epic and Cinematic: twice); the canvas is drawn whole when a camera on it isn't put together over the frames (an orthographic one), and dynamic resolution isn't built; (b) what is thinner than a pixel drawn is kept by FSR 2's locks (a ridge of the nine pixels seen twice in a turn of the places), not by TSR's own detection, whose kernels Epic doesn't tell; it leaves out TSR's coverage of foliage and eases the box to nothing where TSR eases it by 0.6, and a thin lamp that goes out fades over about one turn of the places; (c) TSR's flicker analysis is replaced by Karis' smaller share near the box's edge; (d) no history brought back, and rejected pixels aren't smoothed in space; (e) no mask for translucent surfaces, whose motion is that of what is behind them (CM5); (f) a drawn view reads its materials' textures by Unreal's automatic mip bias (the scale's power of two less 0.3, never under −2), not 0780's FSR 2 rule (less 1), and 0 at its own size; an impostor's atlas and hair, skin and eye maps aren't read so yet; (g) the picture is sharpened in the tone map, as Unreal's is, but by FSR's RCAS at the strength `PostProcessing.sharpening` gives (0780, 0.25 unless set), where Unreal's own filter is off unless a project turns it on. **We differ**: the box is wider by 0.015 of the root of the brightness, about three levels of 255, so that the gathered light's slow noise is averaged and not passed on |
| 49 | An area light had no end: `Light.range` was a point and a spot light's, so each pixel and each of the fog's froxels worked out every area light of the World (Night City's 24 neon tubes, at most 35 of 131 ms) | A rect light has an attenuation radius, 10 m unless it says another, lets down to nothing at it and is culled by it, as every local light | **Closed in the core (2027-01-02; the owner: do as Unreal and Godot do)**: an area light ends at its `range` (10 m unless it says another, 0 for none), from its centre, by the window the other lights have; in the clusters, the fog, the many lights and the World's bounced light alike. Babylon's path still draws it without an end. **We differ**: a smooth surface past the range does not mirror the light itself, as in Unreal; what glows there is mirrored by the traced reflections |

**Gap 5: what was wrong, and the fix.** 0820 said dynamic GI starts some time into play. That was wrong: GI and its
distance field are made on the first frame, and the scene's lightmaps turn off then. What came late was each pass's
first *output*. `MYCO_GI` and `MYCO_MANY_LIGHTS` were compiled into a material only while the drawing camera had
output textures from the pass (`giView`, `manyLightsView`): the many-lights pass has none until its kernels are
checked, and both lose them when the frame graph is rebuilt or the camera skips frames. So a load could warm lit
materials without the passes, and they compiled again when the outputs arrived or came back. Shadow-casting point and
spot lights changed with it (forward lights with shadow maps first, traced by the pass after).

- **The variant follows the camera's plan.** The frame graph tells the materials each frame which cameras' pass plans
  have the gather and the many-lights pass (`setGiPlanned`, `setManyLightsPlanned`, from `planCameraPasses`). A draw
  compiles a pass in when its camera is planned for it. Until the pass's first output the draw reads black (the
  placeholder the plugins already bound for a camera that had lost a pass).
- **A pass's output arriving or going changes no material.** `setGiView` and `setManyLightsView` only keep the
  textures, which are bound at every draw; the GI task hands its outputs over every frame it has them.
- **What follows "a camera reads the pass" follows the plan too**: the lighting rig traces shadow-casting local lights
  from the first frame, and reflection probes' copies are left out for opaque materials from the first frame.
- **A load's lighting phase waits for each planned camera's first output**, as it waits for a probe's capture, so the
  loading screen covers the frames lit from black. 0616's stall rule bounds it if a pass never produces one.

**Gap 6: where a shader's time went.** The load line "N shader(s) made in M ms" showed 30 to 40 ms a shader. Timed
headless with Babylon's WGSL processor and 14 of the engine's 41 material plugins, about 80% of making a lit
material's shader was Babylon's plugin code injection: it asked every active plugin for its code once per injection
point (a plugin builds all its points' code at each call), for both stages of every effect, and it ran even when 0698's
remembered processed code was used.

- The patch (`materialPluginManager.pure.js`) asks each plugin once a stage and remembers a stage with its plugins'
  code injected by its inputs (the stage's code, the stage, each point's code in order): a pure function of them.
- The WGSL processor remembers a source without its comments.
- Headless, a new variant went from about 17 ms to 6 ms and a remembered one from about 16 ms to 1 to 2 ms. The numbers
  are this container's CPU with a third of the plugins; the owner's load line is the measure that counts. Module and
  pipeline creation on the GPU process are not in them.
- Not built: keeping converted code between runs (gap 12). What is left of a miss is mostly the conversion (`#if`
  evaluation, the line processors, inlining), which a store keyed by the prepared code's content could skip.

**Gap 7: withdrawn.** The row said Unreal makes light type data in the depth pass. It doesn't: its shadow depth pass
has vertex and pixel shader modes per projection kind (perspective-correct, output-depth, one-pass point light,
virtual shadow map). Ours differ for the same reasons (a cascade writes its clamped depth, a point light writes
distance to a colour target), and on the tiers with virtual shadow maps one program already serves every light with
its kind as data (`vsm/raster.ts`). Babylon's `SM_LIGHTTYPE_*` define is read by no shader, but no two of the engine's
maps differ by it alone. Nothing was changed.

**Gap 8: restated.** The row said a camera that joins draws its first frames of GI and many lights from black. Reading
the code showed otherwise: canvas cameras draw through one Babylon camera per view slot (0717), so a cut gives the
passes no new camera, and both passes run before the camera's render pass in the same frame. What was wrong:

- **A cut was only guessed from the pose** (a move over 5 m, or another projection). A cut to a camera nearby, or one
  that only turns, blended the last shot into the new one in TAA, the upscaler, SSGI, the gather, the many-lights pass
  and automatic exposure. Now the rig marks the frame a different camera draws a slot (`CameraView.cut`), and every one
  of those forgets its last pose first, so its own detector calls the frame a cut. Automatic exposure jumps to the new
  shot's metered value, and motion blur skips the frame (its vectors hold the jump between the cameras).
- **GI's screen trace read the last shot's colour** at the new shot's pixels on the frame of a cut. On a reset frame it
  now takes no screen steps, as with no colour history.

**Gap 9: what was built at load.** Mesh distance fields had a build-ahead path (0784 §1: `<model>.sdf` beside the
model, inside `.mycomesh` at export), but no sample had the files, and a project that can't save keeps nothing: the
editor built every model's field, LOD levels and cluster meshes in its import worker at each open.

- The tech demo ships its fields: 31 files, 1.07 MiB, made by `npm run mesh-fields -- <project>`
  (`tools/build-mesh-fields.mjs`, the editor's own loader and writer run headless; `--check` fails if the editor would
  build or write anything). The night city's are not shipped: they fit (1.73 MiB) but its generator rewrites
  `LICENSES.md` and the sample would sit at its size tripwire.
- Mesh fields and cluster meshes have project disk caches like LOD levels and lightmap UVs (`.myco/distance-field/`,
  `.myco/clusters/`, keyed by content and builder version).
- A load without the LOD levels its sidecar asks for and without a field builder (a headless World, a game run from
  files) leaves the `.sdf` unread: its fields are keyed to the welded LOD0 that load doesn't have, and it used to say
  the file was out of date.
- A project that can't save (the installed editor's samples) keeps the four caches in the editor's own per-user
  storage, under the same keys and bytes, within 512 MiB, least recently used out first (`importCacheStore.ts`). A
  failing store degrades to the session's memory. Not run in a desktop or browser editor.

**Gap 10: a cut is not a new layout.** A camera's plan held its own post effects, so a cut between the tech demo's
cameras (two have depth of field) rebuilt the frame graph: the view was cleared until the new graph was ready, every
history started again, and the many-lights view was made again.

- A canvas view's plan has the image-only passes (depth of field, motion blur, bloom and its lens flare, chromatic
  aberration, automatic exposure) when any camera of the World that could draw on the canvas has them, enabled or not
  (`CameraView.planned`, gathered by the rig). The geometry pass, its blur velocity and the upscaler's guides follow
  the same set, so the mesh passes don't change at a cut either.
- The pass the drawing camera has off is switched off for the frame as data: depth of field, motion blur and
  chromatic aberration copy their source through (Babylon's disabled pass); bloom, the lens flare and exposure's
  metering draw nothing, and the finish pass leaves them out as it does without them.
- Cost: every canvas camera pays for the set (its targets, and one full-screen copy per switched-off copying pass).

**Gap 11: the editor's open order.** The editor started its engine, then opened the main scene, awaiting the scene's
saved history in between: the scene view drew the empty World, which used up the first-frame holds (0120, 0818). The
scene's skin, hair and glass, and then its decals, each changed the passes after frames were drawn, and everything
compiled again (the owner's log, 2026-12-22). The scene is now opened before the engine starts. The pass-change warning
no longer says "during play".

**Gap 12: converted code kept between runs.** After gap 6, what is left of a new shader on the page's thread is mostly
its conversion (`#if` evaluation, the WGSL processor, inlining): about 4.5 ms of 6 ms headless. A web engine can't
cook a machine's variants ahead, so this is Unreal's per-machine cache instead: what one run converted, the next takes.

- The patch's remembered processed code (0698) asks a store when no engine of the page has processed an effect, and
  gives it what it converts (`_SetProcessedStore`). The key is 0698's (every engine setting the conversion reads, the
  defines) with each stage's code named by a hash of its text in place of a number of the session: two independent
  53-bit hashes and the length, worked out once per distinct code.
- The engine's store (`shaderCodeStore.ts`) is one record in the `cache` namespace of the storage a host names: a
  game's own storage (its boot names it), the editor's per-user storage (so the samples and every project share it).
  Every entry's text end to end, gzip where the platform has it; read once before a renderer's first shader (the start
  waits at most a second for it); an entry is decoded when used. It is written a few seconds after a run's last new
  shader, within 64 MiB of text (256 MiB since the second run below), what was used longest ago left out.
- **Staleness.** An entry is a pure function of its key and of what converts: Babylon and our patch. The record carries
  a tag of both (`SHADER_CONVERSION`: Babylon's version and the patch file's hash), and a record with another tag is
  dropped whole. A guard test works the tag out again, so a changed patch fails the suite until the tag follows.
- **By test**, with Babylon's WGSL processor headless: a second run over the same storage converts nothing, and each
  effect's code and processing context are identical to the first run's and to a run without the store.
- Costs: the record's text is held in memory for the session (the tech demo's variants: some 25 MiB); the write after a
  first run encodes that text on the page's thread once (tens of milliseconds, a few seconds after the load).

**Gap 13: the other effects at a cut.** Gap 10 held a view's image-only passes for the World's cameras. On a tier that
isn't multisampled the same set (`PlannedPasses`) now holds ambient occlusion, SSGI and SSR, and on any tier Panini.
Their quality comes from the tier, never a camera, so the plan, its key and the mesh passes are the same whichever
camera draws, and `MYCO_SSAO` no longer recompiles lit materials at a cut.

- A camera with one off has it off as data: ambient occlusion draws nothing and materials read the white texel they
  bind for a camera without the pass; SSGI and SSR copy their source, and nothing is written back into the opaque image
  when both are off; Panini is a copy.
- Cost for a camera whose effect is off while another camera of the World has it on: the geometry pass's extra
  attachments, the opaque and transparent passes drawn apart, and for SSGI or SSR two full-screen copies.
- Still rebuilding at a cut: cameras whose anti-aliasing mode differs (an orthographic camera takes SMAA where the tier
  says TAA, and the upscaler, dynamic GI and the many-lights pass go with TAA: another graph), and on a multisampled
  tier cameras differing in ambient occlusion, SSGI or SSR (the first takes the render pass's samples away, the others
  write a resolved image back over them). No default tier is multisampled.
- The cut signal also reaches volumetric fog (no temporal blend on the frame) and the lens flares' occlusion (this
  frame's share alone).

**Gap 13, the rebuild itself: it keeps the picture.** A change of pass layout rebuilds the frame graph over some frames, and each of
those frames cleared the canvas to the clear colour: the flash. Unreal blocks for such a change and the image stays.
A frame of a rebuild now draws and clears nothing, and a canvas nothing touched keeps the image it shows (WebGPU: its
texture isn't taken that frame; WebGL2: its drawing buffer isn't touched). It is cleared as before when nothing was
drawn yet (the first frames' hold, 0120), at another drawing-buffer size (the browser cleared it), and past three
seconds (a build that long is failing, and the clear colour shows it). `render/imageHold.ts` is the rule.

**Gap 14: GI's diffuse after a reset.** The gather's diffuse showed one frame's estimate after a cut: the temporal
filter starts at one frame and nothing filtered the diffuse in screen space after it. Traced reflections already had a
bilateral pass for a new history, and the many-lights pass widens its filter while a history is under four frames; the
diffuse now uses the reflections' filter (`gi/bilateral.ts`): a 5 × 5 average with depth and normal edge stops, taken
whole on a history's first frame, 2/3 on the second, 1/3 on the third and not at all from the fourth. The amount is per
pixel, from the frames the temporal filter kept.

- A view records the pass only on a reset's frame and the two after it, writing the texture the materials read in
  place of that frame's copy. On every other frame nothing is dispatched. It never writes a history, so the history
  converges as before. Reference mode never runs it.
- Limits: a pixel disoccluded while the view is settled gets no filter (the view can't know of it without reading the
  GPU back); the reflections' bilateral still runs every frame (it also answers noisy neighbourhoods); specular without
  traced reflections has no such filter; a cut traces no extra rays; a 5 × 5 kernel doesn't remove variation at the
  probes' 16-pixel spacing.
- How Lumen filters a new diffuse history was not confirmed; the design follows the engine's two passes that already
  do this. Not run on a GPU: the kernels pass naga's validation, and the fade and kernel size are untuned.

**Gap 15: what was decoded twice.** Dynamic GI lights a surface with its material's colour times its colour texture's
mean. Each World's material feed fetched and decoded every such texture a second time, rows were white until each mean
arrived, and any asset change (a save) forgot every mean. The renderer's texture loader decodes inside its own load and
hands the image to the GPU, so the mean can't be taken there without the engine taking over that decode.

- **The means are the session's** (`render/gi/textureMeans.ts`): a playtest, a scene loaded again or a second view
  starts with them and decodes nothing. An asset's change works out only that image again, the old mean standing in.
- **The editor keeps a mean by the image bytes' SHA-256** in its import caches (`.myco/texture-mean/`, or its own
  storage for a sample): a later session reads 16 bytes a texture instead of decoding it.
- **A game build holds the means** (the cook): the build writer puts `textureMeans` in `game.json` for the project
  images that material files and baked models colour with, each baked model keeps its own colour images' means in its
  `.mycomesh`, and the player installs the table before its first scene. The game fetches and decodes none of those a
  second time and has their colours on its first frame. A mean is the editor's kept one where the project has it, else
  worked out at export: the engine's canvas calculation in the editor; on the command line every texel through the
  same averaging, decoded by sharp. The tech demo's table is 20 entries, under 2 kB; its 43 colour images inside models
  get theirs in the baked files.
- Open: in the editor, the first session that draws an image's content with GI still decodes it a second time (the
  engine decoding once for both the GPU and the mean replaces every material texture's load, and needs a GPU run). In
  a game, an image the build has no mean for is still decoded twice (one only a script or a renderer's override names,
  a language's variant, a model that didn't bake). A compressed (KTX2) texture stays white and is no longer fetched for
  a mean: the export has no source image for one. The command line's mean and the editor's differ by the canvas's
  sampling error, not measured. Terrain already averages the texels its own layer load decodes.

**Gap 16: a script's cut.** `Camera.markCut()` marks the camera's next drawn frame as a cut, for a teleport or a jump
the pose can't show (under 5 m, or a turn). The mark stays on the component until the rig maps the camera's own view
(the canvas or its render texture, not the editor's preview inset), joins `CameraView.cut`, and is cleared.

**Gap 17: a quality change is waited for, like a load.** Rule 3 says everything is compiled behind the loading
screen, and a tier chosen in play (`Graphics.quality`, a settings menu) had no screen: the renderer warmed every
material again during the frames of play (`rewarm`), each new shader took page-thread time, and the GPU process
compiled the pipelines one after another. The owner's run on the Radeon 860M, Cinematic → Low on the title menu,
then the tour: usually 25 frames a second with drops to 5, where Low from the start holds 30. One Stats reading: a
frame of 167 ms with 27 ms of renderer CPU and 39 ms of GPU time, and 699 programs against Low's own 467.

Unreal applies a quality setting while the game thread waits: one hitch, the last frame on screen, then play in
frames that have everything. Built the same way, from the parts a scene load already uses:

- **The wait** (`PipelineReadiness.settingsReadiness`): when the tier's pipelines differ from the warmed ones
  (`pipelineTierKey`) after frames were drawn, a readiness run like a load's (ADR 0616): the warm-up has drawn
  everything again under the new tier, the lighting has settled, and a frame drew that compiled and skipped nothing.
  It has a load's deadlines (15 s, longer while work gets done, 120 s at most; ADR 0819). Before the first frame
  nothing waits: that tier is the one the first frames are made in.
- **The pause** (`boot/settingsHold.ts`, `RenderSurface.settingsReadiness`): the Engine asks a World's surface once
  per change of the graphics settings, before the World's frame. While the surface has work, the World gets idle
  frames that draw without stepping (ADR 0615's readiness frames): game time stands still, the network pump runs,
  sound plays on. Only Worlds of a game (`kind: "runtime"`); the editor's own World keeps answering the mouse, and
  its view fills in as it did. Automatic quality doesn't measure those frames.
- **The cover** (`babylon/canvasCover.ts`, a patch of Babylon's `_startMainRenderPass`): on WebGPU the frames of the
  wait are drawn into a texture like the canvas's in its place (same format, size and sample counts, so the pipelines
  made are the ones the shown frame uses), and the canvas shows the last whole frame of the old tier. That frame is
  kept as a texture: every frame a game draws onto its canvas is copied into it (one texture copy a frame, only where
  the project has more than one tier), and each frame of the wait draws it back, stretched to the canvas's size now.
  So is the first frame under the new tier, before anybody could ask to wait. On WebGL2 pipelines compile inside
  their draw, nothing is skipped, and the frames are shown: a still scene in the new tier, with hitches.

**What the first build got wrong** (the owner's run, Cinematic → Low on the Radeon 860M: the clear colour for 5 s,
black for 5 s, then the menu with 20 to 30 s of compiling in play):

- **It left the canvas alone to keep its picture.** Low's render scale is 0.75 where Cinematic's is 1, so the switch
  resizes the drawing buffer and the browser clears the canvas. Hence the kept texture.
- **The frame graph's build was not waited for.** A tier switch builds the graph again, and its shadow maps wait for
  every caster's depth shader at once: over 10 s on that GPU, during which no frame draws and so nothing warms. The
  build gave up at 10 s (`PASSES_READY_MS`) and was tried again. Now it goes on while shaders get ready, and the
  wait's shaders phase isn't complete before the graph has run.
- **The wait was cut by the stall rule.** A phase whose units stand still for 5 s counts as done (ADR 0616), and no
  unit finishes while the graph builds, so the shaders and lighting phases were cut one after the other and play went
  on with everything still to compile. A phase can now count work its units don't show (`PhaseState.work`: shaders
  made), which is progress for the stall rule and work done for the deadline's; a load's shaders phase counts it too.
- When the wait ends it says in one line how long it took and what was made, so a run's log shows it.

A game's screen UI is drawn by its World, so it stands still with the picture: the menu the tier was chosen in
doesn't answer until the wait ends. A game that wants to say so shows its notice in the frame before it sets the tier,
as an Unreal game does before it applies settings; that frame is the picture kept.

**Gap 18: the extra variants are part of the wait.** ADR 0698 §4 drew each material's extra variants after the load,
a few a frame, as Unreal's background mode precompiles what isn't needed yet. They are needed: a blended copy or a
probe copy is drawn as soon as its object fades or a probe covers it, and on the owner's integrated GPU their compiles
ran for 20 to 30 s of play after a tier change, with frames stalled behind the GPU process. Now a wait draws them at
the load's batch size once the queue is empty, and its shaders phase isn't complete while any is left
(`PipelineWarmer.variantsPending`). In play (content a script made) they are still drawn a few at a time, between
compiles. The wait is longer by what they take.

**Gap 19: the pipelines a run made are listed, and made ahead in the next.** The warm-up finds a scene's pipelines by
drawing its content once. That can't see what only a later moment asks for (the owner's runs: programs compiled at
camera cuts of the tour), and it has no total until it has drawn. Unreal logs every pipeline state object a run
creates, with its whole description, and compiles that list behind the loading screen, filtered by a usage mask (the
level and the quality level).

- **Where:** on the GPU device (`render/gpuPipelineList.ts`), not in Babylon: the device is where a pipeline's
  description is complete (two shader modules' code, the bind group layouts' entries, the state). Its calls that make
  modules, layouts and render pipelines are replaced on the device object, as `asyncPipelines.ts` already replaces
  one. No Babylon patch.
- **Listed:** each render pipeline asked for is written as plain data, named by a hash of it, and kept with its
  shaders' code in the process's storage (`pipeline-code`, beside the shader code of gap 12, same store, same budget).
  The name goes on the list of the group in use (`pipeline-groups`): project, kind of World, scene and the tier's
  pipeline key, which is the usage mask.
- **Made ahead:** when a load's warm-up begins, readiness is asked or the tier changes, readiness names the group
  (`PipelineReadiness.followGroup`) and the list compiles what this device hasn't made, 32 at a time. The shaders
  phase counts them (`listed`, `finished`) and waits for them, so a load's progress has a total before a frame draws.
- **Handed over:** Babylon's request for a pipeline whose description reads the same gets the one made ahead: at once
  in a draw (`AsyncPipelines`' `made`), so nothing compiles and no draw is skipped. A pipeline made from a kept
  description with an equal layout takes the renderer's bind groups, by WebGPU's rules for layouts.
- **Pruned:** a pipeline nothing asked for in a group's last eight runs leaves its list; one that fails to compile
  leaves at once. A change of Babylon or of our patch drops both records (their tag is `SHADER_CONVERSION`).
- **The first run** of a scene in a tier on a machine has no list: the warm-up finds its pipelines as before, inside
  the wait. A list is complete for what its runs drew; a moment no run reached still compiles in play, once.
- The wait's end is logged for a load too when the list made pipelines, with how many were then drawn with.

**Gap 20: seeing a slow frame.** The owner's readings on Low showed a step averaging 73 ms beside a renderer frame of
28 ms, on four screenshots out of four, and I read that as time spent outside the engine. It isn't: both numbers
cover the same work (the World's render phase is the renderer's sync and frame), one averaged over the last quarter
second, the other of the last frame. The panel refreshes on a timer, which runs in the idle time after a quick frame;
after a frame that ran long the next frame starts at once. So "the last frame" is nearly always a quick one, and the
long frames (some 140 to 170 ms, several a second) were never shown.

- `Graphics.frameStats` splits `cpuMs` into `syncMs`, `prepareMs`, `passesMs` and `submitMs`, and counts the shader
  programs created and the pipelines made in a draw during the frame (`shadersMade`, `pipelinesMade`). Four clock
  reads a frame.
- The Stats collector keeps the slowest Engine step of the last 5 s, read inside the Engine's own frame: its time,
  each World's phases in it, the renderer's parts and what it drew; and the longest time between two frames that no
  step accounts for (the browser, the GPU process or a garbage collection holding the page).
- The editor's Messages log takes the engine's `console.info` lines (those that begin `[myco]`) as info entries. It
  took only warnings and errors, so how long a load or a quality change took, the list's numbers of gap 19 and an
  automatic quality step were written where the owner never saw them.

**Gap 22: lines, trails and decals keep their arrays.** Measured on the owner's machine (the tech demo's title on
Low, WebGPU): the page made 12,000 typed arrays a second, 302 a frame, nearly all in the lines renderer's sync (the
ropes' two points are set by a script every frame) and 2,000 a second in the decals'; one sync of 31 ms named
`lines 20`. The owner's goal is next to no allocation a frame in core systems.

- *Lines and trails* (`plugins/lines/runtime/linesRenderer.ts`, `ribbon.ts`). An entry keeps its points, half widths,
  colours and world-space points in `ReusedFloats` (`engine/core/reusedFloats.ts`: room that only grows, and an array
  of the part in use that is made again only when its length changes). A sync writes them in place and notes whether
  a value changed as it writes, where it built a second set to compare. `buildRibbon(input, buffers)` writes the
  ribbon into a `RibbonBuffers` the entry keeps, and its own working lists (points kept, directions, distances,
  rings) are module scratch. The ribbon is the geometry handed to the dynamic mesh: the same arrays while its vertex
  count holds. A 2D line hands its triangles to its quad batch only when they or its texture changed (it handed them
  every frame).
- *The dynamic mesh on Babylon* (`render/babylon/dynamicMeshes.ts`) copies the geometry into buffers of its own, the
  size of its room, and updates the vertex buffers from them: it padded every kind into a new array per update. Its
  bounds are worked out from the geometry (Babylon's `refreshBoundingInfo` makes a set of vectors a call). Read in
  Babylon's source, not profiled: `updateVerticesData` with a `Float32Array` writes the GPU buffer and keeps the
  reference, without a copy.
- *Decals* (`plugins/decals/runtime/decalRenderer.ts`). A batch's instance arrays are kept and filled from the start
  each sync; the batch is handed the same five arrays while its decal count holds. What is kept for a projector (its
  look, its batch key, the box `drawn` reports) is made again only when a look field or its order changes. The
  Babylon batch (`render/babylon/decals.ts`) compared what it was given through a new array and five closures a call,
  and now compares in place.
- *2D decals.* A decal's sprite frame (`KeptFrame`), its batch key and its mask are kept and made again only when
  what they come from changes: the sprite, the image's import settings (by identity, as `Assets.importSettings`
  keeps them) and pixel size, the pixels per unit, a size; the layer, order, height and receiver; the receiver's
  sprite and matrix. A batch's vertex arrays are kept, and it is handed its triangles only when a vertex, their
  number or the texture changed (it was handed them every sync, an upload each). Its order, material, tint, mask
  and matrix are still set every sync, since the host reads edited materials through them.
- *Quad batches on Babylon* (`render/babylon/quadBatches.ts`) write their linear vertex colours over the last array
  while the vertex count holds: a new array per update before, for sprites, tiles, 2D lines and decals alike.
- *Lists.* `list.length = 0` gives up the array's room, and the next push makes it again (178 bytes a placed 2D
  decal a sync in the probe). The decals' lists are filled from the start by a count and trimmed only when they
  shrink.
- *Smaller*: `evaluateGradient` made three functions a call (once per point of every line and trail); a decal's
  numbers reach `addInstance` through a scratch array, since a number passed as an argument is made on the heap
  where the call isn't inlined; `Math.hypot`, which allocates, is `Math.sqrt` in these paths (a length can differ in
  its last bit).

A headless probe (Node, fake hosts, not kept in the repo: it patched the typed array constructors): 11 lines moved
every frame, a trail and 20 projectors, over 37,200 syncs. Before, 1,655,400 typed arrays and 66 kB of heap a decal
sync (the lines' couldn't be read: the collector ran inside the measure). After, 8 arrays (the views of two changes
of vertex count), 0.1 to 0.15 kB a sync of the lines (which includes the probe moving them) and 1 to 3 bytes a decal
sync. A trail whose point count changes, or a batch whose decal count does, makes new views of the same room (some
10 small objects), not new buffers. 2D decals, 40 of them standing still (placed, clipped by a parent's sprite, and
spawned) against a host that does nothing: 28 kB a sync before, 2 bytes after.

**Measured on the owner's machine** (the dev server from this branch in the desktop app's browser pane, WebGPU on
the machine's AMD adapter; the tech demo opened in the editor, the scene view on Low, Play, the title screen up, 20 s
a reading at 27 frames a second). Every typed array constructor and `subarray` / `slice` was counted through a
wrapper, with a stack for one in twenty. This counts views too, which the first measure above may not have: the two
aren't the same count, so each row below is against the same counter.

| The source | Typed arrays a frame | In lines, trails and decals | New bytes a frame |
|---|---|---|---|
| Before gap 22 (master at `4b71c20c8`) | 536 | 280 | 56,900 |
| Gap 22 as first built | 294 | 40 | 7,200 to 8,300 |
| With the two changes below | 245 | 0.5 | not comparable (a shader store was writing) |

The 40 were trails whose point count changes every frame (about three a frame, going by the counts): ten new views of kept room a sync
each, a new padded index array, and Babylon's copy of it. Two changes took them out:

- *A count that comes back finds its array.* `ReusedFloats.sized` keeps the arrays of the last four lengths asked
  for, and `RibbonBuffers` the meshes of the last four counts, each checked against the arrays its buffers give now
  (their rooms grow apart). A moving trail's count goes between two or three values, so it makes nothing; one that
  is growing or fading out still makes views until its count settles.
- *The dynamic mesh's index array is its own* (`babylon/dynamicMeshes.ts`): room for its buffers' indices, written in
  place with zeros past the geometry's, compared by content, and sent with `updateIndices(…, true)` so Babylon
  doesn't copy it. It had handed Babylon the feature's array when the lengths matched, which is shared between
  ribbons of one ring count.

The tech demo's `RopeLine` script moves its line's two points in place, which saves the array it made each frame.
It made two `LocalToWorld` snapshots (a 16-float array each) and two vectors a frame, 600 bytes a call, since
`Transform.localToWorld` and `transformPoint` had no form that writes into something kept.
[ADR 0822](0822-a-transform-converts-points-through-its-live-matrix-into-a-vector-the-caller-keeps.md) added one
(`transform.transformPoint(point, out)`, reading the node's live matrix), and the script now writes straight into
its line's two points: 0 bytes a call in the same kind of probe.

**Where a frame's time goes, profiled after gap 22** (the owner's machine, master at `eb6df6a45`: the dev server in
Edge, WebGPU, the tech demo played in the editor, a 20 s CPU profile a reading sampled every 200 µs, frames counted
as the play canvas's presents; the profiler slows the frames it measures, 28 a second without it on Cinematic's
title and 22 with). The page's thread is busy for the whole frame on every tier, so the frame rate is this thread's
script time, and the garbage collector is under 1 % of it: the typed arrays gap 22 removed weren't what made frames
slow.

| Self time, ms a frame | Cinematic, title | Cinematic, tour | Low, title | Low, tour |
|---|---|---|---|---|
| Babylon's script | 13.8 | 11.9 | 10.8 | 10.2 |
| The engine's renderer (`src/engine/render`) | 13.1 | 13.5 | 9.4 | 8.3 |
| The browser outside script | 4.5 | 3.7 | 2.7 | 2.5 |
| WebGPU calls | 3.3 | 3.1 | 1.5 | 1.5 |
| `createImageBitmap` (a world canvas's levels, gap 21) | 2.8 | 3.3 | 0.2 | 0.2 |
| The rest of the engine | 2.9 | 3.0 | 2.0 | 2.0 |
| Plugins (physics, buoyancy, particles, UI) | 2.5 | 2.6 | 1.7 | 1.7 |
| The garbage collector | 0.27 | 0.37 | 0.11 | 0.19 |
| Idle | 0.10 | 0.39 | 0.03 | 0.29 |
| A frame, median (and 95th percentile) | 38.8 (62.8) | 37.7 (72.8) | 26.5 (32.2) | 24.5 (33.6) |

By what calls what, on Cinematic's title (ms a frame, inclusive): the frame graph's draw 23.6, of which the scene's
object passes 13.2 (the replayed draw lists 11.9: reading draw stamps, binding materials, Babylon's `Mesh.render`),
the virtual shadow pages 4.6 inside the many-lights task's 5.3, and the distance field's encode 0.9 (3.4 on the
tour); the renderer's sync 8.4 (the UI 3.7, meshes 1.3, particles 1.1); the systems 5.4 (fixed steps 3.3, more of
them a frame as frames get longer). On Low the draw is still 17.5: two shadow passes 6.4 and the scene's passes
7.0. One frame in six on Cinematic's title is long (58 ms against 27; one in eleven on the tour, 69 ms), and what
it holds that the others don't is a world canvas's `createImageBitmap` inside the UI's sync (15 ms, 27 on the tour)
and 6 to 9 ms more of draw:
gap 21's finding, on a source without its fix. Not measured: the GPU's own time, the installed editor and an
exported game.

**Gap 23: what the draw time is spread over.** Counted on the owner's machine in the same set-up without the
profiler, by wrapping the WebGPU calls in the page (12 s a reading; the time of a pass is from its begin to its end
on the page's thread, counters included). Every draw the renderer makes is a render bundle holding one draw, and a
pass executes its bundles one call each.

| A frame | Cinematic, title | Cinematic, tour | Low, title | Low, tour |
|---|---|---|---|---|
| Render passes | 68 | 75 | 47 | 47 |
| Bundles executed (the draws in them) | 730 (968) | 509 (755) | 1,479 (1,479) | 1,273 (1,273) |
| Of those, in local lights' shadow maps | 0 | 0 | 911 | 926 |
| Of those, in virtual shadow page draws | 128 | 103 | 0 | 0 |
| Bundles encoded anew | 155 | 132 | 23 | 15 |
| Triangles, millions | 10.0 | 7.2 | 6.6 | 6.4 |
| Compute passes (dispatches) | 49 (115) | 53 (120) | 27 (30) | 29 (32) |
| `writeBuffer` calls (megabytes) | 645 (1.0) | 591 (1.0) | 590 (0.5) | 614 (0.5) |
| ms inside render passes, of the frame's median | 13.6 of 34.6 | 12.0 of 34.4 | 13.8 of 28.2 | 13.5 of 28.5 |

A bundle costs 7 to 11 µs of the page's thread to execute on Low and 13 to 19 on Cinematic's opaque passes; a
transparent one 22 to 36, and a virtual shadow page draw, encoded anew every frame, 33 to 36. The 40 or more
full-screen passes a frame are 0.01 to 0.03 ms each. On Cinematic's title the passes are the virtual shadow page
draws (128 bundles, 3.7 million triangles, 4.3 ms), the geometry pass (252, 3.8 ms), the scene (254, 3.2 ms) and
the transparent pass (47, 1.3 ms). On Low's title five lights' shadow maps take 7.1 of the 13.8 ms: two spot
lights of the stations and the two `Beam` spot lights draw 188 to 194 bundles and 1.1 million triangles each, and
the firelight 150 in six faces, where the scene itself is 249 bundles and 0.6 million triangles.

A temporary probe in `localShadowFrame` (`babylon/localShadows.ts`, not committed) says why ADR 0702's culling and
caching don't hold there. The casters are mesh batches (`batch:cube:casters` and the like, 209 of them), and a
caster's reach is tested with its Babylon mesh's bounding sphere, which for a batch covers every instance in the
scene: the display light, with a reach of 4 m, reaches 189 of 209, and each light draws those batches whole. A map's
key holds each caster's matrix flag and thin-instance version, and 15 batch names changed in every one of 240
frames (the ships', and the cube, cylinder and sphere batches), so every map's key changed every frame with no light
moved (the beams turn, and would draw anyway). The firelight's cube splits, and draws 24 batches as movers a face.

**Gap 23: built.** A caster that stands for many (`CascadeExpander.claims`: a batch's casters source) is no longer a
mesh to a point or spot light's map (`babylon/localShadows.ts`). Once a frame the shadow passes read where the
batches' still instances came, went or changed and where their moving ones stand (`CascadeExpander.changes`, drained
once for the cascades' cache and the local maps alike, and the new `movingBoxes`), and each map tests those boxes
against its own reach as it does ADR 0781's cluster casters: a change redraws the faces it reaches, a moving
instance is a mover of the faces it stands in, and nothing else about a batch is in a face's key. A face that draws
asks the expander for each batch's instances within its reach (`beginReach`: the box around the light's range and
the four planes around a spot light's cone or of a cube's face) and lists that mesh in the batch's place; a split
cube keeps its still instances and draws its moving ones over them. Those lists are found on the CPU when the face
draws and kept, not culled by the GPU every frame: ADR 0740's culling holds every instance of a batch for each
list and culls them all each frame, right for a cascade that follows the camera and wasteful for a light that
stands still. A map that wasn't asked for a frame (its light was off) missed that frame's changes and draws every
face. One change of behaviour: an instance whose material moves its vertices in the shader, or that fades between
levels, is a moving instance to the batches, so a map with one in reach now draws that face every frame; as a mesh
it was drawn only when something else changed, and its shadow stood still in between.

| A frame, before → after | Low, title | Low, tour | Cinematic, title | Cinematic, tour |
|---|---|---|---|---|
| Frames a second, counters on | 34.2 → 52.2 | 33.1 → 55.3 | 27.2 → 28.4 | 24.5 → 28.0 |
| Median frame, ms (95th percentile) | 28.2 (36.7) → 17.9 (26.3) | 28.5 (36.0) → 17.7 (22.1) | 34.6 (57.0) → 35.2 (42.2) | 34.4 (68.6) → 33.9 (44.8) |
| Bundles executed | 1,479 → 591 | 1,273 → 357 | 730 → 743 | 509 → 500 |
| Of those, in local lights' shadow maps | 911 → 19 | 926 → 19 | 0 | 0 |
| Of those, in virtual shadow page draws | 0 | 0 | 128 → 122 | 103 → 111 |
| Triangles, millions | 6.6 → 1.9 | 6.4 → 1.6 | 10.0 → 15.5 | 7.2 → 13.9 |
| ms inside render passes | 13.8 → 6.4 | 13.5 → 4.5 | 13.6 → 15.0 | 12.0 → 12.2 |
| `writeBuffer` calls | 590 → 231 | 614 → 250 | 645 → 639 | 591 → 605 |

On Low three of the five lights draw nothing on a steady frame, and the two `Beam` lights, which turn, draw nine
bundles each: the terrain's nine meshes, which no expander stands for and which are still tested by one box around
the whole terrain. Cinematic's frame rate didn't change (its long frames are gap 21's, which the 95th percentile
shows by chance of which frames a reading holds).

**Gap 23 in the virtual shadow maps, and gap 24.** The page draws (ADR 0782 §4: casters whose material has its own
shadow-depth shader, drawn by Babylon one draw a caster and page) had the same fault in another place: a caster is a
Babylon mesh, and its pages were found by one box around all its instances (`VsmCasterFeed.pageBoxes`). A
temporary probe on Cinematic's title showed the frame's 128 draws were nine casters' in turn, all of them the
terrain's (`terrain:Bay Terrain:0` and the rest: one mesh a stitch mask, its thin instances the patches, a box of
1,024 by 1,024 m). The eye is inside such a box, so the plan asked for every page of the finest level's window
first, ran into the cap there, and gave the next caster its turn the frame after. The feed now gives a box an
instance and the plan (`vsm/pageDraws.ts`, `owners`) places each instance's own pages and draws a caster once a
page, so a batch of wind-blown or cut-out casters is drawn where its instances are, at the levels their distance
picks.

For the terrain that is the right pages and still not a working shadow (gap 24). Its patches need many times the
cap, so the frame still draws about 120 page draws in turn, and a draw is the whole mesh with every instance, so the
terrain's larger meshes are now drawn in proportion to their patches: 9.2 million triangles a frame in the page
draws where there were 3.7, at the same frame rate (the page's thread is what limits the frame, gap 22's profile).
The cause is the path, not the plan: a page draw redraws its caster every frame because the CPU can't know which
pages the GPU made, and the terrain is there only because its surface is lifted in its vertex shader. It doesn't
move. Its vertex stage reads the heightmap unfiltered at a texel's centre with no morph between levels
(`terrain/terrainMaterial.ts`), so a patch's lifted positions can be had exactly outside that shader.

**Gap 24: built (ADR 0823).** The virtual shadow raster has a third caster program, `heightfield`
(`vsm/raster.ts`): its vertex stage does the terrain shader's lift (the patch's place in the field from the caster's
world, the sample nearest the vertex loaded unfiltered, a skirt vertex hung below it) before the caster's world places
the vertex. The terrain's drawing marks its meshes as a heightfield's (`babylon/heightfieldCasters.ts`: the heights
texture, the field's size, a version, each patch's height range, which the patch selection now gives), and the
caster feed (`babylon/virtualShadowCasters.ts`) draws a marked mesh raw: never the Babylon path, a row boxed from the
patch's skirt below its lowest height to its highest, still unless the terrain moves or is sculpted. A patch's box
before was its flat grid's, so a hill's pages were looked for at ground level under it.

| A frame on Cinematic | Title: before gap 23 | after gap 23 | after gap 24 | Tour: before gap 23 | after gap 23 | after gap 24 |
|---|---|---|---|---|---|---|
| Frames a second, counters on | 27.2 | 28.4 | 30.3 | 24.5 | 28.0 | 30.8 |
| Median frame, ms (95th percentile) | 34.6 (57.0) | 35.2 (42.2) | 30.4 (52.2) | 34.4 (68.6) | 33.9 (44.8) | 29.0 (46.5) |
| Bundles executed | 730 | 743 | 608 | 509 | 500 | 386 |
| Of those, virtual shadow page draws | 128 | 122 | 0 | 103 | 111 | 0 |
| Triangles the CPU asks for, millions | 10.0 | 15.5 | 6.3 | 7.2 | 13.9 | 3.1 |
| ms inside render passes | 13.6 | 15.0 | 9.9 | 12.0 | 12.2 | 7.7 |
| `writeBuffer` calls | 645 | 639 | 392 | 591 | 605 | 372 |

The raster's own draws are indirect (the GPU's culling writes their counts), so the triangles a terrain page costs
when it is drawn aren't in these numbers; they are paid when a page is made or a patch under it changes, not every
frame. Checked by eye in Edge, three screenshots of the title view at the same moment of play: with the terrain
drawn this way the hill casts a long shadow across the plain beside it; with the terrain left out of the virtual
maps (a temporary edit) that shadow is gone; and on the page draws it was gone too, so the old path wasn't only slow,
it didn't show the terrain's shadow there. The first build failed in the browser, not in the tests: the shader
declared a name WGSL reserves (`patch`), which a fake device compiles; `vsm/raster.test.ts` now checks every program
the raster compiles for reserved names.

**Gap 25: found by asking each draw why it wasn't played back.** A CPU profile of Cinematic's title after gap 24 put
13.6 ms of a 34 ms frame in the scene's object passes, half of it in Babylon's `Mesh.render` for draws that weren't
played back (2.6 ms for the 420 that were). A temporary tally in `replayedDraws.ts`, by reason and mesh, over 300
frames of the title:

| Draws a frame, all passes | Cinematic before | Cinematic after | Low before |
|---|---|---|---|
| Played back | 443 | 515 | 446 |
| Bound in full: a cut-out material (the salt in its mesh's stamp under TAA; `mycoCutoutParams` unknown on Low) | 58 | 0 | 26 |
| Bound in full: the terrain (`mycoLightmapTerrainST` unknown, then its patches uploaded every frame) | 18 | 0 | 18 |
| Bound in full: the first draw of a view in a pass, which writes the view's values | 11 | 16 | 11 |
| Particles' shader materials (new values each frame) and the sky | 32 | 29 | 23 |
| Hair, skin, water, impostor and graph plugins, which don't state their values | 19 | 19 | 16 |

The fixes: `mycoCutout\w*` is a value of the view (`viewValues.ts`), so the salt and the coverage switch are written
once a pass by the view's first cut-out draw and `MycoCutoutPlugin.keptValues` no longer names the salt;
`mycoLightmapTerrainST` is one of a draw's own values, and a kept draw of the lightmap plugin binds its atlas only
(its scale-offset is in the values it keeps: writing it again into the shader's shared block would have given a kept
draw the last bound draw's other values, which a test of three terrains sharing a shader shows);
`BabylonTerrainDrawing.setPatches` compares what it writes and calls `thinInstanceBufferUpdated` for a mesh only
when its patches or their count changed, and then marks the mesh's instances as changed (`markThinInstancesChanged`).
That mark was missing before: the virtual shadow feed (gap 24) rebuilt a terrain mesh's rows when its patch count
changed but kept them when the count stayed and the patches moved, so a moving eye could leave the raster drawing
one mesh's old patches beside another's new ones. Not seen, found by reading; a feed test now moves a patch.

| A frame, counters on, one session | Cinematic title: before | after | Cinematic tour: before | after | Low title: before | after | Low tour: before | after |
|---|---|---|---|---|---|---|---|---|
| Frames a second | 28.2 | 29.9 | 31.4 | 31.0 | 59.7 | 60.0 | 58.9 | 58.6 |
| Median frame, ms (95th percentile) | 30.9 (67.3) | 28.0 (69.0) | 28.9 (43.7) | 27.1 (50.4) | 16.7 (18.1) | 16.7 (17.7) | 16.7 (17.6) | 16.6 (18.1) |
| ms inside render passes | 9.9 | 7.6 | 7.6 | 6.4 | 5.1 | 4.6 | 3.9 | 3.7 |
| `writeBuffer` calls | 394 | 239 | 382 | 276 | 228 | 180 | 246 | 212 |
| Bytes written to buffers, thousands | 895 | 457 | 834 | 583 | 473 | 343 | 505 | 385 |
| Draws inside bundles | 865 | 857 | 629 | 636 | 566 | 573 | 359 | 372 |

Low ran at the display's 60 frames a second in this session before the fix as after it (it was 52 when gap 23 was
measured, earlier the same day: the machine's state differs between sessions, so only numbers from one session are
compared), so on Low the gain shows as time in passes and uploads, not as frame rate. The tour on Low draws 13 more
draws a frame: the terrain now tells shadow maps when its patches change, and a point or spot light's kept faces
with the terrain in reach are drawn again then. Checked by eye in Edge on Cinematic's title, the unfixed and fixed
builds side by side: the terrain's lightmapped ground, the grass and the trees' cut-out leaves (resolved by TAA, no
stipple) look the same.

**Gap 26: found in the CPU profile taken after gap 25.** With the draws played back, the largest single function of
Cinematic's tour outside Babylon was `MergeSchedule.visitPairs` (`distanceField/mergeSchedule.ts`), all of it its own
time. The fix keeps the frame's bricks' world coordinates by their place in the list (`group`), so an instance whose
box covers more cells than the clipmap merges bricks this frame is tested against those bricks instead, and it finds
the pairs once, in a buffer, where it walked twice. A row of cells is walked with one wrap, not three remainders a
cell.

| ms a frame, CPU profile of Cinematic in Edge | Title: before | after | Tour: before | after |
|---|---|---|---|---|
| The region cull | 0.57 | 0.28 | 2.62 | 0.66 |
| The merge's plan | 0.68 | 0.41 | 3.40 | 1.49 |
| The distance field's task | 0.97 | 0.72 | 3.70 | 1.81 |
| The World's step | 31.6 | 31.0 | 31.6 | 30.0 |

The title's "after" is the first version (cells or bricks, one pass); the tour's is the second (rows walked with one
wrap too), which measured 1.04 ms for the cull before that. Checked: the new cull against the old one over six random
scenes of 162 instances (a ground and a sea over every clipmap, movers, removals, a camera cut, a small brick budget,
a small stash; 60 frames each), every brick and every pair equal, in a throwaway test; the demo on Cinematic in Edge
logs no new warning. Low has no distance field and is unchanged.

**Where a frame of Cinematic's tour goes after gap 26** (CPU profile, 30.0 ms in the World's step, the page's thread
busy the whole frame): drawing 15.4 ms (the scene's object passes 8.2, of which the draws played back take about 1.5
and the draws Babylon still makes 4.9, on the title 515 draws and 64; the distance field 1.8; the virtual shadow maps
0.7; post-processing 0.6), the renderer's sync 8.8 (the game's UI texture 3.2, redrawn and uploaded every frame: gap
21; meshes 1.3; particles 1.2; water 0.9) and the game's systems 5.3.

**Gap 27: the rest of gap 25's list.** After gap 25 the draws Babylon still bound in full on Cinematic's title were
particles (about 28), each view's first draw (16) and 19 whose material has a plugin that didn't state its values:
hair 9, skin and eyes 4, a shader graph 2, an impostor 2, water 2. A material's plugin states its values with
`keptValues` (ADR 0735); one that doesn't makes the material one nothing is known about, bound at every draw. Three
things stood between these plugins and that contract, each closed its own way:

- **A number that is new each frame, among the material's values.** Hair's hashed alpha test, the impostor's dither
  and a graph's time, resolution and main light were written into the material's block at every bind. They are the
  same for every draw of a pass, so they are the view's now: `mycoHairTick`, `mycoImpostorTick` and the four `uMyco…`
  names are in `VIEW_VALUES` (`viewValues.ts`), the patched shader processor moves them into the view's block, the
  view's first draw writes them and the rest read them. The shaders read the tick from its own uniform
  (`mycoHairParams.z` and `mycoImpostorB.w` are 0).
- **Names that aren't fixed.** A graph's uniforms are named after its properties (a shader asset's are the names the
  author gave them), so no list in `viewValues.ts` can hold them. A plugin may answer `owns(name)`: the graph plugin
  says yes for its compiled graph's uniforms and textures, and states each one's numbers and texture in `keptValues`.
- **A draw that does more than write values.** Hair's hard bind notes that the material drew, marks the prepass's
  draw, and after the prepass puts depth writes off for the render pass's draw of the same mesh (ADR 0691 §3); skin's
  notes the frame for the subsurface pass (ADR 0699). A plugin states that part as `keptDraw(subMesh, scene, engine,
  playedBack)`, which returns the kind of draw it is in the pass being drawn. A draw that keeps its values calls it
  (`steadyMaterials.ts`), as its hard bind does. A recorded draw holds the kind it was recorded as, and is played
  back only while the plugin still answers that kind (`replayedDraws.ts`): the frame the prepass skips, hair's draw
  in the render pass is the kind that writes depth again, so Babylon draws it and records it anew.

Skin's thick transmission reads its mesh's lights and their shadow slots: those are among its stated values, so a
light that comes into reach binds the draw again. Skin's `MYCO_SSS…` defines are counted as the material's own, so
a skin draw reads a plain material's view. Eyes state their shape and maps. Water is left as it is: its waves and
foam are new every frame and it is two draws.

| Draws a frame, all passes, Cinematic's title, one session | Before | After |
|---|---|---|
| Played back | 514 | 526 |
| Hair (9): played back / first of its view | 0 / 0 | 6 / 3 |
| Skin and eyes (4): played back | 0 | 4 |
| A shader graph (2), an impostor (2): played back / first of its view | 0 / 0 | 0 / 4 |
| Bound in full, lit materials: no stated values / first of a view / water | 17 / 17 / 2 | 0 / 23 / 2 |
| Particles' shader materials and the sky (they vary with the bursts on screen) | 36 | 26 |

Seven of the 17 are still bound: a view is the draws of a pass whose shaders declare the same view values, and its
first draw writes them. A hair shader declares one more than a plain material's (its tick), an impostor's another,
a graph's four, so each is a view of its own with a first draw of its own: one hair draw in each of three passes,
and the graph's and the impostor's only draw in each of two. Unreal's view buffer has one layout that every shader
declares and the renderer fills once; here the layout is what each shader happens to read, and a draw fills it.
That is the gap to take next (open questions).

In CPU profiles of the title (20 s each; the one before is the profile taken after gap 26, another session of the
same day, so the two differ by more than the fix), Babylon's `PBRBaseMaterial.bindForSubMesh` takes 2.30 → 1.88 ms a
frame and the scene's object passes 8.62 → 8.16. Tests: a graph material's draws keep their values while the time
moves on and one property of one material changes; hair's salt and the impostor's index reach every draw of a view
from its first; a skin draw kept in a wall's view still tells the subsurface pass; a kept and a played-back hair draw
get the prepass's depth state, and the frame the prepass skips the draw isn't the recorded kind; a recorded draw
whose plugin answers another kind goes through Babylon once and is played back again. Each fails without its part
of the change. The demo on Cinematic and Low in Edge logs no new warning or error.

**Gaps 28 to 33: where the GPU's time goes at 1080p.** After ADR 0824 set targets at a 1080p internal resolution the
tiers were measured at a 1920 × 1080 canvas (the title, Edge, the dev build, the Radeon 860M): Low 54.7 frames a
second, Medium 28.9, High 22.9, Ultra 10.9, Cinematic 11.0. The page's thread isn't what limits them. A script outside
the engine added a timestamp query to every render and compute pass of one frame in six (one pass per compute kernel),
and the sum of the passes is the frame: 81 ms on Ultra against a frame of 83 to 86 ms.

| GPU ms a frame | Ultra | High (720p, upscaled) | Medium | Low (1440×810) |
|---|---|---|---|---|
| Virtual shadow maps | 17.1 | 4.5 | 3.7 | – |
| Dynamic GI and reflections | 15.7 | 7.1 | 1.4 | – |
| Many lights | 12.8 | 5.7 | – | – |
| Volumetric fog and clouds | 8.3 | 2.1 | 2.1 | – |
| Colour pass | 7.6 | 5.6 | 12.8 | 8.6 |
| Geometry pass | 6.1 | 5.3 | 3.3 | 1.8 |
| Upscaler | 4.5 | 3.6 | – | – |
| Contact shadows and AO | 3.9 | 1.4 | 1.9 | – |
| Everything else | 5.3 | 3.0 | 6.2 | 2.1 |
| **Sum** | **81.3** | **38.4** | **31.5** | **12.5** |

No one system is the frame. Ultra is 2.4 times its 33 ms budget on this GPU and Medium nearly twice its 16.7 ms, so
no single fix reaches a target here: the targets need the reference machine ADR 0824 leaves open, a lower internal
resolution held by dynamic resolution (gap 29), or both. What the table did show:

- **Gap 28, closed.** One kernel, the shadow projection, was 14.8 ms of Ultra's frame: every pixel shot 8 rays of 8
  steps at the sun and 4 of 6 at each local light of its tile, and a lit ray runs every step. Unreal shoots fewer
  where a pixel is fully lit or fully shadowed. The projection now shoots the spiral's rays from the rim inward; when
  the first 3 of 8 (2 of 4) are all lit or all blocked it stops, and visibility is the share of the rays shot. Rim
  rays are the probes because a caster's edge crosses the disc's rim before its centre. Measured before and after in
  the same session: the projection 14.8 → 7.0 ms on Ultra, the frame's passes 81.3 → 69.8 ms, 11.6 → 13.6 frames a
  second; High's shadow pass 3.2 → 2.1 ms. The title's picture on Ultra looks the same before and after (the houses'
  shadows and their soft edges); a penumbra wasn't looked at up close.
- **Gap 29, closed in part** (2026-12-23). ADR 0824 was accepted and its tier target built. With dynamic resolution
  holding each tier's own budget, High and Ultra go to the floor (960×540) on this GPU and gain 6 and 9 frames a
  second, without reaching 60 or 30. Timed again at the floor, Ultra's passes take 38 ms: the parts that don't
  follow the resolution are what is left. The fog's grid (gap 34, 4.9 ms), the world probes' trace (4.2 ms), the
  geometry pass (4.7 ms at 540p against 6.1 at 1080p: bound by its vertices and draws, not its pixels) and the
  canvas's own passes (0.9 ms) are 15 ms of it.
- **Gap 30.** The long frames gap 20's panel shows on High and Ultra aren't a system's work: they come at an even
  beat (High: about every 13th frame) and vanish on Low, where the GPU keeps up. The page isn't held to the GPU's
  pace, so frames queue until the browser blocks one. Holding a frame until the one before last is done on the GPU
  (`queue.onSubmittedWorkDone`) would trade the stall for even frames at the GPU's rate; the average wouldn't rise.
- **Gap 31.** High and Ultra move local lights' shading to compute; Medium and Low shade everything in the colour
  pass, which then costs more than on Ultra. The colour pass already shares the geometry pass's depth (ADR 0743), so
  it isn't shading hidden surfaces.
- **Gaps 32 and 33** are small in milliseconds (about 1.5 on Ultra) and in code; 33 is what would have found the rest
  without a script.

**Gap 34: built.** The fog's textures (the lit and history atlases, the integrated atlas, the GPU particles' cell
texture, the sphere tile list) stay sized for the grid of the largest size the camera draws at, as before: that is
the layout's grid, and a change of it still rebuilds the frame graph. Each frame the view takes a grid of the size
it draws at (`froxelViewGrid` in `render/volumetricGrid.ts`: a column per froxel of pixels, never more than the
textures hold), and everything is laid out for that grid from each texture's first texel, the way a grid of that
size always was:

- *The passes draw a part.* The cell, media, temporal and scan passes draw into the sub-rectangle the frame's grid
  covers (a viewport; `atlasRegion` and `cellsRegion` of `BabylonVolumetricView`); the compute integration
  dispatches the frame's columns. Nothing is cleared: texels outside the part are never read.
- *Readers divide by the allocated size.* A new uniform, `mycoVolAtlas`, holds the atlas's and the cell texture's
  allocated sizes; `mycoVolGrid` holds the frame's columns and rows. `mycoFroxelAtlasUv` places a tap in the
  frame's tile and divides by the atlas's size, so the apply pass and the transparent materials' lookup
  (`heightFog.ts`) read the same texels the passes wrote. One more vec4 in the materials' fog block.
- *The history is read where it was written.* The temporal pass reads last frame's atlas with last frame's grid
  (`mycoVolPrevGrid`), so a change of size keeps the history: the reprojected position is a screen position, and
  only the tile it lands in differs. Nothing restarts when dynamic resolution moves.
- *What takes the grid follows.* The virtual shadow maps' froxel marking and the many-lights froxel volume (which
  already kept a texture that only grows and read it by its allocated size) take the frame's grid; fog particles
  are binned into the frame's tiles.
- The frame graph sets a view's scale before it prepares the fog (`frameGraph.ts`), so the grid is this frame's.

Measured on the title, Ultra, a 1920×1080 canvas, dynamic resolution at its floor (960×540), in Edge on the Radeon
860M, by pass: media 3.67 → 1.05 ms, the temporal blend 1.25 → 0.35, the column integration 0.77 → 0.21, the cell
pass 0.19 → 0.07, the many-lights froxel volume 0.34 → 0.15: 6.2 → 1.8 ms together. The frame rate over 20 s:
22.5 → 25.7 frames a second (median 33.3 ms, 95th percentile 133.5 → 116.8, the share of time in frames over 90 ms
39 % → 25 %), still drawn at the floor and short of 30. High's didn't change (30.9 frames a second before and
after, median 33.3 ms, drawn at 960×540): its fog was under 1 ms of a 37 ms frame before (a 1070×600 atlas at its
720p). The title's picture on Ultra was compared by eye with the full grid's (dynamic resolution off, so 1080p and
240×135 columns and rows): the same haze over the sea and the headland, no tiles or bands. Fog in motion wasn't
watched while the scale changed.

**Gaps 35 to 38: found by counting triangles and timing the frame at the floor.** With gap 34 closed, Ultra's frame at
dynamic resolution's floor still takes 38.8 ms of GPU passes for a 33.3 ms budget. The passes were listed again by
kernel, and the triangles and draws of each render pass counted from outside the engine (the draw calls' index and
instance counts; an indirect draw's count isn't seen). Title, 1920×1080 canvas drawn at 960×540, Edge, the Radeon
860M:

| Pass | Time | Triangles in plain draws | Draws (indirect) |
|---|---|---|---|
| World probes' trace (`gi.probeTrace`) | 5.5 ms | | |
| Colour pass | 5.3 ms | 3.84 million | 248 (194) |
| Geometry pass | 4.7 ms | 3.35 million | 246 (194) |
| Shadow projection (`vsm project`) | 2.4 ms | | |
| Upscaler, five passes | 2.9 ms | | |
| Sea written back into the depth | 1.1 ms | 491 thousand | 1 |
| Fog's media | 1.05 ms | | |
| Cloud march | 1.0 ms | | |

- **Gap 35.** The largest plain draws of the colour pass are 977, 665, 491, 491 (the sea), 322 and 215 thousand
  triangles (an instanced draw counted with its instances; which meshes they are wasn't named). That is 7 triangles a
  pixel in one pass at the floor. Low's title draws 734 thousand in each pass. The geometry pass took 6.1 ms at 1080p
  and 4.7 at 540p, the colour pass 7.1 and 5.3: the time is in the vertices. The view's height in pixels is
  `engine.getRenderHeight() × camera.viewport.height` in `babylon/terrain/terrainDrawing.ts`, `babylon/water.ts` and
  `babylon/clusterDraws.ts` (`internalHeight`), and `cameraRig.ts` gives a canvas camera the whole canvas as its
  viewport, so the upscaler's and dynamic resolution's size never reaches it. Read in the code, not measured: High
  (720 lines) is refined for 1080 the same way.
- **Gap 36.** Related to gap 31, which is the colour pass's cost on the tiers that light in it. Here the tier lights
  in screen passes and still draws every triangle through its vertex and material stages twice.
- **Gap 37.** `worldSchedule.ts` says a rotation is the first step and that Lumen and DDGI rank probes. 4.9 ms on
  Cinematic at 1080p, 5.5 at Ultra's floor: the same work at any resolution, and over half of GI's time at the floor.
- **Gap 38.** `cloudTargetSize` halves `engine.getRenderWidth()` (`BabylonClouds.ts`), the canvas's.
- **The tour, for comparison** (Ultra, the same set-up, 15 frames sampled): 42.8 ms of passes. GI 11.5 (the probes'
  trace 6.1, reflections' trace 1.7), virtual shadow maps 8.6 (the composite pool's raster 4.2 and `vsm invalidate`
  1.0; the raster is 0.6 on the title), geometry 4.9, colour 3.8, fog and clouds 3.7. What the composite pool
  draws as the camera moves wasn't counted: its draws are indirect.

**The owner's run of gaps 17 to 19** (2026-12-22, the Radeon 860M): the frame rate on Low is as unstable as before
(13 frames a second on average, 5 at worst, started on Low or switched to it), and after a switch from Cinematic to
Low during the tour the interiors' materials compiled their probe copies as each came into view. Neither is
explained. Whether the wait ran, and what the pipeline list did, wasn't visible: the lines that say so are info lines.

**The owner's second run** (2026-12-22, with the info lines in the log): Cinematic's load took 34 s and a change to
Low 26.4 s, in which 388 shaders took 15.9 s to make (41 ms each) and 392 pipelines compiled. Low had been run in the
session before, so its shaders should have come from the kept code and its pipelines from the list: neither line
shows either. The log can't say which of two causes it is, so both are dealt with:

- *The stores may not be kept at all on that machine.* A store that couldn't be opened, read or written said so in a
  debug line, which no log shows. It is a warning now.
- *The budget was too small.* 64 MiB of text came from a guess of a few hundred variants a project. A tier of the
  tech demo makes 400 to 700 shaders at 55 to 100 kB, so two tiers pass it, and whichever was used last pushes the
  other's code out; the list's code store, which holds each shader module once more, is the same size. Raised to
  256 MiB each (a tenth of that on disk, and the most each holds in memory). A write that leaves entries out says so.
- A load and a quality change now end with one line: how long, the frames drawn, the shaders made and how many of
  them came from kept code, the pipelines compiled, and what the list did for the scene and tier (listed, made
  ahead, dropped, drawn with, or that nothing was listed). A list that made nothing and a list never read were the
  same silence before.
- The switch was made on the menu this time, and the tour then drew no probe copy late: gap 18's wait covers them
  there. The switch during the tour wasn't run again.
- One warning was left, a townsperson's skinned body drawn with "the same defines, new state". That wording was
  wrong: Babylon names a program by its shader and defines alone, so it means a program with the same name was made
  a second time. The report now says what differs (shader, attributes, textures), or that the program was made again.

**The owner's third run** (2026-12-22, the second session with 256 MiB stores):

- *The slow frames are in the renderer's sync.* On the menu on Low the slowest step of 5 s was 147 ms: sync 111,
  prepare 1, passes 29, submit 0, no shader or pipeline made, 1,447 draws; the longest wait outside a step was 20 ms.
  A usual frame's passes take the same 29 ms, so about one frame in five spends some 110 ms mirroring the World, and
  nothing in the GPU's work differs. Which part of the sync isn't known. The sync now times each render feature and
  each of the renderer's own steps (`partTimes.ts`), and a sync of 8 ms or more names its three longest
  (`Graphics.frameStats.syncParts`). A pause of the page's garbage collector would land there too (the JS heap is
  1.3 GB), so Stats also counts the steps of 100 ms or more and the full collections of the last 5 s (`gcWatch.ts`:
  an estimate from finalizers of objects old enough that only a full collection clears them).
- *The kept shader code works.* 367 of the 388 shaders of a change to Low came from kept code, and 183 of 278 in
  Cinematic's load. The time the line gives beside them (12.7 s for the change) is all the time spent asking for
  effects, the ones Babylon already had included: every material asks again each frame it isn't ready. It isn't a
  cost per shader, and at most 12.7 of the change's 32 s.
- *The list works, and doesn't shorten a wait.* 426 of 426 listed pipelines were made ahead and 392 drawn with, and
  the change to Low took 32.3 s against 26.4 s before the list. The waits follow the number of pipelines, at some 60
  to 80 ms each whoever asks for them and whenever: Cinematic's load made 297 in 36 s (some 12 s of that before its
  second frame), Low's 392 in 24 s, the change 426 in 32 s. The GPU process compiles them one after another, and a
  second session compiles them all again, so nothing below the page keeps them either. The list decides when a
  pipeline is asked for, not how long it takes: it stays, for the count it gives a loading screen and for pipelines a
  warm-up can't find, and the time has to come out of the compiles themselves.
- *What keeps compiled pipelines below the page* (Chromium and Dawn sources, read 2026-12-22; Edge's WebView2 is
  taken to match). Dawn keeps a blob cache on disk (`DawnWebGPUCache` in the WebView's profile folder), on by default
  on Windows: each shader module's parse result, each stage's compiled bytecode and each D3D12 pipeline's cached blob,
  keyed by Dawn's version, the adapter and the page's origin. Its limit is 6 MiB, on disk and in the GPU process's
  memory, from the same default as the GL program cache. A tier of the tech demo makes some 400 pipelines from
  shaders of 55 to 100 kB, which can't fit, so a second session compiles what the first did. The switch
  `--gpu-disk-cache-size-kb` raises the disk limit; whether it reaches the GPU process's own limit wasn't found in
  the source and isn't tested. Asynchronous pipeline compiles run on worker threads; making a shader module (parse,
  validate, reflect) runs on the GPU process's one command thread, which fits pipelines finishing one after another.
  Not changed here: the switch is a WebView2 argument Microsoft doesn't support for production, every window of an
  app must pass the same arguments, and the owner can try it with an environment variable before it is built in.
- *The townsperson's program* is its shadow map's: it was drawn once with Babylon's `shadowMap` shader and later with
  ours (`mycoShadowMap`, `lodFadeShadows.ts`), so some shadow generator draws casters before or without the fade's
  variant, and each caster's shadow program can be made twice.

## Consequences

**Positive**
- A quality tier chosen in play is one wait on a still picture, then play at the tier's own frame rate.
- On a tier with dynamic GI or many lights, the load warms the variants the scene draws, and the passes' first output
  compiles nothing.
- A cut between cameras rebuilds nothing unless their anti-aliasing mode differs, every temporal pass knows it is a
  cut, and a rebuild that does happen keeps the picture.
- A lit material's shader costs a fraction of the page-thread time it did, and a later run converts none it has seen.
- Models load without building fields, LOD levels or cluster meshes a second time, in every kind of project; a game
  has its GI colours from the first frame.

**Negative / costs**
- **Gap 17's second build was not run on a GPU.** Drawing off the canvas, the copy of each shown frame and the pass
  that draws the picture back are WebGPU calls written against Babylon's source and the specification, not run: a
  wrong assumption shows as validation errors, or a blank or wrong view during the wait. The wait is as long as the
  tier's shaders take on the machine, with nothing on screen saying so.
- Gap 23: a point or spot light's map with a wind-moved or fading batch instance in reach draws that face every
  frame.
- Gap 24: the terrain's lift is in two places, its material's vertex stage and the raster's heightfield program
  (ADR 0823). A camera that moves dirties terrain pages as patches change level of detail, and sculpting makes every
  patch a mover until it settles.
- Gap 25: a moving eye that changes the terrain's patches now has point and spot lights' kept faces with the
  terrain in reach drawn again (13 more draws a frame on Low's tour). A cut-out shader's view values differ from
  other shaders', so each pass has one more first draw bound in full for them.
- Gap 28: a pixel whose three rim rays (two of four) agree is taken as wholly lit or wholly shadowed, so a caster
  narrower than the light's disc at that pixel, one that blocks only rays nearer the disc's centre, can go unseen in
  a frame; the noise turns the rays each frame and the upscaler's accumulation averages it. The "Shadow rays" debug
  view's value is the share of the rays shot (3 of 8 where the probes settled the pixel), no longer 1 wherever any ran.
- Gap 27: a material plugin's contract has two more optional members (`owns`, `keptDraw`), and a plugin whose draw
  sets engine state must state it there as well as in its hard bind, or a kept draw goes without it. Hair,
  impostor and graph shaders each have view values of their own, so each kind adds a first draw to every pass it
  is in. The four `uMyco…` names are view values in every WGSL shader that declares them, the sprite, particle and
  full-screen graph materials included; those aren't lit materials and write them each draw as before.
- Gap 20: `Graphics.frameStats` has six more fields, a public addition.
- **Gap 22 was measured in the editor's dev build**, in the desktop app's browser pane, not in the installed editor
  or an exported game, and for typed arrays only: objects and strings weren't counted. The arrays a host is handed
  are now written again by the next sync, so a host must not keep one to read later; the Babylon hosts copy (dynamic
  meshes, decal batches) or are handed it again when it changes (quad batches), and a new host has to do the same.
  A line's ribbon is rebuilt when one float of its input changes, as before; the comparison is of the floats stored.
- **Gaps 18 and 19 were not run on a GPU.** The list's device calls are tested on a stand-in. What a run on a GPU has
  to show: that Babylon's descriptions read the same from run to run (the wait's log line says how many listed
  pipelines were then drawn with; far fewer than were made means they don't), and no validation error from a pipeline
  made ahead.
- Gap 19: the kept pipeline code is a second copy of each shader's final code (the tech demo: some 25 MiB in memory,
  a tenth of that stored), and a run that made a new pipeline writes the record again.
- Gap 19: a list made in the editor's storage stays on that machine. A player's first run of an exported game finds
  its pipelines by drawing, as before.
- Gap 17: a game with more than one tier pays one copy of its canvas a frame for a picture it needs only when the
  tier changes.
- Gap 17: whether Low after a switch costs what Low from the start does isn't known. The owner's readings after a
  switch show 38 ms of GPU time against 20 ms from the start, on different views; the wait ending early left that
  unanswerable.
- **Gaps 5, 8 and 10 to 16 were built without a GPU, an editor, an export or a game to run them in.** The owner's
  run of the Windows editor on 2026-12-22 (WebView2, Radeon 860M, the tech demo's tour): no renderer warnings, the
  flash at a cut is gone, and the render-bundle validation error on a live tier switch didn't appear. Nothing else
  was looked at one by one. The riskiest parts are
  the switched-off passes (gaps 10, 13): Babylon checks at build that a task's disabled pass has the same target (read,
  not run: a headless engine can't allocate a graph's textures), the copies are assumed exact, idle targets are assumed
  harmless under Babylon's texture reuse, and drawing the opaque and transparent passes apart is assumed to give the
  same image as drawing them together. Next is the canvas left untouched during a rebuild (gap 13), which rests on what
  WebGPU and WebGL2 show for a canvas no one drew to.
- A canvas camera pays for every effect another camera of its World has on (targets, attachments, full-screen copies).
- Until a pass's first output, its camera's surfaces have no indirect light, or no local lights, from it. Behind a
  loading screen that is covered; in editor play mode after the load's deadline it shows for the frames the pass needs.
- A load on a tier with these passes waits for their kernels.
- Memory: up to 64 stages' injected text and stripped sources; the kept shader code's text for the session (some
  25 MiB for the tech demo).

## Open questions

- Gap 17: nothing moves on screen during the wait, and it is as long as a load where Unreal's is a second or two.
  Whether the engine draws progress over the kept picture, or tells the game so its UI can, is the owner's call. The
  tech demo's settings menu shows no notice yet.
- Gap 17: other settings that change passes outside the tier's key (a project's upscaling mode) still compile in
  play.
- Where the long frames on Low spend their time: the slowest step's parts, read on the owner's machine, say which
  of sync, prepare, passes or submit it is, and whether the frame made shaders or pipelines or drew more than others.
- Whether the kept shader code and the pipeline list are kept at all on the owner's machine (the files
  `shader-code.bin`, `pipeline-code.bin` and `pipeline-groups.bin` under the editor's `cache` folder), and what a
  load's last line says they gave it.
- The stores hold their whole text in memory, up to 256 MiB each, and the list's code is a second copy of what the
  shader code store holds in another form.
- Which part of the renderer's sync takes 110 ms in one frame of five on the installed editor. In the dev build the
  long frames are a world canvas's `createImageBitmap` (gap 21) and not the garbage collector's (gap 22's profile).
- Gap 28: what remains of the projection (7.0 ms on Ultra) isn't split further: the pixels in penumbrae, the local
  lights' rays, or the page-table lookup each step makes. A surface that faces away from the light still traces,
  though a lit material shades it dark whatever the answer (not skipped: foliage and other two-sided materials light
  their far side). Unreal's page for virtual shadow maps couldn't be read (it returned no text), so the console
  variable's meaning is from the engine's source as remembered, not quoted.
- Gap 29: Low and Medium have no upscaler, so no resolution holds their targets; Medium runs at half of its 60.
  Whether Medium should upscale (`taa`) is a question of its look as much as its cost. Cinematic has no target and
  draws every pixel. The dynamic-resolution runs lasted 20 s each on the title; the scale wasn't watched over a tour.
- Gap 34: the scan path (WebGL2, no compute) draws its passes into the same part but wasn't run. The history
  read across two grids is covered by a test of the shader run as JavaScript, not looked at on screen while the
  scale moves. The grid changes whenever the frame's size crosses a froxel's width; whether that shows as a
  flicker in thick fog isn't known. Unreal's resource and view grids are from the engine's source as
  remembered, not quoted.
- Gap 35: which meshes the largest draws are, and how many triangles the indirect draws (the clusters, the
  virtual shadow maps' raster) add, aren't known. Whether the clusters' threshold already allows for the internal
  size some other way wasn't checked beyond where the height comes from. Measuring in the frame's pixels makes the
  level change as dynamic resolution moves; the levels' fades would have to hide it.
- Gap 36: how much of the colour pass on High and Ultra is the material and how much the lighting sum isn't
  measured. Shading from the geometry pass's targets is deferred shading: every material's extra lobes (hair,
  skin, clear coat, cloth) would need a place in them. A design of its own.
- Gap 37: how many of the probes traced a frame a screen probe then reads isn't counted.
- Gaps 35 to 38: what Unreal does is from its documentation and source as remembered, not quoted.
- The tour's virtual shadow raster (4.2 ms a frame against 0.6 on the title) is unexplained.
- Gap 30: whether WebView2 and Chromium block the page the same way, and what a held frame does to input latency.
- Gap 31: the colour pass's cost by part (lights, shadow lookups, image-based light, fog, the material's own code),
  and why it isn't in step with the pixel count (5.4 ms at 720p, 7.1 ms at 1080p on tiers with the same lighting).
- Gap 32: which draws need the canvas's own multisampling (the editor's gizmos and the game's UI layers draw after the
  graph), before it can be turned off.
- Gaps 28 to 33 were measured on the title only, in Edge on the dev build, on one integrated GPU. Cinematic wasn't
  timed by pass; the tour, where other systems wake, wasn't either. The timer script and its results are in the
  shared notes folder, not in the repo.
- Gap 27: the first draw of each view is bound in full by Babylon to write the view's values: 23 draws a frame on
  Cinematic's title, more with each kind of shader that reads a view value of its own (cut-out, hair, impostor,
  graph). One layout of view values that every lit shader declares, written once a pass by the renderer and not by a
  draw, as Unreal's view uniform buffer is, would leave none; it needs every such value declared by one plugin every
  lit material has, and the lights', shadows' and fog's values written without a mesh.
- Gap 27: water's draws (2) are still bound every frame, and particles' (about 28: shader materials, which the
  replay doesn't know). A skinned or morphed mesh is never kept, whatever its material (`stampDraw`): the title's
  characters stand still; a walking character's hair and skin are bound every frame as before. The plugins of 2D
  and baking materials (`kernel`, `layeredQuads`, `lights2D`, `softParticles`, the impostor baker) state no values
  and weren't looked at. Not looked at by eye side by side with the build before; not run on WebGL's GLSL.
- Gap 26: the cull still visits every instance for every clipmap that merges a brick, with no spatial index, and
  the step before it walks every cell a moving instance covers (0.7 ms a frame on the tour); neither is on the GPU as
  Unreal's is. The 64 draws a frame Babylon still draws cost more than the 515 played back (gap 25's list).
- Gap 25: what was still bound in full every frame on Cinematic's title: particles' shader materials (about 28
  draws, new values each frame; the replay knows PBR materials only), the hair, skin, water, impostor and graph
  plugins, which didn't state their values (19: gap 27 closes all but water's 2), and each view's first draw of a
  pass (16).
- Gap 25: not tallied on Low after the fix; the MSAA edge (alpha to coverage, a per-pass value of the view now) isn't
  run in a browser, as no default tier has MSAA; a replayed draw's own cost (2.6 ms for 420 draws on Cinematic's
  title, most of it reading stamps) isn't looked into.
- Gap 24: a still caster with its own shadow-depth shader that isn't terrain (a graph's still vertex offset, a
  cut-out graph) is still drawn every frame as a page draw. A list from the GPU of the pages it made, read a frame
  late, would let those be merged into the static pool once.
- Gap 24: not run in a browser with a terrain that is sculpted or moved while it casts, nor across a render-origin
  rebase (unit tests of the feed cover each). What a moving camera costs in terrain pages drawn again isn't measured:
  the raster's draws are indirect and the counters don't see them.
- Gap 23: the terrain's meshes in a point or spot light's map and in a cascade are still one box around the terrain
  (nine draws a map that draws; the turning `Beam` lights draw them every frame).
- Gap 23: not seen by eye in a local light's shadow, and not run on a tier whose cluster casters are drawn into
  local maps with batches beside them (unit tests with a stand-in for the clusters).
- Gap 23: the 20 ms of a Cinematic frame outside its render passes (sync 8.4 and systems 5.4 in the profile; 49
  compute passes and 645 `writeBuffer` calls a frame aren't timed).
- `vsm/locals.test.ts` "allocates nothing in a steady frame, nor when a light moves" fails on master as on this
  branch (`pageMath.ts` `localClip` from `locals.ts` `add`, about 7 KB): not looked into.
- What makes the other 245 typed arrays a frame on the title, by the same counter (a frame each):
  `render/babylon/clusteredLightCulling.ts` `_updateLightData` 73; `input/actionPhases.ts` `newAccum` 19;
  `render/babylon/liveDraws.ts` `LiveDraw.apply` 19; the particles feature's `worldMatrix` 15;
  `render/particles/gpu/webgpuRun.ts` 12 and `render/gpuKernels/webgpu.ts` 11; `ui/coreResults.ts` `publish` 10;
  `render/visibility/membership.ts` 8 and `casterCulling.ts` 6; `core/worldData.ts` `rowBuffer` and `World.ts`
  queries 7 each; `particles/gpu/kernelEffect.ts` 6 and `sort.ts` 4; `animation/runtime/core/AnimationCore.ts` 4;
  `tilemaps/runtime/tilemapRenderer.ts` 4; navigation's wasm glue 4 (frozen); and, while the demo's regatta server
  and client Worlds talk, `net/bits.ts` 14, `net/frames.ts` 10 and the loopback transport 4. None is in gap 22's
  systems; each wants its own look.
- Gap 22, left allocating in the 2D hosts, read in the source and not measured: a quad batch builds a material
  request object at every `setMaterial` and `setMask` (`quadBatches.ts` `request`, asked again each sync so an edited
  material takes effect); `textureSize` returns a new pair a call; a quad batch's position update has Babylon work
  out its extents with new vectors. `drawn()` (the editor's picking and outlines) makes an object per ribbon and per
  decal a call.
- Whether a larger Dawn blob cache (`--gpu-disk-cache-size-kb`, tried through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`)
  makes a second session's waits short, and if so, building it into the editor's and an exported game's windows.
- Whether the list's own shader modules (made from kept code for the pipelines it makes ahead) are parsed a second
  time when the renderer makes the same modules: the change to Low took longer with the list than before it.
- Which shadow generator draws casters with Babylon's `shadowMap` where the others use `mycoShadowMap`.
- Why a tier change during the tour leaves the interiors' probe copies unwarmed (`…:probe` variants compiled at the
  harbour master's, the tavern, the shop and the gallery), where a run started on Low warms them.
- Gap 19: shipping a list with an exported game (Unreal's bundled cache): recorded in the editor's play mode, saved
  with the project, read by the player when the machine has none. Descriptions differ between machines only where
  formats or features do; a pipeline that doesn't match is made and never used.
- Gap 19: compute pipelines (GI, many lights, volumetrics) aren't listed.
- Gap 19: the Stats panel shows programs, not pipelines made or waiting; the owner asked what is still compiling
  after a tier change and the panel can't say.
- What gaps 13 to 15 leave open (their own paragraphs), in the order the owner's measures suggest.
- Whether the browser editor computes the same mesh-field keys as the headless tool (the export already relies on it):
  opening the tech demo as a folder project and seeing no `.sdf` change answers it.
- The night city's `.sdf` files: its size tripwire and its `LICENSES.md` generator first.

## References

- Gap 5: `src/engine/render/babylon/giMaterial.ts` (`setGiPlanned`, `giOutputsPending`), `manyLightsMaterial.ts`
  (`setManyLightsPlanned`, `manyLightsOutputsPending`), `frameGraph.ts` (`planLighting`), `giTask.ts`,
  `manyLightsTask.ts`, `BabylonRenderer.ts` (`lightingReadiness`). Tests: `tests/giMaterial.test.ts`,
  `tests/manyLightsMaterial.test.ts`, `tests/babylonLighting.test.ts`.
- Gap 6: `patches/@babylonjs+core+9.32.0.patch` (`materialPluginManager.pure.js`, `webgpuShaderProcessorsWGSL.pure.js`).
  Test: `tests/pluginInjectionCache.test.ts`.
- Gaps 8 and 10: `src/engine/render/postEffects.ts` (`PlannedPasses`), `passPlan.ts` (`planned`),
  `babylon/cameraRig.ts`, `cameraView.ts` (`planned`, `cut`), `postChain.ts`, `autoExposure.ts`, `bloomPass.ts`,
  `screenSpaceLensFlare.ts`, `screenSpacePasses.ts`, `gi/viewPass.ts`. Tests: `tests/cameraRig.test.ts`,
  `tests/framePasses.test.ts`, `tests/passPlan.test.ts`, `tests/postEffects.test.ts`, `render/gi/create.test.ts`.
- Gap 9: `src/editor/lodDiskCache.ts`, `src/editor/importCacheStore.ts`, `src/editor/main.tsx`, `src/engine/models/parse.ts`,
  `tools/build-mesh-fields.mjs`, `samples/techdemo/models/*.sdf`. Tests: `src/editor/lodDiskCache.test.ts`, `src/editor/importCacheStore.test.ts`,
  `tests/modelDistanceFields.test.ts`, `tests/techdemoMeshFields.test.ts`.
- Gap 11: `src/editor/session.ts` (`loadProject`), `babylon/pipelineReadiness.ts` (`meshPasses`).
- Gap 12: `patches/@babylonjs+core+9.32.0.patch` (`effect.functions.js`), `src/engine/render/shaderCodeStore.ts`,
  `babylon/keptShaderCode.ts`, `babylon/shaderConversion.ts`, `boot/projectBoot.ts`, `src/editor/main.tsx`. Tests:
  `render/shaderCodeStore.test.ts`, `tests/keptShaderCode.test.ts`, `tests/shaderConversion.test.ts`.
- Gap 14: `src/engine/render/gi/bilateral.ts`, `viewPass.ts` (`newFrames`), `viewKernels.ts`, `viewLayout.ts`,
  `reflectionDenoise.ts`. Tests: `render/gi/bilateral.test.ts`, `create.test.ts`, `viewCutFrame.test.ts`.
- Gap 15: `src/engine/render/gi/textureMeans.ts`, `textureMeanFile.ts`, `babylon/giMaterialFeed.ts`,
  `src/editor/lodDiskCache.ts`, `src/export/textureMeans.ts`, `textureMeansNode.ts`, `buildWriter.ts`,
  `src/engine/models/bakedModel.ts`, `src/player/main.ts`. Tests: `render/gi/textureMeans.test.ts`,
  `babylon/giMaterialFeed.test.ts`, `src/export/textureMeansNode.test.ts`, `buildWriter.test.ts`, `export.test.ts`.
- Gaps 13 and 16: `src/engine/render/postEffects.ts` (`PlannedPasses`), `passPlan.ts`, `babylon/ambientOcclusionPass.ts`,
  `postChain.ts`, `screenSpacePasses.ts`, `postFeatures.ts`, `cameraRig.ts`, `volumetricFog.ts`, `lensFlarePass.ts`,
  `render/camera.ts` (`markCut`). Tests: `tests/postEffects.test.ts`, `passPlan.test.ts`, `framePasses.test.ts`,
  `postFeatures.test.ts`, `cameraRig.test.ts`, `volumetricFog.test.ts`.
- Gap 13 (the picture kept): `src/engine/render/imageHold.ts`, `babylon/BabylonRenderer.ts`. Test: `tests/imageHold.test.ts`.
- Gap 28: `src/engine/render/vsm/rules.ts` (`vsmRayProbes`, `vsmRayOrder`, `vsmRaysSettled`), `vsm/project.ts`
  (`vsmSmrt`, `vsmLocalSmrt`). Tests: `vsm/rules.test.ts`, `vsm/project.test.ts`.
- Gap 34: `src/engine/render/volumetricGrid.ts` (`froxelViewGrid`), `babylon/volumetricFog.ts` (`prepare`'s size,
  `grid`, `atlasRegion`, `cellsRegion`), `froxelLookup.ts` (`mycoVolAtlas`, `mycoFroxelAtlasUv`), `froxelPasses.ts`
  (`mycoVolPrevGrid`, the cell texture's reads), `heightFog.ts` (`VOLUMETRIC_VIEW_FLOATS`), `frameGraph.ts`. Tests:
  `tests/volumetricGrid.test.ts`, `tests/volumetricFog.test.ts`, `tests/heightFog.test.ts`.
- Gaps 35 to 38 (found, nothing built): `src/engine/render/babylon/terrain/terrainDrawing.ts`, `babylon/water.ts`,
  `babylon/clusterDraws.ts` and `babylon/cameraRig.ts` (the view's height in pixels); `babylon/geometryPasses.ts`
  (the geometry pass); `gi/worldSchedule.ts` and `gi/giRules.ts` (the probes' rotation and budget);
  `clouds/cloudFrame.ts` and `babylon/sky/BabylonClouds.ts` (the march's size).
- Gap 22: `src/engine/core/reusedFloats.ts`, `gradient.ts`, `src/plugins/lines/runtime/linesRenderer.ts`, `ribbon.ts`,
  `src/plugins/decals/runtime/decalRenderer.ts`, `src/engine/render/babylon/dynamicMeshes.ts`, `decals.ts`,
  `quadBatches.ts`, `samples/techdemo/scripts/behaviors/RopeLine.ts`. Tests: `core/reusedFloats.test.ts`,
  `plugins/lines/runtime/linesRenderer.test.ts`, `ribbon.test.ts`, `plugins/decals/runtime/decals.test.ts`,
  `tests/babylonDecalsAndRibbons.test.ts`, `tests/babylonQuadBatches.test.ts`. The measure on the owner's machine
  was taken by hand (the counter is described above, not kept in the repo).
