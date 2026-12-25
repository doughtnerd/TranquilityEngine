# Render core: layout revision 7 (seam T10)

The specification of layout revision 7 of the render core's boundary (`native/render/crates/render-abi`), written
before the code by seam T10 ([its brief](2026-12-render-core-stages-t10.md)) and kept true as it was built. Wave 4's
briefs point here. It is the union of `api-and-models.md` §4.5's revision 7 table (the group call, as its second
pass left it), the inputs the stages listed in [the build log](2026-12-render-core-stages-log.md) ("For revision 7"),
what the page-side tasks listed, and the log's corrections to `tables.rs`.

**Additive only.** Every table column, record field, flag bit, constant and export of revision 6 keeps its name, type,
place and index. New columns go after a table's last; new record fields after a record's last, or into its reserved
words (as revision 6 did), so no field before moves; new bits take free bits. A field nobody fills is zero, and zero
always means what the stage does when the host says nothing. `ABI_VERSION` changes (it hashes names, types and order),
so no module built for revision 6 is read as revision 7.

## 1. The additions

Writer: **TS** the host (the page), **core** the render core. "Read by" names the stage or task that reads it.

### 1.1 The group call (§4.5's revision 7 table; tasks C2, C7a, C17, C21)

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 1 | export | `execute_group(group: u32) -> u32` (§2) | | host | core (C2) |
| 2 | export | `seam_masks_ptr() -> u32` (§2) | | | host (C2) |
| 3 | 8 pass | kinds 3 `local_spot`, 4 `local_point_face`, 5 `cache_restore`, 6 `cache_save` (kind 2 `cascade` stays) | u8 values | TS | core |
| 4 | 8 pass | columns `target_slot`, `target_layer`, `source_slot`, `source_layer`: the import slot and array layer the pass draws into, and (kinds 5, 6) copies from | u16 ×4 | TS | the group's passes |
| 5 | 8 pass | column `load_mask`: bit 0 depth, bits 1 to 6 colour targets; 1 load, 0 clear | u8 | TS | the group's passes |
| 6 | 8 pass | column `group`: 0 none, `GROUP_DEPTH` (1) the depth group G1 | u8 | TS | `plan`, `execute_group` |
| 7 | 9 cascade view, read as **shadow view** | flags bit 4 `LOCAL_SPOT`, bit 5 `LOCAL_POINT` | bits | TS | the local passes |
| 8 | 9 cascade view | column `light_pos`: xyz the light's position (origin-relative metres), w its range (the point map's distance depth), after `light_dir` | f32×4 | TS | the local passes |
| 9 | `Diagnostics` | `seams_last_frame` (hand-over pairs this frame, R63), `group_passes_left_last_frame`: two of the four reserved words; two stay reserved | u32 | core | host, `diagnostics()` |
| 10 | status | `STATUS_PARTIAL` (9): the core decided, before encoding anything, that some chains not left could not be encoded; `done` names the rows it encoded (R62) | | core | host |
| 11 | constants | `GROUP_DEPTH` (1); `PASS_KIND_LOCAL_SPOT` (3), `PASS_KIND_LOCAL_POINT_FACE` (4), `PASS_KIND_CACHE_RESTORE` (5), `PASS_KIND_CACHE_SAVE` (6) | | | |
| 12 | rule | a group pass's `PassTime` record carries its pass row's `key_hash` as `pass_name` | | core | host (`passMs` key) |

**Not taken, by the design's second pass** (later than the plan's T10 row, so it wins): no `group_failures_total` in
the core (R62: the core never hears of a GPU-side failure; the host counts `groupFailures` in its own diagnostics
record) and no `seam_encode_us_last_frame` (R63: the host times its own `execute_group` call).

### 1.2 The stages' switches (log, "Stage inputs wait for revision 7")

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 13 | `FrameSettings.flags` | bit 6 `LOD_SELECT`: the core selects LOD (replaces `lod::set_selecting`) | bit | TS | `frame.rs` → `lod` |
| 14 | `FrameSettings.flags` | bit 7 `OCCLUSION`: the core occludes (replaces `occlusion::set_occluding`) | bit | TS | `frame.rs` → `occlusion` |
| 15 | `FrameSettings.flags` | bit 8 `LIGHTS`: the core builds the light lists (replaces `lights::set_lighting`) | bit | TS | `frame.rs` → `lights` |
| 16 | `FrameSettings.flags` | bit 9 `LOCAL_CASTERS`: the core lists the local lights' casters (replaces `casters::set_local_casters`) | bit | TS | `frame.rs` → `casters` |

### 1.3 LOD (task B4's list)

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 17 | **table 19 `LodGroup`** | a row table with handles, one dirty group `ALL` (as the light table): one row a `LODGroup`. Row 0 is "no group". `Drawable.lod_group` holds the group's **row** (its handle's index, not the handle) | table | TS | `lod` |
| 18 | 19 | `flags` (`lod_group_flags`: bit 0 `LIVE`) | u16 | TS | `lod` |
| 19 | 19 | `sphere`: world bounding sphere, origin-relative xyz, radius | f32×4 | TS | `lod` |
| 20 | 19 | `size`: the world size the height is taken of | f32 | TS | `lod` |
| 21 | 19 | `heights`: the transition heights, descending; entries from `count` on not read | f32×8 | TS | `lod` |
| 22 | 19 | `count`: levels, 1 to 8 | u8 | TS | `lod` |
| 23 | 19 | `force_level`: −1 chooses; `n ≥ 0` always draws level `n` | i16 | TS | `lod` |
| 24 | 19 | `fade_duration`: seconds a level change crossfades over; 0 snaps | f32 | TS | `lod` |
| 25 | 19 | `owner`: the ECS entity id | u32 | TS | editor |
| 26 | `Capacities` | `lod_groups`: rows of table 19 | u32 | TS | `frame_begin` (scene) |
| 27 | **table 20 `ViewParams`** | a list, one row a view row of table 7 (same row), `Capacities.views` rows, rewritten whole each frame: what the stages read of a camera in doubles, and what the view table has no room for (§3) | table | TS | `lod`, `occlusion`, `lights`, host |
| 28 | 20 | `eye`: the camera's position, origin-relative metres, in doubles. **One column for three asks**: B4's `position`, B5's `eye`, B9's "camera position" | f64×3 | TS | `lod`, `occlusion`, `lights` |
| 29 | 20 | `fov_y`: vertical field of view, radians, in doubles (the view table's `fov_y` is f32; B4 selects another level in f32) | f64 | TS | `lod` |
| 30 | 20 | `ortho_half_height`: half the view's height of an orthographic camera, metres | f64 | TS | `lod` |
| 31 | 20 | `near`, `far`: the planes in doubles (B5) | f64 ×2 | TS | `occlusion` |
| 32 | 20 | `sx`, `sy`: the projection's x and y scale, `cot(fovY/2)/aspect` and `cot(fovY/2)` (B5) | f64 ×2 | TS | `occlusion` |
| 33 | 20 | `level_offset`: levels coarser than the height chooses (a mirrored view: 1) | u8 | TS | `lod` |
| 34 | 20 | `lod_parent`: 0 the view selects for itself; `n` it takes view row `n − 1`'s levels (`levelsFrom: "parent"`); only an earlier row | u8 | TS | `lod` |
| 35 | 20 | `preview_group`: the scene view's previewed group row, 0 none; `preview_level`: the level it draws, −1 culled | u32, i16 | TS | `lod` |
| 36 | `View.flags` | bit 7 `TRANSIENT`: keeps no hysteresis and no fade (a probe face, a thumbnail); clear is B4's `persistent` | bit | TS | `lod` |
| 37 | `View.flags` | bit 8 `OCCLUDE`: the view asks for occlusion (`VisibilityView.occlusion`, perspective) | bit | TS | `occlusion` |
| 38 | `FrameSettings` | `lod_bias` (1: none), `shadow_distance` (metres LOD-culled groups keep casting at their coarsest level), in doubles | f64 ×2 | TS | `lod` |
| 39 | `FrameSettings` | `lod_first_level` | u8 | TS | `lod` |
| 40 | `FrameSettings` | `tier_flags` bit 0 `LOD_CROSSFADE` | bit | TS | `lod` |

The orthographic flag is the view table's `ORTHOGRAPHIC` (revision 6); the key is `key_hash`; the clock is
`FrameSettings.time`, into which the host writes `VisibilityService.now` (a rule, B4).

### 1.4 Occlusion (task B5's list)

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 41 | 1 drawable | column `occlusion_role`: one of `OCCLUSION_ROLE_*`, 0 `AUTO` | u8 | TS (group `FLAGS`) | `occlusion` |
| 42 | 1 drawable | column `occluder`: the occluder id (`occlusion_occluder`), 0 none | u32 | TS (group `FLAGS`) | `occlusion` |
| 43 | `Drawable.flags` | bit 15 `BOUNDS_PENDING`: its bounds are not known yet (`RendererBounds.hasLocal` false). Clear is B5's "bounds known", the stage's default | bit | TS | `occlusion` |
| 44 | `FrameSettings` | `occlusion_buffer` (`OCCLUSION_BUFFER_*`: 0 off, 1 low 256 × 128, 2 high 320 × 180), `occlusion_views`, `occluder_budget` (triangles a view, at most 200,000) | u8, u8, u32 | TS | `occlusion` |
| 45 | records | `OccluderGeometry` (kind 19), `Occluder` (kind 20): what the two exports below read (§2) | records | TS | `occlusion` |
| 46 | export | `occlusion_geometry(id, desc_ptr) -> u32`, `occlusion_occluder(id, desc_ptr) -> u32` (§2) | | host | `occlusion` |
| 47 | export | `occlusion_block(out_ptr) -> u32` (§2): `OcclusionOut` for the page, so `coreBatchFeed.sees` can read the core's occlusion (B6a) | | | host |

The view's position, planes and scales are table 20's (#28, #31, #32), its ask `View.flags` `OCCLUDE` (#37).

### 1.5 Lights and local casters (tasks B9 and C18)

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 48 | 20 | `layer_mask`: the layers the camera draws. **One column for two asks**: B16's view-row layer mask and B9's | u32 | TS (`plan_views`) | `lights`, host |
| 49 | `FrameSettings` | `tier_flags` bit 1 `CONTACT_SHADOWS`, bit 2 `COOKIES`, bit 3 `MANY_LIGHTS`: the tier's switches | bits | TS | `lights` |
| 50 | `FrameSettings` | `particle_quality` (`PARTICLE_QUALITY_*`: 0 high, 1 medium, 2 low; low applies four fog volumes) | u8 | TS | `lights` |
| 51 | `FrameSettings` | `fog_light`: rgb the light reaching the fog in the `lit` colour mode (0 to 1; all zero: none given, the colour stays constant); w one minus the camera's `IndoorFog` share (0: outside every zone) | f32×4 | TS | `lights` (fog) |
| 52 | export | `lights_block(which, out_ptr) -> u32` (§2), `which` one of `LIGHTS_BLOCK_*` | | | host |
| 53 | `Light.flags` | bit 6 `SHADOW_SPLIT`, bit 7 `SHADOW_CLUSTERS`, bit 8 `SHADOW_LEFT` (C18's `SPLIT`, `CLUSTERS`, `LEFT`) | bits | TS | `casters` (local) |
| 54 | 14 light | column `shadow_caster_budget`: the most instances one face list holds; 0 no limit | u32 | TS (group `ALL`) | `casters` (local) |
| 55 | export | `local_casters(out_ptr) -> u32` (§2) | | | host |
| 56 | constants | `LOCAL_FACE_STRIDE` (24), `LOCAL_RANGE_STRIDE` (12): the bytes of `render_core::casters::LocalFace` and `LocalRange` (`repr(C)`), whose blocks `local_casters` names | | | host |

C18's "pass kinds 3 and 4" are #3 and #11: declared once.

### 1.6 What the page-side tasks listed

| # | Where | Change | Type | Writer | Read by |
|---|---|---|---|---|---|
| 57 | 20 | `owner`: the ECS entity id of the camera's node (B16: "a layer-mask or owner column"; both are taken) | u32 | TS (`plan_views`) | host |
| 58 | 20 | `target_width`, `target_height`: the target's pixels (the canvas's or the render texture's): B11's `outputWidth/Height` | u16 ×2 | TS (`plan_views`) | host (`frameStats`) |
| 59 | `View.flags` | bit 9 `SCENE_POST`: the row's `post` is the scene view's (`planFrame()`'s scene post, ADR 0685), so the host turns depth of field and motion blur off for it (B16; today found through `key_hash`) | bit | TS (`plan_views`) | host |
| 60 | `FrameSettings` | `overlay_vertex_count`, `overlay_range_count`: rows of tables 17 and 18 filled this frame (B17) | u32 ×2 | TS | scene (packets) |
| 61 | `Diagnostics` | `shaders_made`: shader modules made, since start (B11's `shadersMade`), after `rows_live_high` | u32 | core | host |
| 62 | `Capacities` | `palette_joints`: joints the skin palette arena holds (B8; the arena's unit is the joint, `skin/mod.rs`) | u32 | TS | `skin` |
| 63 | export | `skin_palette_ptr() -> u32` (§2): the arena's address (B8) | | | host |
| 64 | `PlanSummary` | `stage_us_more`: microseconds of the stages `stage_us` has no slot for, by index: 0 occlusion, 1 lod, 2 lights, 3 skin, 4 gpu, 5 pipeline (`frame::Stage` 6 to 11) | u32×6 | core | host |
| 65 | export | `batch_writes() -> u32`, `batch_written(stream, out_ptr) -> u32` (§2; B6b) | | | host |
| 66 | constants | `BATCH_RUNS_MOST` (64): the most runs `batch_written` writes | | | host |

Of B11's list, **not layout**: `internalWidth/Height` and `scale` are the view table's `width`, `height`, `dr_scale`
already; the names of `Counters.values`' lanes are a name table, `counterLanes.ts`'s; the wire header's missing
length is `myco-wire`'s record header, its owner's; pass names are ids by rule (#12), and the name of an id is the
host's table.

### 1.7 Constants and flag sets

New `CONSTS`: `STATUS_PARTIAL`, `GROUP_DEPTH`, `PASS_KIND_*` 3 to 6, `TABLE_LOD_GROUP` (19), `TABLE_VIEW_PARAMS` (20),
`OCCLUSION_ROLE_AUTO`/`OCCLUDER`/`OCCLUDEE`/`NONE` (0 to 3, the values of `render_core::occlusion::role`),
`OCCLUSION_BUFFER_OFF`/`LOW`/`HIGH` (0 to 2), `PARTICLE_QUALITY_HIGH`/`MEDIUM`/`LOW` (0 to 2), `LIGHTS_BLOCK_*`
(§2), `LOCAL_FACE_STRIDE`, `LOCAL_RANGE_STRIDE`, `BATCH_RUNS_MOST`. New flag sets: `tier_flags` (u8), `lod_group_flags`
(u16). Records grew: `Capacities` (88 → 96 bytes), `Diagnostics` (196 → 200), `PlanSummary` (by 24);
`FrameSettings` keeps 520 (its new fields are in its reserved words).

### 1.8 Correction (log, T3's gaps)

`tables.rs` said tables 14 to 18 are "declared, not held" and `Capacities.lights` is "0 until the scene holds the
table": the scene holds them since seam T3. Both sentences are corrected.

## 2. The new exports

| Export | Signature | Class | Body at revision 7 |
|---|---|---|---|
| `execute_group` | `(group: u32) -> u32` | A2 | **stub**: `STATUS_NOT_IMPLEMENTED` (the design's status for an export whose body does not exist yet); C2 fills it in `render-wasm/src/exports/group.rs` and `frame::execute_group` |
| `seam_masks_ptr` | `() -> u32` | A0 | **built**: the address of the masks block `frame_begin` sizes; 0 before the first |
| `occlusion_geometry` | `(id: u32, desc_ptr: u32) -> u32` | A1 | stub: `STATUS_NOT_IMPLEMENTED` |
| `occlusion_occluder` | `(id: u32, desc_ptr: u32) -> u32` | A1 | stub: `STATUS_NOT_IMPLEMENTED` |
| `occlusion_block` | `(out_ptr: u32) -> u32` | A0 | stub: `STATUS_NOT_IMPLEMENTED` |
| `lights_block` | `(which: u32, out_ptr: u32) -> u32` | A0 | stub: `STATUS_NOT_IMPLEMENTED` |
| `local_casters` | `(out_ptr: u32) -> u32` | A0 | stub: `STATUS_NOT_IMPLEMENTED` |
| `batch_writes` | `() -> u32` | A0 | stub: 0 (no stream written: the adapter uploads whole streams, as today) |
| `batch_written` | `(stream: u32, out_ptr: u32) -> u32` | A0 | stub: 0 runs |
| `skin_palette_ptr` | `() -> u32` | A0 | stub: 0 (no arena) |

**The masks block** (`seam_masks_ptr`): `2 × W` `u32` words, `W = ceil(Capacities.passes / 32)`: `leave` (words
`0..W`, written by the host after `plan`, before `execute_group`) then `done` (words `W..2W`, written by the core).
Bit `i` (bit `i % 32` of word `i / 32`) is the `i`-th pass row of the group, in row order. `frame_begin` grows it
(never shrinks) and zeroes both halves; re-read the address after any `MAY_GROW` call. *(The design sizes each half
`ceil(group_pass_rows / 32)`, which is known only after `plan`; sizing by the capacity puts `done` at a place the host
knows from `Capacities` alone.)* It is not a table: no row is written after `plan` (R59).

**`occlusion_geometry(id, desc_ptr)`**: `desc_ptr` holds an `OccluderGeometry` record: `positions` (address of
`3 × vertex_count` f32, model space), `vertex_count`, `indices` (address of `3 × triangle_count` u32), `triangle_count`,
`errors` (address of `triangle_count` f32, a share of `diagonal` before doubling), `neighbors` (address of
`3 × triangle_count` u32: the triangle across edges ab, bc, ca, or `0xFFFFFFFF`), `diagonal` (f64). Statuses as
`render_core::occlusion::set_geometry`: `Ok`, `BadArgument`, `MemoryRefused`.

**`occlusion_occluder(id, desc_ptr)`**: an `Occluder` record: `geometries` (address of `geometry_count` u32 ids),
`geometry_count`, `local` (the model-space box, min xyz, max xyz; f32×6), `opaque` (u32, non-zero opaque). Statuses as
`occlusion::set_occluder`.

**`occlusion_block(out_ptr)`**: writes six `u32`: `views`, `rows`, `words`, the address of the `occluded` bit set
(`views × words` words, view-major), `tested`, `occluded_count` (`OcclusionOut`). Valid until the next `frame_begin`.

**`lights_block(which, out_ptr)`**: `LIGHTS_BLOCK_COUNTS` (0) writes eight `u32`: `views`, `main`, `grid[0..3]`,
`listed`, `cluster_dropped`, 0. Every other `which` writes two `u32`, the address and the count of entries of one
column of `LightsOut`: 1 `LIGHT_FIRST` (u32), 2 `LIGHTS` (u32), 3 `CLUSTERED` (u32), 4 `SLICES` (f32×2), 5
`SLICE_RANGES` (u32×2), 6 `CLUSTER_RANGES` (u32×2), 7 `CLUSTER_LIGHTS` (u16), 8 `FOG_FIRST` (u32), 9 `FOG_VOLUMES`
(u32), 10 `PROBE_OF` (u32), 11 `PROBE_BLEND` (u32), 12 `PROBE_WEIGHT` (f32). `BadArgument` for another `which`. The fog
values are a function of `FrameSettings` (`lights::fog_values`), so no block.

**`local_casters(out_ptr)`**: writes ten `u32` (`LocalOut`): `lights`, the faces' address and count, the ranges'
address and count, the entries' address and count, `faces_left_out`, `entries_left_out`, `ranges_left_out`. A face is
`LOCAL_FACE_STRIDE` bytes (`light` u32, `face` u8, `which` u8, 2 bytes pad, `first_range`, `ranges`, `first_entry`,
`entries` u32), a range `LOCAL_RANGE_STRIDE` (`batch`, `first`, `count` u32).

**`batch_writes()`**: a bit set of the instance streams with at least one run this frame, bit `i` the stream of table
13's column `i` (0 `inst_world` to 6 `inst_run`). **`batch_written(stream, out_ptr)`**: writes that stream's runs
(`BatchOut::written`) as `[first, count]` `u32` pairs, at most `BATCH_RUNS_MOST`, ascending; returns how many.

**`skin_palette_ptr()`**: the address of the palette arena (`palette_joints × 12` f32), 0 while none.

Every export is listed in `render-abi/src/exports.rs` (so in `EXPORT_CLASS` and, for A1 and A2, `MAY_GROW`) and in
the built module's export list (`native/render/tests/smoke.test.mjs`).

## 3. Why table 20 and not more view columns

A packet section names a table's columns in a `u32` mask, so a table has at most 32 columns. The view table has 24
(hidden ones included), and revision 8 adds six (§4.5). Revision 7's per-view inputs (fourteen columns) therefore go in
their own list, row for row with table 7, which also keeps the doubles out of the view loop's hot rows.

## 4. The stage order

`frame.rs`, for `reserve` in `frame_begin` and `run` in `plan`:

scene, cull, **lod, occlusion** (LOD before occlusion from revision 7), batch, lights, casters, skin, gpu, pipeline,
passes.

LOD before occlusion is the TypeScript's order (`render/visibility/service.ts`: `selectLevels` or `followLevels`,
then `occlusion.run` over their output) and the wave 2 review's finding 2: occlusion must not use a level the core's LOD
replaced. The order is in place at revision 7; occlusion still reads the levels from the view inputs (table 6) by
visibility slot, not `LodOut`. Reading `LodOut` by drawable row when `frame.lod.source == LevelSource::Core` is a change
to `occlusion/mod.rs`, a stage file, and is left to the occlusion task (the T10 report gives the text).
`gpu` (C3, `GpuContext`) and `pipeline` (C4a, the pipeline manager) are stubs at revision 7.

## 5. How the frame feeds the stages (`frame.rs`, the adapter)

A stage's own interface does not change: `frame.rs` reads the switch and the inputs from the layout and calls the
stage's existing input functions.

- **Switches are edge-triggered.** `frame_begin` compares each of the four flags with the last frame's and calls the
  stage's switch (`set_selecting`, `set_occluding`, `set_lighting`, `set_local_casters`) only when it changed, before
  the stage's `reserve`. A flag that is never set leaves the stage as it is (off, as today; a test that turns a stage
  on through its own switch keeps it on).
- **The tiers are set in `frame_begin`, before `reserve`, while the flag is set** (occlusion's `reserve` reads its
  tier): LOD's from `lod_bias` (0, a host that wrote none, is read as 1), `lod_first_level`, `shadow_distance` and
  `tier_flags::LOD_CROSSFADE`; occlusion's from `occlusion_buffer`, `occluder_budget` and `occlusion_views`.
- **Inputs are fed in `plan`, before the stage's `run`, only while its flag is set.** LOD: `set_view` for each view
  row (the first `min(view_count, MAX_VIEWS)`) from tables 7 and 20 (`TRANSIENT` clear is persistent; `lod_parent`
  0 is none, n is view n − 1), `set_group` for the rows of table 19 written this
  frame (every live row on the first frame after the flag was set, and on a `FULL_RESYNC`), `forget_group` for a row
  freed or taken by a new group. Occlusion: `set_view` (`occlude` is `OCCLUDE` and not `ORTHOGRAPHIC`), and `set_row`
  for the drawable rows written this frame (every live row on the first frame and on a resync; `bounds` is
  `BOUNDS_PENDING` clear). Local casters: `set_local_light` for every light row the table holds, each frame (a freed
  row's columns are zero: no word, no budget), its word from `SHADOW_SPLIT`, `SHADOW_CLUSTERS`, `SHADOW_LEFT`.
- The four switches are tested through `frame` in `render-core/tests/frame_{lod,occlusion,lights,local_casters}_switch.rs`:
  set, the frame equals a core given the same inputs through the stage's own functions (the core the oracle tests
  hold to the vectors); clear, the layout's inputs change nothing.
- Nothing here allocates: the inputs go into what the stages' `reserve` grew.

## 6. What wave 4 can do without touching `render-abi`

| Task | Now possible |
|---|---|
| C2 | fill `execute_group` (the stub in `render-wasm/src/exports/group.rs` and `frame::execute_group`), read and write the masks block, the pass columns and kinds, the shadow view's bits and `light_pos`, the two diagnostics words, `STATUS_PARTIAL` |
| B8 | size the arena from `Capacities.palette_joints` in `skin::reserve`, fill `skin_palette_ptr` (`exports/skin.rs`) |
| B10 | `render-plan/src/query.rs` has what it had; revision 7 adds nothing it needs |
| B3, B12 | write the new drawable columns (`occlusion_role`, `occluder`, `BOUNDS_PENDING`), table 19 and `lod_group` as a row |
| C3, C4a | fill `render-core/src/gpu/` and `pipeline/` (their `reserve` and `run`, and timer slots 4 and 5) |
| B9's and C18's readers, B6b's adapter | fill `lights_block`, `local_casters`, `batch_writes`, `batch_written` |
