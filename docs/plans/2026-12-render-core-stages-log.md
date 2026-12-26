# Render core, the stages after the proof: the build log

The log of [the plan](2026-12-render-core-stages.md). Newest section last. Human-day equivalents are estimates.

## Owner decisions (quoted where they bind a brief)

- 2026-12-24, on the twelve decisions of ADR 0832: "I agree with your recommendations".
- 2026-12-24, model tiers: "Fable should be used for long term coordination, complex planning, or highly complicated
  implementation. Opus should be the default for most agents, and haiku or sonnet should be for simple code
  implementation, lookups, or questions".
- Standing: each milestone is merged to local `master` when its checks pass; nothing is pushed; browser specs run at
  milestone end; "unless it's a significant slowdown, we should always prefer simd"; no quality traded for speed.

- **Cuts to go faster (2026-12-25, wave 6):** asked "Can we cut any work to progress faster? For example, redundant testing, timing, benchmarking, etc?"; to the five proposed, "Yes, apply those cuts and size the larger lever". The five are in the plan's section 3: two timed rows a stage, every default stays off, merge checks once a batch, no separate timing of the core's LOD selection, both browser projects baselined at a milestone's start. The larger lever (fewer hand-over stages with Babylon) is being sized, not decided.
- **Progress reports name the stages still to come** (2026-12-25): "if stage b is being built, is that the last stage or is there more? What are they?"

## Baseline (2026-12-25, `48f9ddb28`, quiet machine)

- `npm test`: 1,940 files, 19,472 tests pass, 7 skipped, none failing, 186 s.
- Browser suite (full Chromium, DXC, 8 workers, one retry): 309 pass, 1 skipped, none flaky, 6.2 min.
- `npx tsc --noEmit`: clean.
- Known to watch: `lightingVirtualSteadyFrame` (an intermittent steady-frame allocation, not seen in the last two
  whole runs); `lod-fade.spec.ts:92` (failed once under DXC).

## Planning (2026-12-25)

The plan, its tree, ground rules and handoff were written by the coordinator and reviewed by a fresh Opus agent (ten
findings, all taken; plan section 13). Record 0833 (`Graphics.deviceState`) is Proposed.

## Wave 1, the pilot (2026-12-25)

Launched from `b7e5913f4`: A1 (Opus), B1 with seam T1 (Opus; its layout-test leaf folded into the lead for the
pilot), B22 (Sonnet).

- **B22 (`stages/b22-device-probe`, merge `b37c560ba`, Sonnet, 1 planned day, 1 human-day by its report).** A
  probe page with its own server (`tools/render-core-proof/probes/device-to-worker/`); 4 tests pass. **The answer,
  run by the coordinator** in Edge 159.0.4402.78 and in WebView2 159.0.4402.78 (the Tauri proof app, attached over
  its DevTools port), each plain and cross-origin isolated: **a `GPUDevice`, a `GPUTexture`, a `GPUBuffer`, a
  `GPUAdapter` and a canvas's current texture cannot be posted to a worker**, by clone ("object could not be
  cloned") or by transfer ("does not have a transferable type"), a `DataCloneError` in all four runs. The controls
  passed in all four: an `OffscreenCanvas` transferred to a worker, which made its own device and cleared a frame
  (`bgra8unorm`), and an `ImageBitmap` by clone and by transfer. So ADR 0832's premise holds: the worker cannot
  share Babylon's device, and it starts when Babylon leaves the game frame. Readings:
  `docs/design/0827-render-core/proof-data/b22-device-to-worker-2026-12-25.json`. The first WebView2 isolated run
  got no answer (the runner attached before the app's page was there); it passed when run again alone.

- **A1 (`stages/a1-feature-types`, merge `dd845cb05`, Opus, 4 planned days, about 4 human-days by its report; 21
  minutes of agent time, 273k tokens).** `src/engine/render/feature/` (`ids`, `view`, `drawn`, `services`,
  `passes`, `arena`, `slots`, `host`) with no backend import, and `render/babylon/featureHost.ts`: `BabylonRenderHost`
  over today's host, `buildFeature` and `buildWarm`. A factory marked with `defineRenderFeature` gets the new host; an
  unmarked one gets Babylon's as before, so plugins move one at a time. All 14 registered features build through the
  adapter in a test. A guard, `renderFeatureImports.test.ts`, follows imports transitively. **Checked by the
  coordinator after the merge:** `tsc` clean; its tests and the three guards, 21 pass; the new guard fails with a
  Babylon import added to `view.ts` (then restored). Nothing fixed at merge.
  - **For A2 (wave 2):** the product's path does not call the adapter yet. In `featureSet.ts` `pluginSlot`, wrap the
    host once as `new BabylonRenderHost(host)` and build through `buildFeature` and `buildWarm`. The hooks
    `casters`, `fit`, `fitView`, `prepareViews` and `afterPlan` are refused by the adapter until A2.
  - **For A3:** stubs that throw until it lands: drawables, meshes, materials, textures, passes, `probes.lookup`, a
    non-null screen or preview layer, `makeBuiltin`, the cloud-shadow and sky-environment textures, the `quad` and
    `meshes` drawn shapes. `slots.register` waits for A11.
  - **Choices the design left open** (to be read by A2, A3 and the plugin tasks before they build on them):
    `DrawableHost.create` returns `DrawableId | null`; the neutral sync context is `{view, viewInfo, ready}` (no
    `probeMeshes`); `WarmItem` is `WarmMesh` or an opaque backend item; `ProbeHit` and `ScreenLayer` carry
    `TextureId`; `PassPhase` is the agent's own list; `FrameArena` is lists that copy records; `makeBuiltin(key,
    options)` takes open per-key option interfaces. Not covered yet: `host.skin` (A8), `materials2D` and
    `quads.place`, terrain's builtin shape (A6).

- **B1 with seam T1 (`stages/b1-tables`, merge `a0f5d385e`, Opus, 4.5 planned days, about 4 human-days by its
  report; 22 minutes of agent time, 190k tokens).** Layout revision 6, whole: `ABI_VERSION` 0x08612d4d → 0xb789e2e7.
  - **New tables:** Light 14, Probe 15, FogVolume 16 (row tables), OverlayVertex 17 and OverlayRange 18 (lists). The
    view table gains `view_matrix`, `projection`, `rect`, `clear`, `backdrop`, `post`. New records: `Readback`,
    `AssetReady`, `DeviceLost`, `DeviceRestored`, `ViewRequest`. `FrameSettings` carries tier, fog, exposure and
    environment values in words that were reserved (stride still 520).
  - **For B17:** `packet_flags::MERGED`, `Diagnostics.packets_dropped` and `packets_merged`. **For B20:**
    `Capacities.import_slots`, `Material.alpha_slot` (renamed from `alpha_texture`), the export
    `seam_texture_release` declared ahead of its body.
  - **Its choices where the design was silent:** B1's own tables are in revision 6 too (§4.5 lists only B17's and B20's
    parts), so the version changes once; `Capacities` grows from 68 to 88 bytes, which moves a packet's frame section
    from 640 to 660 bytes (`proof-layouts.md` says 640: to be corrected); `Diagnostics` gains `rows_live_high`
    (stride 196) for table ids from 16; the packet header has its own `packet_flags`.
  - **Files it changed outside its own**, each the smallest compiling change, read by the coordinator: the rename
    followed in `cascades.rs`, `MeshWriter.ts` and three tests; `Capacities` literals in four Rust tests;
    `abi.test.ts`; `coreCascades.ts` keeps the retired constant locally until B20; `CoreMemory.ts` leaves the
    declared-ahead export out of `CoreCalls`; the scene's assertion became "at least" its 13 tables.
  - **Checked by the coordinator after the merge:** wasm rebuilt and committed (`13b0fd3dd`; 335,995 bytes raw,
    110,579 brotli); `cargo test --workspace` 233 pass; `tsc` clean; the built module's tests 36 pass, **1 fails**:
    the export list, because `seam_texture_release` has no body yet. Seam T3 gives it one.
  - **A gap it found:** no task made the scene hold tables 14 to 18. Seam T3 takes it.
- **Seams T3 and T4 are written by two Opus agents under the coordinator's review,** not by the coordinator as the
  plan said: they are contract work on disjoint halves (Rust; TypeScript) and can run beside each other. T3 also
  declares wave 2's exports with stub bodies in `render-abi/src/exports.rs`, which the plan had missed: every new
  export is listed in that single-writer file, and the built module's test compares the list with the module.

### The pilot's measures (plan §11)

| Measure | Reading |
|---|---|
| A1, human-days against 4 raw | about 4 (its own estimate): factor 1.0 against the R class's 1.3 |
| B1 with T1, against 4.5 raw | about 4: factor 0.9 |
| B22, against 1 raw | 1 |
| Fixed by the coordinator at merge | A1: nothing. B1: nothing in its code; the stale wasm rebuilt, as planned. B22: nothing; one WebView2 run repeated (the runner's attach, not the page) |
| Tokens and agent time | A1 (Opus, S task): 273k, 21 min. B1 (Opus, M task): 190k, 22 min. B22 (Sonnet): 97k, 1.5 min |
| Were seams T1 and T2 enough? | T1: yes for layouts; **no for exports** (above). T2: the types are there; the product's path through the adapter waits for A2 (`featureSet.ts`) |

Both R tasks came in at or under their raw days by the agents' own estimates, so nothing is recomputed. These are
self-reports of two tasks with no integration yet: the R factor stays 1.3 until wave 2's merge says otherwise.

## Seams T3, T4 and T7, and milestone SM1's exit (2026-12-25)

- **T4 (`stages/t4-host-surface`, merge `44bc3ea1a`, Opus, about 1.5 human-days by its report; 16 minutes, 280k
  tokens).** The handle pools and the results reader moved out of `CoreHost.ts` into `Handles.ts` and `Results.ts`,
  behaviour unchanged; `ViewRequests.ts` (B16), `ImportSlots.ts` (B20) and `DrawableWriter.ts` (B2, with the two
  small interfaces B12 and B8 fill: `DrawableTransforms`, `DrawablePalettes`) declared with stubs that throw "not
  built until B<n>" and call nothing of the module. Checked after the merge: `tsc` clean, 116 tests of the host and
  the guards pass.
  - **Its choices:** at most 26 view requests a frame (they go back to back in the args block); slot 0 is never
    handed out (it means "none"), cap 4096; handles are plain numbers in `render/core` (the branded ids of
    `render/feature` would make a cycle).
  - **For B16:** `plan_views` returns only a status, so the count of view rows written needs a place (the args block
    or the plan's header): B16 decides and says so.
  - **A flake it found at the base:** `coreCasterFeed`'s steady-frame test allocates in the test's own `frame` helper
    under `--no-maglev` (`coreCasterFeed.test.ts:232`); not seen in the suite's default flags.
- **T3 (`stages/t3-module-stubs`, merge `d6b6db0b4`, Opus, about 4 human-days by its report; 24 minutes, 289k
  tokens).** The scene holds tables 14 to 18 (row tables 14 to 16 with handles; `rows_live_high[0]` is table 16);
  `seam_texture_release` has a body that releases for real; stage modules `lod`, `occlusion`, `lights`, `skin`
  with `reserve` and `run` in the frame's order (scene, cull, occlusion, lod, batch, lights, casters, skin, passes)
  and their outputs `LodOut`, `OcclusionOut`, `LightsOut`, `SkinOut` behind a shared `Published<T>`;
  `render-plan/src/{query,views}.rs`; `render-wasm/src/exports/{lists,lights,queries,packets,skin}.rs` (the worker
  exports moved into `packets.rs`); the empty `render-shader` crate. Checked after the merge: wasm rebuilt and
  committed (`7ced9282f`; 340,377 bytes raw, 111,936 brotli), `cargo test --workspace` 240 pass, the built module's
  tests 37 of 37, `tsc` clean. `CoreCalls` names every export again.
  - **Its choices:** LOD columns are views × rows indexed by drawable row; occlusion is a bitset per view, not a
    visible list; lights are per-view offset lists with `[first, count]` per cluster; lights run before casters.
  - **No new export was declared.** Section 5.1 names none beyond what the module has, and a new export changes
    `abi.generated.ts`. So **each wave 2 task that needs an export asks for it in its report and the coordinator adds
    it at the merge** (the list in `render-abi/src/exports.rs`, the generated file, the wasm), one task at a time.
  - **Gaps it listed, with their owner:** no capacity field or export for the palette arena (B8, wave 4: goes into
    layout revision 7, seam T10); no timer slot in `stage_us[6]` for the four new stages (revision 7); no count of
    overlay rows filled, so tables 17 and 18 are not packed (the overlay's task in stage c1); a stale sentence in
    `tables.rs` on the lights capacity (corrected with revision 7); fog values have no layout beyond
    `FrameSettings` (B9 reports whether that suffices).
- **T7, the smoke spec (`tests/e2e/render-core-lists.spec.ts`, the coordinator).** A game is played, its clock
  stopped, its view captured with the lists off three times, on twice, off again; the change's median must be within
  one and a half times the renderer against itself, by the proof's measure (`picture.mjs`). That the core ran is read
  from the console (`coreGuard.mjs`). Cases: the 3D playground in the editor's Play; the exported 3D playground and
  the exported Night City (`@slow`). **Night City is not played in the editor:** Play did not start within two
  minutes there, so the plan's "Night City" case is the exported game. Readings on the fresh build:

  | Case | Lists on against off | The renderer against itself |
  |---|---|---|
  | 3D playground, editor | 0.0845 levels, 0.206 % over 8 | 0.0917, 0.230 % |
  | 3D playground, exported | 0.0427, 0.065 % | 0.0432, 0.064 % |
  | Night City, exported | 0.6393, 1.692 % | 0.6677, 1.400 % |

  **Fails when it should:** with the core's module blocked from loading, the case fails on "the render core never ran
  for a renderer" (a temporary copy of the spec, removed).
- **SM1's exit, on `7b69da189` with no agent running:**
  - `npm run typecheck`: clean (the first build failed on the smoke spec's two untyped tool imports; declarations
    added beside them, as `tools/audio-bench/meter.d.mts` does).
  - `npm test`: 1,944 files; 19,484 pass, **1 failed once**: `WorldPartition.test.ts` "streams HLOD proxies and draws
    them where cells aren't active" (`hlodLoaded`, `hlodDrawn`). It passes alone 3 of 3 and wave 1 touched none of
    its code: seen once, watched.
  - `npm run build`: passes.
  - The browser suite: **308 pass, 1 skipped, 2 passed on their retry**: `codefiles.spec.ts:32` (a 2-second
    wall-clock limit, 3.1 s under eight workers) and `tilemap.spec.ts:147` (a capture read as null before the level
    drew). Both pass alone twice. Neither is in code wave 1 touched; both are first sightings.
  - The smoke spec's two exported cases: pass (table above).
- **Coordinator time on the seams was the pilot's real cost:** T3 and T4 took 5.5 human-days by the agents'
  estimates, against the plan's allowance of coordinator hours. The plan's totals are unchanged (the seams are part
  of the tasks they unblock), but SM4's gate should plan its contract work as tasks with their own rows.

## Wave 2 (2026-12-25)

Base `79c020e38`. The briefs share [one page](2026-12-render-core-stages-wave2.md) (set-up, what the seams left, the
rules, the checks, the report). Local `master` is at `39b1112c4` (SM1).

- **Launched first, eight at once (four building Rust):** A2 (Opus), A3 (Opus), A11 (Opus), A4 (Sonnet); B20, B6a,
  B16, B4 (Opus).
- **Waiting for a free place:** B5, B9, B17 (Opus), A9, B11, B15 (Sonnet).
- **`featureHost.ts` has two writers this wave, by region:** A3 the class `BabylonRenderHost`, A2 everything after
  it. A11 owns nothing in it: the lines that connect `slots.register` come in its report.
- **A4 can outrun A3:** where a plugin needs a service that still throws, it moves the feature against the declared
  interface, tests it with a fake host, and names the one line that makes it live; the coordinator flips it after A3.

- **A9 (merge `98b75a773`, Sonnet, 3 planned days, about 2 by its report; 12 minutes, 180k tokens).** A render
  surface is an opaque `SurfaceHandle` (`render/feature/surfaceHandle.ts`); the one web-host conversion module is
  `render/webSurface.ts` (`surfaceOf`, `canvasOf`, `htmlCanvasOf`); a guard test keeps canvas types out of
  `RenderSurface.ts` and `render/feature`. About 20 files were on the renderer's path, not the design's 12.
  Checked after the merge: `npm run typecheck` clean, 71 tests of what it touched and the guards pass.
  - **It departed from the design, at the brief's word:** `RenderSurface.canvas` is replaced by `surface`, where
    the design kept `canvas` beside an optional `surface`. The public `myco` API names neither.
  - **It edited two lines of `BabylonRenderer.ts`** (`create`'s signature and its call of `createEngine`), in a
    commit of its own; taken, since the type move cannot compile without them.
  - **Left for after A3's merge:** `TextureSource`'s canvas member in `render/feature/services.ts` becomes a
    `SurfaceHandle`, and `"feature/services.ts"` leaves the guard's `OWNED_ELSEWHERE` list.
- **A4 (finished, held for A2; Sonnet, 3 planned days, about 1.5 by its report; 7 minutes, 161k tokens).** Decals,
  lines and tilemaps import from `render/feature` only, their factories marked; a guard
  (`pluginRenderFeatureImports.test.ts`) follows their imports and builds the three features from a host that
  throws on any member beyond the five they need. None needs a service A3 is building. **Held:** the product hands a
  marked factory the Babylon host until A2 routes it through the adapter.
- **B4 (merge `47586eda8`, Opus, 5 planned days, about 5 by its report; 22 minutes, 321k tokens).** `lod/`:
  `select` and `follow` reproduce `selectLevels` and `followLevels` operation for operation; per-view state by
  view key. More than 10,000 values over 10 scenes written out of the TypeScript: levels and flags equal, fades to
  the bit.
  - **Doubles, not floats:** the TypeScript compares heights in doubles, and one vector scene picks another level in
    f32. So the stage has its own two-lane f64 type (`lod/f2.rs`) with simd128, SSE2 and scalar backends, and
    revision 7's view columns for it must be f64.
  - **Off by default with no switch in revision 6:** `lod::set_selecting`. While off it reserves nothing and
    publishes the host's levels.
  - **For revision 7 (seam T10):** a frame flag `LOD_SELECT`; a LOD group table (`sphere`, `size`, `heights[8]`,
    `count`, `force_level`, `fade_duration`) with `Capacities.lod_groups`; view columns `position [f64;3]`,
    `fov_y`, `ortho_half_height`, a persistent flag, `level_offset`, `parent`, `preview_group`,
    `preview_level`; tier values `lod_bias`, `first_level`, `shadow_distance`, a cross-fade flag. The host
    must write `VisibilityService.now` into `FrameSettings.time`.
- **B6a (merge `cd34628c0`, Opus, 3 planned days, about 3 by its report; 22 minutes, 365k tokens).** The batch
  stage reads levels from `LodOut` and occlusion from `OcclusionOut` when their source is the core, and stays on
  the host's inputs otherwise. A script drives the real `MeshBatches` (3 and 6 views, a depth pre-pass,
  cross-fades, hidden and occluded slots, mirrored instances, rows freed and added, a view gone for 5 s) and the
  Rust equals its lists instance for instance.
  - **Order differs on the TypeScript-only path:** `MeshBatches` orders a pass by acquisition, the core by
    `sort_id`; they match only when drawables are acquired in `sort_id` order. For B7.
  - **For revision 7:** with the core's occlusion on, the page's `coreBatchFeed.sees` reads only the host's
    `hidden`: it needs `OcclusionOut` exported or a range flag `SEEN`.
- **Checked by the coordinator after B4 and B6a:** `cargo test --workspace` 258 pass; wasm rebuilt and committed
  (`8400eef0b`; **375,950 bytes raw, 122,877 brotli**, up from 340,377 and 111,936: B4's f64 lanes and selection);
  the built module's tests 37 of 37; the host's tests 92 pass. **Fixed at the merge:** B6a's vectors check compared
  the file's bytes, and failed on this checkout's CRLF line endings; it compares lines now.
- **Both Opus agents signed their commits as the model that wrote them** (an Opus trailer), not with the trailer the
  brief gave. Left as written: it is accurate.
- **Launched as places freed:** B11, B15 (Sonnet), then B5, B9 (Opus). Waiting: B17.

### A11, B16, B15, A3, B20 and B11 merged (2026-12-25)

- **A11** (shader slot contributions; Opus; about 5 human-days against 5). `SlotContribution` and the slot table in
  `render/feature/slots.ts` (**47 slots, not the design's 43**), `slotRegistry.ts` with `lintContribution`,
  `babylon/{slotInjection,babylonSlots}.ts`, `MycoMaterialPlugin` taking an optional `slotContribution()`; four
  plugins compose byte-identical shader text in WGSL and GLSL. **Seam T6:** `tools/render-core-stages/movePlugin.mjs`
  and `materialPluginLists.json` (A12 15 files, A13 14, A14 14; 43, each once, all on disk: checked). The dry run:
  15 convert cleanly, 3 need `reads` by hand, 19 need a hand, 6 have no shader code. **Owned by no task:**
  contributions carry no uniforms or textures, `prepareDefines` has no neutral form, helpers shared across the three
  lists. The lint checks declared `reads` only.
- **B16** (view planning; Opus; about 3 against 3). `render-plan/src/views{.rs,/math.rs,/camera.rs}` plan the frame's
  views equal to `planFrame()` and `cameraView()` **bit for bit** over 20 cases and 69 rows (a correctly rounded
  `sqrt` and fdlibm's `tan` ported: `core` has neither); `ViewRequests.add/plan/planned` (26 requests a frame);
  a requests path in `coreViewRows` behind an optional `ViewSource.planViews?()`. The count comes back after the
  requests in the same block: no new export. **Applied by the coordinator:** the export's body in
  `render-wasm/src/lib.rs` (the planner kept on `Instance`), the old stub in `render-plan/src/lib.rs` removed.
  **Not built, owned by no task:** `FrameInputs` has no clear colour, sky fog, `sceneView` or `overlay`, so clear,
  backdrop and post rows use zero settings; nothing sets `planViews`; `dr_scale` is 1 and `jitter` 0 until the
  dynamic-resolution controller moves. **For revision 7:** a layer-mask or owner column on the view row and
  `view_flags::SCENE_POST` (today the host finds both through `key_hash`).
- **B15** (handle supply; Sonnet; about 1.5 against 2). `Handles.reserve` over `scene_reserve`, kept as the floor
  of later frames; 20,000 drawables allocated in one frame with no refusal and no memory growth after the reserve.
  **Not built:** no loader calls it, because `world.render` has no way to the host. Proposed:
  `RenderSurface.reserveObjects?({ drawables, meshes, submeshes, materials })`, called from `SceneLoader`
  (`instantiateFile`, `instantiatePrefab`), `partition/cellLoader.ts` and `models.ts` `loadModel`. A task for
  wave 3 (with B2). `scene_reserve` does not grow the change log: reserve before the frame that creates.
- **A3** (the host's services on Babylon; Opus; about 5 against 6). `babylon/host{Drawables,Meshes,Materials,
  Textures,Passes,Lighting,Layers,Handles,Builtins}.ts`, `builtinFacade.ts` and eight `builtin*.ts` makers;
  `makeBuiltin("terrain")` throws naming A6. **Applied after the merge:** A11's registry is the host's `slots`;
  A9's follow-up (the interface's canvas texture source is a `SurfaceHandle`, the guard's exception list is empty).
  **Needed from A2 or the coordinator:** `asBabylonFeature` returns `babylonBuiltinOf(feature)` first; `babylonDrawn`
  and the casters resolve ids through `host.drawables.mesh(id)`; whoever builds a feature awaits `loadBuiltin(key)`
  (suggested `RenderFeatureRegistration.builtins`); someone calls `BabylonRenderHost.dispose()`; seven imports in
  `featureHost.ts` are unused now. **Type changes asked of `render/feature`:** `LightDesc.cloudShadow` placement,
  `ScreenLayer` uv rectangle and opacity, `TextureDesc.surface`, `PassHost.free`, the skinning augmentation in
  `host.ts`. **Limits:** declared passes draw nothing on Babylon; graph materials ignore `setValue`/`setTexture`;
  3D, array and cube textures, KTX2 and HDR uploads are untested (NullEngine cannot make them).
- **B20** (texture import slots; Opus; about 2.5 against 3). `render-wgpu/src/slots.rs` sized from
  `Capacities.import_slots`, stale ids refused; `seam_texture_release` drops the cascade pass's cached bind groups
  and views; `ImportSlots.ts` hands out slots keyed by the texture object and releases one no row named for a
  frame; `coreCascades.ts` has no fixed slots. 10,000 textures through a window of 40: capacity 64 after the first
  frame. **For B2:** write slots into `alpha_slot` directly (today `coreCascades` translates texture ids).
  **Fixed at the merge:** `seam.rs` destructured `Instance` whole, and B16's glue added a field: it ignores the
  rest now.
- **B11** (results and frame stats; Sonnet; about 3 against 4). `Results` walks **all eight result kinds**
  (`rings.ts` lists five, so `acknowledge` would have stopped at the first readback or device record), decodes the
  four revision-6 records, reads the whole `Diagnostics`, and `frameStats` fills what the core answers. **Missing,
  for revision 7:** `shadersMade` (no count of shader modules), `internalWidth/Height` and `scale` (in the view
  table, not in the plan's counts), `outputWidth/Height` (held nowhere in the core); the lanes of `Counters.values`
  are named only in `counterLanes.ts`; the wire header has no length, so an unknown kind stops the read; pass names
  are ids with no name table. **Not wired, owned by no task:** nothing calls `host.frameStats` (it must run only
  for frames the core drew: it assigns, not adds); `rings.ts` should list the four new kinds so `ResultsRing.ts`
  can go. **Found:** `createFrameStats()`'s object is in dictionary mode (three accessors), so every number stored
  into it boxes: `writeFrameStats` does allocate. A task for wave 3.
- **Checked by the coordinator after these six:** `cargo test --workspace` **272 pass**; wasm rebuilt and committed
  (`fb8609dc2`; **389,354 bytes raw, 127,475 brotli**); the built module's tests 37 of 37; `tsc` clean; the host,
  feed and guard tests 20 files, 165 pass; A3's and A11's tests 9 files, 67 pass. `hostSurface.test.ts` now lists
  only B2's writer methods as unbuilt.
- **Launched:** B17 (Opus) from `53101cd20`. **Running:** A2, B5, B9, B17. **Held:** A4, until A2.

### B17, A2, A4, B9 and B5 merged: wave 2's fourteen tasks are in (2026-12-25)

- **B17** (packet merge; Opus; about 3 against 3). `scene/packet/merge.rs` merges two packets on their bytes (masks
  OR-ed, each column from the later packet that carries it, a row of another generation taken whole, the older
  packet's `FULL_RESYNC` kept, `MERGED` set); `apply` takes a merged packet's re-created row with
  `prev_world = world`; `packets_merged` and `packets_dropped` are reported. A packet applied twice is harmless.
  **Outside its list, needed:** a `packets` field in `SceneState` and a scratch reserve at the top of
  `reserve_row_table` (`scene/mod.rs`); the built module's test reads `packetsDropped`. **Added by the
  coordinator:** the export `packet_merge(older_ptr, older_len, newer_ptr, newer_len, out_ptr, cap) -> u32` (A0),
  with its line in the module test's own list. **For stage (w):** the page keeps at most one unsent packet, merges
  the next into it, and on 0 drops both and asks `FULL_RESYNC`. **For revision 7:** `FrameSettings.overlay_vertex_count`
  and `overlay_range_count`, without which tables 17 and 18 do not travel.
- **A2** (hooks carry ids; Opus; about 4 against 4). `casters`, `fit`, `fitView`, `prepareViews`, `drawn` take
  `DrawableId`, `ViewInfo` and the neutral `ViewDrawing`/`DrawnShape`; `afterPlan(plan, arena)` is new and runs once
  a frame; `babylon/{handleRows,drawableIds,featureViews}.ts` resolve ids (a handle under a Symbol on the mesh or
  camera, freed at dispose); `featureSet` builds plugin features through `BabylonRenderHost`. Fourteen
  implementers moved. **Found by its new test:** a camera not drawn yet gave a `ViewInfo` with zero planes.
  **Conflict with A3** in `featureHost.ts` (imports only), resolved keeping both; **applied with it:** A3's
  `babylonBuiltinOf(feature)` first in `asBabylonFeature`. **Fixed at the merge:** B16's `coreViewRows.test.ts`
  lacked the view record's new `view` field. **Left:** `meshes.ts` casts views to `CameraFeatureView` for
  `coreViewRows.record` and `meshBatches.setViews` (`coreViewRows.ts:233` should read the layer mask through
  `cameraOfView(v.view)`); A3's `drawables.create` is not yet backed by `drawableIds.ts`, so a drawable a neutral
  feature creates is not in `drawn()`; `FeatureSyncContext` still carries Babylon's `viewCamera` and `probeMeshes`;
  the arena refuses records until A6.
- **A4** (decals, lines, tilemaps; Opus; about 1.5 against 3), held for A2 and merged after it: the three plugins'
  renderers are marked `defineRenderFeature` factories, with `pluginRenderFeatureImports.test.ts` guarding the
  plugins' imports.
- **B9** (lights; Opus; about 5 against 5). `render-core/src/lights/**`: per-view lists, slices, tiles and clusters,
  fog volumes and values, probe pairs, in two-lane SIMD, **equal to `cullClusteredLights`, `selectFogVolumes`,
  `blendProbes` and `worldSun` bit for bit** over the vectors; off until `set_lighting`. `LightsOut` gained seven
  fields. **Choices:** tiles are the proxy shader's maths in doubles (the GPU computes in f32: a tile edge may
  differ by one; to compare in a many-lights scene in the browser); a view lists at most 65,535 clustered lights.
  **For revision 7:** `frame_flags::LIGHTS` in place of `set_lighting`; a view layer mask and camera position; the
  contact-shadow, cookie and many-lights tier switches; particle quality; lit fog colour; IndoorFog; an export
  `lights_block(which, out_ptr)` for the page to read the lists. Nobody reads the lists yet.
- **B5** (occlusion; Opus; about 5 against 5). `render-core/src/occlusion/{mod,occluders}.rs` over `vis-raster`:
  the tier's view limit, the scene-view reservation, back-off by `key_hash`, the greedy budget, groups by
  `lod_group` else `vis_slot`, equal to the TypeScript pass over the vectors; off until `set_occluding`.
  **Order:** occlusion runs before LOD, but the TypeScript excludes groups LOD culled, so the stage reads the
  host's `levels`: when B4's levels replace them, reorder or feed them. **Not reproduced:** HLOD proxy occluders,
  the coarse tier, worker latency. **`vis-raster` allocates in `classify`** (worked round by a warm-up in
  `reserve`): it needs `Occlusion::reserve(triangles)`. **For revision 7:** `frame_flags::OCCLUSION`, per-drawable
  `occlusion_role`, `occluder` and a bounds-known bit, per-view `eye` (f64), `sx`, `sy` and an occlude bit, the
  tier's fields, and exports for its six input functions.
- **Stage inputs wait for revision 7.** B4, B5 and B9 each take their inputs through plain functions
  (`set_selecting`, `set_occluding`, `set_lighting` and the rest) with no export: seam T10 turns them into frame
  flags and columns. Until then each stage is off in the built module.
- **The module grew to 515,281 bytes raw, 164,554 brotli** (from 340,377 and 111,936 at SM1): B4's and B9's f64
  lanes, libm's `pow` and `log`, the occlusion stage with its rasteriser, the view planner. The render build has no
  size gate; ADR 0828's budget is the place to compare at SM2.

### Wave 2's end checks (2026-12-25, no agents running)

- `cargo test --workspace` **308 pass**; the built module's tests 37 of 37; the three vectors checks (batch, lights,
  occlusion) pass against the merged TypeScript.
- `npm run typecheck` clean. `npm test`: first run **7 failed in 2 files**, both tests whose hand-written fakes had
  not followed the wave's interfaces: `handView.test.ts` (its fake surface had `canvas`, A9 renamed it `surface`) and
  `frameStatsCoreSeam.test.ts` (its fake host lacked `memory.log` and `textureSlot`, which B20's cascade feed reads).
  The fakes were updated; second run **1,960 files, 19,618 pass, 0 fail**. `npm run build` passes.
- The smoke spec, both arms: playground in the editor 0.0833 levels and 0.214 % against the renderer's own 0.0939
  and 0.286 %; exported playground 0.0454 and 0.074 % against 0.0468 and 0.077 %; exported Night City 0.6588 and
  1.891 % against 0.8862 and 3.676 %. All three pass.
- `lightingVirtualSteadyFrame.test.ts` failed once in a folder run and once in three runs alone while an agent was
  building; alone on the quieter machine it passed 12 of 12. It stays on the watch list (A2 saw 1 in 21).
- **Wave 2 in human-day equivalents (the agents' own figures):** A2 4, A3 5, A4 1.5, A9 2, A11 5, B4 5, B5 5,
  B6a 3, B9 5, B11 3, B15 1.5, B16 3, B17 3, B20 2.5: **48.5 against 53 planned.** The coordinator's merges, glue
  and fixes: about 2.
- **Not run:** the browser suite (milestone end, SM2). What the agents asked it to look at is listed under each task
  above.

### Wave 2's independent review (a fresh Opus agent, read only, 2026-12-25)

1. **Two drawable id tables share the `DrawableId` type** (confirmed; not live yet). A3's `hostDrawables.ts` hands
   out `create`/`adopt` ids from its own `HandleTable`; A2's `featureSet.ts` resolves casters, `drawn` and `owns`
   only through `drawableIds.ts`. Both start at row 1, generation 0, so A3's first id names A2's first mesh: a
   neutral feature's casters would cast another feature's mesh, with no warning. It becomes live when skinning moves
   (A8: `builtinSkinning.ts` already hands out A3 `adopt` ids). **Seam T11, before A5 to A8:** one table.
2. **Occlusion reads the host's LOD levels, never the core's** (`occlusion/mod.rs` reads `ViewInputs::levels`;
   `frame.rs` runs occlusion before lod). With both stages on and the host no longer selecting, a group the core's
   LOD hid still occludes. **For revision 7 (seam T10):** occlusion after lod, or reading `LodOut`.
3. **Minor:** `BabylonRenderHost.dispose()` is never called (T11). Exports used only by a test:
   `hostHandles.ts` `INDEX_BITS`, `RETIRED_GENERATION` (T11) and `ResultsRing.ts` `resultStride` (T12).
- **Found sound:** B16's request block and B20's slot numbers on both sides; B11's record strides; no view kept
  across a call that can grow memory; no per-frame allocation in A2's sinks; "off" is the proof's frame for lod,
  occlusion and lights; no navigation file touched, no Babylon in the interface or the public API; B17's scratch
  reserve against B15's growth, and a merged packet larger than the worker's log.

### Before wave 3: two seam tasks the wave's reports asked for

- **T11** (Opus): one drawable id table on the Babylon backend; the host disposed with the feature set; a feature's
  built-in drawers loaded before it is built; A2's and A3's leftovers in the adapter. A5 to A8 start after it merges.
- **T12** (Sonnet): the glue B11 and B15 left with no owner: `RenderSurface.reserveObjects` and its four call sites,
  `host.frameStats` called for frames the core drew, `createFrameStats()` out of dictionary mode, `rings.ts`
  listing all eight kinds.
- **Not taken now:** the view planner's switch and the `FrameInputs` it lacks (B16), the stages' inputs (B4, B5, B9):
  revision 7.

## Wave 3 (2026-12-25)

- **Launched from `f4393b04d`**, each in its own worktree, with `2026-12-render-core-stages-wave3.md` as the shared brief: the seam tasks T11 (Opus) and T12 (Sonnet); B2, C1, B6b, C18, C5 (Opus); A12, A13, A14 (Sonnet). Three build Rust (B6b, C18, C5).
- **Queued:** B13 (Sonnet) and C14 (Opus) as Rust places free; A5, A6, A7 (Sonnet) and A8 (Opus) after T11 merges.
- **The three material lists were checked against the wave's other owners:** all 43 files are under `render/babylon/`; none is B2's, C1's, T11's or T12's.

### T11, T12, A12, A13, A14, C1, C5, B2 and C18 merged (2026-12-25)

Human-days are each agent's own figure for what a person would have taken.

- **T11 (seam, Opus, 1.5 days).** One drawable id space: `BabylonDrawables.create`/`adopt` return `drawableOf(mesh)`, and the host's own table only finds its column rows (two typed-array reads, no hash). `RenderFeatureSet.dispose` disposes its host. `RenderFeatureRegistration.builtins` names the built-in drawers a feature makes; they load beside the factory, and `makeBuiltin` of an undeclared key throws. Shown failing on the base (8 tests).
  - **Coordinator after it:** `runtimeContext.ts` passes `builtins` through; `handleRows.ts` wrapped its generation at 256, so a kept id could name a later mesh: a row whose generations run out is now retired, with a test (600 reuses of one row, no id twice).
- **T12 (seam, Sonnet, 2 days).** `RenderSurface.reserveObjects` with four loader call sites; the renderer fills the frame stats from the core only on a frame it drew and the core planned (frame numbers match); `createFrameStats()` is in fast mode again (its three observed members share one accessor pair); `rings.ts` reads all eight result kinds, `ResultsRing.ts` and the test-only `resultStride` are gone.
  - **Coordinator after it:** `SceneManager` passes the World to `loadModel` and to `openPartition` (which hands it to the cell loader), so model and cell reserves run in a game.
  - **Not verified in Vitest:** a drawn frame carrying the core's counts (NullEngine builds no frame graph). The browser run checks it.
- **A12, A13, A14 (Sonnet, 2 + 1.5 + 3 days against 9 planned).** 34 of the 43 material plugin files give their shader code as slot contributions. Each list has an acceptance test recorded from the unmoved source (A12 and A14 also hash the text Babylon composes, in both languages); I changed one character of a moved plugin and A12's failed in two cases.
  - **Not moved (no shader code):** `clusterVertexPull`, `crowdVertexPull`, `shadowBudget`, `drawStamps`, `materialClone`; `mycoMaterialPlugin` (the base).
  - **Not moved (no slot for it):** `mipBias` and `babylonShaderFixes` (regex rewrites of Babylon's own text), `lights2DMaterial` (reads a sprite graph's locals).
  - **Partly moved, the rest on `getCustomCode`:** regex patches in `decals`, `decalSurface`, `parallax`; lighting code that reads what no slot gives in `areaLightShapes` (light position, axes, shape, LTC table), `contactShadowMaterial` (shadow maps, light matrices), `planarReceiver` (eye position), `hairMaterial` (environment sampling).
  - **What the slot table and the base class lack, joined from the three reports (input to stage d):** a "rewrite Babylon's statement" kind (dies with Babylon's shaders); context names for a light's position, axes and shape, shadow maps and matrices, the eye position, environment sampling, `uv`, ambient, and a graph's own locals; more than 8 floats of per-pixel `params` (hair needs about 14); array uniforms and per-language uniform lists; vertex attributes; an "inert while off" flag (hair, cutout); `prepareDefines` and per-frame binds (no neutral form, as A11 said). The base class asks for `slotContribution()` at every `getCustomCode`/`getUniforms`/`getSamplers` call: plugins that build code cache it themselves.
- **C1 (Opus, 3 days against 4).** `core/gpu/DeviceOwner.ts` makes the adapter and device, owns the loss path (replacement at 0, 1 and 5 s, then "unavailable"; `generation` steps; restore steps run in the order added) and names no Babylon type; Babylon is its guest through the existing patch, unchanged. A destroy the owner did not make is a loss, no longer a disposal. Shown failing without the change (3 and 4 tests).
  - **Coordinator after it:** its browser spec is placed as `tests/e2e/render-core-device.spec.ts` (typechecks; first run at the milestone's end).
  - **For C2:** widen `sharedDeviceOf` to `DeviceProvider` to reach `addRestoreStep`, and update the two fakes.
- **C5 (Opus, 4 days against 5).** `render-shader`: the composer (includes read once, defines select lines, a line map, slot names checked against a Rust copy of `slots.ts` that a test keeps in step) and the shader pack (`MYCOSHPK`, stamped with `ABI_VERSION` and the slot table's hash, read in place). 45 tests; the spike's 23 files compose.
  - **Coordinator after it:** `npm run build:shaders`; `shaders.pack` ignored; **naga as a test dependency** (the fork's, through `[patch.crates-io]`; never in the module) with `tests/naga.rs`: 21 files parse and validate, `bad-type` is refused by naga, `bad-syntax` by the composer.
  - **Open:** no TypeScript computes the slot table's hash yet; `render-core/passes/shader.rs` keeps its own `#ifdef` resolver until C4a.
- **B2 (Opus, 3 days against 5).** `DrawableWriter` is built over the tables; `coreMeshRows.ts` writes every drawable through `host.drawables`; the two T5 seams are `DrawableTransforms` (B12) and `DrawablePalettes` (B8) in `core/DrawableParts.ts`. An oracle test holds every column of the five tables equal to a dump taken at the base. `hostSurface.test.ts`'s "unbuilt" case is removed: every method is built.
  - **Changed from seam T4:** `setPalette(handle, owner, skinned)`, not a skin number.
  - **Left:** nothing calls `setMaterials` yet; import slots stay in `coreCascades` (the slot needs the device); three casts between `FeatureView` and the batch code's views (the fix is `coreViewRows.record` and `meshBatches.setViews` accepting `FeatureView`).
- **C18 (Opus, 4 days as planned).** `render-core/src/casters/local.rs`: per listed light and face, the ten reach planes in f64, vis-cull's SIMD query, the still/moving split and the clustered instances left out, branchless compaction, budgets counted. 13 tests and vectors from the TypeScript (12 cases, over 1,000 instances, every face list equal); 10 of 13 fail with the stage forced off.
  - **For revision 7:** `frame_flags::LOCAL_CASTERS`; `light_flags` `SHADOW_SPLIT`, `SHADOW_CLUSTERS`, `SHADOW_LEFT`; `Light.shadow_caster_budget`; export `local_casters(out_ptr)`; pass kinds 3 and 4.
  - **Found, no owner:** in `meshBatches.expand`, `coreClaimed` also applies to `beginReach` faces, so local maps may drop held batches' casters. Not reproduced: to check before `casterFeed` is on by default.
- **Checks after these merges** (agents still running, so no timing weight): `cargo test --workspace` 369 pass; the module rebuilt, **522,440 bytes raw, 167,010 brotli**; module tests 37 of 37; `tsc` and `tsc -p tsconfig.node.json` clean; render, scene and guard Vitest files 321 files, 2,667 tests pass (after the rebuild fixed the source hash); the casters vectors check passes.
- **Launched meanwhile:** B13 (Sonnet) and C14 (Opus) from `673df4d1e`; A5, A6, A7 (Sonnet) and A8 (Opus) from `b5a24d993`, with T11's pattern for built-in drawers in their briefs.

### A5, A6, A7, B13, C14 and B6b merged (2026-12-25)

- **A5 (Sonnet, 0.75 days against 3).** The 2D light volumes and the 2D skinned sprites draw through `host.quads`; probe volumes and meshes ask for their built-in drawers. The lightmaps plugin registers no render feature: nothing to move. The guard's chain walk now skips `import type` past the entry file (erased at build; `animation/runtime/types.ts` imports the audio plugin's types).
- **A6 (Sonnet, 3 days against 4).** Sprites and particles ask for their built-in drawers; the plugin's copy of the particles feature is deleted (`builtinParticles.ts` is the one). Terrain: the neutral ports are in `render/feature/terrain.ts`, `BuiltinFeatures["terrain"]` is `{ geometry, grass, feature }`, and `builtinTerrain.ts` wraps the plugin's `TerrainRenderer` over the backend's terrain and detail drawing.
  - **Coordinator after it:** `hostBuiltins.ts` lists the terrain loader, the plugin's registration declares `builtins: ["terrain"]`, `terrainLegacyFeature.ts` and the two "unbuilt" tests are deleted. Every key of `BuiltinFeatures` has a maker.
- **A7 (Sonnet, 1.5 days against 4).** Sky, water and UI ask for their built-in drawers; the makers and `feature/host.ts` needed no change. `shorelineBake.ts` imports no Babylon: nothing to move.
  - **Stays on the Babylon host:** `plugins/ui/runtime/uiWarm.ts` (`worldCanvasWarm(scene, content)` has no interface form; the guard exempts that one file). To move it: a `uiWorldCanvas` drawer kind whose maker gives the warm items.
  - **Coordinator after it (a load-time regression T11 introduced):** the warm path loaded a registration's drawers for every warm factory, so the UI's light warm-up pulled the whole UI drawer (and Yoga) in at scene load. It now loads them only for a warm factory written against the interface. A Sonnet agent wrote `featureSetWarm.test.ts` (fails without the fix).
- **The guard test was a three-way conflict** (A5, A6 and A7 each restructured `pluginRenderFeatureImports.test.ts`): resolved onto A5's and A7's structure, with A6's three plugins in the built-in list. All three agents also added the same `loadBuiltins` line to `featureHost.test.ts`.
- **B13 (Sonnet, 4 days as planned).** A shared harness for generators (`testdata/harness.ts`); cull vectors from the real `transformAabb`, `makeView` and `ScriptCasterCore.cull`; layout vectors for all 18 tables and 18 records written through the generated TypeScript views and hashed in Rust; property tests over about 250 seeded capacities; table and arena growth tests; the 2 GB run written and `#[ignore]`d (`budget_2gb.rs`, `budget.module.mjs`). Three mutations shown failing.
  - **What the code does, against the brief's wording:** the arena grows exactly to the lines asked (no factor), only in `frame_begin`, never shrinks; a refused growth is the per-frame `MEMORY_REFUSED` flag (no running count); `Diagnostics.memory_bytes` is a `u32`.
  - **For wave 6's budget run:** at 1,024 MiB of tables and arena the module reached 1,391 MiB (the stages' scratch is about 36% on top), so 2,048 MiB would take about 2.8 GB of wasm32's 4 GiB.
  - **Still without TypeScript vectors:** the scene's change protocol (B2 was unbuilt when B13 ran), packets, cascades and passes.
- **C14 (Opus, 2.5 days against 2).** `neon::F4`: all 34 operations, no `vfmaq`/`vmlaq`; `min`/`max` on `FMINNM`/`FMAXNM`, `abs`/`neg` as bit operations, `bitmask` by shift and add across lanes. 14 known-answer rows added for every backend. `myco_wire::gen::c` emits `render.h` (C99, `<stdint.h>` only, explicit padding, size checks); `render-abi-gen --c-header [--check]`.
  - **Coordinator after it:** `build.mjs` writes `native/render/include/render.h` (committed, 225 KB); `tests/c_header.rs` fails when the committed file differs (seen failing before the file existed); all four wasm folders rebuilt.
  - **Not verified, owner item O-3:** the run on aarch64. The agent cross-compiled the tests for `aarch64-linux-android` with the installed NDK (no `fmla`/`fmadd` in the disassembly) and built the header with MSVC and the NDK's clang. CI needs `rustup target add aarch64-unknown-linux-gnu` and `cargo test` in `native/common/simd` on an aarch64 runner.
- **B6b (Opus, 4 days against 5).** Batching keeps a copy of what last frame's lists were made from, so a steady frame writes nothing: at 20,000 drawables and 5 passes, 0 bytes steady; one drawable that keeps moving, 512 to 768 bytes; 1,000 that keep moving, about 400 KB. Each stream's dirty runs are published (`BatchOut::written`), merged within 16 entries, one bounding run past 64.
  - **Not done, and whose it is:** the GPU upload still sends whole streams: only `meshBatches.ts` uploads, and the core has no export for the runs. **Revision 7:** `batch_writes()` and `batch_written(stream, out)`; then the adapter uploads only the runs. C18's local lists should publish the same.
- **Coordinator fixes outside any task:**
  - **Local shadows under the core's cascades (found by C18's agent, reproduced here).** `meshBatches.expand` read a point or spot light's face layer as a cascade layer, so while the core held a batch for the sun's cascades, local shadow maps drew none of its casters. The open list now records whether it is a sun's cascade. Test added to the P7b claim case; it failed with 0 of 3 casters on face 0.
- **Checks after these merges** (A8 still running): `cargo test --workspace` in `native/render` 397 pass, 1 ignored (the 2 GB run); `myco-simd` 103; `myco-wire` 34; the render module rebuilt, **541,832 bytes raw, 173,584 brotli**; module tests 37 of 37; the animation, tween and visibility modules rebuilt (their bytes differ only by the embedded source hash); the six vectors checks pass (batch, lights, occlusion, cull, layout, casters); Babylon backend, plugin, guard and thumbnail Vitest files 701 files, 6,797 tests pass; `tsc` clean.
  - **The visibility module's hash test** lists the shared vector crate's hashed files by name: `neon.rs` added.
  - **Pre-existing, not the wave's:** `anim-wasm`'s `fixtures_are_up_to_date` compares `expected.json` byte for byte, so it fails on a Windows checkout that holds the file with CRLF (regenerating it gives no content difference). The animation crate's owner should compare lines. On the watch list.

### A8 merged: wave 3's sixteen tasks are in (2026-12-25)

- **A8 (Opus, 4 days against 4).** `createSkinningFeature(scene)` is a factory marked with `defineRenderFeature` that calls `host.makeBuiltin("skinning", { feature })`; the registration declares `builtins: ["skinning"]`. The interface types are `SkinHost`, `SkinnedDrawable`, `PaletteId`, `SkinMaterials` and `SkinningBuiltinOptions` (`feature/host.ts`), on Babylon `BabylonSkin` and `DrawableDraw` (`builtinSkinning.ts`).
  - **Palette:** `SkinHost.palette(label)` gives a `PaletteId`; a drawable is pointed at it with `setPalette`; joints go in through `writePalette(p, matrices)`, row-major 3×4, 12 floats a joint, read only during the call (it can be a view of the animation wasm's memory). **B8 puts its copy in a core-backed `SkinHost.writePalette`**; `SkinningSync.upload` calls it once a frame for each palette that changed.
  - **Design choice:** the import guard found `SkinnedMeshRenderer` reaches the audio plugin through the plugin's `types.ts`, so `sync.ts` and `renderFeature.ts` take the plugin's components as a `SkinnedScene` (`scene.ts`), which `register.ts` loads lazily.
  - **Found, not its:** `SkinningSync.prepare` allocates about 255 KB per 240 steady frames, as at its base (about half goes when `setMaterials` is left out, probably the `?? []` in `skinnedMeshes.ts`). A task for B8, which edits that folder next. Crowds' palette path is untouched.
  - **Coordinator after the merge:** one conflict in `featureHost.test.ts` (ours kept). The warm-path test used `sprites` and `particles` as its drawer keys, which A5 and A6 made eager plugins' drawers, so they were loaded before the warm path ran: it now uses `water` and `probeVolumes`, whose own features are lazy, and fails again without the warm-path fix (checked).

### Wave 3's end checks (2026-12-25, no agents running)

- `npm run typecheck` clean (11,643 files, no case collisions); **`npm test`: 1,981 files, 19,818 tests pass, 8 skipped, 1 todo, 0 failures**; `npm run build` exit 0; the six vectors checks pass; `cargo test --workspace` 397 pass, 1 ignored; module tests 37 of 37.
- **Smoke spec** (`render-core-lists.spec.ts`, one worker): lists on against off 0.0817 levels, 0.189 % over 8; the renderer against itself 0.0816 levels, 0.165 %. Pass.
- **The first smoke run failed for the machine's sake:** with two workers, the smoke spec and the device spec each played a 3D game in the same Chromium executable and stopped each other's GPU process (frame 17 of 120 in both, and again on the retry, which also ran them side by side). The known driver stall (the baseline note); alone, the playground ran 1,000 frames in 20 s. These two specs are run with one worker when run by themselves.
- **The device spec (C1's, run for the first time) found three things:**
  1. **Frame stats read 0 with any switch on.** `core.frameStats(s)` replaced `drawCalls`, `triangles`, `pipelinesMade`, `gpuMs` and `passMs` with the core's, and the core's plan summary does not fill `drawCalls` and `triangles` yet, so `Graphics.frameStats.triangles` was 0 while Babylon drew 6,400. T12's wiring; switch on only. **Fixed:** while Babylon draws passes of the frame, the counts and the GPU time are Babylon's plus the core's, and `passMs` stays Babylon's record (`BabylonRenderer.writeFrameStats`). The smoke spec now checks `triangles` above 0 with the lists on. **Open for B11's owner:** the plan summary's `drawCalls` and `triangles` are never written by the core; and the core's pass times are not in `passMs` until the two records are merged.
  2. **One render core a page, and the first renderer to draw takes it.** The spec set `cascades` and then pressed Play, so the editor's scene view (still drawing) took the host and the game's World drew without it ("another renderer of this page has the render core"). The spec now sets the switch and presses Play in one task of the page. **The limit stands and matters at the default flip:** in the editor the scene view and the game view each need a host (the architecture's "several Worlds" item). It needs an owner before any row of the default table turns a switch on for the editor.
  3. **A lost device does not recover, with every switch off either.** Forced with `destroy()`, Babylon's own rebuild throws (`InternalTexture._swapAndDie` reads a texture the rebuilt `RenderTargetWrapper` lacks, from `_rebuildRenderTargetWrappers`), then the frame's render bundles use buffers of the lost device (42 validation errors), and the view stays black. **Pre-existing, with no spec before this one**; C1's owner does its part (one replacement device at once, Babylon told: checked by the spec). The same-picture case is a `test.fixme` naming the cause. **It lands on C22** (2 days, SM4: "a lost device recovered on the reference machine"), which is far too small for it while Babylon is the guest: either Babylon's rebuild is made to work over the frame graph's targets and every GPU object the backend holds, or a loss rebuilds the World's renderer from the World (what the engine does at a quality change). An owner decision before SM4.

### Wave 3's independent review (a fresh Opus agent, read only, 2026-12-25)

Four defects, two rule breaks and seven left-overs; it read the feature host and plugin seams, skinning, the drawable id space, the pack loader, NEON against scalar, B6b's invalidation and C18's bounds end to end and found them sound. **Not reached:** the material plugins' `isCompatible`, defines and `getUniforms` merge; `DrawableWriter.ts`, `DrawableParts.ts`, `rings.ts`, the C header generator and B13's tests.

1. **Drawable ids under churn (plausible): not taken.** The reviewer proposed a FIFO free list. The capacity is the same either way: each row gives 255 ids before it is retired and there are 2²² rows, about 1.07 × 10⁹ drawable creations a World; a retired row costs 9 bytes. FIFO only delays the first retirement.
2. **Every Instantiate walks the file's nodes with every switch off (confirmed; CPU only)**, and 3. **`reserveObjects` counts fewer rows than the writer makes (confirmed; switch on)**: multi-mesh models, a mesh with no surfaces, LOD levels. Both to a fix task (below).
4. **The device owner's loss path (plausible).** *Taken:* a listener that disposes the owner on hearing `"lost"` no longer leaves a replacement request behind (`hold` checks the state again; a test fails without it). *Not taken:* a time limit on restore steps. A step that never settles is that step's defect, and a limit would say "ready" over a guest that is not restored.
- **Rule breaks, fixed:** `terrainOptions` was exported for a test (the test now runs the plugin's own factory over a host that keeps the options); `skinnedScene(matrices)` and `SKELETON_MATRICES` existed for a test (the test spreads the real `SKINNED_SCENE`).
- **Left-overs, removed:** `notBuilt` and `stub` in `featureHost.ts`; `skinnedDrawable` and `skinnedMeshOf`; stale "task A6", "A5 to A8" and "isn't built yet" comments; `LOADERS`' type now demands a maker for every key.
- **The reservation fixes (Opus, about 2 days; `stages/w3-review-reserve`):**
  - **No counting without a core host.** `RenderSurface.reserveObjects(count, source)` takes the counting function and its input, and the backend calls it only while a core host runs. A scene load, a prefab spawn, a model load and a cell load count nothing otherwise (a test fails on the old loader: component types were read 3 times before any node existed).
  - **The counts equal the rows made.** `src/engine/scene/modelRows.ts` holds the rule both sides use: one drawable a model mesh; a mesh row for level 0, each later level up to 8 and the impostor card; a submesh row a group, or one for a mesh with none. `coreMeshRows.ts` uses it; the scene layer imports no backend. A renderer whose model has not loaded counts 1. The old counts gave `{drawables: 1, meshes: 2}` against `{2, 8}` live rows.
  - **A reserve inside an open write window was reachable (confirmed):** a MeshRenderer destroyed at a frame's end releases its row after the plan, which opens the window until the next plan, so a load finishing then reserved inside it. `CoreHost.reserve` now holds such a reserve and makes it at the start of `beginFrame`, before `frame_begin`; reserves between two frames add up (the second used to replace the first).
  - **Open:** materials are not counted; reloading a scene with cached models reserves their rows again (bounded by the model's size).

## Milestone SM2's exit (2026-12-25, no agents running)

### The browser suite, and the stall that held the milestone

- **The first two runs of the full Chromium suite were not clean:** 307 pass, 2 failed, 4 flaky; then 301 pass, 1 failed, 10 flaky. Almost all were games or previews whose frames stopped; each passed alone. **The same suite on SM1's commit (`39b1112c4`), minutes later: 310 pass, 0 failed, 0 flaky.** So it was treated as a regression and bisected.
- **It is not a regression in what the engine does.** The bisect (a reproducer of the shader graph case beside the upscaling spec; later four 3D Playgrounds pressed Play together) landed on task A5, which changes no GPU work: the same 127 shader modules, the same pipelines made at the same points of the load, the same 154 devices in the shader graph case, before and after. On SM1's commit the four games hang too, in 2 of 6 runs against 6 of 9 at the wave's end. Wave 3 moved the load's timing, and the race fires more often.
- **What the stall is** (reference machine, Radeon 8060S, driver 32.0.32031.5009, Chromium 156): browser processes that each start a 3D scene at the High tier in the same moment stop each other for good, a few frames in. No animation frames in any tab (a counter of the page's own, not the engine's), the pages still answer, every GPU process idle, no driver reset in the Windows log. Medium tier: 0 of 5.
- **Ruled out, each by a run:** the new device spec (the suite without it still stalled); its forced device loss; the driver's per-executable shader cache (each browser on its own renamed copy of the executable still hung, 3 of 6); a page that only makes and destroys devices beside the games (no change); the tier's settings and the project file (a project file with the same tiers, fetched through a route, never hung).
- **Tried and dropped:** every worker's pages in one shared browser (the specs fail in other ways); a gate that lets one game start at a time (four games 1 of 8, but the suite as before: editors and previews starting hang the same way); a gate on device creation alone (1 of 6).
- **What took it away: the pages' HTTP cache off on the GPU run** (`tests/e2e/fixtures.ts`; `E2E_HTTP_CACHE=1` turns it back on). The four games: 0 of 19 runs. The suite: three runs with no stalled test (311, 309 and 314 pass; 6.1 to 6.4 minutes, faster than before because nothing waits out a stall). Each load then goes through the run's one server, which spreads the browsers' start-up; **why that is enough is not known**, and a harsher mix (every 3D and upscaling case twice) still stalled in 1 of 3 runs, so the one retry stays. `playwright.config.ts` and `tests/e2e/README.md` carry the measurements; the earlier note ("two processes of one executable") was wrong and is replaced.
- **For the owner (O-2 stands, with more to go on):** the stall needs no engine code on the disturbing side and no shared executable, so the desktop editor beside an exported game is a real candidate. Not measured in WebView2.

### The device spec's cascades case, fixed in the engine

- It failed in every full run: with only `cascades` on, the editor's scene view (an engine made with the switch off, so not on the core's device) took the page's one core, which it could not use, and under load it got there before the game's World, which then drew without the core. Setting the switch and pressing Play in one task only narrowed it.
- **A renderer now takes the core only for a switch it can serve** (`BabylonRenderer.coreWanted`): `cascades` alone is not one for an engine that does not share the core's device. A test in `renderCoreExtraction.test.ts` fails without it. The device spec then passed 8 of 8 times beside the 3D spec with no retries. The wider question (one core host a page, before any switch defaults on in the editor) stays open.

### The checks (HEAD `6a41595ec`)

- `npm run typecheck` exit 0; `npm run build` exit 0; **`npm test`: 1,982 files, 19,829 tests pass, 8 skipped, 1 todo, 0 failures**; **the full Chromium suite: 314 pass, 1 skipped (the loss-recovery `fixme`, C22's), 0 failed, 0 flaky, 6.4 minutes**; the slow smoke cases (`render-core-lists.spec.ts`, the exported games): 2 pass. Rust and vectors as at the wave's end (no native source changed since): `cargo test --workspace` 397 pass, 1 ignored; six vectors checks; module tests 37 of 37.
- **SM2's exit criteria (plan §4):** every oracle test equal (the vectors checks and the unit suite); the smoke spec's picture equal with the lists on and off (0.0817 levels, 0.189 % over 8); the browser suite unchanged after the material plugin move (314 pass against SM1's 310, the four more being this milestone's own); with every switch off Babylon makes the device and the core's module is never fetched (the device spec's first case).
- **Last gap audit:** the tests this milestone defers are the loss-recovery `fixme` (C22), the 2 GB budget run (`#[ignore]`, wave 6's) and the aarch64 arm of C14's tests (O-3). Nothing else is skipped.
- **The module:** 541,832 bytes raw, 173,584 brotli (340,377 and 111,936 at SM1).
- **Found, not this build's:** `ui-css.spec.ts:552` (the rich text capture) fails about one run in three alone, on SM1's commit too (3 of 12; 7 of 12 at wave 2's end): the spaces between styled runs go missing ("You have42 coins"), so the layout wraps elsewhere. A defect in the UI's inline text layout, intermittent, older than this build. Put to the owner as its own task.
- **Watch list at this exit:** `codefiles.spec.ts:32` (3,006 ms against a 2,000 ms limit under load; third milestone end in a row, so it is due a task); `graphics.spec.ts:41` (the Quality menu's preview read 1 for 0.75 once in three cache-off runs); `lod-fade.spec.ts:92`.

### After the exit (2026-12-25)

- **SM2 is on local `master`** (`7ddd39dab`, a fast-forward; nothing pushed).
- **`codefiles.spec.ts:32` no longer times a wall clock** (`f3185dbe5`): it checks that opening a file fetches none of the code editor's chunks, which is what "loaded in the background" means. Listening from the page's open sees `monaco` and `editor.api` fetched; after the double-click, none (4 of 4 runs).
- **Seam T10 launched** (one Opus lead, its own worktree, branch `stages/t10-rev7` from `4afd5b81d`; brief `2026-12-render-core-stages-t10.md`): layout revision 7 whole (§4.5's group call, the stages' inputs as frame flags and columns, what the page-side tasks listed), the stages reading it through `frame.rs` with LOD before occlusion, and the Rust half of T3's refresh. It commits the specification (`2026-12-render-core-stages-rev7.md`) before code. T4's refresh (the page host's files for B8, B10, B12 and `executeGroup`) follows its merge.

### Seam T10 merged: layout revision 7 (2026-12-25)

- **Merged** (`834411a19`; Opus, about 4 human-days): [the specification](2026-12-render-core-stages-rev7.md), 66 additions, **additive only** (no revision 6 offset moved). Table 19 `LodGroup` and table 20 `ViewParams` (the per-view inputs in doubles, row for row with table 7: a table's packet mask holds 32 columns and the view table has 24); the pass, shadow view, drawable and light columns; the four stage flags (`LOD_SELECT`, `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`) and the tier fields in `FrameSettings`' reserved words (stride still 520); `Capacities` 88 to 96 bytes, `Diagnostics` 196 to 200; ten exports, nine of them stubs (`seam_masks_ptr` is built). The design's second pass won over the plan's T10 row: no `group_failures_total` and no `seam_encode_us_last_frame` in the core.
- **The frame is the adapter:** `frame_begin` switches a stage only when its flag changes and sets the LOD and occlusion tiers; `plan` feeds each stage through its own input functions from tables 1, 7, 14, 19 and 20. The stages' interfaces and oracle tests did not change. **LOD now runs before occlusion** (the TypeScript's order). Stub stages `gpu/` and `pipeline/` (C3, C4a); stage times 6 to 11 in `PlanSummary.stage_us_more`.
- **Choices:** the masks block is sized from `Capacities.passes`, so the host knows where `done` is before `plan` (the design sized it by the group's rows); `lod_bias` 0 reads as 1; one `eye` column serves B4, B5 and B9; B16's layer mask and owner are both taken.
- **Checks on the merge:** `cargo test --workspace --no-fail-fast` 414 pass, **1 fails**, 1 ignored; the module rebuilt and committed (`b41a5a2ca`: **551,864 bytes raw, 176,637 brotli**); module tests 37 of 37; `tsc` clean; the page host's and the renderer's core tests 23 files, 198 pass.
- **The failure is a real defect the larger frame section exposed:** `packet.rs`'s fuzz test (seed 99) now draws a damaged packet that `packet::apply` takes and that changes a core-written column ("round 1178: a core column"). B17's code; the seed had hidden it.
- **Left by T10, launched as two tasks** ([brief](2026-12-render-core-stages-t10b.md), both Opus, disjoint files): **T10b** (Rust: the packet defect; occlusion reading the core's levels; LOD's group rows from `Capacities.lod_groups`; tables 17 to 20 in the worker's packet; an allocation test with the four flags set) and **T4r** (TypeScript: `Transforms.ts`, `Palettes.ts`, `Queries.ts`, `CoreHost.executeGroup`, the glue for the new exports).
- **The lead linked its worktree's `node_modules` to the coordinator's with a junction.** Removed as a link (non-recursive) before the worktree; a recursive delete through it would have emptied this checkout's packages. Briefs now forbid it.

## Wave 4 (2026-12-25)

- **Launched ahead of the rest, from `9e0c942dc`** ([the wave's page](2026-12-render-core-stages-wave4.md)): **A10** (Sonnet; the guard over all of `src/plugins/**` but audio; today it finds `renderPlugins.test.ts` and `ui/runtime/uiWarm.ts`) and **T8** (Opus; the bench harness's rows, columns, arms and report for stage (b); no browser run). Neither depends on a seam. T10b and T4r are still running; B3, C2, B8, B10, B12 and C3 start when those merge.
- **C2's acceptance "a lost device counted and recovered" is cut to "counted, and the group off on that device"** in the wave's rules: a lost device does not recover on Babylon today (SM2's finding; the owner decides before SM4).

### A10 and T4r merged; B3, B10, B12 and C3 launched (2026-12-25)

- **A10 (Sonnet, about 1 day against 2):** `src/engine/tests/pluginBackendImports.test.ts` walks every file under `src/plugins/` (imports, re-exports, dynamic imports, mocks; comments ignored) and allows only `audio/`, until E6; a case fails when that allowance matches nothing. It moved the render-order cases of `renderPlugins.test.ts` to `render/babylon/featureOrder.test.ts` and the UI's warm factory onto a new built-in drawer, `uiWorldCanvas`.
  - **Fixed at the merge (`136963f70`):** that move made the feature set load every drawer of the UI's registration before its warm-up, the GUI layer among them, which ADR 0154's light path exists to avoid (the lead reported it and had no file to fix it in). A registration now names its warm-up's own drawers (`warmBuiltins`), loaded alone; a test fails without it.
  - **Stage (a)'s rule, for the status row:** a plugin imports only the render interface (`engine/render/feature`), never `@babylonjs/*` or `render/babylon/`, tests and editor code included; the guard covers a new plugin the day it is added; audio waits for E6.
- **T4r (Opus, about 1.5 days):** `Transforms.ts`, `Palettes.ts`, `Queries.ts` with signatures and stubs; `CoreHost.executeGroup(group, leave)` returning `{ status, done, ms }` over the masks block (`CoreMemory.seamLeave`, `seamDone`, re-read after any call that may grow memory); the ten exports' glue; `lodGroups` and `paletteJoints` capacities (0 unless asked); `DepthGroupFeed` as a type. **Choices:** until B12 and B8 are built their `write` does what the proof did, so a game is unchanged and only the new methods throw; queries are origin-relative and write into objects the caller passes; `castRaysDown` takes a mask; with no device the glue answers `STATUS_NO_DEVICE` before the stub.
- **Checks after both merges:** `tsc` clean; the core host's, the renderer's core and the reserve tests 29 files, 236 pass (the four files the lead could not run for the missing Babylon patch among them); the plugin and feature tests 594 files, 6,050 pass, 1 failed under load and passes alone (`audio/runtime/capture/worker.test.ts`, a 5 s limit while three agents built).
- **Launched from `3aa6a568c`, all Opus:** B3 (the parity list), B12 (`Transforms.ts`), B10 (queries), C3 (`GpuContext`). Running beside them: T10b, T8. **Held for T10b's merge:** B8 (`skin/mod.rs`) and C2 (`frame.rs`).

### T8, T10b, B12, C3 and B3 merged; B8 and C2 launched (2026-12-25)

- **T8 (Opus, about 3 days):** the bench harness for stage (b) under `tools/render-core-proof/` (`rows.mjs`, `stage.mjs`, `progress.mjs`; result version 5, version 4 still read): Night City and the tech demo at four tiers, one A/A launch and five A/B loads a row, both arms in one page, every load time-limited (12 minutes), a failed row recorded and skipped, `rows.json` rewritten after each row, the report in §11.4's words with no blank cell. No browser run by the lead. **Its choices:** Medium rows are first measurements with no expected figure (§11.1 lists none); a row is "on" only if renderer CPU is lower, GPU p50 no more than +0.1 ms higher, the drawn scale no lower, the seam rule holds and the picture passes. **B14's commands:** `node tools/render-core-proof/run.mjs --stage b --browser msedge` (all rows, the lead's estimate about 2 hours, not measured), `--rows nightcity-High` for one. **To look at on the first real run:** the tech demo runs on the fallback orbit (no `BenchPath`); on Low `holdAtCreation` true and `virtualShadows` false; `coreSeamMs` 0 on rows without cascades; the A/A floor near ±0.25 ms; copy results out of `test-results/` before a browser suite runs.
  - **Coordinator after it:** `world.test.mjs`'s `--out` case compared with a POSIX path and failed on Windows since it was written; it compares with the resolved path now (222 of 222).
- **T10b (Opus, about 2.5 days):** the packet fuzz failure had **three causes**, each found from a failing round: a header flag bit no name covers was accepted (now refused); `apply` wrote `prev_world`, a core column, for a merged packet's reused row (it no longer does: the row is made fresh through `Handles::renew` and the plan writes `prev_world = world`, R36); a generation no page row can hold was taken as it came (refused a row, counted in `stale_writes`). The fuzz test runs 8 seeds; 400 swept once. Also: occlusion reads the core's LOD levels when the source is the core; `lod` reserves from `lod_groups`; the worker's packet carries tables 17, 18 and 20; an allocation test with the four flags set (nothing to fix).
- **B12 (Opus, about 2 days):** `Transforms.writeWorld` subtracts the origin in doubles and the column rounds once; a row keeps the 16 doubles it was last given, so an equal write does nothing; `setOrigin` rewrites every such row once; a freed row is found by its generation and forgotten. Tests fail when the subtraction is done in f32. **Not wired:** nothing calls `writeWorld` yet (the mesh feature still passes the f32 matrix through `write`), and `CoreHost.beginFrame` does not call `setOrigin`. **No task owns that wiring: it goes to wave 5's page** (the feature passes `World`'s doubles; the host sets the origin before `frame_begin`).
- **C3 (Opus, about 3 days):** `GpuContext` in `render-core/src/gpu/`: pools keyed by description and label, a freed object handed out again from the next frame only, leases so a double release does nothing, the bind-group cache keyed by entries and generations and dropped with the objects it names, labels refused when a part is empty; a new device epoch drops every id. 12 tests; 50 warm frames at 0 allocations. **Not wired:** `passes/cascades.rs` still makes its own buffers and groups, `passes::execute` cannot reach `core.gpu`, nothing calls `collect` (its line in `frame::execute` waits for C2's merge: C2 holds that file), the null device logs no labels (C12), the uniform ring is not built. **Moving the passes onto the context is C4a's.**
- **B3 (Opus, about 2 days):** one test an item of the parity list in `babylon/coreRowsParity.test.ts` (ten pin behaviour already right; the occlusion item failed). `DrawableWriter.setOcclusion` writes revision 7's role column; `meshes.ts` rewrote rows only when the role went to or from "none", so "auto" to "occluder" never reached the core: fixed. **Left, with reasons:** `lod_group` and table 19 (the page has no handles or log for table 19: `RowTableId`, `Handles` and `CoreMemory` are the coordinator's; the group's values are private to `VisibilityService`) **goes to B6's brief**; `setMaterials` (no way back from a material to its drawables; the core does not read the column yet); `BOUNDS_PENDING` is never set because a row is made only when its model has loaded, as the TypeScript does. **Found:** the page never sets `PICKABLE` (passed to B10).
- **Checks after the merges:** `cargo test --workspace` 431 pass, 0 fail, 1 ignored; the module rebuilt twice (now 553,868 bytes raw, 176,999 brotli) and its 37 tests pass; `tsc` clean; the core host's and the renderer's core tests 33 files, 271 pass; the bench tools' tests 222 of 222. Spot-checked: the occlusion parity test fails with the old `meshes.ts`.
- **Launched from `cb29f7b1f`, both Opus:** B8 (skin palettes) and C2 (the group call). Still running: B10.

### B8 merged (2026-12-25)

- **B8 (Opus, about 2.5 days):** the core's palette arena (`skin::reserve` grows it to `palette_joints`, new joints the identity, never shrinks; `skin_palette_ptr` gives its address) and the page's `Palettes`: joint runs first fit with merging, `writePalette` one `TypedArray.set` from the animation module's memory, the crowd path one run copied in one call, `copiedBytes` counted. **Its choices:** joint 0 is a header (the arena's joint count), so palette 0 means none and the page cannot write past the arena; a palette written while the arena does not hold its run yet is kept in a staging block and copied in by `flush()` (an idle character writes once, so it would be lost otherwise). `SkinOut.skinned` removed (nothing read it).
  - **Coordinator after it:** `CoreHost.beginFrame` calls `palettes.flush()`; the host surface test lists no B8 line; module rebuilt (554,393 bytes raw, 177,053 brotli).
  - **Not wired, and no task owns it:** `builtinSkinning.ts`'s `BabylonSkin` does not call `core.palettes` (an offset and joint count a `PaletteId`; `free` and `allocate` again when a write has more joints), and skinned drawables have no core rows carrying the offset. **Goes to wave 5's page.** Revision 8: `FrameSettings.palette_bytes`, so `SkinOut.copied_bytes` carries the page's count.
  - **Not run:** `palettes.bench.ts` (R13: link the modules only if the copy costs over 0.1 ms p50). The coordinator runs it at the wave's end with nothing else running.
- **Checks:** `cargo test --workspace` 437 pass, 0 fail, 1 ignored; module tests 37; `tsc` clean; the core host's, the renderer's core and the animation plugin's tests 129 files, 1,021 pass.

### B10 merged (2026-12-25)

- **B10 (Opus with one Sonnet leaf, about 6 days):** `render-plan/src/query.rs` with `query/{maths,store}.rs`: `bounds` recomputes a dirty row's box with the core's own arithmetic, bit for bit; `ray` tests the world box, then the mesh's triangles when the store keeps a copy (nearest hit a submesh), else the mesh's box, marked `RAY_HIT_BOX`; `rect` is the rectangle's frustum against world boxes and resumes from a row; `probe_ray_down` ports `castDownRays`. The geometry store keeps positions and u32 indices by mesh row and handle (the leaf wrote its tests). `Queries.ts` writes the records into the argument block. The editor's `pick` (`babylon/editorViewport.ts`) asks the core while a host runs; a node the core answers on a box only, or not at all, is measured by the TypeScript picker. Vectors from the TypeScript picker: 4 seeds, 208 hits.
  - **Coordinator after it:** the three hooks in `render-wasm/src/lib.rs` (`mesh_alloc`, `mesh_commit`, `core_dispose`); `BabylonRenderer.editorContext()` gives `core`; the host surface test's "unbuilt" case removed (every method of wave 4 is built); module rebuilt (570,907 bytes raw, 183,632 brotli: +16.5 KB raw for the queries).
  - **A fault it found in the picker as it was, fixed by the coordinator with a test that failed first:** Babylon answers a mesh hit's distance in world units, and `nearestHit` carried it through the world matrix again, so a mesh scaled by s reported s times its distance: a small mesh behind another was picked first. In the editor since the picker was written; every switch off.
  - **Left:** with `extraction` alone no mesh's bytes reach the core (only the cascades' feed uploads), so the core's hits are box hits and the TypeScript picker answers: **mesh bytes for picking are C8's (wave 5), with `keptForPicking`**. The store is a `thread_local` beside the instance, not a member of it. `PICKABLE` is ignored (the page never writes it). Queries share the argument block with the view requests: a query between a request's `add` and `plan` would break the requests (nothing does that today; **revision 8 gives the queries their own block**, with the four records: `QueryRay` 32, `RayHit` 16, `QueryRect` 32, `DownGrid` 48). No editor box select or `castRaysDown` caller yet.
- **Checks:** `cargo test --workspace` 458 pass, 0 fail, 1 ignored; module tests 37; the query vectors pass; `tsc` clean; the core host's, the renderer's core and the editor's picking tests 33 files, 302 pass (303 with the new case).

### C2 merged (2026-12-25)

- **C2 (Opus, about 6 days):** the group call. `passes/cascades.rs` draws a group of pass rows in one call; `frame.rs` has `execute_group` and the masks block (`SeamMasks`: the host's `leave` bits in, the core's `done` bits out); `babylon/coreDepthGroup.ts` is new (`bindDepthGroup(engine, feed)`: one hand-over, Babylon's flush, then the core's one submit); `frameGraph.ts` has one `core_depth_group` task before the first shadow task; `coreCascades.ts` decides once a frame, in `prepare`: **a frame whose every cascade layer is drawn whole goes through `execute_group`; a frame with a cached layer goes through the proof's two seams with its pass rows' `group` 0**, and writes no rows of kinds 5 and 6. The device's owner counts failures (`DeviceProvider.failures`, `onFailure`; `sharedDevice.ts`, `core/gpu/{DeviceOwner,webgpu}.ts`).
  - **Sent back once before the merge.** As first reported, a chain with a save and restore was refused, so Babylon drew every cached cascade frame whole until C17: the proof's result lost. The design keeps the seams (§4.5: "The proof's `execute_seam(seam, leave)` stays until task C17 retires the proof's two seams"). The follow-up commit restored the seam path for cached frames; merged after.
  - **Its choices:** `source_slot` 0 until C17; a stale `group` of rows the feed no longer owns is zeroed by the feed itself; any error no scope caught on the device turns the group and the seams off for that device (`failedOn`), and Babylon draws the cascades until the core has another; the map is wrapped again by slot from the `GPUTexture` each frame.
  - **The loss path, for C8 and C13:** `DeviceProvider.onFailure(listener)` tells of an uncaptured error or a loss (a loss before the state listeners); `failures` counts them. The feed's `groupFailed` sets `failedOn` to the device's number and has the cascade cache redraw every layer from a cleared one. A new device (a new number) tries the core again.
  - **Coordinator after it:** `results.rs` `diagnostics()` carries `seams_last_frame` and `group_passes_left_last_frame`; module rebuilt (575,664 bytes raw, 185,088 brotli).
  - **Two of its suggested host lines were not applied:** `this.table(PASS).group.fill(0)` in `beginFrame` (the feed already zeroes its stale rows; a fill every frame for every host is work for nothing) and a `groupFailures` number in the host's diagnostics (the host holds no device provider and nothing reads the number yet: **C13 decides where the count is read**, it builds `Graphics.deviceState` on the same owner).
  - **Unowned:** `DepthGroupFeed.execute(host)` is declared and nothing calls it; `coreDepthGroupOf` in `coreFeeds.ts` is optional. C17's.
- **Checks:** `cargo test --workspace` 463 pass, 0 fail, 1 ignored; module tests 37; `tsc` clean; the renderer's core tests 33 files, 256 pass. **In the browser:** `render-core-device.spec.ts` 3 pass, 1 skipped (the loss recovery, C22's); the smoke spec's two exported games pass; and **the seam station on Night City at Low** (`node tools/render-core-proof/run.mjs --station seam --tier Low --hold extraction,casterFeed --runs 1 --no-idle-check`, Edge 159, one load, an agent reading files beside it, so its times decide nothing): the core drew in 400 of 400 on-side frames (`coreSeamMs` p50 0.555 ms), **the picture passes** (on against off 0.270 levels, 0.58 % over 8, within Babylon against itself), renderer CPU 2.08 ms lower with the cascades on. Check 2's GPU and per-seam criteria read as in the proof (+0.5 ms GPU, the seam over 0.1 ms): B14's quiet runs are where they count.

### Seam T13 merged (2026-12-25)

- **T13 (Opus, about 2 days):** tables 14 (`Light`) and 19 (`LodGroup`) work in the page host as tables 1 to 5 do. `ROW_TABLE_IDS = [1,2,3,4,5,14,19]` in `CoreMemory.ts` is the one list. **A later task calls:** `host.reserve(TABLE_LIGHT | TABLE_LOD_GROUP, n)`, `host.alloc(table)`, `allocRun`, `free`; `host.meshes.markWritten(table, handle)` (dirty bit, logged once a frame, returns the row, 0 for a null or stale handle), then the columns through `host.memory.views(table)`; `FrameCapacities.lights`; `host.sent.lights` and `host.sent.lodGroups`; **`host.requestStages(bits)`** (`LOD_SELECT`, `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`; other bits ignored; into the next `beginFrame`'s flags only while `extraction` is on; lasts one frame; a feed asks in its `prepare`).
  - **Its choices:** the two tables cost nothing (no row 0, no pool refill) until something reserves or allocates; an alloc with nothing reserved answers 0 and the next frame reserves; before a table is asked for, `lights` and `lodGroups` go to the core as rows, after it they count objects as `drawables` does; the logs are sized to the largest of tables 1, 14 and 19; `log_ptr` is asked only for a table with rows; `LOCAL_CASTERS` does not turn `LIGHTS` on.
  - **Behaviour unchanged, shown:** a test records every call into the module and `frame_begin`'s argument block over three frames with `extraction` off and on; recorded from the base sources, it passes unchanged.
- **Checks on the merged tree:** `tsc` clean; the core host's and the renderer's core tests 34 files, 273 pass (the three files the agent could not run in its worktree, which make a `BabylonRenderer`, pass here).

### Wave 4's end checks (2026-12-25)

- **The build** (`npm run build`: typecheck, the player, the editor with the samples, the engine library): passes.
- **The smoke spec** (`render-core-lists.spec.ts`, the exported games): 2 pass.
- **What the browser check of C2 found: gap G7** (plan §12). A World with no `engine.LODGroup` has no `VisibilityService` (`neededBy` that component), `viewVisibility.apply` returns before the features' `prepareViews`, and so the mesh feature never records its views or offers the batch feed: **the core's lists, casters and cascades never run in such a World**, whatever the switches say. The 3D playground is one. Night City and the tech demo have LOD groups and run them. So of the smoke spec's three cases the two on the playground show only that the switches leave the picture alone, and the host's warning there ("its feed is not built (task P5)") is wrong in its words. Measured in the page: 297 frames of the host with no view recorded.
- **The full unit suite** (`npm test`, the wave review agent reading files beside it): 1,992 of 1,993 files, 19,901 tests pass, 1 fails: `scene/partition/WorldPartition.test.ts` "streams HLOD proxies and draws them where cells aren't active" (`hlodDrawn` 3 for 1 right after the proxies loaded). It passes alone three times of three, and wave 4 changed nothing under `src/engine/scene`, `world` or `core`: a wait in the test that ends a frame early under load. On the watch list; its second failure makes it a task.
- **The palette copy (`palettes.bench.ts`, ruling R13; Node on LudumVitae, quiet; microseconds at p50):** one copy of a crowd's block from a view of exactly its joints: 1,000 skeletons of 64 joints (3.1 MB) **53**, 4,000 (12.6 MB) **210**; a copy a skeleton: 1,000 skeletons **87**, 4,000 **338**; a single character under 1. **R13's 0.1 ms is crossed near 2,000 skeletons of 64 joints, so the animation crate is not linked into the core's module now**; the browser figure is still to be read when a core pass draws skinned casters (SM4). The bench's one-copy arm had passed a view longer than the run, which `writePalette` copies a float at a time (12 times slower: 647 against 53 at 1,000 skeletons); the arm now passes an exact view and the longer view is its own arm. **For whoever wires the arena (SM4): pass a `Float32Array` view of exactly the run's joints.**

### Wave 4's independent review (a fresh Opus agent, read only, 2026-12-25)

It read the diff `7ddd39dab..149a97f62` where the branches meet and ran nothing. **With every switch off: no defect.** It traced as sound: the depth group task is added only on an engine that shares its device; no frame runs both the group and a seam; the `whole` decision cannot go stale before its call (a late change is a `leave` bit); every failure path lets the batches go; two cascaded lights; the hand-over's time counted once; the masks block after a refused frame; T13's order in `beginFrame`, its on-demand tables and its ids against the core's; the palettes' `flush`; the queries' store against a re-used mesh row; the GPU context (nothing allocates through it, so the uncalled `collect` leaks nothing).

- **Fixed (commit `9dd3d8996`):** *a hidden node was picked through the core* (the core's row outlives the editor's hiding; the TypeScript picker checks the mesh is shown): the core now measures only a node the scene shows, with a test that failed first. *An idle host answered picks from its last frame's rows* (a host kept with every switch off in an engine that shares its device): the renderer hands the picker its host only while a switch it serves is on. **That second fix has no test:** it needs a host with a device and kept mesh bytes; add it when C8 makes kept bytes reachable with `extraction` alone.
- **Kept as it is, and for whom:** *any uncaptured error on the device, Babylon's included, turns the core's cascades off until the device is replaced* (C2's choice: the device cannot say whose call failed): one stray validation error costs the core's cascades for the session. **C22** (the loss and recovery task) decides whether an error with no loss should try the core again after a count of clean frames. *The cascades feed zeroes `group` on every pass row before its own and passes `first = 0` to the group call:* right while it is the only feed that writes a group; **C7a/C17** (local lights' rows before the cascades') must change both. *The plugin import guard* does not cover `engine/render/core`, template-literal imports or absolute `/src/` paths; nothing violates them today: for the next task that touches `pluginBackendImports.test.ts`.
- **What it would run:** the idle-host pick; `[spot, sunA, sunB]` alternating whole and cached frames, one hand-over a frame; an `uncapturederror` after a group frame, then a loss and a new device. The last two are for C17's and C22's tests.

### Wave 5 (2026-12-25)

- **Launched from `a1b516124`:** B7, B24, C4a, C8, C12, C13, C19 (Opus) and C25 (Sonnet). B23, B25 and B18 wait for B7.
- **C25 merged (Sonnet, a finding, about half a day for the day planned):** `native/render/c25-buffer-export-finding.md`. **wgpu's web backend hands a core-made buffer to the page as it is** (`wgpu::Buffer::as_webgpu()`, read in the pinned source; the coordinator checked the citation), and the core's device is the page's, so Babylon can bind it; the repo already wraps foreign buffers for Babylon (`rawStorageBuffer.ts`, `gpuDraws.ts`). Missing on our side: a `buffer_export` on the `Device` trait and one wasm export, 30 to 50 lines (est.), with a rule for when an exported buffer may be destroyed. **The other way, a page-made buffer used by the core, is not in wgpu's public API** (a texture has it, a buffer does not): it would take a fork patch. Not run: that Babylon binds an exported buffer as a uniform.

- **C12 merged (Opus, about 1.5 days of 3 planned): half its acceptance.** The null device now logs every object it makes with its label (`DrawLog.made`, `made_of(kind)`) and yields its draws by pass and pipeline label (`draws()`); C3's label test reads that log and its 140-line recording wrapper is gone. `RenderDiagnostics.draws` is declared (optional). **Not met: no TypeScript test group moved off Babylon's NullEngine.** The built module links only the GPU device and has no export that reads a draw log, so a TypeScript test cannot reach the null device (gap G8 in the plan). Checks on the merged tree: `render-null` 20 pass, `gpu_context` 11 pass, `tsc` clean.
- **C13 merged (Opus, about 1.5 days of 2): `Graphics.deviceState` (record 0833).** `deviceState.ts` holds the state with no renderer type; the newest live World surface is the main one. Where the core owns the device it follows `DeviceOwner`; where Babylon owns it, it follows Babylon's lost and restored observables, and reads `"unavailable"` when Babylon's re-initialisation fails **or its rebuild throws** (SM2 found the rebuild throws on WebGPU today, so without that the field would read `"lost"` for ever). That takes a wrap of two Babylon internals (`_restoreEngineAfterContextLost`, `_rebuildGraphicsResources`): re-check at each Babylon upgrade. Coordinator's lines applied: the getter on `Graphics`, `device` in the renderer's `diagnostics()` (**where the failure count is read**: `RenderDiagnostics.device.failures`, not the public field and not the core host). Merged tree: `tsc` clean; its tests with the device and renderer tests, 6 files, 54 pass (the 3 shared-device cases that failed in its worktree pass here); with the `"lost"` write removed, 6 of its tests fail. **For the browser run at SM3's exit:** a device destroyed on purpose with every switch off should read `"unavailable"` (Babylon does not recover), not `"lost"`.
- **C4a merged (Opus, about 2 days of 5): the pipeline manager.** `Pipelines`: a key asked twice is made once; `resolve(slot)` gives a draw its own pipeline, else its fallback's, else none, with no lookup per draw; `service` polls, makes at most 2 modules a frame, starts pipelines within a paced budget (2 a frame; 1 after a frame gap over 100 ms; 2 again after 30 frames under 40 ms) with at most 8 compiling; modules are shared by the hash of their text; a new device asks for every key again. `GpuContext::shader` and `render_pipeline` label and count what they make. **Modelled, not measured:** 400 shaders ready in 396 frames with a longest gap of 237 ms against the 250 ms gate, on a model built from the boot measurements; a browser run is B14's. **Nothing calls it yet:** the cascades pass still keeps its own pipelines; moving it is C17's (use no fallback for cascade keys: a stand-in would change the shadow picture). It added `mod pipelines;` to `gpu/mod.rs`, outside its files, taken as it is. Coordinator's line applied: the frame's `execute` calls `GpuContext::collect`. Workspace 479 pass, 0 fail, 1 ignored; module rebuilt (580,845 bytes raw, 186,660 brotli); module tests 37 pass. Revision 8: two `Diagnostics` words, `pipeline_fallback_draws` and `pipeline_skipped_draws`.
- **C19 merged (Opus, about 2 days of 3): revision 7's layout tests.** One test row for each of the 66 additions, checked against the declarations, the generated TypeScript and the C header, with a test that fails if a number from 1 to 66 has no row; the generators run on revision 7's new shapes; `layouts.md` written and kept in step by a test that prints each stale section ready to paste. Coordinator: moved `layouts.md` to `docs/design/0827-render-core/`, and added the test it found unowned (`LocalFace` and `LocalRange` are the 24 and 12 bytes the layout declares). No disagreement between declarations and the specification on any offset, stride, bit or value; two wording slips in the specification ("fourteen columns" for fifteen; table 20's column order). Not run: the C compile check (no C compiler on PATH).
- **C8 merged (Opus, about 3 days of 5): assets through the core, not wired.** `MeshAssets` (residency `gpuOnly`, `keptForPicking`, `keptGenerated`; a mesh is sent again when its handle, data, residency or device changes), `PickingGeometryFeed` (positions of kept meshes to the core's store when no device is attached), `TextureAssets` (at a loss every texture is gone; the new device's restore asks the host to re-fetch each once and does not wait), `Assets.memory()`. Merged tree: `tsc` clean; the core host's tests, 22 files, 179 pass. **Open, for the task that wires it** (`coreFeeds.ts`, after B7): the residency rule (the editor keeps every mesh for picking; a game keeps none or has no feed); `coreMeshRows.ts` sets `HAS_CPU_COPY` always, so `gpuOnly` does not hold on the cascades path; **`mesh_commit` with no device never gives the staged room back** (the bytes stay for a device that may never come, doubling a picking copy's memory): add a `Geometry::unstage` called when there is no device, once it is checked that the cascades' own upload never commits before its device; revision 8: the three `Mesh.residency` values as constants. The idle-host picking test (wave 4's review) can be written once this is wired.

- **B24 merged (Opus, about 3 days of 4, gap G6): the core's light lists reach Babylon.** `lights_block` has its body (counts, then each column's address and count). `LightWriter` writes table 14's rows, asks for the `LIGHTS` stage (T13's seam) and reads the lists in place. The clustered container offers the host a feed: one row for each of its lights, written only when the position or reach changed; at the draw a camera with a view row and this frame's lists gets the core's order, slicing and slice ranges, the light data still Babylon's 20 floats a light. **Every other case draws on the TypeScript culling:** no row for the camera, a light with no row yet, no core frame before the draw, depth slices other than 16, a reach above 16,383. Merged tree: workspace 493 pass, 0 fail, 1 ignored; module rebuilt (581,639 bytes raw, 186,747 brotli), 37 module tests pass; `tsc` clean; core, lighting and renderer-core tests 41 files, 299 pass; the lights vectors pass; the feed test on the old source fails 6 of 11. **The feed test shows the core drew:** the container under test gets cameras whose planes reach everywhere while the core's view rows hold the true planes, so it equals the reference only through the core's lists.
  - **Left as it was: the many-lights feed.** It has no TypeScript culling to replace (the pass bins the rig's whole list on the GPU); trimming it to the views' lists could change other cameras' and GI's picture. Not an SM3 item.
  - **Unowned, given to B23:** the view rows' `view_matrix` and `projection` are written only on the planned path; B24's feed writes them itself for the cameras it saw draw the mask. They belong in `coreViewRows.write`.
  - **Not done, for SM4's plan:** every other light into table 14 (directional, area, cookie or IES, shadowed) from `LightingRig.syncLights`.
  - **Coordinator's read:** with `extraction` off the container still offers its feed and records each camera that drew its mask (a list that holds a disposed camera until the container goes): no draw changes, a few words of memory. Not checked in a browser: Night City with `extraction` on (wave 6).

- **B7 merged (Opus, about 3.5 days of 6; an I-class task, its diff read by the coordinator first).** `batch_writes` and `batch_written` read the runs batching published; the feed reads them once a walk and, for a changed range that starts where it did, copies and uploads each stream only where the core wrote it (the old `from`/`run` path stays for a module that publishes no runs). **Mesh rows take the World's doubles** (`World.worldMatrix64` through `Transforms.writeWorld`): the feature's f32 matrix is the same matrix less the render origin, rounded the same way, and the 80-frame switch-on/switch-off test still equals. Coordinator's line: `CoreHost.beginFrame` gives the frame's origin to the transform part. **That line changed two tests of the host, both updated:** a frame whose origin moves now opens the write window once (`frame_open` in the host surface snapshot), and the transform test's frames carry their origin (a frame at origin 0 after a direct `setOrigin` moved every row back). New tests: forced growth mid-run (70 frames equal; fails without the buffer re-point), mirrored instances, a row far from the origin through a rebase (fails without the host's line: shown), the G7 warning. Merged tree: workspace 496 pass, 0 fail, 1 ignored; module rebuilt (582,368 bytes raw, 186,946 brotli), 37 module tests pass; `tsc` clean; renderer and core tests 141 files, 963 pass, 1 skipped.
  - **Gap G7's warning:** in a World with no LOD group, with `extraction` on, the mesh feature offers a stand-in feed that says once why the core lists nothing there, in place of the false "its feed is not built (task P5)".
  - **Not built: quads.** Revision 7 has no quad table and no arena quad records, so there are no lists for a quad to read; `quadBatches.ts` is unchanged. A task once the arena's quads exist (design row A6): for SM4's plan.
  - **Small today:** the per-stream upload saves only a moving instance's fade, because the core rewrites an instance's matrices whenever its fade changes (`streams.rs`).
  - **Not verified:** the picture in a browser and the walk's time (wave 6: the smoke spec on Night City and the tech demo, B14's runs).
- **Second batch launched from the merged tree:** B23, B25 and B18 (Opus). B23 and B25 both edit `coreMeshRows.ts`, each one column.

- **B18 merged (Opus, about 2 days of 3): the page-side module.** A new crate `render-page` (the views and the queries over `render-plan`; depends on `render-abi`, `render-plan` and `myco-wire` only; no `wasm-bindgen`, so the module imports nothing). **49,772 bytes raw, 20,023 brotli**, against the core's 582,368 and 187,084. Its exports that share a name with the core's have the core's contract. A test reads the dependency tree and fails if a GPU crate enters it (shown with `render-device` and `render-wgpu` added). In Node, against the core module, it plans the same view rows and returns the same query bytes on B10's 4 seeds (380 answers). Coordinator: `build.mjs` builds, sizes, records and checks both modules (`hash.json` has both); `test.mjs` runs the parity test; `myco_render_page.wasm` is committed beside the core's. Merged tree: workspace 502 pass, 0 fail, 1 ignored; module tests 39 pass; `build.mjs --check` ok; the source hash test passes.
  - **Nothing loads it yet:** stage (w)'s W2 instantiates it (`WebAssembly.instantiate(bytes, {})`, `page_init()`) and drives it with the host's calls.
  - **Its choices:** it hands out no handles and keeps no written-row log (stage (w)'s staging store); nothing clears `dirty` (it runs no `plan`), so a written row's box is recomputed on each query, with equal answers; the queries have no SIMD loop, as B10 wrote them, so both modules run the same code and stay bit-equal. **For stage (w)'s plan:** move the core's `scene::{storage,handles}` into a crate with no GPU dependency so the two modules share one store; a SIMD loop for the queries, in both modules at once.

- **B23 merged (Opus, about 3 days of 3, gap G6): the core selects LOD levels for its lists.** `LodWriter` (table 19's rows, the `LOD_SELECT` stage, the tier's fields and the service's clock into the frame's settings); `coreViewRows` writes one row a `LODGroup` (only when its input changes), table 20 whole each frame, the view flags `ORTHOGRAPHIC`, `TRANSIENT`, `OCCLUDE`, and each view row's `view_matrix` and `projection` on both paths; the drawable's `lod_group` column. **The in-step rule:** the core is asked to select only while it has run every frame the service selected; after a refused frame, a throw in a feed's prepare, or `extraction` off for a while, that host keeps the service's levels from the view inputs (the core's hysteresis has no history to match). Coordinator's lines: the tier's four fields declared on `FrameInputs`, cleared each frame and written at `frame_begin`; a frame's stage requests are dropped when its prepare throws. Merged tree: `tsc` clean; renderer, core and visibility tests 157 files, 1,108 pass, 1 skipped; `coreLodSelect` fails 3 of 3 without the host's settings writes.
  - **For B14's harness:** a switch turned on mid-run (the in-page A/B toggle) leaves that host on the service's levels for good. A row that is to measure the core's own selection must start with `extraction` on.
  - **Its choices:** group rows are written with `extraction` off too (only the stage is skipped); table 20's `owner` is 0 (`ViewInfo` carries no entity); a group with more than 8 levels is cut to 8 and can disagree with the service (no such group in the samples).
  - **Not verified:** a frozen scene view and a scene view's preview inside a seeded walk; the browser.
- **B25 merged (Opus, about 3 days of 4, gap G6): the occluders reach the core; nothing asks for the stage yet.** The three occlusion exports have their bodies; `Occluders` hands out occluder ids by owner, declares each geometry once, queues declarations and sends them after `beginFrame`, and a row names its occluder the frame the core holds it; the drawable's `occluder` column; a reader `rendererOccluder` that works a renderer's occluder out as the TypeScript pass does. Through the host, B5's 3 scenes: all 123 views equal, more than 300 drawables occluded; an occluder added, moved, declared again or released is used the same frame. Coordinator's lines: the tier's three occlusion fields on `FrameInputs`, cleared each frame and written at `frame_begin`. Merged tree with both: workspace 504 pass, 0 fail, 1 ignored; modules rebuilt (core 586,528 bytes raw, 188,243 brotli; page 49,772 and 20,023), 39 module tests pass; `tsc` clean; every renderer test, 317 files, 2,626 pass, 1 skipped; the occlusion vectors pass.
  - **Not wired, so the product does not use it:** nothing calls `occluders.request`, `occlusionTier` or `writeOcclusionView`. Task B26 (added to this wave) wires it.
  - **Its choices:** one occluder a renderer, named on its first row; a refused declaration is not retried; `occluderBudget` clamped to 200,000. Not covered: a material asset rewritten in place declares nothing anew (only a renderer change does).
- **Two wiring tasks added to wave 5, from the merged tree (Opus):** **B26** (the occlusion stage asked for and its view inputs written; the light feed's own matrix writes removed, since B23 writes them; one seeded walk with LOD groups, occluders and clustered lights, switch on equal to switch off) and **C8b** (C8's picking feed offered, the kept-copy flag from residency, the staged bytes given back when there is no device, the idle-host picking test). Without B26, B14 would measure lists with no occlusion in the core's column (gap G6's own reason).

- **B26 merged (Opus, about 2 days, a task added at this wave): the core's occlusion is asked for.** `CoreViewRows.askOcclusion` runs at the end of the view rows' `prepare`, while `extraction` is on, the World has its visibility service, the tier occludes and a perspective view row asks: the stage, the tier's fields, the arena's room for the declarations waiting. B23's `write` already writes each view's occlusion inputs, so `writeOcclusionView` is not called. The casters' own row no longer carries `OCCLUDE` (no view draws it and it took one of the tier's occluding views). `coreMeshRows.ts` unchanged. Merged tree: `tsc` clean; every renderer test, 317 files, 2,614 pass, 1 skipped; the acceptance test fails on the old view rows (13 instances drawn for 3 from frame 3).
  - **A defect of B24's found and fixed: the core's light lists never drew in a game.** B24 looked a camera's view row up by Babylon's camera id (`camera:<name>`), and view keys are `<node id>/camera`: no match, so every view fell back to the TypeScript culling, silently, and B24's test passed because its rig gave matching ids. The feed now asks `CoreViewRows.cameraRowOf(camera)`, by the camera itself. Its own matrix writes are gone (B23 writes them).
  - **The acceptance test** (80 frames, switch off then on; LOD groups behind two walls, a sliding occluder, a clustered container): a later feed turns each TypeScript `hidden` 2 into 0 in the on run, so the lists equal only if the core's occlusion hides the same drawables, and `Occluders.occludedCount` is over 100; the side camera's planes cover everything, so the light data equals only through the core's lists.
  - **With `extraction` on the core can hide more than the TypeScript pass:** before the TypeScript occlusion module has loaded, where the browser's occlusion worker is a frame late (ADR 0795), and where views compete for the tier's occluding views in another order. Each is a drawable the core's conservative test proved hidden, so the picture should not change. **Not verified in a browser:** wave 6's picture check on Night City with `extraction` on is the check.
  - **For the TypeScript pass to step aside (stage (c)'s plan):** its `hidden` and stats have other readers (the feature's own lists on frames the core does not list, cluster draws, the validator and debug tints, the occlusion capture, `occlusionStats`, diagnostics); the core lacks HLOD proxies as occluders, the coarse tier for the GPU depth-tested view, and the editor's capture; a fallback stays for frames the core does not run.

- **C8b merged (Opus, about 2.5 days, a task added at this wave): C8's picking feed is offered.** `offerMeshFeed` offers `PickingGeometryFeed` after the mesh feed; it does nothing until the scene is marked kept (`keepMeshesForPicking(scene)`, which the renderer calls once its editor tools load: the coordinator's line), so a game sends nothing and keeps no copy. With `extraction` on and no device in the core it hands over positions; otherwise it writes only each row's `HAS_CPU_COPY` and residency, before the cascades' commit reads them. **A mesh row no longer carries `HAS_CPU_COPY` by default** (the oracle's mesh flags updated to say so): in a game with cascades on, the core kept a query copy of every caster mesh that nothing asked. **`mesh_commit` with no device stages nothing** (`Geometry::unstage`): the agent checked the cascades' upload first (it syncs only while its device is attached and allocates every mesh again after a loss). Merged tree: workspace 507 pass, 0 fail, 1 ignored; modules rebuilt (core 586,632 bytes raw, 188,347 brotli), 39 module tests pass; `tsc` clean; every renderer test, 318 files, 2,634 pass, 1 skipped.
  - **The idle-host picking test wave 4's review asked for is in** (`babylonEditorCorePicking.test.ts`: a mesh changed while the host is idle is picked as it is); it fails with the renderer's `coreWanted()` check removed (shown).
  - **Not covered:** a mesh feature made again after the cascades feed was offered gets its flag a frame late; with `extraction` on and cascades off, meshes made while an earlier device is still attached get no bytes (the TypeScript picker answers for them); the browser.

### Wave 5's end checks and review (2026-12-25, no agent building)

- **Smoke specs** (`render-core-lists.spec.ts`, `render-core-device.spec.ts`; Chromium and its slow project): 6 pass, 1 skipped (the recovery case, as before). Lists on against off: the playground 0.084 levels (the renderer against itself 0.081), the exported playground 0.045, exported Night City 0.61 (itself 0.92). **These compare pictures; none shows the lists ran** (wave 6 adds that case, gap G7's lesson).
- **Full unit suite:** 2,005 of 2,006 files, 19,969 pass, 1 fail, 8 skipped. The failure: `renderSpaceGuard.test.ts` named `coreMeshRows.ts`, which reads the World's doubles since B7. That is on purpose (the core subtracts the render origin in doubles), so the file joined the guard's list of world-space readers with the reason. **B7 did not run that guard: `renderSpaceGuard.test.ts` goes on the briefs' named guards.** The `WorldPartition` HLOD case that failed once at wave 4's end passed (still on the watch list).
- **Production build:** `npm run build` exit 0.
- **Independent review** (a fresh Opus agent, read only, the diff `a1b516124..657ebd281`): **no defect with every switch off.** It traced as sound: the clustered container's feed with no host (one frame-id read, no allocation), the listless and picking feeds, B23's readers (selection unchanged), C13's wrap of Babylon's restore (nothing swallowed or doubled, released on dispose), the host's order in `beginFrame`, the second `occluders.prepare` (idempotent), the feed order (mesh, picking, cascades; a positions-only commit cannot replace a caster-layout buffer), B7's runs applied only on a kept range, the exports' pointer checks, the pipeline manager per draw and per device.
  - **Fixed (commit `85d1e0a85`):** *with `cascades` on in the editor, meshes the cascades' feed committed before the editor tools loaded had no kept copy* (the core decides at a commit; the picking feed only marked the rows after): the core answered those on boxes, so the TypeScript picker answered, correctly but as if the core had nothing. The cascades' feed now commits its meshes again when the kept set changes (`CoreMeshRows.keptVersion`), with a test. *Light lists a frame left behind could be taken by a later frame* (a Babylon frame that drew no clustered view, then a core frame that never prepared the feed): a draw now takes lists only in the frame they were made for or the next, with a test that failed first. *`writeOcclusionView` was exported and only its test called it:* moved into the test.
  - **Not changed, with reasons:** *LOD group rows could be allocated against an old host* if a host changed without detaching its feeds: a host detaches every feed when it is disposed (`CoreHost.dispose`), and a page has one. *Two clustered containers in one scene never use the core's lists* (each sees the other's rows and falls back): correct, silent; for the task that writes every light into table 14 (SM4). *`Assets`, `TextureAssets` and `RenderDiagnostics.draws` have no caller but tests:* built parts whose callers are C22 (the re-fetch) and gap G8 (the draw log's reader); they stay, listed here so neither is forgotten. *`render-page`'s `query_probe_ray_down` multiplies a count by a stride in 32 bits with no overflow check:* nothing loads the page module yet; for stage (w)'s W2.
- **Wave 5 in days (human-day figures from the reports, est.):** C25 0.5, C12 1.5, C13 1.5, C4a 2, C19 2, C8 3, B24 3, B7 3.5, B18 2, B23 3, B25 3, B26 2, C8b 2.5: **29.5 days**, against 36 planned for the eleven tasks (B26 and C8b were not planned: 4.5 days of the 29.5).

### Wave 6, before the timed runs (2026-12-25, the coordinator alone)

- **The smoke spec shows the lists ran** (gap G7's line): per sample, either the core built the lists (its module fetched, none of the engine's lines for a renderer or a World left to the TypeScript path) or the engine says the core lists nothing (the 3D playground: no LOD group). Exported Night City: the core's. 3 pass. **Its limit:** it rules out the fallbacks the engine warns of, not a silent one; a count of draws that came from the core's lists would be a public frame stat (a record), not added.
- **`E2E_RENDER_CORE=lists`** (`tests/e2e/fixtures.ts`): every page sets `extraction` and `casterFeed` through the public API the moment the engine publishes itself.
- **The browser suite, lists off:** 310 pass, 3 passed on their retry (`graphics.spec.ts:41`, `shadergraph.spec.ts:208`, `three-d.spec.ts:252`), 2 skipped; 7.2 minutes.
- **The browser suite, lists forced on:** 303 pass, 8 fail, 6.3 minutes. *Five are the forcing:* `render-core-device.spec.ts:114` (asserts the module is never fetched); three `sound-lab-touch` cases (assert a console with no warning; the "no LOD group" line); `render-core-lists.spec.ts:152` ("another renderer of this page has the render core"). *One is the known rich-text capture* (`ui-css.spec.ts:552`). *Two pass alone in both arms, 3 of 3:* `lod-fade.spec.ts:92` (watch list) and `selection.spec.ts:39`. Box selection: four cases, eight times each at the suite's three workers, twice an arm: 64 of 64 in each; the whole file four times over at the default worker count fails with the lists off too (2 of 24; 5 of 24 on); its code (`screenBounds`, `src/editor`) is unchanged since `master`. On the watch list.
- **What forcing does not cover: Play inside the editor.** With the switches on from the page's start, the scene view's renderer takes the page's one core and the game's World draws without it. The forced arm is the scene view and pages with one World (the player, exports). **One core host a page is now a condition of any default in the editor**, not only an open question.
- **The slow project, lists forced on:** 54 pass, 5 fail, 1 passed on retry, 14.3 minutes. **None is the lists':** `lighting.spec.ts:59` (HDR sky: no skybox pixels), `navsample.spec.ts:60` (the Nav overlay's outline), `render-bench.spec.ts` (`forest-thin`: triangles with 0 draw calls in the Stats readout), `techdemo-sample.spec.ts:146` (the credits' back button), `ui-css.spec.ts:717` (UI glyph images fail to load from blob URLs). Each fails alone with the lists off; on `master` (`7ddd39dab`); on the headless shell with FXC (`E2E_FXC=1`); with the HTTP cache on (`E2E_HTTP_CACHE=1`); **and four of them on `af6b14e42`, the commit before the render core's first (2026-12-23)** (`render-bench` not run there). They predate this build. **The slow project was not run whole at SM1's or SM2's exit** (only the slow smoke cases): a milestone's "whole browser suite" is both projects from now on. For the owner, as their own items; the Nav overlay is in the frozen navigation area.
- **B13's 2 GB run** (`budget_2gb`, release): pass. 2,550,984 drawables, 5,101,968 instances; tables 1,792 MiB by the layout rule, arena 256 MiB; the core holds 1,908.5 MiB in 29 blocks; 524,659 pages touched and read back; `frame_begin` 90.7 ms, touch 135.2 ms, plan 0.7 ms, the steady frame 1.8 ms with nothing grown.
- **A finding about B14's design.** The harness turns the lists off every 30 frames inside a page, and the core selects LOD only while it has run every frame (B23's rule): after the first "off" block the core arm takes the service's levels for the rest of the page. **The A/B times the core's lists, occlusion and light lists with the service's LOD, never the core's own selection**; starting a page with the switch on does not change that. The runs go as designed; the core's selection is timed apart and said so in the report. To regain step the core needs its LOD state seeded from the service's (no such write in revision 7: a revision 8 item, gap G9).

### The owner's cuts and option C (2026-12-25)

- **The cuts** ("Yes, apply those cuts and size the larger lever"): the plan's section 3. Wave 6 is now two timed rows, no default table, the browser suite and the report.
- **The first timed row, Night City at High** (Edge 159, the built player, 5 loads, 7,500 frames an arm, the lists toggled every 30 frames in one page, `cascades` held): CPU p50 16.95 ms with the TypeScript lists, 17.09 ms with the core's (+0.10 ms, runs −0.21 to +0.18, sd 0.17: within noise); list building p50 4.42 against 5.27 ms (+0.88 ms; mean-time +0.57 ms); GPU p50 14.17 against 14.18 ms; the same picture at four views (the core against TypeScript 0.08 to 0.86 levels, under TypeScript against itself). **Not faster: the row stays off.** The core arm follows the service's LOD levels here (the design finding above). The core draws a few more calls in three of the four captured views (447 against 441, 189 against 185, 62 against 58): the picture is equal, the cause not looked for.
- **The larger lever, sized** (a read-only Opus agent over `api-and-models.md` §11 and the plan; its task classes and citations spot-checked against the tables and ADR 0832; every figure an estimate): 540.5 raw days remain after SM3 (108 person-weeks; 182.5 calibrated). **Scaffolding for hybrid frames is 80.2 raw days, 178.75 calibrated (35.8 person-weeks), 19.6 % of what remains:** 46 raw days in tasks that are scaffolding only (C11a, C20, C21, C23, C28, C29, C30, C11b, D30, D25, D28, the gates of d1 to d3), 34.2 as the judged share of mixed tasks (C7a 50 %, C9 67 %, C17 60 %, C22 50 %, C24 33 %, C16 30 %, C7b 50 %, D23 65 %, D14 25 %, D29 50 %, W10 67 %). By stage, calibrated: c1 48.25, c2 43.0, (w) 3.5, d1 29.75, d2 11.5, d3 30.25, d4 12.5. Options, net of a whole-frame harness (14 to 26 days) and a cut-over allowance (15 to 50): **C, no further hand-over, 103 to 140 days (20.6 to 28 person-weeks)**; B, c1 as planned then one cut-over, 64.5 to 96.5; B2, c1 and c2 hybrid, 40 to 63.5. Sensitivities: the mixed shares (±41 days); the class I factor (the scaffolding is 153 days at 2.0, 243 at 3.75); actuals since the proof run near raw days, which makes every calibrated figure about 1.6 times high; the added work is a guess. A further 97 days at most if class I work beside Babylon's leftovers becomes class R (unproven).
- **The owner chose C** ("I still want full migration to our renderer. I just don't want to waste time unnecessarily"; then "I see, yes. Switch to c"). **ADR 0834**, accepted: the core's frame is built whole behind `Graphics.renderCore.frame`, checked against Babylon by captured pictures, cut over once a row at a time; a basic colour pass early; the worker no longer waits; B19 and B14's full table withdrawn; ADR 0832 partly superseded. **The re-plan of SM4 on is the next planning task, after SM3's merge.** It closes two of the open owner items: device loss recovery (the core's alone in its own frame) and the default table.

## Milestone SM3's exit (2026-12-25, no agents running)

- **The second timed row, the tech demo at High** (Edge 159, 5 loads, 7,500 frames an arm): CPU p50 12.36 ms with the TypeScript lists, 13.91 ms with the core's (**+1.63 ms**, runs +1.42 to +1.78, sd 0.16); list building p50 0.80 against 2.13 ms; GPU p50 13.48 against 13.50 ms; the same picture at four views. **Slower: off.** The design expected −1.4 ms on Night City and −0.3 ms on the tech demo (`architecture.md` §11.1); the proof's lists alone had saved about 1.1 ms on Night City. What waves 4 and 5 added to the core's frame (LOD, occlusion, light lists) runs beside the TypeScript passes it will replace, and costs about what the lists saved. Both rows' reports and results: `docs/design/0827-render-core/stage-b-data/`.
- **The checks, on `5f40b1a60` and the commits after it (documents only):** `npm run typecheck` exit 0; **`npm test`: 2,006 files, 19,971 tests pass, 8 skipped, 1 todo, 0 failures**; `cargo test --workspace --locked` in `native/render`: 507 pass, 0 fail, 1 ignored (the 2 GB run, run apart: pass); `node native/render/build.mjs --check`: hash ok (the core's module 586,632 bytes, the page's 49,772); `npm run build` exit 0 (before the timed rows; no source changed since).
- **The browser suite (sources as at the exit):** the regular project **310 pass, 3 on their retry, 2 skipped, 7.2 minutes**; the slow project **52 pass, 5 fail, 1 on its retry, 5 not run (the render bench's later scenes after `forest-thin` failed), 7.7 minutes**. The five are the ones that fail on `af6b14e42`, before this build. With the lists forced on: above.
- **SM3's exit criteria, as the owner's cuts and ADR 0834 leave them:** B14's two rows read (both off); B13's 2 GB run passes; no Babylon import under `src/plugins/**` but audio (`pluginBackendImports.test.ts`, in the unit suite); every switch off by default and the core's module never fetched then (`render-core-device.spec.ts:114`); B19's table withdrawn (ADR 0834, decision 6); the report to the owner made in the conversation. **O-1** (the owner's item at SM3) is overtaken by ADR 0834.
- **Last gap audit:** no test skipped, ignored or marked todo was added since SM2. Deferred, each with a home: the loss-recovery `fixme` (the core's alone now, ADR 0834 decision 8); the aarch64 arm of C14's tests (O-3); G7, G8 and G9; layout revision 8's items; built parts with no caller yet (the pipeline manager, texture assets and the memory report, the null device's draw log, the page-side module).
- **Days (human-day figures, est.):** wave 4 in its own entry; wave 5 29.5 against 36 planned; wave 6, the coordinator's: about 2 against 5 planned (the cuts took the table and B19 out; half a day went on the slow project's five failures, which were not this build's).
- **For the owner, still open:** the five slow-project failures as their own items (the Nav overlay one is in the frozen navigation area); the UI rich-text capture (`ui-css.spec.ts:552`); O-2 (two WebView2 apps freezing each other) and O-3 (an aarch64 machine); whether agents' commits need one trailer. **Closed by ADR 0834:** the device-loss recovery approach, one core host a page before a hybrid default, the default table.
- **Watch list, carried:** `graphics.spec.ts:41`, `shadergraph.spec.ts:208`, `three-d.spec.ts:252`, `lod-fade.spec.ts:92`, `selection.spec.ts:39` under heavy parallel load, `upscaling.spec.ts:114`, `tilemap.spec.ts:147`, `render-bench`'s `forest-auto`, `lightingVirtualSteadyFrame`, the audio capture worker test, `WorldPartition.test.ts`'s HLOD case.

## Lessons

- **Baseline every project of the browser suite before a milestone, not only the one run most.** The slow project had five failures from before the build; found at the third milestone's exit, they cost half a day to show they were not ours.
- **A gate's harness must be read against the rules built since it was written.** B14's toggle every 30 frames met B23's in-step rule and silently measured another path.

- **A task that builds a part nothing calls yet must name who wires it.** B12, C3 and T4r each ended "not wired": right for the split, but the wiring then belongs to no task unless the coordinator writes it into the next page at the merge.

- **A new export is a single-writer edit.** Every wasm export is listed in `render-abi/src/exports.rs`, and the built
  module's test compares the list with the module. Declare a wave's exports with stub bodies before the wave.
- **A declaration made ahead of its body needs the body's stub in the same wave,** or a test of the built module fails
  for a wave (B1's `seam_texture_release`).
- **A declared export needs the generated file, so only the coordinator can add one.** Wave briefs say: name the
  export, its arguments and class in the report; do not add it.
- **A spec that imports a tool module needs its `.d.mts`** beside the module: the build's typecheck covers
  `tests/e2e`, and `npx tsc --noEmit` alone does not. Run `npm run typecheck` after adding a spec.
- **A heavy sample does not start in the editor's Play inside a spec's time:** use the exported game for Night City.
- **A check that compares a committed text file compares lines, not bytes:** a Windows checkout holds it with CRLF.
- **A task that moves a plugin onto the interface merges after the task that routes the product through it** (A4
  after A2), even when its own tests pass.
- **A layout task finds what no task owns** (the scene holding its new tables). Ask every lead for "what no task
  owns" in its report.
- **A struct the glue grows breaks whoever destructures it whole.** Glue code matches `Instance { core, device, .. }`.
- **"Throws until task X" lists are a hotspot:** `hostSurface.test.ts` was edited at five merges. Each task's brief
  should say the coordinator removes its lines, and the test should fail by naming the task (it does).
- **Sonnet carried B11 and B15 well** (a bounded file, a written layout, tests against laid-out bytes): 4.5 human-days
  for 6 planned, and B11 found a real defect in the ring reader.
- **A fake of an interface is a caller of it.** Two tests with hand-written fakes (a surface, a core host) broke at wave end because the agents ran only their own files. A brief that renames or grows an interface says: grep `src/**/*.test.ts` for fakes of it and run those files.
- **`cargo fmt --all` reformats files no task touched** (and so changes the source hash): format only the files edited.
- **A staged rename blocks an unrelated merge** ("local changes would be overwritten"): commit coordinator follow-ups before the next merge.
- **Agents sign with their own model's trailer** whatever the brief says; that is accurate, so briefs no longer give a trailer.
- **Every agent's worktree started on a stale commit** this wave; "branch from the base named here" in the brief caught it each time.
- **Parallel tasks that all extend one guard test conflict three ways.** Give the guard a data table each task appends one line to, fixed before the wave, or let one task own it.
- **A lead told to revert sources for "fails before" may reach for `git stash`** (A5 did; the shared stack was intact). Briefs say: never `git stash`; use `git checkout <base> -- <files>` and restore.
- **The plugin migrations came in at 5.25 days against 11 planned (A5 to A7):** A3's built-in facade made most of them one line. Estimates for "move X onto an adapter that exists" should be a day each.
- **"Clean on the last milestone's commit" is one run, not a rate.** The baseline's 0 flaky made a timing race look like a regression; the reproducer run six times on the old commit showed it there too. Before bisecting a flaky failure, measure its rate on the baseline with the reproducer, not with one suite run.
- **Bisect a race with a reproducer and several runs a commit, not with the whole suite:** suite runs mixed three unrelated failures into every step and pointed at the wrong half twice.
- **A counter of the page's own (`requestAnimationFrame` ticks, a process's CPU time) tells a stalled browser from a slow engine in one run.** That was the step that turned "stalls" into "every GPU process idle".
- **A brief must not tell an agent to stop when `node_modules` is missing:** a worktree resolves it from the parent checkout. And agents' worktrees resolve to the main checkout's `node_modules`, which lacks this branch's Babylon patch, so tests that make a `BabylonRenderer` are the coordinator's on the merged result.
- **A diagnostic spec left in `tests/e2e` is picked up by the next suite run:** keep them in the scratch directory and copy them in for the run.
- **A fuzz test with one fixed seed tests one path.** A layout change moved what seed 99 draws and found a defect two waves old. Fuzz tests loop over several seeds.
- **A picture spec passes on a path that never ran.** The smoke spec's playground cases compare a picture with the lists "on" in a World where the lists cannot run. A spec of a switch asserts through a public number that the switched path ran (here `Graphics.frameStats.coreSeamMs` above 0 for the cascades), before it compares pictures.
- **Find why a path is idle with counters, not once-only warnings:** five browser runs of guesses, then one run with a count at each early return named the cause.
- **Briefs forbid links to another checkout's `node_modules`.** Before removing an agent's worktree, check for a junction (`Get-Item … LinkType`) and delete the link itself, never recursively.
- **A fallback that is silent hides a path that never runs, twice now** (C2's picture spec on a World with no lists; B24's light lists that never matched a camera). A test of a path with a fallback uses the product's own keys and objects (the real camera, the real view key), not a rig that hands the path what it expects; and the first browser run of the path reads a public number that only the path moves.
