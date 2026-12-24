# The proof stage's layouts

Seam S0 of [the proof's build plan](../../plans/2026-12-render-core-proof.md). `api-and-models.md` §3.3 gives the
drawable table column by column and the other layouts in prose. This file writes down every table and record the proof
needs, so task P2 transcribes it into `render-abi` and no later task designs a layout in passing.

- **Authority.** Where this file and `api-and-models.md` §3 and §4 differ on a layout the proof uses, this file wins
  until the proof ends; the differences are listed in section 9. The layout rule (§3.3), the handle rule (§3.2), the
  change protocol (§3.1) and the declaration macros (§4.1) are unchanged.
- **Provisional.** Two revisions are planned, at the start of waves 5 and 6, through the coordinator. Fields marked
  **(rev)** are the ones most likely to change. A revision changes `ABI_VERSION`, so nothing breaks silently.
- **Revision 1** (2026-12-24, before wave 3; rulings R38 to R45, from the second wave's review) is made: places it
  changed are marked **(rev 1)**. `ABI_VERSION` is `0xd1a16922`.
- **Unused in the proof** means declared, zero, and not read: it holds the column's place for stage (b).
- Types: `u8 u16 u32 u64 f32 f64`. A handle is a `u32` (22-bit index, 10-bit generation; 0 is null). Matrices are 16
  `f32`, column-major, translation at `[12..14]`, left-handed, +Y up, +Z forward, relative to the render origin.

## 1. What the proof's frame does with them

The facts below were read from the adapter (`meshBatches.ts`, `meshes.ts`, `visibility/`, `virtualShadowCasters.ts`,
`shadowPasses.ts`, `cascadeCache.ts`) on 2026-12-23.

**Today.** A batch is keyed by a mesh's data, a Babylon material and eight draw settings (`DrawKey`,
`meshBatches.ts:66`). A LOD level is a different mesh, so a different batch. Each frame `prepareViews`
(`meshes.ts:640`) walks every renderer once a view: it reads the visibility service's answer for the renderer's slot
(`levels`, `hidden`, `fade`, `fadeLevels`; `casterLevels` for shadow casters), and inserts the drawable into a pass's
list, kept sorted by the drawable's id. `endPasses` then copies each instance's matrix, previous matrix, fade and
lightmap rectangle into the pass's buffers. The virtual shadow maps' caster table then reads those buffers back,
hashes every instance's matrix to find which row it was last frame, and multiplies and transforms each one again.

**In the proof.** Selection, LOD and occlusion stay in the TypeScript visibility service. What moves is everything
after its answer:

1. TypeScript writes a drawable's row when it changes (matrix, flags, the batch of each LOD level), through the log.
2. Each frame TypeScript copies the service's per-view answer arrays into the core as they are (four byte arrays and
   one float array a view: a block copy, no loop over renderers) and writes one row a view and a pass.
3. `plan()` computes world bounds for written rows, culls each view's rows against its planes, and builds every pass's
   instance lists and instance streams, in the order and the format the Babylon adapter uploads today.
4. The adapter points each batch's thin-instance buffers at a range of the core's streams (P5).
5. The caster rows come out of the same plan, with a stable id a caster and a list of the ones that moved, so the
   caster table needs no hash and no second multiply (P4c).
6. The cascade passes' ranges are what the core draws (P7b).

## 2. Tables written by TypeScript, read by the core

### 2.1 Drawable (columns; `wire_columns!`, id 1)

As `api-and-models.md` §3.3, 296 B, with these additions and one change. Hidden columns `dirty: u8` and `gen: u16`
come first, as in every row table **(rev 1)**: a list (section 7) has neither.

| Column | Type | Writer | Heat | Dirty group | Notes |
|---|---|---|---|---|---|
| `flags` | u16 | Ts | hot | FLAGS | bits below |
| `world_bounds` | f32×8 | Core | hot | | min xyz, pad, max xyz, pad |
| `layer_mask` | u32 | Ts | hot | FLAGS | |
| `vis_slot` | u32 | Ts | hot | FLAGS | **added.** The renderer's slot in the visibility service; indexes the view inputs (2.5). `0xFFFFFFFF`: none, always drawn at level 0 |
| `sort_id` | u32 | Ts | hot | FLAGS | **added.** The order key inside a pass list (today `ThinDrawable.id`), so blended instances keep their order |
| `vis_mask` | u32 | Core | hot | | one bit a view: in that view's lists this frame |
| `level` | u8 | Core | hot | | unused in the proof (the level comes from the view inputs) |
| `fade_in`, `fade_out` | f32, f32 | Core | hot | | unused in the proof |
| `batch_key` | u64 | Core | hot | | unused in the proof (TypeScript assigns batches, 2.2) |
| `level_batch` | u32×8 | Ts | dirty | MESH | **added.** The batch row (2.2) of each LOD level; index 0 is the full mesh; a level's impostor is one more level; 0: no such level **(rev)** |
| `world` | f32×16, align 64 | Ts | dirty | TRANSFORM | |
| `prev_world` | f32×16 | Core | dirty | | copied from `world` in `frame_begin` for rows in the log |
| `mesh` | u32 | Ts | dirty | MESH | `MeshId` of level 0 |
| `mat_first`, `mat_count` | u32, u16 | Ts | dirty | MATERIAL | unused in the proof |
| `lod_group`, `lod_bias` | u32, f32 | Ts | dirty | MESH | unused in the proof |
| `render_layer` | u8 | Ts | dirty | FLAGS | |
| `sort_offset` | f32 | Ts | hot | FLAGS | unused in the proof |
| `params` | f32×16 | Ts | dirty | PARAMS | vec4 0: lightmap scale and offset; vec4 1: tint; vec4 2: `x` fade; vec4 3: user data |
| `lightmap`, `probe` | u32, u32 | Ts | dirty | MATERIAL | unused in the proof |
| `skin_palette`, `skin_mesh_instance` | u32, u32 | Ts | cold | IDENTITY **(rev 1)** | unused in the proof |
| `owner` | u32 | Ts | cold | IDENTITY **(rev 1)** | ECS entity id |

`flags` bits, from bit 0: `live`, `visible`, `cast_shadow`, `receive_shadow`, `static`, `per_object`, `pickable`,
`fade`, `tint`, `lightmap_debug`, `occludable` (**added**: the GPU-culled passes pass it on), `shadow_moves`
(**added**: its material animates the silhouette, so it is always a moving caster), `skinned` (**added**), `mirrored`
(**added**, core-written copy is in the caster row; here TypeScript does not set it).

Dirty groups, in mask-bit order from bit 0: `TRANSFORM`, `MESH`, `MATERIAL`, `FLAGS`, `PARAMS` (§3.1), and `IDENTITY`
**(rev 1)** for the cold columns, so every column TypeScript writes names a group.

### 2.2 Batch (columns; id 2) — added for the proof

One row for each distinct draw today's `MeshBatches` makes (`DrawKey`). TypeScript interns the key when a drawable is
acquired, not each frame, and writes the row once. In stage (b) the core derives batches itself (`batch_key`) and this
table goes.

| Column | Type | Writer | Heat | Notes |
|---|---|---|---|---|
| `flags` | u16 | Ts | hot | `live`, `thin` (instanced), `cast_shadow`, `receive_shadow`, `fade`, `lightmap`, `clustered`, `gpu_culled` |
| `mesh` | u32 | Ts | cold | `MeshId` of this batch's mesh (a LOD level's own mesh) |
| `material` | u32 | Ts | cold | `MaterialId` (2.4); P7b reads its cutout state |
| `submesh_first`, `submesh_count` | u32, u16 | Ts | cold | the batch's primitives in the submesh table |

**(rev 1)** One dirty group, `ALL` (mask bit 0), on every column: a written row of a small table travels whole (R39).

### 2.3 Mesh (columns; id 3) and Submesh (columns; id 4)

Mesh, 96 B. Written when a mesh is created or its geometry changes.

| Column | Type | Notes |
|---|---|---|
| `flags` | u16 | `live`, `has_cpu_copy`, `skinned` |
| `vertex_layout` | u16 | index into the generated layout table; the proof has two: position only, and position with one UV set |
| `index_format` | u8 | 0: 16-bit, 1: 32-bit; constants `MESH_INDEX_FORMAT_U16`, `MESH_INDEX_FORMAT_U32` **(rev 1)** |
| `residency` | u8 | unused in the proof |
| `vertex_count`, `index_count` | u32, u32 | |
| `local_bounds` | f32×6 | min xyz, max xyz, model space. Hot, read by the `bounds` loop for every written drawable **(rev 1)**; the other columns are cold |
| `submesh_first`, `submesh_count` | u32, u16 | |
| `lod_level` | u32×8 | unused in the proof |
| `gpu_vertex`, `gpu_index` | u32, u32 | Core. Core-private buffer ids; 0 until uploaded (P7b) |
| `cpu_geom_offset`, `cpu_geom_len` | u32, u32 | unused in the proof |

Submesh, 12 B: `index_start: u32`, `index_count: u32`, `material_slot: u16`, `flags: u16`.

**(rev 1)** Each of the two has one dirty group, `ALL`, on every column TypeScript writes: all of the submesh's, and
all of the mesh's but `gpu_vertex` and `gpu_index`, which the core writes.

### 2.4 Material (columns; id 5): the proof's subset

The design's header is 160 B; the proof reads only what a caster pass needs. The rest is declared and zero.

| Column | Type | Notes |
|---|---|---|
| `surface` | u8 | 0 opaque, 1 cutout, 2 transmissive, 3 transparent (ADR 0779); constants `MATERIAL_SURFACE_OPAQUE`, `_CUTOUT`, `_TRANSMISSIVE`, `_TRANSPARENT` **(rev 1)** |
| `flags` | u8 | `double_sided`, `depth_prepass`, `shadow_moves`, `casts` |
| `alpha_cutoff` | f32 | cutout only |
| `alpha_texture` | u32 | `TextureId` of the texture whose alpha is tested; 0: none **(rev)** |
| `alpha_uv` | f32×4 | scale xy, offset xy **(rev)** |
| `version` | u32 | bumped by TypeScript on any change |
| the design's remaining header | | unused in the proof |

**(rev 1)** One dirty group, `ALL`, on every column.

### 2.5 View (records) and view inputs (a list)

`ViewRow` (`wire_record!`; 256 B with its header; one a planned view, written by **TypeScript** in the proof, by
`plan_views` from stage (b)):

| Field | Type | Notes |
|---|---|---|
| `view_id`, `key_hash` | u32, u32 | |
| `kind` | u8 | 0 camera, 1 texture, 2 scene view, 3 preview, 4 probe |
| `cascade_count` | u8 | |
| `flags` | u16 | `main`, `casters` (this view's inputs carry `caster_levels`) |
| `width`, `height` | u16, u16 | drawn size |
| `dr_scale`, `near`, `far`, `fov_y` | f32×4 | |
| `jitter` | f32×2 | |
| `view_projection` | f32×16 | depth 0..1 |
| `planes` | f32×24 | six planes of four floats: near, far, left, right, bottom, top; a point is inside where the value is at least 0 (`visibility/views.ts`) |
| `draws_per_queue` | u32×8 | Core |
| `lod_counts` | u32×4 | unused in the proof |

**View inputs.** One block a view of `capacities.vis_slots` entries each, indexed by `vis_slot`. TypeScript fills them
with `TypedArray.set` from the service's result arrays (`visibility/types.ts:83`); the core only reads them.

| Array | Type | From | Meaning |
|---|---|---|---|
| `levels` | u8 | `VisibilityResult.levels` | the LOD level to draw; 255: culled by LOD |
| `hidden` | u8 | `.hidden` | 0 seen; 1 off screen; 2 occluded |
| `fade_levels` | u8 | `service.fadeLevels(result)` | the outgoing level while a crossfade runs; 255: none |
| `caster_levels` | u8 | `.casterLevels` | the level to cast with; 255: does not cast. Only for a view with the `casters` flag |
| `fade` | f32 | `.fade` | the crossfade's progress |

**(rev 1)** The view inputs are a **list** (table 6; R39): TypeScript rewrites them whole each frame, so they have
no hidden column, no dirty group and no log, and `levels` is column 0. It is one list of `views × vis_slots` rows; view
`v`'s block starts at row `v × vis_slots`. `table_column_ptr(6, column)` gives the column's base and the host adds the
offset: no export takes a view index (R43).

### 2.6 Pass (records): what lists to build

`PassRow` (16 B; one a pass, written by TypeScript each frame; a pass's index is its row):

| Field | Type | Notes |
|---|---|---|
| `kind` | u8 | 0 view (a view's drawn instances); 1 casters (every instance that casts, at its caster level); 2 cascade |
| `which` | u8 | cascade only: 0 all, 1 still, 2 moving; constants `PASS_WHICH_ALL`, `PASS_WHICH_STILL`, `PASS_WHICH_MOVING` **(rev 1)** |
| `flags` | u16 | `clusters` (the cluster-mesh variant of a cascade pass), `seen_only` (leave out instances kept but not seen) |
| `view` | u16 | kind 0 and 1: the view's row. Kind 2: the cascade view's row (2.7) |
| `layer_mask_lo`, `layer_mask_hi` | u16, u16 | the layers this pass draws |
| `key_hash` | u32 | the adapter's pass key, hashed, so the adapter matches ranges to its own passes |

### 2.7 Cascade view (records)

`CascadeView` (400 B; one a cascade of a shadowed light, written by TypeScript in the proof from Babylon's generator
and the cascade cache):

| Field | Type | Notes |
|---|---|---|
| `light` | u32 | the list index today's cascade keys use |
| `layer` | u8 | the texture array layer |
| `plane_count` | u8 | at most 16. Hot, read with `planes` by the `cascades` loop **(rev 1)** |
| `flags` | u16 | `cached` (still casters are kept between frames), `reverse_z` |
| `map_size` | u16 | |
| `texture_slot` | u16 | the imported texture's slot (architecture §3.2) **(rev)** |
| `view_projection` | f32×16 | the cascade's transform matrix |
| `planes` | f32×64 | 16 planes of four floats, pointing inwards (`casterCulling.ts`) |
| `caster_size` | f32×4 | x, y, z, threshold: the small-caster rule |
| `depth_bias`, `normal_bias`, `min_z`, `max_z` | f32×4 | **(rev)** |

### 2.8 `FrameSettings`, `Capacities` and `CoreConfig` (records)

`FrameSettings` (512 B, one row, written once a frame). The proof reads the fields named; the rest is reserved.

| Field | Type | Notes |
|---|---|---|
| `frame` | u32 | |
| `flags` | u32 | bit 0 `full_resync`; bits 1 to 3 the switches `extraction`, `caster_feed`, `cascades` (ADR 0829) |
| `dt` | f32 | |
| `view_count`, `pass_count`, `cascade_count` | u16×3 | rows written this frame |
| `time` | f64 | |
| `render_origin` | f64×3 | the writer has already subtracted it; the core keeps it for queries |
| `settle_frames` | u16 | how long a moved caster stays "moving" (today `ThinDrawable.settle`) |
| reserved | | to 512 B |

`Capacities` (64 B): `drawables, batches, meshes, submeshes, materials, views, passes, cascades, vis_slots, instances,
ranges, casters, arena_bytes, log_rows`, each `u32`; two reserved. `frame_begin` grows the tables, the frame arena and
`plan`'s scratch to at least these. **(rev 1)** The lists are sized from them (R44): view inputs `views × vis_slots`
rows, pass ranges `ranges`, casters and the moved list `casters` each, instances `instances`. `log_rows` is the
capacity of each row table's log (R40).

**(rev 1)** `CoreConfig` (16 B; kind 13; R45), read once by `core_init`: `result_ring_bytes, error_ring_bytes,
initial_arena_bytes, tier`, each `u32`. A field of 0 asks for the core's default (the rings: 64 KiB and 16 KiB,
`api-and-models.md` §3.6), so the all-zero record is the defaults, and `core_init` with a length of 0 is the same.
Bytes that are not the record are refused with the `bad argument` status.

## 3. What the core writes each frame

All of it lives in the frame arena or in scratch reserved by `frame_begin`. `plan()` allocates nothing.

### 3.1 `PlanSummary` (record, 96 B)

`frame, flags (memory_refused, full_resync_done), view_count, pass_count, range_count, instance_count, caster_count,
moved_count, draw_calls, triangles: u32`; then the addresses, each `u32`: `ranges_ptr, inst_world_ptr, inst_prev_ptr,
inst_fade_ptr, inst_st_ptr, inst_row_ptr, casters_ptr, moved_ptr`; then `stage_us: u32×6` (3.4).

### 3.2 Pass ranges and instance streams

`PassRange` (16 B), sorted by pass, then by batch row. **(rev 1)** A list (table 10): the core rewrites it whole
each frame, so no hidden column, no group, no log; `pass` is column 0; `capacities.ranges` rows.

| Field | Type | Notes |
|---|---|---|
| `pass` | u16 | the pass's row |
| `flags` | u16 | `changed` (the range's instances or their values differ from last frame, so the adapter uploads) |
| `batch` | u32 | the batch's row |
| `first`, `count` | u32, u32 | a range of the instance streams |

Instance streams, one entry an instance, all ranges back to back. **(rev 1)** A list (table 13), `inst_world` is
column 0; `capacities.instances` rows.

| Stream | Type | Notes |
|---|---|---|
| `inst_world` | f32×16 | the format Babylon's thin-instance `matrix` buffer takes |
| `inst_prev` | f32×16 | `previousMatrix` |
| `inst_fade` | f32 | only where the batch has `fade` |
| `inst_st` | f32×4 | only where the batch has `lightmap` |
| `inst_row` | u32 | the drawable's row: the caster feed's map, and picking |

**Order inside a range:** ascending `sort_id`, as today (`meshBatches.ts:241`). **Which instances:** a view pass takes
a live, visible row whose `hidden` is 0 (or any value, without `seen_only`) and whose `levels` is not 255, at
`level_batch[levels]`; while a crossfade runs it also takes `level_batch[fade_levels]`, with the complement fade. A
casters pass takes `cast_shadow` rows at `level_batch[caster_levels]`. A cascade pass takes the casters pass's rows
that pass the cascade's planes and its small-caster rule, split by `which`.

### 3.3 Caster rows (P4c)

`CasterRow` (48 B), one a casting instance and submesh, instance-major. **(rev 1)** A list (table 11), `caster_id`
is column 0; `capacities.casters` rows. `caster_id` and `version` are hot: the feed reads them for every row.

| Field | Type | Notes |
|---|---|---|
| `caster_id` | u32 | **stable** while the drawable lives: the core assigns it, so nothing is matched by hash |
| `drawable` | u32 | the row |
| `submesh` | u16 | |
| `flags` | u16 | `moved` (in this frame's log with TRANSFORM), `moving` (moved within `settle_frames`, skinned, fading or `shadow_moves`), `mirrored` (negative determinant), `hidden`, `cutout` |
| `instance` | u32 | index into the instance streams (its world matrix is `inst_world[instance]`) |
| `bounds` | f32×6 | world min xyz, max xyz |
| `version` | u32 | bumped when the row's matrix or mesh changes |
| `batch` | u32 | **(rev)** |

`moved`: a `u32` list of the indices of caster rows whose `moved` flag is set, so the feed touches only those.
**(rev 1)** A list (table 12) of one column, `caster`; `capacities.casters` rows.

### 3.4 Stage timers

`stage_us` in the summary, microseconds from the core's own clock reads around each stage of `plan()`: `log` (reading
the log, `prev_world`), `bounds`, `cull`, `lists` (batching and sorting), `streams` (writing the instance streams),
`casters`. They are the core side of the "moved code" time (the bench contract, seam S5); the TypeScript side has
timers of the same names around the code they replace.

## 4. Rings and diagnostics (records)

As `api-and-models.md` §3.6. The proof produces `Counters`, `PassTime`, `PipelineDone`, `FrameDone` and `Error`.

- Ring header (16 B): `head, tail, capacity, lost: u32`. **(rev 1)** It is the record `RingHeader` (kind 12; R45),
  at the address `results_ptr` and `errors_ptr` return, so it has the 4-byte record header in front like any record.
- **(P3) The header's units are bytes.** `capacity` is the size of the ring's data in bytes; `head` and `tail` are
  byte offsets into the data, each a multiple of 4 and less than `capacity`. (Records have different strides, so a
  count of records would not say where the next one is.) The data starts 32 bytes after the address `results_ptr` or
  `errors_ptr` returns. The ring is empty when `head == tail`. `lost` counts records.
- **(P3) A record is never split.** When fewer bytes are left before the end of the data than the record's stride,
  the core writes a zero word there (no record has opcode 0) and puts the record at offset 0. A reader at `tail`:
  while `tail != head`, if fewer than 4 bytes are left before the end or the opcode at `tail` is 0, continue at 0;
  else read the record and add its stride (an offset that reaches `capacity` is 0).
- **(P3) The core writes the header; the host does not.** The host reads from `tail` to `head`, then calls
  `results_ack(n)` or `errors_ack(n)` with the number of **records** it read, and the core moves `tail` past them.
- **(P3) Full.** The results ring drops its oldest records, of any kind, to make room, and counts each in `lost`.
  The error ring is never overwritten: a new error is counted in `lost` and the first errors stay. A ring is made by
  the first `frame_begin` (or `scene_reserve`) and never grown.
- A record: the 4-byte `wire_record!` header, then: `PassTime { pass_name: u32, micros: u32, frame: u32 }`;
  `PipelineDone { key_hash: u32, status: u32, micros: u32 }`; `FrameDone { frame: u32, gpu_micros: u32 }`;
  `Counters { frame: u32, kind: u32, values: u32×8 }`; `Error { severity: u8, code: u16, text_id: u32, arg: u32 }`.
- `Diagnostics` (128 B): `stale_writes, create_refused, log_overflows, memory_bytes, grow_count, rows_live: u32×16`
  **(rev 1)** (indexed by table id; entry 0 is no table's, 14 and 15 are free), `pipelines_pending, pipelines_done,
  pipelines_failed, results_lost, errors_lost: u32`; reserved to 128 B (6 words, was 14).

## 5. The worker packet (P8)

`PacketHeader` (24 B): `magic: u32` (`0x4D52504B`), `abi_version: u32`, `frame: u32`, `flags: u32` (`full_resync`),
`section_count: u16`, `reserved: u16`, `byte_length: u32`.

A section a table that has written rows (`PacketSection`, 20 B): `table: u32`, `rows: u32`, `column_mask: u32` (bit
`i`: column `i` of the table follows), `byte_length: u32`, `flags: u32` **(rev 1)** (`section_flags`: bit 0 `WHOLE`);
then `row_index: u32[rows]`; then `dirty: u8[rows]`, padded to 4; then, for each column in the mask in declaration
order, `rows` values of the column's stride, padded to 4. A column is in the mask when any written row's dirty mask
names its group; with one group a table (2 to 5), a written row carries every column TypeScript writes. `packet_pack`
and `packet_apply` are generated from the column descriptors. The view inputs, the view, pass and cascade rows and the
settings travel as whole sections, flagged `WHOLE`, since they are rewritten each frame: such a section carries every
row of its columns and neither row indices nor dirty bytes.

**(P8) As built** (`render-core/src/scene/packet.rs`; the choices this section left open, and where the built packet
differs from the text above). Every number is little-endian and every part starts on a multiple of 4 bytes.

- **(P8) Sizes.** The two records are wire records with their 4-byte header (R34): `PacketHeader` is 28 B and
  `PacketSection` 24 B.
- **(P8) The frame section.** The first section has `table = 0` and `WHOLE`, and holds the page's `Capacities` and
  `FrameSettings` records, at bytes 52 and 120 of the packet. Its length is 612 B, so the first table's section is at
  byte 640. The worker's host calls `frame_begin` with these two records, so both cores reserve the same rows.
- **(P8) Several sections a row table, one for each dirty mask written** (a difference from "a section a table" and
  from "a column is in the mask when any written row names its group"). The rows of a section share one mask, and
  its columns are exactly the columns of that mask's groups. With a column mask that is the union of the frame's
  masks, one created row among 10,000 moved rows makes every moved row carry every column. A table whose written
  rows all have one mask (the common frame) is one section in the log's order, found in one pass over the masks;
  otherwise sections are in ascending mask value and rows within one are in the log's order, so the worker's log is a
  stable sort of the page's by mask. Nothing reads an order from the log.
- **(P8) `gen` travels in every row section** (column 1, in the mask): the row's generation at the end of the page's
  frame. The worker refuses a row whose generation is not its own (counted, as a stale handle is), and a row the
  worker has not handed out yet takes the page's. This is how new rows and re-used rows arrive: there is no separate
  list of allocations.
- **(P8) Frees are rows with a zero mask.** A row the page freed this frame is in a section with `dirty = 0` and
  `gen` only, carrying the generation after the free. The worker queues the free on its own table, so its `plan`
  frees the row and reports it as the page's did.
- **(P8) Columns of no group** that TypeScript writes travel with every written row of their table.
- **(P8) A row table read whole** (its log overflowed, R40, or the frame is `FULL_RESYNC`) is one `WHOLE` section:
  every row below the page's high-water mark, no indices, and the columns `dirty` (every group for a live row, 0 for
  any other), `gen`, and every column TypeScript writes. The worker takes the generations as given, frees what the
  page no longer holds, and reads the table whole in its own `plan`. A `FULL_RESYNC` packet fills a new worker.
- **(P8) Tables 6 to 9** (view inputs, views, passes, cascades): one `WHOLE` section each, the frame's rows
  (`view_count * vis_slots`, `view_count`, `pass_count`, `cascade_count`) of every column TypeScript writes. The view
  inputs are therefore in every packet whole, whatever changed.
- **(P8) `packet_pack` is the page's end of frame, in place of `plan`.** It runs the scene's own stage (the frees,
  the logs, the dirty bytes) and no other, so the page pays for no cull and no batching, and packs what that stage
  read. A page under T2 never calls `plan` on its own core.
- **(P8) The worker's order is `frame_begin` (with the packet's records), `packet_apply`, `plan`**, and one packet is
  one frame of the worker: `frame_begin` makes the worker's `prev_world` copy (R36) before the frame's values arrive.
  `packet_apply` takes a packet only in the frame its header names (`header.frame` is the core's frame number).
  Merging an unread packet into the next one (`api-and-models.md` section 3.7) is not built.
- **(P8) The size the page needs.** `packet_pack` returns 0 and writes nothing it stands by when `out` is too small.
  The frame's rows are then already read from the logs, so the page's next frame must be `FULL_RESYNC`. A host sizes
  `out` from its capacities so that this does not happen: 640 B, plus for each row table
  `(written + freed) * (7 + bytes of the columns TypeScript writes)` and `(masks + 1) * (24 + 3 * (columns + 1))`
  for the section headers and padding; a table sent whole is `24 + high_water * (3 + those bytes) + 3 * columns`;
  tables 6 to 9 are `24 + rows * bytes + 3 * columns` each.
- **(P8) What is refused and how it is counted.** `packet_apply` checks the whole packet's structure before it writes
  (magic, layout version, frame, each section's table, flags, column mask, row count and length against the worker's
  own tables); a packet that fails is dropped whole. Inside a sound packet a row outside its table or of another
  generation is skipped. Both add to `Diagnostics.stale_writes`: the record has no field for a dropped packet, and one
  needs a layout change (`render-abi`).
- **(P8) Where the column lists come from.** From the family's descriptors, read into constant tables when the core
  compiles (which columns TypeScript writes, the columns of each group, the strides). Nothing is generated as source,
  and a column added to a table is in the packet when the core is rebuilt.

## 6. GPU-side structs (P7b)

Fixed at the second revision (wave 6). Provisional shapes, WGSL rules (std140 for uniforms):

- `CascadeUniforms` (80 B): `view_projection: mat4x4f`, `bias: vec4f` (depth bias, normal bias, min z, max z).
- A caster's instance: one `mat4x4f` (64 B), read from a storage buffer by instance index.
- The cutout variant adds `alpha: vec4f` (cutoff, three reserved) and `uv: vec4f` (scale, offset).

## 7. Ids

**Ruling R34 (2026-12-23) changes this section and every size above.** One of a thing is a `wire_record!` (a
4-byte header, then the payload: the sizes above are payload sizes); everything with a row count is a
`wire_columns!` table. Where a section above calls `ViewRow`, `PassRow`, `CascadeView`, `PassRange`, `CasterRow`, the
`moved` list or the instance streams a record or a block, read: a column table, one column a field, no header.

Families and table ids are in `render-abi`: family `RENDER`, version 1. Tables: 1 drawable, 2 batch, 3 mesh,
4 submesh, 5 material, 6 view inputs, 7 view, 8 pass, 9 cascade view (written by TypeScript; capacities `views`,
`passes`, `cascades`), 10 pass range, 11 caster, 12 moved (one `u32` column), 13 instance (columns `inst_world`,
`inst_prev`, `inst_fade`, `inst_st`, `inst_row`; written by the core; capacities `ranges`, `casters`, `casters`,
`instances`). Records take opcodes in declaration order from 1: `FrameSettings`, `Capacities`, `PlanSummary`,
`PacketHeader`, `PacketSection`, `PassTime`, `PipelineDone`, `FrameDone`, `Counters`, `Error`, `Diagnostics`, and
**(rev 1)** `RingHeader` (12), `CoreConfig` (13).

**(rev 1) Row tables and lists (R39).** `wire_columns!` has two forms, and a table's descriptor, the version hash and
the generated TypeScript (`kind: "row" | "list"`) say which a table is.

| Kind | Tables | Written | Hidden `dirty`, `gen` | Dirty groups, log | First declared column's index |
|---|---|---|---|---|---|
| row table | 1 to 5; 7 to 9 | a row at a time, through handles | yes | 1: six groups; 2 to 5: `ALL`; 7 to 9: none | 2 |
| list | 6, 10, 11, 12, 13 | whole, each frame, by one writer | no | none | 0 |

The scene module owns the memory of all thirteen (R38) and answers `table_column_ptr(table, column)` and
`table_capacity(table)`; the stages that fill lists 10 to 13 take them from the scene as accessors. `makeViews` takes
one address a column of the table's `columns` (a row table's first two are `dirty` and `gen`) and the capacity.

`PlanSummary` keeps its counts and `stage_us`; its eight address fields are dropped (the addresses come from
`table_column_ptr`, valid from `frame_begin` until the next one).

## 8. Checks P2's tests make

- Values cross the boundary both ways through the real exports: the frame's records in the module's smoke test, the
  columns in the scene tables' tests (P3), all by the generated offsets. `columnOffsets` in TypeScript equals the
  offsets Rust computed at 1,000 rows, for every table.
- Sizes **as generated** (corrected from P2's report, 2026-12-24; **(rev 1)** regenerated from
  `abi.generated.ts`). A table is columns, so a "row" is the sum of its columns' bytes with no padding; a row table
  also carries the two hidden columns (`dirty` u8, `gen` u16: 3 B) and a list does not. The sizes stated in sections 2
  and 3 are those of a padded record and do not apply to columns.

  | Table | Kind | Declared columns, B a row | With the hidden ones | Columns `table_column_ptr` answers |
  |---|---|---|---|---|
  | 1 drawable | row | 334 | 337 | 28 |
  | 2 batch | row | 16 | 19 | 7 |
  | 3 mesh | row | 92 | 95 | 16 |
  | 4 submesh | row | 12 | 15 | 6 |
  | 5 material (the design's remaining header is not declared: it has no columns to transcribe) | row | 30 | 33 | 8 |
  | 6 view inputs **(rev 1)** | list | 8 | 8 (was 11) | 5 |
  | 7 view | row | 248 | 251 | 18 |
  | 8 pass | row | 14 | 17 | 9 |
  | 9 cascade view | row | 364 | 367 | 15 |
  | 10 pass range **(rev 1)** | list | 16 | 16 (was 19) | 5 |
  | 11 caster **(rev 1)** | list | 48 | 48 (was 51) | 8 |
  | 12 moved **(rev 1)** | list | 4 | 4 (was 7) | 1 |
  | 13 instance **(rev 1)** | list | 152 | 152 (was 155) | 5 |

- Records, payload then stride (header 4, rounded to the widest field): `FrameSettings` 512 / 520 (4 B of padding
  before its first `f64`); `Capacities` 64 / 68; `PlanSummary` 64 / 68; `PacketHeader` 24 / 28; `PacketSection`
  20 / 24 **(rev 1)** (was 16 / 20); `PassTime` 12 / 16; `PipelineDone` 12 / 16; `FrameDone` 8 / 12; `Counters`
  40 / 44; `Error` 12 / 16; `Diagnostics` 128 / 132; **(rev 1)** `RingHeader` 16 / 20; `CoreConfig` 16 / 20.
- **(rev 1)** Answered by ruling R39: the core-written lists (pass range, caster, moved, instance) and the view inputs
  no longer carry the hidden columns, which nothing read.
- **(rev 1)** `core_init` reads `CoreConfig` through the real export and refuses bytes that are not one (the module's
  smoke test).
- A column marked hot that no declared loop reads fails the build (§4.1).

## 9. Differences from `api-and-models.md`

1. **The batch table is new, and `batch_key` is unused.** The design has the core hash (mesh, material slots, casting,
   queue, per-object) into a key. In the proof a batch is still Babylon's (a mesh and a Babylon material object), so
   TypeScript assigns the batch and the core builds lists by batch row.
2. **`level_batch`, `vis_slot` and `sort_id` are added to the drawable** (40 B a row). The design's LOD columns
   (`level`, `fade_in/out`, `lod_group`) wait for stage (b), when LOD moves into the core.
3. **The view row is written by TypeScript,** not by `plan_views`, which is a stage (b) task; its layout is the one
   `plan_views` will write.
4. **View inputs, pass rows, pass ranges, instance streams, caster rows and cascade views** are not in §3.3. They are
   the proof's interface to code that stays in TypeScript, and most of them go when their consumer moves.
5. **Stage timers** are added to the plan summary, for the bench contract.
6. **(rev 1) One export is added to §5.1's table** (R38): a table's reserved rows, which the host needs beside the
   columns' addresses to make its views. In §5.1's format:

   | Export | Signature | Class | Notes |
   |---|---|---|---|
   | `table_capacity` | `(table: u32) -> u32` | A0 | the rows reserved for the table: how many rows each `table_column_ptr` address holds; 0 for a table that does not exist; re-read after any `MAY_GROW` call |

7. **(rev 1) Not every table has the hidden columns** (R39). §4.1 says the macro generates "the two hidden columns
   every table has"; here only a row table has them, and `wire_columns!` has a `list` form for a table one writer
   rewrites whole each frame (section 7).
8. **(rev 1) `core_init`'s configuration is a record,** `CoreConfig` (section 2.8). §5.1 says "arena sizes, limits,
   tier" and gives no layout; the proof's record has the two rings' sizes, the arena's first size and the tier, and no
   limits. A length of 0 is the defaults.
9. **(rev 1) The ring header is a `wire_record!`** (`RingHeader`, section 4), so the 4-byte record header precedes
   §3.6's `{ head, tail, capacity, lost }`.
10. **(rev 1) Tables 2 to 5 have one dirty group each, and the drawable a sixth** (`IDENTITY`), where §3.1 names five
    groups for the drawable and none for the others.
11. **(P3) One more export is added to §5.1's table:** how the host reports the writes it skipped because the handle
    was stale. The core cannot see a write that was not made, and `Diagnostics.stale_writes` is the core's to fill.

    | Export | Signature | Class | Notes |
    |---|---|---|---|
    | `table_stale` | `(table: u32, n: u32)` | A0 | the host skipped `n` writes to rows of `table` whose handle was stale; added to `Diagnostics.stale_writes` |

12. **(P3) How many rows a log holds.** §4.2 gives a log as `u32 count, u32 rows[]` and no rule for its size while the
    capacities change. Here: a writer may put in each log as many rows as the largest `Capacities.log_rows` of a
    `frame_begin` that returned Ok, and the core reads no further. A refused `frame_begin` changes nothing, whatever
    it asked (R35). A writer counts every row it marks, also past that size; a count above it is the overflow (R40).
13. **(P3) The results ring drops its oldest records of any kind** when it is full, where §3.6 drops the oldest
    *counter* records only: with records of several strides in one byte ring that needs a compaction.
14. **(P3) `table_alloc_batch` never grows a table.** It fills as many handles as the reserved rows give and returns
    how many, which is not a refused create; the rows come from `frame_begin`'s capacities (R42).
15. **(P3) A freed row is reused before an unused one,** oldest free first, from the `frame_begin` after the `plan`
    that freed it (R41), and `plan` zeroes it when it frees it. §3.1 does not give the order.
16. **(P3) `rows_live` of a list or record table** (ids 6 to 13) is the rows its writer filled in the last frame; of a
    row table (1 to 5), the handles alive.
17. **(P3) `scene_create` and `surface_create` always answer 0,** and `CoreConfig`'s `initial_arena_bytes` and `tier`
    are kept and unused: a core holds one scene, its tables, and the surface is the device's (tasks P7a and P7b).
