# Render core stages: wave 5

Eleven tasks: the plan's eight (§10: B7, B18, C4a, C8, C12, C13, C19, C25) and three that close gap G6 (plan §12:
B23, B24, B25). Each is one agent in its own worktree. **First batch:** B7, B24, C4a, C8, C12, C13, C19, C25.
**After B7 merges:** B23 and B25 (they write drawable columns in files B7 holds), and B18.

## First, read, rules, checks, report

As [the wave 4 page](2026-12-render-core-stages-wave4.md)'s first section (which points at the wave 3 page's "First",
"Read before you write", "Rules", "Checks you run" and "Report"), with these changes:

- **Read the log's "Wave 4" sections** (search it for your task's id and for the tasks you build on): each says what
  a task left and for whom.
- **You may run `npm ci` in your worktree** if a check cannot find a package (`node native/render/build.mjs` needs
  `binaryen`); it costs about 1 GB, so remove `node_modules` before your last commit if you made it. Never link or
  junction to another checkout's.
- **Layout revision 7 stays frozen.** `render-abi/**` and `abi.generated.ts` are read, never edited (C19 writes tests
  and a document, not declarations). A record or export you need: a `repr(C)` struct in your own module with its
  stride as a constant, the exact declaration in your report; revision 8 takes it.
- **`CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `flags.ts`, `BabylonRenderer.ts`, `Graphics.ts`,
  `render-wasm/src/lib.rs`, `render-core/src/{lib,frame}.rs`, `native/render/build.mjs`, `package.json` and `docs/**`
  are the coordinator's.** A line you need there goes in your report as exact text, with where it goes; build and
  test against a local copy of the line if you must, and do not commit it.
- **No new `Graphics.renderCore` switch** (ADR 0829's set is the owner's). What you make the product's path is behind
  `extraction` unless your section says otherwise, and with every switch off a game is unchanged.
- **A part you build that nothing calls yet:** say in your report who should call it and the exact call.
- At most four Rust builds run at once on this machine: build only your own crate's tests where you can
  (`cargo test -p <crate>`), and the workspace once before you report. Run `cargo clean` before your last commit.

## What wave 4 left for you

- **`Transforms.writeWorld(handle, localToWorld: Float64Array, from)` and `setOrigin(origin)` are built and not
  called** (B12): the mesh feature still passes the f32 matrix through `write`. **B7 wires the feature**; the
  coordinator adds `this.transforms.setOrigin(settings.renderOrigin)` to `CoreHost.beginFrame` at B7's merge.
- **`GpuContext` is built and not used** (C3, `render-core/src/gpu/`): pools, the bind-group cache, labels,
  `collect(device, KEEP_FRAMES)`. The cascades' pass still makes its own objects. **C4a makes what it makes through
  the context**; the null device logs no labels (**C12**).
- **Drawable rows carry `occlusion_role`; `occluder` is always 0 and `lod_group` is not written** (B3): the page has
  no handles or log for table 19 and the group's values are private to `VisibilityService`. **B23 and B25.**
- **Queries work on kept triangles only where a mesh's bytes reached the core**, which today is the cascades' feed
  alone (B10): with `extraction` alone every hit is a box hit and the TypeScript picker answers. **C8.**
- **The palette arena is built and not called** (B8): for milestone SM4, not this wave.
- **The group call** (C2): see the log's C2 entry for the loss path C8 and C13 read.
- **A World with no LOD group runs none of the core's lists** (gap G7, plan §12): no `VisibilityService`, so the mesh
  feature's `prepareViews` is never called. Test and reason about lists with a World that has an `engine.LODGroup`.
- **Seam T13 is merged:** the log's T13 entry has the calls (`reserve`, `alloc`, `markWritten`, `requestStages`).

## What the first batch left for the second (B23, B25, B18)

- **B7 is merged** (the log's B7 entry): mesh rows take the World's doubles through `host.transforms.writeWorld`
  (`RowSource.worldMatrix`), the host calls `setOrigin` in `beginFrame`, and the feed reads `batch_written`'s runs.
- **B23 and B25 both edit `babylon/coreMeshRows.ts`**, B23 the `lod_group` column and B25 the `occluder` column, at
  the same time in separate worktrees: keep each edit small and beside the column's own write, add no shared helper,
  reorder nothing, and say in your report exactly which lines of that file you changed.
- **B24 is merged:** `LightWriter.ts` is the pattern for a writer of a T13 table (request the stage, reserve, alloc,
  `markWritten`, read the block in place); `clusteredLightCulling.ts` is not yours.
- **C8 is merged and not wired:** `assetsMeshes.ts` (`PickingGeometryFeed`); nothing of the second batch calls it.
- **C12 is merged:** the null device's log (`device.log().made_of(kind)`, `draws()`) is there for a Rust test.
- **Base:** the integration branch's head at launch, given in your launch message, not `a1b516124`.

## B26: the occlusion stage is asked for (Opus), gap G6. After B23 and B25

Branch `stages/b26-occlusion-wired`. B25 built `core/Occluders.ts` (`request`, `prepare`, `flush`, `occlusionTier`,
`writeOcclusionView`, `read`, `occluded`) and nothing calls `request`, `occlusionTier` or `writeOcclusionView`; B23's
`coreViewRows` sets `OCCLUDE` from the view and writes each view row's matrices. Read the log's B23, B24 and B25
entries first.

- **Yours:** `babylon/coreViewRows.ts`, `babylon/coreMeshRows.ts` (all but the one line that sets `HAS_CPU_COPY`,
  which is C8b's, at the same time, in its own worktree: do not touch it), `babylon/meshes.ts`,
  `babylon/clusteredLightCulling.ts` and their tests; `visibility/service.ts` and `visibility/occlusion/**` for
  readers only (no behaviour change).
- **Build:** with `extraction` on, in a World whose tier occludes, the mesh feed asks for the `OCCLUSION` stage and
  gives the tier's fields each frame (`occluders.request(host)`, `occlusionTier(...)`, before `occluders.prepare`),
  and each occluding view's inputs are written (`writeOcclusionView`), so the core leaves out of a view's lists what
  its own occlusion hides. **The TypeScript occlusion pass keeps running** (other features read what it hides, and it
  is the off arm): do not stop it; say in your report what would have to change for it to step aside (stage (c)).
  Remove `CoreLights.writeMatrices` and its use in `clusteredLightCulling.ts` (B23's `coreViewRows.write` writes
  `view_matrix` and `projection` for every view row), keeping the rule that a camera with no view row draws on the
  TypeScript culling.
- **Acceptance:** with `extraction` off nothing changes; with it on, over one seeded walk in a World with LOD groups,
  occluders and clustered lights, the lists Babylon draws equal the switch-off run's frame for frame (a test at the
  feed's interface, as `coreBatchFeed.test.ts`'s 80-frame case), and the test shows the core's occlusion ran (a
  public number or a result the core alone gives, not an internal read); B24's and B23's tests still pass.

## C8b: C8's assets are offered to the host (Opus). After B7

Branch `stages/c8b-assets-wired`. C8 built `core/assetsMeshes.ts` (`MeshAssets`, `PickingGeometryFeed`) and nothing
offers it. Read the log's C8 entry and wave 4's review entry (the idle-host pick) first.

- **Yours:** `babylon/coreFeeds.ts`, `core/assets*.ts` and their tests, the one line of `babylon/coreMeshRows.ts`
  that sets `HAS_CPU_COPY` (B26 edits the rest of that file at the same time: touch nothing else in it, and say
  which line you changed), `src/engine/tests/babylonEditorCorePicking.test.ts`, and in Rust
  `render-core/src/passes/geometry.rs` with the `mesh_commit` export in `render-wasm/src/lib.rs` (granted for this
  task: that function only).
- **Build:** the mesh feed offers `PickingGeometryFeed` with `extraction` on, so with `extraction` alone a mesh kept
  for picking reaches the core's geometry store. **The residency rule:** where the editor picks (the renderer's
  editor context is in use) every mesh is `keptForPicking`; in a game no mesh is kept and the feed sends nothing.
  `HAS_CPU_COPY` follows residency on the cascades' path too. **`mesh_commit` with no device gives the staged room
  back** (`Geometry::unstage`), after you have checked that the cascades' own upload (`babylon/casterGeometry.ts`)
  never commits before its device and then counts on the staged bytes; if it does, say so and leave the bytes.
- **Acceptance:** with `extraction` off nothing changes; with `extraction` alone in the editor's picking, a ray at a
  small mesh behind another's box is answered by the core on triangles (through `editorViewport`'s pick, in
  `babylonEditorCorePicking.test.ts`); **an idle host answers no pick** (the test wave 4's review asked for: a host
  kept with every switch off, holding its last frame's rows); a Rust test shows a commit with no device leaves
  nothing staged (a later commit with a device has nothing to send).

## T13, the seam before the wave: the page's handles for the light and LOD group tables (Opus)

Branch `stages/t13-row-tables`. **For this task alone `CoreHost.ts`, `CoreMemory.ts`, `Handles.ts`, `MeshWriter.ts`
and `hostSurface.test.ts` are yours** (no other agent edits them while you run). The core hands out handles for
every row table that declares dirty groups (`render-core/src/scene/mod.rs`, `row_slot`): among them table 14
(`Light`) and table 19 (`LodGroup`, revision 7). The page's supply knows ids 1 to 5 only (`RowTableId`,
`Handles.ts`'s `ROW_TABLES`, `CoreHost.ts`'s `ROW_FIELDS`, `CoreMemory`'s logs and `takeStale`).

- **Build:** the supply, the logs, `reserve`, `alloc`, `allocRun`, `free`, `takeStale` and the capacities written at
  `frame_begin` work for tables 14 and 19 as they do for 1 to 5 (`FrameCapacities.lights` as the layout names it;
  `lodGroups` exists and is 0 unless asked: a table nobody allocates from costs no row beyond row 0 and no pool
  refill). The ids are a list in one place, not a count. And **one way for a feed to ask for a stage this frame**:
  the host ORs into `FrameSettings.flags` the stage bits (`LOD_SELECT`, `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`)
  that feeds asked for since the last `beginFrame`, only while `extraction` is on; nothing asks yet, so the flags a
  game sends are what they are today (a test).
- **Acceptance:** a handle of table 14 and of table 19 is allocated, written, logged, freed and its row reused two
  frames later, through `CoreHost` and the built module (tests beside `Handles`'s); every existing test of the host
  passes unchanged; with nothing allocated from 14 or 19 the capacities and calls of a frame are byte for byte what
  they were (a test that records `frame_begin`'s argument block); per frame nothing is allocated.
- **Checks:** the TypeScript set, with `npx vitest run src/engine/render/core src/engine/render/babylon/core
  src/engine/tests/renderCore src/engine/tests/reserveObjects`. No Rust change is expected: if the core lacks
  something, report it as exact text.

## B7: the lists feed every batch (Opus)

Branch `stages/b7-lists`. Design row B7 as revised (the TypeScript builders are **kept** as the off arm; nothing is
deleted) and the parity list B3 pinned (`babylon/coreRowsParity.test.ts`). The proof's `coreBatchFeed.ts` already
feeds steady thin batches and re-points thin-instance buffers after growth. You make **every batch kind the parity
list names and the quads** read the core's lists with `extraction` on, upload only what changed, and wire the
origin-relative transforms.

- **Yours:** `babylon/meshBatches.ts`, `meshes.ts`, `coreBatchFeed.ts`, `coreMeshRows.ts`, `coreFeeds.ts` (not its
  default table: B19's), `quadBatches.ts`, `render-wasm/src/exports/lists.rs` (`batch_writes`, `batch_written`: the
  bodies; revision 7's specification §2 gives them), `render-core/src/batch/**` only if an export needs a reader there.
- **Build:** (1) each batch kind of the parity list drawn from the core's lists, the picture as the TypeScript
  builders'; (2) `batch_writes`/`batch_written` filled and the feed uploading only the written runs of each stream
  (B6b built the runs); (3) the mesh feature calls `host.transforms.writeWorld` with `World`'s doubles in place of
  the f32 matrix, so a large world is exact; (4) a forced growth mid-run keeps every buffer pointed right.
- **Acceptance (the design's):** with `extraction` off nothing changes; with it on, the lists the feed hands Babylon
  equal the TypeScript builders' for every parity item (tests through the feed's own interface, as
  `coreBatchFeed.test.ts`); writes are proportional to changes (a still scene uploads nothing after the first frame);
  a forced growth keeps the picture (the feed's buffers re-pointed: a test). The browser run is the coordinator's:
  say which specs to run with the switch forced on.
- **Also yours (gap G7):** with `extraction` on in a World that has no visibility service, the host warns "its feed is
  not built (task P5)", which is false. Say once, in its own words, that this World lists nothing in the core because
  it has no LOD group; change nothing else about such a World.
- **Checks:** the Rust set and the TypeScript set, with `npx vitest run src/engine/render/core
  src/engine/render/babylon/core src/engine/render/babylon/meshes src/engine/render/babylon/meshBatches
  src/engine/render/babylon/batchOracle src/engine/tests/renderCore`.

## B24: the light writer and the core's light lists (Opus), gap G6

Branch `stages/b24-lights`. B9 built `render-core/src/lights/` (light lists, the cluster grid, fog values, probe
lookup) equal to `clusteredLightCulling.ts` and `fog.ts`; nothing writes lights into the core or reads its lists.

- **Yours:** `src/engine/render/core/LightWriter.ts` (new), `render-wasm/src/exports/lights.rs` (`lights_block`: its
  body, revision 7's specification §2), `babylon/clusteredLightCulling.ts`, `manyLightsFeed.ts`, and the call of
  `cullClusteredLights` in `babylon/lighting.ts` (that hunk only).
- **Build:** the page writes each light's row (the layout's light table and its flags) through `LightWriter`, asks
  for the `LIGHTS` stage the way seam T13 built (the log's T13 entry; table 14's handles are T13's too); with
  `extraction` on, the clustered buffers and the many-lights feed are filled from `lights_block`'s columns in place
  of the TypeScript culling, which stays as the off arm.
- **Acceptance:** with `extraction` off nothing changes; with it on, the buffers handed to Babylon equal the
  TypeScript culling's on seeded scenes (a test at the feed's interface; B9's vectors are the cases); a frame's read
  allocates nothing; a light added, moved or removed is in the lists the same frame.
- **Checks:** the Rust set and the TypeScript set, with `npx vitest run src/engine/render/core
  src/engine/render/babylon/clusteredLight src/engine/render/babylon/manyLights`.

## B23: the core's LOD selection feeds the lists (Opus), gap G6. After B7

Branch `stages/b23-lod`. B4 built `render-core/src/lod/` (selection, hysteresis, fades) equal to the TypeScript's;
revision 7 declared table 19 (`LodGroup`), table 20 (`ViewParams`), `FRAME_FLAGS.LOD_SELECT` and the drawable's
`lod_group`. Seam T13 gave the page handles and a log for table 19 and the way to ask for a stage (the log's T13 entry).

- **Yours:** `src/engine/render/core/LodWriter.ts` (new), `babylon/coreMeshRows.ts` and `meshes.ts` (the `lod_group`
  column only), `babylon/coreViewRows.ts` (table 20's rows), `src/engine/render/visibility/service.ts` (a reader of a
  member's group and the group's values: no behaviour change).
- **Acceptance:** with `extraction` off nothing changes; with it on, the levels the core's lists use equal
  `VisibilityService`'s selection for every view over a seeded walk (hysteresis and crossfades included; a test
  through the host: write, plan, read the lists); a group changed is selected anew the same frame.
- **Also yours (found by B24, merged):** `coreViewRows.write` writes each view row's `view_matrix` and `projection`
  from its camera on every path (today only the planned path does; the lights stage reads them). B24's feed
  (`clusteredLightCulling.ts`, `CoreLights.writeMatrices`) writes them itself for the cameras it saw: leave that file
  alone and say in your report that its own writes can go, with the line that removes them.

## B25: the occluders reach the core (Opus), gap G6. After B7

Branch `stages/b25-occlusion`. B5 built `render-core/src/occlusion/` (linking `vis-raster`) equal to
`native/visibility`'s output; revision 7 declared `occlusion_geometry`, `occlusion_occluder`, `occlusion_block`,
the drawable's `occluder` and `FRAME_FLAGS.OCCLUSION`.

- **Yours:** `render-wasm/src/exports/occlusion.rs` (the three bodies), `src/engine/render/core/Occluders.ts` (new),
  `babylon/coreMeshRows.ts` (the `occluder` column only), and the file under `src/engine/render/visibility/occlusion/`
  that registers occluder geometry today (read; a reader added if you need one). `native/visibility/**` is read only.
- **Acceptance:** with `extraction` off nothing changes; with it on, the drawables the core leaves out of a view's
  lists equal the TypeScript path's occluded set on seeded scenes (B5's vectors are the cases); an occluder added or
  moved is used the same frame.

## C4a: the pipeline manager (Opus)

Branch `stages/c4a-pipelines`. Design row C4a, `api-and-models.md` (search "Draws whose pipeline is not ready"; `pipeline_request` in §5.1) and
`architecture.md` §5's row "Pipelines started a frame" (2; 1 after a frame gap over 100 ms; back to 2 after 30
frames under 40 ms): async pipeline creation, key dedupe, the fallback material while one compiles. `render-core/src/pipeline/` is a stub stage (timer slot 5).

- **Yours:** `render-core/src/pipeline/**`, `render-wgpu/src/**`, `render-null/src/**` only for the calls the trait
  already has (C12 owns its draw log: tell it nothing, report what you need). The device trait
  (`render-device/src/lib.rs`): a change is reported as exact text unless C2's log entry says the trait is free.
- **Acceptance (the design's):** no gap over 250 ms at 400 shaders (a test on the null device with a clock you
  pass in: creation is spread two a frame, a key asked twice is made once, a draw whose pipeline is not ready uses
  the fallback and is counted); what the manager makes goes through `GpuContext` with a label.

## C8: asset upload (Opus)

Branch `stages/c8-assets`. Design row C8 and §5.4: meshes and textures uploaded through the core, the kept-copy
flags (`gpuOnly`, `keptForPicking`, `kept`) and re-fetch handles; the GPU memory report.

- **Yours:** new files `src/engine/render/core/assets*.ts` and their tests (meshes go up today through `CoreHost.meshAlloc` and `meshCommit`, textures through `ImportSlots.ts`: you build on both and edit neither; name your files first). **Also:** with `extraction`
  alone a mesh marked `keptForPicking` reaches the core's geometry store (B10's hooks in `mesh_alloc` and
  `mesh_commit` are in place), so the editor's picking is answered on triangles.
- **Acceptance (the design's):** the GPU memory report equals what was uploaded; a mesh's kept copy is there for a
  query and gone when its flag says `gpuOnly`; **a device loss re-fetches textures: show the re-fetch asked for and
  counted** (recovery itself is C22's).

## C12: the null device's draw log (Opus)

Branch `stages/c12-null`. Design row C12: `render-null` logs every draw and every object made, with its label;
`diagnostics().draws` reads it; a first group of tests moves off Babylon's NullEngine.

- **Yours:** `native/render/crates/render-null/**`, the `diagnostics().draws` reader in
  `src/engine/render/RenderSurface.ts` (that hunk only), and the test files you move (name them first).
- **Acceptance (the design's):** a first test group asserts on the draw log instead of NullEngine; C3's label test
  passes on the null device itself, without its recording wrapper.

## C13: `Graphics.deviceState` (Opus)

Branch `stages/c13-device-state`. Record 0833, accepted: read its Decision, all six points; build exactly that.

- **Yours:** a new module beside `Graphics.ts` that holds the state and its sources (name it first); the exact
  lines for `Graphics.ts` and the public index go in your report (the coordinator applies them); tests through
  `Graphics` itself, with those lines applied locally.
- **Acceptance (the record's point 6):** a device destroyed on purpose reads `"lost"`; three refused requests read
  `"unavailable"`; with no surface it reads `"ready"`; previews do not change it; no renderer type in it. **`"lost"`
  then `"ready"` cannot be shown on Babylon today** (the rules): show it on the core host's owner (C1's
  `DeviceOwner`), and say what is not shown.
- **Also yours:** the owner counts its devices' failures (`DeviceProvider.failures`, C2). Nothing reads the count.
  Say in your report where it should be read (the record's state, the host's diagnostics, or nowhere) and why; add no
  public member the record does not name.

## C19: revision 7 in the generator's tests, and `layouts.md` (Opus)

Branch `stages/c19-layouts`. Design row C19: layout tests for every revision 7 addition
([the specification](2026-12-render-core-stages-rev7.md) §1 lists 66) and `layouts.md` written from the layout.

- **Yours:** new test files under `native/render/crates/render-abi/tests/` and `native/common/wire` (tests only),
  and the text of `docs/design/0827-render-core/layouts.md` as a file under `native/render/` that the coordinator
  moves. **`ABI_VERSION` is not yours to change.**
- **Acceptance:** each of the 66 additions has a layout test (offset, stride, flag value) that fails if it moves.

## C25: can wgpu's web backend hand a core-made buffer to Babylon (Sonnet)

Branch `stages/c25-finding`. Design row C25 (CR-A18, R51). **You edit no product file.** Read `render-wgpu`, the
pinned wgpu fork's web backend (in `~/.cargo` or the fork's checkout the workspace patches in) and Babylon's buffer
wrappers; answer in a markdown file under `native/render/` (the coordinator moves it into the log): can a
`GPUBuffer` the core made be given to Babylon as a vertex or uniform buffer through the web backend as it is; if
not, what the raw backend would need. Cite file and line for each claim.

## B18: the page-side module's build (Opus). After B7

Branch `stages/b18-page-module`. Design row B18: a wasm target of `render-plan` (the views and the queries) that
links no GPU crate, its size recorded.

- **Yours:** `native/render/crates/render-plan/**` and a new crate for the target if one is needed (name it first);
  the `build.mjs` change as exact text.
- **Acceptance (the design's):** it builds without `render-wgpu` and `render-device` (a test reads the dependency
  tree); its queries equal the core's on seeded cases (B10's vectors).
