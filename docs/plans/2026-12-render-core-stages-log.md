# Render core, the stages after the proof: the build log

The log of [the plan](2026-12-render-core-stages.md). Newest section last. Human-day equivalents are estimates.

## Owner decisions (quoted where they bind a brief)

- 2026-12-24, on the twelve decisions of ADR 0832: "I agree with your recommendations".
- 2026-12-24, model tiers: "Fable should be used for long term coordination, complex planning, or highly complicated
  implementation. Opus should be the default for most agents, and haiku or sonnet should be for simple code
  implementation, lookups, or questions".
- Standing: each milestone is merged to local `master` when its checks pass; nothing is pushed; browser specs run at
  milestone end; "unless it's a significant slowdown, we should always prefer simd"; no quality traded for speed.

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

## Lessons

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
