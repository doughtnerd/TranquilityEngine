# The core frame: the stages after (b), revised for ADR 0834

Written 2026-12-25 for [ADR 0834](../../decisions/0834-the-render-cores-frame-is-built-whole-behind-one-switch-and-cut-over-once-with-no-further-hand-over-stages.md).
It replaces, for the work after milestone SM3, the stage text of `architecture.md` §3.2 ("A staged frame, Babylon as
guest", its groups and hand-over rules), the stage rows (c) and (d) of `architecture.md` §11, and the task tables of
`api-and-models.md` §11.5 and §11.6.1 with their totals in §11.7.1. Everything else in those two files stands: the
data-layout rule, the ABI and its layouts, the shader contract, the picture rule, "no row slower" (ADR 0832 decision 3),
the class factors R 1.3, I 2.5, M 1.75 (ADR 0832 decision 2), the worker's gate (§10.7), and stage (e).

Every derived number here (days, weeks, factors, totals) is an **estimate** unless it quotes a measurement with its
source. Raw days are kept beside every calibrated figure so that other factors can be applied.

## 1. What changes from the hybrid design

ADR 0832 moved the frame into the core a region at a time (c1, c2, d1 to d4), so every game frame until d4 was drawn by
both renderers with one hand-over each way. ADR 0834 stops that at SM3's exit:

- **No hand-over stage is built.** A game frame is drawn wholly by Babylon or wholly by the core. Nothing of a seam, a
  group call, a `leave`/`done` mask, a split Babylon task or a Babylon cache fallback is built from here on.
- **One developer switch** (`Graphics.renderCore.frame`, §2) selects the core frame for a World when its renderer is
  made. A World on the core frame draws what the core can draw and warns once for each thing it cannot; it never asks
  Babylon to draw part of a frame.
- **Viewable early.** The first step (f1) ends with a picture on simple samples. Later steps add shadows, the other
  object kinds, the lighting inputs, the remaining materials and transparency, then anti-aliasing, upscaling, post and
  UI, in that order (ADR 0834 decision 3). The set of passes and object kinds is ADR 0832's; only the order changes.
- **Checked by captures, cut over once.** A reference harness (§4) compares the core frame with Babylon's frame at
  seeded views under the picture rule, and a piece's own target where it is not visible yet. "No row slower" and the
  picture rule are met on every row of the full table before the default changes, a row at a time (ADR 0834 decision 5).
  Until then each milestone times two rows as a tripwire (the plan's section 3, cut 1).
- **The worker no longer waits for Babylon** (ADR 0834 decision 7): it hosts the core frame from f1's frame graph on.
- **Device loss is the core's alone** (ADR 0834 decision 8).

**Glossary.**

- **Hybrid frame:** a game frame both renderers draw, with a hand-over pair between them (ADR 0832's c1 to d3). Not
  built any more; the three hybrid switches that make one stay as they are (§2).
- **Core frame:** a game frame the core draws alone, from the scene tables to the presented picture.
- **Scaffolding:** work that exists only because a frame is hybrid: hand-overs, Babylon's targets and caches kept in
  step with the core's, per-pass fallback to Babylon, a gate against Babylon at every stage. None of it survives
  Babylon's removal, so none of it is in the table below.
- **Cut-over:** the change of a row's default from Babylon's frame to the core frame (task F14).
- **Row:** one sample at one quality tier on the reference machine (LudumVitae, Radeon 8060S, Edge, the built player).
- **Step:** one of f1 to f7 below; each is a milestone's worth of work and ends with an exit check.
- **Own target:** a texture or buffer a pass writes that a later pass reads (depth, a shadow map, the occlusion term),
  compared directly when the final picture cannot show it yet.

## 2. The switch: `Graphics.renderCore.frame`

**What it is.** A fourth field of `RenderCoreSwitches` (`src/engine/render/core/flags.ts`, today `extraction`,
`casterFeed`, `cascades`), `false` by default, experimental and developer-only as ADR 0829 makes the others. It is not
saved, not part of a tier, and goes when the core is the only renderer. `renderCoreWanted()` (same file) becomes true
when it is on.

**When it is read.** Once, when a World's renderer is made: `createRenderSurface` (`src/engine/render/createRenderSurface.ts`,
which today always returns `new BabylonSurface(...)`) returns the core's surface for a World surface made while the
switch is on. Turned on later, it takes effect at the next World. Previews and thumbnails ignore it (they are the
editor's, stage (e)).

**Who makes the device.** The core's surface makes a `DeviceOwner` (`src/engine/render/core/gpu/DeviceOwner.ts`) with
the request it already makes (every adapter feature, the adapter's limits; contract CR-E6), attaches the core with
`attachCore`, and has no guest: Babylon is not started for that World. `Graphics.deviceState` follows the owner through
`followDeviceOwner` (`src/engine/render/deviceState.ts`), as it does for the cascades switch today.

**A World that holds something the core frame cannot draw yet** draws without it. The core's host keeps one table of
"what the core frame cannot draw yet" (a feature, an object kind, a material surface, a pass the tier asks for), each
entry naming the task that adds it; the first time a World holds one, the engine writes one console warning naming it
and the task (for example: *"the core frame does not draw terrain yet (task D17a); drawn without it"*). The table
shrinks as tasks land and is empty at f6's exit; F13 checks that. There is no fallback to Babylon inside a frame and
none per object kind (ADR 0834, "Alternatives considered").

**WebGPU only.** A World made with the switch on where WebGPU does not start gets Babylon's surface, as today, with one
warning: the switch chooses at creation, never inside a frame. What a player without WebGPU gets after the cut-over is
the owner's (§8; architecture §11 keeps the WebGL2 player until item 9's record).

**The three hybrid switches** (`extraction`, `casterFeed`, `cascades`) stay as they are, with no more work (ADR 0834
decision 6). They affect Babylon's frame only. In a World on the core frame they are ignored: the core frame always
builds its own lists, casters and cascades. Their code (`render/babylon/coreFeeds.ts`, `coreBatchFeed.ts`,
`coreCasterFeed.ts`, `coreCascades.ts`, `coreDepthGroup.ts`, `render-wasm/src/seam.rs`, `exports/group.rs`) is removed
by F15, when Babylon leaves the game build.

**The code path a World takes with the switch on.**

| Reused as built | Must not be on the path |
|---|---|
| `render/core/CoreHost.ts`, `CoreMemory.ts`, `Handles.ts`, `rings.ts`, `Results.ts`, `FrameStatsWriter.ts` | anything under `src/engine/render/babylon/`: `BabylonSurface.ts`, `BabylonRenderer.ts`, `createEngine.ts`, `featureHost.ts`, `hostBuiltins.ts`, `meshes.ts`, `meshBatches.ts`, `frameGraph.ts` |
| the writers: `DrawableWriter.ts`, `MeshWriter.ts`, `LightWriter.ts`, `LodWriter.ts`, `Transforms.ts` (`writeWorld`, doubles), `Occluders.ts`, `Palettes.ts`, `ViewRequests.ts`, `Queries.ts` | the Babylon-side row writers `coreMeshRows.ts` and `coreViewRows.ts` (they read Babylon meshes, materials and `TargetCamera`s; F3 writes the same rows from the World) |
| `assetsMeshes.ts`, `assetsTextures.ts`, `assets.ts` (`Assets.memory()`) | `casterGeometry.ts` (it computes normals with Babylon's `VertexData.ComputeNormals`; F3 ports that rule) |
| `gpu/DeviceOwner.ts`, `gpu/webgpu.ts`, `deviceState.ts` | the seam and group exports (`execute_seam`, `execute_group`, the masks block) and `ImportSlots.ts` for any target the core frame makes itself |
| the plugin interface `src/engine/render/feature/` (stage (a): every plugin draws through it), served by a new core `RenderHost` (F2) | Babylon's TypeScript visibility passes (`render/visibility/`'s per-frame stages for drawables the core lists) |
| `scene/modelRows.ts` (rows a model takes), the Rust crates `render-core`, `render-plan`, `render-shader`, `render-wgpu` | |

A guard test in F2 fails if a module on the core frame's path imports `@babylonjs` or `render/babylon`, as
`src/engine/tests/babylonImports.test.ts` does for other folders. Whether a page with only core-frame Worlds still
loads Babylon is unclear: the audio plugin uses Babylon's audio until task E6 (`plan` §12, G1).

## 3. The core frame, step by step

The steps follow the dependencies: every later pass reads the frame graph and the geometry outputs (f1); the lighting
inputs read every object kind's depth and shadows (so object kinds, f3, come before lighting inputs, f4, as ADR 0832's
d2 came before d3 for the same reason); the remaining materials' lighting halves read the lighting inputs (f5 after f4);
anti-aliasing and post read the finished colour (f6). Task IDs are §5's.

### f1: the first viewable frame

- **Built:** the switch and the core's surface and render host (F1, F2); the World's mesh, camera and light rows written
  from the World, every World listed whether or not it has an LOD group (F3, F4; gap G7); frame graph v0 (C6); layout
  revision 8 (C16); the surface template's geometry outputs (C15); the geometry pass (C7b), the first caller of the
  pipeline manager (`render-core/src/pipeline/`, C4a) and of the GPU context's pools and bind-group cache
  (`render-core/src/gpu/`, C3); a basic opaque PBR colour pass, the sun and the environment's ambient term (F5); tone
  map and the finish's encode (D11a′); present for every camera (D23); frame stats from the core (C9); the warm-up API
  (C4b); the reference harness with its native captures (F6, C10); a TypeScript test path to the null device (F10, gap
  G8); the isolation check (C26); a review of the Rust side before the frame builds on it (C24).
- **A developer sees:** with the switch on, the 3D playground (no LOD group) and Night City draw lit, opaque, unshadowed
  geometry with tone mapping; a warning names each thing not drawn yet (shadows, terrain, skinned meshes, sky, fog,
  post...). With the switch off nothing changes and the core's module is never fetched
  (`tests/e2e/render-core-device.spec.ts:114` still passes).
- **Exit check:** the geometry outputs (depth, normals, albedo, reflectivity, velocity) equal Babylon's for the same
  views under §10.2 (i) (depth within one step, `depthCompare.mjs`; 8-bit targets within one level) on the playground
  and Night City's four views; ADR 0743's own check on the core's two passes (its colour pass over a magenta clear shows
  no clear-colour pixel where the geometry pass laid depth); the whole picture captured and recorded beside Babylon's,
  not gated (shadows and the environment's specular are not drawn yet); `Graphics.frameStats` filled with the same keys
  as Babylon's frame (`passMs`, `gpuMs`, `drawCalls`, `triangles`).

**The targets f1's passes share, frozen (seam T17, 2026-12-25; `render-core/src/graph/names.rs`).** Each is the
surface's size and single-sampled in f1. A pass that owns a name creates it in this format; a reader builds its
pipelines against it. The formats are the ones Babylon's frame makes, so a capture compares target for target.

| Name | Format | Written by | Read by |
|---|---|---|---|
| `depth` | `depth32float` | geometry (C7b) | colour (less-or-equal) |
| `gbuffer.view_depth` | `r32float` (`r16float` where 32-bit float cannot be filtered) | geometry | later passes |
| `gbuffer.normal` | `rgba16float` (view-space; alpha the geometry flags) | geometry | later passes |
| `gbuffer.velocity` | `rg16float` (`rgba16float` with the reactive mask, CM6) | geometry | later passes |
| `gbuffer.blur_velocity` | `rgba16float` | geometry (D11b′) | motion blur |
| `gbuffer.reflectivity` | `rgba8unorm` | geometry | later passes |
| `gbuffer.albedo` | `rgba8unorm` | geometry | later passes |
| `scene_colour` | `rgba16float` (linear HDR) | colour (F5; until then a stub clears it to opaque black) | tone map |
| `finish` | `rgba8unorm` (tone-mapped, sRGB-encoded) | tone map (D11a′) | present (D23) |

The graph's declaration API is frozen with them (`graph/mod.rs`): task D1 adds builder calls and variants, and a
pass's existing calls do not change.

### f2: shadow maps

- **Built:** cascade and local-light matrices in the core (F8: today Babylon's `CascadedShadowGenerator` makes them and
  the feed writes them; `render-plan/src/views.rs:46` writes `cascade_count` 0, "the cascades' feed's"); the cascade
  pass in the core frame with its cache (C17); local spot maps and point faces with their face cache (C7a); shadow
  filtering in the colour pass (D7′); the frame graph complete, its pass kinds, resource pool and history textures (D1);
  device loss and recovery in the core frame (F7); the two-World timing station (F9); the first two timed rows (F11).
- **What of the core's cascade pass carries over:** the caster lists per cascade (`render-core/src/casters/cascades.rs`),
  local lights' caster lists and per-face compaction (`casters/local.rs`, task C18), the depth and cutout caster shader
  (`native/render/shaders/caster.wgsl`, `passes/shader.rs`), its pipelines and their variant keys, the mesh upload
  (`passes/geometry.rs`, `mesh_alloc` and `mesh_commit`), the cutout's alpha texture and the per-draw instance packing
  in `passes/cascades.rs`. **What does not:** the seam and group protocol (`render-wasm/src/seam.rs`,
  `exports/group.rs`, the masks block), importing Babylon's cascade texture (the core frame makes its own array target
  through the frame graph), the matrices from Babylon's generator (F8), the per-frame "ready or nothing" hand-back to
  Babylon (a pipeline not ready in the core frame skips its draws and counts them, as §10.7 says of the worker), and
  the pass's private pipelines and buffers (moved onto the pipeline manager and the GPU context by C17).
- **A developer sees:** shadows from the sun and from shadowed spot and point lights.
- **Exit check:** each cascade layer and each local face equals Babylon's on the same seeded frame within one depth step
  (`depthCompare.mjs`), including frames that redraw a cached layer and frames that restore it; the playground's whole
  picture under the picture rule where nothing else it uses is missing (recorded otherwise); a lost device
  (`GPUDevice.destroy()`, as the device spec provokes it) recovers behind the loading screen.

### f3: the remaining object kinds

- **Built:** the composer, slots, variants and pipeline cache (D2) with the plugin shader text's vertex and surface
  halves (D5a), the shader graph (D6) and user shaders (D22); the material library and resolution (D21′); the template's
  vertex stages and cutout for every kind (D3′); the `PassSpec` runner (D8a); clusters (D8b′), crowds (D8c′), skinning,
  morphs and impostors (D14, first caller of the palette arena `Palettes.ts` and `render-core/src/skin/`), terrain
  (D17a), static blocks, per-object meshes, HLOD and auto-instanced meshes (D24), hair, eye, skin and glass geometry
  outputs (D18′); the list-building profile (F12).
- **A developer sees:** every object kind of Night City and the tech demo drawn into depth, shadows and the G-buffer,
  lit by F5's basic pass; no "cannot draw yet" warning for an object kind.
- **Exit check:** each kind's depth and G-buffer targets and its contribution to each shadow map equal Babylon's on a
  seeded scene that holds it, kind by kind; F12's profile written, with the core's lists alone in the frame.

### f4: the lighting inputs, with the environment, the sky and fog

- **Built:** the light grid (D9′); GI, many lights and the distance field as declared passes (D8c″); ambient occlusion
  and contact shadows (D11c); froxels and volumetric inputs (D12a); DBuffer decals (D15a); virtual shadow maps' page
  selection and raster (D8b″, D8b‴); the lighting rig, cookies, area lights and environment (D9″); probes, planar
  reflections, IBL and the environment decode (D13); fog, clouds and sky (D12b). D9″, D13 and D12b were ADR 0832's d4;
  they are moved here because every lit material reads them and the picture rule cannot pass on a lit sample without
  the environment and the sky.
- **A developer sees:** Night City and the tech demo lit as they are today, with opaque materials of the basic kinds.
- **Exit check:** each input's own target against Babylon's (the cluster lists against B9's oracle; the virtual shadow
  maps' page table and mask; the occlusion term; the froxel volume; the GI and distance-field volumes; the prefiltered
  environment); samples whose every feature is drawn pass the picture rule at their seeded views.

### f5: the remaining materials and transparency

- **Built:** PBR layers (D4); the plugin shader text's lighting halves (D5b); hair, eye, skin and glass lighting (D18″);
  particles on the CPU path, ribbons and lines (D15b); sprites, tilemaps, 2D lights and quads (D16); water (D17b); GPU
  particles (D8c‴); SSR (D11d); warm-up, readiness and tier change at 400 to 700 shaders (D19). D16 is here, not in f3,
  because sprites and tilemaps draw in the blended queues this step brings.
- **A developer sees:** every material and the transparent queues; the 2D samples (flappy, platformer) drawn.
- **Exit check:** one capture per material type and tier (§10.2 (iii), about 56) under the picture rule; the tier-change
  gap at most 250 ms at 400 shaders.

### f6: anti-aliasing, upscaling, post and game UI

- **Built:** TAA and the upscaler (D10′); the rest of post chain A (D11a″); depth of field and motion blur (D11b′); the
  UI layer without `@babylonjs/gui` (E1); panic restart, diagnostics and shader error mapping (D20).
- **A developer sees:** the whole frame. The "cannot draw yet" table is empty.
- **Exit check:** the picture rule on every sample's seeded views at every tier; two timed rows (F11).

### f7: the cut-over

- **Built:** the full table of rows (F13); the default changed a row at a time (F14); Babylon out of the game build and
  the hybrid code removed (F15), once every row has passed.
- **Exit check:** F13's acceptance on every row; an exported game's build holds no `@babylonjs` module (the WebGL2 player
  aside, if the owner keeps it).

### The worker (w), from f1

ADR 0834 decision 7: the core frame has no Babylon on its device, so the worker can host it as soon as the frame graph
and present exist.

| Task | Earliest start | Tested on |
|---|---|---|
| W1 the core in a worker, `OffscreenCanvas`, present | after C6, D23 and F2 (inside f1) | the core frame of the 3D playground in an exported build |
| W4′ pacing, W5′ restart and device loss in the worker, W8′ export and loader, W9′ input and resize | after W1 | the same, then each step's frame |
| W2 the page side wired: the writers into the page-side store, packets each frame (first caller of `render-page`, `native/render/crates/render-page`) | after F3 and W1 (f2) | the core frame of a game |
| W3 host textures and the UI canvas as `ImageBitmap` | after E1 (f6) | the game UI |
| W6′ the test matrix, W7′ the gate on Night City | after f6 (Night City whole) | the exported game, beside F13 |
| W10 the job that runs the worker build on the core frame at each milestone | after W1 | every milestone from f2 |

The pacing gate is met on the real frame (Night City at a tier whose GPU time exceeds the refresh period) rather than on
a test frame. The worker ships for exported games on a row once that row is cut over (F14) and W7′ has passed; Android
keeps the page build until the worker is checked on a device (ADR 0832 decision 8). ADR 0832 decision 9's record for
the worker's frame stats is still due before W7′.

### The editor (e), last

Unchanged: E2 to E6 after the cut-over, with E5 removing Babylon from the editor's WebGPU path. One core host a page
(`plan` §12's finding; the log, wave 6) becomes the editor's problem here: the scene view and a played game both need
the core.

## 4. The reference harness, and the timed comparison

### 4.1 What it captures and compares

- **Whole-frame captures.** For each sample and tier, at seeded views, a capture of Babylon's frame and of the core
  frame, compared by `tools/render-core-proof/picture.mjs`'s rule: the change's median over the loads no higher than
  the largest value of Babylon against itself over the same loads, in mean difference and in the share of pixels over 8
  levels (13 % bound unchanged). The baseline (Babylon against Babylon) is captured in the same runs.
- **Own targets.** Depth, cascade layers and local faces, the G-buffer's targets, the occlusion term, the virtual shadow
  maps' page table and mask, the froxel and GI volumes, compared by `depthCompare.mjs` (depth, within one step) and the
  §10.2 (i) tolerances (1e-5; one level for 8-bit), before a material reads them.
- **Per material type.** §10.2 (iii)'s captures, one per material type and tier.
- **Native goldens.** C10's captures on DX12 WARP in CI, so a change to a pass is caught without a GPU.

### 4.2 How the two renderers draw the same frame

- **The same frames.** The bench path is replayed by frame index with content advanced by `FIXED_DT`
  (`samples/nightcity/scripts/bench/SeamStation.ts`, `benchCamera.ts`, `coreSchedule.ts`), so both renderers draw the
  same frames whatever their frame time; for captures, time is stopped and the camera held for a fixed number of frames
  at each view (`CAPTURE_HOLD`, as the seam station does). F6 adds the same station to the tech demo and the simple
  samples.
- **The same randomness.** `FrameSettings.captureSeed` is a column of the ABI (`render/core/abi.generated.ts`) that fixes
  TAA jitter, time and noise in the core. Babylon's frame has no such seed today (no source outside the generated ABI
  names it), so until f6 brings TAA the views are taken with TAA's convergence held as the station holds them, and from
  f6 the harness compares after the hold on both sides. Whether the seed must also reach Babylon's frame to keep the
  baseline narrow is unclear until F6's first runs.
- **The same settings.** Both sides run the same tier and project settings through the public API. Until f6, effects
  the core frame does not draw yet are turned off on both sides where the public settings allow it; where they do not,
  the comparison is recorded, not gated. Which effects the public settings can turn off is unclear.

### 4.3 How own targets are read

The harness page wraps WebGPU's own entry points before the engine starts, as the device spec already does
(`tests/e2e/render-core-device.spec.ts`: it replaces `GPUAdapter.prototype.requestDevice` to keep each device), records
textures by label (the core labels every object `<pass>/<feature>/<asset-or-view>`, R24), and reads a named target back
after a frame with a copy to a mappable buffer. Nothing in the engine is reached by property name and no test-only
member is added (`CLAUDE.md`). The alternative, the editor's pass-output view (`architecture.md` §10) as a developer
feature, is a public surface and so an owner's decision (§8). Captures and their reports live under
`docs/design/0827-render-core/core-frame-data/<step>/`, as stage (b)'s do in `stage-b-data/`; raw PNGs stay out of git
and are kept by the runner as `tools/render-core-proof/run.mjs` keeps them today.

### 4.4 Two timed rows with a switch read at creation (ADR 0834's first open question)

**Plainly:** a core frame cannot be measured by the proof's method as it stands. That method toggles a switch inside
one page every 30 frames and compares paired blocks (`SeamStation.ts`; the owner's rule is a balanced in-page A/B on the
built player in Edge). `Graphics.renderCore.frame` is read when a World's renderer is made, so one World cannot change
renderer between blocks. The options:

| Option | How | Cost | Sensitivity |
|---|---|---|---|
| **A. Two Worlds in one page** | the page makes the same scene twice, one World on Babylon's frame and one on the core frame (only one core host is needed, so the one-host-a-page limit holds), each on its own canvas at the same size; per block only one World is stepped and drawn, the other paused and hidden, both replaying the same frame-indexed path | a station page that hosts two Worlds (whether the engine's public API can make a second World in a player page is unclear); double memory and load time; settle frames after each swap for caches | close to the proof's: paired blocks inside one page cancel drift and heat. Biases: the paused World's residency and canvas, which a control launch measures |
| **B. A World made again in the same page** | destroy and make the World again with the switch flipped, alternating | each swap is a full load (shader warm-up, uploads: seconds), so few swaps and long blocks; heap and driver state differ after a re-creation | lower: few pairs, drift between them |
| **C. Interleaved page loads** | ABAB loads, one renderer a load (`run.mjs --runs`) | nothing new | lowest: launch-to-launch spread is not known for this machine; the owner's rule exists because separate launches hid small gains |

**Recommendation: A, with a control launch.** Each timed run is paired with an A/A launch (Babylon in both slots, then
the core frame in both slots) that measures the slot bias, as the owner's balanced-run method asks. If F9 finds a
second World cannot be made through the public API, the coordinator falls back to C with at least ten loads an arm and
A/A loads to measure the spread, and says in each report that it is not the in-page method. B is not recommended.
Both renderers must fill `Graphics.frameStats` the same way for any option (C9), and GPU time comes from timestamp
queries on both sides.

## 5. The task table

Classes and factors are `api-and-models.md` §11's: **R** core-side or TypeScript-side work proven against an oracle,
layout or image test (×1.3); **I** work that meets Babylon's frame or another boundary that overran in the proof (×2.5,
band 2.0 to 3.75); **M** measurement, harness and gate runs (×1.75). Days are raw. "Share" refers to the scaffolding
share the log's sizing judged ("The owner's cuts and option C"). New tasks' days are estimates.

### 5.1 Done in SM1 to SM3, not in this table

A1 to A14; B1 to B18, B20 to B26 (B14 run as two rows; B19 withdrawn by ADR 0834 decision 6); C1, C2, C3, C4a, C5, C8
(with C8b), C13, C18, C19, C25. **C12** is done but for its TypeScript reader, which is F10 (gap G8); **C14** is built,
its aarch64 run waiting on the owner's O-3. Neither carries days here; the sizing's 540.5 raw days left both out.

### 5.2 Surviving tasks

| ID | Step | What it is now | Class (old → new, reason) | Days (old → new, reason) | Depends | Acceptance in the core frame |
|---|---|---|---|---|---:|---|
| C24 | f1 | Review of the Rust side as built (scene, lists, passes, device loss, the pipeline manager) before the core frame builds on it | M | 3 → 2: the leftovers' paths (its third) go | – | findings filed as tickets |
| C6 | f1 | Frame graph v0: passes declared (`PassSpec`), resources by name, executed in the core; runs the core frame's passes in order | R | 5 | – | the geometry, colour, tone-map and present passes run from declarations |
| C15 | f1 | The PBR surface template's geometry outputs (albedo, normal maps, metal and roughness to reflectivity, cutout, geometry flags, reactive, velocity); first caller of `TextureAssets` (`render/core/assetsTextures.ts`) for material textures | R | 6 | C5 (done) | each output equals Babylon's for the basic material kinds (§10.2 (i)) |
| C16 | f1 | **Layout revision 8**, core-frame form: the view rows' `prev_view_projection`, `viewport`, `prev_jitter`, `origin_shift`, `geometry_targets`; the material surface columns with texture handles of the core's texture table in place of import slots (`target_slots` dropped: the frame graph owns its targets); `surface_flags` with `core_composes` read as "the core frame can draw this surface" (the plan skips and counts a batch without it, feeding §2's warning). Plus the log's collected items: `FrameSettings.palette_bytes` (B8); the queries' own argument block with `QueryRay` 32, `RayHit` 16, `QueryRect` 32, `DownGrid` 48 bytes (B10); `Diagnostics.pipeline_fallback_draws` and `pipeline_skipped_draws` (C4a); the three `Mesh.residency` values as constants (C8); the `draw_log(out_ptr, cap) -> count` export (G8, used by F10). **Not carried:** gap G9's LOD seed (in the core frame the core is the only LOD selector; the hybrid switches get no more work) | I → R: no writer in `coreMeshRows.ts`, nothing meets Babylon's frame | 5 → 5: 3.5 kept of 5 (the share, 30 %, was the held-or-leftover split), +1.5 for the five collected items | C19 (done) | layout tests, one a column (as `revision7_additions.rs`); `layouts.md` §9 written as declared; `ABI_VERSION` changes |
| C4b | f1 | Warm-up API, readiness records; the decision on the wgpu fork | R | 4 | C4a (done) | the core frame's loading screen waits for its pipelines; gate recorded |
| C7b | f1 | The geometry pass in the core frame: pass kind 7, `load_mask`, every camera's G-buffer from the core's lists; first caller of `Pipelines` and `GpuContext` | I → R: no Babylon task to skip, no after-task hooks to keep | 7 → 3.5: the share (50 %) was Babylon's geometry task skipping held batches and its hooks | C6, C15, C16, F3 | targets equal Babylon's (§10.2 (i)) on the playground and Night City |
| D11a′ | f1 | Tone map and the finish's sRGB encode, from post chain A (split) | R | 2 (of D11a's 10) | C6 | tone-mapped picture equals Babylon's with post otherwise off |
| D23 | f1 | The core hosts the frame and presents: canvas context, resize, every camera in camera order, each camera's finish over the canvas | I → R: no inverted seam | 14 → 4.9: the share (65 %) was the seam inversion and Babylon's slot | C6, F2 | a split-screen scene presents in camera order; resize keeps the picture |
| C9 | f1 | The core frame fills `Graphics.frameStats`: `passMs` with Babylon's keys, `gpuMs` from timestamp queries, `drawCalls`, `triangles`, `pipelinesMade` | I → R: no timer around Babylon's flush | 3 → 3: **the share (67 %) is judged wrong here**; the timed comparison (§4.4) needs both renderers' stats on the same keys, so the hand-over part becomes stats parity | C6 | every key Babylon's frame fills is filled for the same pass names |
| C10 | f1 | Native DX12 WARP captures beside the web harness, for CI goldens | M | 4 | C6 | numbers recorded; a golden per pass |
| C26 | f1 | Isolation check: an exported game and the editor run with the core switched off and its files absent; `crossOriginIsolated` recorded in the product's configuration | M | 1 | F1 | both run; sizes recorded |
| C17 | f2 | The cascade pass in the core frame with its cache (restore or stale-layer clear, stills, save, movers, per layer); its pipelines onto `Pipelines` (no fallback for cascade keys) and its buffers and groups onto `GpuContext` | I → R: no Babylon shadow task to split, no Babylon cache fallback | 6 → 3: 2.4 kept (the share, 60 %, was the split tasks, the retired seams and Babylon's fallback cache) + 0.6 for the move onto the pipeline manager and the context, which the log says no task owned | F8, C7b | each layer equals Babylon's within one depth step, on frames that redraw, restore and keep a cached layer (the cache order tests of §10.6, minus Babylon's leftovers) |
| C7a | f2 | Local spot maps and point faces in the core frame, with their face cache | I → R | 6 → 3: the share (50 %) was per-face `leave` and the group feed | F8, C17 | maps equal Babylon's face by face (`depthCompare.mjs`) |
| D7′ | f2 | Shadow filtering in the colour pass (cascades, local maps) | R | 5 | F5, C17 | shadowed captures under the picture rule where nothing else is missing |
| D1 | f2 | Frame graph complete: 36 pass kinds, resource pool and aliasing, history textures | R | 15 | C6 | every pass kind declared; a pass nothing reads is culled |
| D2 | f3 | Composer: slots with the half column and shading models, variants, keys, pipeline cache | R | 17.5 | C5 (done), C16 | `api-and-models.md` §6's acceptance |
| D3′ | f3 | PBR template: the vertex stages for every kind and cutout | R | 9 → 5: its opaque lit fragment moves to F5 (judgement: D3′'s text names vertex stages, D3 named opaque and cutout) | C15, D2 | each kind's vertex output equals Babylon's |
| D5a | f3 | Shader text of the plugin files, first half (vertex and surface halves) | R | 10 | D2 | captures unchanged per plugin |
| D6 | f3 | Shader graph on the slot layer; builtin tables swap (§6.7) | R | 10 | D2 | the 12 targets compile and capture |
| D22 | f3 | User shader compatibility (load-time rewrite, errors, the editor's report) | R | 5 | D2, D6 | §6.7's count over samples and fixtures |
| D8a | f3 | `PassSpec` runner: generic compute and full-screen passes, lifetimes, indirect sizes, readbacks | R | 10 | D1 | the kernels' bindings declared, not reached through `_device` |
| D21′ | f3 | Material library and resolution, the rest (asset materials, copies, overrides, probe copies, script materials, sampling by import settings) | R | 10 | C16 | every material kind resolves to rows equal to the library's |
| D8b′ | f3 | Clusters, cluster shadows, cluster draws in the core frame's geometry and shadow passes | I → R: no Babylon pass beside it | 7.5 | D8a, C7b, C17 | cluster depth and shadow contributions equal Babylon's |
| D8c′ | f3 | Crowds | I → R | 2.5 | D8a, C7b | crowd depth equals Babylon's |
| D14 | f3 | Skinning, morphs, impostors; first caller of the palette arena (`Palettes.ts`, pass a view of exactly the run's joints, the log's wave 4 note) | I → R: depth agreement is now between the core's own passes | 10 → 7.5: the share (25 %) was depth equality across renderers | D3′, C7b, C17 | each kind's depth and shadows equal Babylon's; palette copy measured in the browser (R13's 0.1 ms) |
| D17a | f3 | Terrain | I → R | 10 | D3′, C7b | terrain depth and shadows equal Babylon's |
| D24 | f3 | Static blocks, per-object meshes, HLOD (its proxies also as occluders, which B26 found the core lacked) and meshes Babylon draws as `InstancedMesh` today, drawn by the core frame | I → R | 10 | F3, C7b | each kind equal in depth and shadows; HLOD proxies occlude |
| D18′ | f3 | Hair, eye, skin, glass: geometry outputs | I → R | 2.5 | D2 | outputs equal Babylon's |
| D9′ | f4 | Light grid | R | 5 | F4 | lists equal B9's oracle |
| D8c″ | f4 | GI, many lights, distance field as declared passes | R | 5 | D8a | volumes equal Babylon's |
| D11c | f4 | SSAO, contact shadows | R | 5 | D1 | occlusion term equal |
| D12a | f4 | Froxels, volumetric inputs | R | 7.5 | D1, C17 | froxel volume equal |
| D15a | f4 | DBuffer decals | R | 5 | C7b | patched G-buffer equal |
| D8b″ | f4 | Virtual shadow maps: page selection | I → R | 2.5 | D8a | page table equal |
| D8b‴ | f4 | Virtual shadow maps: page raster | I → R | 5 | D8b″ | mask equal |
| D9″ | f4 | Lighting rig, cookies, area lights, environment (moved from d4) | R | 10 | F4, F5 | captures under the rule |
| D13 | f4 | Probes, planar reflections, IBL; HDR/EXR decode, equirect to cube, prefilter, mips, KTX2 (moved from d4) | R | 15 | F5 | prefiltered environment equal; captures |
| D12b | f4 | Fog, clouds, sky (moved from d4) | R | 7.5 | D12a | captures under the rule |
| D4 | f5 | PBR layers | R | 10 | D2, F5, D13 (reflection, clear coat and refraction read the environment) | captures per layer |
| D5b | f5 | Shader text of the plugin files, second half (lighting halves) | R | 10 | D5a | captures per plugin |
| D18″ | f5 | Hair, eye, skin, glass: lighting | R | 7.5 | D4 | captures per material |
| D15b | f5 | Particles (CPU path), ribbons, lines | R | 5 | D1 | captures |
| D16 | f5 | Sprites, tilemaps, 2D lights, quads (moved from d4's colour work to f5's blended queues) | R | 10 | D1, D2 | flappy and platformer under the rule |
| D17b | f5 | Water | R | 5 | D13 | captures |
| D8c‴ | f5 | GPU particles | R | 2.5 | D8a | captures |
| D11d | f5 | SSR | R | 2.5 | D1 | captures |
| D19 | f5 | Warm-up, readiness, tier change | R | 10 | C4b, D2 | gap at most 250 ms at 400 shaders |
| D10′ | f6 (TAA brought forward into CM4, 2027-01-02: built, and the upscaler and its sharpening with it; dynamic resolution stays in CM6) | TAA and upscaler | I → R: it read Babylon's colour across the inverted seam; now the core's own targets | 10 | D1, C15 | captures under the rule with TAA on |
| D11a″ | f6 | Post chain A, the rest: bloom, exposure, grading, flares, Panini, FXAA (split) | R | 8 (of D11a's 10) | D1 | captures per effect |
| D11b′ | f6 | Depth of field, motion blur | R | 7.5 | D1, C15 | captures |
| E1 | f6 | UI layer without `@babylonjs/gui`: canvas upload, text, world canvases | R | 15 | F2 | UI captures equal |
| D20 | f6 | Panic restart, diagnostics, shader error mapping | R | 10 → 8: the device-loss recovery moves to F7, because the core owns the device from f1 | F7 | §9's failure rows |
| W1 | (w) f1 | Worker host: the core in a worker, `OffscreenCanvas`, present, on the core frame | I (unchanged: a thread boundary, as in the proof's P8) | 5 | C6, D23, F2 | the playground's core frame presents from the worker in an exported build |
| W4′ | (w) f1–f2 | Pacing policy: `max_frames_in_flight`, `FrameDone`, merge on a late frame | R | 5 | W1, B17 | the pacing gate on the synthetic load, then on Night City at W7′ |
| W5′ | (w) f1–f2 | Worker restart and device loss in the worker | I | 3 | W1, F7 | §10.7's failure cases |
| W8′ | (w) f1–f2 | Export and player loader choose the worker build | R | 2 | W1 | `npm run export` produces both; the loader falls back to the page build |
| W9′ | (w) f1–f2 | Input, resize, visibility forwarding | I | 3 | W1 | as the page build |
| W2 | (w) f2 | The page side wired: the writers into the page-side store (B18; first caller of `render-page`, whose 32-bit count-times-stride in `query_probe_ray_down` gets its overflow check here), packets each frame, live queries | I | 4 | F3, W1, B17, B18 | queries answer the same frame; §10.7 |
| W3 | (w) f6 | Host textures and UI canvases to the worker as `ImageBitmap` | R | 3 | W1, E1 | UI and video textures equal the page build's |
| W6′ | (w) f6–f7 | T2 test matrix (web, Tauri; Android when the owner says) | M | 3 | W2, f6 | matrix recorded |
| W7′ | (w) f7 | Stage gate on the exported Night City | M | 3 | W6′ | §10.7's gate |
| W10 | (w) f2– | The job that runs the worker build on the core frame at each milestone | M | 3 → 1: the share (67 %) was keeping a separate test frame alive | W1 | green at each milestone |
| E2 | (e) | Editor: picking, gizmos, grid, icons, outlines, overlay | R | 15 | F2, D23 | unchanged |
| E3 | (e) | Previews and thumbnails as surfaces of the one core | R | 10 | F2 | unchanged |
| E4a | (e) | Tests, first half (NullEngine and `new Scene` tests onto the draw log) | R | 15 | F10, E2 | unchanged |
| E4b | (e) | Tests, second half; baselines | R | 10 | E4a | unchanged |
| E5 | (e) | Cut-over of the editor: flags off, patch removed, docs, Babylon out of the WebGPU path | I (a cut-over stays I) | 10 | F15, E4b, E6 | no `@babylonjs` import on the WebGPU path |
| E6 | (e) | Babylon audio separated | R | 5 | – | unchanged |

### 5.3 Dropped tasks

| ID | Old days | Why nothing of it is needed |
|---|---:|---|
| C11a | 3 | c1's gate against a hybrid frame; the core frame is gated by F13 and the tripwires (F11) |
| C11b | 3 | c2's gate, as above |
| C20 | 3 | moved Babylon's distance field and GI tasks after the group; the core frame's graph orders its own passes (D1) |
| C21 | 2 | a near-empty group's hand-over cost; no hand-over exists |
| C22 | 2 | **replaced by F7**: the failed group and per-layer `leave` have no core-frame form; its lost-device case (its core share, 1 day) is F7's |
| C23 | 4 | the cause of a hand-over's GPU cost; no hand-over |
| C28 | 3 | Babylon's draws per pass as c2's go or no-go; no per-row go of a hybrid step |
| C29 | 5 | depth across renderers; the core's two passes agree by construction (one compiler, one expression, `@invariant`) and F5's acceptance carries ADR 0743's magenta-clear check |
| C30 | 3 | one visibility answer for two renderers; the core frame has one answerer |
| D30 | 1 | the d1-before-d2 fallback frames; no Babylon cache fallback |
| D25 | 5 | buffers across the hand-over (C25's answer stays recorded); nothing crosses |
| D28 | 5 | the slot boundary before Babylon's colour pass; no slot |
| d1, d2, d3 gates | 9 | hybrid stage gates |
| d4 gate | 3 | **replaced by F13** (the cut-over gate on the full table) |
| D29 | 10 | **replaced by F14 and F15**: Babylon's colour pass and the last hand-over do not exist; its core half (the TypeScript list builders deleted, plan §3 G5) is F15's |

I checked each scaffolding-only task of the log's list against its row in `api-and-models.md` §11.5 and §11.6.1: all
eleven and the three gates are hybrid-only. One task the log counted as mixed is kept whole: **C9** (above).

### 5.4 New tasks (every day figure an estimate)

| ID | Step | Task | Class | Days | Depends | Acceptance |
|---|---|---|---|---:|---|---|
| **F1** | f1 | The switch `Graphics.renderCore.frame` (`core/flags.ts`, `renderCoreWanted`, `createRenderSurface.ts`); the WebGPU-absent path and its warning | R | 2 | – | with it off, behaviour and fetches unchanged (`render-core-device.spec.ts:114`); with it on, a World's surface is the core's and Babylon makes no engine for it |
| **F2** | f1 | The core's surface (`RenderSurface` implemented without Babylon) and a core `RenderHost` for `src/engine/render/feature/` (drawables, meshes, materials, textures, passes, lighting services; built-in drawers routed to core halves or to the "cannot draw yet" table with the warning of §2); `diagnostics()` with the memory report (first caller of `Assets.memory()`); the guard test of §2 | R | 6 | F1 | a World on the switch runs a frame with every plugin loaded; each missing piece warns once, naming its task; guard passes |
| **F3** | f1 | The World's rows without Babylon: mesh renderers (the `Synced` logic of `babylon/meshes.ts` as calls into `DrawableWriter`, from model data), mesh bytes from model meshes (normals as `modelVertices.ts`'s rule), view rows from `Camera` components, LOD group rows; **every World listed, with or without an LOD group (gap G7)**, its per-view cost for a World with no LOD group measured first; the readers of Babylon's `hidden` answer (cluster draws, debug tints, `occlusionStats`, diagnostics) reading the core's | R | 8 | F2 | the playground (no LOD group) is listed; rows equal `coreMeshRows.ts`'s for Night City (oracle over a seeded walk) |
| **F4** | f1 | Every light kind into table 14 from the lighting rig (directional, area, cookie or IES, shadowed; the log's "not done, for SM4's plan") | R | 3 | F2 | rows equal the rig's lights for every kind in the samples |
| **F5** | f1 | The basic opaque PBR colour pass: the template's opaque lit fragment (moved from D3′, 4 days), the sun and the environment's ambient term, reading the geometry pass's depth less-or-equal | R | 5 | C7b, F4 | ADR 0743's check on the core's own passes: no clear-colour pixel over magenta; opaque basic materials match Babylon's with shadows and post off (recorded at f1, gated from f4) |
| **F6** | f1 | The reference harness (§4.1 to §4.3): the station on the tech demo and the simple samples, seeded views, whole-frame and own-target captures through WebGPU readback by label, reports under `core-frame-data/` | M | 8 | F1, C10 | Babylon against itself measured on the capture set; one own-target comparison and one whole-frame comparison end to end |
| **F7** | f2 | Device loss in the core frame (ADR 0834 decision 8): the core rebuilds targets, pipelines (`Pipelines` asks every key again on a new device), meshes, and textures through `TextureAssets`' re-fetch (its first caller); the spec's `fixme` loss case becomes a test; whether an uncaptured error without a loss tries again after clean frames (wave 4's review) decided | R | 4 | F2, C15 | `GPUDevice.destroy()` in the harness page: the World recovers behind the loading screen, `Graphics.deviceState` reads `"lost"` then `"ready"`, the picture returns under the rule |
| **F8** | f2 | Cascade splits and stabilised matrices and local lights' shadow views computed in the core (`render-plan`), equal to Babylon's generator | R | 4 | F3, C6 | matrices equal Babylon's on seeded frames (to float precision) |
| **F9** | f2 | The two-World timing station of §4.4 (option A), with its A/A control launch, or the fallback to option C with the reason recorded | M | 4 | F1, F6 | an A/A run whose slot bias is measured and reported |
| **F10** | f1 | Gap G8: a second build of the module over `render-null` (`render-wasm`, `build.mjs`: the coordinator's files), the `draw_log` export's reader as `diagnostics().draws`; the first test group off NullEngine (`coreCascades.test.ts`'s cases whose rig answers as the core does, rewritten against the core frame) | R | 2 | C16 | a Vitest file asserts on the null device's draw log through the host |
| **F11** | f2–f6 | The milestone tripwire: two timed rows (Night City and the tech demo at High) at the end of f2 to f6, each listing what the core frame does not draw yet | M | 5 (1 a step) | F9 | rows reported; a row whose renderer CPU grows more than the step's moved work predicts is investigated before the next step |
| **F12** | f3 | Profile the core's list building once no TypeScript pass runs beside it (stage (b)'s gate: +0.88 ms on Night City at High and +1.33 ms on the tech demo with the TypeScript passes still running; and the extra draws, 447 against 441, 189 against 185, 62 against 58 at three views); fixes become tasks | M | 3 | F3, D24, D14 | a profile per row with each stage's share in the core's own time, and the extra draws explained |
| **F13** | f7 | The cut-over gate: the full table (every sample at every tier), "no row slower" in its three measures and the picture rule on every view, the "cannot draw yet" table empty, a report per row | M | 8 | f6, F9 | the table filled; each row passed or failed with its reason |
| **F14** | f7 | The cut-over: each row that passes takes the core frame by default; a row that fails keeps Babylon's frame until it passes (the mechanism is the owner's, §8) | I | 5 | F13 | rows flipped as F13 says; the browser suite green on both projects with the defaults as flipped |
| **F15** | f7 | Babylon out of the game build once every row has passed: the player and export without Babylon (but the WebGL2 player if kept), the hybrid switches and their code removed, the TypeScript list builders deleted (plan §3, G5; D29's core half) | I | 5 | F14 | an exported game's bundle holds no `@babylonjs` module on WebGPU; the guard tests pass |

### 5.5 Tasks and scope the audit added (ruling R77; the coordinator, 2026-12-25)

An audit of the code (`src/engine/render/babylon/`, `src/engine/render/`, the plugins' runtime folders, the tier and
post-processing fields) against §5.2 and §5.4 found drawing with no task. Most of it is rows 14 and 15 of
`architecture.md` §3.2's table, whose group had no task in ADR 0832's table either, so the estimate before ADR 0834
lacked it too. Every figure is an estimate; all are class R (the core's own passes, checked by captures).

| ID | Step | Task | Days | Depends | Acceptance |
|---|---|---|---:|---|---|
| **F16** | f5 | The blended pass: sorted transparent and transmissive queues, two-sided back-then-front drawing, fog on blended surfaces (`babylon/scenePasses.ts` steps 3 to 5, `render/renderQueue.ts`, `render/sortOrder.ts`) | 5 | F5, D1 | the queue order tests' cases (`backThenFront`, `renderQueueOrder`) hold on the core's draw log; captures under the rule |
| **F17** | f5 | The scene colour copy and its mips, read by refraction and transmissive materials | 2 | F5, D1 | the copy equals Babylon's at each mip; D4's refraction captures |
| **F18** | f5 | Skin subsurface: the opaque pass's second colour target and the screen-space pass (`subsurfacePasses.ts`, `render/subsurface.ts`, `render/diffusionProfiles.ts`; tier `subsurface`) | 5 | D18″ | captures of the skin samples per tier |
| **F19** | f5 | SSGI with its histories and the lit copy-back (`ssgiPasses.ts`, `render/ssgi.ts`, `screenSpacePasses.ts`; tier `ssgi`) | 5 | D1, D11c | the SSGI target equal; captures at High and Ultra |
| **F20** | f5 | Half-resolution transparency: half-size depth, particles at half resolution, the upsample and composite (`lowResTransparency.ts`, `render/lowResDepth.ts`; tier `halfResParticles`) | 2 | F16, D15b | captures at Low and Medium |
| **F21** | f6 | MSAA targets and resolve (a tier may choose `antialias: "msaa"`, `BabylonRenderer.ts:962`), and cutout through alpha-to-coverage (`cutout.ts`) | 4 | D1, C7b | captures with MSAA on; the cutout edge under the rule |
| **F22** | f6 | Chromatic aberration (Babylon's built-in task today, `postChain.ts`) | 1.5 | D11a″ | captures |
| **F23** | f5 | The additive decal queue (emissive decal boxes after the colour pass; D15a is the DBuffer only) | 2 | D15a, F5 | captures |
| **F24** | f4 | Depth write-back and the depth-behind copy (ADR 0663; `sceneDepthRegistry.ts`; read by water's contact foam) | 2 | C7b | the two depth targets equal |
| **F25** | f3 | GPU instance culling into indirect draws with the depth pyramid's occlusion test (ADR 0740; `render/visibility/gpuCulling.ts`, `pyramid.ts`, `babylon/gpuDraws.ts`) | 6 | D8a, F3 | the drawn set equals the service's on a seeded walk, a frame late as today |
| **F26** | (e) | The scene view's draw modes (overdraw, lightmap, cluster, distance-field and GI, many lights, planar, virtual shadow map views, LOD tints) and the impostor baker | 12 | E2, E3 | each view's capture equal |
| **F27** | f5 | Render textures as camera targets (`renderTextures.ts`, `render/renderTexture*.ts`): a camera's finish into a texture a material or the UI samples | 2 | D23, D21′ | the render-texture sample's captures |
| **F28** | f1 | The device layer for the first frame, one writer of `render-device`, `render-wgpu/src/backend.rs` and `render-null`: the target formats Babylon's geometry targets use and the trait lacks (`Rg16Float`, `R16Float`; `render-device/src/lib.rs:177`), timestamp queries (`backend.rs:1389` returns 0 today), the null device kept in step and its draw log covering colour passes (found by the plan's review) | 3 | – | a pass's GPU time is read through `timestamps_take` in the browser; the null device records a colour pass's draws |

**Changed by the plan's review (2026-12-25):**

- **C10** is not native captures in f1: `render-wgpu/src/host.rs` refuses every call off wasm32, and a native backend
  is no task of this table. In f1, C10 is the Babylon arm of the harness: Babylon's geometry targets and depth captured
  by label in the harness's page (the tier chosen so Babylon allocates each one, `babylon/geometryPasses.ts:223`),
  and Babylon against Babylon measured on the capture set (`architecture.md` §10.2's baseline). Native goldens wait
  for a native backend. 4 days kept.
- **F3** adds readers of the core's visibility answer on the core frame's path only; it changes nothing under
  `render/babylon/` or in `render/visibility/service.ts`.
- **F6's Babylon arm hides what the core frame cannot draw yet** (the nodes the "cannot draw yet" table names, through
  the public API), so both renderers draw the same set while the table is not empty.
- **W1** is accepted in an exported build once W8′ (the export and loader) lands; before that it is checked in the dev
  player's page.
- **F10** cites ADR 0128 (`RenderDiagnostics.draws`, an internal diagnostic the editor's tests need, task E4a) and ADR
  0540 (the null build is a backend, not a test member).

**Scope named into existing tasks** (their rows above did not name it):

| Task | Now also names | Days |
|---|---|---|
| D11a″ | vignette, the colour lookup table, film grain (`finishShader.ts`, `lutTextures.ts`, `render/filmGrain.ts`); the screen-space lens flare beside the data-driven flares | no change |
| D8c″ | traced reflections with their denoise (`render/gi/reflections*.ts`; tier `tracedReflections`) | no change |
| D5a, D5b, D21′ | lightmaps: the RGBD and directional decode, the per-batch binding (`lightmapPlugin.ts`, `render/lightmaps/`) | no change |
| D17b | water's wake-field compute, contact foam, shores and grid LOD; water in depth and shadows where it writes them | 5 → 7.5 |
| D17a | terrain's lit splat surface and its details (grass, wind; tiers `detailDensity`, `detailDistance`) | 10 → 12.5 |
| D3′ | the lit colour-pass draws of clusters, crowds, impostors and skinned meshes (f3's acceptances were depth, G-buffer and shadows only) | 5 → 7 |
| D8b′ | cluster streaming and the pool budget's GPU side (tier `clusterMemory`), the cluster late pass | 7.5 → 9 |
| D18′, D18″ | the hair depth prepass (`hairPrepass.ts`; tier `hairQuality`) | no change |
| D7′ | PCSS (tier `softShadows`) beside PCF | no change |
| C17, F8, C7a | up to four cascaded directional lights (tier `cascadedLights`) and plain maps for other directional lights | C17 3 → 4 |
| F4, D9″ | IES profiles: the rows (F4) and the atlas and sampling (D9″) | no change |
| D12b | height fog, fog volumes, indoor fog; D12b and D13: the sky baked to the environment (cube, SH, time-of-day rebakes) | no change |
| D10′ | the dynamic resolution controller and `Graphics._resolution` (automatic quality reads it) | 10 → 11 |
| C15, D21′ | anisotropy and `textureMipBias` | no change |
| D19 | the picture held during a tier change (`canvasCover.ts`, ADR 0821) | no change |
| F3, F4 | layer masks on cameras and lights | no change |
| D5a, D24 | the LOD crossfade in shadow passes, HLOD fade frames | no change |

**Added:** 51.5 raw days of new tasks (F16 to F28) and 10.5 of named scope, **62 raw days**, 80.6 calibrated (16.1
person-weeks).

## 6. Totals

**By step** (raw days; R ×1.3, I ×2.5, M ×1.75; days ÷ 5 = person-weeks; every figure an estimate):

| Step | Raw days (R / I / M) | Arithmetic | Calibrated days | Raw pw | Cal. pw |
|---|---|---|---:|---:|---:|
| f1 | 74.4 (59.4 / 0 / 15) | 77.22 + 0 + 26.25 | 103.47 | 14.9 | 20.7 |
| f2 | 39 (34 / 0 / 5) | 44.2 + 8.75 | 52.95 | 7.8 | 10.6 |
| f3 | 111.5 (107.5 / 0 / 4) | 139.75 + 7.0 | 146.75 | 22.3 | 29.4 |
| f4 | 68.5 (67.5 / 0 / 1) | 87.75 + 1.75 | 89.5 | 13.7 | 17.9 |
| f5 | 63.5 (62.5 / 0 / 1) | 81.25 + 1.75 | 83.0 | 12.7 | 16.6 |
| f6 | 49.5 (48.5 / 0 / 1) | 63.05 + 1.75 | 64.8 | 9.9 | 13.0 |
| f7 | 18 (0 / 10 / 8) | 25.0 + 14.0 | 39.0 | 3.6 | 7.8 |
| (w) | 32 (10 / 15 / 7) | 13.0 + 37.5 + 12.25 | 62.75 | 6.4 | 12.6 |
| (e) | 65 (55 / 10 / 0) | 71.5 + 25.0 | 96.5 | 13.0 | 19.3 |
| **Total** | **521.4 (444.4 / 35 / 42)** | 577.72 + 87.5 + 73.5 | **738.72** | **104.3** | **147.7** |

Step contents, for the sums: f1 = F1 2, F2 6, F3 8, F4 3, C6 5, C15 6, C16 5, C7b 3.5, C4b 4, F5 5, D11a′ 2, D23 4.9,
C9 3, F10 2 (R 59.4); C10 4, F6 8, C24 2, C26 1 (M 15). f2 = F8 4, C17 3, C7a 3, D7′ 5, D1 15, F7 4 (R 34); F9 4, F11 1
(M 5). f3 = D2 17.5, D3′ 5, D5a 10, D6 10, D22 5, D8a 10, D21′ 10, D8b′ 7.5, D8c′ 2.5, D14 7.5, D17a 10, D24 10, D18′ 2.5
(R 107.5); F12 3, F11 1 (M 4). f4 = D9′ 5, D8c″ 5, D11c 5, D12a 7.5, D15a 5, D8b″ 2.5, D8b‴ 5, D9″ 10, D13 15, D12b 7.5
(R 67.5); F11 1. f5 = D4 10, D5b 10, D18″ 7.5, D15b 5, D16 10, D17b 5, D8c‴ 2.5, D11d 2.5, D19 10 (R 62.5); F11 1.
f6 = D10′ 10, D11a″ 8, D11b′ 7.5, E1 15, D20 8 (R 48.5); F11 1. f7 = F14 5, F15 5 (I 10); F13 8 (M). (w) = W4′ 5, W8′ 2,
W3 3 (R 10); W1 5, W5′ 3, W9′ 3, W2 4 (I 15); W6′ 3, W7′ 3, W10 1 (M 7). (e) = E2 15, E3 10, E4a 15, E4b 10, E6 5
(R 55); E5 10 (I).

**From 540.5 to 521.4 raw days.** 540.5 − 46 (scaffolding-only tasks, §5.3) − 15 (the d4 gate 3, C22 2, D29 10, each
replaced) − 26.2 (scaffolding shares dropped: C7a 3, C17 3.6, C24 1, C16 1.5, C7b 3.5, D23 9.1, D14 2.5, W10 2; C9's
kept) − 2 (D20's loss recovery, to F7) = 451.3; + 70.1 added (C17 0.6, C16 1.5, F1 2, F2 6, F3 8, F4 3, F5 1 net of the
4 moved from D3′, F6 8, F7 4, F8 4, F9 4, F10 2, F11 5, F12 3, F13 8, F14 5, F15 5) = **521.4**.

**Beside ADR 0834's estimate.** Before the change, 540.5 raw days and 182.5 calibrated person-weeks remained (the log's
sizing). This table: **104.3 raw pw, 147.7 calibrated pw**, so **34.8 calibrated pw less** (est.). That is above ADR
0834's 21 to 28, for two reasons that pull opposite ways:

- **Classes.** 78.3 raw days of class I work move to R because they were I only for meeting Babylon's frame (C7a, C7b,
  C9, C16's kept part, C17's kept part, D23, D10′, D8b′, D8c′, D14, D17a, D24, D18′, D8b″, D8b‴). At 2.5 against 1.3
  that is 78.3 × 1.2 = 93.96 days, **18.8 pw**. ADR 0834 left this out of its estimate ("up to 19 person-weeks more,
  unproven"); it is in the central figure here because the class definition (`api-and-models.md` §11: I is "work that
  meets Babylon's frame") no longer fits these tasks. **If they behave as I anyway**, the total is 147.7 + 18.8 =
  **166.5 pw**, and the saving 16.0 pw.
- **Work the hybrid plan did not hold.** 70.1 raw days are added. 32.1 of them (F1 2, F2 6, F3 8, F4 3, F5 1 net, F7 4,
  F8 4, F10 2, C16 1.5, C17 0.6) are the core frame's own path: a surface, a render host and row writers that do not go
  through Babylon's objects, cascade matrices, early device loss. The hybrid plan kept those inside Babylon's adapter
  until d4 and no table priced their replacement. The harness, tripwires and cut-over (F6 8, F9 4, F11 5, F13 8: 25 M;
  F14 5, F15 5: 10 I; 35 days, 68.75 calibrated) sit inside the log's allowance (harness 14 to 26 days, cut-over 15 to
  50); F12 is 3. Without the reclassification the saving, 16.0 pw, is below ADR 0834's band for the first of these
  reasons.

The log's sensitivities still hold: actuals since the proof have come in near raw days (wave 5: 29.5 days against 36
planned), so every calibrated figure here may be about 1.4 to 1.6 times high; the band on the remaining I work (35 days)
at 2.0 and 3.75 moves the total by −3.5 and +8.75 pw.

**After the audit and the plan's review (§5.5).** By step, raw days: f1 77.4; f2 40; f3 123.5; f4 70.5; f5 89; f6 56;
f7 18; (w) 32; (e) 77: **583.4 raw days** (116.7 person-weeks). Calibrated: 738.72 + 80.6 = 819.32 days, **163.9
person-weeks**; with the class changes undone, 182.7. The audit's work was missing from the estimate before ADR 0834 as well (182.5), so the
saving against it is unchanged at about 35 person-weeks (16 with the classes undone); both totals grow by the same
16.1. Estimates.

## 7. The dependency chain

**The longest chain** (raw days, then calibrated; est.):

F1 (2) → F2 (6) → F3 (8) → C7b (3.5) → F5 (5) → D13 (15) → D4 (10) → D18″ (7.5) → F13 (8) → F14 (5) → F15 (5) → E5 (10)

= 85 raw days: R 57 × 1.3 = 74.1, M 8 × 1.75 = 14.0, I 20 × 2.5 = 50.0: **138.1 calibrated days, about 27.6 weeks**,
plus owner decisions at f1's exit and at the cut-over (about 2 weeks): **about 30 weeks** with enough people that
nothing waits for a person. The next chains are the kernels (C6 → D1 → D8a → D8b′ → D8b″ → D8b‴, 45 raw R days, then
F13 to E5: 122.5 calibrated days) and the composer (C16 → D2 → D5a → D5b, 42.5 raw R days, then F13 to E5: 119.3).
ADR 0832's chain was about 60 weeks, made mostly of I links and gates; this one has three I links, all at the end.

**People.** 147.7 calibrated pw: three people about 49 weeks, four about 37, five about 30 (the chain), work-bound
below five (est.). With the reclassification undone (166.5): 56, 42, 33.

**What can start at once, on disjoint files** (each a single writer of what it names):

| Task | Files |
|---|---|
| F1 | `src/engine/render/core/flags.ts`, `src/engine/render/createRenderSurface.ts` |
| C6 | `native/render/crates/render-core/src/graph/` (new) |
| C15 | `native/render/crates/render-shader/`, `native/render/shaders/geometry.wgsl` |
| C16 | `render-abi/src/tables.rs`, `exports.rs` (the coordinator's: it declares revision 8 and the `draw_log` export first, with stub bodies, as the log's lessons say) |
| C4b | `render-core/src/pipeline/` |
| C10 | `tools/`, `render-wgpu` native captures |
| C24 | read only |
| D2 | `render-shader/` slots and composer (after C16's declarations, against C15's files: C15 and D2 share the crate, so they go in sequence or split by module) |
| E6 | `src/plugins/audio/` |

F10 follows C16's declarations (it needs the export and `build.mjs`). F2, F3 and F4 are sequential on the core host's
new surface files. Navigation code is not touched by any task here.

## 8. Open questions and what could not be verified

**The owner's** (they change product behaviour, scope or schedule):

1. **How a row's default is expressed at the cut-over** (F14): per tier for every game, per project, or per exported
   build; and what a player on a failed row gets (Babylon's frame, as ADR 0834 says) while Babylon is still in the build.
2. **No WebGPU after the cut-over.** Whether the WebGL2 player (Babylon) stays until item 9's record, as `architecture.md`
   §11 says for (e), or another floor.
3. **Which total the plan is held to:** 147.7 calibrated pw with the reclassification or 166.5 without it (ADR 0832
   decision 2 holds the plan to the calibrated estimate; ADR 0834 decision 9 has the re-plan re-derive it).
4. **A second World in one page for timing** (§4.4 option A): if the public API cannot make one, either a developer
   entry point (a public addition, with its record) or the weaker option C.
5. **The pass-output view as a developer feature** before (e), if the WebGPU-level readback of §4.3 is not accepted.
6. **Moving D9″, D13 and D12b from colour to lighting inputs** changes nothing a player sees, but it moves 32.5 raw days
   earlier in the schedule; listed in case the owner wants ADR 0834 decision 3's list read strictly.

**The coordinator's:**

1. Dropping gap G9's LOD seed (§5.2, C16).
2. D16 in f5 rather than f3; the tripwire's warning threshold (F11).
3. Whether C14's aarch64 check (O-3) and C26 stay in the plan as written.
4. Where `coreCascades.ts`'s cascade texture import (`ImportSlots`) is still needed once F15 removes the hybrid code:
   host textures (video, the UI canvas) may still use import slots; unclear.
5. Splitting D11a into D11a′ and D11a″, and D3′'s 4 days into F5.

**Could not verify:**

- Whether D3′ held the opaque lit fragment (its row names only vertex stages; D3 named opaque and cutout). F5's 4 days
  rest on the reading that it did.
- Which packages hold subsurface, SSGI, the scene colour copy and half-resolution transparency (`architecture.md` §3.2
  rows 14 and 15): D1 declares the pass kinds, D4 and D18 the materials; no row names `lowResTransparency.ts` or
  `ssgi.ts`. Unclear; possibly unpriced.
- Whether Babylon's frame honours a capture seed (only the generated ABI names `captureSeed`).
- Whether the engine can host two Worlds in a player page through its public API.
- Which effects the public settings can turn off on both renderers for f1 to f5's comparisons.
- The cause of the core's few extra draws on Night City (F12 looks).
- Whether a page with only core-frame Worlds still loads Babylon (audio, until E6).
- The full table's size: the number of samples and tiers F13 times was not fixed by any document read.

**Suggested text for documents this revision may not edit** (for the coordinator):

- `docs/architecture/implementation-status.md`, row 0834: "Design revised: `docs/design/0827-render-core/core-frame.md`
  (steps f1 to f7, the switch, the reference harness, the task table: 521.4 raw days, 147.7 calibrated pw, est.).
  Nothing built."
- `docs/plans/2026-12-render-core-stages-handoff.md`, "The next step": point step 1 at `core-frame.md` and mark it done.
- `docs/plans/2026-12-render-core-stages.md` §12, G9: "Not kept (core-frame.md §5.2, C16): the core frame has one
  selector."
