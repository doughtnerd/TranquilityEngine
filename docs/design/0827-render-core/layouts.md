# The render core's layouts (revision 6 onward)

The successor of [`proof-layouts.md`](proof-layouts.md), which stays as the record of layout revisions 1 to 5 and
of why each table and record has the shape it has. `api-and-models.md` §4.5 names this file: each layout revision is
written into it in the commit that makes it. This text was written by task C19 from the declarations as they stood at
layout revision 7 (`ABI_VERSION` `0x6ef91016`), and brought to **layout revision 8** by task C16 (`0x28a6d418`),
amended in place by wave 1's review (the material's `f0_factor`; nothing read revision 8 yet):
`ABI_VERSION` `0xd0f4312b`; then to **layout revision 9** by the core frame's wave 3 (section 10):
`ABI_VERSION` `0xfede68a0`, amended in place by wave 3's review (the sampler bit `MIRROR`; nothing shipped revision 9
yet): `ABI_VERSION` `0xffbc4a4b`; then to **layout revision 10** by milestone CM2's seam S0a (section 11):
`ABI_VERSION` `0xfa850107`; then to **layout revision 11** by milestone CM3's seam S0a (section 12):
`ABI_VERSION` `0x2f5aa420`; then to **layout revision 12** by milestone CM3's seam S0g (section 13):
`ABI_VERSION` `0x3ea29ab8`, amended in place by CM3's fix round 3 (the packet flag `NEW_PAGE`; nothing shipped
revision 12 yet): `ABI_VERSION` `0x634ed689`; then to **layout revision 13** by milestone CM3's seam S0j
(section 24): `ABI_VERSION` `0xdf9e2d41`; then to **layout revision 14** by milestone CM3's seam S0k (section 25):
`ABI_VERSION` `0xc2957da5`, amended in place after run 1 on a GPU (the detail flag `KEEPS_NORMALS`; nothing shipped
revision 14 yet): `ABI_VERSION` `0x69e90505`; then to **layout revision 15** by milestone CM4's task S2
(section 26): `ABI_VERSION` `0x893ab733`, amended in place by its task D15a (the pass name
`DECALS`, the decal flag `MASK_OCCLUSION`):
`ABI_VERSION` `0x8653244d`, by its task D13a (`Diagnostics.environment_settled`): `ABI_VERSION` `0xedce452b`,
by its task D11c (the pass names `AMBIENT_OCCLUSION` and `CONTACT_SHADOWS`): `ABI_VERSION` `0xf2c332de`,
by its seam S4 (the distance field's content): `ABI_VERSION` `0x2bd0406d`,
by its task D13b (`Diagnostics.probe_capture`): `ABI_VERSION` `0x7ec48c17`,
by its task D12b (`FrameSettings.fog_grid`, which was `fog_wind`'s unused fourth number; the pass names
`VOLUMETRIC_FOG`, `FOG`, `SKY` and `CLOUDS`, and with them D8b2's `VIRTUAL_SHADOWS`): `ABI_VERSION` `0x6e6997df`,
by its task D8c1 (the pass name `DISTANCE_FIELD`): `ABI_VERSION` `0x33237417`,
by its task D8c2 (the pass name `MANY_LIGHTS`) and by its task D8c3 (the pass name `GLOBAL_ILLUMINATION`): `ABI_VERSION` `0x35705486`,
by its task D10′ (the pass name `TEMPORAL`) and by the names the parts of global illumination and of the many lights are timed under: `ABI_VERSION` `0x9562e1dd`,
and by its sharpening (`ViewParams.sharpening`): `ABI_VERSION` `0x1543d82c`.

- **Authority.** The declarations in `native/render/crates/render-abi/src/tables.rs` (and `exports.rs`) are the
  layout; the generated `src/engine/render/core/abi.generated.ts` and `native/render/include/render.h` are written
  from them. Sections 2 to 6 below are written from the same declarations, and a test keeps them so (section 14): a
  row here that differs from the declarations fails `cargo test -p render-abi`. What the declarations cannot say (why
  a field exists, who reads it, the blocks the exports write) is in the prose, and in the documents it cites.
- **The specifications.** Revision 6 is `api-and-models.md` §4.5's first table (task B1, seam T1); revision 7 is
  [its specification](../../plans/2026-12-render-core-stages-rev7.md) (seam T10), 66 additions numbered `#1` to
  `#66`, each with a layout test in `render-abi/tests/revision7_additions.rs`; revision 8 is `api-and-models.md`
  §4.5's third table as [the core frame's wave 1](../../plans/2026-12-core-frame-wave1.md) gives it (task C16),
  section 9, with a layout test a row in `render-abi/tests/revision8_additions.rs`; revision 9 is the core frame's
  [wave 3](../../plans/2026-12-core-frame-wave3.md) section "Layout revision 9", section 10, with a layout test a row
  in `render-abi/tests/revision9_additions.rs`; revision 10 is [milestone CM2](../../plans/2026-12-core-frame-cm2.md)'s
  seam S0a, section 11, with a layout test a row in `render-abi/tests/revision10_additions.rs`; revision 11 is
  [milestone CM3](../../plans/2026-12-core-frame-cm3.md)'s seam S0a ("Revision 11 carries"), section 12, with a
  layout test a row in `render-abi/tests/revision11_additions.rs`; revision 12 is CM3's seam S0g, section 13
  (`revision12_additions.rs`); revision 13 is CM3's seam S0j
  ([wave 3's briefs](../../plans/2026-12-core-frame-cm3-wave3-briefs.md), "S0j"), section 24
  (`revision13_additions.rs`); revision 14 is CM3's seam S0k
  ([wave 4's briefs](../../plans/2026-12-core-frame-cm3-wave4-briefs.md), "S0k"), section 25
  (`revision14_additions.rs`); revision 15 is [milestone CM4](../../plans/2026-12-core-frame-cm4.md)'s task S2,
  section 26 (`revision15_additions.rs`).
- **Additive.** Every revision after the proof only adds: a new column goes after its table's last, a new record
  field after its record's last or into its reserved words, a new bit takes a free bit, a meaning that changes takes
  a new name. So every offset, index and bit of a revision is where the revision before put it. `ABI_VERSION` is a
  hash over every descriptor's names, types and order, so no module built for one revision is read as another. (One
  field has moved: revision 15 widened `FrameSettings.tier_flags`, which could not stand at its odd offset; section 26.)
- **The `Rev` column** names the revision that added a row: 6 to 15. Empty: one of the proof's revisions, 1
  to 5, which `proof-layouts.md` marks one by one.

## 1. The rules every layout follows

- **Bytes.** Little-endian. Types `u8 i8 u16 i16 u32 i32 f32 u64 f64`; `f32×4` is four lanes of one column or field.
  A handle is a `u32`: a 22-bit row index and a 10-bit generation; 0 is null. Matrices are 16 `f32`, column-major,
  translation at `[12..14]`, left-handed, +Y up, +Z forward, relative to the render origin
  (`FrameSettings.render_origin`). Positions the stages read in doubles are origin-relative metres.
- **Tables** (`wire_columns!`, `api-and-models.md` §3.3) are columns, never rows of structs. A table of capacity `n`
  is one block: each column holds `n` elements and starts on its own alignment, at least 16 bytes, after the column
  before it ends. So a column's offset depends on the capacity; the tables below give it at 1,000 rows, the capacity
  the generated `check` entries use, and `columnOffsets(table, capacity)` (TypeScript) or `column_offset` (Rust)
  gives it at any other. The host reaches a column through `table_column_ptr(table, column)`.
- **Row tables** have handles and two hidden columns first, `dirty` (`u8`, the dirty groups written since the log was
  read, both sides write it) and `gen` (`u16`, the row's generation, the core's). A write of a column sets its dirty
  group's bit (mask bits in the order of the table's groups, from bit 0) and logs the row once a frame. **Lists** have
  neither: one writer rewrites them whole, or the core writes them for the host to read.
- **A packet section names a table's columns in a `u32` mask**, so a table has at most 32 columns (hidden ones
  included). That is why revision 7's per-view inputs are table 20 and not more view columns.
- **Records** (`wire_record!`, ruling R34) are one of a thing, or a ring's entry: a 4-byte header (opcode `u16`, the
  family 32 in its high byte and the record's kind in its low; version `u16`), then the fields, each on its own width,
  the stride rounded up to the widest field (8 with an `f64` or `u64`, else 4). The offsets below count the header.
- **Zero means "the host said nothing"**: a field or column nobody fills is zero, and zero is what the stage does
  when told nothing (`FrameSettings.lod_bias` 0 is read as 1, for one).

## 2. Tables

Thirty-three tables. 1 to 9, 14 to 16, 19, revision 11's 21, 23 to 26, 28, 30 and 31 and revision 15's 32 and 33 are
written by TypeScript (25's last two columns by the core); 10 to 13 by the core; 17, 18, 20, 22, 27 and 29 are lists
TypeScript rewrites each frame. Row tables are 1 to 5, 7 to 9, 14 to 16, 19, 21, 23 to 26, 28 and 30 to 33 (7 to 9
have handles but no dirty group); lists are 6, 10 to 13, 17, 18, 20, 22, 27 and 29. `Diagnostics` counts the live rows
of ids 0 to 15 in `rows_live`, 16 to 31 in `rows_live_high` and 32 to 47 in `rows_live_top`.

### Table 1: `Drawable`

A row table, 32 columns, dirty groups TRANSFORM, MESH, MATERIAL, FLAGS, PARAMS, IDENTITY; 378 bytes a row, 378064 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `flags` | u16 | Ts | hot | FLAGS | 3008 |  |
| 3 | `world_bounds` | f32×8 | Core | hot |  | 5008 |  |
| 4 | `layer_mask` | u32 | Ts | hot | FLAGS | 37008 |  |
| 5 | `vis_slot` | u32 | Ts | hot | FLAGS | 41008 |  |
| 6 | `sort_id` | u32 | Ts | hot | FLAGS | 45008 |  |
| 7 | `vis_mask` | u32 | Core | hot |  | 49008 |  |
| 8 | `level` | u8 | Core | hot |  | 53008 |  |
| 9 | `fade_in` | f32 | Core | hot |  | 54016 |  |
| 10 | `fade_out` | f32 | Core | hot |  | 58016 |  |
| 11 | `batch_key` | u64 | Core | hot |  | 62016 |  |
| 12 | `sort_offset` | f32 | Ts | hot | FLAGS | 70016 |  |
| 13 | `level_batch` | u32×8 | Ts | dirty | MESH | 74016 |  |
| 14 | `world` | f32×16 | Ts | dirty | TRANSFORM | 106048 |  |
| 15 | `prev_world` | f32×16 | Core | dirty |  | 170048 |  |
| 16 | `mesh` | u32 | Ts | dirty | MESH | 234048 |  |
| 17 | `mat_first` | u32 | Ts | dirty | MATERIAL | 238048 |  |
| 18 | `mat_count` | u16 | Ts | dirty | MATERIAL | 242048 |  |
| 19 | `lod_group` | u32 | Ts | dirty | MESH | 244048 |  |
| 20 | `lod_bias` | f32 | Ts | dirty | MESH | 248048 |  |
| 21 | `render_layer` | u8 | Ts | dirty | FLAGS | 252048 |  |
| 22 | `params` | f32×16 | Ts | dirty | PARAMS | 253056 |  |
| 23 | `lightmap` | u32 | Ts | dirty | MATERIAL | 317056 |  |
| 24 | `probe` | u32 | Ts | dirty | MATERIAL | 321056 |  |
| 25 | `skin_palette` | u32 | Ts | cold | IDENTITY | 325056 |  |
| 26 | `skin_mesh_instance` | u32 | Ts | cold | IDENTITY | 329056 |  |
| 27 | `owner` | u32 | Ts | cold | IDENTITY | 333056 |  |
| 28 | `caster_batch` | u32×8 | Ts | dirty | MESH | 337056 |  |
| 29 | `occlusion_role` | u8 | Ts | hot | FLAGS | 369056 | 7 |
| 30 | `occluder` | u32 | Ts | hot | FLAGS | 370064 | 7 |
| 31 | `block` | u32 | Ts | cold | IDENTITY | 374064 | 11 |

### Table 2: `Batch`

A row table, 10 columns, dirty groups ALL; 29 bytes a row, 29008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 |  |
| 3 | `mesh` | u32 | Ts | cold | ALL | 5008 |  |
| 4 | `material` | u32 | Ts | cold | ALL | 9008 |  |
| 5 | `submesh_first` | u32 | Ts | cold | ALL | 13008 |  |
| 6 | `submesh_count` | u16 | Ts | cold | ALL | 17008 |  |
| 7 | `fade_batch` | u32 | Ts | hot | ALL | 19008 |  |
| 8 | `material_count` | u16 | Ts | cold | ALL | 23008 |  |
| 9 | `lightmap` | u32 | Ts | cold | ALL | 25008 | 11 |

### Table 3: `Mesh`

A row table, 21 columns, dirty groups ALL; 108 bytes a row, 108024 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `flags` | u16 | Ts | cold | ALL | 3008 |  |
| 3 | `vertex_layout` | u16 | Ts | cold | ALL | 5008 |  |
| 4 | `index_format` | u8 | Ts | cold | ALL | 7008 |  |
| 5 | `residency` | u8 | Ts | cold | ALL | 8016 |  |
| 6 | `vertex_count` | u32 | Ts | cold | ALL | 9024 |  |
| 7 | `index_count` | u32 | Ts | cold | ALL | 13024 |  |
| 8 | `local_bounds` | f32×6 | Ts | hot | ALL | 17024 |  |
| 9 | `submesh_first` | u32 | Ts | cold | ALL | 41024 |  |
| 10 | `submesh_count` | u16 | Ts | cold | ALL | 45024 |  |
| 11 | `lod_level` | u32×8 | Ts | cold | ALL | 47024 |  |
| 12 | `gpu_vertex` | u32 | Core | cold |  | 79024 |  |
| 13 | `gpu_index` | u32 | Core | cold |  | 83024 |  |
| 14 | `cpu_geom_offset` | u32 | Ts | cold | ALL | 87024 |  |
| 15 | `cpu_geom_len` | u32 | Ts | cold | ALL | 91024 |  |
| 16 | `streams` | u16 | Ts | cold | ALL | 95024 | 11 |
| 17 | `morph_targets` | u16 | Ts | cold | ALL | 97024 | 11 |
| 18 | `cluster_model` | u32 | Ts | cold | ALL | 99024 | 11 |
| 19 | `gpu_streams` | u32 | Core | cold |  | 103024 | 11 |
| 20 | `field_shape` | u8 | Ts | cold | ALL | 107024 | 15 |

### Table 4: `Submesh`

A row table, 6 columns, dirty groups ALL; 15 bytes a row, 15008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `index_start` | u32 | Ts | cold | ALL | 3008 |  |
| 3 | `index_count` | u32 | Ts | cold | ALL | 7008 |  |
| 4 | `material_slot` | u16 | Ts | cold | ALL | 11008 |  |
| 5 | `flags` | u16 | Ts | cold | ALL | 13008 |  |

### Table 5: `Material`

A row table, 32 columns, dirty groups ALL; 231 bytes a row, 231040 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `surface` | u8 | Ts | cold | ALL | 3008 |  |
| 3 | `flags` | u8 | Ts | cold | ALL | 4016 |  |
| 4 | `alpha_cutoff` | f32 | Ts | cold | ALL | 5024 |  |
| 5 | `alpha_slot` | u32 | Ts | cold | ALL | 9024 | 6 |
| 6 | `alpha_uv` | f32×4 | Ts | cold | ALL | 13024 |  |
| 7 | `version` | u32 | Ts | cold | ALL | 29024 |  |
| 8 | `base_color` | f32×4 | Ts | cold | ALL | 33024 | 8 |
| 9 | `metallic` | f32 | Ts | cold | ALL | 49024 | 8 |
| 10 | `roughness` | f32 | Ts | cold | ALL | 53024 | 8 |
| 11 | `normal_scale` | f32 | Ts | cold | ALL | 57024 | 8 |
| 12 | `emissive` | f32×4 | Ts | cold | ALL | 61024 | 8 |
| 13 | `base_color_texture` | u32 | Ts | cold | ALL | 77024 | 8 |
| 14 | `normal_texture` | u32 | Ts | cold | ALL | 81024 | 8 |
| 15 | `metal_rough_texture` | u32 | Ts | cold | ALL | 85024 | 8 |
| 16 | `emissive_texture` | u32 | Ts | cold | ALL | 89024 | 8 |
| 17 | `uv_transform` | f32×4 | Ts | cold | ALL | 93024 | 8 |
| 18 | `sampler` | u16 | Ts | cold | ALL | 109024 | 8 |
| 19 | `surface_flags` | u16 | Ts | cold | ALL | 111024 | 8 |
| 20 | `geometry_flags` | u8 | Ts | cold | ALL | 113024 | 8 |
| 21 | `reactive` | f32 | Ts | cold | ALL | 114032 | 8 |
| 22 | `f0_factor` | f32 | Ts | cold | ALL | 118032 | 8 |
| 23 | `uv_rotation` | f32 | Ts | cold | ALL | 122032 | 9 |
| 24 | `shading_model` | u8 | Ts | cold | ALL | 126032 | 11 |
| 25 | `shading_params` | f32×8 | Ts | cold | ALL | 127040 | 11 |
| 26 | `shader` | u32 | Ts | cold | ALL | 159040 | 12 |
| 27 | `keywords` | u32×2 | Ts | cold | ALL | 163040 | 12 |
| 28 | `features` | u32×2 | Ts | cold | ALL | 171040 | 12 |
| 29 | `values` | u32×4 | Ts | cold | ALL | 179040 | 12 |
| 30 | `textures` | u32×8 | Ts | cold | ALL | 195040 | 12 |
| 31 | `texture_samplers` | u32 | Ts | cold | ALL | 227040 | 12 |

### Table 6: `ViewInputs`

A list, 5 columns, no dirty group; 8 bytes a row, 8032 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `levels` | u8 | Ts | hot |  | 0 |  |
| 1 | `hidden` | u8 | Ts | hot |  | 1008 |  |
| 2 | `fade_levels` | u8 | Ts | hot |  | 2016 |  |
| 3 | `caster_levels` | u8 | Ts | hot |  | 3024 |  |
| 4 | `fade` | f32 | Ts | hot |  | 4032 |  |

### Table 7: `View`

A row table, 32 columns, no dirty group; 546 bytes a row, 546032 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `view_id` | u32 | Ts | hot |  | 3008 |  |
| 3 | `key_hash` | u32 | Ts | hot |  | 7008 |  |
| 4 | `kind` | u8 | Ts | hot |  | 11008 |  |
| 5 | `cascade_count` | u8 | Ts | hot |  | 12016 |  |
| 6 | `flags` | u16 | Ts | hot |  | 13024 |  |
| 7 | `width` | u16 | Ts | hot |  | 15024 |  |
| 8 | `height` | u16 | Ts | hot |  | 17024 |  |
| 9 | `dr_scale` | f32 | Ts | hot |  | 19024 |  |
| 10 | `near` | f32 | Ts | hot |  | 23024 |  |
| 11 | `far` | f32 | Ts | hot |  | 27024 |  |
| 12 | `fov_y` | f32 | Ts | hot |  | 31024 |  |
| 13 | `jitter` | f32×2 | Ts | hot |  | 35024 |  |
| 14 | `view_projection` | f32×16 | Ts | hot |  | 43024 |  |
| 15 | `planes` | f32×24 | Ts | hot |  | 107024 |  |
| 16 | `draws_per_queue` | u32×8 | Core | hot |  | 203024 |  |
| 17 | `lod_counts` | u32×4 | Core | hot |  | 235024 |  |
| 18 | `view_matrix` | f32×16 | Ts | cold |  | 251024 | 6 |
| 19 | `projection` | f32×16 | Ts | cold |  | 315024 | 6 |
| 20 | `rect` | f32×4 | Ts | cold |  | 379024 | 6 |
| 21 | `clear` | f32×4 | Ts | cold |  | 395024 | 6 |
| 22 | `backdrop` | f32×4 | Ts | cold |  | 411024 | 6 |
| 23 | `post` | u32 | Ts | cold |  | 427024 | 6 |
| 24 | `prev_view_projection` | f32×16 | Ts | cold |  | 431024 | 8 |
| 25 | `viewport` | f32×4 | Ts | cold |  | 495024 | 8 |
| 26 | `prev_jitter` | f32×2 | Ts | cold |  | 511024 | 8 |
| 27 | `origin_shift` | f32×4 | Ts | cold |  | 519024 | 8 |
| 28 | `geometry_targets` | u16 | Ts | cold |  | 535024 | 8 |
| 29 | `present_surface` | u32 | Ts | cold |  | 537024 | 8 |
| 30 | `tone_curve` | u8 | Ts | cold |  | 541024 | 9 |
| 31 | `exposure` | f32 | Ts | cold |  | 542032 | 9 |

### Table 8: `Pass`

A row table, 16 columns, no dirty group; 28 bytes a row, 28040 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `kind` | u8 | Both | hot |  | 3008 |  |
| 3 | `which` | u8 | Both | hot |  | 4016 |  |
| 4 | `flags` | u16 | Both | hot |  | 5024 |  |
| 5 | `view` | u16 | Both | hot |  | 7024 |  |
| 6 | `layer_mask_lo` | u16 | Both | hot |  | 9024 |  |
| 7 | `layer_mask_hi` | u16 | Both | hot |  | 11024 |  |
| 8 | `key_hash` | u32 | Both | cold |  | 13024 |  |
| 9 | `target_slot` | u16 | Both | cold |  | 17024 | 7 |
| 10 | `target_layer` | u16 | Both | cold |  | 19024 | 7 |
| 11 | `source_slot` | u16 | Both | cold |  | 21024 | 7 |
| 12 | `source_layer` | u16 | Both | cold |  | 23024 | 7 |
| 13 | `load_mask` | u8 | Both | cold |  | 25024 | 7 |
| 14 | `group` | u8 | Both | hot |  | 26032 | 7 |
| 15 | `graph_target` | u8 | Both | cold |  | 27040 | 10 |

### Table 9: `CascadeView`

A row table, 18 columns, no dirty group; 407 bytes a row, 407024 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 |  |
| 1 | `gen` | u16 | Core | cold |  | 1008 |  |
| 2 | `light` | u32 | Both | cold |  | 3008 |  |
| 3 | `layer` | u8 | Both | cold |  | 7008 |  |
| 4 | `plane_count` | u8 | Both | hot |  | 8016 |  |
| 5 | `flags` | u16 | Both | cold |  | 9024 |  |
| 6 | `map_size` | u16 | Both | cold |  | 11024 |  |
| 7 | `texture_slot` | u16 | Both | cold |  | 13024 |  |
| 8 | `view_projection` | f32×16 | Both | hot |  | 15024 |  |
| 9 | `planes` | f32×64 | Both | hot |  | 79024 |  |
| 10 | `caster_size` | f32×4 | Both | hot |  | 335024 |  |
| 11 | `depth_bias` | f32 | Both | cold |  | 351024 |  |
| 12 | `normal_bias` | f32 | Both | cold |  | 355024 |  |
| 13 | `min_z` | f32 | Both | cold |  | 359024 |  |
| 14 | `max_z` | f32 | Both | cold |  | 363024 |  |
| 15 | `light_dir` | f32×4 | Both | cold |  | 367024 |  |
| 16 | `light_pos` | f32×4 | Both | cold |  | 383024 | 7 |
| 17 | `split` | f32×2 | Both | cold |  | 399024 | 10 |

### Table 10: `PassRange`

A list, 5 columns, no dirty group; 16 bytes a row, 16000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `pass` | u16 | Core | hot |  | 0 |  |
| 1 | `flags` | u16 | Core | hot |  | 2000 |  |
| 2 | `batch` | u32 | Core | hot |  | 4000 |  |
| 3 | `first` | u32 | Core | hot |  | 8000 |  |
| 4 | `count` | u32 | Core | hot |  | 12000 |  |

### Table 11: `Caster`

A list, 8 columns, no dirty group; 48 bytes a row, 48000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `caster_id` | u32 | Core | hot |  | 0 |  |
| 1 | `drawable` | u32 | Core | hot |  | 4000 |  |
| 2 | `submesh` | u16 | Core | cold |  | 8000 |  |
| 3 | `flags` | u16 | Core | hot |  | 10000 |  |
| 4 | `instance` | u32 | Core | hot |  | 12000 |  |
| 5 | `bounds` | f32×6 | Core | hot |  | 16000 |  |
| 6 | `version` | u32 | Core | hot |  | 40000 |  |
| 7 | `batch` | u32 | Core | cold |  | 44000 |  |

### Table 12: `Moved`

A list, 1 columns, no dirty group; 4 bytes a row, 4000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `caster` | u32 | Core | hot |  | 0 |  |

### Table 13: `Instance`

A list, 7 columns, no dirty group; 160 bytes a row, 160000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `inst_world` | f32×16 | Core | hot |  | 0 |  |
| 1 | `inst_prev` | f32×16 | Core | hot |  | 64000 |  |
| 2 | `inst_fade` | f32 | Core | hot |  | 128000 |  |
| 3 | `inst_st` | f32×4 | Core | hot |  | 132000 |  |
| 4 | `inst_row` | u32 | Core | hot |  | 148000 |  |
| 5 | `inst_from` | u32 | Core | hot |  | 152000 |  |
| 6 | `inst_run` | u32 | Core | hot |  | 156000 |  |

### Table 14: `Light`

A row table, 28 columns, dirty groups ALL; 164 bytes a row, 164064 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 6 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 6 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 6 |
| 3 | `kind` | u8 | Ts | hot | ALL | 5008 | 6 |
| 4 | `position_range` | f32×4 | Ts | hot | ALL | 6016 | 6 |
| 5 | `layer_mask` | u32 | Ts | hot | ALL | 22016 | 6 |
| 6 | `importance` | f32 | Ts | hot | ALL | 26016 | 6 |
| 7 | `direction` | f32×4 | Ts | dirty | ALL | 30016 | 6 |
| 8 | `color` | f32×4 | Ts | dirty | ALL | 46016 | 6 |
| 9 | `intensity` | f32 | Ts | dirty | ALL | 62016 | 6 |
| 10 | `unit` | u8 | Ts | cold | ALL | 66016 | 6 |
| 11 | `spot_angles` | f32×2 | Ts | dirty | ALL | 67024 | 6 |
| 12 | `tangent` | f32×4 | Ts | dirty | ALL | 75024 | 6 |
| 13 | `area_shape` | u8 | Ts | dirty | ALL | 91024 | 6 |
| 14 | `area_size` | f32×2 | Ts | dirty | ALL | 92032 | 6 |
| 15 | `source_size` | f32 | Ts | dirty | ALL | 100032 | 6 |
| 16 | `shadow_filter` | u8 | Ts | dirty | ALL | 104032 | 6 |
| 17 | `shadow_method` | u8 | Ts | dirty | ALL | 105040 | 6 |
| 18 | `shadow_size_log2` | u8 | Ts | dirty | ALL | 106048 | 6 |
| 19 | `cascade_count` | u8 | Ts | dirty | ALL | 107056 | 6 |
| 20 | `shadow_params` | f32×4 | Ts | dirty | ALL | 108064 | 6 |
| 21 | `cookie` | u32 | Ts | dirty | ALL | 124064 | 6 |
| 22 | `cookie_tiling` | f32×4 | Ts | dirty | ALL | 128064 | 6 |
| 23 | `ies` | u32 | Ts | dirty | ALL | 144064 | 6 |
| 24 | `volumetric` | f32 | Ts | dirty | ALL | 148064 | 6 |
| 25 | `contact_shadow_length` | f32 | Ts | dirty | ALL | 152064 | 6 |
| 26 | `owner` | u32 | Ts | cold | ALL | 156064 | 6 |
| 27 | `shadow_caster_budget` | u32 | Ts | dirty | ALL | 160064 | 7 |

### Table 15: `Probe`

A row table, 17 columns, dirty groups ALL; 90 bytes a row, 90016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 6 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 6 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 6 |
| 3 | `kind` | u8 | Ts | hot | ALL | 5008 | 6 |
| 4 | `position` | f32×4 | Ts | hot | ALL | 6016 | 6 |
| 5 | `extent` | f32×4 | Ts | hot | ALL | 22016 | 6 |
| 6 | `layer_mask` | u32 | Ts | hot | ALL | 38016 | 6 |
| 7 | `priority` | i32 | Ts | hot | ALL | 42016 | 6 |
| 8 | `rotation` | f32×4 | Ts | dirty | ALL | 46016 | 6 |
| 9 | `blend_distance` | f32 | Ts | dirty | ALL | 62016 | 6 |
| 10 | `intensity` | f32 | Ts | dirty | ALL | 66016 | 6 |
| 11 | `texture` | u32 | Ts | dirty | ALL | 70016 | 6 |
| 12 | `version` | u32 | Ts | dirty | ALL | 74016 | 6 |
| 13 | `owner` | u32 | Ts | cold | ALL | 78016 | 6 |
| 14 | `capture_slot` | u16 | Ts | dirty | ALL | 82016 | 15 |
| 15 | `resolution` | u16 | Ts | dirty | ALL | 84016 | 15 |
| 16 | `prefilter_version` | u32 | Ts | dirty | ALL | 86016 | 15 |

### Table 16: `FogVolume`

A row table, 11 columns, dirty groups ALL; 161 bytes a row, 161056 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 6 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 6 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 6 |
| 3 | `world_bounds` | f32×8 | Core | hot |  | 5008 | 6 |
| 4 | `world` | f32×16 | Ts | dirty | ALL | 37056 | 6 |
| 5 | `color_density` | f32×4 | Ts | dirty | ALL | 101056 | 6 |
| 6 | `falloff` | f32 | Ts | dirty | ALL | 117056 | 6 |
| 7 | `noise` | f32×4 | Ts | dirty | ALL | 121056 | 6 |
| 8 | `wind` | f32×4 | Ts | dirty | ALL | 137056 | 6 |
| 9 | `material` | u32 | Ts | dirty | ALL | 153056 | 6 |
| 10 | `owner` | u32 | Ts | cold | ALL | 157056 | 6 |

### Table 17: `OverlayVertex`

A list, 3 columns, no dirty group; 20 bytes a row, 20000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `position` | f32×3 | Ts | hot |  | 0 | 6 |
| 1 | `color` | u32 | Ts | hot |  | 12000 | 6 |
| 2 | `flags` | u32 | Ts | hot |  | 16000 | 6 |

### Table 18: `OverlayRange`

A list, 5 columns, no dirty group; 12 bytes a row, 12008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `first` | u32 | Ts | hot |  | 0 | 6 |
| 1 | `count` | u32 | Ts | hot |  | 4000 | 6 |
| 2 | `view` | u16 | Ts | hot |  | 8000 | 6 |
| 3 | `topology` | u8 | Ts | hot |  | 10000 | 6 |
| 4 | `flags` | u8 | Ts | hot |  | 11008 | 6 |

### Table 19: `LodGroup`

A row table, 12 columns, dirty groups ALL; 70 bytes a row, 70024 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 7 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 7 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 7 |
| 3 | `sphere` | f32×4 | Ts | hot | ALL | 5008 | 7 |
| 4 | `size` | f32 | Ts | hot | ALL | 21008 | 7 |
| 5 | `heights` | f32×8 | Ts | hot | ALL | 25008 | 7 |
| 6 | `count` | u8 | Ts | hot | ALL | 57008 | 7 |
| 7 | `force_level` | i16 | Ts | hot | ALL | 58016 | 7 |
| 8 | `fade_duration` | f32 | Ts | hot | ALL | 60016 | 7 |
| 9 | `owner` | u32 | Ts | cold | ALL | 64016 | 7 |
| 10 | `level` | u8 | Core | cold |  | 68016 | 9 |
| 11 | `hidden` | u8 | Core | cold |  | 69024 | 9 |

### Table 20: `ViewParams`

A list, 16 columns, no dirty group; 96 bytes a row, 96016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `eye` | f64×3 | Ts | hot |  | 0 | 7 |
| 1 | `fov_y` | f64 | Ts | hot |  | 24000 | 7 |
| 2 | `ortho_half_height` | f64 | Ts | hot |  | 32000 | 7 |
| 3 | `near` | f64 | Ts | hot |  | 40000 | 7 |
| 4 | `far` | f64 | Ts | hot |  | 48000 | 7 |
| 5 | `sx` | f64 | Ts | hot |  | 56000 | 7 |
| 6 | `sy` | f64 | Ts | hot |  | 64000 | 7 |
| 7 | `layer_mask` | u32 | Ts | hot |  | 72000 | 7 |
| 8 | `level_offset` | u8 | Ts | hot |  | 76000 | 7 |
| 9 | `lod_parent` | u8 | Ts | hot |  | 77008 | 7 |
| 10 | `preview_group` | u32 | Ts | hot |  | 78016 | 7 |
| 11 | `preview_level` | i16 | Ts | hot |  | 82016 | 7 |
| 12 | `target_width` | u16 | Ts | cold |  | 84016 | 7 |
| 13 | `target_height` | u16 | Ts | cold |  | 86016 | 7 |
| 14 | `owner` | u32 | Ts | cold |  | 88016 | 7 |
| 15 | `sharpening` | f32 | Ts | cold |  | 92016 | 15 |

### Table 21: `SkinInstance`

A row table, 10 columns, dirty groups ALL; 29 bytes a row, 29008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `mesh` | u32 | Ts | hot | ALL | 5008 | 11 |
| 4 | `palette` | u32 | Ts | hot | ALL | 9008 | 11 |
| 5 | `joints` | u16 | Ts | hot | ALL | 13008 | 11 |
| 6 | `morph_first` | u32 | Ts | hot | ALL | 15008 | 11 |
| 7 | `morph_count` | u16 | Ts | hot | ALL | 19008 | 11 |
| 8 | `output` | u32 | Core | cold |  | 21008 | 11 |
| 9 | `owner` | u32 | Ts | cold | ALL | 25008 | 11 |

### Table 22: `MorphWeight`

A list, 1 columns, no dirty group; 4 bytes a row, 4000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `weight` | f32 | Ts | hot |  | 0 | 11 |

### Table 23: `StaticBlock`

A row table, 9 columns, dirty groups ALL; 46 bytes a row, 46008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `layer_mask` | u32 | Ts | hot | ALL | 5008 | 11 |
| 4 | `fade` | f32 | Ts | hot | ALL | 9008 | 11 |
| 5 | `bounds` | f32×6 | Ts | hot | ALL | 13008 | 11 |
| 6 | `caster_texel` | f32 | Ts | cold | ALL | 37008 | 11 |
| 7 | `cell` | u32 | Ts | cold | ALL | 41008 | 11 |
| 8 | `level` | u8 | Ts | cold | ALL | 45008 | 11 |

### Table 24: `ClusterModel`

A row table, 9 columns, dirty groups ALL; 27 bytes a row, 27008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `nodes` | u32 | Ts | cold | ALL | 5008 | 11 |
| 4 | `groups` | u32 | Ts | cold | ALL | 9008 | 11 |
| 5 | `clusters` | u32 | Ts | cold | ALL | 13008 | 11 |
| 6 | `pages` | u32 | Ts | cold | ALL | 17008 | 11 |
| 7 | `surfaces` | u16 | Ts | cold | ALL | 21008 | 11 |
| 8 | `data` | u32 | Ts | cold | ALL | 23008 | 11 |

### Table 25: `ClusterPage`

A row table, 12 columns, dirty groups ALL; 36 bytes a row, 36016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `model` | u32 | Ts | hot | ALL | 5008 | 11 |
| 4 | `index` | u32 | Ts | cold | ALL | 9008 | 11 |
| 5 | `first_group` | u32 | Ts | cold | ALL | 13008 | 11 |
| 6 | `group_count` | u16 | Ts | cold | ALL | 17008 | 11 |
| 7 | `level` | u8 | Ts | cold | ALL | 19008 | 11 |
| 8 | `bytes` | u32 | Ts | cold | ALL | 20016 | 11 |
| 9 | `pool_offset` | u32 | Core | cold |  | 24016 | 11 |
| 10 | `wanted` | u32 | Core | cold |  | 28016 | 11 |
| 11 | `drawn` | u32 | Core | cold |  | 32016 | 11 |

### Table 26: `CrowdArchetype`

A row table, 10 columns, dirty groups ALL; 53 bytes a row, 53008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `meshes` | u32×5 | Ts | hot | ALL | 5008 | 11 |
| 4 | `material` | u32 | Ts | cold | ALL | 25008 | 11 |
| 5 | `impostor_material` | u32 | Ts | cold | ALL | 29008 | 11 |
| 6 | `lod1` | f32 | Ts | hot | ALL | 33008 | 11 |
| 7 | `max_distance` | f32 | Ts | hot | ALL | 37008 | 11 |
| 8 | `size` | f32×2 | Ts | hot | ALL | 41008 | 11 |
| 9 | `clips` | u32 | Ts | cold | ALL | 49008 | 11 |

### Table 27: `CrowdAgent`

A list, 7 columns, no dirty group; 32 bytes a row, 32000 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `position` | f32×3 | Ts | hot |  | 0 | 11 |
| 1 | `heading` | f32 | Ts | hot |  | 12000 | 11 |
| 2 | `clips` | u32 | Ts | hot |  | 16000 | 11 |
| 3 | `phases` | u32 | Ts | hot |  | 20000 | 11 |
| 4 | `look` | u32 | Ts | hot |  | 24000 | 11 |
| 5 | `archetype` | u16 | Ts | hot |  | 28000 | 11 |
| 6 | `flags` | u16 | Ts | hot |  | 30000 | 11 |

### Table 28: `Terrain`

A row table, 15 columns, dirty groups ALL; 262 bytes a row, 262016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `origin` | f32×4 | Ts | hot | ALL | 5008 | 11 |
| 4 | `size` | f32×4 | Ts | hot | ALL | 21008 | 11 |
| 5 | `height` | u32 | Ts | cold | ALL | 37008 | 11 |
| 6 | `splat` | u32×2 | Ts | cold | ALL | 41008 | 11 |
| 7 | `albedo` | u32 | Ts | cold | ALL | 49008 | 11 |
| 8 | `normal` | u32 | Ts | cold | ALL | 53008 | 11 |
| 9 | `layer_count` | u8 | Ts | cold | ALL | 57008 | 11 |
| 10 | `layers` | f32×32 | Ts | cold | ALL | 58016 | 11 |
| 11 | `triplanar` | f32 | Ts | cold | ALL | 186016 | 11 |
| 12 | `owner` | u32 | Ts | cold | ALL | 190016 | 11 |
| 13 | `world` | f32×16 | Ts | hot | ALL | 194016 | 13 |
| 14 | `material` | u32 | Ts | cold | ALL | 258016 | 13 |

### Table 29: `TerrainPatch`

A list, 8 columns, no dirty group; 38 bytes a row, 38016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `terrain` | u32 | Ts | hot |  | 0 | 11 |
| 1 | `origin` | f32×2 | Ts | hot |  | 4000 | 11 |
| 2 | `span` | f32 | Ts | hot |  | 12000 | 11 |
| 3 | `skirt` | f32 | Ts | hot |  | 16000 | 11 |
| 4 | `range` | f32×2 | Ts | hot |  | 20000 | 11 |
| 5 | `level` | u8 | Ts | hot |  | 28000 | 11 |
| 6 | `stitch` | u8 | Ts | hot |  | 29008 | 11 |
| 7 | `corner` | f32×2 | Ts | hot |  | 30016 | 13 |

### Table 30: `TerrainDetail`

A row table, 18 columns, dirty groups ALL; 104 bytes a row, 104016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `terrain` | u32 | Ts | hot | ALL | 5008 | 11 |
| 4 | `bounds` | f32×6 | Ts | hot | ALL | 9008 | 11 |
| 5 | `distance` | f32 | Ts | hot | ALL | 33008 | 11 |
| 6 | `mesh` | u32 | Ts | cold | ALL | 37008 | 11 |
| 7 | `material` | u32 | Ts | cold | ALL | 41008 | 11 |
| 8 | `healthy` | f32×4 | Ts | cold | ALL | 45008 | 11 |
| 9 | `dry` | f32×4 | Ts | cold | ALL | 61008 | 11 |
| 10 | `instance_count` | u32 | Ts | cold | ALL | 77008 | 11 |
| 11 | `instances` | u32 | Ts | cold | ALL | 81008 | 11 |
| 12 | `kind` | u8 | Ts | cold | ALL | 85008 | 11 |
| 13 | `first_instance` | u32 | Ts | cold | ALL | 86016 | 13 |
| 14 | `sway` | f32 | Ts | cold | ALL | 90016 | 13 |
| 15 | `density` | f32 | Ts | cold | ALL | 94016 | 13 |
| 16 | `mesh_height` | f32 | Ts | cold | ALL | 98016 | 13 |
| 17 | `material_count` | u16 | Ts | cold | ALL | 102016 | 13 |

### Table 31: `Lightmap`

A row table, 6 columns, dirty groups ALL; 17 bytes a row, 17008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 11 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 11 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 11 |
| 3 | `light` | u32 | Ts | cold | ALL | 5008 | 11 |
| 4 | `direction` | u32 | Ts | cold | ALL | 9008 | 11 |
| 5 | `scale` | f32 | Ts | cold | ALL | 13008 | 11 |

### Table 32: `Decal`

A row table, 15 columns, dirty groups ALL; 146 bytes a row, 146016 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 15 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 15 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 15 |
| 3 | `blend` | u8 | Ts | hot | ALL | 5008 | 15 |
| 4 | `world` | f32×16 | Ts | hot | ALL | 6016 | 15 |
| 5 | `draw_distance` | f32 | Ts | hot | ALL | 70016 | 15 |
| 6 | `fade_range` | f32 | Ts | hot | ALL | 74016 | 15 |
| 7 | `order` | f32 | Ts | hot | ALL | 78016 | 15 |
| 8 | `material` | u32 | Ts | hot | ALL | 82016 | 15 |
| 9 | `color` | f32×4 | Ts | dirty | ALL | 86016 | 15 |
| 10 | `uv` | f32×4 | Ts | dirty | ALL | 102016 | 15 |
| 11 | `angle_fade` | f32×2 | Ts | dirty | ALL | 118016 | 15 |
| 12 | `edge_fade` | f32×3 | Ts | dirty | ALL | 126016 | 15 |
| 13 | `normal_blend` | f32 | Ts | dirty | ALL | 138016 | 15 |
| 14 | `owner` | u32 | Ts | cold | ALL | 142016 | 15 |

### Table 33: `FieldInstance`

A row table, 8 columns, dirty groups ALL; 49 bytes a row, 49008 bytes at 1,000 rows.

| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |
|---|---|---|---|---|---|---|---|
| 0 | `dirty` | u8 | Both | hot |  | 0 | 15 |
| 1 | `gen` | u16 | Core | cold |  | 1008 | 15 |
| 2 | `flags` | u16 | Ts | hot | ALL | 3008 | 15 |
| 3 | `drawable` | u32 | Ts | hot | ALL | 5008 | 15 |
| 4 | `terrain` | u32 | Ts | hot | ALL | 9008 | 15 |
| 5 | `heights` | f32×2 | Ts | dirty | ALL | 13008 | 15 |
| 6 | `albedo` | f32×4 | Ts | dirty | ALL | 21008 | 15 |
| 7 | `emission` | f32×3 | Ts | dirty | ALL | 37008 | 15 |

## 3. Records

Thirty-three records, kinds 1 to 33 of the render family (32). `FrameSettings` and `Capacities` are written by the host
into the args block before `frame_begin`; `PlanSummary` and `Diagnostics` are the core's answers; kinds 4 and 5 are
the worker packet's; 6 to 10 and 14 to 17 are ring entries, and each ring starts with a `RingHeader` (12);
`CoreConfig` is read once by `core_init`; `ViewRequest` is what `plan_views` reads, back to back, and
`OccluderGeometry` and `Occluder` are what `occlusion_geometry` and `occlusion_occluder` read (a geometry of no
triangles, and an occluder of no geometries, free what the id held; the host may then use the id again, a geometry's
once no occluder names it). 21 to 24 are the queries' and 25 the draw log's (section 9). 26 to 30 are the **frame
records**, which follow `FrameSettings` in a frame that has them, 31 and 32 the light atlases' and 33 a mesh's own distance field (section 26).
`FrameSettings` keeps its 520 bytes for good: revisions 6 and 7 took its reserved words, and what is left of them is
`reserved`.

### Record 1: `FrameSettings`

Opcode `0x2001`, 520 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 |  |
| `flags` | u32 | 8 |  |
| `dt` | f32 | 12 |  |
| `view_count` | u16 | 16 |  |
| `pass_count` | u16 | 18 |  |
| `cascade_count` | u16 | 20 |  |
| `time` | f64 | 24 |  |
| `render_origin` | f64×3 | 32 |  |
| `settle_frames` | u16 | 56 |  |
| `shadow_quality` | u8 | 58 | 6 |
| `upscale_mode` | u8 | 59 | 6 |
| `fog_mode` | u8 | 60 | 6 |
| `fog_flags` | u8 | 61 | 6 |
| `environment_flags` | u8 | 62 | 6 |
| `max_frames_in_flight` | u8 | 63 | 6 |
| `dr_scale_min` | f32 | 64 | 6 |
| `dr_scale_max` | f32 | 68 | 6 |
| `exposure` | f32 | 72 | 6 |
| `timing_wanted` | u32 | 76 | 6 |
| `capture_seed` | u32 | 80 | 6 |
| `pipeline_budget` | u32 | 84 | 6 |
| `environment_map` | u32 | 88 | 6 |
| `fog_material` | u32 | 92 | 6 |
| `clear_color` | f32×4 | 96 | 6 |
| `fog_color` | f32×4 | 112 | 6 |
| `fog_distance` | f32×4 | 128 | 6 |
| `height_fog` | f32×4 | 144 | 6 |
| `volumetric_fog` | f32×4 | 160 | 6 |
| `fog_albedo` | f32×4 | 176 | 6 |
| `fog_wind` | f32×3 | 192 | 6 |
| `fog_grid` | f32 | 204 | 15 |
| `environment` | f32×4 | 208 | 6 |
| `lod_bias` | f64 | 224 | 7 |
| `shadow_distance` | f64 | 232 | 7 |
| `overlay_vertex_count` | u32 | 240 | 7 |
| `overlay_range_count` | u32 | 244 | 7 |
| `occluder_budget` | u32 | 248 | 7 |
| `lod_first_level` | u8 | 252 | 7 |
| `many_lights` | u8 | 253 | 15 |
| `occlusion_buffer` | u8 | 254 | 7 |
| `occlusion_views` | u8 | 255 | 7 |
| `particle_quality` | u8 | 256 | 7 |
| `reserved_bytes` | u8 | 257 | 7 |
| `tier_flags` | u16 | 258 | 15 |
| `fog_light` | f32×4 | 260 | 7 |
| `palette_bytes` | u32 | 276 | 8 |
| `shadow_map_log2` | u8 | 280 | 10 |
| `shadow_cascades` | u8 | 281 | 10 |
| `cascaded_lights` | u8 | 282 | 10 |
| `reserved_shadow` | u8 | 283 | 10 |
| `cascade_lambda` | f32 | 284 | 10 |
| `cascade_blend` | f32 | 288 | 10 |
| `shadow_caster_threshold` | f32 | 292 | 10 |
| `morph_weight_count` | u32 | 296 | 11 |
| `crowd_agent_count` | u32 | 300 | 11 |
| `terrain_patch_count` | u32 | 304 | 11 |
| `detail_wind` | f32×4 | 308 | 11 |
| `detail_pulse` | f32 | 324 | 11 |
| `texture_anisotropy` | u32 | 328 | 12 |
| `texture_mip_bias` | f32 | 332 | 12 |
| `fade_time` | f64 | 336 | 14 |
| `environment_image` | u32 | 344 | 15 |
| `environment_prefilter_version` | u32 | 348 | 15 |
| `cookie_atlas_size` | u32 | 352 | 15 |
| `frame_record_bytes` | u32 | 356 | 15 |
| `reserved` | u32×39 | 360 |  |

### Record 2: `Capacities`

Opcode `0x2002`, 148 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `drawables` | u32 | 4 |  |
| `batches` | u32 | 8 |  |
| `meshes` | u32 | 12 |  |
| `submeshes` | u32 | 16 |  |
| `materials` | u32 | 20 |  |
| `views` | u32 | 24 |  |
| `passes` | u32 | 28 |  |
| `cascades` | u32 | 32 |  |
| `vis_slots` | u32 | 36 |  |
| `instances` | u32 | 40 |  |
| `ranges` | u32 | 44 |  |
| `casters` | u32 | 48 |  |
| `arena_bytes` | u32 | 52 |  |
| `log_rows` | u32 | 56 |  |
| `import_slots` | u32 | 60 | 6 |
| `reserved` | u32 | 64 |  |
| `lights` | u32 | 68 | 6 |
| `probes` | u32 | 72 | 6 |
| `fog_volumes` | u32 | 76 | 6 |
| `overlay_vertices` | u32 | 80 | 6 |
| `overlay_ranges` | u32 | 84 | 6 |
| `lod_groups` | u32 | 88 | 7 |
| `palette_joints` | u32 | 92 | 7 |
| `skin_instances` | u32 | 96 | 11 |
| `morph_weights` | u32 | 100 | 11 |
| `static_blocks` | u32 | 104 | 11 |
| `cluster_models` | u32 | 108 | 11 |
| `cluster_pages` | u32 | 112 | 11 |
| `crowd_archetypes` | u32 | 116 | 11 |
| `crowd_agents` | u32 | 120 | 11 |
| `terrains` | u32 | 124 | 11 |
| `terrain_patches` | u32 | 128 | 11 |
| `terrain_details` | u32 | 132 | 11 |
| `lightmaps` | u32 | 136 | 11 |
| `decals` | u32 | 140 | 15 |
| `field_instances` | u32 | 144 | 15 |

### Record 3: `PlanSummary`

Opcode `0x2003`, 100 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 |  |
| `flags` | u32 | 8 |  |
| `view_count` | u32 | 12 |  |
| `pass_count` | u32 | 16 |  |
| `range_count` | u32 | 20 |  |
| `instance_count` | u32 | 24 |  |
| `caster_count` | u32 | 28 |  |
| `moved_count` | u32 | 32 |  |
| `draw_calls` | u32 | 36 |  |
| `triangles` | u32 | 40 |  |
| `stage_us` | u32×6 | 44 |  |
| `pass_us` | u32 | 68 |  |
| `stage_us_more` | u32×6 | 72 | 7 |
| `cascade_count` | u32 | 96 | 10 |

### Record 4: `PacketHeader`

Opcode `0x2004`, 28 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `magic` | u32 | 4 |  |
| `abi_version` | u32 | 8 |  |
| `frame` | u32 | 12 |  |
| `flags` | u32 | 16 |  |
| `section_count` | u16 | 20 |  |
| `reserved` | u16 | 22 |  |
| `byte_length` | u32 | 24 |  |

### Record 5: `PacketSection`

Opcode `0x2005`, 24 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `table` | u32 | 4 |  |
| `rows` | u32 | 8 |  |
| `column_mask` | u32 | 12 |  |
| `byte_length` | u32 | 16 |  |
| `flags` | u32 | 20 |  |

### Record 6: `PassTime`

Opcode `0x2006`, 16 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `pass_name` | u32 | 4 |  |
| `micros` | u32 | 8 |  |
| `frame` | u32 | 12 |  |

### Record 7: `PipelineDone`

Opcode `0x2007`, 16 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `key_hash` | u32 | 4 |  |
| `status` | u32 | 8 |  |
| `micros` | u32 | 12 |  |

### Record 8: `FrameDone`

Opcode `0x2008`, 12 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 |  |
| `gpu_micros` | u32 | 8 |  |

### Record 9: `Counters`

Opcode `0x2009`, 44 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 |  |
| `kind` | u32 | 8 |  |
| `values` | u32×8 | 12 |  |

### Record 10: `Error`

Opcode `0x200a`, 16 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `severity` | u8 | 4 |  |
| `code` | u16 | 6 |  |
| `text_id` | u32 | 8 |  |
| `arg` | u32 | 12 |  |

### Record 11: `Diagnostics`

Opcode `0x200b`, 340 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `stale_writes` | u32 | 4 |  |
| `create_refused` | u32 | 8 |  |
| `log_overflows` | u32 | 12 |  |
| `memory_bytes` | u32 | 16 |  |
| `grow_count` | u32 | 20 |  |
| `rows_live` | u32×16 | 24 |  |
| `pipelines_pending` | u32 | 88 |  |
| `pipelines_done` | u32 | 92 |  |
| `pipelines_failed` | u32 | 96 |  |
| `results_lost` | u32 | 100 |  |
| `errors_lost` | u32 | 104 |  |
| `packets_dropped` | u32 | 108 | 6 |
| `packets_merged` | u32 | 112 | 6 |
| `seams_last_frame` | u32 | 116 | 7 |
| `group_passes_left_last_frame` | u32 | 120 | 7 |
| `pipeline_fallback_draws` | u32 | 124 | 8 |
| `pipeline_skipped_draws` | u32 | 128 | 8 |
| `rows_live_high` | u32×16 | 132 | 6 |
| `shaders_made` | u32 | 196 | 7 |
| `gpu_culled_instances` | u32 | 200 | 11 |
| `indirect_draws` | u32 | 204 | 11 |
| `skinned_vertices` | u32 | 208 | 11 |
| `cluster_pages_drawn` | u32 | 212 | 11 |
| `cluster_pages_requested` | u32 | 216 | 11 |
| `crowd_instances` | u32 | 220 | 11 |
| `terrain_patches` | u32 | 224 | 11 |
| `terrain_tiles` | u32 | 228 | 11 |
| `errors_reported` | u32 | 232 | 12 |
| `readbacks_dropped` | u32 | 236 | 12 |
| `dispatches_refused` | u32 | 240 | 12 |
| `host_refusals` | u32 | 244 | 12 |
| `cluster_shadow_instances` | u32 | 248 | 15 |
| `cluster_shadow_layers` | u32 | 252 | 15 |
| `meshes_held` | u32 | 256 | 14 |
| `textures_live` | u32 | 260 | 14 |
| `buffers_live` | u32 | 264 | 14 |
| `rows_live_top` | u32×16 | 268 | 15 |
| `environment_settled` | u32 | 332 | 15 |
| `probe_capture` | u32 | 336 | 15 |

### Record 12: `RingHeader`

Opcode `0x200c`, 20 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `head` | u32 | 4 |  |
| `tail` | u32 | 8 |  |
| `capacity` | u32 | 12 |  |
| `lost` | u32 | 16 |  |

### Record 13: `CoreConfig`

Opcode `0x200d`, 20 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `result_ring_bytes` | u32 | 4 |  |
| `error_ring_bytes` | u32 | 8 |  |
| `initial_arena_bytes` | u32 | 12 |  |
| `tier` | u32 | 16 |  |

### Record 14: `Readback`

Opcode `0x200e`, 48 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 | 6 |
| `kind` | u32 | 8 | 6 |
| `view` | u32 | 12 | 6 |
| `values` | f32×4 | 16 | 6 |
| `ids` | u32×4 | 32 | 6 |

### Record 15: `AssetReady`

Opcode `0x200f`, 20 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `handle` | u32 | 4 | 6 |
| `kind` | u32 | 8 | 6 |
| `status` | u32 | 12 | 6 |
| `frame` | u32 | 16 | 6 |

### Record 16: `DeviceLost`

Opcode `0x2010`, 16 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 | 6 |
| `reason` | u32 | 8 | 6 |
| `text_id` | u32 | 12 | 6 |

### Record 17: `DeviceRestored`

Opcode `0x2011`, 8 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 | 6 |

### Record 18: `ViewRequest`

Opcode `0x2012`, 160 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `key_hash` | u32 | 4 | 6 |
| `owner` | u32 | 8 | 6 |
| `target` | u32 | 12 | 6 |
| `post` | u32 | 16 | 6 |
| `layer_mask` | u32 | 20 | 6 |
| `kind` | u8 | 24 | 6 |
| `projection` | u8 | 25 | 6 |
| `flags` | u16 | 26 | 6 |
| `target_width` | u16 | 28 | 6 |
| `target_height` | u16 | 30 | 6 |
| `depth` | f32 | 32 | 6 |
| `aspect` | f32 | 36 | 6 |
| `fov_y` | f32 | 40 | 6 |
| `ortho_size` | f32 | 44 | 6 |
| `near` | f32 | 48 | 6 |
| `far` | f32 | 52 | 6 |
| `rect` | f32×4 | 56 | 6 |
| `background` | f32×4 | 72 | 6 |
| `world` | f32×16 | 88 | 6 |
| `present_surface` | u32 | 152 | 8 |
| `geometry_targets` | u16 | 156 | 8 |
| `reserved` | u16 | 158 | 8 |

### Record 19: `OccluderGeometry`

Opcode `0x2013`, 40 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `positions` | u32 | 4 | 7 |
| `vertex_count` | u32 | 8 | 7 |
| `indices` | u32 | 12 | 7 |
| `triangle_count` | u32 | 16 | 7 |
| `errors` | u32 | 20 | 7 |
| `neighbors` | u32 | 24 | 7 |
| `diagonal` | f64 | 32 | 7 |

### Record 20: `Occluder`

Opcode `0x2014`, 40 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `geometries` | u32 | 4 | 7 |
| `geometry_count` | u32 | 8 | 7 |
| `local` | f32×6 | 12 | 7 |
| `opaque` | u32 | 36 | 7 |

### Record 21: `QueryRay`

Opcode `0x2015`, 32 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `origin` | f32×3 | 4 | 8 |
| `length` | f32 | 16 | 8 |
| `direction` | f32×3 | 20 | 8 |

### Record 22: `RayHit`

Opcode `0x2016`, 16 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `drawable` | u32 | 4 | 8 |
| `distance` | f32 | 8 | 8 |
| `submesh` | u16 | 12 | 8 |
| `flags` | u16 | 14 | 8 |

### Record 23: `QueryRect`

Opcode `0x2017`, 32 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `view` | u32 | 4 | 8 |
| `rect` | f32×4 | 8 | 8 |
| `first_row` | u32 | 24 | 8 |
| `reserved` | u32 | 28 | 8 |

### Record 24: `DownGrid`

Opcode `0x2018`, 48 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `origin` | f32×2 | 4 | 8 |
| `i_step` | f32×2 | 12 | 8 |
| `j_step` | f32×2 | 20 | 8 |
| `top` | f32 | 28 | 8 |
| `bottom` | f32 | 32 | 8 |
| `mask` | u32 | 36 | 8 |
| `row_start` | i32 | 40 | 8 |
| `columns` | u16 | 44 | 8 |
| `rows` | u16 | 46 | 8 |

### Record 25: `DrawLogEntry`

Opcode `0x2019`, 80 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `frame` | u32 | 4 | 8 |
| `pass_name` | u32 | 8 | 8 |
| `pipeline_key` | u32 | 12 | 8 |
| `first` | u32 | 16 | 8 |
| `count` | u32 | 20 | 8 |
| `base_vertex` | i32 | 24 | 8 |
| `first_instance` | u32 | 28 | 8 |
| `instance_count` | u32 | 32 | 8 |
| `flags` | u16 | 36 | 8 |
| `pass_index` | u16 | 38 | 8 |
| `viewport` | f32×6 | 40 | 9 |
| `scissor` | u32×4 | 64 | 9 |

### Record 26: `SkyValues`

Opcode `0x201a`, 280 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `flags` | u16 | 4 | 15 |
| `view_steps` | u8 | 6 | 15 |
| `light_steps` | u8 | 7 | 15 |
| `seconds` | f64 | 8 | 15 |
| `cloud_octaves` | u8 | 16 | 15 |
| `reserved` | u8 | 17 | 15 |
| `bake_size` | u16 | 18 | 15 |
| `bake_version` | u32 | 20 | 15 |
| `moon_texture` | u32 | 24 | 15 |
| `milky_way_texture` | u32 | 28 | 15 |
| `exposure` | f32 | 32 | 15 |
| `unit_scale` | f32 | 36 | 15 |
| `sun_direction` | f32×3 | 40 | 15 |
| `sun_radiance` | f32 | 52 | 15 |
| `moon_direction` | f32×3 | 56 | 15 |
| `moon_light` | f32 | 68 | 15 |
| `sun_tint` | f32×3 | 72 | 15 |
| `sun_disc_size` | f32 | 84 | 15 |
| `sun_disc_color` | f32×3 | 88 | 15 |
| `sun_disc_intensity` | f32 | 100 | 15 |
| `sun_disc_glow` | f32 | 104 | 15 |
| `moon_disc_size` | f32 | 108 | 15 |
| `moon_disc_intensity` | f32 | 112 | 15 |
| `moon_disc_glow` | f32 | 116 | 15 |
| `moon_color` | f32×3 | 120 | 15 |
| `rayleigh` | f32 | 132 | 15 |
| `mie` | f32 | 136 | 15 |
| `mie_anisotropy` | f32 | 140 | 15 |
| `ground_albedo` | f32×3 | 144 | 15 |
| `ground_light` | f32×3 | 156 | 15 |
| `gradient_zenith` | f32×3 | 168 | 15 |
| `gradient_horizon` | f32×3 | 180 | 15 |
| `gradient_ground` | f32×3 | 192 | 15 |
| `gradient_sharpness` | f32 | 204 | 15 |
| `star_density` | f32 | 208 | 15 |
| `star_brightness` | f32 | 212 | 15 |
| `star_twinkle` | f32 | 216 | 15 |
| `milky_way_intensity` | f32 | 220 | 15 |
| `star_rotation` | f32×9 | 224 | 15 |
| `horizon_color` | f32×3 | 260 | 15 |
| `horizon_blend` | f32 | 272 | 15 |
| `horizon_height` | f32 | 276 | 15 |

### Record 27: `CloudValues`

Opcode `0x201b`, 128 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `layer_flags` | u8×2 | 4 | 15 |
| `view_steps` | u8 | 6 | 15 |
| `reserved` | u8 | 7 | 15 |
| `light` | f32×3 | 8 | 15 |
| `ambient` | f32×3 | 20 | 15 |
| `coverage` | f32×2 | 32 | 15 |
| `density` | f32×2 | 40 | 15 |
| `scale` | f32×2 | 48 | 15 |
| `speed` | f32×2 | 56 | 15 |
| `direction` | f32×2 | 64 | 15 |
| `altitude` | f32×2 | 72 | 15 |
| `bottom` | f32×2 | 80 | 15 |
| `top` | f32×2 | 88 | 15 |
| `cloud_type` | f32×2 | 96 | 15 |
| `color` | f32×6 | 104 | 15 |

### Record 28: `AmbientOcclusion`

Opcode `0x201c`, 24 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `view` | u32 | 4 | 15 |
| `intensity` | f32 | 8 | 15 |
| `radius` | f32 | 12 | 15 |
| `ratio` | f32 | 16 | 15 |
| `samples` | u16 | 20 | 15 |
| `reserved` | u16 | 22 | 15 |

### Record 29: `VirtualShadows`

Opcode `0x201d`, 44 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `static_pages` | u16 | 4 | 15 |
| `static_pool_width` | u16 | 6 | 15 |
| `static_pool_height` | u16 | 8 | 15 |
| `composite_pages` | u16 | 10 | 15 |
| `composite_pool_width` | u16 | 12 | 15 |
| `composite_pool_height` | u16 | 14 | 15 |
| `pages_per_frame` | u16 | 16 | 15 |
| `sun_rays` | u8 | 18 | 15 |
| `sun_steps` | u8 | 19 | 15 |
| `local_rays` | u8 | 20 | 15 |
| `local_steps` | u8 | 21 | 15 |
| `mark_stride` | u8 | 22 | 15 |
| `slots` | u8 | 23 | 15 |
| `first_level` | u8 | 24 | 15 |
| `last_level` | u8 | 25 | 15 |
| `raster_clip` | u8 | 26 | 15 |
| `reserved` | u8 | 27 | 15 |
| `lod_bias` | f32 | 28 | 15 |
| `local_lod_bias` | f32 | 32 | 15 |
| `pairs` | u32 | 36 | 15 |
| `shadow_moves_distance` | f32 | 40 | 15 |

### Record 30: `GlobalIllumination`

Opcode `0x201e`, 52 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `field_size` | u16 | 4 | 15 |
| `field_steps` | u16 | 6 | 15 |
| `field_atlas_bytes` | u32 | 8 | 15 |
| `field_instances` | u32 | 12 | 15 |
| `field_meshes` | u16 | 16 | 15 |
| `voxel_size` | u16 | 18 | 15 |
| `voxels_per_brick` | u8 | 20 | 15 |
| `voxel_lights` | u8 | 21 | 15 |
| `probe_grid` | u8×3 | 22 | 15 |
| `gather` | u8 | 25 | 15 |
| `probes_per_frame` | u16 | 26 | 15 |
| `probe_rays` | u16 | 28 | 15 |
| `gather_screen_steps` | u16 | 30 | 15 |
| `reflection_rays` | u8 | 32 | 15 |
| `reserved` | u8 | 33 | 15 |
| `gather_direction_share` | f32 | 36 | 15 |
| `gather_trace_distance` | f32 | 40 | 15 |
| `reflection_roughness_most` | f32 | 44 | 15 |
| `reflection_trace_distance` | f32 | 48 | 15 |

### Record 31: `CookieRect`

Opcode `0x201f`, 28 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `row` | u32 | 4 | 15 |
| `image` | u32 | 8 | 15 |
| `version` | u32 | 12 | 15 |
| `x` | u16 | 16 | 15 |
| `y` | u16 | 18 | 15 |
| `width` | u16 | 20 | 15 |
| `height` | u16 | 22 | 15 |
| `mips` | u8 | 24 | 15 |
| `projection` | u8 | 25 | 15 |
| `reserved` | u16 | 26 | 15 |

### Record 32: `IesProfile`

Opcode `0x2020`, 188 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `row` | u32 | 4 | 15 |
| `samples` | u8×180 | 8 | 15 |

### Record 33: `MeshField`

Opcode `0x2021`, 32 bytes (the 4-byte header included).

| Field | Type | Offset | Rev |
|---|---|---|---|
| `mesh` | u32 | 4 | 15 |
| `min` | f32×3 | 8 | 15 |
| `voxel` | f32 | 20 | 15 |
| `dims` | u16×3 | 24 | 15 |
| `flags` | u16 | 30 | 15 |

## 4. Flag sets

Each set's bits, by bit number; `Value` is the mask (`1 << bit`). A set's width is its field's or column's type
(`cloud_layer_flags` a `u8`, `tier_flags` a `u16` since revision 15, `caster_key` a `u32`).

### `drawable_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` |  |
| 1 | `VISIBLE` | `0x2` |  |
| 2 | `CAST_SHADOW` | `0x4` |  |
| 3 | `RECEIVE_SHADOW` | `0x8` |  |
| 4 | `STATIC` | `0x10` |  |
| 5 | `PER_OBJECT` | `0x20` |  |
| 6 | `PICKABLE` | `0x40` |  |
| 7 | `FADE` | `0x80` |  |
| 8 | `TINT` | `0x100` |  |
| 9 | `LIGHTMAP_DEBUG` | `0x200` |  |
| 10 | `OCCLUDABLE` | `0x400` |  |
| 11 | `SHADOW_MOVES` | `0x800` |  |
| 12 | `SKINNED` | `0x1000` |  |
| 13 | `MIRRORED` | `0x2000` |  |
| 14 | `CLUSTERED` | `0x4000` |  |
| 15 | `BOUNDS_PENDING` | `0x8000` | 7 |

### `frame_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `FULL_RESYNC` | `0x1` |  |
| 1 | `EXTRACTION` | `0x2` |  |
| 2 | `CASTER_FEED` | `0x4` |  |
| 3 | `CASCADES` | `0x8` |  |
| 4 | `SCENE_VIEW` | `0x10` | 6 |
| 5 | `OVERLAY` | `0x20` | 6 |
| 6 | `LOD_SELECT` | `0x40` | 7 |
| 7 | `OCCLUSION` | `0x80` | 7 |
| 8 | `LIGHTS` | `0x100` | 7 |
| 9 | `LOCAL_CASTERS` | `0x200` | 7 |
| 10 | `CORE_FRAME` | `0x400` | 8 |
| 11 | `GPU_CULLING` | `0x800` | 11 |

### `plan_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `MEMORY_REFUSED` | `0x1` |  |
| 1 | `FULL_RESYNC_DONE` | `0x2` |  |

### `batch_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` |  |
| 1 | `THIN` | `0x2` |  |
| 2 | `CAST_SHADOW` | `0x4` |  |
| 3 | `RECEIVE_SHADOW` | `0x8` |  |
| 4 | `FADE` | `0x10` |  |
| 5 | `LIGHTMAP` | `0x20` |  |
| 6 | `CLUSTERED` | `0x40` |  |
| 7 | `GPU_CULLED` | `0x80` |  |
| 8 | `IMPOSTOR` | `0x100` |  |
| 9 | `HOST_CASTS` | `0x200` |  |
| 10 | `INDIRECT` | `0x400` | 11 |
| 11 | `REFUSES_DECALS` | `0x800` | 15 |

### `mesh_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` |  |
| 1 | `HAS_CPU_COPY` | `0x2` |  |
| 2 | `SKINNED` | `0x4` |  |

### `submesh_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|

### `material_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `DOUBLE_SIDED` | `0x1` |  |
| 1 | `DEPTH_PREPASS` | `0x2` |  |
| 2 | `SHADOW_MOVES` | `0x4` |  |
| 3 | `CASTS` | `0x8` |  |
| 4 | `ALPHA_CLAMP_U` | `0x10` |  |
| 5 | `ALPHA_CLAMP_V` | `0x20` |  |
| 6 | `ALPHA_NEAREST` | `0x40` |  |

### `view_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `MAIN` | `0x1` |  |
| 1 | `CASTERS` | `0x2` |  |
| 2 | `UI_SCREEN` | `0x4` | 6 |
| 3 | `UI_PREVIEW` | `0x8` | 6 |
| 4 | `OVERLAY` | `0x10` | 6 |
| 5 | `EDITOR_CONTENT` | `0x20` | 6 |
| 6 | `ORTHOGRAPHIC` | `0x40` | 6 |
| 7 | `TRANSIENT` | `0x80` | 7 |
| 8 | `OCCLUDE` | `0x100` | 7 |
| 9 | `SCENE_POST` | `0x200` | 7 |

### `pass_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `CLUSTERS` | `0x1` |  |
| 1 | `SEEN_ONLY` | `0x2` |  |

### `cascade_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `CACHED` | `0x1` |  |
| 1 | `REVERSE_Z` | `0x2` |  |
| 2 | `DEPTH_CLAMP` | `0x4` |  |
| 3 | `FLIP_Y` | `0x8` |  |
| 4 | `LOCAL_SPOT` | `0x10` | 7 |
| 5 | `LOCAL_POINT` | `0x20` | 7 |

### `range_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `CHANGED` | `0x1` |  |

### `caster_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `MOVED` | `0x1` |  |
| 1 | `MOVING` | `0x2` |  |
| 2 | `MIRRORED` | `0x4` |  |
| 3 | `HIDDEN` | `0x8` |  |
| 4 | `CUTOUT` | `0x10` |  |
| 5 | `CLUSTERED` | `0x20` |  |

### `section_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `WHOLE` | `0x1` |  |

### `caster_key`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `NORMAL` | `0x1` |  |
| 1 | `UV` | `0x2` |  |
| 2 | `CLAMP` | `0x4` |  |
| 3 | `CUTOUT` | `0x8` |  |
| 4 | `FADE` | `0x10` |  |
| 5 | `DOUBLE_SIDED` | `0x20` |  |
| 6 | `MIRRORED` | `0x40` |  |
| 7 | `FLIP_Y` | `0x80` |  |
| 8 | `SPLIT` | `0x100` |  |

### `packet_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `FULL_RESYNC` | `0x1` | 6 |
| 1 | `MERGED` | `0x2` | 6 |
| 2 | `NEW_PAGE` | `0x4` | 12 |

### `fog_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `HEIGHT` | `0x1` | 6 |
| 1 | `AFFECTS_SKYBOX` | `0x2` | 6 |
| 2 | `LIT` | `0x4` | 6 |
| 3 | `VOLUMETRIC` | `0x8` | 6 |
| 4 | `TEMPORAL` | `0x10` | 6 |
| 5 | `SAMPLING_JITTERED` | `0x20` | 6 |
| 6 | `SAMPLING_SUPERSAMPLED` | `0x40` | 6 |

### `environment_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `SKYBOX` | `0x1` | 6 |
| 1 | `BAKED_INDIRECT` | `0x2` | 6 |
| 2 | `STUDIO` | `0x4` | 15 |

### `light_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 6 |
| 1 | `ENABLED` | `0x2` | 6 |
| 2 | `CASTS_SHADOWS` | `0x4` | 6 |
| 3 | `CONTACT_SHADOWS` | `0x8` | 6 |
| 4 | `MAIN` | `0x10` | 6 |
| 5 | `BAKED` | `0x20` | 6 |
| 6 | `SHADOW_SPLIT` | `0x40` | 7 |
| 7 | `SHADOW_CLUSTERS` | `0x80` | 7 |
| 8 | `SHADOW_LEFT` | `0x100` | 7 |
| 9 | `CASCADED` | `0x200` | 10 |

### `probe_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 6 |
| 1 | `ENABLED` | `0x2` | 6 |
| 2 | `BOX_PROJECTION` | `0x4` | 6 |
| 3 | `REALTIME` | `0x8` | 6 |

### `fog_volume_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 6 |
| 1 | `ENABLED` | `0x2` | 6 |
| 2 | `VOLUMETRIC_ONLY` | `0x4` | 6 |

### `overlay_vertex_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `SCREEN` | `0x1` | 6 |

### `overlay_range_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `NO_DEPTH_TEST` | `0x1` | 6 |
| 1 | `NO_DEPTH_WRITE` | `0x2` | 6 |
| 2 | `BLEND` | `0x4` | 6 |

### `view_request_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `EDIT_MODE` | `0x1` | 6 |
| 1 | `BACKGROUND` | `0x2` | 6 |
| 2 | `POST` | `0x4` | 6 |
| 3 | `PREVIEW_UI` | `0x8` | 6 |
| 4 | `JITTER` | `0x10` | 6 |
| 5 | `DYNAMIC_RESOLUTION` | `0x20` | 6 |

### `tier_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LOD_CROSSFADE` | `0x1` | 7 |
| 1 | `CONTACT_SHADOWS` | `0x2` | 7 |
| 2 | `COOKIES` | `0x4` | 7 |
| 3 | `MANY_LIGHTS` | `0x8` | 7 |
| 4 | `SOFT_SHADOWS` | `0x10` | 10 |
| 5 | `AMBIENT_OCCLUSION` | `0x20` | 15 |
| 6 | `VIRTUAL_SHADOWS` | `0x40` | 15 |
| 7 | `GLOBAL_ILLUMINATION` | `0x80` | 15 |

### `lod_group_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 7 |

### `geometry_targets`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `VIEW_DEPTH` | `0x1` | 8 |
| 1 | `NORMAL` | `0x2` | 8 |
| 2 | `VELOCITY` | `0x4` | 8 |
| 3 | `BLUR_VELOCITY` | `0x8` | 8 |
| 4 | `REFLECTIVITY` | `0x10` | 8 |
| 5 | `ALBEDO` | `0x20` | 8 |
| 6 | `REACTIVE` | `0x40` | 8 |

### `load_mask`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `DEPTH` | `0x1` | 8 |
| 1 | `COLOR_0` | `0x2` | 8 |
| 2 | `COLOR_1` | `0x4` | 8 |
| 3 | `COLOR_2` | `0x8` | 8 |
| 4 | `COLOR_3` | `0x10` | 8 |
| 5 | `COLOR_4` | `0x20` | 8 |
| 6 | `COLOR_5` | `0x40` | 8 |

### `surface_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `CORE_COMPOSES` | `0x1` | 8 |
| 1 | `VERTEX_COLOR` | `0x2` | 8 |
| 2 | `NORMAL_MAP_GREEN_DOWN` | `0x4` | 8 |
| 3 | `DEPTH_PREPASS_TRANSPARENT` | `0x8` | 8 |
| 4 | `HASHED_ALPHA` | `0x10` | 11 |
| 5 | `NORMAL_MAP_OBJECT_SPACE` | `0x20` | 12 |

### `material_sampler`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `CLAMP_U` | `0x1` | 8 |
| 1 | `CLAMP_V` | `0x2` | 8 |
| 2 | `NEAREST` | `0x4` | 8 |
| 3 | `MIRROR` | `0x8` | 9 |

### `draw_log_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `INDEXED` | `0x1` | 8 |
| 1 | `INDEX_U32` | `0x2` | 8 |
| 2 | `VIEWPORT_SET` | `0x4` | 9 |
| 3 | `SCISSOR_SET` | `0x8` | 9 |
| 4 | `INDIRECT` | `0x10` | 12 |

### `mesh_streams`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `TANGENT` | `0x1` | 11 |
| 1 | `UV2` | `0x2` | 11 |
| 2 | `COLOR` | `0x4` | 11 |
| 3 | `JOINTS` | `0x8` | 11 |
| 4 | `JOINTS_8` | `0x10` | 11 |
| 5 | `MORPHS` | `0x20` | 11 |

### `skin_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |

### `static_block_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `PROXY` | `0x2` | 11 |

### `cluster_model_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |

### `cluster_page_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `RESIDENT` | `0x2` | 11 |
| 2 | `PINNED` | `0x4` | 11 |

### `crowd_archetype_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `CASTS` | `0x2` | 11 |

### `crowd_agent_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `HIDDEN` | `0x1` | 11 |
| 1 | `CASTS` | `0x2` | 11 |
| 2 | `NEW` | `0x4` | 11 |

### `terrain_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `CASTS` | `0x2` | 11 |
| 2 | `HAS_ALBEDO` | `0x4` | 11 |
| 3 | `HAS_NORMAL` | `0x8` | 11 |

### `patch_stitch`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `NEG_X` | `0x1` | 11 |
| 1 | `POS_X` | `0x2` | 11 |
| 2 | `NEG_Z` | `0x4` | 11 |
| 3 | `POS_Z` | `0x8` | 11 |

### `terrain_detail_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `CASTS` | `0x2` | 11 |
| 2 | `KEEPS_NORMALS` | `0x4` | 14 |

### `lightmap_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 11 |
| 1 | `DIRECTIONAL` | `0x2` | 11 |
| 2 | `POINT` | `0x4` | 11 |

### `decal_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 15 |
| 1 | `ENABLED` | `0x2` | 15 |
| 2 | `AFFECTS_ALBEDO` | `0x4` | 15 |
| 3 | `AFFECTS_NORMAL` | `0x8` | 15 |
| 4 | `AFFECTS_MASK` | `0x10` | 15 |
| 5 | `MASK_OCCLUSION` | `0x20` | 15 |

### `sky_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 15 |
| 1 | `GRADIENT` | `0x2` | 15 |
| 2 | `PHYSICAL` | `0x4` | 15 |
| 3 | `BAKE` | `0x8` | 15 |

### `cloud_layer_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `ENABLED` | `0x1` | 15 |
| 1 | `VOLUMETRIC` | `0x2` | 15 |

### `field_instance_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `LIVE` | `0x1` | 15 |
| 1 | `ENABLED` | `0x2` | 15 |
| 2 | `CUTOUT` | `0x4` | 15 |

### `mesh_field_flags`

| Bit | Name | Value | Rev |
|---|---|---|---|
| 0 | `OPEN` | `0x1` | 15 |
| 1 | `TWO_SIDED` | `0x2` | 15 |

## 5. Constants

| Name | Value | Rev |
|---|---|---|
| `STATUS_OK` | 0 |  |
| `STATUS_NOT_IMPLEMENTED` | 1 |  |
| `STATUS_NOT_INITIALISED` | 2 |  |
| `STATUS_ALREADY_INITIALISED` | 3 |  |
| `STATUS_BAD_ARGUMENT` | 4 |  |
| `STATUS_MEMORY_REFUSED` | 5 |  |
| `STATUS_NO_DEVICE` | 6 |  |
| `STATUS_DEVICE` | 7 |  |
| `STATUS_NOT_READY` | 8 |  |
| `TABLE_DRAWABLE` | 1 |  |
| `TABLE_BATCH` | 2 |  |
| `TABLE_MESH` | 3 |  |
| `TABLE_SUBMESH` | 4 |  |
| `TABLE_MATERIAL` | 5 |  |
| `TABLE_VIEW_INPUTS` | 6 |  |
| `TABLE_VIEW` | 7 |  |
| `TABLE_PASS` | 8 |  |
| `TABLE_CASCADE_VIEW` | 9 |  |
| `TABLE_PASS_RANGE` | 10 |  |
| `TABLE_CASTER` | 11 |  |
| `TABLE_MOVED` | 12 |  |
| `TABLE_INSTANCE` | 13 |  |
| `PASS_KIND_VIEW` | 0 |  |
| `PASS_KIND_CASTERS` | 1 |  |
| `PASS_KIND_CASCADE` | 2 |  |
| `PASS_WHICH_ALL` | 0 |  |
| `PASS_WHICH_STILL` | 1 |  |
| `PASS_WHICH_MOVING` | 2 |  |
| `MATERIAL_SURFACE_OPAQUE` | 0 |  |
| `MATERIAL_SURFACE_CUTOUT` | 1 |  |
| `MATERIAL_SURFACE_TRANSMISSIVE` | 2 |  |
| `MATERIAL_SURFACE_TRANSPARENT` | 3 |  |
| `MESH_INDEX_FORMAT_U16` | 0 |  |
| `MESH_INDEX_FORMAT_U32` | 1 |  |
| `MESH_VERTEX_LAYOUT_POSITION` | 0 |  |
| `MESH_VERTEX_LAYOUT_POSITION_UV` | 1 |  |
| `MESH_VERTEX_LAYOUT_POSITION_NORMAL` | 2 |  |
| `MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV` | 3 |  |
| `SEAM_CASCADES_BEFORE` | 0 |  |
| `SEAM_CASCADES_AFTER` | 1 |  |
| `PASS_NAME_CASCADES_BEFORE` | 1 |  |
| `PASS_NAME_CASCADES_AFTER` | 2 |  |
| `INST_NEW` | 4294967295 |  |
| `INST_WRITTEN` | 2147483648 |  |
| `VIEW_KIND_CAMERA` | 0 |  |
| `VIEW_KIND_TEXTURE` | 1 |  |
| `VIEW_KIND_SCENE` | 2 |  |
| `VIEW_KIND_PREVIEW` | 3 |  |
| `VIEW_KIND_PROBE` | 4 |  |
| `PACKET_MAGIC` | 1297240139 |  |
| `VIS_SLOT_NONE` | 4294967295 |  |
| `LEVEL_CULLED` | 255 |  |
| `FADE_NONE` | 255 |  |
| `CASTER_NONE` | 255 |  |
| `BATCH_NONE` | 0 |  |
| `TABLE_LIGHT` | 14 | 6 |
| `TABLE_PROBE` | 15 | 6 |
| `TABLE_FOG_VOLUME` | 16 | 6 |
| `TABLE_OVERLAY_VERTEX` | 17 | 6 |
| `TABLE_OVERLAY_RANGE` | 18 | 6 |
| `LIGHT_KIND_DIRECTIONAL` | 0 | 6 |
| `LIGHT_KIND_POINT` | 1 | 6 |
| `LIGHT_KIND_SPOT` | 2 | 6 |
| `LIGHT_KIND_AMBIENT` | 3 | 6 |
| `LIGHT_KIND_AREA` | 4 | 6 |
| `LIGHT_UNIT_LEGACY` | 0 | 6 |
| `LIGHT_UNIT_LUX` | 1 | 6 |
| `LIGHT_UNIT_LUMEN` | 2 | 6 |
| `LIGHT_UNIT_CANDELA` | 3 | 6 |
| `LIGHT_UNIT_NITS` | 4 | 6 |
| `AREA_SHAPE_RECTANGLE` | 0 | 6 |
| `AREA_SHAPE_DISC` | 1 | 6 |
| `AREA_SHAPE_TUBE` | 2 | 6 |
| `SHADOW_FILTER_PCF` | 0 | 6 |
| `SHADOW_FILTER_PCSS` | 1 | 6 |
| `SHADOW_METHOD_AUTO` | 0 | 6 |
| `SHADOW_METHOD_MAP` | 1 | 6 |
| `SHADOW_METHOD_TRACED` | 2 | 6 |
| `PROBE_KIND_REFLECTION` | 0 | 6 |
| `PROBE_KIND_PLANAR` | 1 | 6 |
| `PROBE_KIND_VOLUME` | 2 | 6 |
| `FOG_MODE_NONE` | 0 | 6 |
| `FOG_MODE_LINEAR` | 1 | 6 |
| `FOG_MODE_EXPONENTIAL` | 2 | 6 |
| `SHADOW_QUALITY_OFF` | 0 | 6 |
| `SHADOW_QUALITY_LOW` | 1 | 6 |
| `SHADOW_QUALITY_MEDIUM` | 2 | 6 |
| `SHADOW_QUALITY_HIGH` | 3 | 6 |
| `SHADOW_QUALITY_ULTRA` | 4 | 6 |
| `UPSCALE_MODE_NATIVE` | 0 | 6 |
| `UPSCALE_MODE_QUALITY` | 1 | 6 |
| `UPSCALE_MODE_BALANCED` | 2 | 6 |
| `UPSCALE_MODE_PERFORMANCE` | 3 | 6 |
| `UPSCALE_MODE_ULTRA_PERFORMANCE` | 4 | 6 |
| `VIEW_PROJECTION_PERSPECTIVE` | 0 | 6 |
| `VIEW_PROJECTION_ORTHOGRAPHIC` | 1 | 6 |
| `OVERLAY_TOPOLOGY_LINES` | 0 | 6 |
| `OVERLAY_TOPOLOGY_TRIANGLES` | 1 | 6 |
| `OVERLAY_TOPOLOGY_POINTS` | 2 | 6 |
| `OVERLAY_VIEW_ANY` | 65535 | 6 |
| `READBACK_KIND_EXPOSURE` | 1 | 6 |
| `READBACK_KIND_PICK` | 2 | 6 |
| `READBACK_KIND_CLOUD_SHADOW` | 3 | 6 |
| `READBACK_KIND_HISTOGRAM` | 4 | 6 |
| `COUNTERS_KIND_MANY_LIGHTS` | 1 | 6 |
| `COUNTERS_KIND_GI` | 2 | 6 |
| `COUNTERS_KIND_VSM` | 3 | 6 |
| `COUNTERS_KIND_CLUSTERS` | 4 | 6 |
| `ASSET_KIND_MESH` | 1 | 6 |
| `ASSET_KIND_TEXTURE` | 2 | 6 |
| `DEVICE_LOST_UNKNOWN` | 0 | 6 |
| `DEVICE_LOST_DESTROYED` | 1 | 6 |
| `LIGHT_RANGE_UNLIMITED` | 0 | 6 |
| `STATUS_PARTIAL` | 9 | 7 |
| `GROUP_DEPTH` | 1 | 7 |
| `GROUP_NONE` | 0 | 7 |
| `PASS_KIND_LOCAL_SPOT` | 3 | 7 |
| `PASS_KIND_LOCAL_POINT_FACE` | 4 | 7 |
| `PASS_KIND_CACHE_RESTORE` | 5 | 7 |
| `PASS_KIND_CACHE_SAVE` | 6 | 7 |
| `TABLE_LOD_GROUP` | 19 | 7 |
| `TABLE_VIEW_PARAMS` | 20 | 7 |
| `LOD_PARENT_NONE` | 0 | 7 |
| `OCCLUSION_ROLE_AUTO` | 0 | 7 |
| `OCCLUSION_ROLE_OCCLUDER` | 1 | 7 |
| `OCCLUSION_ROLE_OCCLUDEE` | 2 | 7 |
| `OCCLUSION_ROLE_NONE` | 3 | 7 |
| `OCCLUSION_BUFFER_OFF` | 0 | 7 |
| `OCCLUSION_BUFFER_LOW` | 1 | 7 |
| `OCCLUSION_BUFFER_HIGH` | 2 | 7 |
| `PARTICLE_QUALITY_HIGH` | 0 | 7 |
| `PARTICLE_QUALITY_MEDIUM` | 1 | 7 |
| `PARTICLE_QUALITY_LOW` | 2 | 7 |
| `LIGHTS_BLOCK_COUNTS` | 0 | 7 |
| `LIGHTS_BLOCK_LIGHT_FIRST` | 1 | 7 |
| `LIGHTS_BLOCK_LIGHTS` | 2 | 7 |
| `LIGHTS_BLOCK_CLUSTERED` | 3 | 7 |
| `LIGHTS_BLOCK_SLICES` | 4 | 7 |
| `LIGHTS_BLOCK_SLICE_RANGES` | 5 | 7 |
| `LIGHTS_BLOCK_CLUSTER_RANGES` | 6 | 7 |
| `LIGHTS_BLOCK_CLUSTER_LIGHTS` | 7 | 7 |
| `LIGHTS_BLOCK_FOG_FIRST` | 8 | 7 |
| `LIGHTS_BLOCK_FOG_VOLUMES` | 9 | 7 |
| `LIGHTS_BLOCK_PROBE_OF` | 10 | 7 |
| `LIGHTS_BLOCK_PROBE_BLEND` | 11 | 7 |
| `LIGHTS_BLOCK_PROBE_WEIGHT` | 12 | 7 |
| `LOCAL_FACE_STRIDE` | 24 | 7 |
| `LOCAL_RANGE_STRIDE` | 12 | 7 |
| `BATCH_RUNS_MOST` | 64 | 7 |
| `PASS_KIND_GEOMETRY` | 7 | 8 |
| `PASS_NAME_GEOMETRY` | 3 | 8 |
| `PASS_NAME_COLOUR` | 4 | 8 |
| `PASS_NAME_TONEMAP` | 5 | 8 |
| `PASS_NAME_PRESENT` | 6 | 8 |
| `MESH_RESIDENCY_GPU_ONLY` | 0 | 8 |
| `MESH_RESIDENCY_KEPT_FOR_PICKING` | 1 | 8 |
| `MESH_RESIDENCY_KEPT_GENERATED` | 2 | 8 |
| `MATERIAL_TEXTURE_BASE_COLOR` | 0 | 8 |
| `MATERIAL_TEXTURE_NORMAL` | 1 | 8 |
| `MATERIAL_TEXTURE_METAL_ROUGH` | 2 | 8 |
| `MATERIAL_TEXTURE_EMISSIVE` | 3 | 8 |
| `MATERIAL_SAMPLER_BITS` | 4 | 8 |
| `QUERY_ARGS_BYTES` | 4096 | 8 |
| `RAY_HIT_BOX` | 1 | 8 |
| `MESH_VERTEX_LAYOUT_POSITION_COLOR` | 4 | 9 |
| `MESH_VERTEX_LAYOUT_POSITION_UV_COLOR` | 5 | 9 |
| `MESH_VERTEX_LAYOUT_POSITION_NORMAL_COLOR` | 6 | 9 |
| `MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV_COLOR` | 7 | 9 |
| `TONE_CURVE_NONE` | 0 | 9 |
| `TONE_CURVE_ACES` | 1 | 9 |
| `TONE_CURVE_AGX` | 2 | 9 |
| `TONE_CURVE_NEUTRAL` | 3 | 9 |
| `HIDDEN_SEEN` | 0 | 9 |
| `HIDDEN_OFF_SCREEN` | 1 | 9 |
| `TEXTURE_FORMAT_RGBA8_SRGB` | 1 | 9 |
| `TEXTURE_FORMAT_RGBA8` | 2 | 9 |
| `TEXTURE_GENERATE_MIPS` | 0 | 9 |
| `HIDDEN_OCCLUDED` | 2 | 9 |
| `SHADOW_TARGET_IMPORT` | 0 | 10 |
| `SHADOW_TARGET_CASCADES` | 1 | 10 |
| `SHADOW_TARGET_SPOT` | 2 | 10 |
| `SHADOW_TARGET_POINT` | 3 | 10 |
| `PASS_NAME_SHADOW_FIRST` | 16 | 10 |
| `PASS_NAME_SHADOW_MOST` | 64 | 10 |
| `CASCADES_MOST` | 4 | 10 |
| `CASCADED_LIGHTS_MOST` | 4 | 10 |
| `TABLE_SKIN_INSTANCE` | 21 | 11 |
| `TABLE_MORPH_WEIGHT` | 22 | 11 |
| `TABLE_STATIC_BLOCK` | 23 | 11 |
| `TABLE_CLUSTER_MODEL` | 24 | 11 |
| `TABLE_CLUSTER_PAGE` | 25 | 11 |
| `TABLE_CROWD_ARCHETYPE` | 26 | 11 |
| `TABLE_CROWD_AGENT` | 27 | 11 |
| `TABLE_TERRAIN` | 28 | 11 |
| `TABLE_TERRAIN_PATCH` | 29 | 11 |
| `TABLE_TERRAIN_DETAIL` | 30 | 11 |
| `TABLE_LIGHTMAP` | 31 | 11 |
| `OCCLUSION_ROLE_PROXY` | 4 | 11 |
| `PASS_NAME_SKIN` | 80 | 11 |
| `PASS_NAME_INSTANCE_CULL` | 81 | 11 |
| `PASS_NAME_PYRAMID` | 82 | 11 |
| `PASS_NAME_CLUSTERS_EARLY` | 83 | 11 |
| `PASS_NAME_CLUSTERS_LATE` | 84 | 11 |
| `PASS_NAME_CLUSTER_SHADOW_CULL` | 85 | 11 |
| `PASS_NAME_CROWD_SHADOW_CULL` | 86 | 11 |
| `PASS_NAME_CROWDS` | 87 | 11 |
| `PASS_NAME_TERRAIN` | 88 | 11 |
| `PASS_NAME_TERRAIN_DETAILS` | 89 | 11 |
| `PASS_NAME_HAIR_PREPASS` | 90 | 11 |
| `PASS_NAME_DECALS` | 91 | 15 |
| `PASS_NAME_AMBIENT_OCCLUSION` | 92 | 15 |
| `PASS_NAME_CONTACT_SHADOWS` | 93 | 15 |
| `PASS_NAME_VOLUMETRIC_FOG` | 94 | 15 |
| `PASS_NAME_VIRTUAL_SHADOWS` | 95 | 15 |
| `PASS_NAME_FOG` | 96 | 15 |
| `PASS_NAME_SKY` | 97 | 15 |
| `PASS_NAME_CLOUDS` | 98 | 15 |
| `PASS_NAME_DISTANCE_FIELD` | 99 | 15 |
| `PASS_NAME_MANY_LIGHTS` | 100 | 15 |
| `PASS_NAME_GLOBAL_ILLUMINATION` | 101 | 15 |
| `PASS_NAME_TEMPORAL` | 102 | 15 |
| `PASS_NAME_REFLECTION_RAYS` | 103 | 15 |
| `PASS_NAME_REFLECTION_FILTER` | 104 | 15 |
| `PASS_NAME_SCREEN_PROBES` | 105 | 15 |
| `PASS_NAME_SCREEN_PROBE_FILTER` | 106 | 15 |
| `PASS_NAME_GATHER` | 107 | 15 |
| `PASS_NAME_GATHER_HISTORY` | 108 | 15 |
| `PASS_NAME_REFLECTION_BLUR` | 109 | 15 |
| `PASS_NAME_MANY_LIGHTS_RAYS` | 110 | 15 |
| `PASS_NAME_MANY_LIGHTS_SHADE` | 111 | 15 |
| `PASS_NAME_MANY_LIGHTS_FILTER` | 112 | 15 |
| `SHADING_MODEL_DEFAULT` | 0 | 11 |
| `SHADING_MODEL_UNLIT` | 1 | 11 |
| `SHADING_MODEL_HAIR` | 2 | 11 |
| `SHADING_MODEL_SKIN` | 3 | 11 |
| `SHADING_MODEL_EYE` | 4 | 11 |
| `SHADING_MODEL_SUBSURFACE` | 5 | 11 |
| `SHADING_MODEL_SPRITE` | 6 | 11 |
| `SHADING_MODEL_IMPOSTOR` | 7 | 11 |
| `MORPH_DELTA_STRIDE` | 24 | 11 |
| `SKIN_OUTPUT_STRIDE` | 48 | 11 |
| `CROWD_LOD_LOD0` | 0 | 11 |
| `CROWD_LOD_LOD1` | 1 | 11 |
| `CROWD_LOD_FAR` | 2 | 11 |
| `CROWD_LOD_VAT` | 3 | 11 |
| `CROWD_LOD_IMPOSTOR` | 4 | 11 |
| `TERRAIN_LAYERS_MOST` | 8 | 11 |
| `MATERIAL_TEXTURE_OCCLUSION` | 4 | 12 |
| `KEY_RANGE_HOST` | 255 | 12 |
| `PASS_RECORD_VERSION` | 1 | 12 |
| `PASS_RECORD_HEADER_WORDS` | 8 | 12 |
| `PASS_RECORD_BINDING_WORDS` | 4 | 12 |
| `PASS_RECORD_STEP_WORDS` | 6 | 12 |
| `PASS_RECORD_BINDINGS_MOST` | 8 | 12 |
| `PASS_RECORD_STEPS_MOST` | 16 | 12 |
| `PASS_RECORD_PASSES_MOST` | 8 | 12 |
| `PASS_RECORD_MODULE_BYTES_MOST` | 65536 | 12 |
| `PASS_RECORD_WORK_COMPUTE` | 0 | 12 |
| `PASS_RECORD_WORK_FULLSCREEN` | 1 | 12 |
| `PASS_RECORD_TARGET_NONE` | 0 | 12 |
| `PASS_RECORD_TARGET_FINISH` | 1 | 12 |
| `PASS_RECORD_USE_UNIFORM` | 0 | 12 |
| `PASS_RECORD_USE_STORAGE_READ` | 1 | 12 |
| `PASS_RECORD_USE_STORAGE_READ_WRITE` | 2 | 12 |
| `PASS_RECORD_SIZE_FIXED` | 0 | 12 |
| `PASS_RECORD_SIZE_INDIRECT` | 1 | 12 |
| `PASS_RECORD_WORD_VERSION` | 0 | 12 |
| `PASS_RECORD_WORD_WORK` | 1 | 12 |
| `PASS_RECORD_WORD_BEFORE` | 2 | 12 |
| `PASS_RECORD_WORD_TARGET` | 3 | 12 |
| `PASS_RECORD_WORD_BINDING_COUNT` | 4 | 12 |
| `PASS_RECORD_WORD_STEP_COUNT` | 5 | 12 |
| `PASS_RECORD_WORD_MODULE_OFFSET` | 6 | 12 |
| `PASS_RECORD_WORD_MODULE_LENGTH` | 7 | 12 |
| `PASS_RECORD_BINDING_WORD_BINDING` | 0 | 12 |
| `PASS_RECORD_BINDING_WORD_USE` | 1 | 12 |
| `PASS_RECORD_BINDING_WORD_BUFFER` | 2 | 12 |
| `PASS_RECORD_BINDING_WORD_SIZE` | 3 | 12 |
| `PASS_RECORD_STEP_WORD_SIZE` | 0 | 12 |
| `PASS_RECORD_STEP_WORD_A` | 1 | 12 |
| `PASS_RECORD_STEP_WORD_B` | 2 | 12 |
| `PASS_RECORD_STEP_WORD_C` | 3 | 12 |
| `PASS_RECORD_STEP_WORD_ENTRY_OFFSET` | 4 | 12 |
| `PASS_RECORD_STEP_WORD_ENTRY_LENGTH` | 5 | 12 |
| `TERRAIN_DETAIL_SLOT_BYTES` | 64 | 13 |
| `TERRAIN_DETAIL_SLOT_RANDOM` | 3 | 13 |
| `TERRAIN_DETAIL_SLOT_NOISE` | 7 | 13 |
| `TERRAIN_DETAIL_SLOT_ROW` | 11 | 13 |
| `TABLE_DECAL` | 32 | 15 |
| `DECAL_BLEND_ALPHA` | 0 | 15 |
| `DECAL_BLEND_MULTIPLY` | 1 | 15 |
| `DECAL_BLEND_ADDITIVE` | 2 | 15 |
| `TABLE_FIELD_INSTANCE` | 33 | 15 |
| `FIELD_SHAPE_NONE` | 0 | 15 |
| `FIELD_SHAPE_MESH` | 1 | 15 |
| `FIELD_SHAPE_BOX` | 2 | 15 |
| `FIELD_SHAPE_SPHERE` | 3 | 15 |
| `FIELD_SHAPE_CAPSULE` | 4 | 15 |
| `FIELD_SHAPE_CYLINDER` | 5 | 15 |
| `FIELD_SHAPE_PLANE` | 6 | 15 |
| `FIELD_SHAPE_QUAD` | 7 | 15 |
| `TEXTURE_FORMAT_RGBA16_FLOAT` | 3 | 15 |
| `TEXTURE_FORMAT_RGBA32_FLOAT` | 4 | 15 |
| `TEXTURE_FORMAT_RGB9E5_FLOAT` | 5 | 15 |
| `TEXTURE_FORMAT_RG11B10_FLOAT` | 6 | 15 |
| `TEXTURE_FORMAT_BC1` | 16 | 15 |
| `TEXTURE_FORMAT_BC1_SRGB` | 17 | 15 |
| `TEXTURE_FORMAT_BC3` | 18 | 15 |
| `TEXTURE_FORMAT_BC3_SRGB` | 19 | 15 |
| `TEXTURE_FORMAT_BC4` | 20 | 15 |
| `TEXTURE_FORMAT_BC5` | 21 | 15 |
| `TEXTURE_FORMAT_BC6H` | 22 | 15 |
| `TEXTURE_FORMAT_BC7` | 23 | 15 |
| `TEXTURE_FORMAT_BC7_SRGB` | 24 | 15 |
| `TEXTURE_FORMAT_ETC2_RGB` | 32 | 15 |
| `TEXTURE_FORMAT_ETC2_RGB_SRGB` | 33 | 15 |
| `TEXTURE_FORMAT_ETC2_RGBA` | 34 | 15 |
| `TEXTURE_FORMAT_ETC2_RGBA_SRGB` | 35 | 15 |
| `TEXTURE_FORMAT_EAC_R11` | 36 | 15 |
| `TEXTURE_FORMAT_EAC_RG11` | 37 | 15 |
| `TEXTURE_FORMAT_ASTC_4X4` | 48 | 15 |
| `TEXTURE_FORMAT_ASTC_4X4_SRGB` | 49 | 15 |
| `TEXTURE_KIND_2D` | 0 | 15 |
| `TEXTURE_KIND_CUBE` | 65536 | 15 |
| `TEXTURE_KIND_3D` | 131072 | 15 |
| `TEXTURE_KIND_MASK` | 4294901760 | 15 |
| `MANY_LIGHTS_OFF` | 0 | 15 |
| `MANY_LIGHTS_LOW` | 1 | 15 |
| `MANY_LIGHTS_MEDIUM` | 2 | 15 |
| `MANY_LIGHTS_HIGH` | 3 | 15 |
| `CLOUD_LAYERS_MOST` | 2 | 15 |
| `COOKIE_PROJECTION_NONE` | 0 | 15 |
| `COOKIE_PROJECTION_SPOT` | 1 | 15 |
| `COOKIE_PROJECTION_POINT` | 2 | 15 |
| `COOKIE_PROJECTION_DIRECTIONAL` | 3 | 15 |
| `COOKIE_PROJECTION_AREA` | 4 | 15 |
| `IES_SAMPLES` | 180 | 15 |
| `VSM_RASTER_CLIP_DISCARD` | 0 | 15 |
| `VSM_RASTER_CLIP_CLIP_DISTANCES` | 1 | 15 |
| `GI_GATHER_WORLD_PROBES` | 0 | 15 |
| `GI_GATHER_SCREEN_PROBES` | 1 | 15 |
| `GI_GATHER_ADAPTIVE_PROBES` | 2 | 15 |
| `GI_REFLECTION_RAYS_OFF` | 0 | 15 |
| `GI_REFLECTION_RAYS_QUARTER` | 1 | 15 |
| `GI_REFLECTION_RAYS_FULL` | 2 | 15 |

## 6. Exports

| Export | Class |
|---|---|
| `abi_version` | A0 |
| `core_init` | A1 |
| `device_attach_web` | A2 |
| `scene_create` | A1 |
| `surface_create` | A1 |
| `table_column_ptr` | A0 |
| `table_alloc_batch` | A1 |
| `table_try_alloc` | A0 |
| `table_free` | A0 |
| `scene_reserve` | A1 |
| `log_ptr` | A0 |
| `frame_begin` | A1 |
| `plan_views` | A0 |
| `plan` | A0 |
| `arena_ptr` | A0 |
| `execute` | A2 |
| `execute_seam` | A2 |
| `packet_pack` | A0 |
| `packet_apply` | A1 |
| `packet_merge` | A0 |
| `results_ptr` | A0 |
| `results_ack` | A0 |
| `errors_ptr` | A0 |
| `errors_ack` | A0 |
| `panic_ptr` | A0 |
| `asset_declare` | A1 |
| `mesh_alloc` | A1 |
| `mesh_commit` | A2 |
| `texture_alloc` | A2 |
| `texture_write` | A2 |
| `texture_import` | A2 |
| `buffer_stage` | A1 |
| `buffer_alloc` | A2 |
| `buffer_write` | A2 |
| `buffer_free` | A2 |
| `mesh_free` | A2 |
| `texture_answer` | A0 |
| `readback_request` | A2 |
| `readback_take` | A0 |
| `pass_declare` | A2 |
| `pass_free` | A1 |
| `pass_ran` | A1 |
| `material_shader_register` | A1 |
| `material_plugin_register` | A1 |
| `material_feature` | A1 |
| `material_refusals` | A0 |
| `cluster_records` | A1 |
| `cluster_page` | A1 |
| `cluster_pool_limit` | A0 |
| `cluster_pixel_error` | A0 |
| `cluster_state` | A0 |
| `cluster_refusals` | A0 |
| `kernel_texts_wanted` | A0 |
| `kernel_text_stage` | A1 |
| `kernel_text` | A1 |
| `mesh_field` | A1 |
| `error_text` | A0 |
| `errors_forget` | A0 |
| `shader_register` | A1 |
| `shader_layout` | A0 |
| `pipeline_request` | A1 |
| `pipeline_stats` | A0 |
| `query_ray` | A0 |
| `query_bounds` | A0 |
| `query_rect` | A0 |
| `query_probe_ray_down` | A0 |
| `diagnostics` | A0 |
| `core_dispose` | A1 |
| `args_ptr` | A0 |
| `table_capacity` | A0 |
| `table_stale` | A0 |
| `seam_texture_import` | A2 |
| `seam_texture_release` | A2 |
| `frame_open` | A0 |
| `source_hash` | A1 |
| `execute_group` | A2 |
| `seam_masks_ptr` | A0 |
| `occlusion_geometry` | A1 |
| `occlusion_occluder` | A1 |
| `occlusion_block` | A0 |
| `lights_block` | A0 |
| `local_casters` | A0 |
| `batch_writes` | A0 |
| `batch_written` | A0 |
| `skin_palette_ptr` | A0 |
| `execute_frame` | A2 |
| `present_surface_attach` | A2 |
| `present_surface_configure` | A2 |
| `present_surface_release` | A2 |
| `warm_request` | A1 |
| `warm_progress` | A0 |
| `draw_log` | A0 |
| `device_attach_null` | A2 |
| `texture_stage` | A1 |
| `texture_free` | A2 |


## 7. The blocks the exports write (not declared as tables or records)

Revision 7's exports answer with short blocks of words (the specification's §2). They are layouts too, but no
descriptor holds them, so `ABI_VERSION` does not cover them: a change to one is a change to the export's signature,
made with the export's revision and written here. Every word is a little-endian `u32` unless said; an address is a
byte offset into the module's memory, valid until the next `frame_begin` (re-read it after any `MAY_GROW` call).

- **The masks block** (`seam_masks_ptr()`, revision 7 `#2`): `2 × W` words, `W = ceil(Capacities.passes / 32)`.
  Words `0..W` are **`leave`** (the host writes them after `plan`, before `execute_group`), words `W..2W` are
  **`done`** (the core writes them). Bit `i` (bit `i % 32` of word `i / 32`) is the `i`-th pass row of the group, in
  row order. `frame_begin` grows it (never shrinks) and zeroes both halves; 0 before the first `frame_begin`. Sized by
  the capacity, not by the group's rows (as `api-and-models.md` §4.5 has it), so the host knows where `done` starts
  from `Capacities` alone. It is not a table: nothing writes a row after `plan` (ruling R59).
- **`occlusion_block(out_ptr)`** (`#47`): six words at `out_ptr`, `OcclusionOut`: `views`, `rows`, `words`, the
  address of the `occluded` bit set (`views × words` words, view-major), `tested`, `occluded_count`.
- **`lights_block(which, out_ptr)`** (`#52`): for `LIGHTS_BLOCK_COUNTS` (0), eight words: `views`, `main`,
  `grid[0..3]` (three words), `listed`, `cluster_dropped`, 0. For every other `which`, two words, the address and the
  entry count of one column of `LightsOut`: 1 `LIGHT_FIRST` (`u32`), 2 `LIGHTS` (`u32`), 3 `CLUSTERED` (`u32`), 4
  `SLICES` (`f32×2`), 5 `SLICE_RANGES` (`u32×2`), 6 `CLUSTER_RANGES` (`u32×2`), 7 `CLUSTER_LIGHTS` (`u16`), 8
  `FOG_FIRST` (`u32`), 9 `FOG_VOLUMES` (`u32`), 10 `PROBE_OF` (`u32`), 11 `PROBE_BLEND` (`u32`), 12 `PROBE_WEIGHT`
  (`f32`). `BadArgument` for any other `which`. The fog's values are a function of `FrameSettings`
  (`lights::fog_values`), so they have no block.
- **`local_casters(out_ptr)`** (`#55`): ten words, `LocalOut`: `lights`; the faces' address and count; the ranges'
  address and count; the entries' address and count; `faces_left_out`, `entries_left_out`, `ranges_left_out`. A face
  is `LOCAL_FACE_STRIDE` (24) bytes, `render_core::casters::LocalFace` (`repr(C)`): `light` `u32` at 0, `face` `u8`
  at 4, `which` `u8` at 5, two bytes of padding, `first_range` at 8, `ranges` at 12, `first_entry` at 16, `entries`
  at 20 (`u32` each). A range is `LOCAL_RANGE_STRIDE` (12) bytes, `LocalRange`: `batch`, `first`, `count` (`u32`).
- **`batch_writes()`** (`#65`) returns a bit set of the instance streams with at least one run written this frame:
  bit `i` is table 13's column `i` (0 `inst_world` to 6 `inst_run`). **`batch_written(stream, out_ptr)`** writes
  that stream's runs as `[first, count]` pairs of words, ascending, at most `BATCH_RUNS_MOST` (64), and returns how
  many.
- **`skin_palette_ptr()`** (`#63`): the address of the skin palette arena, `Capacities.palette_joints × 12` `f32`
  (12 floats a joint, the header joint first), 0 while there is none.
- **`query_args_ptr()`** (revision 8's block; the export is declared with its body when task C16 is merged, since
  the committed module and the host's typing of its exports are the coordinator's): the address of the queries' own
  block, `QUERY_ARGS_BYTES` (4,096) bytes, static (its address never moves, so no `MAY_GROW` call stales it). A
  query reads its argument record at the start (`QueryRay`, `QueryRect` or `DownGrid`) and writes its answers after
  it (`RayHit` records, or `u32` handles), so the view requests' block (`args_ptr`) is never shared with a query.

Which of these exports have bodies, and which still answer what "not built" answers, is
`docs/architecture/implementation-status.md`'s to say, not this file's.

## 8. Revisions 6 and 7

**Revision 6** (task B1 with seam T1; stage (b), `api-and-models.md` §4.5, sections 3.3, 3.5 and 3.6; `ABI_VERSION`
`0x08612d4d` → `0xb789e2e7` at its declaration). The light, probe and fog volume row tables (14 to 16) and the
overlay's two lists (17, 18); the records `Readback`, `AssetReady`, `DeviceLost`, `DeviceRestored` (the results
ring's) and `ViewRequest`; the view table's `view_matrix`, `projection`, `rect`, `clear`, `backdrop` and `post`; the
frame's quality, fog and environment fields in `FrameSettings`' reserved words; `Capacities.import_slots` and the
five new tables' counts; `Diagnostics.packets_dropped`, `packets_merged` and `rows_live_high`; the material's
`alpha_texture` renamed `alpha_slot` (an import slot, a meaning change, so a new name) and `IMPORT_SLOT_ALPHA_FIRST`
retired; the export `seam_texture_release` (A2); `PacketHeader.flags` bit 1 `MERGED`; and the flag sets and constants
marked 6 above.

**Revision 7** (seam T10, between waves 3 and 4; [its specification](../../plans/2026-12-render-core-stages-rev7.md);
`ABI_VERSION` `0x6ef91016`). The group call (`execute_group`, the masks block, pass kinds 3 to 6, the pass table's
target, source, load and group columns, the shadow view's local bits and `light_pos`, two diagnostics words,
`STATUS_PARTIAL`); the four stage switches in `FrameSettings.flags` (`LOD_SELECT`, `OCCLUSION`, `LIGHTS`,
`LOCAL_CASTERS`) and the tiers' fields in its reserved words (520 bytes kept); the LOD group table (19) and the views'
parameters (20, row for row with table 7, in doubles); the drawable's `occlusion_role` and `occluder` and
`BOUNDS_PENDING`; the view flags `TRANSIENT`, `OCCLUDE` and `SCENE_POST`; the light's `SHADOW_*` bits and
`shadow_caster_budget`; the records `OccluderGeometry` and `Occluder`; `Capacities` 88 → 96 bytes (`lod_groups`,
`palette_joints`), `Diagnostics` 196 → 200 (`shaders_made`), `PlanSummary` by 24 (`stage_us_more`); nine more
exports. What the design's second pass took out (`group_failures_total`, `seam_encode_us_last_frame`) is not in it.

Two places where the specification's text and the declarations read differently, neither a layout fault: table 20's
columns are declared in the order of section 2 (`layer_mask` after `sy`, the target's size before `owner`), not in the
order the specification numbers them (a new table has no earlier order to keep); and the specification's §3 says
revision 7's per-view inputs are "fourteen columns", where its §1 lists, and the table declares, fifteen.

## 9. Revision 8

Task C16 of the core frame (stage c2, `api-and-models.md` §4.5's third table, `core-frame.md` section 5.2;
`ABI_VERSION` `0x6ef91016` → `0x28a6d418`; wave 1's review amended it in place, before anything read it, to
`0xd0f4312b`: the material's `f0_factor` and the doc corrections below). It only adds: every column, field and bit of revision 7 keeps its name,
type, place and index. So nothing of the core frame's f1 needs another revision, it carries what the frame's passes
and the build log's collected items read:

- **The view.** Six columns after `post` (24 to 29, cold, the host's): `prev_view_projection` (f32×16, last frame's
  `view_projection` of the same view id, with last frame's jitter in it as `view_projection` has this frame's; this
  frame's on a view's first frame),
  `viewport` (u0, v0, u1, v1 in fractions of the allocated targets: the part dynamic resolution draws into),
  `prev_jitter` (last frame's `jitter`; both in NDC units, `2 × pixels / size`, what the projection adds to x/w and
  y/w), `origin_shift` (how far the render origin moved since last frame, xyz in
  metres, so last frame's positions can be put in this frame's space; 0 on the first), `geometry_targets` (bits of
  [`geometry_targets`](#geometry_targets): which G-buffer targets the view's geometry pass writes; each target's
  location is fixed whatever else is set: view depth 0, normal (view space) 1, velocity 2, reflectivity 3, albedo 4,
  blur velocity 5 (task D11b′'s, when set), and f1 always writes the first five) and
  `present_surface` (the present surface handle the view is shown on, 0 none). `plan_views` writes all six;
  `ViewRequest` gains `present_surface` and `geometry_targets` after `world` (152 → 160 bytes), which it copies. The
  first form's `target_slots` is not carried: the frame graph owns its targets, and a view names only its surface.
  The pass table's `load_mask` (revision 7's column) now has its bits named, [`load_mask`](#load_mask) (a geometry
  pass's colour bit `1 + l` is the target at location `l`); pass kind 7
  `PASS_KIND_GEOMETRY` is the view's G-buffer pass.
- **The material's surface.** Fifteen columns after `version` (8 to 22, cold, the host's, dirty group `ALL`):
  `base_color` (linear rgb and alpha), `metallic`, `roughness`, `normal_scale`, `emissive` (linear rgb, already
  times its intensity), four texture handles of the core's texture table (`base_color_texture`, `normal_texture`,
  `metal_rough_texture`, `emissive_texture`; 0 none), `uv_transform` (scale xy, offset xy: `uv × scale + offset`,
  Babylon's texture matrix with no rotation; a zero scale reads 1), `sampler` (four bits a texture,
  `MATERIAL_SAMPLER_BITS`, at `MATERIAL_TEXTURE_*` × 4: [`material_sampler`](#material_sampler); each texture is
  read with its own sampler),
  `surface_flags` ([`surface_flags`](#surface_flags); `CORE_COMPOSES` says the core composes the material's
  shader from these columns rather than from `surface`'s template), `geometry_flags` (the flags its pixels carry
  in the normal target's alpha, ADR 0785 §6.6), `reactive` (the upscaler's reactive mask value, written into the
  velocity target's blue) and `f0_factor` (the dielectric F0 factor, Babylon's `metallicF0Factor` from the material's
  specular intensity, `builtinMaterials.ts`: the dielectric F0 is 0.04 times it; 1 for a basic material, 0 no
  reflection, the authored value (FX6: it read 1 before); added by wave 1's review). `surface_flags`' `VERTEX_COLOR`
  multiplies the base colour's rgb by the mesh's vertex colour (linear) and `NORMAL_MAP_GREEN_DOWN` turns the normal map's green round; each is a variant of the
  template. `alpha_cutoff` (revision 1) is the cutoff. These are the values C15's template reads.
- **The build log's collected items.** `FrameSettings.palette_bytes` (the first of revision 7's reserved words, at
  276; 59 stay, the stride stays 520): the bytes of the skin palette the host wrote this frame. The live queries' four
  records, each the stride B10 gave it with the record's header where a pad was: [`QueryRay`](#record-21-queryray)
  32 bytes, [`RayHit`](#record-22-rayhit) 16 (`submesh` a `u16`, `RAY_HIT_BOX` in `flags`),
  [`QueryRect`](#record-23-queryrect) 32, [`DownGrid`](#record-24-downgrid) 48 (rows as `row_start` and a count),
  read and written in the queries' own block, `QUERY_ARGS_BYTES` (4,096) at the export `query_args_ptr` (A0, declared
  with its body at C16's merge, section 7), so a query never shares the view requests' block.
  `Diagnostics.pipeline_fallback_draws` and `pipeline_skipped_draws` take its last two reserved words (124, 128;
  the stride stays 200): draws made with a fallback pipeline, and draws skipped because their pipeline was not
  ready. `Mesh.residency`'s three values are constants
  (`MESH_RESIDENCY_*`). The null device's draw log has a record, [`DrawLogEntry`](#record-25-drawlogentry) (40
  bytes, ids not labels: the pass by name id, the pipeline by its key) with
  [`draw_log_flags`](#draw_log_flags).
- **The frame.** `frame_flags` bit 10 `CORE_FRAME`: the frame is the core's own (ADR 0834,
  `Graphics.renderCore.frame`), not Babylon's with stages. The core frame's passes have name ids for the frame's
  timings (`PassTime.pass_name`, `passMs`): `PASS_NAME_GEOMETRY` 3, `PASS_NAME_COLOUR` 4, `PASS_NAME_TONEMAP` 5 and
  `PASS_NAME_PRESENT` 6, after revision 6's two cascade names.

Not in it: gap G9's LOD seed (ruling R70); vertex layouts with tangents (the mesh's layout is the importer's, and
C15's template reads tangents from the vertex stream it is given). Revision 8 took reserved words of `FrameSettings`
and `Diagnostics`, so `revision7_additions.rs`'s two rows for those reserved words (and `revision6.rs` and
`revision7.rs`' facts about them) were changed to say so, with a comment naming revision 8; every other row of the
earlier revisions' tests stands as it was.

## 10. Revision 9

The core frame's wave 3 ([its section "Layout revision 9"](../../plans/2026-12-core-frame-wave3.md); `ABI_VERSION`
`0xd0f4312b` → `0xfede68a0`, then `0xffbc4a4b` with wave 3's review's `MIRROR`). It only adds: every column, field and bit of revision 8 keeps its name, type, place and
index; one record grew at its end (the draw log's entry). What the wave's passes and the scripts' answers read that revision 8 lacked:

- **The view's tone map.** Two columns after `present_surface` (30 and 31, cold, the host's): `tone_curve` (one of
  [`TONE_CURVE_*`](#5-constants): 0 none, 1 ACES, 2 AgX, 3 Khronos PBR Neutral, the tone map shader's own values and
  Babylon's `TONE_MAPPING_CODE`) and `exposure` (the multiplier before the curve; a value that is not finite and above
  zero reads 1). Both are the camera's, as Babylon's finish reads them (`babylon/postChain.ts:307` from
  `postEffects.ts`' `resolvePostEffects`): a camera with no enabled PostProcessing component draws with no curve and
  exposure 1. `ViewRequest` is unchanged (its 160 bytes fill the args block with 25 requests and the outcome, so it
  cannot grow): `plan_views` writes 0 in both for every row it writes, and the host writes them into the planned rows
  after it (`frame/viewRows.ts`), as it writes the pass rows and the views' parameters. The tone map reads them a view:
  one pipeline a curve, the exposure in the view's slot of its uniform. **The view table now holds 32 columns**, the
  most a packet section's `u32` mask names: a later per-view input goes into table 20, as revision 7's did.
- **A vertex layout with colours.** `MESH_VERTEX_LAYOUT_POSITION_COLOR` 4, `_UV_COLOR` 5, `_NORMAL_COLOR` 6 and
  `_NORMAL_UV_COLOR` 7: the layouts 0 to 3 with the vertex colour (linear rgba, four `f32`) last; a layout is bits, 1 a
  UV set, 2 a normal, 4 a colour (`mesh_vertex_layout::has_color`). The geometry template's `VERTEX_COLOR` reads
  location 3 from them.
- **The material's UV rotation.** `uv_rotation` (23, f32, the host's, dirty group `ALL`): radians about the UV origin,
  before `uv_transform`'s scale and offset, Babylon's `wAng` as the engine sets it (`homogeneousRotationInUVTransform`,
  the rotation centre at 0: `babylon/liveTextureTransforms.ts`, `babylon/textureTransform.ts`); 0 none.
- **The LOD stage's answer a group.** Two core columns after the LOD group table's `owner` (10 and 11): `level` (the
  level the group draws in the frame's main view, the first view row with `view_flags::MAIN`; `LEVEL_CULLED` 255
  culled by LOD) and `hidden` (one of [`HIDDEN_*`](#5-constants): 0 seen, 1 off screen by the group's sphere against
  the view's planes, the visibility service's own test, `visibility/select.ts`; 2 occluded, written by the occlusion
  stage after it on a frame it tested the view, for a group whose drawables it proved hidden). Both are written on a
  frame with `frame_flags::LOD_SELECT`, for every group row the stage holds; 0 and 0 on a frame with no main view and
  in a row never written, level 0 drawn, as the visibility service answers with no camera. The host reads them after
  `plan` (`frame/visibilityAnswer.ts`: `LODGroup.currentLevel` and `visibility` on the core frame).
- **The draw log's viewport and scissor.** `DrawLogEntry` appends `viewport` (six `f32` at byte 40: x, y, width,
  height in pixels from the top left, min and max depth, as the pass's `Command::SetViewport` gave it) and `scissor`
  (four `u32` at byte 64: x, y, width, height, as `Command::SetScissor` gave it), so the record grows from 40 bytes
  to 80; each is read only with its bit in the record's `flags`, `draw_log_flags::VIEWPORT_SET` (bit 2) and
  `SCISSOR_SET` (bit 3). The null device's log fills them (a later merge); a test then sees which part of the target
  each view's draw covered.
- **The material textures** (task C15's texture half, `render-core/src/gpu/textures.rs`; the exports' bodies are
  `render-wasm/src/exports/textures.rs`, merged after this revision). `texture_alloc(w, h, d, fmt, mips) -> handle`
  (A2): `d` 1; `fmt` one of `TEXTURE_FORMAT_RGBA8_SRGB` (1, a colour texture: base colour, emissive) and
  `TEXTURE_FORMAT_RGBA8` (2, a data texture: normals, metal and roughness); `mips` `TEXTURE_GENERATE_MIPS` (0: the
  full chain, made by the core on the GPU from level 0) or `n` (the `n` levels the host writes); 0 when refused. Then
  per level the host writes, **`texture_stage(len) -> address`** (A1, appended): `len` bytes of the module's memory
  for one level, valid until the next `texture_stage`, `texture_write` or `texture_free`, 0 when refused;
  `texture_write(tex, mip, ptr, len) -> taken` (A2): the level's texels, rows top to bottom as sampled, `width × 4`
  bytes a row; 1 when the core took the level; 0 when not and it may yet (no core, no device yet, no memory for it now,
  a device going): the host keeps the level and offers it again each frame (wave 3's review; section 5.1 gave it no
  result); **2 when this device never takes it** (Q30, as `mesh_commit`'s: a side past the device's
  `maxTextureDimension2D`, which nothing said of a texture allocated before there was a device; a handle not live, a
  level the texture has not, a length that is not the level's): the host drops the level, says it once by the texture's
  file, draws the fallback (or the texture as it was, where the device holds that), and tries again when the file
  changes or on another device. What a browser refuses only after the call is `texture_answer`'s (section 18, Q34).
  Last **`texture_free(tex) -> status`** (A2, appended): destroys the texture, its slot goes to a later one with
  a new generation; `NotInitialised` without a core, `BadArgument` for a handle not live, `Ok`.
- **The samplers as Babylon's** (wave 3's review). [`material_sampler`](#material_sampler) gains bit 3, `MIRROR`
  (mirrored repeat along the axes not clamped: an image whose import settings say `mirror`), and `NEAREST` is read as
  Babylon's point filter, the nearest texel of the nearest mip level (`NEAREST_NEAREST_MIPNEAREST`), where revision 8
  read level 0 alone. An image whose import settings turn mips off is made with one level (`texture_alloc`'s `mips`
  1), as Babylon makes it (`noMipmap`), so either filter reads that level alone.
- **`Diagnostics.shaders_made`** (revision 7's word) is filled from this revision on: the shader modules the pipeline
  manager made since start (the core frame's passes; the hybrid frame's cascade pass keeps its own, not counted).

Revision 8's tests that counted the view's and the material's columns, the material's and the view's row bytes, the
LOD group table's columns, the vertex layout one past the last and the draw log entry's stride (`revision8_additions.rs`, `layout.rs`,
`revision7.rs`) were changed to say so, with a comment naming revision 9; every other row stands as it was.

## 11. Revision 10

Milestone CM2's seam S0a ([the plan](../../plans/2026-12-core-frame-cm2.md), ruling R79: the core writes the shadow
passes; `ABI_VERSION` `0xffbc4a4b` → `0xfa850107`). What the core frame's shadow passes need of the layout, frozen
before task F8 writes the rows and tasks C17 and C7a draw them. Every column, field and bit of revision 9 keeps its
name, type, place and index; one record grew at its end (`PlanSummary`), one took reserved words (`FrameSettings`).

- **Who writes the shadow rows.** Every column of the pass table (8) and the cascade view table (9) is now `Both`
  (R79). On the hybrid frame the host writes every row, as before. On a core frame (`frame_flags::CORE_FRAME`) the
  host writes the views' geometry rows (kind 7) from row 0, `FrameSettings.pass_count` of them, and no cascade view
  row (`cascade_count` 0); the core's plan (F8, before batching) appends the casters' row (kind 1) and the shadow
  rows (kinds 2 to 6) after the host's, and writes the cascade view rows from row 0: a cascaded light's cascades one
  after another, nearest first, the main light first when it is cascaded, then the local lights' shadow views.
  `PlanSummary.pass_count` counts the frame's pass rows, the core's included, and the new
  **`PlanSummary.cascade_count`** (u32, byte 96; the record grows from 96 to 100 bytes) its cascade view rows.
- **The frame graph's targets.** A core frame's shadow row draws into the frame graph's targets, not an import slot.
  **`Pass.graph_target`** (15, u8, cold) names which, one of [`SHADOW_TARGET_*`](#5-constants): 1 `shadow.cascades`
  (the cascaded lights' depth array, a layer a cascade; *task C18, no layout change:* after the cascades' layers, a
  layer for each casting directional light not cascaded, its plain map: a kind 2 row, `which` all, cascade view row
  flags `FLIP_Y` and `DEPTH_CLAMP` (`FLIP_Y` alone with PCSS, whose depth range begins before the casters instead: S5
  of CM3's reviews), six planes; a cascade's row may hold up to four more planes after its six, the camera's
  shadowed sides, `plane_count` up to 10), 2 `shadow.spot` (a layer a spot light), 3 `shadow.point` (a
  layer a point light's face, its six in the order of a cube's layers, +X, −X, +Y, −Y, +Z, −Z: section 27, "The local
  lights' maps"); 0 `IMPORT` for every hybrid row (whose `target_slot` and `source_slot` stay import
  slots) and rows of kinds 0, 1 and 7. On a core frame `target_slot` and `source_slot` are 0 and `target_layer` and
  `source_layer` are the named target's layer and its cache's (kind 5, `CACHE_RESTORE`, copies the cache's `source_layer` back into `target_layer`; kind 6,
  `CACHE_SAVE`, copies `target_layer` into the cache's `source_layer`). The cascade view row's `light` is the light table row on a core frame, its `layer` the graph target's
  layer, its `texture_slot` 0.
- **The cascade's split.** **`CascadeView.split`** (17, f32×2, cold): the cascade's near and far distance in metres
  along the view space +Z of the view the cascades follow (the frame's first view row with `view_flags::MAIN`), so `y`
  is the receiver's `viewFrustumZ` and `y − x` its `frustumLengths`, as Babylon's `CascadedShadowGenerator` gives
  them (on an orthographic view, or one whose near is not above 0, the splits are even: S7). 0 for a local shadow
  view and on the hybrid frame.
- **The tier's shadow values** (`FrameSettings`, four of the reserved words from byte 280; the reserved words go from
  59 to 55 and the record keeps its 520 bytes): `shadow_map_log2` (u8, the tier's map size as a power of two, 9 to 12;
  0 no shadows), `shadow_cascades` (u8, 1 to 4), `cascaded_lights` (u8, 1 to 4, after the device's `cascadeLimit`), a
  reserved byte, `cascade_lambda` (f32, the split blend, 0.8 when not in (0, 1]), `cascade_blend` (f32, the cascade
  blend share, 0.1 when not in (0, 1]) and `shadow_caster_threshold` (f32, the small-caster rule's threshold for a
  directional light, `SMALL_CASTER` of the tier). `shadow_distance` (revision 7) is also the cascades' reach
  (`shadowMaxZ`). The kernel, the PCSS light size and the filter are derived from the light
  table's columns and these (a local light's map size from these alone: section 27), as `babylon/lighting.ts` derives them, so the layout has no column for them.
- **The bits.** [`tier_flags`](#tier_flags) bit 4 `SOFT_SHADOWS` (the tier's `softShadows`: PCSS where a light asks
  for it); [`light_flags`](#light_flags) bit 9 `CASCADED` (the lighting writer's choice, as `babylon/lighting.ts`'
  `syncLights` makes it: the first `cascaded_lights` directional lights that cast and are on, in the World's order, on
  a tier with more than one cascade; F8 gives each such light its cascades).
- **The worker's frames in flight.** `FrameSettings.reserved_byte` (byte 63, revision 6's byte for stage (w)) is named
  `max_frames_in_flight` (0: the worker's default); the page build reads nothing of it.
- **The names and limits.** `PASS_NAME_SHADOW_FIRST` 16 and `PASS_NAME_SHADOW_MOST` 64: the core frame times the map
  of its shadowed light `i` (cascaded and local alike, in light row order) as pass name `16 + i`, which the host reads
  `shadow<i>`, Babylon's task name for the same map. `CASCADES_MOST` 4, `CASCADED_LIGHTS_MOST` 4.

The tests that held revision 7's pass and cascade view columns to the writer `Ts` (`revision7_additions.rs`), the
pass and cascade view tables' last columns and row bytes, `FrameSettings`' reserved words and the reserved byte's
name, and `PlanSummary`'s stride (`layout.rs`, `revision6.rs`, `revision7.rs`, `revision8_additions.rs`) were changed
to say so, with a comment naming revision 10; every other row stands as it was. R79 changes who writes revision 7's
pass and cascade view columns, the one change to an earlier revision's rows here, so `revision7_additions.rs` was
edited where section 14 says a later revision leaves it alone.

## 12. Revision 11

Milestone CM3's seam S0a ([the plan](../../plans/2026-12-core-frame-cm3.md), "Revision 11 carries", rulings R93 to
R106; `ABI_VERSION` `0xfa850107` → `0x2f5aa420`). What the object kinds' tasks (D3′ the materials, D5a and D21′ the
lightmaps, D8b′ the clusters, D8c′ the crowds, D14 the skinning, D17a the terrain, D18′ the shading models, D24 the
static blocks and HLOD proxies, F25 the GPU culling, S0b the indirect draws, W12 the worker) need of the layout,
frozen before any of them starts, so that no two of them change it in parallel. Every column, field and bit of
revision 10 keeps its name, type, place and index; `FrameSettings` keeps its 520 bytes (it took 8 reserved words);
`Capacities` (96 → 140 bytes) and `Diagnostics` (200 → 248) grew at their ends. **Nothing reads any of it yet:**
every new capacity is 0 until a kind's writer raises it, every new column and field is 0 until its task writes it,
and 0 is what today's frame does, so a frame of revision 10 draws as it did.

The conventions every addition below follows:

- **Ids.** A new row table's rows are handles the core allocates (`table_alloc`) and TypeScript writes and frees, as
  the light table's (14); row 0 is "none". Every reference from one table to a row of another is the **row** (the
  handle's index, `handle & 0x3FFFFF`), as `Drawable.lod_group` is, never the whole handle. A `MeshId` is a mesh
  table row and a `TextureId` the core's texture table's, as everywhere else. `owner` columns hold the ECS entity
  id, which TypeScript owns.
- **Lists.** The three new lists (22, 27, 29) are rewritten whole each frame by TypeScript, as the overlay's are:
  `FrameSettings.morph_weight_count`, `crowd_agent_count` and `terrain_patch_count` rows, from row 0. An index into
  one (`SkinInstance.morph_first`) is into **this frame's** list.
- **Units.** Positions and boxes are origin-relative metres (section 1), distances metres, angles radians, colours
  linear. A count the GPU makes (in `Diagnostics`) is the last one read back, a few frames late.

The additions, with the task that reads each:

| Addition | Where | Bytes | Read by |
|---|---|---|---|
| Vertex streams beside the 8 layouts: [`mesh_streams`](#mesh_streams) | `Mesh.streams` (16, u16) | 2 | D24, D14, D3′ |
| Morph targets of a mesh | `Mesh.morph_targets` (17, u16) | 2 | D14 |
| The mesh's cluster model | `Mesh.cluster_model` (18, u32) | 4 | D8b′ |
| The mesh's streams in the core's arena | `Mesh.gpu_streams` (19, u32, Core) | 4 | D24 |
| Skin instances and the skin output stream | Table 21 `SkinInstance` (row) | 29 a row | D14 |
| Morph weights | Table 22 `MorphWeight` (list) | 4 a row | D14 |
| Static blocks and HLOD proxies | Table 23 `StaticBlock` (row) | 46 a row | D24 |
| A drawable's block | `Drawable.block` (31, u32) | 4 | D24 |
| Proxies as occluders | `occlusion_role` 4 `PROXY` | — | D24 |
| Cluster models and pages | Tables 24 `ClusterModel`, 25 `ClusterPage` (rows) | 27, 36 a row | D8b′ |
| Crowd archetypes and agents | Tables 26 `CrowdArchetype` (row), 27 `CrowdAgent` (list) | 53, 32 a row | D8c′ |
| Terrain tiles, patches and details | Tables 28 `Terrain` (row), 29 `TerrainPatch` (list), 30 `TerrainDetail` (row) | 194, 30, 86 a row | D17a |
| The details' wind | `FrameSettings.detail_wind` (308, f32×4), `detail_pulse` (324, f32) | 20 | D17a |
| GPU culling, indirect draws | `frame_flags` 11 `GPU_CULLING`, `batch_flags` 10 `INDIRECT` | — | F25, S0b |
| Shading models, impostor cards | `Material.shading_model` (24, u8), `shading_params` (25, f32×8) | 33 | D18′, D8c′ |
| Hashed cutouts | `surface_flags` 4 `HASHED_ALPHA` | — | D18′, D3′ |
| Lightmaps (R99) | Table 31 `Lightmap` (row), `Batch.lightmap` (9, u32) | 17 a row, 4 | D5a, D21′ |
| The kinds' passes | `PASS_NAME_SKIN` 80 to `PASS_NAME_HAIR_PREPASS` 90 | — | every kind; the host's timings |
| The kinds' counters | `Diagnostics` 200 to 231, 4 reserved words to 247 | 48 | every kind; `Results.ts` |
| The new tables' sizes | `Capacities` 96 to 139, one a table, 21 to 31 in order | 44 | W12, every kind's writer |
| The lists' counts | `FrameSettings.morph_weight_count` (296), `crowd_agent_count` (300), `terrain_patch_count` (304) | 12 | W12, D14, D8c′, D17a |

- **Meshes of several streams** (D24's mesh arena, D14's kernel). `Mesh.streams` names the streams a mesh has
  **beside** the one interleaved stream its `vertex_layout` names: bit 0 `TANGENT` (f32×4, 16 bytes a vertex), 1
  `UV2` (f32×2, 8; the lightmap's UV set), 2 `COLOR` (f32×4, 16; a mesh whose layout holds a colour, 4 to 7, does
  not set it), 3 `JOINTS` (four influences: u16×4 joints then f32×4 normalised weights, 24), 4 `JOINTS_8` (with
  `JOINTS`, eight: 48), 5 `MORPHS` (`morph_targets` targets, target-major, `MORPH_DELTA_STRIDE` 24 bytes a vertex a
  target: position and normal deltas, f32×3 each; Babylon's kernel reads no tangent delta). They are in the mesh's
  bytes after the interleaved vertices, in bit order, `vertex_count` entries each, each starting on 4 bytes;
  `mesh_stream_bytes(bit, joints_8)` in `tables.rs` gives a stream's bytes a vertex. These are the importer's formats
  (`models/animation/skinWeights.ts`, `render/skinning/skinData.ts`), so D24 copies them as they come. Where the
  streams sit on the GPU is the core's: `gpu_streams` (D24 says how). 0: none, every mesh of revision 10.

  *Note (seam S0e; no layout change, the table is `render-core/src/passes/kinds/streams.rs`): how a stream reaches
  a draw.* Each stream that a vertex stage reads has **one fixed `@location`**, and the vertex buffer slots are in
  **one fixed order without holes**: slot 0 the interleaved vertices (locations 0 position, 1 normal, 2 UV, 3
  colour); then one slot for each of `TANGENT` (`@location(4)`, f32×4), `UV2` (`@location(5)`, f32×2) and `COLOR`
  (`@location(3)`, the layout's colour location, f32×4: a mesh has its colours in its layout or in this stream) that
  the draw's `streams` mask names, in bit order; locations 6 and 7 are kept for a stream a later revision adds; then
  the kind's own stream, last, at **locations 8 to 15** (a kind's varyings start at 9: 8 is the LOD crossfade's). A
  slot is a function of the key's `streams` alone (WebGPU wants a buffer at every slot a pipeline lists, so no slot
  is left empty). `JOINTS`, `JOINTS_8` and `MORPHS` are **storage reads** of D14's kernel (R93), never a vertex
  buffer of a draw; a draw's mask may still name them (they are in the key) and binds nothing for them. The worst
  draw, a mesh with all three vertex-buffer streams drawn by a kind with a stream of its own, uses 5 vertex buffers
  (of WebGPU's default 8) and 10 attributes (of 16). `mesh_alloc`'s `layout` argument carries the stream bits in its
  high 16 bits, and the core keeps a buffer and a byte offset a stream, so D24's arena changes `passes/geometry.rs`
  alone.
- **Skinning and morphs** (D14, ruling R93: the kernel runs once a skinned mesh instance a frame and every pass reads
  its output). Table 21 `SkinInstance`, one row a skinned mesh instance, as Babylon's `skinRuns.ts` keeps one run a
  mesh instance whose LOD levels share it: `mesh` (the level-0 `MeshId` whose streams the kernel reads), `palette`
  (the first joint in the palette arena, `skin_palette_ptr`, 12 floats a joint, 0 none) and `joints`, `morph_first`
  and `morph_count` (into this frame's morph weight list), and the core's `output`: the first vertex of the instance
  in the core's skin output stream, in vertices of `SKIN_OUTPUT_STRIDE` 48 bytes (position xyz1, normal xyz0, tangent
  xyzw, f32, `skinKernel.ts`' `SKIN_STRIDE`), 0 not given (vertex 0 is reserved). A drawable names its instance in
  **`Drawable.skin_mesh_instance`** (revision 1's column, unread until now): the row of table 21. Table 22
  `MorphWeight` holds the weights, f32, a missing one 0. No morph target maximum: a mesh has as many as it has.
- **Static blocks and HLOD proxies** (D24). Table 23 `StaticBlock`, one row a loaded cell's block
  (`babylon/staticBlocks.ts`, whose rows each make drawables) or an HLOD proxy (`hlodProxies.ts`, flag `PROXY`):
  `layer_mask` (the block's shown layers, `show(id, layers)`; 0xFFFFFFFF all), `fade` (a proxy's crossfade, signed as
  `inst_fade`: minus its opacity `o` while it dissolves in, `1 - o` while it dissolves out, so that a proxy and the finer
  ones replacing it share no pixel and leave none out, 0 when whole; a hidden proxy whose pipelines are still to be made
  is listed for a few frames at -10⁻⁶, which keeps no pixel), `bounds`, `caster_texel` (a proxy casts only into a
  cascade whose texel is at least this many metres; 0 every map), `cell` (the host's cell id, or the FNV-1a hash of a
  proxy's key) and `level` (the HLOD layer). The drawable's 32nd and last column, **`Drawable.block`**, names its
  block's row (0 none); the drawable table is now full. **`occlusion_role` 4 `PROXY`** (the role B26 found missing):
  a proxy's drawable occludes with its `occluder` (the proxy's stand-ins) whatever its width, only while its block's
  `fade` is 0, and is tested as `AUTO` is.
- **Clusters** (D8b′). Table 24 `ClusterModel`, one row a model's hierarchy: counts of its BVH8 nodes, groups,
  clusters, pages and surfaces, and `data`, **reserved** for D8b′ (the handle its node, group and cluster records
  cross by: how they cross is D8b′'s, and guessing it here would fix a shape no task has designed). A mesh names its
  model in `Mesh.cluster_model`. Table 25 `ClusterPage`, one row a page (128 KiB, the streaming's unit): `model`,
  `index`, `first_group`, `group_count`, `level`, `bytes` and the flags `RESIDENT` and `PINNED`, which TypeScript
  writes (`render/clusters/streaming.ts`); `pool_offset` (plus 1; 0 not in the pool), `wanted` and `drawn` (the
  core's frame numbers of the last request and the last draw, read back from the streaming marks a few frames late, as
  Babylon's `counters.ts`), which the core writes: the streaming's answers travel back in the table, not a new
  record.
- **Crowds** (D8c′). Table 26 `CrowdArchetype`: `meshes` by `CROWD_LOD_*` slot (0 LOD0, 1 LOD1, 2 far, 3
  vertex-animated, 4 impostor card), `material`, `impostor_material` (a material row with `shading_model` 7),
  `lod1` and `max_distance` (metres), `size` (radius, height), and `clips`, **reserved** for D8c′ (the baked clips'
  and bones' records). Table 27 `CrowdAgent` is `render/crowds/layout.ts`' 32-byte agent row as columns: `position`,
  `heading` (radians about +Y), `clips` (A low, B high), `phases` (unorm16 each), `look` (blend, variant, tier 0
  promoted to 4 impostor, fade: a byte each from the low), `archetype` (a row of 26) and the flags `HIDDEN`, `CASTS`,
  `NEW`.
- **Terrain** (D17a). Table 28 `Terrain`, one row a tile: `origin` (its least-x, least-z corner at height 0), `size`
  (x and z metres, the height range in metres, the heightmap's samples a side), `height` (an RGBA8 data texture, a
  sample's high byte in red and low in green: Babylon's RG8, so no new texture format), `splat` (two RGBA8 maps, layer
  `4m + channel`), `albedo` and `normal` (the layer arrays, read with `HAS_ALBEDO` and `HAS_NORMAL`), `layer_count` (up
  to `TERRAIN_LAYERS_MOST` 8), `layers` (tint rgb and tiling a layer) and `triplanar` (the cosine of the slope past
  which a layer is sampled triplanar). Table 29 `TerrainPatch`, the quadtree's selection this frame: `terrain`,
  `origin` (x, z), `span` and `skirt` (metres), `range` (lowest and highest height as shares of the range), `level`,
  `stitch` ([`patch_stitch`](#patch_stitch): the edges whose neighbour is a level coarser, so the stitched mesh).
  Table 30 `TerrainDetail`, one row a 64-metre chunk of one detail kind: `terrain`, `bounds`, `distance` (the kind's
  times the tier's `detailDistance`; the CPU already applied the tier's density), `mesh`, `material`, `healthy` and
  `dry` colours, `instance_count`, `kind`, and `instances`, **reserved** for D17a (the handle its 80-byte instances
  cross by). The wind is the frame's: `FrameSettings.detail_wind` (direction x and z, strength, turbulence) and
  `detail_pulse`.
- **GPU culling and indirect draws** (F25, S0b). No instance group table: an instance group is a batch, as
  Babylon's thin-instance batches are. `frame_flags::GPU_CULLING` turns the GPU cull on for the frame;
  `batch_flags::GPU_CULLED` (revision 1) marks the batches it culls, and the new `batch_flags::INDIRECT` those drawn
  from the arguments it writes (one indexed draw's arguments a submesh, 20 bytes). The depth pyramid's size and
  levels are the core's (F25), not the layout's.
- **Materials** (D18′, D3′, D8c′). `Material.shading_model`, one of [`SHADING_MODEL_*`](#5-constants): 0 the built-in
  surface (every row of revision 10), 1 unlit, 2 hair, 3 skin, 4 eye, 5 subsurface, 6 sprite (`render/feature/slots.ts`'
  `SHADING_MODELS`, in its order), 7 an impostor card. `shading_params`, two vec4 (`slots.ts`' `shadingParams`): an
  eye's iris radius, iris depth, pupil scale and cornea index; an impostor's frames a side, a frame's pixels and its
  hemisphere flag (its centre and radius are its card mesh's bounds; its atlases are `base_color_texture` and
  `normal_texture`, its roughness and metallic the row's). Glass is not a model (the physical shader with
  transmission, always blended) and neither is cloth (the physical shader's sheen). `surface_flags::HASHED_ALPHA`: the
  cutout is tested against a hashed threshold (hair always, a cutout under TAA). **Material overrides** (D21′) need no
  column: Babylon copies the material for a renderer that overrides it, and the core's writer does the same, a
  material row of the copy's own and a batch of its own.
- **Lightmaps** (D5a, D21′; R99: decoded and bound in CM3, received in CM4). Table 31 `Lightmap`, one row an atlas:
  `light` (RGBD: `pow(rgb, 2.2) / max(a, 1/255) × scale`), `direction` (read with `DIRECTIONAL`), `scale` (a power of
  two, at least 1) and the flag `POINT` (nearest-texel reads). A batch names its atlas in **`Batch.lightmap`**,
  because Babylon binds a lightmap a batch; each instance's rectangle is already its `inst_st`, and the existing
  `batch_flags::LIGHTMAP` says the batch reads it. `Drawable.lightmap` (the proof's "texture id") stays unread.
- **Pass names** (every kind; `PassTime.pass_name`). 80 `skin`, 81 `instanceCull`, 82 `pyramid`, 83 `clustersEarly`,
  84 `clustersLate`, 85 `clusterShadowCull`, 86 `crowdShadowCull`, 87 `crowds`, 88 `terrain`, 89 `terrainDetails`, 90
  `hairPrepass`: after the shadow maps' 16 to 79, because 7 to 15 are too few for eleven, and under the timing tag's
  255. A kind's draws inside the geometry, colour and shadow passes stay timed under those passes. The host reads
  them in `PassRecord.ts` (not S0a's; until it names them they show as `core / pass <id>`).
- **Counters** (`Diagnostics`, appended from byte 200; `Results.ts` decodes each into `CoreDiagnostics`):
  `gpu_culled_instances` (F25, every view), `indirect_draws` (F25, S0b), `skinned_vertices` (D14),
  `cluster_pages_drawn` and `cluster_pages_requested` (D8b′), `crowd_instances` (D8c′, every tier), `terrain_patches`
  and `terrain_tiles` (D17a), then 4 words `reserved_kinds`, zero, for a counter a task finds it needs without growing
  the record again.
- **The worker packet** (W12, R105). The scene holds every table (`render-core`'s `scene/mod.rs`: `TABLES` 31,
  `ROW_TABLE_IDS` gains 21, 23 to 26, 28, 30 and 31), and the packet carries the new row tables' dirty rows and the
  new lists' filled rows as it carries the old ones (`scene/packet.rs`). The host's own twin of the row table list,
  `CoreMemory.ts`' `ROW_TABLE_IDS`, lists only the tables the host writes today; each kind's writer adds its table
  there when it lands (a coordinator's file).

The tests that held the drawable, batch, mesh and material tables' last columns and row bytes, the table and list
ids, `FrameSettings`' reserved words, the strides of `Capacities` and `Diagnostics`, and `batch_flags`' count
(`layout.rs`, `revision6.rs`, `revision7.rs`, `revision8_additions.rs`, `revision9_additions.rs`,
`revision10_additions.rs`) were changed to say so, each with a comment naming revision 11; every other row stands as
it was. `layouts_doc.rs` learned the `Rev` value 11.

## 13. Revision 12

Milestone CM3's seam S0g ([the plan](../../plans/2026-12-core-frame-cm3.md), "Wave 2's step 0"; `ABI_VERSION`
`0x2f5aa420` → `0x3ea29ab8`), made before wave 2 branches so that waves 2 and 3 change no layout. It only adds: every
column, field and bit of revision 11 keeps its name, type, place and index, except that the four words
`Diagnostics.reserved_kinds` held (232 to 247) are now named and `reserved_kinds` is the record's new last four.
`FrameSettings` keeps its 520 bytes (it took 2 reserved words; 45 are left), `Diagnostics` grew at its end (248 →
264 bytes), the material table took its last six columns (26 → 32: **it is full**, as the drawable and view tables
are). No table, no record and no export was added. A row of revision 11 has shader 0, no keyword, no feature, no
values and no further texture, and draws as it did.

**The audit** it was made from: what each task of waves 2 and 3 needs of a table, a record or an export beyond
revision 11, and where the design names it.

| Task | Needs | Named by | In revision 12 |
|---|---|---|---|
| D6 (shader graph), D22 (user shaders) | the material's shader and its keywords in the pipeline's key | `api-and-models.md` §3.3 (`shader`), §6.7 (keywords) | `Material.shader`, `Material.keywords` |
| D5a (plugin text) | the features a material turns on | §3.3 (`featureMask`), §6.2 (`SlotContribution.features`) | `Material.features` |
| D6, D5a, D22 | a material's own uniform values and textures, beyond the surface columns | §3.3 (`valuesOffset`, `valuesSize`, `textures[16]`) | `Material.values`, `textures`, `texture_samplers` |
| D6, D22 | registering a shader | §6.6 (`shader_register`), §5 (`shader_layout`) | nothing: both exports are declared (the proof's); their bodies are the tasks' |
| D18′ (hair, eye, skin, glass) | the shading model in the key | §6.4 | nothing: `shading_model` (revision 11) is the key's models' word |
| D18′'s list (D21′'s open items) | anisotropy and `textureMipBias` | `core-frame.md` §5.4 ("C15, D21′") | `FrameSettings.texture_anisotropy`, `texture_mip_bias`: frame values, not columns |
| D3′ (vertex stages, vertex colours, cutouts) | — | — | nothing: `Mesh.streams` and `HASHED_ALPHA` are revision 11's |
| D24b (HLOD proxies; asked at its report) | the baked atlas's occlusion channel; an object-space normal map | the lit material's `occlusionMap` (`scene/material.ts`) | `MATERIAL_TEXTURE_OCCLUSION` (slot 4, `textures[0]`), `surface_flags::NORMAL_MAP_OBJECT_SPACE` |
| D8a's host passes; W12b | the record `pass_declare` reads; a key range | §6.6 (`PassHost.declare`) | `PASS_RECORD_*`, `KEY_RANGE_HOST`; `Diagnostics.host_refusals` |
| D8b′ (clusters), F25 (GPU culling) | a count of readbacks dropped and dispatches refused (the log, S0b) | — | `Diagnostics.readbacks_dropped`, `dispatches_refused` |
| F25, S0b | an indirect draw told apart in the draw log | the log, S0b | `draw_log_flags::INDIRECT` |
| C20's limits; `Results.ts` | how many errors there were, of a code shown once | the log, wave 1 | `Diagnostics.errors_reported` |
| D8c′, D14, D17a | — | — | nothing: their tables, lists, counts and counters are revision 11's |

**Left out, and why:**

- *An anisotropy or mip-bias column of the material.* Neither is a material's: the anisotropy is the tier's
  (`Graphics.tier.anisotropy`) and the bias the project's (`graphics.textureMipBias`) plus each view's own from its
  drawn scale. They are the two `FrameSettings` fields above.
- *A transform a texture.* The engine has one transform a material (`uv_transform` and `uv_rotation`, revisions 8
  and 9); no design row names more.
- *A drawable column for per-mesh geometry flags* (the log's note). The drawable table is full (32 columns: a packet
  section's column mask is a `u32`); a wider mask is a change of the packet's format, not an addition.
- *The variant bit and `#ifdef` of `NORMAL_MAP_OBJECT_SPACE`.* The bit is the template's variant
  (`render-shader`'s `GeometryVariant`), which D3′ owns from wave 2: a bit with no `#ifdef` would make two pipelines
  of one text. Until D3′ adds both, a host withholds an object-space map.
- *The occlusion map's strength.* It is one of the material's own values (`Material.values`); 1 without them.
- *A values arena of the core's with an export of its own* (the design's byte arena). `Material.values` names a host
  buffer (`buffer_alloc`), which exists; D6 says if another store is needed.
- *`PassHost.setEnabled`.* No export: a host frees a pass and declares it again.
- *The shapes of `ClusterModel.data`, `CrowdArchetype.clips` and `TerrainDetail.instances`.* They stay revision 11's
  reserved words; a handle fits each.

The additions, with the task that reads each:

| Addition | Where | Bytes | Read by |
|---|---|---|---|
| The material's shader | `Material.shader` (26, u32) | 4 | D6, D22 |
| Its keywords and features | `Material.keywords` (27, u32×2), `features` (28, u32×2) | 16 | D6, D22; D5a |
| Its own values | `Material.values` (29, u32×4) | 16 | D6, D5a, D22 |
| Eight more textures and their samplers | `Material.textures` (30, u32×8), `texture_samplers` (31, u32) | 36 | D6, D5a, D22; D24b |
| The occlusion map's slot | `MATERIAL_TEXTURE_OCCLUSION` 4 | — | D24b; the lit surface |
| An object-space normal map | `surface_flags` 5 `NORMAL_MAP_OBJECT_SPACE` | — | D3′ (for D24b) |
| The frame's texture filtering | `FrameSettings.texture_anisotropy` (328, u32), `texture_mip_bias` (332, f32) | 8 | the first unread; the second the templates' (D10′) |
| The host's pass record | `PASS_RECORD_*` (35 constants) | — | `pass_declare`; `frame/hostPasses.ts` |
| The host passes' key range | `KEY_RANGE_HOST` 255 | — | the pass-spec runner; `passNames.ts` |
| Counters | `Diagnostics` 232 to 247 (named), 4 reserved words to 263 | 32 | `Results.ts` |
| Indirect draws in the draw log | `draw_log_flags` 4 `INDIRECT` | — | F25 |

- **The material's shader words** (D6, D5a, D18′, D22). The composer's key (`render-shader`'s `ShaderKey`) is a
  shader id and four 64-bit words: the template's bits (the pass's own: its variant), the shader's keywords, the
  frame's features and the shading models. `Material.shader`, `keywords`, `features` and revision 11's
  `shading_model` are the last four of those five, so a material row names its pipeline's module whole. `shader` is
  0 for the built-in `lit` (1 to 8 the other built-in shaders, from 9 on a registered one's id); bit `i` of
  `keywords` is the shader's `i`-th keyword and bit `i` of `features` the `i`-th registered feature, each 64 bits as
  two `u32`, the low word first (a `u64` column would be the generated TypeScript's first `BigUint64Array` a writer
  touches). `shading_model` 0 leaves the models' word 0 (the shader's own model), 1 to 6 set that model's bit, and 7
  (an impostor card, which is not a composer's model) leaves it 0. A shader nobody registered, or a bit past what is
  registered, has no pipeline: its draws are skipped and counted, as any failed pipeline's are.
- **The material's own values and textures** (D6, D5a, D22; D24b). `values`: the host buffer (`buffer_alloc`,
  uniform usage) the block is in, its byte offset (a multiple of 256, the dynamic-offset alignment the device seam
  names), its bytes, and a reserved word; all 0, none. It is **reserved for D6**, the first task with such a block,
  as revision 11 reserved the kinds' data handles. `textures`: eight more `TextureId`s, slots 4 to 11 of the
  material, with `texture_samplers` holding their sampler bits four a texture (texture `4 + t` at bits `4t`), as
  `sampler` holds the first four's. Twelve in all, not the design's sixteen: a pass binds its own textures beside a
  material's under WebGPU's default of 16 sampled textures a stage. **Slot 4 is the ambient occlusion map**
  (`MATERIAL_TEXTURE_OCCLUSION`), read by its red channel; a packed occlusion, roughness and metal atlas (an HLOD
  proxy's) is named there and in `metal_rough_texture` both, since revision 11 read that texture's green and blue
  only. **`surface_flags::NORMAL_MAP_OBJECT_SPACE`**: `normal_texture` holds object-space normals (`n × 0.5 + 0.5`),
  turned by the instance's world matrix; no tangent frame is read.
- **The frame's texture filtering.** `texture_anisotropy`: the tier's level, 1 to 16; 0 (a host that said nothing)
  is the core's 4, which is what Babylon's path gives every material whatever the tier. `texture_mip_bias`: the
  project's offset, -2 to 2. A WebGPU sampler has no bias, so the templates add it where they sample
  (`textureSampleBias`, the view's `mip_bias`). Nothing reads the first yet.
- **The host's pass record** (D8a's, moved here from `render-wasm/src/exports/passes.rs`; **its bytes are
  unchanged**, so a host of revision 11's record is read as it was). Little-endian `u32` words, then the text its
  offsets name (UTF-8, offsets in bytes from the record's start). `PASS_RECORD_HEADER_WORDS` 8: the version
  (`PASS_RECORD_VERSION` 1), the work (`WORK_COMPUTE` 0, `WORK_FULLSCREEN` 1), the module of the core frame the pass
  runs before (its key range: 1 the geometry pass, 2 colour, 3 tone map, 4 present, 5 the cascades, 6 the local
  shadow maps), the target (`TARGET_NONE` 0, `TARGET_FINISH` 1: the finished frame, before present), the bindings'
  and the steps' counts (at most `BINDINGS_MOST` 8 and `STEPS_MOST` 16), the module text's offset and length (at
  most `MODULE_BYTES_MOST` 64 KiB). Then `BINDING_WORDS` 4 a binding: the binding number, its use (`USE_UNIFORM` 0,
  `USE_STORAGE_READ` 1, `USE_STORAGE_READ_WRITE` 2), the host buffer's handle, the bytes bound (0: to the buffer's
  end). Then `STEP_WORDS` 6 a step: its size (`SIZE_FIXED` 0: x, y, z workgroups; `SIZE_INDIRECT` 1: a host
  buffer's handle, the byte offset of its three counts, 0), the entry point's offset and length. It is words and
  constants, not a `wire_record!`: it has two counted arrays and text, which a fixed-stride record cannot hold. A
  pass's handle is `(generation << 16) | (slot + 1)`, at most `PASSES_MOST` 8 live. The host's encoder is
  `src/engine/render/core/frame/hostPasses.ts`, written from the same constants.
- **The host passes' key range.** `KEY_RANGE_HOST` 255: the high byte of a host pass's pipeline keys, what its draw
  log entries and `PipelineDone` records begin with. The core's passes have 0 to 17; 18 to 254 are free.
- **Counters** (`Diagnostics`; `Results.ts` decodes each into `CoreDiagnostics`). `errors_reported`: every record
  the core put in the error ring and every one a full ring lost, since it started; the core fills it. The host shows
  an error's code once and reads here how many there were. `readbacks_dropped`, `dispatches_refused` and
  `host_refusals` are 0 until the first kernel that reads back (F25, D8b′) and the worker's host passes (W12b) fill
  them. Then 4 words `reserved_kinds`, zero.
- **`draw_log_flags::INDIRECT`.** An indirect draw's counts are the GPU's, so its entry's are zero; the bit says so.
- **`packet_flags::NEW_PAGE`** (bit 2; task FX20, added in place: `ABI_VERSION` `0x3ea29ab8` → `0x634ed689`). A full
  resync from a page half this core has taken no packet of. A page module made again after its death hands out rows
  from the first at generation 0, so row and generation name another object than the one the worker holds there. The
  page's feed (`worker/packetFeed.ts`) sets the bit in each whole packet until the worker answers that it applied
  one; `packet_apply` then makes every live row fresh (so a drawable's plan starts `prev_world` at `world`, and no
  velocity is made of two objects' places) and takes a row it had retired into use again. The plan that reads the
  packet forgets every LOD level and crossfade kept by group row and by view key, whose names are given out again too
  (task FX23), so a group starts at the level its height gives, with no fade. So it does with every other thing a stage
  keeps by row or by view key (D34): a view's occlusion back-off and the scene view's reservation, and how each caster
  row moved, so a caster of the new page is settled as any first seen is. The worker says again what it says once a
  World, whose lines name rows (`CoreHost.forgetErrors`). What compares values instead (the instance streams, the kept
  shadow layers, which every caster of either page touches) is right as it is. A merge keeps the bit.
- **A row freed and used again between two plans** (task FX28, D35; no layout). A merged packet, an older whole one
  merged over, or a resync after a lost packet can carry a live row under another generation than the one applied last:
  it was freed and given out again, and is not in the packet's freed rows. `packet_apply` compares the generations,
  makes the row fresh (its `prev_world` starts at `world`) and tells the plan (`Written::renewed`). The plan forgets of
  such a row what it forgets of a freed one: its LOD group's level and crossfade, and how its caster moved, whose
  boxes are redrawn in the kept shadow layers. What names a row by its handle, or is computed anew for a written row,
  needs no word of it.
- **An annotation, no layout.** `ViewParams.layer_mask` (table 20) lists the occlusion stage beside the lights loop
  as its readers (task O1's whole-frame occlusion reads it). The loops a column lists are in no version: the
  generated file's `loops` changes, `ABI_VERSION` does not.

The tests that held the material table's last columns and row bytes, `FrameSettings`' reserved words and the stride
and last words of `Diagnostics` (`layout.rs`, `revision6.rs`, `revision7.rs`, `revision8_additions.rs`,
`revision9_additions.rs`, `revision10_additions.rs`, `revision11_additions.rs`) were changed to say so, each with a
comment naming revision 12; every other row stands as it was. `revision12_additions.rs` holds each addition to its
number. `layouts_doc.rs` learned the `Rev` value 12.

## 14. How this file is kept true

`native/render/crates/render-abi/tests/layouts_doc.rs` writes sections 2 to 6 from the declarations and compares them
with this file, line by line, section by section (a heading, its summary line, its table's header and rows, in
order); the prose between them is not compared. It also checks that the `ABI_VERSION` named at the top is the
declarations'. When a revision changes the layout, the test fails and its message gives each stale section as it
should read: paste it, then write the revision's prose (what it added, for whom, its new `ABI_VERSION`) in sections 7
to 13. `render-abi/tests/revision7_additions.rs` holds each of revision 7's additions to its offset, stride or value in
the declarations, the generated TypeScript and the C header; a revision 8 adds its own file beside it and never edits
revision 7's.

## 15. The second seam: slots, a material's own bindings, the registry (no revision)

Milestone CM3's seam S0h ([the briefs](../../plans/2026-12-core-frame-cm3-wave2-briefs.md), "S0h"), made before
wave 2's material tasks (D3′, D5a, D6, D8c′, D18′) so that none of them edits a template's bindings, a key's bits or
the composer in parallel. **No layout changed**: `ABI_VERSION` is revision 12's. What it fixed is below, a
subsection a part; none of it is compared with the declarations (section 14).

### Slots as placed

The slot contract is the engine's (`src/engine/render/feature/slots.ts`, 47 slots; `render-shader`'s `slots.rs`
copies it). This table says where the frame's four templates hold each slot, and what its code may read and write
there. `render-shader`'s `placed.rs` is the same table as data, and `tests/slots_placed.rs` holds the two and the
templates' text together.

**How a slot is held.** A marker line `//@slot <name>` where a `var` of the slot's context is in scope; the
composer writes the call there (`api-and-models.md` §6.2). The composer defines `SLOTS` for a variant whose key
selects code, and `SLOTS_VERTEX`, `SLOTS_SURFACE`, `SLOTS_LIGHTING` when some of
that code is for a slot of that context; every marker but the two module-scope ones the geometry template had
before, and all that copies a context in and out, is under those conditionals. **A variant with no code composes
to the text it had before the slots**, less the eleven marker comments the geometry template held outside them.
One owner's code composes into all four templates: a template takes the slots it holds and gives nothing for
another's; `TEMPLATE_GEOMETRY`, `TEMPLATE_COLOUR`, `TEMPLATE_CASTER` and `TEMPLATE_LOCAL_CASTER` are defined for a
variant with code, so module-scope text can differ between them.

**The contexts.** `vertex: VertexCtx`: `pos_local`, `pos_world`, `prev_world`, `normal`, `uv`, `instance`.
`surface: SurfaceCtx`: `albedo`, `alpha`, `normal_w`, `pos_w`, `uv`, `roughness`, `metallic`, `reflectivity`,
`occlusion`, `emissive`, `view_dir`, `ndv`. A field the row does not name holds 0 there, or a value the template
overwrites after the slot. "Kept" is what the template goes on with after the slot's code.

| Slot | Templates | In scope |
|---|---|---|
| `vertex.definitions` | all four | Module scope: declarations (bindings, helpers). |
| `vertex.position` | all four | After the kind's vertex hook. Reads `pos_local`, the mesh's local `normal` (with `NORMAL`) and `uv` (the scene passes with `UV`, the casters with `CUTOUT`), `instance`. Kept: `pos_local`, `normal`, `uv`. |
| `vertex.world` | all four | After the world position and normal are made. Kept: `pos_world`, the world `normal` (the scene passes' varying; the casters' normal bias, on the hybrid's path alone), `uv`. |
| `vertex.end` | all four | The last vertex slot: the context whole. Kept: as `vertex.world` (the template's outputs are made from the context after it). |
| `fragment.top` | all four | Module scope, before `fragment.definitions`. |
| `fragment.definitions` | all four | Module scope. |
| `fragment.begin` | all four | The scene passes: after the textures are read, before the surface is made; reads `pos_w`, `uv`, `view_dir`; nothing kept. The casters (a `CUTOUT` variant's fragment stage): reads `alpha` (the alpha texture's), `uv`, `pos_w`; kept: `alpha`. |
| `fragment.metallicRoughness` | geometry, colour | After metal and roughness are read (the material's times the texture's). Kept: `metallic`, `roughness`, and `albedo` (the base colour), `alpha`, `normal_w`. |
| `fragment.beforeLights` | geometry, colour | The surface complete, after the kind's surface hook. `albedo` is the diffuse albedo, `roughness` the roughness lighting reads, `reflectivity` F0. Kept: all of those, `alpha`, `normal_w`, `metallic`, `emissive`. |
| `fragment.alpha` | all four | After the cutout's test (`alpha` is 1 for a kept cutout pixel in the scene passes; the texture's in the casters). Kept: `alpha` (the scene passes' output alpha); `albedo`, `normal_w` in the scene passes. In a caster, a `discard` here moves the shadow. |
| `fragment.beforeFinalColor` | colour | After `finalDiffuse`: the last before the sum, every term final. Reads the surface, `totals` and `env` as there. Kept: `totals`, `env`. |
| `fragment.beforeFog` | colour | After the colour is lit, before it is written. The surface as `fragment.beforeLights` left it. Kept: `alpha`. |
| `fragment.beforeOutput` | geometry, colour | Geometry: before the targets are written; kept: `normal_w`, `albedo`, `reflectivity`, `roughness`. Colour: after `fragment.beforeFog`; kept: `alpha`. |
| `fragment.end` | geometry, colour | After the outputs are made. Reads the surface; nothing kept. |
| `worldPosition` | all four | With `vertex.world`, after it. Kept: as `vertex.world`. |
| `previousPosition` | geometry, colour | After `prev_world` is made (the previous world matrix times the local position the slots left, or the kind's previous position moved by what `vertex.position` added). Kept: `prev_world` (the velocity's previous clip position). |
| `albedoBlock` | all four | The scene passes: after the base colour (with the vertex colour) and the alpha are made, before the cutout's test; kept: `albedo`, `alpha`, `normal_w`. The casters: before the test; kept: `alpha`. |
| `surfaceNormal` | geometry, colour | After the normal map and a back face's turn. Kept: `normal_w`. |
| `reflectivity` | geometry, colour | With `fragment.metallicRoughness`, after it: before the reflectance (F0, the diffuse albedo) is made from the base colour, metal and roughness. Kept: as there. |
| `clearcoatNormal` | the layer's task | |
| `reflectanceFactors` | geometry, colour | After F0 and the diffuse albedo are made. Kept: `reflectivity` (F0), `albedo`, `roughness`, `metallic`, `emissive`. F90 is not in the context. |
| `probeReflection` | colour | After the reflection probes, before global illumination's radiance and the planar reflections, which are laid over what it leaves. Kept: `env.env_radiance`, the light arriving along the reflection, before the reflectance; `env.env_irradiance`. |
| `clearcoatRadiance` | colour | After `probeReflection`. There is no coat yet: `coat_normal` is the geometric normal, `coat_roughness` 0, `coat_radiance` 0. Kept: `coat.coat_radiance`, the light the coat reflects as the sum takes it. |
| `lightShadow` | colour | A light, once its shadow is known. Kept: `light.shadow`, over both lobes. |
| `lightSkip` | colour | A light, before anything of it is worked out: `light` with its `shadow` 1. Kept: `light.atten`; 0 leaves the light out, its shadow with it. |
| `lightTotals` | colour | After every light, the ambient light and the sampled lights. Kept: `totals`: the diffuse before the albedo, the specular before the energy conservation. |
| `areaLighting` | colour | An area light, after its form factors. Kept: `area`. |
| `areaSpecularFresnel` | colour | After `areaLighting`. Kept: `area`; `area_fresnel` is the two weights the Fresnel is made by. |
| `geometryNormalAlpha` | geometry | A value: the normal target's alpha (the draw's geometry flags), as `var normal_alpha`. Reads the surface. |
| `linearVelocityBlue` | geometry | A value: the velocity target's blue (the reactive value), as `var velocity_blue`. Reads the surface. |
| `irradiance` | colour | After the irradiance of every source (environment, probe volumes, lightmap, global illumination, ambient light). Kept: `env.env_irradiance`, over π and before the albedo; `env.env_radiance`. |
| `translucencyFront` | colour | After the irradiance took the albedo, before the occlusion; `env` reads what it is. Kept: `translucency.translucency`, the share of it the front keeps (1). |
| `translucencyIrradiance` | colour | After `translucencyFront`. Kept: `translucency.transmitted`, what comes through the surface (0), added to it. |
| `directDiffuse` | colour | A light, after its two lobes, before its cookie, its shadow and the albedo. `totals` is this light's lobes alone. Kept: `totals`. |
| `directSpecular` | colour | After `directDiffuse`, the same. |
| `finalDiffuse` | colour | Once every term is final. `totals.diffuse`: the direct diffuse times the albedo; `totals.specular`: the direct specular times the energy conservation; `env.env_irradiance`: times the albedo and the occlusion; `env.env_radiance`: times the reflectance, the energy conservation and the occlusion, the coat's light added. Kept: all four. |
| `alphaTestCutoff` | all four | In a `CUTOUT` variant, before the test. A value: the cutoff, as `var cutoff`. Reads the surface (the casters: `alpha`, `uv`, `pos_w`). |
| `parallaxMaxSamples` | the layer's task | |
| `parallaxIterations` | the layer's task | |
| `clearcoatParams` | the layer's task | |
| `sheenColor` | the layer's task | |
| `sheenRoughness` | the layer's task | |
| `subSurfaceIntensity` | the layer's task | |
| `thicknessParam` | the layer's task | |
| `refractionInfos` | the layer's task | |
| `iridescenceParams` | the layer's task | |
| `anisotropy` | the layer's task | |

**The lighting slots' contexts** (since seam S3 of milestone CM4, section 27): `gbuffer: GBufferCtx` and `pixel:
PixelCtx` in every one of them, read alone: what code writes into either is not read. `gbuffer.shading_model` is the
variant's (the colour pass draws one model a variant); `gbuffer.params` is 0: a model's numbers are its shader's own
values, `plugin.<owner>`. `gbuffer.occlusion` is 1, no map reads it. `light.index` is the light's row in the light
table.

36 slots have a point today: the geometry template holds 21, the colour template 34, each caster 11 (the vertex
slots and the alpha's, which is what a material needs to move its shadow as it moves its surface, ruling R100).

**Refused by name, never dropped.** 11 slots are **"the layer's task"**: the surface has no clear coat, sheen,
subsurface, iridescence, anisotropy or parallax, so there is no layer input to read; the task that adds a layer adds
its slots. Code for one is refused with the owner's and the slot's name (`FrameError::NotPlaced`; the registry
refuses it when it is registered), in every template.

**Where the placement is the contract's and not Babylon's** (ruling R107: Babylon's order is a property of its PBR
template, read this session in `ShadersWGSL/pbr.fragment.js` and `pbr.vertex.js`):

- `fragment.beforeLights` is after the reflectance is made, where the surface is complete. Babylon's
  `CUSTOM_FRAGMENT_BEFORE_LIGHTS` comes before its reflectivity block (it sits just after `depthPrePass`), so code
  there cannot read F0; the slot's name and the design's row ("the surface complete") are what the core follows.
- `albedoBlock` is after the base colour and alpha are made (the design's "mutable albedo/alpha"); Babylon's point
  replaces text before its albedo block runs.
- `fragment.metallicRoughness` and `reflectivity` are after metal and roughness are read and before the reflectance
  is made, which is where Babylon's `CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS` and its reflectivity block's
  argument are; the geometry template had both markers before the values were read.
- `surfaceNormal` is in every variant, after the final normal; the geometry template had it inside the normal
  map's conditional, before the map was applied.
- `vertex.end` cannot write a varying (the context has none), so it is the last of the vertex slots and what it
  writes is kept, where Babylon's `CUSTOM_VERTEX_MAIN_END` follows the outputs.
- `lightSkip` is code that sets a light's attenuation, for one pixel or all; Babylon's is a preprocessor condition
  that leaves the light's body out of the shader.
- `directDiffuse` and `directSpecular` both see both lobes. Babylon's see one each, and also the half vector and the
  light's data.
- `areaSpecularFresnel` changes the Fresnel's two weights; in Babylon the code is the Fresnel itself.
- `clearcoatRadiance`: Babylon's sets the light arriving at the coat, which its coat then reflects. Without a coat
  the core adds what the code leaves as it is.
- `irradiance`, `probeReflection` and `clearcoatRadiance` run in a frame without an environment too; Babylon's are
  under its `REFLECTION`. `directSpecular` runs with the specular term off, and what it leaves is then dropped.
- `finalDiffuse` is after the occlusion and before the sum, as Babylon's; the four terms it may set are
  `finalDiffuse`, `finalSpecularScaled`, `finalIrradiance` and `finalRadianceScaled` there.
- `translucencyFront` and `translucencyIrradiance` are two factors the template applies, as Babylon's expressions are.
- The previous position follows Babylon: its previous clip position is made from the updated local position
  (`pbr.vertex` 183, `positionUpdated`), so a displacement in `vertex.position` gives no motion by itself.

**Goldens.** The geometry and colour templates' pinned texts (`render-shader/tests/kind_hooks.rs`) moved by comment
lines alone: the markers `vertex.world`, `fragment.begin`, `surfaceNormal`, `albedoBlock`, `alphaTestCutoff`,
`fragment.metallicRoughness`, `reflectivity`, `fragment.beforeLights`, `geometryNormalAlpha`, `linearVelocityBlue`
and `fragment.end` are no longer in a text with no code. No line of code moved. The casters' texts did not move at
all, as the composer gives them and as the hybrid's resolver does (`passes/shader.rs`' digests stand).

### A material's own bindings

Revision 12's `Material.values`, `textures` and `texture_samplers` are bound in **group 1 of all four
record-drawing passes at the same binding numbers** (`render_shader::geometry::bind`), after each pass's own
entries (the scene passes' record and four surface textures at 0 to 8; a caster pass's record and alpha texture at
0 to 2):

| Binding | What | Visible to |
|---|---|---|
| 9 | The material's block: a uniform buffer, `Material.values`' bytes of a host buffer (`buffer_alloc` with `UNIFORM`), at most 1,024 bytes, its offset a multiple of 256 | both stages |
| 10 + 2 × (slot − 4) | The texture of slot 4 to 11 (`Material.textures`; slot 4 is occlusion's): 2D, float, filterable | both stages |
| 11 + 2 × (slot − 4) | Its sampler: the slot's four bits of `Material.texture_samplers` (`material_sampler`) | both stages |

**The defaults.** A row that names no block (`values[0]` 0) binds 1,024 zero bytes; a slot it leaves empty binds
the white fallback with its sampler. Every row before revision 12, and row 0, binds these, so a template with no
code reads nothing it did not read.

**A slot named and not there is a refusal, never a fallback.** A block whose handle names no live host buffer of
the device (freed, or of a device since replaced), whose offset is no multiple of 256, whose bytes are more than
1,024 or run past the buffer's end; a texture handle that is not whole (no pixels yet, or freed). The row's group is
not made: its draws are left out of the scene passes and counted (`pipeline_stats`' skipped draws), its casters
are not drawn (their map stays incomplete and is drawn again), and the registry counts the refusal and keeps its
words, which name the row and the slot (`material row 7 is not drawn: its texture slot 9 (Material.textures) is
named and not bound`). The check is the core's, so the null device refuses what a GPU build does. A caster binds
the own block and textures of the row its record names (`DrawRecord::with_own`: the mesh kinds name the material
row of every caster whose row has shader words of its own, solid casters too).

**The host's buffers** live at the boundary, beside the device; before each frame the boundary gives the live
ones to the registry (`Registry::give`; at most 64, the boundary's own limit), and the passes look a handle up
there. Nothing is allocated in a frame.

**The counts a stage** (WebGPU's defaults: 16 sampled textures and 16 samplers a shader stage, over a pipeline's
layouts; `render-core/tests/material_own.rs` reads them from the layouts):

| Pass | Fragment stage: textures | samplers | Vertex stage: textures | samplers |
|---|---|---|---|---|
| Geometry | 12 (surface 4, own 8) | 12 | 8 | 8 |
| Colour | 14 (surface 4, own 8, the environment's table, the shadow maps) | 15 (surface 4, own 8, the table's, the shadow maps' two) | 8 | 8 |
| Cascades | 9 (alpha, own 8) | 9 | 8 | 8 |
| Local maps | 10 (alpha, own 8, the kept face under a mover) | 9 | 8 | 8 |

**What is left is the template's**: 4 textures and 4 samplers in the geometry pass's fragment stage, **2 textures
and 1 sampler in the colour pass's** (CM4's lighting adds its clustered lights as buffers; an environment map, a
light cookie atlas and a lightmap are textures: at the default limits they share samplers, and take a draw's own
textures' places below, or the limit is raised with `maxSampledTexturesPerShaderStage` where the adapter gives
more), 8 of each in a vertex stage.

**The pinned draw log** (`tests/draw_log_pinned.rs`) moved by three buffers and three writes: the 1,024 zero
bytes, once a device for each of the three states that bind a material.

### The bits reserved

Reserved once, so the tasks that fill them move no key and edit no pass's file. **Reserved, not filled:** no
template has an `#ifdef` of one, no draw has one, and a variant asked with one is the variant without it.

**The scene template's variant** (`render_shader::geometry::GeometryVariant`; a key keeps `BITS` = 16 for it):

| Bit | Name (its define) | For | Filled by |
|---|---|---|---|
| 0 to 10 | the eleven a variant has | | built |
| 11 | `NORMAL_MAP_OBJECT_SPACE` | an HLOD proxy's object-space atlas | D3′ |
| 12 | `UV2` | the second UV set (stream `UV2`, location 5): a lightmap's (D5a) | D3′ |
| 13 | `TANGENT` | the tangent stream (location 4): the mesh's own frame, a hair's direction (D18′) | D3′ |
| 14 | `ALPHA_HASHED` | hashed alpha: a hashed cutout, hair cards | D3′ |
| 15 | free | | |

A reserved bit is filled in `render-shader/src/geometry.rs` and the templates alone: it joins `ALL_BITS`, its
`#ifdef` is written, and its define's name is already in the names. A shading model needs no bit: the composer
defines `MODEL_HAIR`, `MODEL_SKIN`, `MODEL_EYE` from the key's model word.

**The scene passes' own bits** (`passes/scene.rs`) start above the variant's sixteen: `KEY_MIRRORED` 16,
`KEY_SPLIT` 17, `KEY_COLOUR_BYTES` 18, a pass's own from 19 (the colour pass's `KEY_FILL` 19 and `KEY_NO_DEPTH`
20, the geometry pass's `KEY_HALF_VIEW_DEPTH` 19), and **three more reserved** (21 to 23) for the passes' options
to come (the hair's depth prepass, D18′). They were at 11 to 15. A full key keeps the variant in the shader key's
first word and the bits above it, shifted down, in `FullKey::state`, so **every full key holds the state it
held**: no key's number, no module and no recorded key of a scene pass moved.

**The casters' keys** (`passes/shadows/caster.rs`, the core's own bits beside `caster_key`'s nine, `TURN` and
`COLOUR`):

| Bit | Name | For | Filled by |
|---|---|---|---|
| 11 | `HASHED` | the alpha is hashed, as the scene's `ALPHA_HASHED` | D3′ |
| 12 | `BLENDED` | a blended surface with a depth prepass casts through its alpha (R100) | D5a |
| 13 | `ATTRIBUTES` | the vertex stage declares every attribute the mesh has (its UV set without a cutout, its colour, the streams of the key's mask), for a material whose vertex slots read them (R100) | D5a |

Each has its place in a key's local value after the eleven a draw has (which keep theirs). The local maps'
`POINT` and `OVER` moved above them, from bits 11 and 12 to 14 and 15: a local map's full key holds another first
word, so **recorded key sets are version 2** (`shader_key::EXPORT_VERSION`; a set of version 1 is not read and
the warm-up records again). (Task D9s took `POINT` and `OVER` out and the exported set is version 3: section 27.) A key's number repeats only its first word's low ten bits, which did not move.

**Nothing pinned moved**: no golden text (a variant's defines and every template are what they were), and the
pinned draw log is the one part 2 pinned (the same passes, draws, pipelines and digest).

### The registry

The first of the engine's kinds (`passes/kinds/registry.rs`) holds the material shaders, the plugins and the
features the frame's composer reads beside the templates. A material row that names a registered shader
(`Material.shader`) or turns a registered plugin's feature on (`Material.features`) draws with that code in all
four passes. **Kept across devices**: a registration needs no device and outlives each one.

| Export | Does | Answers |
|---|---|---|
| `material_shader_register(ptr, len)` | registers a shader from a record | 1; 0 refused |
| `material_plugin_register(ptr, len)` | registers a plugin's code and its feature | 1; 0 refused |
| `material_feature(ptr, len)` | the bit of the feature named (UTF-8), given the next one when it has none | bit + 1; 0 refused |
| `material_refusals(out_ptr, out_len)` | the last refusal's words: a `u32` length, then UTF-8 | the count |

**The record** (`registry::record`; **no layout revision**: it is the boundary's, with its own version in word 0,
and the host's writer `frame/shaderRegistry.ts` holds the same numbers): little-endian `u32` words, then the text
its offsets name (bytes from the record's start, UTF-8), in the host passes' record's manner. At most 1 MiB.

| Words | What |
|---|---|
| 0 | `VERSION` = 1 |
| 1 | `KIND`: 0 a shader, 1 a plugin |
| 2 | `ID`: a shader's id, 9 or more, the same from session to session (0 for a plugin) |
| 3 | `MODEL`: a shader's shading model (`shading_model`) |
| 4, 5 | `NAME`: a shader's name; a plugin's feature (length 0: none, its code is for every key) |
| 6, 7 | `OWNER`: the owner of the record's code (a letter, then letters, digits, `_`, `-`) |
| 8 | the keywords' count (at most 64; a plugin has none) |
| 9 | the code entries' count (at most 64) |
| 10, 11 | reserved, 0 |
| then 2 a keyword | its name's offset and length: bit `i` of `Material.keywords` defines keyword `i` |
| then 12 an entry | `SLOT` (offset, length), `MODELS` (bit `m`: shading model `m`; 0: every model), `LAYER`, `TEXT` (offset, length), `READS` (offset, length: context fields, separated by commas), `SOURCE` (offset, length: the file the text is from, for the line map), `LINE`, one reserved |

**Limits:** 256 shaders, 64 plugins, 64 features (the bits of a key's feature word).

**Refused with the name, counted, nothing kept** (`material_refusals`): a record that is none (another version,
the other kind, cut short); a built-in's id; **an id or an owner registered with other code** (an id names one
shader while the core lives, since a key's pipeline keeps the module it was made with: a changed shader takes
another id; the same bytes again are registered already); a full table; a 65th feature; a slot the contract does
not have; a slot the frame's templates have no point for yet (`CM4 (D5b)`, `the layer's task`); and code that
does not compose into the four templates (a context field the slot does not have, an owner twice in a slot).
**Whether the WGSL compiles is the device's to say** when a pipeline of it is made (the core carries no WGSL
front end): such a key has no pipeline and is counted with the failed, on a GPU build; the null device compiles
nothing.

A material row must name only what is registered: register, then write the row.

### A draw's own textures

`DrawRecord::with_textures([a, b])`: at most **two** textures a draw (`bind::DRAW_TEXTURES`), handles of the
core's texture table, 0 for none. A batch's lightmap atlas, a crowd's impostor atlas, a cluster's page texture.

**Where: group 1, at the material's own slots 10 and 11** (`bind::DRAW_TEXTURE_SLOTS`: texture bindings 22 and
24, with those slots' samplers of the draw's row at 23 and 25), in the place of what the row names there. A
kind's chunk reads `own_texture_10`, `own_sampler_10` (and 11) as a material's code does.

**Why there.** Group 3 is the lighting's. Group 2 is the instances' and a kind's storage buffers, and its layout
goes by kind (R111a): textures there would be a second statement a kind makes and a layout for each. Any new
binding in any group adds sampled textures to the colour pass's fragment stage, which holds 14 of WebGPU's
default 16 and 15 of 16 samplers. The material's own slots are already in every layout of all four passes and
inside the counts, so a draw's textures cost no binding, no layout and no key: the group differs, nothing else.
The price: a material that names slots 10 or 11 and is drawn by such a draw sees the draw's textures there (a
material's graph keeps to slots 4 to 9 where its draws bring textures of their own).

**A record a texture short is left out**, as a record a buffer short is: a named texture that is not bound (not
whole yet, or freed) leaves the draw out of every pass, counted with the skipped draws in the scene passes, and
named in the registry's refusals (`a draw of material row N is not drawn: a draw's own texture 1 is named and not
bound`); it draws from the frame the texture is whole. A record that names none binds its row's.

A scene pass makes the group once for a run of draws of one row and one pair of textures (from the context's
cache: nothing is made in a steady frame); a caster pass keeps its cached group by row, own row and textures.

### The crowd's two kinds of draws

`crowdAnimated` (key kind 13) and `crowdCards` (14) are in the engine's table after `crowds`, as stubs
(`kinds/crowd_animated.rs`, `crowd_cards.rs`; task D8c′ fills them). They are **kinds of draws alone**: each has
its key kind (one kind fills a pipeline's hooks, so a second vertex stage is a second kind) and **no pass, no pass
name and no range of pipeline keys**; the crowd's passes are `crowds`' and `crowdShadowCull`'s. No layout
constant was added for them.

### The host's port

`src/engine/render/core/frame/shaderRegistry.ts`, one registry a core (`shaderRegistry(host: CoreHost)`):

| Call | Does | Answers |
|---|---|---|
| `registerShader({ id, name, owner, model?, keywords?, code })` | registers a material shader; `code` is `{ slot, wgsl, models?, layer?, reads?, source?, line? }[]` | true; false refused, warned once with the core's words |
| `registerPlugin(contribution, feature)` | registers a `SlotContribution`'s WGSL as a plugin's, turned on by the feature named (`null`: in every pipeline) | true; false refused |
| `featureBit(name)` | the feature's bit in a row's `features` | 0 to 63; -1 refused |
| `keywordBit(shader, keyword)` | the keyword's bit in the `keywords` of a row drawn with a registered shader | its index; -1 |
| `contribute(contribution)` | `RenderHost.slots.register`'s core side: on in every material until what it returns is called | the removal |
| `refusals()`, `lastRefusal()` | the core's count and its last refusal's words | |

**The one converter** (`contributionCode`): a slot's `wgsl` string is the entry's text, `{ after }` too (a slot of
the core's templates is one function, called where the template's value stands); `{ before }`, and a
contribution's own `uniforms`, `textures` and `viewValues`, are refused by name (a plugin has no block or texture
of its own yet: task D5a); `glsl` is not read; `shadingModel` becomes each entry's `models`.

**Features over a material** (`materialResolvers.ts`): `registerMaterialFeatures({ name, claims(source),
features?, keywords?, version? })` turns the named features and keywords on in the rows of every material it
claims, whoever resolves the material (the model surface's own too, a source of kind `surface`), after the row's
resolver wrote; it only turns bits on. `MaterialResolver.write` is handed the row's `CoreHost` as its fifth
argument, so a resolver registers its shader and keeps its values' buffer on the core its row is in.

**A core frame drawn in a worker** registers nothing until task W12b carries a registration in the frame's packet:
each call answers false (or -1), said once by name.

### The contexts' second half

Task D3′, part A (rulings R119 to R121): what a shader's or a plugin's code reads beyond the first half, frozen by
name. No picture moves: a variant with no code and neither stream composes to the bytes it did.

**The variant's two streams are filled.** `GeometryVariant::UV2` (bit 12) and `TANGENT` (bit 13) join `ALL_BITS`
(now `0x37ff`; `RESERVED` is `0xc800`, `NORMAL_MAP_OBJECT_SPACE`, `ALPHA_HASHED` and bit 15). Each stands alone, so
the canonical variants are 3,200 (the 800 there were, each with and without each stream). "The bits reserved"
above holds for the other three. No draw sets either yet (the mesh kind's part B).

| Name | Type | Where it comes from | Without it |
|---|---|---|---|
| `VertexCtx.uv2` | `vec2f` | vertex location 5 (`UV2`), varying 9 | `uv` |
| `VertexCtx.tangent` | `vec4f` | vertex location 4 (`TANGENT`), object space, w the handedness | `vec4f(0)` |
| `VertexCtx.own0`, `own1` | `vec4f` | written by code at `vertex.end` or before; varyings 11 and 12 | not declared |
| `VertexCtx.inst_st` | `vec4f` | the instance record's `lightmap` (below) | 0 |
| `SurfaceCtx.uv2` | `vec2f` | varying 9 | `uv` |
| `SurfaceCtx.tangent` | `vec4f` | varying 10: world space, unit length (0 stays 0), w ±1 | `vec4f(0)` |
| `SurfaceCtx.own0`, `own1` | `vec4f` | varyings 11 and 12, read from `fragment.begin` on | not declared |
| `view.time` | `f32` | the frame's seconds (`FrameSettings.time`) | |
| `view.size` | `vec2f` | the view's target in pixels: its own set's texture, or the surface's | |

The locations are `render_shader::geometry::location::{TANGENT, UV2}` (4, 5) and
`render_shader::geometry::varying::{UV2, TANGENT, OWN0, OWN1, KIND_FIRST}` (9, 10, 11, 12, 13). **A kind's
varyings are from 13 on** (`kind/varyings`, was 9). The tangent goes to world space by the instance matrix's axes
(`world_tangent`), not the normal's inverse transpose.

**When the own varyings are declared.** The composer defines `SLOTS_OWN` (`render_shader::context::OWN_VARYINGS`)
when any code it selected for the pipeline names `.own0` or `.own1` as a member outside a comment
(`render_shader::context::uses_own_varyings`, a scan of each contribution's WGSL); the templates declare
`@location(11) own0` and `@location(12) own1` and pass them under it alone. The name starts with `SLOTS`, so the
casters' hybrid resolver never takes it.

**The view record** (240 bytes; every variant is bound the whole record): byte 224 the dither index, now declared
`dither: u32` (was `vec4u`, of which x was read: the same word) under `FADE`, `ALPHA_HASHED` or `SLOTS`; byte 228
`time: f32` and byte 232 `size: vec2f`, under `SLOTS` alone. `ViewValues` gains `time` and `size`;
`passes/scene.rs` writes them for each geometry view.

**The lightmap rectangle** (`inst_st`, the instance table's column, xy the scale and zw the offset) is the
instance record's last vector (`Instance.lightmap`, `render_shader::geometry::InstanceValues`), as the floats it is
given as: seam S3 of milestone CM4 made the record 160 bytes (section 27; ruling R166), and R121's two words of
16-bit fixed point, with their half step, are gone. The scene's packer writes it for the
ranges of a batch with `batch_flags::LIGHTMAP` alone (`ViewPlan::pack_batch`), 0 for every other.

**The casters** declare the streams' inputs at 4 and 5 under `SLOTS` and their key's `ATTRIBUTES` (D5a sets it),
the UV set without a cutout there too, the streams' varyings for a cutout's surface slots, and the own varyings
under `SLOTS_OWN`. They have **no `view`** (their group 0 is the light's record) and **no `inst_st`** (their
records are matrices alone): code that reads either is for the scene templates (`TEMPLATE_GEOMETRY`,
`TEMPLATE_COLOUR`), until a caster's record carries them.

**Nothing pinned moved but the crossfade's dither member's type**: the goldens of `kind_hooks.rs` (over the 400
variants without the crossfade and without either stream) and the casters' resolver digests
(`passes/shader.rs`, whose name enumeration now skips a name whose every `#ifdef` lies inside a `SLOTS`
conditional) are the ones pinned before; a `FADE` variant's text reads `view.dither` as a `u32`.

### The hair, skin and eye shaders

Task D18′ registers three material shaders (`frame/hairSkinEye.ts`, their WGSL `frame/hairSkinEyeWgsl.ts`; the
composed declarations are pinned by `native/render/testdata/shaders/hair-skin-eye/`). Their ids are the letters of
their names, so a content id must not take them.

| | hair | skin | eye |
|---|---|---|---|
| id | `0x68616972` | `0x736b696e` | `0x00657965` |
| keywords | `KW_FLOW_MAP` | `KW_SPECULAR_MAP`, `KW_CURVATURE_MAP` | `KW_IRIS_MAP`, `KW_SCLERA_MAP` |
| texture slots | 5 flow | 5 specular, 6 curvature | 5 iris, 6 sclera |
| `shading_params[0]` | primary shift, secondary shift, primary roughness, secondary roughness | shape distance r, g, b (mm), secondary roughness | iris radius (UV), iris depth (mm), pupil scale, cornea index of refraction |
| `shading_params[1]` | transmission, rim tint r, g, b (linear) | lobe mix, translucency, diffuse shading power, 0 | limbal ring r, g, b (linear), its half width (iris radii) |
| values (section 16) | none | none | 32 bytes: `shape: vec4f`, `ring: vec4f`, the two rows above |

The templates' `Material` does not declare `shading_params`, so the eye, whose geometry half reads the numbers, has
them as values of its own as well: registered with it (owner `eye`, read as `plugin.eye.shape` and `plugin.eye.ring`),
in the row's one block with its plugins'. Its maps are declared by its own text, each with its keyword.

Without a map its keyword is off and its slot is not read. Hair's rows are always cutouts, and carry
`SURFACE_FLAGS.HASHED_ALPHA` while the quality tier's anti-aliasing is TAA.

**Refused by the slot's name until CM4**: the lighting slots (`directDiffuse`, `directSpecular`, `irradiance`,
`finalDiffuse`, the translucency's), so hair's fibre lobes, skin's second lobe and pre-integrated diffuse and the
eye's caustic; the cornea's coat (`clearcoatNormal`, `clearcoatRadiance`); and skin's profile target, whose
`irradiance` no `fragment.end` context holds. The three are lit as the built-in surface.

### The reserved variants filled

Task D3′, part B. `GeometryVariant::ALL_BITS` was then `0x7fff` and `RESERVED` bit 15 alone, which CM4's
S3 filled (`LIGHTMAP`, section 27). The mesh kind
(`kinds/mesh.rs`, the first to) sets them, from the mesh's own row and the material's; no table gains a column.

| Bit | Set for a draw when | What the shader does |
|---|---|---|
| `VERTEX_COLOR` | the material's `surface_flags::VERTEX_COLOR`, and colours in the mesh's `streams` or its layout | multiplies them into the base colour and alpha |
| `UV2` | the mesh's `streams` has the second set | reads location 5 |
| `TANGENT` | the mesh's `streams` has tangents | reads location 4; with a tangent-space map and vertex normals, the map's texel in the mesh's own frame (`perturb_normal_mesh`: MikkTSpace's, neither vector normalised before the frame is made) in place of the derivative frame |
| `NORMAL_MAP_OBJECT_SPACE` | the material's flag of that name, with its map bound | the texel is an object-space normal, turned to the world by the instance's normal matrix (`object_space_normal`); no tangent frame, the texel's green as stored |
| `ALPHA_HASHED` | the material's `HASHED_ALPHA`, with a cutout | the hashed cutout, below |

**A mirrored instance** flips the tangent's w: `world_tangent` multiplies it by the sign of the instance matrix's
determinant, in the scene templates and both casters. "w the handedness" above means the mesh's in object space and,
in `SurfaceCtx.tangent`, the world's. The normal is not negated by a mirror, so without the sign a mirrored map's
green would point the wrong way.

| Location | Name | Under | What it carries |
|---|---|---|---|
| 13 | `object_x` | `NORMAL_MAP_OBJECT_SPACE` | the normal matrix's first column (`object_frame`: the instance matrix's cofactors, up to a scale), flat; in w the draw's geometry flags as a number |
| 14 | `object_y` | `NORMAL_MAP_OBJECT_SPACE` | its second, and in w the crossfade in place of varying 8's own location |
| 4 | `object_z` | `NORMAL_MAP_OBJECT_SPACE` | its third, in place of `flags` (FX6: under shear, or with an axis of no scale, it does not follow from the other two; no varying more, three numbers more) |
| 15 | `hashed_position` | `ALPHA_HASHED` | the vertex's object-space position after a kind's vertex hook, before any slot; a kind that poses its vertex writes the one before the pose (`kind_varyings`: a crowd's `crowd_rest`) |

13 to 15 are of the kinds' varyings (from 13 on): **a kind that takes 13 or 14, or writes `flags`, can have no
object-space map, and one that takes 15 no hashed cutout.** No kind of today that does is given either.

**The world normal** (`world_normal`, one text in `geometry.wgsl` and both casters; FX6, 2026-12-28) is the instance
matrix's cofactors times the mesh's normal, turned round where the matrix mirrors, made unit length: the inverse
transpose's direction for every matrix, shear and an axis of no scale with it, where Babylon's (each axis over its
squared length) is right for orthogonal axes only. A normal with nothing left of it is 0, never not a number.

**The hashed cutout** (Wyman and McGuire, "Hashed Alpha Testing", I3D 2017, the isotropic form; the engine's own
`render/hashedAlpha.ts` for the blend, the uniform remap and the threshold centred on the material's cutoff). The
threshold is one of the object-space position alone, on a grid of 2^level cells a unit at the two levels about the
pixel's width, so it stays on the surface as the view or the object moves. The cell's value is PCG3D's first word
(Jarzynski and Olano, JCGT 9(3), 2020) in whole numbers, not the paper's sine, so each device gives the same.
`view.dither` salts the cell: it is 0 without temporal anti-aliasing. The geometry and the colour pass compute it
with the same statements from the same varying, so they keep the same texels.

**The casters** take it as `HASHED`: bit 11 of `caster_range`'s key (`kinds/mesh.rs` sets it), the sixth of a cascade
caster's module bits (`caster.rs`, `MODULE_BITS`). Their salt is 0: a light's record holds no dither index, and a map
kept over frames could not follow one. `CasterTables` holds the column `material_surface_flags`, read for the flag.
**A crowd** sets both from its material as a mesh does (`kinds/crowds.rs`, K19; its cards draw with their impostor's
material, a plain cutout). The place is the vertex **before its pose** (`crowd_rest`, FX24's K30), in the agent's own
space, in every pass, so the texels stay on an agent that walks and on a limb that swings. The scene passes' hook
writes varying 15 with it (`kind_varyings`). The caster vertex hook gives it to the templates' `kind_hashed` (a private
`vec4f` they declare under `HASHED`, w 1 once written), which varying 15 is then written from. A skinned mesh is to
keep the same rule when its skinning lands (D14): today no vertex is posed before `in.position` is read. A kind that writes none is hashed at the position its hook leaves (the clusters', in the world: a kind that
casts and moves its vertices is to write it).
The hybrid never defines `HASHED`, and a set that only `HASHED` reaches is outside the resolver's pinned digests.

### A shader graph's shader (task D6)

`frame/graphShaders.ts` resolves a material of kind `graph` (a shader graph or a shader asset): it compiles the file in
the core's dialect (`shaderGraph/coreWgsl.ts`), places it in slots (`frame/graphPlacement.ts`), registers it and fills
the row's own columns. No layout revision: everything goes through what sections 13 and 15 declare.

**The id** is `9 + FNV-1a(model, keywords, values, code) mod (2^32 − 9)`: the content's, the same from session to
session. Two files that compile to one code share an id; an edited graph takes another, and none is ever given back (256
a core). The owner is `myco_graph` for all of them (a material draws one).

**Its values** are registered with it (section 16): every number or vector property the code reads as an `f32`,
`vec2f`, `vec3f` or `vec4f`, placed by WGSL's rules from the block's first byte in the order its uniforms were made, a
colour linear with its alpha as written. At most 1,024 bytes; none when the graph reads no property. The code reads
`plugin.myco_graph.<name>`; a project's own WGSL (a Custom Function, a shader asset) goes on reading `uniforms.<Name>`,
which the compiler rewrites by WGSL's scopes (`shaderGraph/wgslNames.ts`): a parameter or a local `uniforms` is the
function's own. A row whose block the core has no buffer for draws the default surface until it has one.

**A project's names (FX19)** never meet the core's: what a shader asset declares at module scope, its textures and their
samplers with it, begins with `mycoOwn_` in the module (all but its two entry points, `surface` and `vertexOffset`), as
does a parameter or a local, there or in a Custom Function, named `plugin`, `mycoTime` or `mycoResolution`, which the
rewrite writes. So `fn plugin`, `struct Material` or a texture property `plugin` are the project's as in Babylon's
shader. A device's message about the code has the name with that prefix. A word of WGSL's own in its own place stays
beside a declaration of the same spelling (`@builtin(position)`, `@interpolate(flat)`, `ptr<function, …>`, a texel
format: FX24). A name declared in a conditional's branches alone (a `saturate` under `#ifdef KW_FROST`) is WGSL's where
the keywords leave them out: a use the keywords decide has both names, in an `#if` of the declaration's condition (B13).
A module-scope `uniforms` is refused by name; one in a conditional's branch only for the materials whose
keywords keep that branch (`PlacedGraph.faultWith`), which draw the default surface.

**Its keywords** are the material file's with the script Material's (`setKeyword`, of the asset's shared Material or a
renderer's instance) over them, by name: the row's `keywords`, worked out again when either changes. A keyword the
shader has not is said once and does nothing.

**Its textures** take the material's own slots from 4 in the order the code names them, at most six (4 to 9), so slots
10 and 11 stay a draw's own. Their samplers are the image's import settings, in `textureSamplers`; id 0 binds white.

**Where the code goes** (no other slot is used; each only when the graph gives something for it, `vertex.definitions`
and `albedoBlock` always):

| Slot | What |
|---|---|
| `vertex.definitions` | the block, the textures, both stages' helpers and custom functions, and a `var<private>` for each value a later surface slot reads |
| `vertex.position` | the vertex offset, added to `pos_local` in the object's space, then the own varyings |
| `albedoBlock` | the fragment stage's statements; the base colour, alpha and normal; the values the later slots read |
| `alphaTestCutoff` | the Alpha Clip output, for the rows that test |
| `fragment.alpha` | the clip of a row that does not test (a blended one), and thin glass's share |
| `fragment.metallicRoughness` | metalness and roughness |
| `reflectanceFactors` | the physical specular inputs' F0, and the emission |

The object's position and normal reach the fragment stage in `own0.xyz` and `own1.xyz`. Time and resolution are
`view.time` and `view.size`; a caster has no `view`, so there the time, the resolution, the camera's position and its
matrix read 0.

**Refused by name**, the rest drawn: the physical layers and the Refraction output (the layer's task), translucency
(CM4), and what a target draws with that the frame does not have (its lighting, its opacities, its sprite textures).
**A node that reads 0**, a named problem: a main-light node (CM4), a 2D light's (D16), the vertex colour in the vertex
stage. **Not drawn at all** (the default surface): a fog graph (CM5; the built-in fog stands in its place), more than six textures or 1,024 bytes,
code that reads a name of Babylon's shaders it does not declare itself (D22), and code whose `uniforms` could be two
things: declared at module scope (a redeclaration in Babylon's shader too), or declared under a keyword and read after
the `#endif` (Babylon's shader draws that one).

**A graph's normal output (FX2, 2026-12-27)** is read in the mesh's tangent frame where the mesh has tangents and normals (the frame the lit surface uses: MikkTSpace, `meshNormal.ts`), else in the screen derivatives' frame; front and back faces alike. A graph's slot code is given normalised vectors, so between vertices it can differ slightly from the lit surface's.

### The crowds' rows and their bake (task D8c′)

**What the host puts in two columns of table 26** (`frame/crowdRows.ts`), which their comments leave open or say
otherwise:

- `clips`: the handle of the host buffer that holds the bake (R125). One buffer holds every running archetype's, so
  every live row has the same handle; a row with another, or with one the host did not give, is counted and not drawn.
- `meshes[slot]`: not a mesh row's id but the slot's corners (bits 0 to 21) and, for a skinned slot, its palette's
  joints (from bit 22), so that the plan needs no word of the bake. 0: the slot has none, and an agent on it draws
  the nearest slot before it that has one.

**The bake** is 32-bit words, offsets in words from its start: a header, the clip table the agents' `clips` index, a
directory by archetype row, a record a part, and the arrays they point at. Its one definition is
`render-core/src/crowds/layout.rs` (`BAKE_*`); `shaders/kinds/crowd_records.wgsl` and `frame/crowdBake.ts` repeat it,
held to it by `tests/crowds_wgsl.rs` and `crowdBake.test.ts`.

**When it is read.** The core copies the buffer into its own when its handle or generation changes, at the setup of the
frame it is first given in, and plans a frame's draws from the buffers given the frame before. So the host names a new
buffer in the rows from the frame after it gave it.

### The clusters' records

Task D8b″ (no revision: the cluster model row's `data`, reserved by revision 11, is enough). A cluster model's
node, group and cluster records and its pages' bytes cross by the cluster exports (`render-wasm/src/exports/clusters.rs`; six with FX12's `cluster_pixel_error`)
into the store of the engine's cluster kinds (`render-core/src/clusters/store.rs`); the host's caller is
`src/engine/render/core/frame/clusterRows.ts`, which packs the block with `frame/clusterRecords.ts`.

| Export | Takes | Answers |
|---|---|---|
| `cluster_records(model, ptr, len)` | the model row's handle and the block below; `len` 0 forgets the model's records and pages | the token for the row's `data`, never 0; 0 refused |
| `cluster_page(model, page, ptr, len)` | the page's index in the model and its bytes as the model pipeline built them (version 2, quantised); `len` 0 takes the page out | 1 in (or taken out); 0 refused (or not in) |
| `cluster_pool_limit(bytes)` | the size the pool never grows past (the device's largest storage binding, or a budget); 0 asks | the limit in effect, between 1 MiB and 2 GiB, a multiple of 4 |
| `cluster_pixel_error(pixels)` (an `f32`) | the error in pixels under which a cluster view draws a cluster and does not refine it; 0, a negative or a value that is not finite asks | the threshold in effect (an `f32`), between 1/64 and 64; 1 until one is set |
| `cluster_state(out_ptr, out_len)` | room for the words below | the first word |
| `cluster_refusals(out_ptr, out_len)` | room for the last refusal's words (their byte length as a `u32`, then UTF-8) | how many calls the store refused |

**The block** (`u32` words, little-endian; floats as their bits). Every index in it is **the model's own**: the
store adds where it put the model's records, and where it put a page.

| Words | Holds |
|---|---|
| 8 | the header: `0x31524c43` ("CLR1"), nodes, groups, clusters, pages, surfaces, 0, 0 |
| nodes × 8 × 12 | a BVH8 node's eight slots: sphere (4 floats), box least (3), parent error, box most (3), child (a node, `0x80000000 \| group`, or `0xffffffff` empty) |
| groups × 4 | first cluster, clusters, page, 0 (the store's: bit 0 resident) |
| clusters × 16 | sphere (4), box least (3), error, box most (3), packed (triangles in bits 0 to 7, surface 8 to 23, level 24 to 30; bit 31 the store's: a finer group is resident), where its vertex block starts **in its page** (words), where its index bytes start **in its page** (bytes), group, the finer group it stands for (`0xffffffff` none) |
| pages × 2 | first group, groups |

They are `render/clusters/layout.ts`' `NODE_SLOT`, `GROUP` and `CLUSTER` records, which the kernels read
(`render-core/src/clusters/layout.rs`). A block whose counts do not add up to its length, or that names a node,
group, cluster or page the model has not, is refused.

**The token** is the row's `data`. An instance whose model row's `data` is not the store's token for that row is
not walked (hidden in its record, counted): a row whose records are not in, or a row freed and made again.

**`cluster_state`'s words** (twelve, then the pages the last one counts): pools lost (below), pages in the pool, models whose records are in, the pool's
bytes, the bytes its pages take, a number that steps whenever records or a page come in or leave; then the frame
of the latest marks read back (0: none yet), the pages those marks drew and the pages they wanted (Streaming,
below); then (FX12) the pool's limit in effect, in bytes, and the store's last refusal as its `Refusal` plus 1 (0:
none yet; 7, `PoolFull`: the pool has no room until a page leaves; 8, `StagingFull`: handed again after the next
frame); then (FX24, K28) how many pages `cluster_page` took are out all the same, because the device refused the write
of their bytes in the frame's upload, and two words for each of them: its model's row (an index, not a handle) and its
index in the model. A page is named until `cluster_page` takes it out or hands it again, or its model is forgotten.
The host takes each out with the pages that rest on it and does not hand it again until every page is; a mesh whose
root is among them draws plain. A caller with room for fewer words gets the first ones.

**The pool's limit is the device's** (FX12, K3). The host sets it when the core is given a device, and each device
after: the smaller of the device's `maxStorageBufferBindingSize` and `maxBufferSize` (the pool is one buffer, bound
whole), at most 2 GiB; a device that names neither (the null device) has WebGPU's default binding size, 128 MiB,
which is also the store's own until the host says. The host keeps the pages it hands within the smaller of the
quality tier's `clusterMemory` and this limit, and says once when the tier's is the larger. A page refused
`PoolFull` (fragmentation, or roots past the limit) is not handed again until a page has left; for a page a view
wanted, or a root, the host takes out pages that may go until it fits.

**The views' threshold is the tier's** (FX12, K4): the quality tier's `clusterPixelError` over its `lodBias` (as
the TypeScript renderer's views: `babylon/clusterDraws.ts`), which the host hands through `cluster_pixel_error`
when it changes; the frame's view blocks (`VIEW_PIXEL_ERROR`, both phases) carry it from the next core frame.

**Where the bytes are.** The records are three buffers the graph keeps from frame to frame (`clusters.nodes`,
`clusters.groups`, `clusters.records`), written by the pass `clustersStore`, which the frame declares whenever the
store holds anything, drawn or not. A page's bytes are copied into the module's memory by `cluster_page` (which
needs no device) and written to the pool (`clusters.pool`, or `clusters.pool.grown`) by the next frame's
`clustersStore`, before any kernel or draw of that frame. **At most 32 MiB of pages wait between two frames**: a
page past that is refused (`cluster_refusals` counts it) and the host hands it again after the frame. A page larger
than 32 MiB is taken when nothing else waits.

**The pool grows** by doubling, from 1 MiB to the limit: the frame that grows it declares the pool's other name
at the new size and one pass, `clustersPoolGrow`, that copies the old pool into it; no page is handed again. A page
that would take the pool past its limit is refused.

**The pool is lost** with its device (and whenever the graph makes its buffer again): the frame that finds the
buffer is not the one it last wrote takes every page out whose bytes do not wait, and the first word of
`cluster_state` steps. The host hands each page again. The records stay: they are in the module's memory, and are
written whole to a buffer they were not last written to.

**A core frame drawn in a worker** takes no cluster records or pages until task W12b carries them in the frame's
packet: the page-side module has none of these exports, the host's port says so by name, and a cluster mesh
draws as a plain mesh.

**The two phases** (task D8b″; the kinds `clusters_early.rs` and `clusters_late.rs`). A view is culled twice a
frame, and each of its bins is drawn twice: once for what the early cull kept, once for what the late cull
uncovered.

| In frame order | Pass | Does |
|---|---|---|
| before the geometry pass | `clustersFrame`, `clustersWalk`, `clustersCut`, `clustersBin` | the early cull: tests **the frame before's** pyramid (`pyramid.before`, the pyramid kind's since seam S0i: section 18) through that frame's view-projection; what is behind it goes to the late queues |
| | `gbuffer` | each view's early bins, with the rest of the scene |
| | `pyramid` | this frame's pyramid from the depth laid so far |
| | `clustersLateWalk`, `clustersLateCut`, `lateFill` | the late cull: the late queues against this frame's pyramid; the late bins' arguments and slots |
| | `gbufferLate` | a second geometry pass over the same targets (loads, no clear) for records flagged `raster::LATE`: each view's late bins |
| | `clustersLateState` | whether the late kernels ran (for the next frame's early kernels). (The pyramid is copied into `pyramid.before` by the pyramid kind's `pyramidKeep`, straight after the `pyramid` pass: section 18.) |
| the colour pass | `colour` | both phases' bins, depth `Equal` |

- A view's late bins follow every view's early bins: with `v` cluster views of `b` bins, view `s`'s late bin `i`
  is the frame's bin `(v + s) × b + i`. A frame has `CAMERA_BINS_MOST / (2 × 16)` = 4 096 bins a phase a view at
  most (`CAMERA_BINS_MOST` is 131 072); a surface past that is left out and counted.
- **The draw list's header** (`clusters.list`, `LIST_HEADER_WORDS` = 262 144 words before the slots) is two planes of
  `LIST_BINS_MOST` words, a word a bin of the frame in each. From word 0: the bin's first slot, which the bins'
  kernel writes. From word `LIST_FLAGS` (131 072): the bin's material's `Material.geometry_flags` (0 for the default
  material), which the frame's upload writes for every view's bins of both phases (fix round 2, K5). A bin's draw
  gives that word as the template's `flags` varying, where a mesh's draw gives its instance's `tags.x` (receives
  decals, planar receiver): a cluster instance has surfaces of several materials, so the word is the bin's.
- **Vertex colours** (K13). A bin is coloured when its material multiplies by them (`surface_flags::VERTEX_COLOR`) and
  one of its instances is of a mesh that has them, in its layout or in a stream: its draws have the template's
  `VERTEX_COLOR` and pull the block's colour (`STREAM_COLOR`, four unorm8, linear), white for a block with none.
- **Lightmaps** (K12, task K49). A bin is an atlas's: the instances of a material and a winding have a bin for each
  lightmap row their batches name and one for those that name none (`Bin.lightmap`; chained, so finding one is a walk
  of the atlases that material has). A lightmapped bin's draws have the template's `UV2` and `LIGHTMAP`, bind the
  row's textures as a batch's draw does, and pull the block's second UV set (`STREAM_LIGHTMAP_UV`, two unorm16: a
  sixteenth of a texel of a 4 096 atlas; 0 for a block with none). The rectangle is the instance's own, words 32 to
  35 of its record (`INSTANCE_SCALE_OFFSET`), and `lit::LIGHTMAP*` of its batch are among its `LIT_*` bits, as a
  mesh's instance's. A mesh with no second UV set is in the bin of the unlit, as its plain draw is no LIGHTMAP
  variant. A shadow bin is no atlas's.
- **The corners** (K26). `clusters.corners`, the zeros a bin's draws take their vertices from, is one vertex of 48
  bytes (the layout with a colour) whatever the bins: the kind's `StreamLayout::slot_0_constant` gives slot 0 a stride
  of 0 in its pipelines, so every corner reads it wherever a bin's draw starts. `crowds.corners` is the same. At a
  vertex a corner a bin the buffer passed WebGPU's default `maxBufferSize` (256 MiB) at 14 564 bins.
- A view's block has `VIEW_PYRAMID_TOP` at word 105: the pyramid's coarsest texel for the view. A cull tests
  only when that texel is not 0 (a pyramid never written is zeros, and depth 0 would hide everything).
- An early cull tests only when the frame before declared a cull with the same pyramid places, and its kernels
  only when `clusters.lateState` word 0 is not 0: the late kernels ran the frame before (they alone draw what an
  early cull keeps back).
- `pyramid.before` is a copy because the graph refuses a pass that names a resource before the pass that
  makes it; it costs a buffer copy of the pyramid's bytes (`w × h × 4 / 3` a view) a frame and as much memory.

**What a kernel binds** (fix round 2, K1). WebGPU guarantees eight storage buffers a shader stage, and a device made
with its adapter's limits may have more, so a kernel that binds nine runs on one machine and is refused whole on
another. No clusters kernel binds more than eight, and `PassSpec::check` refuses any spec that does
(`Refusal::Storage`, naming the pass and both counts; `STAGE_STORAGE_MOST`).

| Kernel (both phases) | Storage buffers | Sized by |
|---|---|---|
| the walk | instances, nodes, groups, queues, items, `clusters.counted`, `clusters.cutSizes`, the pyramid: 8 | the instances (early); the late queues' rooms (late) |
| the cut | instances, cluster records, bin map, queues, items, bins, `clusters.counted`, the pyramid: 8 | `clusters.cutSizes` (early); the late queue's room (late) |
| the bins | instances, cluster records, bin map, queues, items, bins, the draw list, the arguments: 8 | `clusters.counted`, at `COUNTED_SIZES` |

- **`clusters.counted`** is what the kernels count, three arrays of atomic words in one buffer: the views' counters
  (16 views × `COUNTERS_WORDS`, from word 0; read back), the scatter's dispatch sizes (16 × 4 words, from word
  `COUNTED_SIZES`), and the streaming marks (from word `COUNTED_MARKS`; read back). The frame's upload clears all of
  it and writes each view's size as `[0, 1, 1, 0]`. They share a buffer because the cuts alone write the last two and
  no kernel that binds it is sized by it: the bins' kernel reads its scatter's size from it and binds none of it.
- **`clusters.cutSizes`** stays a buffer of its own: the cut binds `clusters.counted` for writing, and a buffer a pass
  binds for writing cannot size a dispatch of the same pass.
- **No table of models.** An instance's record holds its model's first node (word 47, `INSTANCE_ROOT`; `0xffffffff`
  when the store has not the model), which the frame's upload reads from the store: it is all a kernel read of a
  model's record.
- The view and the late state are uniform blocks, which count against another limit (12 a stage).

**What a view's culls have room for, and what is said past it** (fix round 2, K9). A view's queues and a walk's
stack are fixed rooms; what does not fit is not drawn in its frame (the frame after tests it again: a hole of one
frame where a wall just left), is counted in the view's counters by cause and phase (16 words a view since this
round), and is put on the error ring by name with the count over the frame's views: severity "pass", code
`MemoryRefused`, `text_id` `0x636c0000` plus the counter's word, `arg` the count (`clusters/drops.rs`;
the host's `listShort.ts` has the words of each). A cause is said when it begins and again when its count has doubled; a frame without
it ends the episode.

| Counter word | Phase | What had no room | Room |
|---|---|---|---|
| 4 | early | nodes on a walk's stack | 64 a thread (`WALK_STACK`) |
| 5 | early | clusters the walk reaches | 262 144 a view |
| 6 | early | clusters to draw | 131 072 a view, both phases together |
| 7 | early | instances kept back whole for the late phase | 4 096 a view |
| 8 | early | nodes kept back | 16 384 a view |
| 9 | early | clusters kept back | 65 536 a view |
| 10 | late | nodes on a walk's stack | 64 a thread |
| 11 | late | clusters the late walk uncovers (the same queue as word 9's) | 65 536 a view |
| 12 | late | clusters to draw | 131 072 a view, both phases together |

The early kind says words 4 to 9 from the early cut's answer and the late kind 10 to 12 from the late cut's.
Words 0 to 3 are the instances walked, the clusters drawn, their triangles and the clusters tested; 13 to 15 are
free.

**Streaming** (task D8b″). The cuts of a frame, early and late, of every view, mark two bits a group of the scene
in the marks of `clusters.counted` (from its word `COUNTED_MARKS`): a group a cluster was **drawn** from, and the
finer group a drawn cluster stands for when that group's page is not in (**wanted**). The frame's upload clears the
marks.

- **The readback.** The pass `clustersMarks` (a copy pass of the early kind, before the tonemap module, so after
  the frame's last cut) asks for the marks' bytes (`marks_words(groups) × 4`, from byte `COUNTED_MARKS × 4` of
  `clusters.counted`) on the readback channel of the cut's
  kernel with index 15. At most two requests are in flight; a frame that finds two unanswered asks for none. A
  device with no slot left refuses the request, which is counted and asked again the next frame.
- **The answer** comes a frame or more later. An answer asked for under another layout of the store's records
  (a model's records came in or left since) is dropped and counted: its group indices are not this layout's. An
  answer taken sets, for every page of the store with a marked group, the frame it was **wanted** in and the frame
  it was **drawn** in (frame 0 counts as 1: 0 is "never"), and words 6 to 8 of `cluster_state`.
- **The rows.** The frame after an answer was taken, `ClusterPage.wanted` and `ClusterPage.drawn` of every live
  page row whose model's `data` is the store's token hold those frames (core-written columns; the host reads them).
- **The host** (`frame/clusterRows.ts`) hands a model's roots (its coarsest level's pages) whatever the budget, then
  pages coarsest first while the pages in the core take less than the quality tier's `clusterMemory`, then a page
  whose row's `wanted` is the latest marks' frame: the pages it depends on first, at most 16 reads of a
  `ClusterMesh.pageSource` at once. Over the budget it takes out the resident page drawn longest ago that is no
  root, that no resident page depends on, that the latest marks did not draw, and that has been in more than eight
  frames (the answer's delay); when there is none, a wanted page is not handed and a warning says so once a budget.
  "None may go" is remembered until a page moves, the marks step or a page's eight frames end, so a frame over its
  budget with nothing to take out reads no page row. The budget in effect is the smaller of the tier's and the
  pool's limit (above).
- **A mesh whose roots can never all be in** (K17: together they are more than the pool's limit, or the read of one
  failed) is given up once, by the mesh's name: its roots that are in leave the pool, nothing of it is handed or read
  again until every page is (a device replaced, a pool lost), and it draws as a plain mesh. Roots that only other
  meshes' roots leave no room for wait for one of those to go, and no page is taken out for them meanwhile.
- The null device runs no kernel: its marks are zeros, read back and answered all the same.
- In a worker the page-side module has no `cluster_state`: nothing is streamed (W12b).

## 16. An owner's own values and textures (no revision; the registry's record is version 2)

Task D5a (ruling R122). A plugin's contribution, and a registered shader, may declare `uniforms` and 2D `textures`.
**No binding is new**: the values are a range of the material's block (group 1, binding 9) and the textures some of
its own slots, so a material's shader and every plugin laid over it share one block and one set of slots. This
replaces what section 15 says of the converter refusing them, and of `viewValues`: `time` (`f32`) and `size`
(`vec2f`) are taken, any other refused by name. `{ before }` text stays refused.

**The record** (`registry::record`, `VERSION` 2; a record of version 1 is refused by name). The header is 16 words,
the first ten as before:

| Word | Meaning |
|---|---|
| 10 | the first byte of the owner's values in the block, a multiple of 16; 0 with none |
| 11 | their bytes, a multiple of 16; refused when it is not what the core lays the declared types out to |
| 12, 13 | how many values (at most 256), how many textures (at most 8) |
| 14, 15 | reserved, 0 |

After the code entries: 4 words a value (its name's offset and length; its type, an index into f32, i32, u32, vec2f,
vec3f, vec4f, vec2i, vec4i, vec4u, mat3x3f, mat4x4f; 0), then 4 words a texture (its name's offset and length; its
slot, 4 to 11; 0).

**What the composer declares** (`render_shader::own`), in a module that holds code of an owner with either, and in
no other: `struct plugin_<owner>` with the values in order; one `struct plugin_values` with each such owner's struct
at its byte; `@group(1) @binding(9) var<uniform> plugin: plugin_values`; and `<owner>_<name>` with
`<owner>_<name>_sampler` for each texture. Code reads `plugin.<owner>.<name>` (a `-` of the owner is `_`). WGSL lets
an entry point declare a binding once, hence the one variable: text that declares binding 9, or a taken slot's, by
hand does not compose with an owner that has it, and is refused by name, as are two owners whose places meet.

**Who gives the places** (`shaderRegistry.ts`): a shader's values are from byte 0 up and its textures from slot 4
up; a plugin's from byte 1,024 down and from slot 9 down (10 and 11 are the draw's), at its first registration, for
the core's life. So all the plugins of a core share 1,024 bytes and six slots; one with no room is refused by name. So is
one whose owner is a name of the engine's shaders (`hair`, `skin`, `eye`, whatever begins with `myco_`) or, with a `-` made
`_`, another plugin's: two owners of one name have one struct, and the composer would refuse the material's whole module.

**Who writes the bytes** (`materialRows.ts`, `materialBlocks.ts`): the material writer alone, one block of 1,024
bytes a row that has values, carved out of shared uniform buffers of 64, 256, 1,024, … blocks. A resolver fills
`MaterialColumns.block` and `blockBytes`; a layer of features (`registerMaterialFeatures`) names its `plugin` and
fills it through `write(source, out)`: `out.set(name, value)`, `out.texture(name, texture, usage, sampler?)`. The eye and
every graph and shader asset declare their values so, and share the block with a plugin; their textures are still
declared by their own text (a project's code names them), at the slots their rows take. Where a material already has the
plugin's place (its values reach the plugin's first byte, it has a texture in, or declares, one of the plugin's slots),
the plugin is left off that material and the host says so by name. A row whose block the core has no buffer for is said
once by the material's path and waits for one, its values zero until then (a graph's row draws the default surface).
`RenderHost.slots.register` refuses a contribution with either: on every material, nothing gives them values.

### The casters of a material with code of its own

Task D5a (ruling R100). The casters' `ATTRIBUTES` (bit 13 of a caster's bits) is filled; `HASHED` and `BLENDED`
above stay reserved. The mesh kinds (`kinds/mesh.rs`, `caster_range`) set it on a caster whose material row names a
registered shader or turns a feature on, and give that record the mesh's `TANGENT` and `UV2` streams; a row with
neither keeps the key, the module and the one vertex buffer it had.

- **What it declares:** `ATTRIBUTES`, and of the mesh `UV` (location 2 without a cutout), `TANGENT` (4), `UV2` (5).
  Colours are not bound: a caster's contexts have none.
- **The module key** holds the five bits every caster's text depends on, then, only with `ATTRIBUTES`, that bit,
  `UV` and the two streams (`caster::module_of`, 9 bits of
  the 16 a pass's module key keeps). No recorded key moved: the full key had all of it.
- **A cutout with code and no base colour texture** is a cutout caster over the white fallback, its row's cutoff
  and transform bound, so a surface slot can cut it.
- **`SHADOW_MOVES`** with code of its own casts (it was left to the host); without, it still does not.

**Not cut or moved in a shadow:** an opaque surface's `discard` (only a cutout has the surface slots); a cutout on
a mesh with no UV set; anything that reads `view` (time) or `inst_st`, which a caster does not have: such code goes
inside `#ifdef TEMPLATE_GEOMETRY` / `TEMPLATE_COLOUR`, and a time a shadow must follow is a value of the owner's
block. Such a block's write does not mark a kept shadow map for drawing; `SHADOW_MOVES` does.

### A lightmapped batch's inputs

Task D5a (ruling R99). A `Batch` with `batch_flags::LIGHTMAP` names a live `Lightmap` row (table 31) in
`Batch.lightmap`; the mesh kinds bind that row's textures as the draw's own (`Tables::lightmap_textures`): slot **10**
the RGBD light, slot **11** the direction, with `lightmap_flags::DIRECTIONAL` alone. Handle 0 there is an atlas still
loading: the white fallback is bound, since a draw that names a texture not whole is left out. The instance's
rectangle is `VertexCtx.inst_st` and the second UV set `VertexCtx.uv2` (`uv` until a view draw brings the `UV2`
stream). The host sends an atlas with the PNG's top row first (v 0), linear, one level, its bytes unpremultiplied
(`frame/lightmapRows.ts`). The colour pass reads them (section 27, "The baked light").

**A scene that draws a bake keeps drawing it through a device loss**, whatever happened to its files since (Q36, Q31).
The host keeps each atlas image's PNG, as it was read, for as long as the bake is the World's, and gives the row's
textures from it again on a new device: about a byte a texel, 35 MB for four directional 2,048 × 2,048 atlases, which
are 134 MB of textures.

### Kinds and casters against a material's code

Task FX1, step 2's fix round (ruling R132, as amended). No row, no binding and no recorded key changed its
meaning.

- **A kind that places the vertex itself** gives its hooks statements around a material's vertex code
  (`Hooks::around_vertex_code`, a `SlotFrame`; in the hooks' hash, so in the module's key). The composer places them, in
  a module that has vertex code, first at `vertex.position` (there `inst_st` is 0: neither kind is lightmapped),
  `vertex.world` and `previousPosition` and last at `vertex.end`, whatever the owners' layers, in all four templates. The crowds' three kinds are such (`kinds/crowds.rs`, `tier_hooks`;
  `crowd_slots.wgsl`): the code sees the agent's posed vertex in the agent's own space, then the world position, the
  normal and the previous position by the agent's matrix, and what it writes to `own0` and `own1` reaches the surface
  slots in views and casters alike. The crowd's place and normal win: a displacement moves neither surface nor shadow,
  which the host says once, by the material's name (`crowdRows.ts`). A changed `uv` is kept in both. The normal shown at
  `vertex.world` is the crowd's, not what `vertex.position` made of it; a card's vertex is the card's. Code
  that reads the matrix itself (a graph's world-space nodes in the vertex stage: `coreWgsl.ts`, `mycoWorldMatrix`)
  reads `kind_world()` under `KIND_WORLD`, which the composer defines with the statements and the kind's chunks
  declare; a plugin's text that reads `instances[vertex.instance]` gets the bound instance's, not the agent's.
- **The clusters are such too** (fix round 2, K-b; `kinds/clusters_early.rs`' hooks, `clusters_slots.wgsl`): the code
  sees the pulled vertex in the cluster's own space, then the world position, the normal and the previous position
  by the cluster's own instance's matrix (not the bound instance's, which is not the cluster's), and the cluster's
  place and normal are the last statement of the slots in the two casters as in the scene passes. **What draws
  today:** the scene passes' bins. No shadow pass draws a bin until task D8b4 (R133); a clustered instance casts by
  its plain mesh, whose caster is the mesh kind's and takes its position from the code, so a displacement still
  moves that shadow and not the surface (`tests/clusters_code.rs` pins it for D8b4 to turn round). `kind_world()`
  is the cluster's instance's matrix (`clusters_slots.wgsl`), so a graph's world-space nodes read it as on a crowd.
- **What a kind of its own records writes for the instance's** (K14; `render-shader/tests/kinds_instance.rs` reads the
  list from the template's text). The scene templates read `instances[in.instance]`, and such a kind binds one record
  for a draw of many instances, so its `kind_varyings` writes every varying the template made of it, under every define:
  the position, world position, view depth, both clip positions and the normal by its own matrices; the geometry flags
  from its bin (`Material.geometry_flags`: a word a bin of the clusters' draw list and of the crowds' bins,
  `CROWD_BIN_FLAGS`); an object-space normal map's frame by its own matrix; the tangent by it; and the crossfade as 0,
  because no kind of these fades.
- **A coded cutout on a crowd** follows "The casters of a material with code of its own" above, but for `ATTRIBUTES`:
  what it declares is the vertex slots', and a crowd's UV set comes from its bake.
- **`SurfaceCtx.albedo` in the casters** is `vec3f(1)` before the first surface slot, as on a mesh with no vertex
  colours. A mesh's own colours are not bound there: alpha made from one is cut by it in a view, by white in a shadow.
- **A registration's trial** (`kinds/registry.rs`) composes each caster with four sets of names: none; a cutout; a
  cutout with every name its passes define; a solid caster with the attributes.
- **`own0` and `own1` have one writer each in a module.** Two owners whose vertex code writes one are refused by the
  composer, both named (`FillError::OwnVaryingTwice`). The host leaves a layer's plugin off a material whose shader, or
  a plugin laid before it, writes a varying it writes (`ShaderRegistry.ownTaken`), and refuses a contribution on every
  material (`RenderHost.slots.register`) that writes either.

### Resource handles after a device loss and in a worker

Task FX10 (ruling R105).

- **A host buffer's handle never comes back alive on the next device.** It dies with its device, and `buffer_alloc`
  moves the slot's generation when it fills a slot whose buffer died that way, as `buffer_free` does: a late free or
  write of the old handle answers `BadArgument`, never another owner's buffer (until 65,536 fills of one slot).
- **In a worker a column that names a texture or a host buffer is mapped.** The packet carries the page's handle; the
  worker writes its own core's in its place after `packet_apply` and before `plan` (`worker/workerHandles.ts`), 0 for
  one it has nothing for yet, and writes the row again when that changes. Mapped: `Material`'s four surface textures,
  its `textures` and the first word of its `values`; `CrowdArchetype.clips`; `Lightmap.light` and `direction`. **A task
  that writes another such column adds it to the list in `worker/workerAssets.ts`**: `Terrain.height`, `splat`,
  `albedo` and `normal` and `TerrainDetail.instances` have no writer yet, and `ClusterModel.data` is a handle of the
  cluster store, whose bytes no packet carries. Import slots (`Probe.texture`, `FrameSettings.environment_map`) are
  the hybrid frame's, which has no worker. *(Revision 15: `Light.cookie` is no import slot but a row of the cookie
  atlas, and the textures named in records are listed in section 26, "In a worker".)*

### A core instance that threw or trapped

Task FX13 (the register's D10). The module is built with `panic = "abort"` and one `RefCell` holds its state, so
nothing unwinds: after an exception that left through an export (a browser call the core made threw, as
`createSampler` does on a number that is not finite), a trap, or a Rust panic, the borrow is held for good and every
later call would panic on it. **Such an instance is dead, and is treated as a lost device is**: a renderer fault takes
the device with it, the engine starts the renderer again, and the game goes on (Unreal's answer to a GPU crash, which
it takes as a lost device rather than something to patch around).

- **One place catches it.** Every export is called through `CoreMemory.call`, whose functions are made once at the
  instance's start: whatever a call throws marks the instance dead, the first death stands (`CoreMemory.death`: what
  was thrown, and the text the module's panic hook wrote at `panic_ptr`, if any), and the thrown value goes on to the
  caller. From then on no call enters the module: each throws the death (`CoreDeadError`), except the calls that only
  give something back (`table_free`, `mesh_free`, `texture_free`, `buffer_free`, `pass_free`,
  `present_surface_release`, `seam_texture_release`), which answer 0 so that what is built on the core can be let go
  of to its end. A panic in a callback the browser ran (a pipeline's promise), which no call saw, is found by a read of
  the panic block (`CoreMemory.panicked`, `CoreHost.dead`: the surface and the worker look once a frame, before they
  call). The page-side module (`"page"`) has no panic block: its deaths are found by the calls alone.
- **What is freed and what goes with the instance.** `CoreHost.dispose` asks a dead core nothing and always gives the
  build's slot back (`CoreBusyError.released` settles). The instance's linear memory and tables go to the garbage
  collector with the last reference to its `CoreMemory`. Its GPU objects cannot be freed through it, so **the device
  is destroyed**: on the page the surface calls `GPUDevice.destroy()` on the owner's device, which frees every buffer,
  texture and pipeline made on it at once and sends the owner down its loss path (a replacement, the restore steps,
  `"ready"`); in a worker the owner is disposed with the worker. Nothing is leaked past that. On the null device there
  is nothing to free.
- **A new instance.** `CoreMemory.load` keeps one live instance a build and makes another after a death: the page-side
  module from its compiled module; the builds with wasm-bindgen's glue through the glue's `__wbg_reset_state` (built
  with `--experimental-reset-state-function`, `native/render/build.mjs`), after which a closure of the dead instance
  that the browser still calls throws instead of running in the new instance's memory. Whether the instance it holds is
  dead is looked up in the panic block (a callback may have panicked after the last host went), and an instance broken
  without a panic's text is found by the next host's `core_init`, which then takes a new one, once. A load that failed
  is not kept: the next asks again (task FX17).
- **Whose the build's place is meanwhile** (task FX17). A build holds one core, and a surface may be waiting for it. An
  owner that starts its core again lets go of the dead host with `CoreHost.disposeKeeping`: the place stays its own
  until its next host is made with it (`CoreHostOptions.place`), and `CoreBusyError.released` does not settle; the owner
  gives the place back when it stops. A host asked for while the owner has not noticed the death tells it
  (`CoreHostOptions.died`) and is refused; a dead host whose owner asked for no such word gives its place to whoever asks.
- **An attach always ends** (task FX17). `device_attach_web` answers in a later task, and an exception or a panic there
  leaves its promise unsettled, which no call sees. `CoreHost.attachDevice` looks at the panic block four times a
  second while it waits, on one timer, and after forty looks (ten seconds) gives the instance up as dead. What an attach
  awaits is only the owner's own device handed back to it, a few of the page's tasks; ten seconds is what the page gives
  a silent worker, and half of what it gives one to start. The looks are counted, so a page that was blocked or asleep
  waits for longer, never shorter.
- **The surface** (`frame/CoreSurface.ts`) warns once a death, with the panic's text or what was thrown; lets go of
  the parts, the features, the render host and the host; destroys the device and waits for the owner's replacement;
  then makes the core, the features and the parts again as at its start. Every row writer is new and the tables are
  empty, so **the World is drawn again from its rows**: the game sees a few frames not drawn (the restart's steps each
  wait for a task of the page: six frames in the null device's test; on a GPU, as long as the device's replacement)
  and, on a GPU, `Graphics.deviceState` going `"lost"` then `"ready"` with a failure counted, as for any lost device. No
  frame throws at the game. What the surface said it cannot draw is not said again.
- **Bounded** (`restartBound.ts`). Three restarts in a row at most; a restarted core that drew 600 frames (ten seconds
  at 60 Hz) counts no more. A core that dies as it is started, at the surface's first start too, and a device lost
  before the core is attached to it, count as the death did, and go back to the owner for the next device. **So does an
  attach that throws with the core alive, or answers a status that is not `Ok`, on a device that is still there** (D28,
  D32, D33), at a start, as the parts are made or to a lost device's replacement: the surface says what the attach threw
  or returned, destroys that device and starts the core on the next, so no core is given a device again that one did not
  take. (Of a device lost under the attach nothing is said or counted: the next `"ready"` attaches again.) The fourth
  failure in a row is said as an error, and the surface then draws nothing more and holds neither the core (a surface
  that waits for it starts) nor a device: never a core restarted every frame. **`Graphics.deviceState` then reads
  `"unavailable"`** where no other surface is followed; so it does after a start that failed. Beside a surface that
  draws it reads that one's: the main surface is the newest that still draws, then one that starts, then one that waits
  for the core, then one that draws no more (task FX20; `deviceState.ts`).
- **In a worker** (`worker/WorkerCore.ts`) a realm has one instance and the page already replaces a worker that fails:
  the worker lets go of the core, disposes its device's owner and says `failed` (stage `present` once it presents)
  with the same text; the frame the death was in is not answered. `WorkerSurface` starts another worker, at most three
  in a row, then draws on the page (its own rule, unchanged).
- **The page half of a World drawn in a worker** (`worker/pageFrame.ts`, over the page-side module; task FX17) starts
  again the same way and in the same bound, with no device to replace and the worker living on. The new module hands
  out the dead one's handles again from the first, while the worker maps those to its own textures and buffers: the
  first packet's uploads therefore free, before anything else, every mesh, texture and buffer the worker may hold under
  them (`PageUploads.succeed`), then the packet is whole and marked `packet_flags::NEW_PAGE`. A whole packet has a
  section of every row table, of no row where the page holds none, so the worker keeps nothing the World lost in the
  frame of the death (task FX20). Past the bound the World is drawn on the page, as when its
  workers ran out.
- **Before a call that throws.** The backend refuses with `BadDescriptor` what the browser would throw on as the call
  is made, because wgpu's web backend either passes the exception through (`createSampler`) or unwraps it into a panic:
  a pass's clears and viewports and a sampler's LOD clamps that are not finite, a buffer's size past the device's
  `maxBufferSize` (Q15; so never above 2^53 − 1), a write whose bytes do not fit, dynamic offsets past their list
  (`render-wgpu/src/checks.rs`). The null device refuses the same sampler under `SamplerLod`.

## 17. The lists of a frame: their room, and what is said when one is cut short (no revision)

Task FX5 (the correctness review's P1, C5, C3 and C10). No field, offset or `ABI_VERSION` changes: what changes is
**what a host counts into two capacities**, and that a list cut short is no longer silent.

**The rule.** A list's room is a bound that is true, counted by the host from what it asks to be drawn, never
guessed. Where a list is cut short all the same, the core leaves the rest out, counts it, and says it once on the
error ring by name with the count; the host warns once.

**What a host counts** (the engine's host: `frame/listRoom.ts`, kept by `frame/worldRows.ts` as rows change, added
once for each list by `frame/viewRows.ts` and `frame/lightRows.ts`). For one list of a pass (a camera's pass, the
casters' pass, a shadow view's still draw or its movers' draw):

- **`Capacities.instances`**: an entry for each live drawable row, **and a second for each row that can crossfade**
  between two LOD levels (`drawable_flags::FADE` for a group's sake: batching's rule 1 lists such a row in each
  level's fade twin). A static block's row and an HLOD proxy's fade in one copy.
- **`Capacities.ranges`**: for each live batch row, **one for each submesh of its mesh** (never less than one a
  batch, so the range rows fit too). The draw lists below hold two records a row of `ranges`, and a range is drawn
  once a submesh, twice where its instances mirror and do not: counted this way, every draw of every range has a
  record whatever meshes the batches share. A kind's draws that are not ranges (a crowd's bins, a cluster view's
  bins) take records of the same list, and their feeds count them into `ranges` as well.
- **`Capacities.casters`** (the motion feed): two boxes for each instance of the casters' list. A crowd has no caster
  row, so the feed adds two boxes for each of `Capacities.crowd_archetypes` (`ShadowPlanner::reserve`).

**The lists.** "True" is whether the room bounds what a host that counts as above can ask for.

| List | Room | True | Past it |
|---|---|---|---|
| Pass ranges (table 10), batching's part | `ranges` | yes: one range a batch a pass | the batch is left out whole; said `RANGES` |
| Instance streams (table 13), batching's part | `instances` | yes: drawables plus rows that can crossfade, a pass | the instances are left out; said `INSTANCES` |
| The casters stage's ranges and instances, after batching's in the same tables | `ranges`, `instances` | yes: a list a view and the casters' list | the instances are left out, the layer drawn again; said `SHADOW_INSTANCES` (FX9: until then text 0, the skipped frame's) |
| The cameras' draw list, its material groups, the geometry and colour passes' slots (`passes/scene.rs`) | `2 × (ranges + submeshes)` records | yes for ranges, by `ranges` counted a submesh; the submesh rows' share is slack. Yes for a cluster view's bins (FX12, K11: `frame/clusterRows.ts` counts into `ranges`, for each camera up to 16, a row for each surface of the material runs a row may draw by clusters with and a second for its mirrored bin, 4,096 at most: a bin is drawn once a phase, two records). Yes for a crowd's bins (FX9: `frame/crowdRows.ts`' `bins`, five an archetype, in `listRoom.ts`' `draws`, so in the cameras' lists and the shadow rows') | the draws are left out; said `VIEW_DRAWS` |
| The cameras' instance records (`passes/scene.rs`) | `instances` | yes while the materials a batch draws with carry one value of the geometry flags (a record holds the flags, so a range packs once a value) | the records are left out; said `VIEW_INSTANCES` |
| The cascades' draw list and slots (`passes/shadows.rs`), one for every cascade row | `2 × (ranges + submeshes)` records | yes for ranges and a crowd's bins, as above | the draws are left out, the row's layer is not kept and is drawn again; said `CASCADE_DRAWS` |
| The local lights' draw list and slots (`passes/local_shadows.rs`) | `2 × (ranges + submeshes)` records | yes for ranges and a crowd's bins, as above | as the cascades'; said `LOCAL_DRAWS` |
| The shadow plan's rows (`ShadowPlanner::left_out`) | `cascades`, `passes` | yes: a row a layer and its passes | the light is left out whole; said `SHADOW_LIGHTS` |
| The hybrid frame's cascade seams (`passes/cascades.rs`) | no list: they walk the ranges and their submeshes as they draw | a range a batch a pass is enough, which is what `babylon/coreViewRows.ts` and `coreCascades.ts` count | nothing to cut |
| The views' parts of the draw list; the shadow rows' steps | `views`; `passes` | yes: `frame_begin` refuses a frame that counts more rows than its capacities | the frame is skipped; said (`BadArgument`, text 0) |
| A device pass's commands (4,096) | fixed | not a bound on draws | the commands so far are one device pass, and the next loads what it drew |
| The motion feed (`casters`) | `casters + 2 × crowd_archetypes` boxes | yes: two an instance of the casters' list, two a crowd archetype | an overflow: every cascade is drawn again |
| A crowd's bins, agents, joints (`crowds/plan.rs`) | fixed (1,024 bins a frame) | fixed limits | left out; said by the crowd kind (`BadArgument`, text 1 to 6: agents, room, views, bakes, materials, casters), which the host says by name (`listShort.ts`) |
| A cluster frame's views, instances, bins and late queues (`clusters/plan.rs`) | fixed (16 views, 65,536 instances, 4,096 bins, 4,096 late instances) | fixed limits | left out and counted in the kind's plan; said by the cluster kind, once a cause (FX12, K9: `MemoryRefused`, text `0x636c0000` plus the cause's word, the count in `arg`; `clusters/drops.rs`) |
| The error ring | 16 KiB (1,024 records) | the host reads and acknowledges it every frame | never overwritten: a new error is counted in `errors_lost` |
| The results ring | 64 KiB | as the error ring | the oldest records make room, counted in `results_lost` |

**The record of a list cut short** (`render-core`'s `results::short`, `Results::push_short`; the host's
`listShort.ts`): an `Error` of `severity` 1 (the frame was drawn without what was left out), `code` 4
(`BadArgument`: the capacities count less than the rows ask to be drawn), `text_id` `0x100` plus the list, `arg` the
count left out. The lists: 0 `RANGES`, 1 `INSTANCES`, 2 `VIEW_DRAWS` (a submesh of a range counted once, whether or
not its view sees an instance), 3 `VIEW_INSTANCES`, 4 `SHADOW_INSTANCES`, 5 `SHADOW_LIGHTS`, 6 `CASCADE_DRAWS`,
7 `LOCAL_DRAWS`. **Said once**: a list says its count the first frame it is cut, and again only when a later frame
leaves out more, so a list short every frame fills no ring; the host warns once a **code and text id**, of a list as of
any other error (FX9, K16). The values are not in the declarations (no revision): `tests/list_room.rs` and
`tests/local_shadows_pass.rs` hold the core to them, `frame/coreDrawRoom.test.ts` and `Results.test.ts` the host's
names.

**What the device refused, by name** (FX18, P11 and P12; `render-core/src/refused.rs`, `Results::push_refused`): an
`Error` of `severity` 1, `code` `Device`, whose `text_id` is `0x72650000` plus the refusal's number (16 bits, from 0 in
each World) and whose `arg` is the material's row, the pipeline's key, or 0. **`error_text(text_id, out_ptr, out_len)`** (A0)
writes the words of such an id at `out_ptr` (UTF-8, whole characters) and answers their bytes, 0 for any
other id. Said once a pipeline (its label and key:
"the pipeline … was not made: …"), once a pass and material row ("material row 3 is not drawn: the device refused the
bind group …", "… casts no shadow: …"; the host puts the material's path in the row's place; a worker's host has no paths, and hands the line to the
page, which does and warns: `warned`, `worker/protocol.ts`, with the frame whose rows the line is about, so rows of a
page module that died since keep their number, Q21), and once a label for any
other bind group, shader module, fallback texture or sampler (when the next frame begins). After the words comes the
rule the device names, the browser's message for a pipeline, else what the `DeviceError` means. **Once is once for
the same words** (Q5): another reason for the same row is said too, and a row whose group (or a mesh whose buffers)
the device has made since is said again if it is refused later, under a new `text_id`. The core keeps 1,024 refusals:
past that the one refused longest ago gives its place, and more than 1,024 refused at once is said in one line. A draw
with textures of its own is its own refusal ("material row 3, in a draw with textures 65541 and 0 of its own, is not
drawn: …"): another draw of the row that is made does not end it (Q16). The host keeps no list of refusals said: each
record of such an id is one to say, also when the number has come round (Q19). **The
draws left out** for a refused group are counted with those of a
pipeline not ready (`Diagnostics.pipeline_skipped_draws`); a shadow draw that waits for its cutout texture is not a
refusal and is not counted. A lost device's refusals are not said.

**A bind group on a browser** (Q4). `createBindGroup` answers a group even where it is invalid, says so in the
browser's log alone, and drops every submit that uses it. So the web backend holds a group to its layout before it asks,
by the rules the null device has (`render_device::groups`, one code for both): exactly the layout's bindings, each of
its kind; a buffer's use, offset alignment, range, least size and largest size; a view's dimension, its texture's use
and samples, its format's sample type; a sampler's kind. The sizes, the alignments and `float32-filterable` are the
attached device's own; the null device has WebGPU's defaults. Its words are then those above, on a browser as in a
test. **What stays the browser's**, said as an uncaptured error (counted by the device's owner) and never by row: a
layout's own limits, a group against the pipeline it is drawn with, a binding smaller than its shader's variable where
the layout states no minimum, dynamic offsets, a resource a pass both writes and reads, and what there was no memory for
that was made in no scope (Q34, below).

**A mesh the device refuses** (Q3, Q15). `mesh_commit(mesh)` answers 0 or 2 when the device refused one of the mesh's
buffers as it was asked: one past the attached device's `maxBufferSize`, by the same rule on a browser as on the null
device (which has WebGPU's default, 256 MiB). What a browser says only after the call, that it had no memory, is
the next paragraphs'. The core says a
refused mesh once a mesh handle ("mesh row 7 is not drawn: the device refused the buffer cascades/casters/vertices: …",
`arg` the handle). The host counts such a mesh as not sent, and a static cell that waits for it is said by its model's
name after 60 frames.
**The device's word says which refusal it is** (Q27): 0 is one that may pass (no memory, a device going): the core keeps
the bytes, and the host commits again each frame, with no `mesh_alloc`. **2 is one for good** (a descriptor the device
can never take, such as a size past its limit): the core lets the bytes go, and answers 2 at once to every commit until a
`mesh_alloc` of the mesh. The host hands every mesh's bytes over again for another device, whichever way it was refused.
**No memory, said later** (Q34). A mesh's new buffers, and a material texture, are made inside an error scope
(`render_device::Device`'s `scope_open`, `scope_close`; `pushErrorScope("out-of-memory")` in a browser), whose answer
the core reads once a frame, before any pass. The first try is taken as made until then: its bytes are written and let go
and it is drawn, as before (the browser drops the frames of a refusal it has yet to tell of, one to three, whole). At a
refusal the core says once, by the mesh's or the texture's handle, "mesh row 7 is not drawn: the device has no memory for
its 912 bytes", or "texture 9 (2048 x 2048, 1 layer(s), 22369620 bytes) draws as its fallback: the device has no memory
for it", destroys what was made and draws the mesh no more, or the texture's fallback. **`mesh_commit` then answers 3 or
4**: 3, taken and the device's word to come (the host asks again once a frame, by the same call, until 1); 4, it had no
memory and the bytes are gone (the host hands them over again, from `mesh_alloc`). For a texture whose levels were taken
the host asks **`texture_answer(tex)`** (A0) once a frame: 0 the word is to come, 1 the device has it, 2 it had no memory
and every level is to be written again (answered once). Of what was refused once the core keeps the bytes (a mesh) or
answers 0 to the level (a texture) until the device has said yes, so nothing of a later try is drawn, or lost, before
its answer; each try is the host's next frame's. It ends when the device says yes, the mesh or texture is freed, or
another device takes its place, on which it is a first try again. At most 4,096 scopes wait at a time; what is made past
that is in none, and not in one either are the fallback textures, buffers of the arena used again, the passes' own
targets and buffers, and the host's buffers.
**Of a core in a worker** (Q13, Q20) the worker does the asking again, for a mesh whose `mesh_commit` answered 0 (it
keeps the handle) or whose `mesh_alloc` its core refused (it keeps the bytes, which nobody else has); of one refused for
good it keeps the handle and asks nothing. It lets go of each when the mesh is taken, freed or handed over anew, and
names in every `framed` each mesh refused as of that frame (`refusedMeshes`, since protocol 9). The page's
`meshCommit` answers no until a `framed` that was not `dropped`, of the frame that carried the mesh's last bytes or a
later one, does not name it (`worker/pageMeshes.ts`): a mesh counts as sent one or two frames
later than on the page's own surface. An answer to an earlier frame says nothing of bytes sent since, nor of a freed
mesh. A device replaced, or a worker started again, with such a mesh on its way: every mesh's bytes are handed over
again, that one's too, and none counts as sent until the new core took it (D36): a static cell or an HLOD proxy that was
waiting for its pipelines waits for its meshes again.
**A frame is owed while something waits** (Q28): the row writers ask in a frame only, so on a World that builds none (a
paused game drawn again after an edit) the surface asks for one after each answer, while a mesh waits for its answer or
its writer, or a mark for its pipelines (`PageFrame.waiting`). A refused mesh alone asks for none; a buffer the worker's core has no room for yet (below) does.
**Frames owed end** (Q35, Q39): of its own the surface asks for at most 120 in a row (two seconds at 60 Hz, twice the 60
a static cell waits for a refused mesh), whether the worker drops them, does not run them, answers a failing status or
goes on waiting; a pipeline still being made begins the count again, as each ends made or failed. A device lost within
ten seconds of a frame is owed a frame on its replacement three times in a row. Then the surface stops, says so once a
reason, and tries again with the World's next frame of its own, a resize or a new worker (`worker/owedFrames.ts`). A
mark is not settled by a frame that was not drawn.
**A buffer the worker's core refuses** (Q23): `buffer_alloc` answered 0, or `buffer_write` had no room to stage the
bytes. The page was answered at its call, so the worker keeps what was refused (the writes in order, less those a later
one covers), tries it again each frame, and names the page's number of it in every `framed` meanwhile (`refusedBuffers`,
protocol 10). No row is given the buffer before it is whole; the page says it once a buffer. As with a mesh, a browser
that finds no memory after the call says so as an uncaptured error, and neither side by the buffer's name.
**A buffer refused for good** (Q38): `buffer_alloc` answers `0xFFFF_FFFF` (`BUFFER_REFUSED_FOR_GOOD`; no handle has its low
16 bits) for a size or usage that is not one, and for a descriptor the device says it can never take, as `mesh_commit`
answers 2; 0 stays the refusal that may pass (no device, 64 live, no memory). The worker keeps no byte of such a buffer
and asks no more until it is freed or the device replaced; `framed` names it apart (`impossibleBuffers`, protocol 11),
the page says once that the device can never make it, and no frame is owed for it.

**Once is once a World** (V5). When the host lets its World go (`releaseWorld`) it reads the ring, calls
**`errors_forget()`** (A0; `Results::forget_said`) and drops its own memory of the codes warned of, so the next World
on the surface is told of the lists it cuts and of what is refused it. The same call reaches every memo of the core's
that says a thing once (`results::SaidIn`): a crowd's limits, the clusters' drops (an answer of the World before that
arrives later is not said), a full key table, a local light drawn at another size than it asks for or without a map. A pipeline that failed is
the core's and stays failed: it is not said again. A core in a worker is told of the release among the uploads of the first frame sent after it
(`worldGone`, `worker/protocol.ts`), device or not, and does the same (V7).

**A fading draw's two keys** (C10). While a batch that crossfades (`batch_flags::FADE`) is in a camera's list, the
geometry and the colour pass ask for the key without `GeometryVariant::FADE` beside the fading one, so the frame the
row stops fading its pipeline is already made. A fading range the view sees no instance of is in the plan for its
keys alone (a record of no instance: nothing is drawn of it), so a row that fades in off screen is ready when the
camera turns to it.

## 18. The third seam: what wave 3's kinds stand on (no revision; worker protocol 12)

Milestone CM3's seam S0i ([the briefs](../../plans/2026-12-core-frame-cm3-wave3-briefs.md), "S0i"), made before
wave 3's tasks (F25, the vertex seam, D14, D8b4, D17a, D22, W12b) so that none of them edits the same lines of a
shared file in parallel. Nothing a frame draws changed: every pinned draw log, composed module and planner output is
byte for byte what it was. None of this section is compared with the declarations (section 14).

**The first hour's answer: a group 1 layout that differs by kind fits the material group cache.** The question was
whether a draw's two own texture slots (10 and 11) can be a 2D array for one kind and a plain texture for another
without a second cache. They can, with five facts:

1. The context's bind group cache keys a group by its layout's id, its entries and their generations, so groups of
   two layouts of group 1 live side by side with no change to the cache.
2. The scene passes' memo of a material row's group holds groups of the plain layout only. A record of a kind that
   states an array always has textures of its own, so it takes the per-draw path, whose run memo (`row, textures,
   group`) gained the kind's shape.
3. The casters' memo (`material, own, textures`) gained the shape too, and their shortcut for a solid caster is for
   a kind that states no array.
4. The layout of group 1 is chosen by the key's kind, as group 2's is (`kinds/data.rs`): the pipeline key already
   holds the kind, so there is no key bit, and a kind that states nothing has the layout it had, by the same id.
5. A draw's own textures are declared by the chunk that reads them (section 15, "A draw's own textures"), so no
   template's text moves: a kind that states an array declares `texture_2d_array<f32>` at the same binding.

**The layout did not move.** `ABI_VERSION` stays `0x634ed689` (revision 12): this seam made no revision 13 (seam
S0j did, later: section 24). The exports'
signatures are not hashed (the list holds names and classes), and what changed is one signature: `texture_write`
gained a last parameter, `layer`. `texture_alloc`'s third parameter, `d`, was already there and refused anything but
1; it is now the layer count. `pass_flags::CLUSTERS` existed. No table, record, constant or flag was added.

**The names below are frozen for wave 3.** A task that finds one short says so before it changes it.

### 1. A built-in drawer's core half

`registerBuiltinDrawer(key, source)` (`frame/hooks.ts`; `BuiltinDrawerFactory`, `BuiltinDrawerSources`) gives the
core frame a built-in drawer's half by its key: a `HookSource` of `(context, options) => RenderFeature`, resolved
with the frame's other hooks and handed to `CoreRenderHost` as `CoreRenderHostParts.drawer` (`frame/parts.ts`). A
key with no entry is today's line (`missingDrawer`: the drawer is named with its task, once); a half whose module
throws is routed as one with none and the throw is said once. D14 and D17a each add an entry and touch no shared
line.

### 2. The kept pyramid is the pyramid kind's

The frame before's depth pyramid, which an early cull tests, was the clusters' own buffer. It is now
`pyramid::BEFORE` (`"pyramid.before"`), made by the pass `pyramid::BEFORE_PASS` (`"pyramidBefore"`), which the
pyramid kind declares at the head of the frame (`Pyramid::KEPT_BEFORE`: before the frame's first module, so before
any reader wherever its kind sits in the table), and filled by `pyramid::KEEP_PASS` (`"pyramidKeep"`), a copy
straight after the pyramid's own pass. It is present in a frame some reader asks for a pyramid in, and in the frame
after (unfilled); otherwise there is no resource and no pass.

- **Who asks** is `pyramid::views(frame, out)`: the one list the kind and its readers lay the frame out by
  (`pyramid::lay_out`). A reader is a rule of that function, read from the frame's rows: the clusters' views
  (`clusters::plan::cluster_views`, kept as the clusters' rule), then the views the GPU culls
  (`frame_flags::GPU_CULLING` and a view pass or geometry pass without `pass_flags::SEEN_ONLY`: F25's reader, which
  the host does not flag before F25). A new reader adds its rule there.
- **What a reader does**: asks `GraphState::created(pyramid::BEFORE)` before it binds it, lays the frame out with
  `lay_out` to know where a view's texels are and whether they are the frame before's, and takes a pyramid whose
  coarsest texel is 0 as never written.
- A view two readers ask for has one place.

### 3. A caster feed for any kind

`casters::sources::CasterSource` is a source of casters no drawable row holds (a crowd's agents, a terrain's
patches): `reserve(capacities)` (the boxes it pushes on any one list of the feed in a frame at most), `feed(tick,
scene, settings, feed)` (called once a frame between the motion feed's begin and its end, so before the shadow plan
reads it), `boxes()` (this frame's casters' boxes, which the casters' box takes with the drawables'). The engine's
sources are a static table, `casters::sources::BuiltIn`, a line a source; the crowds are its first, unchanged in
what they tell. The stage and the frame are generic over a second table (`casters::run_with`, `frame::plan_with`,
`frame::frame_begin_with`; `casters::sources_reserve`), which the engine passes empty. The planner's
`ShadowPlanner::reserve(capacities, sources)` takes the sources' sum beside the caster rows'. A source that tells
more than it reserved loses the cache for that frame, never a caster.

### 4. Array textures

- **The texture table** (`gpu/textures.rs`) keeps a layer count: `texture_alloc(device, [width, height, layers],
  format, mips)` with 1 to `gpu::MAX_LAYERS` (2 048) layers, and no more than the device's `max_array_layers`. One
  layer is a plain texture, as before. A write names its layer: `texture_write_layer(device, handle, mip, layer,
  data)` (`texture_write` is layer 0). A generated chain is made a layer at a time, each from that layer's level
  above. `texture_layers(handle)` answers the count, 0 for a dead handle.
- **Binding.** `material_binding` binds a texture of one layer and no other, so no plain slot is ever given an
  array. `array_binding(device, handle, bits)` gives an array slot its view: an array's own; for a texture of one
  layer a 2D-array view of it, made once (`"frame/material/array"`); the white array (`"frame/material/white-array"`)
  for none and until a texture is whole.
- **A kind states its shape**: `Kind::draw_textures() -> kinds::arrays::DrawTextures` (`DrawTextures::PLAIN`, the
  default; `.with_array(0)` for slot 10, `.with_array(1)` for slot 11). `kinds::arrays::Groups` holds the group 1
  layout of each shape the table's kinds state, made from the family's own entries with the dimension of the stated
  slots changed and nothing else (labels `gbuffer/layout/material-arrays`, `shadows/layout/material-arrays`,
  `localShadows/layout/material-arrays`). The geometry and colour passes, the cascades' casters and the local maps'
  casters all describe a pipeline with the layout of its key's kind and bind a draw with the group of that layout.
- **What is refused.** An array named at a slot whose kind states a plain texture is left out and counted, said by
  name (`own::Short::Shape`, `own::Short::DrawShape`: "a draw's own texture … is a 2D array and its kind states a
  plain texture there"). At an array slot a material row's own texture is not read: an array slot is the draw's.
  The null device refuses what WebGPU does: a write into a layer the texture has not, and a view whose dimension is
  not its binding's (`render-null/tests/refusals/`).
- **The exports.** `texture_alloc(w, h, d, format, mips)`: `d` is the layer count. `texture_write(tex, mip, ptr,
  len, layer)`: the layer is last, so a call of four writes layer 0. The page-side module takes the same two and
  keeps the count (`render-page/src/textures.rs`).
- **The host.** `UploadTap.textureAllocated(…, layers)` and `textureWritten(…, layer)` (`CoreMemory.ts`); the
  `texture` upload carries `layers` and `layer` (below); the worker makes the texture with its layers and writes
  each level into its layer. Nothing in the engine makes an array yet: D14's impostor cards are the first.

### 5. Lines for the kinds to come

- **Impostors** have a line in the table: `kinds::Impostors` (`kinds/impostors.rs`), key kind `key::IMPOSTORS`,
  after `HairPrepass` in `BuiltIn`. It is a kind of draws alone (no pass, no pass name, no range of pipeline keys)
  and states nothing yet: D14 fills its hooks, its `draw_textures` and its streams in its own file.
- **No pass id was added.** A kind that needs one adds it in its own task, as `passes/mod.rs` already lets it.
- **`pass_flags::CLUSTERS` on a shadow row** (what follows is a cascade's row; a local map's row takes no flag, and
  whether it is the clusters' is `clusters::shadow`'s word: section 22, task K49) (the contract; D8b4 builds the
  plan's half, and until then every shadow
  row's `flags` is 0). It is allowed on a cascade's rows (kind 2, still and moving alike) and on no other shadow
  row, and means **the clusters draw their instances into this layer**. The casters stage already reads it: a row
  with the flag lists no caster of a drawable flagged `drawable_flags::CLUSTERED`. The plan sets it from one input,
  whether the clusters can draw this frame, on every cascade row of the frame or on none. A change of that input
  from one plan to the next lets every cascade's cache go (`ShadowPlanner::forget_layers`'s effect, for all): each
  layer is drawn whole that frame. The input is not a part of a row's `key`.
- **The clusters' shadow counters** are not named. `Diagnostics.reserved_kinds` (four `u32`, offset 248) is theirs
  to take by index: D8b4 writes word 0 (cluster instances drawn into cascades this frame) and word 1 (cascade
  layers the clusters drew into), and leaves 2 and 3 at 0. Naming them is a layout revision, which this seam did
  not find reason enough for; the host reads them by index until one is made for another cause. *(Revision 14,
  section 25, named words 2 and 3, which wave 3's fix round had given to what the core holds; revision 15, section
  26, named these two: `cluster_shadow_instances` and `cluster_shadow_layers`.)*

### 6. Worker protocol 12

`WORKER_PROTOCOL` is 12 (`worker/protocol.ts`), and no task of wave 3 moves it again. A page and a worker of
different versions refuse each other as before: the worker answers `failed` at `start`, the page draws on the page.

- **`texture`** carries `layers` (1: a plain texture) and the `layer` its level is of. The page's outbox keeps one
  upload a level a layer.
- **`framed`** carries `hostRefusals`: how many of the page's calls the worker's side has refused since it started,
  a running count. Today it counts the uploads below; W12b adds what the worker's core refuses of the calls it
  builds, and gives it to `Results.hostRefusals`.
- **The uploads named and not built** (`UPLOAD_BUILT` lists every kind, true or false; `UNBUILT_UPLOADS` is the
  text `"not built: W12b"`). The page sends none. A worker sent one refuses it by its name, counts it, says it once
  a kind on the page's console, and draws the frame (`worker/workerUnbuilt.ts`).

| Upload | Carries | For the call | Free |
|---|---|---|---|
| `shader` | `record` | `material_shader_register` | none: for the core's life |
| `plugin` | `record` | `material_plugin_register` | none |
| `shaderFeature` | `name`, `bit` (the bit the page gave it) | `material_feature` | none |
| `hostPass` | `pass` (the page's number), `record`, `handles` (offsets of the record's buffer handles, which hold the page's numbers) | `pass_declare` | `hostPassFree` (`pass`) |
| `clusterRecords` | `model` (the page's number), `bytes` | `cluster_records` | `clusterRecordsFree` (`model`) |
| `clusterPage` | `model`, `page`, `bytes` | `cluster_page` | `clusterPageFree` (`model`, `page`) |
| `occluder` | `what` (`"geometry"` or `"occluder"`), `id`, `bytes` (the record and its arrays, pointers as offsets) | `occlusion_geometry`, `occlusion_occluder` | `occluderFree` (`what`, `id`) |
| `palette` | `joints`, `bytes` (12 `f32` a joint, the header joint first) | the arena at `skin_palette_ptr` | none: the frame's |

W12b builds each by turning its line of `UPLOAD_BUILT` and adding its branch where the worker applies uploads; the
test of that kind's refusal (`WorkerCore.test.ts`, a case a kind) then fails and is replaced by the builder's.

### The vertex contract (written here, built by the vertex seam)

What a kind hands the templates about a vertex, for the scene passes and the casters alike. **Nothing of it is
built**: the hooks below are today's until the vertex seam's task lands, and D14, D8b4 and D17a write their chunks
against this text.

```wgsl
struct KindVertex {
    position: vec3f,     // object space, after the pose or the pull: what `vertex.position` receives
    normal: vec3f,       // object space; read under NORMAL
    tangent: vec4f,      // xyz the tangent, w its handedness; w 0: none. Read under TANGENT
    previous: vec3f,     // object space, the frame before, before the slots
    rest: vec3f,         // before the pose: what a hashed cutout hashes
    world: mat4x4f,      // local to world, origin-relative
    prev_world: mat4x4f, // the frame before's `world`
    tags: vec4u,         // as `Instance.tags`: x the geometry flags, y the crossfade's bits, z the layers, w the LIT_* bits
    lightmap: vec4f,     // as `Instance.lightmap`: the lightmap rectangle
    left_out: bool,      // nothing is drawn of this vertex's instance: the template returns its empty triangle
}
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex
```

- **One function, both families.** It is declared by the chunk of `kind/vertex` in the scene templates
  (`geometry.wgsl`, and `colour.wgsl` through it) and of `kind/caster_vertex` in the casters' (`caster.wgsl`,
  `local_caster.wgsl`), and called once, first in `project`, before any slot.
- **Corrected from the survey: `in` stays a pointer.** The survey wrote `kind_vertex(in: VertexIn)`. Today's kinds
  write the mesh's attributes through the pointer, which the struct has no member for: `(*in).uv` and
  `(*in).colour` (`kinds/clusters_scene.wgsl`, `kinds/crowd_scene.wgsl`, and `uv` in both casters' chunks). So the
  attributes the templates read from `VertexIn` under their defines (`uv`, `colour`, `uv2`, a kind's own inputs
  from `kind/vertex_inputs`) are still written there; the position, the normal, the tangent and what the instance
  record gave are the struct's.
- **Corrected from the survey: the name is taken.** `kind_vertex` exists with another signature
  (`fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f`, which returns the previous local
  position), beside the casters' `kind_caster_vertex(in, world)` and its private `kind_hashed`. The vertex seam
  replaces all three with the one above in every kind's chunks at once; with them go `kind_world()`, the
  composer's `SlotFrame` and `Hooks::around_vertex_code`, the define `KIND_WORLD` (`render-shader/src/kind.rs`,
  `frame.rs`), and each kind's `*_slots.wgsl`.
- **What the template does with it.** Under a kind's define it reads the struct wherever it reads
  `instances[in.instance]` today (in a caster: `worlds[in.instance]`), fills the slots' context from it
  (`pos_local`, `normal`, `tangent`, `inst_st` from `lightmap`), and writes every built-in varying from the slots'
  result: the kind's `kind_varyings` keeps only the kind's own varyings. `vertex.prev_world` is made as it is now:
  `prev_world × (previous + (pos_local − position))`, so what a slot adds to the position it adds to the previous
  one too. `left_out` true: `project` returns the template's `left_out()` and runs no slot.
- **An ordinary mesh's module is byte for byte the same.** Every line the contract adds to a template is inside
  the kind's conditionals (`KIND_VERTEX`, `KIND_CASTER_VERTEX`); a module composed with no kind has today's text,
  hash and goldens (`render-shader/tests/geometry_outputs.rs` and the pinned draw logs say so). The template does
  not build a `KindVertex` for a plain mesh.
- **Which result wins is one place**, in `project` straight after `slots_vertex` returns (so after `vertex.end`):
  under a kind, the world position, the normal and the previous world position are taken again from the kind's
  vertex (ruling R132: a kind's position, normal and motion win over a material's vertex code, which runs for its
  varyings; a displacement is not applied and that is said once). If the owner rules that a kind's displacement is
  applied (the survey's question C1), that one place is what changes, and no kind's chunk.
- **A kind's own varyings** are members at the end of `VertexOut` from `@location(13)` on (`kind/varyings`; 8 is
  the crossfade's, 9 and 10 the second UV set's and the tangent's, 11 and 12 a shader's own). The casters'
  templates have no varyings hook today: a kind that needs one of its own in a caster asks the vertex seam for it.
- **A caster may leave out** `previous`, `prev_world` and `tangent` (zero; `tangent.w` 0 reads as none where a
  material's code asks for it). Corrected from the survey: a caster reads of `tags` only `y`, the crossfade, and
  only under FADE (it has no instance record: its instance is a matrix of `worlds` and a float of `fades`), so a
  caster's chunk may leave `x`, `z` and `w` at 0.
- **Open for the vertex seam**: the entry points that split a range by handedness (`vertex_plain`,
  `vertex_mirrored`) test the bound instance's matrix before `project`. Under a kind the matrix is the kind's, so
  the test either moves after `kind_vertex` or a kind's ranges are never split; the seam's task says which.

### The vertex contract as built (the vertex seam)

The text above is built as written, with what follows added or decided. The struct and the function's signature are
the ones above, word for word, in `geometry.wgsl` (and `colour.wgsl` through it), `caster.wgsl` and
`local_caster.wgsl`; `render_shader::kind` says the same for a kind's author. Where an earlier subsection of this
file speaks of `kind_hashed`, `kind_caster_vertex`, a `kind_world` a kind declares, a kind's `*_slots.wgsl`,
`SlotFrame`, or a `kind_varyings` that writes the template's own varyings again, this one is what stands.

- **What a kind's chunk writes.** `kind/vertex` (scene passes) and `kind/caster_vertex` (casters) each declare
  `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex` and whatever it reads. It starts from
  `var kind: KindVertex;` (every member 0, `left_out` false) and writes the members it has; `(*in).uv`,
  `(*in).colour`, `(*in).uv2` and its own inputs through the pointer, under the variant's defines. It writes no
  varying and declares no `kind_world`, `kind_hashed` or statement for the slots. `kind/varyings`, with its
  `kind_varyings(in, instance, &out)`, is for varyings of the kind's own alone: the clusters and the crowds fill
  neither.
- **`kind_bound(in: VertexIn) -> KindVertex`** is the templates' own: the struct of a vertex the bound instance
  places (the mesh's position, normal and tangent; `previous` and `rest` the position; `world`, `prev_world` and
  `tags` and `lightmap` of `instances[in.instance]`; in a caster `worlds[in.instance]`, and `tags.y` the bits of
  `fades[in.instance]` under FADE). A kind that moves a mesh's vertex starts there
  (`var kind = kind_bound(*in); kind.position = ...; return kind;`). It is the only place a template reads the
  bound instance under a kind, so a kind that places its own records (it never calls it) draws nothing of it.
- **What the template does, in order.** `project(vertex, side)`: `var in = vertex; let kind = kind_vertex(&in);`
  then the left-out test (with the handedness, below), then `in.position = kind.position`, `in.normal =
  kind.normal`, and the instance every later line reads: `Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap)` in the
  scene passes, `let world = kind.world;` in a caster. From there the lines are a plain mesh's but for
  `kind.previous` (motion), `kind.rest` (`hashed_position`, scene passes and casters), `kind.tangent` (the slots'
  `vertex.tangent` and the `tangent` varying) and, in a caster, `kind.lightmap` (`inst_st`) and
  `kind.tags.y` (the crossfade).
- **The handedness (decided here).** Under a kind the three entry points call `project(in, SIDE_ALL)`,
  `project(in, SIDE_PLAIN)` and `project(in, SIDE_MIRRORED)` and read no matrix; `project` leaves a vertex out when
  `kind.left_out`, or when the side is not `SIDE_ALL` and `handedness(kind.world) < 0` is not what the side draws.
  So a range is split by the matrix the kind places the vertex with, tested once, after `kind_vertex`. A kind's
  ranges can still be split by the planner as a mesh's are (the clusters bin by `mirrored`; their draws use
  `vertex_all`); what the entry point tests is then the same matrix the planner tested.
- **Which result wins: the one place.** In `project`, straight after `var slots = slots_vertex(...)`:
  `slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;`, `slots.normal = world_normal(kind.world,
  kind.normal);` (NORMAL) and, in the scene passes, `slots.prev_world = (kind.prev_world * vec4f(kind.previous,
  1.0)).xyz;`. Without these lines the slots' result is drawn; nothing else of a template or a chunk changes. What
  the slots did to the UVs, the tangent and the own varyings is kept.
- **`KIND_WORLD` stays, as the composer's.** The text above has the define go with `kind_world()`. A graph's
  vertex code reads the matrix itself (`mycoWorldMatrix`, `shaderGraph/coreWgsl.ts`: `#if defined(KIND_WORLD)`,
  `kind_world()`), and that file is not the seam's. So the composer still defines `KIND_WORLD` (for a module with
  code in a vertex slot whose kind fills `kind/vertex` or `kind/caster_vertex`), and under it **the templates**
  declare `fn kind_world() -> mat4x4f`: a private variable `project` sets from the kind's matrix before the slots.
  A kind declares nothing. Removing the name is one change in `coreWgsl.ts` (the slots' context carrying the
  matrix) and the lines under `KIND_WORLD` here.
- **`KIND_OWN_UV2`** (task K49). A kind whose draws bind no second UV stream (the clusters, whose pages have it)
  writes it in its `kind/vertex` chunk. `VertexIn` then has no `uv2` at location 5 under UV2; the scene template
  declares `kind_uv2`, a private variable that `kind_vertex` writes and the slots' `uv2`, the `uv2` varying and the
  place in the atlas read. A kind that does not write it reads the attribute, and its text is the one it was.
- **`KIND_OWN_TANGENT`.** A kind whose draws bind no tangent stream (it pulls its vertices: the clusters, the
  crowds) writes `#define KIND_OWN_TANGENT` in its `kind/vertex` chunk. `VertexIn` then has no `tangent` at
  location 4 under TANGENT, `kind_bound` does not read one, and the fragment stage tests the varying: where it is
  0 (the kind handed none for that vertex: `tangent.w` 0), the normal map is read in the frame of the screen's
  derivatives, as with no TANGENT at all; elsewhere in the mesh's own frame. So one bin may hold meshes with and
  without tangents. Code in the surface slots sees the tangent as handed (a graph's `mycoMeshNormal` gives the
  vertex normal for a zero tangent).
- **A caster's tangent.** The casters declare the tangent input and `vertex.tangent` only under
  `SLOTS`, `ATTRIBUTES` and `TANGENT`, which the shadow passes state from the record's mesh streams. Under a kind
  the slots' `vertex.tangent` is `kind.tangent` always (0 where the chunk leaves it), so a pulling kind's caster
  hands its own with no stream bound. A caster has no tangent varying.
- **What the two kinds hand today.** Clusters: the pulled position, normal and stored tangent (`STREAM_TANGENT`:
  octahedral, the bitangent's sign in `TANGENT_SIGN_BIT`; 0 for a block without), `previous` and `rest` the
  position, their own instance's `world` and `previous` matrices, `tags` = the bin's geometry flags, 0, the
  instance's layers and its LIT_* bits (its flags from `INSTANCE_LIT_SHIFT` on), and `lightmap` = the instance
  record's `scale_offset` (`INSTANCE_SCALE_OFFSET`, which the plan writes
  0, "none", until CM4's K12 writes a baked instance's rectangle there). Crowds: the posed position and normal,
  `previous` the pose of the frame before, `rest` the vertex before its pose (a card: its corner), `world` and
  `prev_world` the agent's turn and place now and before, `tags` = the bin's geometry flags, 0, every layer, and
  that it takes shadows (a crowd has no lightmap), and the tangent of the skinned tiers alone: the model's, from the bake (`BAKE_PART_TANGENT`, a part
  record's word 7: where in a vertex's words the four tangent words are, 0 for none; `frame/crowdBake.ts` writes
  them from `ModelMesh.tangents`), turned by the joints as the normal is. A vertex animation's texel is a position
  and a normal (`.crowdvat`), so that tier and the cards hand 0.
- **Not built: K20** (an object-space normal map on a posed crowd). Its frame is the agent's, not the limb's: the
  contract has no member for the pose's turn of a vertex. It needs `world` to be per vertex (agent times the
  blended joints' linear part, with `position` the rest position), which contradicts "`position`: after the pose",
  or a tenth member (the pose's linear part, 3 by 3) that `object_frame` multiplies in. A tangent stream does not
  give it.

## 19. Instances culled on the GPU against the frame before's depth (task F25; no revision)

Milestone CM3's task F25 ([the briefs](../../plans/2026-12-core-frame-cm3-wave3-briefs.md), "F25"). The code is
`render-core/src/instance_cull/` (the records, the twin, the kernel, a frame's plan) and
`passes/kinds/instance_cull.rs` (the kind); the kernel is `native/render/shaders/kinds/instance_cull.wgsl`. No
table, column or flag was added: `frame_flags::GPU_CULLING`, `batch_flags::GPU_CULLED`, `pass_flags::SEEN_ONLY` and
`drawable_flags::OCCLUDABLE` were there, and `ABI_VERSION` did not move.

### Who decides for which rows

| Rows | Who hides them | Drawn by |
|---|---|---|
| A batch flagged `GPU_CULLED` (opaque, instanced: the host sets it), in a geometry pass without `SEEN_ONLY`, in a frame with `GPU_CULLING` | **The CPU's occlusion, then the GPU's pyramid test** (ruling R147, task F25c). The batch stage lists no row the CPU's occlusion hides (`hidden` not 0: `batch/lists.rs`), in this view as in every other; the kernel tests what is left. | The cull's kind: indirect, from the records kept |
| Every other row: a batch without the flag (a blended material, a batch of one), any row of a `SEEN_ONLY` view, any row in a frame without `GPU_CULLING` | **The CPU's occlusion** (task O1), as before | The mesh kinds, direct |
| Casters | Neither (ruling R135: the shadow passes are not culled here) | As before |

**Why both, and the CPU's first** (as Unreal's primitive occlusion precedes its instance culling). The two answers
are of different frames and of different things. The CPU's is of this frame: every instance, moving or still,
against this frame's occluders. The GPU's is of the frame before's depth, and it tests no instance that moved
(`ITEM_STILL`) and nothing in a frame with no pyramid of the view (its first frame, the frame after a resize, a
device made again). With the GPU's test alone (task F25, as built until F25c) a view the GPU culled drew every moving
instance behind a wall, and everything behind it in the view's first frame, which every other view left out. Now no
view lists what the CPU hides, and the GPU's test takes out more: what the CPU's coarser buffer and its budget of
occluders kept.

**The rule is the geometry passes'** (`pass_kind::GEOMETRY`: the core's frame). A view pass (the hybrid frame's,
drawn by the host) without `SEEN_ONLY` still lists the unseen rows of a `GPU_CULLED` batch, as revision 2 has it:
the host's own GPU cull tests every instance, against the planes too, and the hybrid frame's lists are the bits they
were (`tests/batch_hybrid_frame.rs`). The ABI's notes on `GPU_CULLED` and `SEEN_ONLY` say both; no byte of the
layout moved.

The frustum is the CPU's for every row: the kernel tests no plane (the planes were already tested when the range was
listed, and `vis_mask` is read when the records are packed). A row is never drawn twice: the cull's kind is asked
before the mesh kinds (`range_draws`) and a range it claims is not theirs; a range it does not claim is theirs whole
(`tests/instance_cull_frame.rs`: each row once). `batch_flags::INDIRECT` is not read: the host never sets it, and
every range the kind claims is drawn indirect.

**Which views.** The host clears `SEEN_ONLY` and asks for the stage (`frame/viewRows.ts`, `CoreHost.requestStages`;
core frames only, never a hybrid frame) for a camera that asks for occlusion culling (`occlusionCulling`, perspective,
a scene camera) on a tier that keeps an occlusion buffer. A capture tool's view, a view with `occlusionCulling` off, an
orthographic camera and every view of a tier whose occlusion buffer is off keep `SEEN_ONLY`: every instance the CPU
left is drawn, direct. On a geometry pass that is all the flag says now: whose the `GPU_CULLED` ranges are to draw.

**Which instances are tested** (`ITEM_STILL`): one that is where it was the frame before (`world == previous`), whose
drawable may be hidden (`OCCLUDABLE`: a renderer whose occlusion is "none" is always drawn) and has a box. The others
are kept untested: a moving instance could be behind the depth it drew itself.

### No pyramid, no cull

A view's block carries `VIEW_TESTS` only when all of these hold; otherwise every instance of the view is kept:

- the kept pyramid (`pyramid::BEFORE`, §18.2) is there, and the frame before was a frame of the cull that laid the
  pyramid's views out exactly as this frame does (the kind remembers the places): not a view's first frame, not the
  frame after a resize or after a view came or went;
- the view (its key) was drawn the frame before with the same near, far and projection kind;
- the device is the one the frame before drew on (a device made again: nothing is tested in its first frame);
- the pyramid was written (the kernel takes a coarsest texel of 0 as never written).

A frame whose kernel cannot run (its pipelines not made yet, no kept pyramid) writes every record as kept and every
draw's whole count (`keep_all`): every instance is drawn, by the same indirect draws.

### The test, and what bounds a frame-late hole

The twin is `instance_cull/twin.rs` `hidden`, the kernel line for line: the instance's world box (this frame's,
origin-relative) is grown on every axis by how far the view's eye moved since the frame before (`VIEW_GROW`),
carried to the frame before's space (`VIEW_SHIFT`), and projected with the matrix the pyramid was drawn with
(`VIEW_CLIP`). A box that crosses the camera's plane or the old picture's edge is kept. Otherwise the pyramid is
read at the level whose texels are at least as wide as the box's longer side, over the texels the box covers, and
the instance is left out when its nearest corner is farther than the farthest depth read by 0.2 % and 5 cm.

The depth is a frame old and there is no second, late pass (ruling R139). So an instance can be left out for one
frame after it came into view. What bounds that:

- **The camera turned or zoomed**: exact. The test is made in the frame before's picture; what was not in it is
  drawn.
- **The camera moved by δ**: the grown box covers it when the edge that uncovers the instance is at least half as
  far away as the instance. A sight line past an edge at distance `D_e` shifts, at the instance's distance `D_i`, by
  `|δ| × (D_i / D_e − 1)`, which is at most `|δ|` (the growth) when `D_i ≤ 2 × D_e`.
- **A camera cut** (a jump): the grown box crosses the camera's plane or the picture's edge and is drawn.
- **The instance moved**: it is not tested.

What does not bound it, and so can leave a hole for one frame (the next frame's depth has the change):

- an occluder that moved, was hidden, destroyed, faded or changed level since the frame before: the depth still
  holds it;
- an edge nearer than half the instance's distance while the camera moves sideways: the sight line shifts by more
  than the box grew (a doorframe at arm's length, a crowd far behind it);
- a pyramid two frames old: the pyramid's kernel skipped a frame after it had run (the kind checks that the frame
  before laid the pyramid out, not that its kernel wrote it).

### Buffers and records

All in words of 4 bytes; `instance_cull/layout.rs` names each and `tests/instance_cull_wgsl.rs` holds the WGSL's
constants and structs to them.

| Buffer | What | Stride |
|---|---|---|
| `instanceCull.views` | a block a view: the pyramid's clip matrix, the shift, the growth, the flags, the view's place in the pyramid, near and the unprojection, its items and draws, its counter slot | 36 words, 256 B apart |
| `instanceCull.items` | an instance of a region: its box, its region (bit 31: tested), its record | 8 words |
| `instanceCull.records` | the instance records given (`render_shader::geometry::write_instance`: world, previous, flags, crossfade, layers, LIT_* bits, lightmap rectangle) | 40 words (160 B) |
| `instanceCull.regions` | a range of a view with one value of the geometry flags: its first record, its instances, the count kept | 4 words |
| `instanceCull.culled` | the records kept, compacted region by region | 40 words |
| `instanceCull.args` | a draw: the five indirect arguments, then its region and its triangles an instance | 8 words (32 B) |
| `instanceCull.counters` | a view's slot: tested, culled, triangles, kept; read back two frames in flight | 4 words |

A **region** starts at a multiple of 16 records (`REGION_ALIGN`): 16 × 160 B is 2560 B, a multiple of 256, so a
region can be bound at its first record. A range whose instances are of both handednesses is one region drawn
twice (the mesh kinds' mirrored split, by the shader's own test); a multi-material batch whose submeshes differ in
the geometry flags packs one region for each value. The compacted record is the record given, whole: the crossfade,
the lightmap rectangle and the flags travel with the instance.

The kernel is one compute pass of two steps a view (R112): `cull` (a thread an item) and `spread` (a thread a
draw, which copies its region's count into the draw's arguments), 64 threads a group.

**No room.** The plan's room is made once from the capacities; the device's buffers are sized by the frame's counts,
each rounded up to a power of two (the records' to 16 at least), so a buffer is made anew only when its count crosses
one. A range that does not fit whole (items, records,
regions or draws), a 17th culled view and a view that comes back in the same frame are left to the mesh kinds,
drawn whole and direct, and counted (`left_whole`): never cut short.

### What the scene passes bind (tasks F25b and F25c: the host's switch is on)

The device draws an indirect draw's instances from 0 (WebGPU's `indirect-first-instance` is optional and the core
does not ask for it, `render-device/src/lib.rs`). A culled draw's records are its region of `instanceCull.culled`,
which starts at `first` records. So the scene passes bind, for each record whose call is indirect and whose
instances are `Instances::Buffers`: **group 2's instance entry from `first × 160` bytes to the buffer's end** (a
length of 0; ruling R148, `passes/scene.rs`, `region_of`; the geometry pass and the colour pass both draw through
`scene::ready`). The draw reads as many records as its indirect arguments say, which the kernel writes and are at
most the region's: the binding's length adds nothing the draw reads, and left out of the group's key it lets a
region be found again by **where it starts** alone. `GPU_CULL` in `frame/viewRows.ts` is `true`. Nothing else
differs: the draw's pipeline, material and maps are the mesh kinds' own, a direct draw and an indirect draw of the
packed records bind what they bound, and a frame with no cull has the draw log it had.

**A group a place a region starts at, kept while the buffer lives; not a dynamic offset.**

| | A group a place (built) | A dynamic offset on the entry |
|---|---|---|
| Layouts and pipelines | none changes: the kinds' group 2 layouts and every pinned draw log are what they were | the instance entry is the family's own, the first entry of every kind's group 2: it becomes dynamic in every scene pipeline's layout, and every draw log is pinned again |
| A draw's commands | group 2 set once a region (the two draws of a mirrored range share it) | group 2 set with an offset for every draw whose offset differs; a direct draw sets 0 |
| Device objects | one group for each multiple of 16 records a region has started at in the buffer's life: `records / 16` at most | one group a buffer |
| When regions move (the camera turns, an instance enters the view) | one `bind_group_create` for each region that starts where none started before in the buffer's life; none for a region that grew, shrank or came back | nothing made |
| The binding's length | to the buffer's end for every region | one for every offset |

**The groups are kept** (`GpuContext::bind_group_kept`, `gpu/mod.rs`): the cache's collection does not drop one for
not being asked for, since a camera that turns comes back to the places it left. A kept group goes when the pool
destroys its buffer (the records' count crossed a power of two and the smaller buffer waited out its frames), with
its device, and as the cache's oldest when the cache is full. **The cache has their share**: `gpu::reserve` adds one
slot for each place a region can start at in a frame's most records (`instance_cull::plan::starts_most`:
`(instances + min(ranges, 4096) × 15) / 16`), so no frame grows the cache. A slot is about 1.1 KB (32 entries of
32 bytes, and its other columns), which is 69 bytes a record of `Capacities.instances` (every list's room, the
shadow lists' too) and of the regions' padding: 0.5 MB for 4,096 instances and 256 ranges, 3.2 MB for 16,384 and
2,048, 8.7 MB for 65,536 and 4,096 or more ranges; held whether the frames cull on the GPU or not, beside the plan's
own 160 bytes a record. A table of its own for these groups (a buffer, an offset and a group: 24 bytes a place)
would cost a fortieth; it is not built.

**Measured** on the null device (`tests/instance_cull_turn.rs`): 600 culled batches of 1 to 37 instances on a ring,
a camera that sees 120° of it turning a degree a frame for 90 frames, 233 to 241 culled ranges a frame, the
regions' starts other than the frame before's in 88 of 89 frames.

| | Groups asked of the device in the 90 frames | Worst frame | Frames with none |
|---|---|---|---|
| As built by F25b (the region's length in the key, 128 slots and one a material) | 18,621 | 241 | 0 |
| To the buffer's end, the cache as it was | 8,790 | 194 | 2 |
| To the buffer's end and the cache's share, groups dropped after `KEEP_FRAMES` unasked | 709 | 107 | 45 |
| As built: kept while the buffer lives | 131 | 107 | 84 |

Every one of the 131 is for a place no region had started at (107 of them in the turn's first frame, when the
regions first moved off the places of a camera that stood); the test holds that for each frame, and that the
frames allocate nothing. "None, ever" would take the dynamic offset of the table above, or making a buffer's groups
ahead (`records / 16` device calls when the buffer is made, most of them for places no region ever starts at).

**Every other kind's indirect draws** follow the same rule and bind what they bound: the clusters' and the crowds'
records name the first record of a buffer of one record (`first` 0), which is that buffer whole. A region whose
first byte is not a multiple of 256 or lies past its buffer's end is refused by the device as any group is: the draw
is left out, counted, and said by the group's label.

### Counters

- The kernel counts, a view's slot, the instances tested, culled and kept, and the triangles of what it kept.
  `instance_cull::counted(core)` is the last count read back (two frames in flight); its `culled` is
  **`Diagnostics.gpu_culled_instances`** (`results::diagnostics`, task F25b): every culled view's slot summed.
- A frame the kernel is not declared in (the frame does not ask for the cull, no range was claimed, no kept
  pyramid) counts nothing: the last count is dropped (`gpu_culled_instances` reads 0, and the draws of the next
  culled frame state their triangles before the cull, which is what that frame draws: no pyramid, no cull), and a
  count still on its way then is not taken when the kernel is back.
- An indirect draw states its triangles to its pass (`Drawn::indirect`): the view's last count read back, on the
  view's first draw; before any count is read back, each draw's triangles before the cull.
- **`Diagnostics.indirect_draws`** is `Drawn.indirect_calls` of the last frame, kept by the frame's results
  (`Results::drew`): every pass's indirect draws, whichever kind made them (the cull's, the clusters', the crowds');
  0 for a frame whose passes the core did not draw.
- The host reads both in `Results.diagnostics()` (`gpuCulledInstances`, `indirectDraws`). `Graphics.frameStats`
  has no key for either (its counters are draw calls, triangles and the clusters' three): what it shows of the cull
  is `triangles`, lower by what the kernel left out once a count is read back, and `drawCalls`, unchanged.
- `kept_all` and `left_whole` are the kind's own (frames the kernel did not run in, ranges with no room).

### What the switch changed in a frame (F25b and F25c, seen in the host's tests on the null device)

- **A view that occludes has fewer draws for what the CPU hides**, as it had before the switch and as every view
  the GPU does not cull has (ruling R147; `frame/coreOcclusion.test.ts`: two draws fewer for three spheres behind a
  wall, in the geometry and the colour pass). An opaque mesh the CPU's occlusion hides is in no list: its range is
  no draw, the frame's instance count does not hold it, and the scripts read it occluded (`LODGroup.visibility`).
  What the CPU left of the view's opaque meshes is drawn indirect, a draw a range, and the kernel leaves out more.
  (Between F25b and F25c the hidden mesh was listed for the GPU's test and the view had as many draws as one that
  does not occlude.) A blended batch is the CPU's alone, as before.
- **The null device shows no cull.** It logs an indirect draw with no count and runs no kernel, so the counters it
  reads back are 0: `triangles` of a culled view's meshes reads 0 there once the first answer is in, and
  `gpu_culled_instances` 0. A host test that counts a mesh's direct draws gives its camera `occlusionCulling: false`;
  the cull itself is tested in `render-core` (`tests/instance_cull_*.rs`).
- **The first frames are the frames without the cull** (ruling R149). The cull's two kernels and the pyramid's
  twelve are keys that draw nothing (`Pipelines::defer`, `pipeline/manager.rs`): each is started only when no other
  pipeline waits to be started, so the picture's pipelines are made in the frames they are made in without the cull,
  and on the null device a World of one camera and one mesh draws its colour pass from frame 3 with the cull or
  without (`frame/frameDrawStats.test.ts`; as F25b built it the kernels were started in the order asked and the
  colour pass drew from frame 10). Until the cull's own two kernels are made every instance the CPU left is drawn
  (`keep_all`), and until the pyramid's are, nothing is tested: the cull begins when its kernels are made.
  **The pyramid's kernels are the picture's when a cluster view reads the pyramid** (the clusters draw nothing of a
  view before its pyramid was built): in such a frame they are started in their turn, and only the cull's two wait
  (`tests/pyramid_kept.rs`).

### The fixture

`tools/render-core-frame/fixtures/occluded3d/`: a wall, 42 thin instances the test must leave out at both stations
and 15 it must draw, laid out in Node by the twin's rule, on a tier with an occlusion buffer. Its README says what
the laptop report must show (the pictures agree; `frame.triangles` lower by 1008 with the cull on).

## 20. The terrain (task D17a part 1; no revision)

Milestone CM3's task D17a ([the briefs](../../plans/2026-12-core-frame-cm3-wave3-briefs.md), "D17a"), part 1: a
terrain's patches lit in the views and cast into the shadow maps. The code is `render-core/src/terrain/` (the
records, the grid, the patch choice, a frame's plan, the caster feed), `passes/kinds/terrain.rs` (the kind, key 9)
and `native/render/shaders/kinds/terrain_{records,scene,caster,varyings,surface}.wgsl`; the host half is
`src/engine/render/core/frame/terrainRows.ts` and `terrainMaps.ts`. No table, column or flag was added and
`ABI_VERSION` did not move. The details (key 10, table 30) are part 2 (section 23). **Layout revision 13** (seam
S0j, section 24) gave the terrain its matrix and its material column: "A terrain's matrix" below, and the paragraph
on the material row, are as of it.

### Who does what

The Terrain plugin keeps the terrain's data and its quadtree and chooses the cameras' patches, once a frame, for
the main view (`quadtree.ts`); it writes through `render/feature/terrain.ts`. The host half makes of that the
terrain's row (28), a material row of the terrain's own, the frame's patch list (29) and five textures. The core
draws: the list in runs of one terrain and one stitch mask (16 index runs over one shared grid of 1,221 vertices,
`terrain/grid.rs`, a port of the plugin's `patchIndices.ts`), and for each shadow map patches of its own choosing.

### The five maps: textures, not storage buffers

The brief put the height and splat maps in storage buffers of the kind. They are textures, for four reasons: the
layout's columns hold `TextureId`s; a host buffer has no content version and there are 64 of them; nothing copies
a texture into a buffer, so a sculpt stroke would rewrite megabytes through a second path; and the fragment code
wants the hardware's filter over the splat weights and the normals. A kind has two slots of its own for a draw's
textures, so the other three are the material row's own textures:

| Map | Where | Group 1 binding | Format |
|---|---|---|---|
| Height (and normal) | the material row's `textures`, slot 5 | 12 (sampler 13) | RGBA8, mips |
| Splat 0, splat 1 | the material row's `textures`, slots 6 and 7 | 14, 16 (samplers 15, 17) | RGBA8, mips |
| Layers' albedo | the draw's own slot 10 (`Terrain.albedo`) | 22 (sampler 23) | RGBA8 sRGB array, mips |
| Layers' normal | the draw's own slot 11 (`Terrain.normal`) | 24 (sampler 25) | RGBA8 array, mips |

**The terrain's row names its material row** (`Terrain.material`, a handle: layout revision 13, K35, section 24).
The core reads the row the handle names when it is live and of the handle's generation; a terrain whose column
names no such row is left out and counted (`LeftOut::maps`), as one no material row bound was before. (Until
revision 13 the table had no such column, and the core scanned the material table for the row whose own slots 5 to
7 held the terrain's maps; the scan and what it kept by terrain row are gone.)

**The height map's blue and alpha are the surface's normal** (x and z, `(byte − 128) / 127`, y rebuilt), of the
finest heights, by central differences. The layout's note on `Terrain.height` gives red and green only; blue and
alpha were free. The fragment code reads the normal a pixel, filtered through the mip chain, so a hillside is
shaded the same whatever patch level is drawn (Unreal's landscape keeps its normal in its heightmap the same way).
Babylon's path takes the normal a vertex from heights one step of the patch's own level apart, so the shading
moves when a patch changes level: not the reference (R107). The vertex code reads the height with `textureLoad` at
level 0 (the mips of red and green mean nothing and are not read).

Other places where Babylon's terrain is not the reference, each said at the head of `terrain_surface.wgsl`: the
albedo array is sRGB and decoded before it is filtered and blended (Babylon filters the encoded bytes and decodes
by a power of 2.2); the triplanar projections read the terrain's own space (Babylon's read world space, which
swims when the render origin moves); the triplanar share's `smoothstep` has its edges in order.

### The frame's records

One storage buffer, `terrain.frame` (group 2, binding 8, read by both stages): word 0 is where the patch records
start; a terrain record of 52 words a drawn terrain (its matrix's three axes and its place, twelve words; flags,
size, height range, samples, layer count, triplanar cosine, the material's geometry flags, eight layers of tint and
tiling); then patch records of 6 words (corner x and z in the terrain's own space, span x and z, skirt, the
terrain's record). The camera's patches come
first, sorted by terrain and stitch mask (a counting sort), then each shadow row's. `terrain/layout.rs` and
`terrain_records.wgsl` hold the offsets, compared both ways by `tests/terrain_wgsl.rs`. A draw's instance index is
its patch record, so the draws take their instances as `Instances::Buffers` (a packed caster's are rebased).

`TerrainPatch.span` is one number, the span along x: the span along z is the terrain's own ratio of it.

### A terrain's matrix (layout revision 13, K34)

A terrain follows its node's whole matrix, `Terrain.world`: its place, its turn and its scale, as
`TerrainDrawingPort.setMatrix` hands them (render space, column-major, affine). Until revision 13 the row held an
origin, a terrain was drawn upright and unscaled there, and the host half said a turned or scaled node once: the
warning is gone. `terrain/placing.rs` (`Placing`) is the matrix as the CPU reads it. What follows it:

- **The vertices.** A patch's corner is in the terrain's own space (`TerrainPatch.corner`); the vertex code builds
  the vertex there (the skirt hangs down the terrain's own up axis) and places it with the matrix
  (`terrain_records.wgsl`' `terrain_world`).
- **The normals.** The height map's normal is of the terrain's own space; the fragment code brings it into the
  world through the inverse transpose of the matrix's axes (the cross products of the axes, which are the inverse
  transpose times the determinant, then a unit: a mirrored terrain's determinant is negative and the sign is kept).
  The triplanar projections still read the terrain's own space.
- **The winding.** A matrix that mirrors (a negative determinant) draws the grid's triangles the other way round:
  the kind's raster state says so (`raster::MIRRORED`), in the views and in the shadow maps.
- **The bounds.** A patch's and a terrain's box in the world is the box of the eight corners of its own box
  through the matrix (`Placing::bounds`): what the caster feed tells the shadow plan (R137).
- **The shadows' own choice (R136).** A shadow row's planes are brought into the terrain's space (`Placing::plane`)
  and the patches are chosen there, as for an unscaled terrain. The level is by the row's texel against the grid's
  spacing as the matrix stretches it on the ground (`Shape::spacing`: the wider of the two sides' cells, each times
  the length of its axis), so a terrain scaled up takes a finer level into the same map.
- **A matrix that is no number** (a lane not finite): the terrain is left out and counted (`LeftOut::terrains`),
  and so are its details' rows.

**What a scale that differs by axis does to a patch's error.** The plugin chooses the camera's patches
(`quadtree.ts`): it brings the eye into the terrain's own space and splits a node while its error (metres of
height, of the terrain's own) times the view's pixels a metre over its distance (metres of the terrain's own) is
over the tier's pixels. A scale alike along the three axes scales the error and the distance alike, so the choice
is the one an unscaled terrain of that size would have. A scale that differs by axis does not: the error is a
height, stretched by the up axis' scale, and the distance is mostly along the ground, stretched by the other two.
A patch's error on screen is then the tier's times the up scale over the ground scale along the line of sight, at
most the largest of the three scales over the smallest: a terrain scaled 2 up and 1 along the ground shows up to
twice the tier's pixels of error; one scaled 1 up and 2 along the ground refines twice as far as it need. The
core draws the patches it is given, so this is the plugin's on both paths, and the same picture on both. Making
the choice exact is the plugin's selection measuring its error and its distance in the world (two scales into
`PatchSelection.select`): not this seam's file, and said to the owner.

### Shadows choose their own patches (R136)

The camera's list is the main view's: patches outside its frustum are not in it, and their level follows the eye.
A shadow map drawn from it would change whenever the camera moved, and a kept layer would be wrong (R113). So for
each shadow row (a cascade, a spot map, a point map's face; the moving-only rows aside) and each casting terrain
the plan takes **one level by the row's texel** (a cascade: the first level whose vertex spacing is no wider than
a texel of the map, from its orthographic matrix; a local map: the finest) and **every patch of that level the
row's planes meet** over the patch's full height range (`terrain/select.rs`), drawn with the unstitched index run
and no skirt (one level: no seams). More than 1,024 patches coarsen the level until they fit. The choice is a
function of the row and the terrain, nothing of the camera: `tests/terrain_frame.rs` moves the camera's list under
a kept map and shows it kept, and compares each row's draws with `select::choose` over that row's planes.

What it costs: a caster's level is not the view's, so at a distance the shadow is of finer ground than the ground
it falls on. The bias covers a level's error in practice; the laptop run of `terrain3d` is what shows it.

### What keeps a kept layer true (R137)

`terrain::feed::TerrainFeed` is a `CasterSource` (section 18, piece 3): it tells the shadow plan a terrain's box
when a casting, drawable terrain comes or goes, where it was and is when it moves, and where it is when its row
was written. The host half writes the row only when something of it changed (the heights among it), so a sculpt
stroke redraws the maps over the terrain once and a still terrain never. A map drawn while the terrain's draw was
skipped (its pipeline not made yet, a texture not whole) is drawn again by the pass's own rule until the terrain
was in it once.

### What is left out, and counted

`Plan::left_out`: terrains past 64 rows, with no quadtree (a heightmap that is not 32 · 2ⁿ + 1 samples a side) or
whose matrix is no number; terrains with no height map or whose `material` names no live material row; patches
that name no drawn terrain or a stitch mask past 15; shadow runs
past their room (256 runs, 16,384 patches). Each is said once to the results ring while it lasts.
`Plan::drawn` gives the two numbers of `Diagnostics.terrain_patches` and `terrain_tiles`, which `results.rs` does
not fill yet.

### The host half

`terrainRows.ts` exports two things for `parts.ts`: `terrainDrawer` (`registerBuiltinDrawer("terrain", …)`) and
`terrainRows` (`registerRowWriter`). A built-in drawer's feature runs in the render features' sync alone; the
capacities, the patch count and the list need the frame's steps before and after `frame_begin`, which only a row
writer has. Before `frame_begin` it offers the maps and writes the two rows; after it, the list. A map is written
whole (the core has no write of part of a level). A replaced device gets every map again.

### What a worker must carry (W12b)

Tables 28 and 29 and `FrameSettings.terrain_patch_count`; `texture_write`'s layer for the two arrays; and one rule:
`Terrain.height`, `Terrain.splat` and the material row's `textures` are the same handles on the page, so they must
map to the same handles in the worker, and a row that names a handle is written again when the handle maps.

**Of revision 13** (section 24): the new columns travel as any column does (`Terrain.world`, sixteen floats;
`TerrainPatch.corner`, two), and one of them is a handle: **`Terrain.material` is a material row's handle**, so it
is mapped as `Terrain.height` is, and the terrain's row is written again when the material row's handle maps (the
core reads the row the handle names, and leaves the terrain out while it names none). The two retired `origin`
columns are written 0 and need nothing. The details' part is in section 23.

### The fixture

`tools/render-core-frame/fixtures/terrain3d/` (four tiles of 128 m, 129 samples, two layers, casters on the
relief). Its README says how to run it; what the report must show is in the task's report. Since revision 13 it
has a fifth terrain, `outcrop`, that its node turns about two axes and scales by axis (none of the tiles is turned:
a tile stands at its key × the size); the README's "What a report must show of the matrix" lists what a GPU's
pictures must show of it.

### What the kind adds to every frame, and what it is not

Six bind group layouts a device, whether or not a World has a terrain: the kind states one data buffer that both
stages read, and its draws' two own textures as arrays, so each of the three families (`gbuffer`, `shadows`,
`localShadows`) makes one `*/layout/kind` and one `*/layout/material-arrays` more. The pinned null-device log
(`tests/draw_log_pinned.rs`) moved by those six records and no draw.

A terrain's draws are the kind's own, never a batch of the mesh kinds: the instance cull (task F25b) does not claim
them.

## 21. Skinned and morphed meshes (task D14 part 1; no revision)

A live row of the skin instance table (21) is deformed once a frame by one compute pass into a range of the skin
kind's output buffers, and every pass of its drawables reads its vertices there in place of the mesh's own
(Unreal's GPU skin cache; Babylon's `skinnedMeshes.ts`, `builtinSkinning.ts` and `skinning/skinKernel.ts` are what
it replaces). The code: `render-core/src/skin/` (records, twin, sources, ranges, WGSL), `passes/kinds/skin.rs` (the
kind), `shaders/kinds/skin*.wgsl`. No table, column or `ABI_VERSION` moved. Crowds keep their own skinning (R125).

### What a mesh hands over (`mesh_alloc`'s layout word, `passes/geometry.rs`)

- **The layout word:** bits 0 to 15 the vertex layout, bits 16 to 23 the `mesh_streams` bits, **bits 24 to 31 the
  mesh's morph targets** (1 to 255 with `MORPHS`, 0 without; a word that says otherwise is refused). The top byte is
  new here: `Mesh.morph_targets` is not written by the host's mesh writer, and the stream's length alone does not
  say how many targets it holds. The worker carries the word unchanged.
- **`JOINTS`** (with `JOINTS_8` for eight influences): a vertex's joints as 16-bit values, two a 32-bit word (joint
  `i` in word `i / 2`, the low half for an even `i`), then one `f32` a weight: 24 bytes a vertex for four
  influences, 48 for eight.
- **`MORPHS`:** six `f32` a vertex a target (a position delta, a normal delta; zeros for a delta the target has
  not), target after target.
- The streams follow the vertex-buffer streams in bit order. They get no vertex buffer: a committed mesh with
  either has its interleaved vertices and its `TANGENT`, `JOINTS` and `MORPHS` streams copied, as words, into the
  **sources** buffer (`skin/kernel/sources`, storage; `skin/sources.rs`): one buffer for every mesh, because the
  kernel is one dispatch. It grows by a power of two (65 536 words at least, 128 MiB at most) with a copy on the
  device, in a memory scope (Q34); the buffer before lives two more frames. No memory: named once under
  `skinSources`, and the meshes draw their rest pose until committed again.

The host's writer is `frame/meshBytes.ts` (`meshLayoutWord`, `fillMesh` with a mesh's `skin` and `morphTargets`).

### The kernel's pass (`skinFrame`, before the shadow maps)

One dispatch a frame, 64 vertices a workgroup (`skin::SPEC`). Group 0:

| Binding | Buffer | What |
|---|---|---|
| 0 | sources (given) | every skinned mesh's words |
| 1 | `skin.palette` | the palette arena as it is at `plan`: 12 `f32` a joint (a 3 × 4 matrix, three rows of four), joint 0 the header |
| 2 | `skin.weights` | the morph weight list (table 22), `FrameInputs.morph_weight_count` rows; not uploaded when there are none |
| 3 | `skin.runs` | 16 words a skin instance (below) |
| 4 | `skin.work` | 2 words a workgroup: the run's index, its first vertex in the run |
| 5 | now (given) | 48 bytes a vertex: position, normal, tangent (`vec4` each; the tangent's `w` is the handedness, kept) |
| 6 | previous (given) | 16 bytes a vertex: the position of the frame before |

**A run** (`skin/layout.rs`, words): 0 vertices; 1 the mesh's first word in the sources; 2 its vertex stride in
words; 3 the normal's word in a vertex; 4, 5, 7 the first word of its tangents, joints and morphs (`NONE`, all
ones, for a stream it has not); 6 influences (0, 4 or 8); 8 targets read; 9 the palette's first joint (0: none); 10
its joints; 11 its first morph weight; 12 its first output vertex; 13 flags (`RUN_SEED` = 1); 14, 15 zero.

**The kernel** (`skin/twin.rs` is its CPU twin, line for line): the morph deltas times their weights are added to
the rest position and normal; then the joints' matrices are blended by their weights and the blend divided by the
weights' sum (a run with no palette, and a joint past its palette's count, blend the identity; a sum of 1e-6 or
less keeps the vertex where the morphs left it: zero weights keep the rest pose); the normal and the tangent's
direction are turned by the blend and
normalised (a length under 1e-20 keeps the vector), the tangent's `w` passes through, and a mesh with no tangents
writes zeros. Before it writes `now`, a run that is not seeded copies `now`'s position to `previous`; a seeded run
writes the new position to both.

**The vectors** (`render-core/tests/skin_vectors.txt`, made by `frame/skinVectors.test.ts` from the old kernel's CPU
path, `JsSkinRuns`, and held bit for bit by it): four and eight influences, weights that do not sum to 1, a vertex
of zero weights, a mirrored tangent, a mesh with no tangents, morphs with and without normal deltas, morphs alone.
`tests/skin_twin.rs` holds the twin to them within 4e-6 (the old path sums in doubles). Nothing in this repository
executes the WGSL: `tests/skin_wgsl.rs` ties its constants and bindings to the layout, and
`render-shader/tests/kinds_skin.rs` has naga validate the kernel and the chunks in the four templates.

### The outputs, and who is drawn from them

The kind's own pooled buffers (`skin/kernel/…`), all made in one memory scope:

| Buffer | Bytes | Read by |
|---|---|---|
| `now` | 48 a vertex | the draws (group 2, binding 8) and the kernel |
| `previous` | 16 a vertex | the draws (binding 9) and the kernel |
| `firsts`, `firstsSecond` | 4 an instance of capacity each | a caster's draw (binding 10): the table of its pass's base |

(Until seam S0j, the review's K41, there was one `firsts` by entry of the casters stage's instance streams, and
`worlds` and `fades`, 64 and 4 bytes an entry: copies of the stage's `inst_world` and `inst_fade`. They are gone: 72
bytes an instance of capacity became 8. The brief counted 68 saved, with one table; the tables are two because the
cascades' pass and the local maps' pass each count from a base of their own, so 64 are saved.)

- **A range** is a skin instance's mesh's vertex count, first fit, from a first vertex it keeps while the row lives.
  Vertex 0 is nobody's: a first vertex of 0 means none, and the chunk keeps the mesh's own vertex (the rest pose).
  Every live row has a range and is deformed every frame, seen or not.
- **A view's draw** is the mesh kinds' record, but each instance's packed record carries its first output vertex
  above the geometry flags: `tags.x = flags | first << 8` (`FIRST_SHIFT`; so at most 2²⁴ output vertices). The
  chunk (`kinds/skin_scene.wgsl`) reads vertex `first + vertex_index` of `now` and `previous`.
- **A caster's draw** is the mesh kinds' record, the shadow pass's own instances included (`Instances::Packed`). A
  shadow pass uploads the casters stage's matrices and fades from a base (the lowest entry its rows draw) and
  counts a packed record's first instance from it; **`CasterPlan.instance_base` tells a kind that base** (K41), and
  the skin kind keeps a table of first vertices by the entry less the base, which is the draw's instance: the
  chunk (`kinds/skin_caster.wgsl`) reads `skin_firsts[instance]`. One table a base met in a frame, two at most
  (the cascades' and the local maps'); a range of a third base is not claimed, and the mesh kinds cast it in its
  rest pose.
- **The mesh's own streams stay bound** in both: the contract's `rest` is the mesh's position, which a hashed
  cutout hashes (K30).
- Once the outputs exist, every range of a mesh with `JOINTS` or `MORPHS` is the skin kind's, deformed or not, so a
  mesh does not change pipelines at its first deformed frame; before, and when they were refused, the mesh kinds
  draw it (the rest pose).
- **A batch of such a mesh is never `GPU_CULLED`** (`frame/worldRows.ts` `culledFlags`): section 19's kind draws
  what it culls from the mesh's own buffers.

### Previous is current (R138)

A run is seeded until the kernel has written its range once: the frame a skin first appears, a range given to
another skin, and after a device is made again (every range is given again, every run seeded).

### Growth and refusal (Q34)

The outputs are asked for when the live rows' vertices do not fit: a power of two of vertices (4 096 at least; at
most 128 MiB of `now`, about 2.79 million vertices), in one scope whose answer is taken once a frame. Rows with no
range draw their rest pose until the device says `Made`; then the old `now` and `previous` are copied across after
the frame's kernel, and each range keeps its place. `NoMemory` (or a refused call): the new buffers are released,
`skin` is named once on the error ring with the vertices asked, and they are not asked for again until the
vertices needed are another number and `KEEP_FRAMES` frames have passed. A steady frame allocates nothing.

### The host (`frame/skinDrawer.ts`), and what the worker needs

A skinned drawable is a held batch of its model mesh, a row of table 21 (`flags` `LIVE`, `mesh`, `palette` (its
first joint in the arena), `joints`, `morph_first`, `morph_count`) and a drawable row that names it
(`skin_mesh_instance`, `skin_palette`). The morph weight list (table 22) is written whole every frame from row 0,
with `FrameInputs.morph_weight_count`. A palette is a run of the arena (`Palettes.allocate`, `writePalette`), laid
out at its first write. **The worker's core needs:** the arena's bytes of the joints written this frame (protocol
12's `palette` upload: `joints`, `bytes` of 12 `f32` a joint from the header joint, into the arena at
`skin_palette_ptr`, before `plan`), tables 21 and 22 with the frame's inputs, and the mesh's layout word and bytes
unchanged.

### Bounds, levels and what is deformed (task D14b; no revision)

**Posed bounds (K40).** A skinned drawable has a mesh row of its own that holds no geometry, only `local_bounds`:
the box `SkinHost.setBounds` gave in the drawable's own space (the rest box until the first one). Its drawable
row's `mesh` names that row; its batches name the level meshes as before. So `world_bounds` is the pose's wherever
the core reads it: the views' frustum test, the casters stage (a caster row's bounds, the cascades' and the local
maps' lists, the motion the shadow planner is fed), the CPU occlusion test and the clusters. A box given again
unchanged writes nothing; another writes the mesh row, and the cull recomputes the bounds of the drawables of a
mesh row written this frame. The drawable has `drawable_flags::SKINNED`: the casters stage counts it a caster
that moves every frame, so no shadow map keeps it from the frame before (part 1 wrote neither that flag nor
`mesh_flags::SKINNED`, and a still skinned caster froze in its maps while its pose moved). Its occlusion role is
`OCCLUDEE` (tested by the posed box, never an occluder), `NONE` where its renderer says none or the host names no
renderer.

**Levels (K42).** `level_batch` and `caster_batch` name one batch a level of the model (`ModelMesh.levels` whose
vertex arrays are level 0's: a level made by the importer shares them and has indices of its own); a level past
the last names the last. `lod_group` is the row of the `LODGroup` its renderer is a member of (`SkinHost.create`'s
third argument; 0 without one, and level 0 is drawn). Table 21's `mesh` stays level 0's. The core picks the level
as for a plain mesh and the kind draws that level's batch from **the skin's one range**: a level's mesh has level
0's vertex count (a batch of a mesh of another count draws its rest pose), so one deform a frame serves every
level. **A change of level seeds nothing**: the previous position is the same vertex's of the frame before,
whichever level drew it, so the motion vectors stay true through the change. Each level's mesh is uploaded as a
mesh of its own with the joints and morphs streams, so the kernel's sources hold a copy a level that nothing reads.

**What is deformed (K39)**, in place of "deformed every frame, seen or not" above. Every live row keeps its range;
the frame's runs and work are those of the instances the frame **draws**:
- in a view: the views are planned before the kinds are set up, and the kind packs a skinned range's records
  itself; an entry the view packs is marked (a skinned batch is never `GPU_CULLED`, so that is what is drawn);
- in a shadow map: the kind's setup walks the pass rows of kind `CASCADE`, `LOCAL_SPOT` and `LOCAL_POINT_FACE`,
  their spans of the casters stage's ranges whose batch's mesh has `JOINTS` or `MORPHS`, and marks each entry's
  instance. A row a shadow pass then leaves out is marked all the same: more is deformed than drawn, never less.

Nothing is allocated for it. 1,000 live instances with 10 drawn dispatch the 10's workgroups. Ranges held and
nothing drawn: one workgroup of a run of no vertex (`RUN_VERTICES` 0, which the kernel leaves at its first test),
so the kernel's pipeline stays asked for and the kind knows it ready.

**Previous is current (R138), in place of the list above.** A run is seeded unless the kernel wrote its range in
the frame before (`FrameInputs.frame` less one, or the same number again): a skin's first frame, a range given to
another skin, a device made again, and **the frame an instance is drawn again after frames it was not**. A range is
its row's *generation's* (the review's K65): a row freed and handed to another skin inside one core frame (a
merged packet, a resync), live before and after with the same mesh, is another skin's and its run is seeded; so is
every run in the first frame of a page made again, whose rows keep their generations. That
instance, and one seen for the first time, is drawn from its range in that same frame when the kernel ran the
frame before and the last frame pass found its mesh's words in the sources (kept for every held range: a lookup,
no dispatch); else it draws its rest pose for the frame.

**The counter (K43).** `Diagnostics.skinned_vertices`: the vertices of the last frame's drawn instances whose
runs had their sources; 0 for a frame the kernel did not run in.

### What is not built

Impostors and fade twins of a skinned drawable (D14's next step), `SkinInstance.output` (a kind cannot write a
table; `Skin::range_of` answers it), and two savings: a range is held for every live instance, drawn or not (the
outputs' memory is the live instances'), and a level's mesh carries the kernel's streams again.

### The fixtures

`tools/render-core-frame/fixtures/skinned3d/` (four and eight influences, two poses of one mesh, a morphed mesh)
and `skinmorph3d/` (one mesh morphed and then skinned, three times: the kernel's order). Each README says what the
laptop's pictures must show.

## 22. The clusters' shadows (tasks D8b4 and K49; rulings R133, R137 and R141; no revision)

A cluster mesh casts into the cascades by its clusters. A cascade's draw row is a view of the clusters' own three
kernels (section 15, "The clusters' records"), orthographic, with **an error of a shadow texel over the tier's LOD
bias**, still and moving casters apart, as Babylon's `clusterShadows.ts` does and as Unreal draws Nanite into its shadow views. The layout
(`ABI_VERSION`) does not move: every word below is the core's own, between its kinds and its kernels.

**And into the local lights' maps** (task K49): a spot's map and each face of a point's are a view each, below. A
plain directional map's row is no cluster view: its list keeps the plain meshes of `CLUSTERED` drawables, drawn by the
mesh kind (`tests/clusters_code.rs` holds both halves).

**The error, by tier.** A shadow view's threshold is `TEXEL_ERROR` (1) over `FrameSettings.lod_bias`
(`shadow::texel_error`): 1.67 texels on Low (0.6), 1.25 on Medium (0.8), 1 on High, 0.67 on Ultra (1.5). A bias of 0
(none written) is 1. A change of it draws again every kept map a cluster is in.

### The local lights' maps (task K49)

Which maps: a map or a face that is drawn this frame, still or moving row, for as many as `LOCAL_VIEWS_MOST` (96)
views a frame in the plan's order; one past them keeps the plain meshes (its list has them: nothing is missing in its
shadow), and is counted with the rows of `0x636c0010`. A face with no caster in it has no row, so no view.

A local view's block is a cascade's with these words:

| Word | Value |
|---|---|
| planes | the map's own frustum: a spot's square pyramid, a face's quarter |
| `VIEW_CLIP`, `VIEW_NEAR` | the map's view-projection (D9s) and near plane |
| `VIEW_PIXEL_SCALE` | the map's texels across over the width it sees a metre away: texels a metre at 1 m |
| `VIEW_FLAGS` | **`VIEW_LOCAL` (8, new)**: the error is divided by `local_distance`, not by the camera's rule |
| **`VIEW_TEXEL` (107, new)** | a texel's metres (a cascade's: its layer's; a local map's at 1 m), against an HLOD proxy's caster texel |
| **`VIEW_CORNER` (108, new)** | the cosine of the angle from the map's axis to its corner (1/√3 for a face) |

`VIEW_WORDS` is 112; the blocks stay 512 bytes apart.

**`local_distance`** is the least, over a cluster's sphere, of the depth times the cosine of the angle from the axis:
a length `e` across the ray at depth `d` and angle `a` covers at most `e / (d · cos a)` metres of the plane 1 m away, so
a cluster drawn at under one texel is off by under one at the map's corner too. It is what Unreal's Nanite divides a
cluster's error by (its nearest depth and its least cosine), with the cosine held at the corner's, past which no map
has a texel. The WGSL and the twin are held to the same bits (`kernel_vectors_clusters.rs`).

**HLOD proxies.** The casters stage's texel rule (a proxy casts where its block's texel is at most the map's) is the
walk's `takes`: `INSTANCE_CASTER_TEXEL` (word 43, 0 for what is no proxy) against `VIEW_TEXEL`. The host flags no
proxy `CLUSTERED` today, so the rule holds for whoever does.

**A mover** is a map's own word (`INSTANCE_LOCAL_MOVING`, 32): the cascades and the local maps keep casters by
different rules, and one drawable may be still for one and a mover for the other.

**A kept map.** What a kept cascade's layer must hear (below) a kept map or face must too, with the same answers
(`Again::Face`): it is let go (`local_shadows`' `forget`) when its kernels did not run, its room was short, a page it
wanted came in, or nothing was heard of it. A camera's movement is none of them: no word of a local view is a camera's.

### Who says what

| Who | Says | Where |
|---|---|---|
| the shadow plan (`render-plan/src/shadows`) | `pass_flags::CLUSTERS` on **every cascade draw row or none**, by its input `ShadowIn.clusters`; a change of the input draws every cascade whole once | `frame.rs` gives it `clusters::can_draw(frame)`: a cluster view's pass row and a cluster model row exist |
| the casters stage (`casters/`) | leaves a `CLUSTERED` drawable out of a flagged row's list (seam S0i), and says of each drawable whether it **casts by its clusters** and whether it is **a mover** (`CastersOut::cluster_caster`: two bits a drawable); a drawable whose answer changed since the frame before is fed to the plan as rewritten, so its layers are drawn again | `casters/clustered.rs` |
| the clusters' plan (`clusters/shadow.rs`) | a **shadow view** a flagged cascade row (32 a frame at most: 4 lights × 4 cascades × a still and a moving row) and a local map's row (96 a frame at most), and a **shadow bin** for what a caster's draw differs by | `Plan::shadows` |
| the early kind (`passes/kinds/clusters_early.rs`) | the frame's records and the shadow kernels before the shadow passes, the casters' records, what a kept layer must hear, the counters | below |

`cluster_shadow_cull.rs` stays the table's line (its pass name, 85, times the shadow walk) and declares nothing: the
shadow culls read the plan, the store and the frame's buffers, which are the early kind's.

### The frame's order

| In frame order | Pass | Does |
|---|---|---|
| before the shadow passes | `clustersStore`, `clustersPoolGrow`, `clustersFrame` | the store's and the frame's uploads, moved here from before the geometry pass (R133: a buffer a shadow pass reads is made before it) |
| | `clustersShadowWalk`, `clustersShadowCut`, `clustersShadowBin` | the three kernels, a dispatch a shadow view inside one pass each (R112) |
| the cascades' passes, the local maps' | `shadows`, `localShadows` | one indirect draw a shadow bin a shadow view, in its row's pass |
| before the geometry pass | `clustersWalk`, `clustersCut`, `clustersBin` | the cameras' views, as before |

### A cascade view's block, and the words added

The block is a camera view's (112 words, 512 bytes apart, in `clusters.shadowViews`), written from the cascade view
row.

| Word | Value for a shadow view |
|---|---|
| planes, `VIEW_PLANE_COUNT` | the row's: the box's six for a row whose layer may be kept (still, or every caster); a moving row's also has the camera's shadowed sides, as many as the block holds (12) |
| `VIEW_CLIP` | the cascade's view-projection |
| `VIEW_PIXEL_SCALE`, `VIEW_PIXEL_ERROR` | the layer's texels a metre (`scale × map_size / 2`, the inverse of the casters stage's `cascade_texel`), and `texel_error`: **a texel over the LOD bias** |
| `VIEW_FLAGS` | `VIEW_ORTHOGRAPHIC` (1) and **`VIEW_SIZE_FIXED` (4, new)**: `VIEW_MIN_SIZE` is a radius in metres (`threshold × near split`, R113a), not a share of the distance, so a caster is left out exactly when the plain casters' `layer_big_enough` leaves it out |
| `VIEW_BIN_SET` | 1: the bin map's second column (the shadow bins) |
| `VIEW_LAYERS` | every layer: who casts is the casters stage's word, in the instance's flags |
| **`VIEW_CASTERS` (word 106, new)** | 0 every caster, 1 the still ones, 2 the movers: the row's `pass_which` |
| `VIEW_INDEX` | 16 + its place among the frame's shadow views |
| `VIEW_FIRST_QUEUE`, `VIEW_FIRST_BIN`, `VIEW_VISIBLE_FIRST` | after the cameras' (next table) |

An instance's flags have **`INSTANCE_MOVING` (16, new)** beside `INSTANCE_CASTS` (2): both are the casters stage's
answer for the drawable, no longer `drawable_flags::CAST_SHADOW`. The walk leaves an instance out of a shadow view
when it does not cast, and of a still or a moving view when it is the other kind. No shadow view tests a pyramid:
binding 8 of its kernels is `clusters.noPyramid`, four words never read.

### The cameras' buffers, shared

A shadow view counts, queues and bins in the buffers the cameras' views do, after the cameras' places, so the
kernels are the same text and **its marks are the frame's marks: a page a shadow view alone wants is asked for**.
These supersede the sizes section 15 gives for the same buffers.

| Buffer | Cameras | Shadow views |
|---|---|---|
| `clusters.counted` | counters of views 0 to 15; sizes from word `COUNTED_SIZES` (2 304) | counters of views 16 to 143 (16 to 47 the cascades', then the local maps'); the marks start at word `COUNTED_MARKS` (2 880) |
| `clusters.cutSizes` | records 0 to 15 | records 16 to 143 |
| `clusters.queues`, `clusters.items` | five queues a view with fixed rooms | five a view after the cameras', the late three empty; **rooms by need** (below) |
| `clusters.bins`, `clusters.args` | 2 × views × bins | after them, `shadow views × shadow bins` |
| `clusters.list` | header: two planes of `LIST_BINS_MOST` words | `LIST_BINS_MOST` is 262 144 (131 072 for the cameras, 128 × 1 024 for the shadow views), `LIST_FLAGS` 262 144, `LIST_HEADER_WORDS` 524 288; a shadow bin's flags word is 0 |

The counters' word 13, free until now, is **`COUNTER_WANTED`**: the clusters a cut drew in place of a finer group
that it wanted and the pool had not (camera views count it too; only the shadow views' is read). The shadow
views' counters are read back on the shadow cut's channel (128 × 16 words from byte 1 024 of
`clusters.counted`).

### Shadow bins

A shadow bin is what a caster's draw differs by, by the rules a mesh's caster is drawn by (`mesh.rs`,
`caster_range`), so a surface casts through its clusters exactly when its mesh would:

- every solid caster (no material, opaque, a cutout with nothing to test) shares a bin by sidedness and winding;
- a material whose caster is tested (a cutout with a texture) or has code of its own (its shader's, a plugin's) has
  its own bin, by winding; a hashed cutout's is drawn with the hashed variant and **hashes at the pulled position**
  (the contract's `rest`, register item K29);
- two-sided casters are one bin whatever the winding; a mirrored one-sided bin is drawn with the other winding;
- a surface whose material casts nothing (`CASTS` clear, transparent, a moving shadow with no code), and every
  surface of an instance that does not cast by its clusters, has none.

1 024 shadow bins a frame at most (a surface past it casts nothing and is counted). A bin's record is the kind's
own draw: the corners, `clusters.worlds` (one identity matrix: the chunk places a vertex by its cluster's
instance), the bin's indirect arguments, and the buffers a camera's bin reads.

### Rooms (R133's fourth need)

A shadow view's two queues are not a fixed share a view. A row (a layer, and still or moving) has what it needed
when its counters were last read back, half as much again, in powers of two between 1 024 and a camera view's room
(262 144 clusters reached, 131 072 drawn); a row never counted starts at 16 384 and 8 192, a local map's at 8 192 and 4 096. All a frame's rooms
together are at most what the 32 cascade views could have had (`ITEMS_MOST`, 12 582 912 items). `clusters.items` and
`clusters.list` are declared for the frame's sum, in powers of two, so a steady frame makes no buffer.

### What a kept layer must hear

A cascade's layer is kept between frames (the shadow plan's cache). The early kind tells the plan to draw a layer
again (`ShadowPlanner::forget_layers`, read by the next plan) when a still or whole row of it:

- had its shadow kernels **not run** (a pipeline not made yet, a device's refusal, no page in the pool): the layer
  holds no cluster;
- **had no room** in a queue while a larger room is to be had (its counters say so a frame or more later; the next
  view of the row has enough);
- **drew before its pages were in (R137)**: its cut counted `COUNTER_WANTED` above 0. If the store has changed
  since the row drew, the layer is drawn again at once; else it waits and is drawn again when the store next
  changes (a page came in). A draw that wanted nothing absent ends it: the layer is kept from then. A pool that never
  lets the page in changes nothing in the store and costs no redraw. The store has one version, not one a model:
  while a layer waits, a page of any model coming in or leaving draws it again (one more draw of that layer's
  still row; it then waits again or is kept);
- **drew and nothing is heard of it (the review's K64)**. A kept layer is as true as its last heard draw. The
  views' counters are read back with two answers on their way at most, so a device that answers `n` frames late is
  asked in two frames of `n`; a request can also find the device's readback ring full, an answer can be dropped
  (not taken within the 8 frames a device keeps one) or not fit. Every frame's shadow views end heard or not
  heard: at the frame itself when its counters were not asked, when a misfit answer arrives, and otherwise 8
  frames later. A still or whole row not heard has its layer drawn again, so that a draw of it is asked and
  heard. **What ends the chain on a device that never answers:** after 8 draws of a layer in a row with none
  heard (`shadow::UNHEARD_MOST`) the layer is drawn again for the silence no more. Each further unheard draw is
  held to have wanted a page: drawn again at once if the store changed since it drew, else it waits for the
  store as R137's does, so the layer costs one draw for each change of the store (and the cache's own refresh).
  Its rows keep the rooms they had, since nothing says what they need. An answer starts the count again; it does
  not end the wait of a draw nobody heard, which only the store's next change ends.

A moving row is drawn every frame it has movers, and nothing kept counts on it.

The null device's readback latency is its caller's to set (`NullDevice::set_readback_latency`: a number of polls,
or never), and `tests/clusters_shadows.rs` holds these rules at 2, 3, 6, 12 polls and never.

### Counters (R141)

`Diagnostics.reserved_kinds`, read by index: **word 0** the cluster instances drawn into cascades, every shadow
view summed (an instance once a view that takes it), as the views' counters last read back; **word 1** the cascade
layers the clusters drew into in the last frame. Both 0 for a frame with no shadow view and for one whose shadow
kernels did not run. What the shadow views' queues had no room for is said on the error ring as the early phase's
is (words 4 to 6).

Words 2 and 3 are not the clusters': they count **what the core holds for the host** (the review's K63), read by
index as well and named when the layout is next revised. **Word 2** the meshes the core holds anything for
(`mesh_alloc`'s that `mesh_free` has not given back, committed or not; a row handed to another mesh without a free
is one). **Word 3** the textures live (`texture_alloc`'s not freed; the core's own white and flat textures are not
counted). A host that loads, frees everything and loads again reads the same two numbers
(`tests/diagnostics_held.rs`). The host's buffers (`buffer_alloc`) are not the core's but the boundary's
(`render-wasm`'s), and have no word: the record has no spare one left. *(Revision 14, section 25: the two words are
the fields `meshes_held` and `textures_live`, where they were, and the buffers have a word, `buffers_live`. Revision
15, section 26: words 0 and 1 are the fields `cluster_shadow_instances` and `cluster_shadow_layers`.)*

**What the plan leaves out (the review's K66)** is counted by the plan, not by a kernel, and said on the
error ring under three ids of its own, past the counters' sixteen words (`clusters::drops::SaidPlan`; severity
"pass", code `MemoryRefused`, `arg` the count), once a World of the host's each and again only when the count has
doubled:

| `text_id` | What | Limit |
|---|---|---|
| `0x636c0010` | cascade rows that are no shadow view: no cluster casts in them | 32 shadow views a frame, 16 cascade layers |
| `0x636c0011` | casting surfaces with no shadow bin: they cast nothing through their clusters | 1,024 shadow bins a view |
| `0x636c0012` | (FX37) surfaces with no bin of a view: no view draws them through their clusters | 4,096 bins a frame, a material and a winding each |

The host's words for the three are in `listShort.ts` (`Results.test.ts` pins the ids on its side).

### What is not done

- The counters of R141 (`cluster_shadow_instances`, `cluster_shadow_layers`) stay the cascades'.
- A bound on the frame's views by what they cost: 96 maps drawn at once are 96 dispatches of each kernel in one pass.
- The null device runs no kernel: a shadow view's answer is the twin's (`tests/clusters_twin.rs`), and the
  counters it reads back are zeros, so word 0 above and the rules that take the counters are driven in tests with
  counters of the test's own (`tests/clusters_shadows.rs`).

### The fixture

`tools/render-core-frame/fixtures/clustershadows3d/`: a cluster ball in view, one mirrored, and one above the frame
at every station whose shadow is in it. Its README says what the laptop report must show.

## 23. A terrain's details (task D17a part 2; no revision)

The grass and the scattered meshes of the Terrain plugin's detail kinds: the kind of key 10
(`passes/kinds/terrain_details.rs`, `terrain/details/`), table 30 (a row a 64-metre chunk of one kind and one mesh
of it), `shaders/kinds/terrain_detail_*.wgsl`. `ABI_VERSION` does not move. Babylon's `terrain/detailDrawing.ts`
and `detailMaterial.ts` are what it replaces. **Layout revision 13** (seam S0j, section 24) gave a row its own
columns, took the head slot away and has a detail stand in its terrain's axes: this section is as of it, and says
where it was otherwise.

### Who does what

The plugin places the instances on the CPU, a chunk at a time, near the main camera, and hands a chunk over when
it changed (`TerrainDetailsPort.setChunk`). The host half (`frame/terrainDetails.ts`) keeps them in one host buffer
and writes table 30. The core culls the rows against a view's planes and the kind's distance, and draws each kept
row with one instanced draw a submesh; the vertex stage reads an instance by its index, bends it by the wind,
thins it and fades it.

### The instances: one host buffer of 16-word slots

| Slot | Words |
|---|---|
| 0 | zeros (no row's) |
| an instance | the plugin's matrix, column-major, in the terrain's own space; its four `w` lanes hold: word 3 the thinning random (f32), 7 the colour noise (f32), 11 its row's index in table 30 (u32), 15 zero |

A slot is an instance and nothing else, 64 bytes (`TERRAIN_DETAIL_SLOT_BYTES`; the words are
`TERRAIN_DETAIL_SLOT_RANDOM`, `_NOISE` and `_ROW`, which the core's `details/layout.rs`, its WGSL and the host's
`terrainDetailSlots.ts` all take from the layout): the four `w` lanes of an affine matrix hold the instance's own
values, so an instance is read with one index and nothing is padded. A row's range is its instances. The row
(table 30) says where and what, in columns of its own since revision 13: `instances` the host buffer's handle,
`first_instance` the slot of its first, `instance_count`; `sway`, `density` and `mesh_height` what the vertex
stage bends, thins and measures by; `material` the first row of a run and `material_count` the run's rows (a
submesh draws with `material + slot` while its slot is in the run, as a batch's does, and with the default
material past it).

**The head slot is gone** (the seam's call, which the brief left open). Until revision 13 a range began with a head:
the row's index, the kind's sway, the tier's density and the mesh's height, because table 30 had no column for
them; an instance's word 11 was its head's slot, and `healthy`'s fourth lane the slot of the row's first instance.
With the columns a head holds nothing a row does not, so it went: a row costs one slot (64 bytes) less, the vertex
stage reads the row's record straight from the instance's word 11 (one read less a vertex), and a kind's sway or
density that changes is a row written, not a slot. An instance still names its row, because a draw's instance index
is a slot's and nothing else says which row a slot is of.

**When it is written.** The host half writes a chunk's range when the plugin hands the chunk, and when the buffer
is another (grown, or the device replaced): never in a steady frame (`terrainDetails.test.ts` spies the port's
`write`). It writes the chunk's rows in the same frame, because that is what the core goes by: a draw's record
cannot name a host buffer, so the kind keeps a **copy on the device** (`terrainDetails.slots`, a graph buffer kept
from frame to frame) and copies, device to device, the range of each row written this frame, or the whole buffer
when the copy is new or the host's buffer is another (more than 64 ranges in a frame: the whole). Nothing of the
instances crosses the core's memory. The buffer starts at 4,096 slots and doubles until what lacks fits its new
tail, to the device's `maxStorageBufferBindingSize` and 2²⁴ slots; past that the chunks without room are not drawn
and it is said once. Ranges are first-fit with joining (`terrainDetailSlots.ts`' `SlotRanges`).

The copy doubles the instances' memory on the device. It is there because `ViewPlan`'s draws name graph and core
buffers only (the seam's gap, below).

### The frame's records

`terrainDetails.frame`, the kind's first data buffer: 26 words of header (the main camera's eye and the time; the
same of the frame before, that eye in this frame's render space; the wind's direction, strength and turbulence,
and the frame before's; the pulse and the one before; the render origin's x and z; and, from CM4, the place the kept
shadows are thinned from, now and the frame before), then 24 words a row of table
30 by row index: its terrain's matrix (table 28's `world`: the three axes and the place, twelve words), the healthy
tint, the mesh's geometry flags, the dry tint, the kind's distance, its sway, the tier's density and the mesh's
height (16 words until revision 13, with the terrain's corner where the matrix is). The wind comes in
`FrameSettings.detail_wind` and `detail_pulse`, which the host half sets in its `prepare` (and
`CoreHost.beginFrame` writes: it wrote neither before this task).

### The wind, and the position before (R138, K30)

`detail_place` (`terrain_detail_records.wgsl`) bends a vertex by the square of its height along the mesh: the
wind's strength, a gust (value noise that travels with the wind, and a pulse) and a flutter of the instance's own,
by the kind's sway; the tip is lowered by what the arc takes. The gust is read at the instance's place in the
world (the render origin added), so a rebase moves no gust.

- **The previous position is what the frame before drew**: the same function with the header's `PREV` words (that
  frame's eye, time, wind and pulse). The header's history follows when the frame's number is the last one's
  successor and the time went on by 0 to 0.25 s; after a gap (a pause, a jump of the clock, the first frame) the
  previous words are this frame's, so the velocity is the camera's alone and nothing streaks.
- **The rest position** handed to the surface stage is the unbent vertex: a hashed fade hashes it (K30).
- **The gust's hash is an integer hash** (PCG's output step). Babylon's shader takes the fraction of a large
  multiple of a sine, whose value depends on the device's `sin` and loses its bits as the lattice point grows with
  the time: wrong as a reference (R107). The shape of the sway is otherwise Babylon's; a blade's lean differs from
  Babylon's by the gust's noise alone.

### A detail stands in its terrain's axes (layout revision 13, K34)

An instance's matrix is in its terrain's own space, and the vertex stage places it with the terrain's matrix
(`detail_instance`: the terrain's matrix, from the row's record, times the instance's; `kernels_terrain_details.rs`
runs it with naga's evaluator). So a terrain's grass turns, tips and scales with the terrain, and a mirrored
terrain's is drawn with the winding turned (`raster::MIRRORED`). Until revision 13 an instance was moved to the
terrain's corner and stood upright. What reads the matrix besides:

- **The wind's direction** is the world's; `detail_wind` brings it into the terrain's space and then into the
  mesh's as the plugin's own shader does (`detailMaterial.ts`' `mycoDirT` and `mycoDirM`: through the terrain's
  axes over the square of its x axis' length, then through the instance's axes over its up axis' length). A blade
  leans by a share of its height in its terrain's own metres. For a terrain scaled by axis the first step is not
  the inverse of the matrix, so its blades lean a little off the wind: on both paths alike.
- **The distance** is the world's metres from the main camera's eye to an instance's root, held against the
  kind's distance as the port hands it. The plugin hands the game's distance over the node's up scale (it builds
  its cells in the terrain's own metres), so under a terrain scaled 2 the grass ends at half the distance the
  terrain file says, in the world: Babylon's shader holds the same two numbers against each other, and the two
  paths end the grass at the same place.
- **A row's box** (`TerrainDetail.bounds`) is the world's: the host half makes it from the chunk's box, in the
  terrain's space, through the matrix its port's `setMatrix` is given (`terrainDetails.ts`' `worldBox`).
- **A terrain whose matrix is no number** draws no detail: its rows are left out and counted.

### Thinning and the distance fade

Both are measured from the **main camera's eye** (the first geometry pass's view), in every view and every shadow
map. The fade shrinks an instance towards its origin over the last fifth of the kind's distance. The thinning
keeps the instances whose random is under a share that falls from the tier's density at a quarter of the distance
to 0.35 of it at the end, each over a band of 0.04 of the random, so an instance shrinks away and never pops. The
plugin has already dropped the instances over the tier's density on the CPU. A row past its kind's distance from
the eye is not drawn at all.

### Casters (R136, R137)

A row of a kind that casts is drawn into a shadow map **only in the passes that draw movers**
(`which != STILL`), every frame. `terrain::details::feed::DetailFeed` is a `CasterSource`: each frame it tells the
shadow plan the details as movers (a box a terrain that has casting rows) and the boxes of the frame before as
touched. So:

- a kept (still) layer never holds a detail: what thins and fades with the camera, and sways with the time, is
  not in anything the cache keeps, and a kept layer stays true whatever the camera does (R137);
- a shadow map's grass is the picture's grass: the same instances kept by the same distances from the main
  camera. That depends on the main camera on purpose. R136's rule (a shadow map's patches do not depend on the
  camera) is for what the cache keeps; a detail is in none of it. A shadow of grass that the picture does not draw
  would be a shadow of nothing.

The cost is that grass which casts is drawn into its cascades' moving layers every frame, wind or none.

### What is left out, and counted

`Plan::left_out`: live rows with no live terrain, a terrain whose matrix is no number, no live mesh with a known
layout and submeshes, or instances outside their buffer (`rows`); a buffer the device does not have (`buffers`).
Each is said once while it lasts (`LEFT_OUT_TEXT`, `0x7464_0001` and the reason; `listShort.ts` has no words for
them yet, nor is it this task's).
The host half writes a row live only when its terrain's row is, its mesh's bytes are with the core and its
material run is made, so the engine's own frame says none (`terrainDetails.test.ts` counts the core's errors).

### K37

`Results::terrain_drew` fills `Diagnostics.terrain_patches` and `terrain_tiles` from the terrain kind's
`Plan::drawn` (`tests/terrain_drawn.rs`).

### The host half

`frame/terrainDetails.ts` (`TerrainDetailRows`, made by `terrainRows.ts`' drawer and driven by its row writer) is
the plugin's `TerrainDetailsPort`:

- **Meshes and materials.** A detail kind's mesh is given rows of its own in tables 3 and 4 (the built-in clump
  from `TerrainBuiltinOptions.grass`, or a model's meshes), shared by the kinds that name it, and a material run
  from `materialRuns` (the kind's material, or a model's own). The clump with no material is a white, rough,
  two-sided surface with vertex colours; with a material asset it takes the asset's surface and stays two-sided. A
  model already drawn by a `MeshRenderer` has its bytes on the device twice: a detail is not a drawable, and the
  mesh rows of drawables are their feed's to free.
- **Its terrain.** `createDetails(name, terrain)` is told the terrain the details are of (the engine's own port,
  `render/feature/terrain.ts`; seam S0j): the port `create` made. Until then the drawer paired a terrain's details
  with the terrain made last. Details told a port that is no terrain of this core's are said once and draw
  nothing. The details' rows are live only while the terrain's row is (`terrainDetails.terrain.test.ts`).
- **A turned or scaled terrain**: the rows' boxes follow the matrix; the instances stay as they were written (they
  are in the terrain's space), so a terrain that moves or turns writes rows and no instance.

### What table 30 lacked, and what the seam still lacks

Revision 13 gave the table what this section asked for (a row's first instance, its kind's sway, the tier's
density, the mesh's height, the count of its material run), and `createDetails` says its terrain. An instance keeps
its word 11 (its row). The seam still lacks a draw record that names a host buffer: the copy of the instances on
the device stays.

### What a worker must carry (W12b)

Table 30, with its `instances` column mapped through the worker's buffer handles (`worker/workerAssets.ts`'
`TableHandles`, as table 26's `clips`), and a row written again when its handle maps. The settings block's wind
already crosses with the block. The instances' bytes cross through `coreBuffers`' port as any host buffer's.

**Of revision 13**: the five new columns travel as any column does and none is a handle (`first_instance` is a
slot of the buffer, `material_count` a number; `material`, `mesh`, `terrain` and `instances` were handles before
and are mapped as they were). **One word inside the instances' bytes is a row's index of table 30** (word 11 of
every slot, `TERRAIN_DETAIL_SLOT_ROW`): the page writes it with its own row's index, and the core reads the row's
record at that index of its own table. So a worker must either give a detail row the index the page gave it, or
write word 11 of a row's slots anew with its own row's index when it maps the row (and again when the row maps to
another). Until revision 13 the same held of a head slot's word 0; nothing else in a host buffer's bytes names a
row. This seam did not look at `worker/**` (not its files): which of the two the worker does is W12b part b's to
say.

### The fixture

`tools/render-core-frame/fixtures/terrain3d/`: its near right tile's grass sways in a wind zone and casts, and
its rock grows stones; the left tile's grass is still and casts nothing. Its README's "What a report must show of
the details" lists the two runs (the clock at 0, and `--no-pause`) and what each must show.

### What the kind adds to every frame

Three bind group layouts a device (`*/layout/kind` of the three families: the kind states two data buffers), which
the pinned null-device log counts, and no draw without a detail row. A detail's draws are the kind's own, never a
batch: the instance cull does not claim them, and they are tested against no depth pyramid.

## 24. Revision 13

Milestone CM3's seam S0j ([wave 3's briefs](../../plans/2026-12-core-frame-cm3-wave3-briefs.md), "S0j — revision 13
and what step 2 found short"; ruling R95: the layout moves once more, here; `ABI_VERSION` `0x634ed689` →
`0xdf9e2d41`). It only adds: every column of revision 12 keeps its name, type, place and index, no table, record,
flag or export is new, and no record changes. Three tables grow at their ends:

| Table | Columns | A row's bytes | At 1,000 rows |
|---|---|---|---|
| 28 `Terrain` | 13 → 15 | 194 → 262 | 194016 → 262016 |
| 29 `TerrainPatch` | 7 → 8 | 30 → 38 | 30008 → 38016 |
| 30 `TerrainDetail` | 13 → 18 | 86 → 104 | 86008 → 104016 |

| # | Addition | For |
|---|---|---|
| 1 | `Terrain.world` (f32×16, hot, the terrain loop's) | The review's K34: a terrain follows its node's whole matrix. Its own space (x and z metres from its corner, y metres above its lowest height) to origin-relative metres, column-major. |
| 2 | `Terrain.material` (u32, cold) | K35: the material row whose own textures are the terrain's maps. The core scanned the material table for the row whose slot 5 named the height map. |
| 3 | `TerrainPatch.corner` (f32×2, hot) | K34: a patch's corner in its terrain's own space. A turned terrain's patch has no corner in the world's x and z alone, which is what `origin` held. |
| 4 | `TerrainDetail.first_instance` (u32), `sway`, `density`, `mesh_height` (f32), `material_count` (u16), all cold | What a row needs to draw, as named columns. They rode in `healthy`'s fourth lane (the first instance) and in a head slot of the instances' buffer (the rest). |
| 5 | `TERRAIN_DETAIL_SLOT_BYTES` (64), `_RANDOM` (3), `_NOISE` (7), `_ROW` (11) | A slot of the buffer `TerrainDetail.instances` names, said as it is: 64 bytes, a matrix whose `w` lanes hold the instance's own values. The column's text said 80 bytes, which no code ever wrote. |

**Two columns are retired, in place.** A meaning that changes takes a new name (the rule at the top), and these two
meanings cannot hold a turn: `Terrain.origin` (index 3) and `TerrainPatch.origin` (index 1) keep their type, place
and index, are written 0 and are read by nothing. `world` and `corner` say what they said. The 24 bytes a terrain
row and a patch row spend on them are the price of every other offset standing where revision 12 put it.

**What did not move.** `TerrainDetail.healthy` keeps its four lanes; the fourth is unused again, as its text always
said. `TerrainDetail.instances` keeps its name and its meaning (the handle of the host buffer): only its text
changed, to the stride that is true. The head slot is gone (section 23): no word of a slot is a row's any more but
`TERRAIN_DETAIL_SLOT_ROW`, which is the row's index in table 30 itself.

**The tests.** `render-abi/tests/revision13_additions.rs` holds each addition to its index, type, heat, group and
its offset at 7 and 1,000 rows, in the declarations, the generated TypeScript and the C header, and each of the three
tables to its size before and after. `revision11_additions.rs`' sizes of the three tables and
`revision12_additions.rs`' `ABI_VERSION` were changed to say so, each with a comment naming revision 13.
`layouts_doc.rs` learned the `Rev` value 13.

## 25. Revision 14

Milestone CM3's seam S0k ([wave 4's briefs](../../plans/2026-12-core-frame-cm3-wave4-briefs.md), "S0k — layout
revision 14: a fade clock of its own (K68), what the core holds (K63), the pipelines' counts (K45)";
`ABI_VERSION` `0xdf9e2d41` → `0xc2957da5`). Two records change and nothing else: no table, column, flag or export
is new, and no table's bytes move.

| # | Addition | Where | For |
|---|---|---|---|
| 1 | `FrameSettings.fade_time` (f64) | Offset 336, in two of the reserved words; `reserved` is `u32×43` at 344 and the record stays 520 bytes | The review's K68: the crossfades' own clock, in seconds. |
| 2 | `Diagnostics.meshes_held`, `textures_live` (u32) | Offsets 256 and 260: words 2 and 3 of `reserved_kinds`, which is `u32×2` since | K63: what the core holds, by name. |
| 3 | `Diagnostics.buffers_live` (u32) | Offset 264, appended; the record grows 264 → 268 bytes | K63's last third: the host's buffers live. |

**The fade clock (K68).** The LOD stage's crossfades ran on `FrameSettings.time`, the game's clock: paused, or at
time scale 0, a level change never finished, and at time scale 2 it took half its seconds, while the engine's other
renderer fades on real time. `fade_time` is the clock a crossfade advances by, and the LOD stage is its only
reader (`render-core/src/lod/mod.rs`: a view's step is this frame's `fade_time` less the one of the frame that last
planned the view, never negative). `time` stays the game's clock for everything else: the shaders' time and the
details' wind. The host writes `fade_time` by the visibility service's rule (`src/engine/render/visibility/service.ts`):
it grows by the real seconds since the frame before, and by a 60th of a second for a frame in which real time did
not move (a World drawn and not stepped). A host that writes 0 every frame has fades that start and stand still.
The record travels whole in the packet's frame section, so the worker's core reads the page's value with no word
of its own; `WORKER_PROTOCOL` is 15 since (`worker/protocol.ts`), so that a worker built before, which fades on
`time`, is refused by a page that writes the fades' clock elsewhere. Both surfaces make the clock the same way
(`frame/CoreSurface.ts`, `worker/WorkerSurface.ts`). A caller of the host that gives no fade clock (the hybrid
frame, whose feed writes the visibility service's clock into `time`) has `time` written into `fade_time` as its
feeds leave it, so its fades run as they did.

**What the core holds (K63).** Wave 3's fix round put the meshes held and the textures live in words 2 and 3 of
`reserved_kinds`, read by index, and found no word for the host's buffers. The two words are fields where they
were, and `buffers_live` counts the buffers `buffer_alloc` made on the attached device that `buffer_free` has not
given back. The buffers are the boundary's, not the core's: `render-wasm`'s instance holds them and writes the
word after the core has filled the record (`diagnostics`, `exports/buffers.rs`); a core without that boundary
(`render_core::results::diagnostics`) leaves it 0, and so does the page-side module (`render-page`), which has no
device. A buffer of a device since replaced died with it and is not counted.

**Amended in place: a detail that keeps its normals (K77).** One bit, `terrain_detail_flags::KEEPS_NORMALS`, takes
the revision to `ABI_VERSION` `0x69e90505`. A two-sided material's normal is turned round on a back face. The
plugin's grass clump has normals bent towards up so that a blade is lit alike from both its sides, and turned round
they point into the ground: the core drew every blade seen from behind near black. The host sets the bit for the
clump's rows, whatever material they name; the record's last word carries it (`DETAIL_ROW_KEEPS_NORMALS`), and the
details' surface chunk turns the normal back.

**The clusters' two words stay unnamed.** `reserved_kinds[0]` and `[1]` are still the clusters' shadow counters
(section 18, section 22), read by index as before, at the offsets they had: naming them would have changed files
of the cluster kinds in a wave where another task holds them. The next revision made for another cause can name
them; nothing else is left in the array. *(Revision 15 named them, section 26.)*

**The pipelines' counts (K45) take no layout.** `pipelines_pending`, `pipelines_done` and `pipelines_failed` keep
their places and their meaning (pipelines being made, made, and refused by the device). What changed is whose they
are: `results.rs` fills them from the core frame's own pipelines, the pipeline manager's, added to the hybrid
frame's cascade cache (one of the two is empty on any frame), and the manager counts a key pending from the moment
it is asked for, not from its next service.

**The tests.** `render-abi/tests/revision14_additions.rs` holds each field to its offset, type and lanes in the
declarations, the generated TypeScript and the C header, the two strides, the bytes a value is encoded at, and that
no table, record or export was added. The older revisions' tests that named `reserved`'s lanes, `reserved_kinds`'
lanes, the diagnostics' stride or its last field were changed to say so, each with a comment naming revision 14.
`layouts_doc.rs` learned the `Rev` value 14. In the core: `tests/lod.rs`
(`a_fade_advances_by_the_fade_clock_and_not_by_the_games_clock`), `tests/diagnostics_held.rs` (the named fields),
`tests/diagnostics_pipelines.rs` (the counts on a core frame). The buffers' word is written by the boundary, whose
native tests cannot read the record (its addresses are the module's 32-bit ones), so its test is the host's, over
the null-device module: `frame/coreReuseMeshes.test.ts` ("(K63)"). The host's clock: `frame/coreFadeClock.test.ts`
(a World at time scales 1, 0 and 2), `worker/workerFadeClock.test.ts` and `worker/WorkerSurface.test.ts` ("(K68)").

## 26. Revision 15

Milestone CM4's task S2 ([the plan](../../plans/2026-12-core-frame-cm4.md), "S2"; its need is section 5 of
[the survey of the core](../../plans/2026-12-core-frame-cm4-survey-core.md); `ABI_VERSION` `0x69e90505` →
`0x893ab733`). What the lighting's tasks (D8b, D8c, D9b, D11c, D12, D13, D15a) write across the boundary, frozen
before any of them starts. **Nothing reads any of it yet**, and a host that writes none of it writes zeros: every
zero below is "off" or "the host said nothing", so a frame of revision 14 draws as it did.

Every table keeps its columns where they were. Of the records, one field moves: `FrameSettings.tier_flags` (#3).

| # | Addition | Where | For |
|---|---|---|---|
| 1 | Table 32 [`Decal`](#table-32-decal), `TABLE_DECAL`, `DECAL_BLEND_*`, `decal_flags`; `Capacities.decals` (140 → 144 bytes); `Diagnostics.rows_live_top` (u32×16, 268 → 332 bytes) | New; appended | D15a |
| 2 | `Probe.capture_slot`, `resolution` (u16), `prefilter_version` (u32) | Columns 14 to 16; 82 → 90 bytes a row | D13b, D13c |
| 3 | `FrameSettings.tier_flags` as a u16, with `AMBIENT_OCCLUSION`, `VIRTUAL_SHADOWS`, `GLOBAL_ILLUMINATION` (bits 5 to 7); `many_lights` (u8), `MANY_LIGHTS_*`; `environment_image`, `environment_prefilter_version`, `cookie_atlas_size`, `frame_record_bytes` (u32); `environment_flags::STUDIO` (bit 2) | Offsets 258; 253; 344 to 359, `reserved` is u32×39 at 360. The record stays 520 bytes | D8b, D8c, D9b, D11c, D13a |
| 4 | The frame records [`SkyValues`](#record-26-skyvalues) (26), [`CloudValues`](#record-27-cloudvalues) (27), [`AmbientOcclusion`](#record-28-ambientocclusion) (28), [`VirtualShadows`](#record-29-virtualshadows) (29), [`GlobalIllumination`](#record-30-globalillumination) (30); `sky_flags`, `cloud_layer_flags`; `CLOUD_LAYERS_MOST`, `VSM_RASTER_CLIP_*`, `GI_GATHER_*`, `GI_REFLECTION_RAYS_*` | New | D12b, D11c, D8b2, D8b3, D8c |
| 5 | The light atlases' records [`CookieRect`](#record-31-cookierect) (31) and [`IesProfile`](#record-32-iesprofile) (32); `COOKIE_PROJECTION_*`, `IES_SAMPLES` | New | D9b |
| 6 | `TEXTURE_FORMAT_*` 3 to 6, 16 to 24, 32 to 37, 48 and 49; `TEXTURE_KIND_*` | `texture_alloc`'s `fmt` | D13a, and compressed textures |
| 7 | `batch_flags::REFUSES_DECALS` (bit 11) | A free bit | K76, D15a |
| 8 | `Diagnostics.cluster_shadow_instances`, `cluster_shadow_layers` | Offsets 248 and 252, where `reserved_kinds` was | R141 |
| 9 | `Diagnostics.environment_settled` (u32, 332 → 336 bytes), added in place by task D13a | Appended | D13a |
| 10 | Table 33 [`FieldInstance`](#table-33-fieldinstance), `TABLE_FIELD_INSTANCE`, `field_instance_flags`; `Capacities.field_instances` (144 → 148 bytes); `Mesh.field_shape`, `FIELD_SHAPE_*`; the record [`MeshField`](#record-33-meshfield) (33), `mesh_field_flags`; added in place by seam S4 | New; appended | D8c1, D8c3 |
| 11 | `Diagnostics.probe_capture` (u32, 336 → 340 bytes), added in place by task D13b | Appended | D13b |

**The conventions.** Colours are linear by the exact sRGB curve (R131). Lengths are metres, angles radians, but for
the sky's disc sizes and horizon height, which are degrees as the asset holds them. A direction is a unit vector in
the world's axes. A `TextureId` is the handle `texture_alloc` gives. A file named below is under
`src/engine/render/` unless it says otherwise.

**`tier_flags` moved.** The bits past 7 need a `u16`, which cannot stand at the odd offset 253. It is at 258, in two
of the three reserved bytes, and 253 holds `many_lights`. Two fields (a second set for the high bits) would have kept
the place and split one meaning; the version refuses a host of the old layout either way.

### Decals (table 32)

A row is a `DecalProjector`'s (`src/plugins/decals/runtime/components.ts`) or a spawned 3D decal's, as
`runtime/decalRenderer.ts` hands them to `decals.ts`' `DecalBatch` today. A 2D decal is a layered quad and no row.

| Column | Source | Units, range | 0 |
|---|---|---|---|
| `flags` `ENABLED` | The component and its node on, `drawDistance` above 0, the material loaded | | Not drawn, the handle kept |
| `flags` `AFFECTS_*` | `DecalLook.affects` (`affectsAlbedo`, `affectsNormal`, `affectsMask`) | Read for `alpha` | That part of the surface is kept |
| `blend` | `DecalLook.blend` | `DECAL_BLEND_*` | `alpha` |
| `world` | `DecalBatch.matrices`: the node's matrix × `pivot` × `size` | Unit cube → origin-relative metres | No inverse: not drawn |
| `draw_distance` | `drawDistance`, by `decalFade` | Metres from the eye to the box's centre | No limit |
| `fade_range` | `fadeRange` | Metres before that | A hard end |
| `order` | `DecalLook.order` | −1e9 to 1e9, higher on top; ties in row order | |
| `material` | `material`, or the built-in decal material's `texture`, `normalMap`, `maskMap`, `roughness`, `metallic` as a material row | A handle | The default material |
| `color` | `color` × `opacity`, a spawned one's alpha × its fade in time | Linear; a 0 to 1 | Nothing shows |
| `uv` | `uvScale`, `uvOffset` | UV units | |
| `angle_fade` | `cos` of `angleFade` x and y | −1 to 1, falling | |
| `edge_fade` | `edgeFade` | Fractions of the box: 0 to 0.5, 0 to 1, 0 to 1 | A hard edge |
| `normal_blend` | `normalBlend` | 0 to 1 | The surface's own normal |
| `owner` | The node's entity | | A spawned decal |

**The core derives** the box's inverse and bounds, and the fade with distance, which Babylon's decals work out on the
CPU once for the camera drawn (`decalFade`) and which a frame of several views needs for each. **No layer mask**:
the survey names one, and the source has none. Every camera draws every decal, and `DecalProjector` has no such field.

**The core's reader (task D15a)** is `passes/kinds/decals/`: a pass that uploads the records of the decals some view
shows, then for each target set with one the boxes (`decals.db0` to `db3`), the packed texel (`decals.packed`) and the
patched `decals.normal`, `decals.reflectivity` and `decals.albedo`. It draws a row that is `LIVE` and `ENABLED`, whose
`color` has an alpha above 0 and whose `material` is 0 or a row the core can draw (`CORE_COMPOSES`, no registered
shader). Its material's texture gives coverage by its alpha, but for a row whose
`surface` is `MATERIAL_SURFACE_OPAQUE`, which covers the box; the red of its metal and roughness texture is ambient
occlusion where the row has `MASK_OCCLUSION`. It does not draw `DECAL_BLEND_ADDITIVE`, which adds light after the surface is lit: F23's. A view shows no decal when the pass row's layers hold
none of the 28 a World uses (`decals.ts`' `DECAL_LAYERS`). The shader's own records (192 bytes a decal, 208 a view)
are `decals/record.rs`' and `shaders/kinds/decals_draw.wgsl`'s, no part of the layout.

**A renderer that refuses decals (K76)** is a batch's bit: the drawable's sixteen flags are taken and its 32 columns
full. A material row's bit would have cost a row a renderer. `MeshRenderer.receiveDecals` is not in the key the world
rows batch by (`core/frame/worldRows.ts`), so D15a splits an instanced batch by it. The core takes
`geometryFlags.ts`' bit 0 off the records of such a batch, which the boxes read in `gbuffer.normal`'s alpha.

### Probes

| Column | Source | Units, range | 0 |
|---|---|---|---|
| `capture_slot` | New: whether the core is to take the row's picture live (`core/frame/probeRows.ts`). Babylon made each probe a target of its own (`babylon/probes.ts`) | 1; a planar probe's: the row of the mirror that leads it + 1 | The core captures nothing for it |
| `resolution` | `probeBoxes.ts`' `PROBE_RESOLUTION` of the tier's `reflectionProbes`; of a volume, its probes along y | Texels a face side: 128, 256, 512 | No live picture |
| `prefilter_version` | New: the host counts what it writes into `texture` | As `version` | |
| `position` w | A volume's `normalBias` × its longest step | Metres | Read at the surface |

`version`, `REALTIME` and the box are revision 6's. A capture asked for (`ReflectionProbe.capture()`, a move, a load)
is a new `version` on a row with a slot. A probe volume (`gi/`' `.lpv`) is a row of kind `VOLUME`, which revision 6
has, with its atlas in `texture` (`RGBA16_FLOAT`, three channels side by side, its slices one under another): global
illumination needs no handle of its own for it. On a core frame `Probe.texture` is a `TextureId`; it stays the import
slot of the hybrid frame.

**A picture on a core frame (task D13b)** is a version, and the core makes one at a time (`passes/captures`):

- *Live*: `capture_slot` 1, `texture` 0. The host adds a view of kind `VIEW_KIND_PROBE`, `resolution` texels a side, with
  its geometry pass, whose `target_slot` is the probe's row and `target_layer` the face.
- *Baked*: `texture` a cube whose first level is the light; the core filters it as it filters a live one, so a baked
  `.env` is not read "filtered" as revision 15's text had it. The handle is the host's again once the picture is shown.

`Diagnostics.probe_capture` is the core's answer: from bit 8 the version, bit 7 shown, bit 6 refused, bits 0 to 5 the faces
taken. A face counts only in a frame that left no draw out for a pipeline still being made, so the host sends those that
are missing until there are six.

A probe's first picture waits for the World (review Q41, `core/frame/worldReady.ts`): the host sends no face before the
models, the textures and lightmaps, the terrains' layers, the features' content, the environment's cube and the baked
probe volumes were there, or could not be had, in two frames running.

**A mirror on a core frame (task D13c; `core/frame/planarRows.ts`, `passes/planar`)** is a row of kind `PLANAR`, written
while the probe is on and the tier has mirrors. What revision 6's columns hold of it:

| Column | Source | Units, range | 0 |
|---|---|---|---|
| `position` | The node's place; w `maxRoughness` | Metres; 0 to 1 | w: only a perfect mirror reads it |
| `rotation` | The node's turn: the rectangle lies along its x and y and faces its +Z | A unit quaternion | |
| `extent` | Half of `size`, x and y; w 1 with `roughReflections` | Metres, whatever the node's scale | w: one level, no blur |
| `blend_distance` | `influenceDepth` | Metres off the plane | Nothing reads it |
| `intensity` | `intensity` | 0 and up | Black |
| `capture_slot` | The row of the mirror whose picture it shows, + 1: its own, or that of the first in its plane with the same view | | No mirror for the core |

A picture is asked for by a view of kind `VIEW_KIND_TEXTURE`, `width` by `height` pixels, whose `ViewParams.owner` is the
entity of the camera it is for, with its geometry pass:

| Column | What it says of a mirror |
|---|---|
| `target_slot` | The row of the mirror that leads |
| `target_layer` | The picture it is drawn into, 0 to 7, in the place of what that one held. The host gives them out |
| `source_layer` | For how many frames after its own it may be read: 0; 1 where the tier has mirrors take turns; 0xFFFF until the host draws it again |

The core lets go of a picture when that count has passed, when no row that is on names its leader, when a frame has no
view of its camera, when another is drawn in its place, and with its device. The view's matrices are the camera's mirrored
in the plane and turned left for right (determinant 1: no pipeline of the other winding), its near plane the mirror's
(depth 0 there, as the core's depth is plain), its `planes` those of the projection before that and the mirror itself.

### The environment

| Field | Source | 0 |
|---|---|---|
| `environment_image` | `Environment.map` (`components.ts`), decoded and not filtered: a panorama or a cube | No image |
| `environment_prefilter_version` | New: the host counts what it writes into the image | |
| `Diagnostics.environment_settled` | Back from the core: the version last seen shown, or refused for good on this device | None since the device came |
| `environment_flags` `STUDIO` | No `Environment`, or an empty `map`: `studioRoom.ts`' room | With no image: no environment light |

The nine spherical harmonics are the core's, projected from the cube it filters, and cross in no field (R164, R167).
`environment_map` stays the hybrid frame's import slot, of a cube Babylon filtered.

**What a load waits for** (ADR 0189). `environment_settled` echoes a version and not a yes: an answer of a few frames
ago (a core in a worker) then never says yes to what was asked for since. So the host counts one number up across all
the images it sends, from 1. An image that comes unfiltered is let go once its cube is shown: its handle stays the
host's, and a `texture_write` makes its texture again (a replaced device, a changed file).

### The frame records

There is one of each at most (one a view for `AmbientOcclusion`), and most frames of most games have few of them. In
`FrameSettings` they would not fit; as tables they would be tables of one row. They **follow the settings**:
`frame_record_bytes` is their length, they start where the settings end (byte 520, on 8), each starts on a multiple
of 8 bytes from there and is known by its header's kind, in any order. A kind that is not there is off. A reader
steps over one it does not know by the stride the layout gives, and one of a kind no layout has is `BadArgument`.
All five, with 32 views' occlusion, are 520 + 1,280 bytes of the args block's 4,096. Seam S3 of milestone CM4 built
their way from the host to a pass (section 27).

#### The sky (`SkyValues`)

From `sky/skyUniforms.ts`' `packSkyUniforms`, which packs `src/engine/sky/skyFormat.ts`' `SkySettings`.

| Field | Source | Units, range | 0 |
|---|---|---|---|
| `flags` | `sky_flags`: `mode`, `physicalUnits`, `lighting.bake` | | `LIVE` clear: no sky |
| `view_steps`, `light_steps`, `cloud_octaves` | `SKY_QUALITY` of the tier's `shaderLevel` | 6 to 12, 3 to 6, 3 to 5 | |
| `seconds` | `Time.realtimeSinceStartup` | Seconds | |
| `bake_size` | `lighting.bakeSize`, at most `SKY_QUALITY.maxBakeSize` | Texels a face side | |
| `bake_version` | `skyMath.ts`' `SkyBakeScheduler`, counted | | No bake asked for |
| `moon_texture`, `milky_way_texture` | `moon.texture`, `stars.milkyWay` | `TextureId` | A plain disc; none |
| `exposure` | `exposure` | Stops | Unchanged |
| `unit_scale` | `skyUnitScale` | 1, or 100,000 ÷ 3 | Black |
| `sun_direction`, `moon_direction` | `bodyDirections`, turned by `Environment.rotation` | To the body | |
| `sun_radiance`, `sun_tint` | `sunRadiance`, `sunTint` | The sky's units; relative to noon | No daylight |
| `moon_light` | The phase's share, by `moon.enabled` | 0 to 1 | A night without a moon |
| `sun_disc_size`, `_color`, `_intensity`, `_glow` | `sunDisc` | Degrees across; linear; ×; 0 to 1 | `_intensity`: no disc |
| `moon_disc_size`, `_intensity`, `_glow`, `moon_color` | `moon` | As the sun's | `_intensity`: no moon |
| `rayleigh`, `mie`, `mie_anisotropy` | `atmosphere` | × Earth's; ×; 0 to 0.99 | None of that scattering |
| `ground_albedo`, `ground_light` | `atmosphere.groundColor`; `skyLight` on level ground ÷ π | Linear; the sky's units | Black |
| `gradient_zenith`, `_horizon`, `_ground`, `_sharpness` | `gradient` | Linear; 1 a smooth fade | Read with `GRADIENT` |
| `star_density`, `_brightness`, `_twinkle` | `stars`, by `stars.enabled` | 0 to 1; ×; 0 to 1 | `_brightness`: no stars |
| `milky_way_intensity` | `stars.milkyWayIntensity` | × | None |
| `star_rotation` | `skyMath.ts`' `starRotation` | 3 × 3, column-major, world → star sphere (z mirrored) | |
| `horizon_color`, `_blend`, `_height` | `horizon` (`color`, `fogBlend`, `height`) | Linear; 0 to 1; degrees | `_blend`: no fade |

**Not sent, because the core has it:** the discs' cosines, the day's and night's share (from `sun_direction`), the
inverse view-projection, the fog on the sky (`sky/skyFog.ts`, from the settings' fog fields), the skybox's intensity
(`environment[1]`), the scattering table (ADR 0727) and the sky's own ambient light (from the cube it bakes).

#### The clouds (`CloudValues`)

From `packSkyUniforms`' cloud lanes and `clouds/cloudFrame.ts`' `packCloudUniforms`. Two layers
(`skyFormat.ts`' `MAX_CLOUD_LAYERS`).

| Field | Source | Units, range | 0 |
|---|---|---|---|
| `layer_flags` | `clouds[i].enabled`, `type` | `cloud_layer_flags`, a byte a layer | The layer does not draw |
| `view_steps` | `VOLUMETRIC_CLOUD_STEPS` of the tier's `volumetricClouds` | 48, 64, 96 | `off`: no march; a volumetric layer draws flat and shadows the sun |
| `light`, `ambient` | `skyMath.ts`' `cloudLight` | The sky's units | Unlit |
| `coverage`, `density` | `coverage`, `density` | 0 to 1 | A clear sky |
| `scale` | `scale` | 1: 12 km to a repeat; at least 0.05 | Read as 0.05 |
| `speed` | `speed` | Cloud widths a minute (flat), tens of m/s (volumetric) | Still |
| `direction` | `direction` + the sky's north + `Environment.rotation` | Clockwise from +Z | |
| `altitude` | `altitude` | Kilometres; flat | |
| `bottom`, `top` | `bottom`, `top` | Metres above the ground, a world height | |
| `cloud_type` | `cloudType` | 0 stratus to 1 cumulus | Stratus |
| `color` | `color` | Linear, two rgb | Black |

#### Ambient occlusion (`AmbientOcclusion`)

From `postEffects.ts`: the camera's `PostProcessing` and `AO_SETTINGS` of the tier's `ambientOcclusion`. One record a
view that has it. R163 made the kernel GTAO before the opaque pass; the inputs stay today's.

| Field | Source | Units, range | 0 |
|---|---|---|---|
| `view` | The view's row | A handle | No view |
| `intensity` | `aoIntensity` | 2 by default | None |
| `radius` | `aoRadius` | Metres, 1 by default | None |
| `ratio` | `AO_SETTINGS.ratio` | Of the drawn size, each way: 0.5 | None |
| `samples` | `AO_SETTINGS.samples` | 8, 16, 32, 48 | None |

Contact shadows need nothing new: `tier_flags::CONTACT_SHADOWS` and each light's own flag are revision 7's.

#### Virtual shadow maps (`VirtualShadows`)

From `lights/virtualShadowRules.ts`' `virtualShadowTier` (`VirtualShadowTier`).

| Field | Source | Units, range | 0 |
|---|---|---|---|
| `static_pages`, `static_pool_width`, `_height` | `staticPages`, `staticPool` | Pages; texels (a page is 128) | No virtual maps |
| `composite_pages`, `composite_pool_width`, `_height` | `compositePages`, `compositePool` | As above | No page with a mover |
| `pages_per_frame` | `pagesPerFrame` | Pages | None drawn |
| `sun_rays`, `sun_steps`, `local_rays`, `local_steps` | The same names | | No ray |
| `mark_stride` | `markStride` | 1, 2 | |
| `slots` | `slots` | Local lights: 16 | The sun alone |
| `first_level`, `last_level` | `firstLevel`, `lastLevel` | Clipmap levels | |
| `raster_clip` | `rasterClip` | `VSM_RASTER_CLIP_*` | `discard` |
| `lod_bias`, `local_lod_bias` | `lodBias`, `localLodBias` | Levels | None |
| `pairs` | `pairs` | Caster and page pairs a frame | No room |
| `shadow_moves_distance` | `shadowMovesDistance` | Metres | At every distance |

`babylonPageDraws` is left out: it counts pages Babylon draws. The sun's reach is `shadow_distance`, a light's own
values are its row's, and which light has which slot is the core's.

#### Global illumination (`GlobalIllumination`)

From `gi/giRules.ts`' `GiRules`: its `field`, `world`, `gather` and `reflections`.

| Field | Source | Units, range | 0 |
|---|---|---|---|
| `field_size`, `field_steps` | `field.fieldSize`, `steps` | Voxels an axis: 128, 192, 256; steps a ray | No field, and nothing else |
| `field_atlas_bytes`, `field_instances`, `field_meshes` | `field.atlasBytes`, `instances`, `meshFields` | Bytes; rows; fields | No room |
| `voxel_size`, `voxels_per_brick`, `voxel_lights` | `world`, the same names | Voxels an axis; a brick; lights a face | `voxel_size`: the field alone, for the many lights |
| `probe_grid`, `probes_per_frame`, `probe_rays` | `world`, the same names | Probes an axis; a frame; rays a probe | None |
| `gather`, `gather_screen_steps`, `gather_direction_share`, `gather_trace_distance` | `gather.mode`, `screenSteps`, `directionShare`, `probeTraceDistance` | `GI_GATHER_*`; steps; 0 to 1; metres | World probes alone |
| `reflection_rays`, `reflection_roughness_most`, `reflection_trace_distance` | `reflections.rays`, `maxRoughnessToTrace`, `traceDistance` | `GI_REFLECTION_RAYS_*`; 0 to 1; metres | No traced reflections |

`bricksPerFrame` and `stashBricks` follow from the field's size and are the core's.

**Many lights** send their quality alone (`FrameSettings.many_lights`, the tier's `manyLights`): what each quality
runs is `lights/manyLightRules.ts`' `MANY_LIGHTS_TIERS`, a table without an input of the World's, which the core holds.

### Cookies, profiles and area lights

`CookieRect` is one cookie's rectangle (`lights/cookieAtlas.ts`' allocator, `cookies.ts`' `CookieRect`): `row` from
0, `image` (`TextureId`; 0 frees the row), `version`, `x`, `y`, `width`, `height` in atlas texels (a power of two, 4
to 512; `width` 0: no room, so no cookie), `mips`, `projection` (`cookieRows.ts`' `COOKIE_KINDS`). `IesProfile` is a
row of `iesAtlas.ts`: 180 samples, one a degree from the axis, 0 to 255 of the profile's peak (`ies.ts`'
`iesSpotRow`), which spares the core the parsing. The atlas's side is `FrameSettings.cookie_atlas_size` (the tier's
`cookieAtlas`; 0: no cookies).

**`Light.cookie` says something else**, and keeps its name: it is `CookieRect.row` + 1 and was an import slot, which
no writer ever wrote and no reader read. `Light.ies` was a row plus one already. Both records cross behind the frame's
settings (seam S3).

**A frame says every cookie in use and every profile, or some of them in turn** (`frame/lightAtlasRows.ts`: at most 32 and 4
of the 64 rows of each kind), and the core keeps what it was last told: a frame's records may be lost, as when a worker's
packets merge. A light names a row from the frame a record says it. `cookie_atlas_size` is 0 while no light has a cookie.

**`Light.cookie_tiling` y is below 0** (and w with it, for a directional light) for a node that is mirrored, whose +Y is
the other way round than its +Z and +X make it; of a light that is not directional, the sign of y alone is read.

**Area lights need no column.** `Light.kind` `AREA` with `area_shape`, `area_size`, `tangent`, `direction`,
`position`, `color`, `range` and `cookie` is all the core reads of one; the two lookup tables are constants. The host writes
a `range` of 0, without end: `Light.range` is a point and a spot light's.

### The distance field's content

Global illumination and the many lights read one field of the scene (ADR 0784 section 2). Revision 15 had its sizes
(`GlobalIllumination`) and nothing of what is in it, which seam S4 added, held against what `babylon/distanceFieldFeed.ts`
and `giMaterialFeed.ts` send today. **A field instance names a drawable or a terrain and repeats nothing of it**:

| What the field needs | Where it is |
|---|---|
| The matrix, and that it moved | `Drawable.world` or `Terrain.world`, by the tables' own dirty rows. The inverse, the world box, the scales and still or moving (`STILL_FRAMES`) are the core's |
| A built-in shape and its box | `Mesh.field_shape` of the drawable's `mesh` (level 0's): `FIELD_SHAPE_*`, the numbers of `INSTANCE_SOURCE` |
| A mesh's voxels, box and size | [`MeshField`](#record-33-meshfield), one a mesh, its level 0 and mip behind it |
| A terrain's heights | `Terrain.height`, the texture the terrain draws from, over `Terrain.size`: the core reads it into the field's heights. The field takes one sample spacing, so the smaller axis's, and the matrix stretches the other (`terrainDrawing.ts`' `syncField`) |
| An HLOD proxy's, a static block's | Their drawables' rows, each with `Drawable.block`: nothing of their own |

| Column | Source | Units, range | 0 |
|---|---|---|---|
| `flags` `ENABLED` | The renderer shown and its `distanceField` on; a terrain shown; a proxy's opacity above 0 | | Not in the field, the handle kept |
| `flags` `CUTOUT` | The surface's alpha use (`materialColors.ts`' `GiAlphaUse`) | | Covers whole |
| `drawable`, `terrain` | | Handles; `terrain` read when `drawable` is 0 | The row holds nothing |
| `heights` | `setTerrain`'s least and greatest height | Metres, the terrain's own space | Both 0: its whole height range |
| `albedo` | `GiColorMix`: the mean by triangle area of `mix.albedo` and `mix.opacity`; a terrain's `terrainAlbedo.ts` | Linear; 0 to 1 | Black. The host sends 0.25 for a colour not known yet, as today |
| `emission` | `mix.emission` | Linear, before exposure | None |

The core derives two-sidedness (a plane's and a quad's shape, `mesh_field_flags::TWO_SIDED`). `MeshField` crosses by a
call that D8c1 adds with its reader, the record and then its bytes, as `CookieRect` does by D9b's. **The virtual shadow
maps need no row**: a caster's matrix, box, submesh, cutout, version, motion and place are in tables 1 to 5, 23
(`caster_texel` is a proxy's finest sun level) and 29 (`range` is a patch's heights).

### Texture formats and kinds

`texture_alloc` keeps its five arguments. `fmt`'s low 16 bits are the format, as before; its high 16 the kind: 0 a 2D
texture or an array (every texture before this), `TEXTURE_KIND_CUBE` with `depth` 6 a cube, `TEXTURE_KIND_3D` with
`depth` texels. The numbers leave gaps: 3 to 6 are the float formats of an environment, 16 and up BC, 32 and up ETC2
and EAC, 48 and up ASTC. The core's texture table takes `RGBA16_FLOAT` as a 2D texture and as a cube
(D13a), and answers 0 for the rest, as for any `fmt` it does not know, until the compressed textures' task teaches it.

### In a worker

Table 32 is a row table, so the packet carries it (`ROW_TABLE_IDS`), and it names no texture: `Decal.material` is a
row, the same in both cores. The textures the new **records** name are the page's handles and are mapped as section 16
describes for columns (seam S3): `environment_image`, `SkyValues.moon_texture` and `milky_way_texture`,
`CookieRect.image`; `Probe.texture` is mapped as a column (`workerAssets.ts`). `environment_settled` and `probe_capture`
come back in `framed`'s `counters`. Table 33 is carried as table 32 is; a `MeshField`'s bytes are an upload D8c1 adds. `WORKER_PROTOCOL` became 17
(`core/worker/protocol.ts`): a packet may hold a section of table 32, and the settings in it hold `tier_flags` in
another place. It is 18 since section 27, 19 with `environment_settled`,
20 with table 33 (the settings behind the longer `Capacities` moved) and 21 with `probe_capture`.

### Left out

- **The passes' names** (91 on), which the survey lists, but D15a's `DECALS` (91). `render-core/tests/kinds_table.rs` holds the layout's pass
  names from 80 to those the kinds have, so a name without its kind fails; each kind's task adds its own.
- **How a frame record is read**: section 27.

**The tests.** `render-abi/tests/revision15_additions.rs` holds each addition to its index, type, heat, group and
offsets, or its offset, lanes and stride, in the declarations, the generated TypeScript and the C header; that a
format and a kind share no bit; the bytes values are encoded at; and that every record defaults to zeros. The older
revisions' tests that counted tables or records or named `reserved`'s lanes, `reserved_kinds`, `tier_flags`' place, a
capacity's or the diagnostics' stride were changed to say so, each with a comment naming revision 15.
`layouts_doc.rs` learned the `Rev` value 15. In the core: `tests/packet_revision11.rs` holds table 32 with the tables
before it (sized by its count, carried to the worker, emptied by a resync, counted in `rows_live_top`), and
`tests/gpu_textures.rs` that the formats and kinds no task has taught the table are refused. In the host:
`abi.test.ts` compares the constants with the TypeScript they are taken from.

## 27. The frame's lighting group (CM4, seam S3)

No layout revision: what follows is between the core and its shaders, and the way revision 15's frame records travel.
A lighting task owns **one shader chunk, one packer and one pass module**, and edits none of the shared files:
`colour.wgsl`, `lighting/group.wgsl`, `render-shader/src/lighting/`, `render-core/src/passes/lighting/mod.rs`. A frame
that has none of a feature costs the test of a flag: no texture read, no pass, no pipeline.

### Group 3

One layout for every lit pipeline (`render_shader::lighting::GROUP_LIGHTING_ENTRIES`), one bind group a frame and
target set, made again only when a texture or buffer in it is another. Every binding is always bound: what a frame has
not is a stand-in of one texel, or a buffer of zeros.

| Binding | Name | What | Comes from | Stand-in |
|---|---|---|---|---|
| 0 | `lighting` | The view's row, 688 bytes, a dynamic offset of 768 a view | The packers | |
| 1 | `lighting_luts` | Level 0 (512 a side): the shadow of the sky's clouds (D12b). Level 1: the BRDF table (`render_shader::lighting::table`). Level 2: the area lights' two tables side by side (D9b) | Kept | |
| 2 | `linear_clamp` | Trilinear, clamped: every float texture of the group | Kept | |
| 3 | `shadows` | The cascaded suns' values | `shadows::receiver` | |
| 4 | `shadow_cascades` | 2D array, depth | Graph, `names::SHADOW_CASCADES` | The far plane |
| 5, 6 | `shadow_compare`, `shadow_depth_sampler` | Every shadow map's | Kept | |
| 7, 8, 9 | `lights`, `clusters`, `light_shadows` (80 bytes a local light with a map: below) | Storage | Graph, `names::{LIGHT_RECORDS, CLUSTERS, LIGHT_SHADOWS}` | Zeros |
| 10 | `captures` | Storage: probes, planar probes, volumes, cookies, in this order | Graph, `names::CAPTURES` | Zeros |
| 11, 12 | `spot_shadows`, `point_shadows` | 2D and cube array, depth (R162) | Graph, `names::{SHADOW_SPOT, SHADOW_POINT}` | The far plane |
| 13 | `sky_cube` | The filtered environment (D13a, built) | `Given::sky` | Black |
| 14 | `capture_cubes` | Cube array | Graph, `names::CAPTURE_CUBES` | Black |
| 15 | `light_atlas` | 2D array: cookies, profiles (D9b, built) | Graph, `names::LIGHT_ATLAS` | White |
| 16 | `screen_light` | 2D array, `rgba16float`, a texel a pixel | Graph, `names::SCREEN_LIGHT` | White |
| 17 | `screen_bits` | 2D array, `rgba32uint`, a texel a pixel | Graph, `decals::PACKED` | `decals::NEUTRAL` |
| 18 | `froxels` | 3D | Graph, `names::FROXELS` | (0, 0, 0, 1) |
| 19 | `irradiance_volume` | 3D | Graph, `names::IRRADIANCE_VOLUME` | (0, 0, 0, 1) |
| 20 | `shadow_pages` | Uniform, 21,328 bytes: the lights and the maps whose shadows are of the virtual maps' pages | Graph, `vsm.receivers` (section 28, "The masks") | Zeros |

**In a pass that reads the virtual maps' pages** (the row's `PAGES`, D8b3b) bindings 4 and 11 are the two pools, an array of
one layer each, and 9 is the page table, for the lights' own maps are not drawn then: no texture and no storage buffer more.

A module gives an input by making the graph texture or buffer of that name in a pass set up before the colour pass.
The lit pass of target set `k` takes the texture of its own graph view, else view 0's, but for the two of a texel a pixel,
which are the set's own or the stand-in. What is filtered outside the graph (`sky`), how many captures there are and
which light has which channel of the contact shadows (`contact`) go through `lighting::Given`, which `passes/mod.rs`
hands to `lighting::setup`.
The group samples **11 textures**, and a device may sample as few as 16 a stage: a material has five.
**Compute sees the group too**, since the fog is lit by the functions a surface is lit by (D12a). A stage's counts are its
own, so the fragments' stand as they were; a kernel that binds the group has, of WebGPU's least limits, 5 storage
buffers of 8 with one of its own, 11 sampled textures of 16, 4 uniform buffers of 12 and 4 samplers of 16. (The fog's
lighting kernel has the virtual maps' pools and page table of its own: 13 textures and 6 storage buffers.)

**The layers of a texel a pixel** (`lighting::ScreenLayers`) are packed in the order of `LightLayer` (`Occlusion`,
`Contact`, `SunMask`, `LocalMask`, `ManyDiffuse`, `ManySpecular`, `IndirectDiffuse`, `IndirectSpecular`, `Planar`) and
`BitsLayer` (`Decals`), and −1 where the frame has none. The decals are seen by `setup` itself, a target set.

**To add a term of `screen_light`** (`passes/lighting/screen.rs`; D11c's two are the first):

1. **Its line in `TERMS`**: the `LightLayer`, and whether a frame asks for it, answered from the `FrameContext` alone,
   so that whoever makes the texture first knows how deep it is. The function is the pass's own (`asked`).
2. **Its pass, begun with `light_pass`**, between the decals' resolve and the colour pass, in *every target set the
   geometry pass draws* on *every frame that asks*. `light_pass` makes the texture (`rgba16float`, as large as the set's
   targets, a layer a term) where no pass before it did, and gives the pass the term's layer as its first colour target,
   cleared to `absent(term)`: 1 for what takes light away, 0 for what adds some. Such a pass writes by fragments,
   each view in its rectangle; one that computes first writes into textures of its own, and copies in that pass.
3. **Nothing else.** The row's layers are the frame's `TERMS` in the sets where the texture was made, −1 in the others.
   A view that does not ask, one with nothing opaque in it, and a pipeline that is not ready are the clear: no reader
   tests for them. A maker names no other maker.

A pass that skips a set leaves its layer there with last frame's texels, so rule 2 has no exception.

**Ambient occlusion** (`passes/kinds/occlusion/`, `shaders/occlusion/occlusion.wgsl`; R163) runs for the views an
`AmbientOcclusion` record of the frame names with an intensity, a radius and samples above 0. It reads the geometry
pass's depth and velocity and `decals::patched`'s normal, which gives the patch pass its reader. Four passes a target set:
the depth's four levels, the trace and the filter in compute at half the size (a layer a view, so none reads another's),
and the resolve at full size, which writes the layer and its history. A record's `intensity` over 2 is the power the
light let through is raised to: 1 at the component's default of 2, and at 0 the layer is exactly 1.

**Contact shadows** (`passes/kinds/contact_shadows/`, `shaders/occlusion/contact.wgsl`) run while the tier has them and a
light asks with a length above 0. Which light has which channel is chosen before the graph is set up
(`contact_shadows::Channels`, in `lighting::Given`): the main sun has the first, the nearest three lamps to the first
view's camera the others (four with no sun that asks), and a lamp keeps its own until another is clearly nearer.
`Channels::channel_of(light_row)` is the channel **plus one**, 0 for none, which goes into `Light.contact`.
A blended surface reads neither term.

### The row (`LightingRow`, `struct Lighting`)

| Members | Packer (`passes/lighting/`) | Absent |
|---|---|---|
| `suns[4]` (direction and radius, radiance, `which`: light row, shadow slot + 1, layers, contact shadows' channel + 1 and cookie + 1 (16 bits each); the main light first, then the brightest others), `ambient_masked` (x the first ambient light of some layers alone in `lights`, y how many), `ambient_radiance` (the ambient lights of every layer, summed), `counts.xy` | `lights.rs` (D9a) | A count of 0; black |
| `clusters` (64, 64, 16, the word of `clusters` where the view's begin), `cluster_refs` (the place of the first reference in `clusters`, the first slice held, how many are, the lights without end), `cluster_scale` (a depth's slice is `floor(ln(depth) · x + y)`, held to 0 to 15), `counts.z` (the lights in the view) | `clusters.rs` (D9a) | `CLUSTERED` clear |
| `environment` (176 bytes: nine harmonics; cosine, sine, intensity, side; the last level) | `environment.rs` (D13a, built), from `EnvironmentState::sky` | `ENVIRONMENT` clear, an intensity of 0 |
| `captures`, `capture_first` (counted in `vec4u`s) | `captures.rs`, which also makes the buffer from what D13b, D13c and D9b give | Counts of 0, flags clear |
| `fog_colour`, `fog`, `height_fog` (w: 1 for an orthographic view), `height_fog_colour`, `fog_light` (x: 1 when the lights light it; y the medium's lobe; z, w: the view's fog volumes in `captures`, the first and how many) | `fog.rs` (D12b, built) | Flags clear, a count of 0 |
| `clouds` (the shadow map's middle x and z from the origin, 1 over its side, the sun it is of), `cloud_sun` (the sun's slope along x and z; the origin's height over the ground) | `clouds.rs` (D12b, built), from `Given::clouds` | `clouds.z` 0 |
| `froxels` | `volumes.rs` (D12a) | `FROXELS` clear |
| `screen_shadow`, `screen_indirect`, `screen_other` | `screen.rs` | −1 |
| `rect`, `counts.w` | `setup`: the view's rectangle in its target, its row | |

There is no exposure in it (the tone map's is applied after), and no lighting input is in a pipeline's key but LIGHTMAP.

### The local lights and their clusters (task D9a, ruling R161)

A record of `lights` is five `vec4u` (`render_shader::lighting::LightRecord`, 80 bytes): the local lights in light-row
order, then the ambient lights whose layer mask is not every layer (their colour and layers alone).

| Words | Holds |
|---|---|
| 0 to 3 | Position (origin-relative), range (0: without end) |
| 4 to 7 | Linear colour times intensity, layers |
| 8 to 11 | The way it shines, of length 1; Babylon's `Light.radius` |
| 12 to 15 | An area light's node's +X; kind in bits 0 to 3, area shape in 4 to 7, light row from 8 |
| 16, 17 | A spot's cone: scale and bias of its cosine; an area light's width and height |
| 18 | Its record in `light_shadows` plus one, 0 without a map (D9s); with bit 15 its place in `shadow_pages.lights` (D8b3b); in the high half its contact shadows' channel plus one (D11c) |
| 19 | Its cookie's record plus one; in the high half its profile plus one |

`clusters` is words. View after view, for the slices from the first to the last that hold a light, across, then up, the
place of each cluster's first reference, and one word more, where the view's last cluster ends; a view with no light has
none. Then the references of all views, 16 bits each, two a word, the low half first: places in `lights`. The first
references of the buffer name the lights without end (a range of 0), which every pixel of every view takes and no
cluster names (`endless_lights()`). Both buffers
are written by the graph pass `lightLists`, which a frame with no local light and no ambient light of some layers does
not have; only what changed is written, the clusters when a light's reach or a view moved.

A light is in every cluster its reach meets, with any projection; in each slice it has the tiles of what of it is in that
slice (`lights/list.rs`: `bound`, `Cut`, `Slab`, `Tiles`). A view has room for 16 references a cluster on average; a
frame that needed more gets twice the room the next time, up to 64, and past that the frame says that lights are left
out. `cluster_lights(p)` gives the references' places, `local_light(at)` reads
the light one names.

### The chunks (`shaders/lighting/`), their owners and functions

`colour.wgsl` calls them in the order its head gives. `p` is the pixel, a `LitPoint`. A function that takes `otherwise`
answers with it where its input is absent, and with its own, or a share of both, where it is there.

| Chunk | Owner | Functions |
|---|---|---|
| `group`, `brdf` | Shared | `pixel_of(p) -> vec2i`; the reflectance's terms |
| `cascades` | D7′, built | `sun_shadow(sun: u32, world: vec3f) -> f32` |
| `lights` | D9a, built | `sun_light(at) -> Light`, `cluster_lights(p) -> vec2u`, `local_light(at) -> Light`, `toward_light(p, light) -> Toward`, `light_shadow(p, light, toward) -> f32`, `add_light(p, source, sum)`, `direct_light(p) -> Lobes`, `ambient_irradiance(p) -> vec3f` (R159: the ambient light has no highlight) |
| `local_shadows` | D9s, built | `local_shadow(p, light, toward) -> f32` |
| `area` | D9b, built | `area_toward(p, light) -> Toward`, `area_form(p, light) -> AreaForm`, `area_lobes(p, form, colour) -> Lobes` |
| `cookies` | D9b, built | `light_cookie(p, light, toward) -> vec3f`, `light_profile(light, toward) -> f32`, `rectangle_cookie(at, c, x, y) -> vec3f` |
| `ibl` | D13a, built | `sky_irradiance(normal) -> vec3f`, `sky_radiance(reflection, roughness) -> vec3f` |
| `captures` | D13b, built | `probe_radiance(p, reflected, roughness, otherwise) -> vec3f`, `volume_irradiance(p, otherwise) -> vec3f` |
| `lightmap` | LM, built | `lightmap_irradiance(p, otherwise) -> vec3f`; `lightmap_alone(p, lit) -> vec3f`, the debug view's, which `colour.wgsl` does not call yet |
| `screen` | D11c, built | `screen_occlusion(p) -> f32`, `specular_occlusion(p, occlusion) -> f32`, `mirrored_occlusion(n_dot_v, roughness, occlusion) -> f32`, `bounced_occlusion(p, occlusion) -> vec3f`, `contact_shadow(p, light) -> f32` |
| | D8b3b, built | `masked_shadow(p, light) -> f32`, `virtual_shadow(p, light) -> f32`: −1 for a light with a map of its own |
| `pages`, `page_pools` | D8b3b, built | `paged_sun(world, normal, footprint) -> f32`, `paged_sun_in_air(world, footprint)`, `paged_local(at, world, normal, footprint)`, over the includer's `pool_depth(composed, texel)` and `page_entry(entry)`, which `page_pools` is for a surface |
| | D8c | `many_lights(p) -> Lobes`, `screen_irradiance(p, otherwise) -> vec3f`, `screen_radiance(p, otherwise) -> vec3f` |
| | D13c, built | `planar_reflection(p, otherwise) -> vec3f`: a blended surface's is `otherwise` |
| `decals` | D15a, built | `decals_over(texel, surface: DecalSurface) -> DecalSurface`, called by `colour.wgsl`'s `decal_surface(surface, flags, pixel) -> f32` |
| `fog` | D12b, built | `distance_fog(colour, p) -> vec3f`, `height_fog(colour, p) -> vec3f`: a blended surface's (R165); `distance_over(way)`, `height_over(way)`, `volumes_over(way)`, `sky_over(way) -> vec4f`: the fog pass's, which those two are made of; `fog_radiance(ray) -> vec3f` |
| `clouds` | D12b, built | `cloud_shadow(sun, world) -> f32`, called by `sun_light` and `fog_radiance` alone |
| `volumes` | D12a | `froxel_fog(colour, p) -> vec3f`: a blended surface's; `froxels_before(pixel, depth) -> vec4f`, any pixel's (rgb the light scattered, a what is let through), and `froxel_end() -> f32`: the fog pass's (D12b, R165) |

**The environment** (`passes/environment/`, D13a) is prepared once a frame, after the texture table's answers and before the
graph is set up: `sky` gives the group its cube and the row its light, and the chunk includes `environment/light.wgsl`, the
half that the filter's own tests read it with. A turn and an intensity are the row's alone. While a first map is filtered
the studio room's cube is bound in its place. A sky lights by a cube of its own, which
`prepare` is handed (`Baked`), and the image behind the World is the sky's pass (below).

**The captures** (`passes/captures/`, D13b) are prepared beside it. The cube array has a cube a reflection probe (42 at most,
WebGPU's floor of 256 layers), all with the faces of the largest; slice 0 of the volume texture has the cubes' nine
harmonics, a row each, and the volumes the frame reads (four, the nearest to a camera) have the slices after it. A
record is four `vec4u` (`lights/probe.rs`, `captures.wgsl`'s head). A pixel goes over the frame's probes, the smallest box
first (`Probe.priority` before that), each taking its share of what those before it left; what is left is the
environment's. A picture's alpha is 0 where nothing was drawn, and the environment shows there. A view that is a probe's
face reads no probe.

**The decals** are mixed in between `evaluate_surface` and everything else, on a surface that is not blended and whose
geometry flags have bit 0. They change the base colour, the normal, metal, roughness and the material's occlusion;
the diffuse albedo and F0 are made again from those, so on a pixel under a decal what a slot after the reflectance
(`reflectanceFactors`, `fragment.beforeLights`) wrote into the albedo or F0 is lost. A pass that reads the geometry
pass's normal, reflectivity or albedo asks `decals::patched(graph, name, view)` for the name to read. In a frame where
nothing does (no ambient occlusion, D11c, its first reader), the graph leaves the patch pass out.

**The lighting slots** all have a point now. `lightSkip`, `areaLighting`, `areaSpecularFresnel`, `directDiffuse`,
`directSpecular` and `lightShadow` stand in `add_light` and `light_shadow`, a light each; `lightTotals`, `irradiance`,
`probeReflection`, `clearcoatRadiance`, `translucencyFront`, `translucencyIrradiance`, `finalDiffuse` and
`fragment.beforeFinalColor` in `colour`.
`GBufferCtx.params` is 0. The core's surface has no coat: a slot's `coat_radiance` is the light the coat reflects,
added as it is.

### Cookies, profiles and area lights (task D9b)

**The light atlas** (`passes/lighting/lights/atlas.rs`, `shaders/cookies/atlas.wgsl`) is `rgba8unorm-srgb`, of one layer and
eight levels, the tier's `cookieAtlas` a side and 64 rows more, which are the profiles', the last row the first one's.
The graph pass `lightAtlas` draws a cookie, border and levels, when its image, its texels or its place changed, and writes a
profile when it did; a frame in which nothing did has no draw. A light has its cookie from the frame after it was drawn.

A cookie's record in `captures` is four `vec4f`: its rectangle in texels; u's axis and its last level; v's axis; and how it
lies: a sun's repeats a metre and its shift in turns, or a spot's `0.5 / tan(cone / 2)`. A sun's shift is counted from the
World's origin, so the picture stays where it was when the render origin moves.

**An area light** is in the clusters its range meets; with a range of 0 it is one of the lights without end. Nothing in the
core limits how many there are.

### The local lights' maps (task D9s; ruling R162)

**One array a kind,** `depth32float`: `shadow.spot`, a layer a spot light, and `shadow.point`, a cube a point light
(`shadow.point.saved` beside it holds the still casters of the faces a mover is in). A light has the next layer or cube of its kind
in light row order. Every map of a kind is the tier's size: half its map size for a spot light, a quarter for a face,
at least 256. A light that asks for another (`Light.shadow_size_log2`) is drawn at the tier's, and a light past the
256th layer (257 spot lights, or 43 point lights) is lit without a shadow; each is said once, `MemoryRefused`, text 1 and 2, by its row.

**Both hold projected depth with no bias.** A spot map's rows run up its clip y (`FLIP_Y`), as every target of the
engine's; a cube's faces are upright on the world's axes, so the texel a cube lookup reads for a direction is the texel
the face's matrix draws that direction to. A mover is drawn over the restored depth by the depth test alone.

**The bias is the receiver's** (`shaders/lighting/local_shadows.wgsl`, whose head has the reasons). A tap is compared
with the depth the pixel's own plane has along that tap. With `t` a texel's width at the receiver, in metres, and `n`
the normal: `shadowNormalBias / 0.02 × t × (|n·right| + |n·down|)` along the normal, and `shadowBias / 0.0005 × t / 2`
towards the light. The two of a `Light` are scales on that rule, and its defaults are the rule itself. A changed bias
draws no map again.

**A sun's bias is the receiver's too** (`shaders/lighting/cascades.wgsl`, "THE BIAS"; K126). The cascades and the plain
map hold their casters where they are, but for the constant depth bias: `CascadeView.normal_bias` is 0 in every sun's row
the core plans, and only the hybrid's host writes Babylon's. A tap is compared with the depth the pixel's own plane has at
the tap where the plane comes nearer the sun, else with the pixel's own, less one texel's slope (`|sx| + |sy|`) and
`Light.shadowNormalBias` metres along the normal times the sine of its angle to the sun (`ShadowLight.light.z`, an f32's
bits). So no mesh opens, no flat surface shadows itself, and a changed normal bias or softness draws no cascade again.
What it costs is a faint dark line under 1.5 texels wide in a lit concave corner of a far cascade.

**The filter** is one for both kinds: PCF of 1, 3 or 5 texels by the light's softness, PCSS (16 and 32 taps) where the
light asks for it and the tier has `SOFT_SHADOWS`. A cube's taps lie in the plane across the direction.

**A light's record** (`passes/local_shadows/record.rs`, five `vec4u`; written when one changes). `Light.shadow` is its
place plus one, from `local_shadows::record_of`, 0 for none:

| Row | `xyz` | `w` |
|---|---|---|
| 0 | The map's axis to the right | The layer, or the cube |
| 1 | Its axis down | The kernel, 0 to 2, or 3 for PCSS; bit 8: a cube |
| 2 | Its axis forward | A texel's width a metre from the light |
| 3 | `x + y / m` is the depth at `m` metres along the axis; `z` the tangent of half the angle | The reach, metres |
| 4 | The two biases' scales; the emitter's radius, metres | 0 |

**The keys.** A local caster has no define of its own any more (`POINT` and `OVER` went), so a recorded key set is
version 3 and one of version 2 is recorded again.

**The tests.** `render-shader/tests/local_shadows.rs` runs the receiver on the machine against a ray cast through the
same matrices (lit, shadowed, or within the filter's band), and a cube lookup against the faces' matrices, on the records
`render-core/tests/local_shadows_pass.rs` holds in `kernel_cases/local_shadows.txt`.

### The instance record

160 bytes (R166), `render_shader::geometry::{InstanceValues, write_instance}`:

| Offset | Member | |
|---|---|---|
| 0 | `world` | |
| 64 | `prev_world` | |
| 128 | `tags.x` | Geometry flags; a skin's first vertex from bit 8 |
| 132 | `tags.y` | The crossfade, a float's bits |
| 136 | `tags.z` | The layers, which a light's and a probe's mask are met with |
| 140 | `tags.w` | `LIT_RECEIVES_SHADOWS` 1, `LIT_LIGHTMAP_ALONE` 2, `LIT_LIGHTMAP` 4, `LIT_LIGHTMAP_DIRECTIONS` 8, `LIT_LIGHTMAP_POINT` 16 (`lighting/lightmap.wgsl`'s constant); from bit 8, five bits: the power of two the lightmap's light is multiplied by |
| 144 | `lightmap` | The second UV set's scale and offset in the lightmap |

The colour pass has `tags.zw` as the flat varying 2 and the lightmap's place as varying 3. Crowds, terrain and details
are on every layer and receive shadows.

**LIGHTMAP** (`GeometryVariant`, bit 15, needs the second UV set) adds bindings 22 to 25 to the material's group: the
light and its sampler, the directions and theirs. Without it a group holds neither. They are the numbers of a
material's own texture slots 10 and 11, so a surface with a lightmap has six of its own, not eight. On a device with 16 sampled
textures a draw with the variant and all four maps does not fit beside the group's 11: the plan drops LIGHTMAP from it,
and it is drawn without its lightmap.

### The baked light

Task LM. A surface whose instance has `LIT_LIGHTMAP` takes the lightmap's irradiance in the place of the environment's
and the probe volumes'; its direct lights, its highlights and the ambient light are as without one.

- **The decode** is Babylon's (R158): RGBD by a power of 2.2, the file's encoding, times the atlas's scale; with
  directions, times `(dot(N, d) / 2 + 1 / 2) / max(w, 1e-4)`, `N` the shading normal. Its twins are
  `lightmaps/rgbd.ts` and `directional.ts`, whose answers `lightmap_cases.txt` holds.
- **The read** is of level 0, through the group's `linear_clamp`: a draw's textures come with the material row's
  samplers, which repeat, so bindings 23 and 25 are declared and not used. With `lightmap_flags::POINT` it is at the
  centre of the texel the pixel is in. It is not clamped to the instance's rectangle, which the fragment does not have:
  the bake leaves two texels round each chart and fills them from the chart, and a bilinear read at its border takes half
  of one.
- **The `baked` lights** (`Light.bakeMode`) go out once a batch draws with an atlas whose light is on the device and none
  waits for its own (`frame/lightmapRows.ts`, `lightmapsDrawn`), and shine while `tier_flags::GLOBAL_ILLUMINATION` says
  that dynamic GI runs. A light that is out keeps its row `LIVE`, `ENABLED` and `BAKED`, so that a World of baked lights
  alone gets no default rig, with `layer_mask`, `intensity` and `importance` 0 and none of `MAIN`, `CASTS_SHADOWS`,
  `CONTACT_SHADOWS` and `CASCADED`: the sun's choice, the clusters and the shadow maps pass it over.
- **Not lightmapped:** a mesh drawn by clusters has no place for a rectangle in a bin's draw, so a lightmapped one is drawn
  by its plain mesh; a terrain's own lightmap (`cannotDraw.ts`, `terrainLightmaps`); static blocks, HLOD proxies and
  impostors, which have none on Babylon's path either.

### The volumetric fog

Task D12a: `passes/froxels/`, `shaders/fog/`, `lighting/volumes.{rs,wgsl}`, the host's `frame/fogRows.ts` and
`core/fog/fogInputs.ts`. Froxels in 3D textures, as Unreal's (Wronski 2014, Hillaire 2015), walked in compute.

- **The grid** is `render/volumetricGrid.ts`' : a column for 16, 12 or 8 pixels each way and 64, 96 or 128 slices, spread as
  Unreal's. The views of one target set stand side by side in one texture, since they are lit through one group; froxels
  grow by a pixel until that fits 2,048 a side.
- **The passes**, before the colour pass: `fog` (the frame's uploads), then for each target set with a volumetric view
  `fogScatter` (the medium and its light), `fogRemember` (with `Fog.temporal`: 0.9 of the frame before, held to the six
  neighbours' range), and `fogWalk`, which writes `names::FROXELS`. A froxel with no frame before it is lit at four places
  of its depth and not one (K95): the frame after a cut, and what a turn brings in, has the noise of a quarter.
- **The medium** is the height fog, the volumes the lights stage lists for the view (8, or 4 at the low particle quality)
  and the fog particles in their column (`froxels::Particle`; none until particles are drawn, D15b). A fog graph is not run.
- **The light** is `scene_lights`' own: every sun with its cascades, every lamp of the froxel's cluster with its shape,
  its shadow and its `Light.volumetric`, through `lights.wgsl` and `local_shadows.wgsl`, and the environment's harmonics
  with the ambient light for `Fog.ambient` of it.
- **The row** has `froxels` and `flag::FROXELS` when the view's fog is in the volume: a pipeline not ready leaves the flag
  clear. The frame before is dropped after a cut, and with another grid, rectangle, lens or fog distance.

**The settings.** `fogRows.ts` writes every fog field, volumetric or not, from the World's first active `Fog`:

| Field | What the host writes |
|---|---|
| `fog_flags::VOLUMETRIC` | The Fog asks for it **and** the tier has a grid |
| `fog_grid` | The tier's grid: 1 low, 2 medium, 3 high (`fog_wind`'s fourth number until D12b named it) |
| `height_fog[1]` | The base from the render origin |
| `fog_light` | rgb 0; w: one less the main camera's `IndoorFog` share, for analytic fog only |
| `fog_material` | 0 |

A `lit` fog's light is therefore the core's to work out, from the row's suns, ambient light and harmonics: one definition
of a light. A `FogVolume` has a row (table 16) from when it is first seen, written when it changes; the World's fog volumes
need the lights stage, which the writer asks for.

### The fog over surfaces and the sky

Task D12b: `passes/fog/`, `shaders/fog/{over,phase,height}.wgsl`, `lighting/fog.{rs,wgsl}`. One pass a target set, `fogOver`,
after whatever reflects in the picture and before the tone map (R165). It reads the depth and lays over each pixel, the
last first: the distance fog, the height fog, the fog volumes, the froxels. A blended surface calls the same functions.

- **Where the air begins.** The height fog and the volumes begin at `froxel_end()`, 0 for a view without froxels, and
  `froxels_before` holds them up to there: a metre is counted once. The distance fog is a curve over the whole way, no medium.
- **The curves** are today's: exponential squared, or linear between two distances, both to the power 2.2 (ADR 0708). The
  height fog's integral is in two pieces, under the base (even) and over it (exponential), exact for a ray that crosses it.
- **Its light**, with `fog_flags::LIT`, is the row's: each sun by the fog's own lobe and dimmed by the clouds at the camera,
  the ambient light, the harmonics' mean.
- **What is behind the World** has `skyboxFog` of the fog, and with a height fog that share of what of it is met in 20 km:
  one rule for a sky, a skybox and a plain background, by whether the view has one (`View.clear`, `View.backdrop`). An unlit
  fog over a sky in physical units is multiplied by the sky's `unit_scale`.
- **A frame with no fog and no volume** has no pass; a view whose own row says none is left out of it.

### The sky, its clouds and the skybox

Task D12b: `passes/sky/`, `shaders/sky/`, `lighting/clouds.{rs,wgsl}`, `passes/lighting/clouds.rs`, the host's
`frame/skyRows.ts` (records `SkyValues` and `CloudValues`). The picture is `render/sky/skySource.ts`' and
`render/clouds/`', whose numbers it keeps.

| Outside the graph (`prepare`) | Size | When |
|---|---|---|
| What the air lets through; every order of its scattering (Hillaire 2020) | 256 × 64; 32 × 32 | The air or the ground's colour changes |
| The sky around a viewer | 192 × 104, `rgba16float` | That, or the sun's height |
| The clouds' noises | 128³ and 32³, `rgba8unorm` | Once, two slabs of 8 slices a frame |
| The cube the sky lights by | `bake_size` a face, filtered up to 256 | `bake_version` changes: a first one whole, a later one a face a frame |
| The clouds' shadow, 16 km about the camera | 512 × 512, level 0 of `lighting_luts` | Every eighth frame, and when the camera is 1 km from its middle |

| In the graph, a target set | Size | What |
|---|---|---|
| `cloudMarch` | Half | Both shells marched: light and what is let through, and the mean way to it |
| `cloudResolve` | Half | The frame before's, where the cloud at that way was, held to its neighbours' range; none after a cut |
| `sky` | Whole, at the far plane | The sky, its discs and stars, the clouds; or the environment's image |

- **Its light is the sun light's own.** The host contributes the sky's sun (`driveSunLight`), as volumetric layers leave
  it untouched: the shadow map dims it, in `sun_light`, on a surface, in a froxel and in the analytic fog, whatever the
  tier marches. The cube holds no disc.
- **A bake** goes through the filter a map goes through (`environment/filter.rs`). The World's fog is in it as it is over the
  sky, seen from the World's height 0. While a lit fog's light is another by a twentieth than it was baked with, the core bakes
  again, three times at most. `Diagnostics.environment_settled` is the `bake_version` that is shown and will stay.
- **Which views.** One that clears to a background (`View.clear` w), and a probe's face, which gets no disc and no star.
  `ENVIRONMENT_SKYBOX` asks for either picture; without it the sky lights and is not seen.
- **The image** is drawn from the filtered cube at the level of a surface as rough as `skyboxBlur`.

### What the air costs

A pixel's texture reads; the clouds' are a half-size texel's, a quarter of the pixels. `n` is `VOLUMETRIC_CLOUD_STEPS`: 48 low,
64 medium, 96 high, 0 off. Memory is at 1920 × 1080, a target set.

| Pass | Low | Medium | High | Memory |
|---|---|---|---|---|
| `fogOver` | 1, no froxels at this tier | 2: the depth, the froxels | 2 | |
| The same, lit, under clouds | and 2 of the clouds' shadow for each kind of fog met (6 at most) | | | |
| `sky`, no clouds | 1, and 1 in the moon's disc or for a Milky Way image | | | |
| `sky`, clouds | 2 | 2 | 2 | |
| `cloudMarch` | Off: none | 48 steps a shell: 1 or 2 where there is no cloud, 8 where there is | 64 steps | 6.2 MB, for the frame |
| `cloudResolve` | Off: none | 18 | 18 | 8.3 MB, two frames' |
| Tables and noises | | | | 0.5 MB; 8.5 MB with clouds |
| `lighting_luts` | | | | 2.6 MB (0.5 before) |
| The bake | 64 a face: 0.3 MB a cube | 128: 1.0 MB | the asset's, 512 at most: 16.8 MB, filtered 4.2 MB | One while it is made, one shown, one on its way out |

At WebGPU's least the sky's fragment has 15 textures of 16 (11 of the group's), the fog's 12, a lit surface's 16 as before; no
pass has a storage buffer beside the group's.

### The frame records' way

Kinds 26 to 32 follow `FrameSettings` (section 26). **The host**: `FrameInputs.records` is a `FrameRecords`
(`core/frameRecords.ts`), emptied each frame; a row writer's `prepare` asks it for a record's place
(`settings.records!.add(SKY_VALUES)`) and writes the fields there. **The core**: `FrameContext.records`
(`scene/records.rs`) answers `one::<SkyValues>()`, `each::<AmbientOcclusion>()`, `has::<R>()`. **In a worker** they
go in the packet's frame section behind the settings (`WORKER_PROTOCOL` 18; of two merged packets the newer one's), and the
textures they name are mapped (`RECORD_TEXTURES`). `AmbientOcclusion`, `CookieRect` and `IesProfile` may come several times.
There is room for 3,432 bytes. A frame is refused whole, `BadArgument`, and says which: an unknown kind, another
revision, a record cut short, a second one of a kind that comes once, or a length that is not the settings'.

### Room in the graph

The graph has 256 passes. `passes/lighting/room.rs` has a line for each module that is not built yet: the passes it may
declare, and what in a frame asks for them. `passes_after` leaves those to it, so the shadow passes defer maps before a
module finds no room. A frame that does not ask keeps the room for its shadow maps. A module that runs a camera at a time
has its passes a frame and a view, for four views: many lights 0 and 8, global illumination 4 and 4. The core's own passes, every line's (83) and a pass for each of Ultra's 64 shadow layers are summed when the crate
compiles. A module that lands counts its
own (`Kind::passes_wanted`) and takes its line out. The environment (D13a) has no line: its cubes are the GPU context's
(`passes::environment::POOL_TEXTURES`, four of the pool's 344 textures), drawn in encoders of its own that are submitted
before the frame's, so it declares no pass.

**The tests.** `render-shader/tests/colour_fragment.rs` runs the whole fragment over a hundred cases against the
colours it gave before the split, and shows each slot's term and the decals'. `colour_variants.rs` holds the calls'
order. In `render-core/tests`: `lighting_group.rs` (the group, its stand-ins, a pass's texture in their place, the row, the
environment in a frame),
`kinds_decals.rs` (the colour pass reads the packed texel, a target set with no decal its stand-in), `kinds_occlusion.rs`
(the occlusion and the contact shadows: their passes, layers, history and lights), `frame_records.rs`,
`kinds_pilot.rs` (the room), `kinds_air.rs` (the fog over surfaces and the sky), `kinds_sky.rs` (the sky, its clouds, the
skybox, the bake), `kinds_froxels.rs` (the volumetric fog's passes, grids, history and rows).
`render-shader/tests/fog.rs` runs its kernels: a uniform medium with a sun against the closed form; `fog_over.rs`
the same across the froxels' end, and the height fog against a sum; `sky.rs` the sky's tables, clouds and picture against sums
in doubles. `core/frameRecords.test.ts` and `CoreHost.test.ts` hold the host's half.

## 28. The engine's own kernels in the core (CM4, seam S4)

No layout revision (the distance field's rows are section 26's). The virtual shadow maps, the distance field, many lights
and global illumination are TypeScript that builds WGSL (`src/engine/render/{vsm,distanceField,manyLights,gi}/`), and stay
its source while both paths live (R170). The core runs the same texts as data. The rules are at the heads of the modules
named here; this is the map.

| Piece | Where | What it says |
|---|---|---|
| The generated tables | `render-core/src/kernels/` | Each kernel's text, bindings and sizing buffer; what each quality makes, with sizes and first contents; the record tables |
| The generator | `native/render/testdata/kernels/{record,generate}.ts` | Runs the four modules' own constructors on a device that records |
| Its test | `src/engine/render/core/generatedKernels.test.ts` | In `npm test`: names the file, the line and the command that writes them |
| A chain | `graph/spec/chain.rs` | Kernels in one graph pass, one compute pass, one encoder |
| The specs' limits | `graph/spec/mod.rs` | 24 bindings; storage buffers over 8 and an `r8unorm` storage texture asked of the device |

**One bind group.** Group `g`, binding `b` of the TypeScript is binding `100 g + b`. A resource goes by `vsm.*`, `field.*`,
`many_lights.*` or `gi.*`; the geometry pass's by the graph's names. What nothing in the four makes (a cookie atlas, the
sky's cube, a material's alpha, heights, the clusters' buffers, a page of the field's atlas) is `Source::Given`, its slots at the head of
`kernels/mod.rs`.

**A chain is all or nothing.** While one kernel's pipeline compiles, nothing of it is recorded. The graph sees one pass that
uses each resource in each way its kernels do; each dispatch is a usage scope of its own, and the null device judges it as
a browser would. A kernel that binds what it writes twice, or is sized by it, is refused when declared.

**A device with less** (R171). `Caps.max_storage_buffers` and `Caps.texture_formats_tier1` are read from the device. A spec
that needs more is refused by name, once on the error ring, and the frame is drawn without it. On WebGPU's floor of 8
storage buffers and no `texture-formats-tier1` that is some of many lights' and global illumination's kernels and the
field's merge; the virtual maps run anywhere.

**What a new object holds.** A persistent buffer's words (`Start`) are written before its first use and again when it is made
again (a new device, another size, a frame without it). `is_new` says so until the first work ran on it; `has_before` says
whether the frame before's half of a history resource holds its work. The buffers a spec starts are one state (a list
of what is free, a table of what is taken): when one is new all start again, and `is_new` is true of each. A persistent object is made
for more uses than its first frame has (`KEPT_BUFFER_USES`, `KEPT_TEXTURE_USES`), or a pass that joins later would have it made anew,
empty (K125).

**Room.** The pools hold 224 buffers, 344 textures and 480 bind groups without growing, and the graph 512 resources and
2,048 accesses: what the frame had, and what `kernels::room(4)` counts from the generated tables. `lighting/room.rs` holds
the sums when the crate compiles; `MAX_OWN` stays six.

**The texts are files** (task KT; `kernels/texts.rs`, `core/kernelTexts.ts`). The browser's module holds a marker where a
kernel's text goes, so naming a kernel links none of the four modules' 400 KB: each is `myco_render.<module>.wgsl` beside
the wasm, copied by `build.mjs` and recorded in `hash.json`. The first frame in which a pass of a module would ask for a
pipeline says so (`kernel_texts_wanted`), the host fetches the file once and hands it over (`kernel_text`), on the page
and in the worker alike. Until then the module's passes are left out whole, as while a pipeline compiles, and no key is
asked for, so none fails. A file that does not load, or is not the text the module was built with, is warned of by name
and the module stays off. The text is the instance's: a lost device needs no second fetch. `cargo test` and the
null-device build link the texts. Rust that composes a module of its own from a kernel's parts reads the text through
`kernels::texts::read`, and `there` first.

**The tests** (`render-core/tests`): `pass_chain.rs`, `pass_spec_needs.rs`, `pass_spec_starts.rs`, `kernels.rs` (every kernel
composed, compiled and run on the null device; the virtual maps' marking to finish for two cameras in one pass). The null
device runs no shader: what a kernel works out is held by the TypeScript's twins and by a GPU.

### The virtual shadow maps' pages (task D8b2)

`passes/virtual_shadows/` runs the kernels `vsm.*` up to `finish`, and `min_max`, from the record
[`VirtualShadows`](#record-29-virtualshadows). `frame/virtualShadowRows.ts`, which writes the record, is registered by the
coordinator's switch.

| Chain | Kernels, in order | Runs | Uploads |
|---|---|---|---|
| `vsm.marking.<tier>` | `mark`; `mark_froxels` with volumetric fog | A view each, four at most | `vsm.maps`, `vsm.lights` (the words that changed), `vsm.params` |
| `vsm.pages.<tier>` | `frame_entries` to `finish`; the core's own four (below) | Once a frame | `vsm.casters`, `vsm.bins`, `vsm.mover_ids`, `vsm.dirty`, `vsm.terrain`, `vsm.crowd` (what changed); reads `vsm.counters` back |
| `vsm.min_max.<tier>` | `min_max`; `project` while a light casts | Once a frame, when something made both pools; `project` a view | `vsm.project`: a slot of 256 bytes for the frame and one a view, every frame |

**The parameters.** `vsm.params` slot 0 is the frame's; slot `1 + v` the `v`th view's, whose light rows are `16 v` on, whose
tile masks are the 2 MB at `(1 + v) * 2 MB` of `vsm.tile_masks`, and whose rows run from the top of its targets: its y ray and
its lights' rectangles are the TypeScript's turned over. Light rows 64 to 79 are the frame's lights.

**The rows** (`vsm.maps`): 14 levels of the sun, the finest first, then 96 of the local lights, one a spot light, six a point
light. A row's flags hold for one frame:

| What happened | The sun's rows | A local light's |
|---|---|---|
| Nothing; another resolution | `LIVE` | `LIVE` |
| The camera moved, or cut | `SCROLLED` where the level's window moved a page | `LIVE` while a view gives it a slot |
| The sun turned | `INVALIDATE` on one level at most, the one furthest past its band; on all past 1 degree in a frame | `LIVE` |
| The light moved, turned, was resized | | `INVALIDATE` |
| Off, deleted, out of every view's slots | `RELEASE`, then nothing | `RELEASE`, then nothing |
| The render origin moved | `LIVE`; `INVALIDATE` past 4,096 m from the level's anchor | `LIVE` |
| The pages did not run the frame before; more casters moved than there is room to say | `INVALIDATE` | `INVALIDATE` |

**A tier's buffers are its own**, by the chains' names, so another tier starts from first contents. So do a new device, and a
frame after one that did not ask. The schedule forgets with them (`is_new` of `vsm.page_table`).

**The counters** are never cleared by the CPU: what a frame counted is what they grew by. Eight frames in a row that failed
more than a hundredth of the pages asked for add half a level to both biases, two at most; 120 without a failure take a
quarter back.

**The tests**: `testdata/virtual_shadows/` (the TypeScript's words over 120 frames, written by
`npx vitest run --config native/render/testdata/virtual_shadows/vitest.config.mts` with `MYCO_WRITE_VECTORS=1`),
`passes/virtual_shadows/{vectors,what_moves}.rs`, `tests/kinds_virtual_shadows.rs`.

### The virtual shadow maps' casters and page raster (task D8b3a)

The rows of `vsm.casters` (28 words: `kernels::vsm::layout::caster`), in this order:

| Rows | Whose | Written by | `GEOMETRY` |
|---|---|---|---|
| 0 up to `Capacities.casters` | The casters stage's (table 11), a row a casting instance and submesh, at its id | The CPU, when it changed | The entry of the casters pass, counted from the pass's base; with `CLUSTERS`, the first node of its model's hierarchy |
| then 24,576 at most, with terrains | A terrain's patches, a row a patch of each quadtree level some sun level's texel asks for | The CPU, when it changed | The patch's record in `vsm.terrain` |
| then to 65,536 | The crowds' agents, in the frame's order | `place_crowds`, each frame | The agent; its crowd bin from bit 16 |

**A row's levels** (`MIN_LEVEL`, `CASTER_LEVELS`): the least sun level it draws into, the level past its last from bit 8 (0:
every coarser one), and bit 16 for "no local map takes it". A block's proxy has its least level by the texel, a terrain's
patches both.

**Two flags the TypeScript has no use for.** `CASTER_FLAGS.CLUSTERS` (64): the row is cut by its clusters. `ENTRY_FLAGS.COARSE`
(`0x400000`): the page holds a cluster coarser than its texel, for the finer ones were not in memory; `refresh` draws it
again when the store changes.

**A pair of a cluster** has the cluster in `POOL`: bit 0 the pool, bit 1 set, the cluster from bit 2. A row's own pair has no bit
1, and draws nothing where the row has `CLUSTERS`.

**The core's own kernels** (`shaders/virtual_shadows/`), in the chain `vsm.pages.<tier>`:

| Kernel | Runs | What it does |
|---|---|---|
| `crowds.wgsl` | First, with a casting crowd: two dispatches | The agents' rows; the boxes of the pages under them, of a grid of 32 by 32 cells |
| `clusters_refresh.wgsl` | After `invalidate`, when the clusters' store changed | The pages with `COARSE` are drawn again |
| `clusters_walk.wgsl`, `clusters_cut.wgsl` | After the culls, with a clustered caster | The hierarchy walked for a pair of a row; the clusters whose error is a texel of the page or less |

**Their buffers:**

| Name | Bytes | What it holds |
|---|---|---|
| `vsm.cluster_queue` | 16, and twice the tier's pairs' (2 MB; ultra 4 MB) | The clusters the walk found, a pair each, for the cut |
| `vsm.cluster_size` | 16 | The dispatch of the cut |
| `vsm.terrain` | 1,024, or a power of two times it | The terrains' records and their patches', in the format of the terrain kind's own (`terrain::layout`) |
| `vsm.crowd` | 2,592 | The first camera's place, the first row, the rows there are, then for each bin of the crowds' plan its row of `vsm.bins` and its flags |

**The raster** (`raster.rs`) is two render passes a frame, `virtualShadows/raster/still` and `.../moving`, one a pool, for all
the views. The first clears the pages of the list `RENDER` by a quad each and draws the still bins; the second copies the
pages of `COMPOSE` and draws the movers'. All draws are indirect (`vsm.quad_args`, `vsm.draw_args`) with a first instance
of 0; a bin's first pair is its row's `START`. The vertex stage binds eight storage buffers at most, WebGPU's floor. A
triangle is held to its page by `discard`. There is **no depth bias**: the receiver is moved by its page's texel where it
is read (`project.ts`).

**How many pages a frame draws** is `pages_per_frame`, or fewer where their pairs would not fit (`pressure.rs`, `Pace`): what
the frames before counted, a page. A page a pair of which had no room is not `VALID`: a coarser level is read and it is
drawn again.

**Not among the casters**: a terrain's details (grass cards, scattered meshes), which cast in the cascades alone.

**The tests**: `tests/virtual_shadow_{casters,clusters,terrain,crowds}.rs`, `src/engine/render/vsm/rules.test.ts`.

### The virtual shadow maps' masks and lookups (task D8b3b)

**Which lights** (`virtual_shadows/served.rs`). A frame that drew the pages, with every pipeline of theirs and the masks'
ready, offers the main sun and its local lights; the next frame's shadow plan leaves them out of the cascades and the local
maps, whose textures the graph then lets go. So a light has the map it had until the pages can be read, and has it back in
the frame after they cannot (another tier or device, a frame that does not ask, a page that failed). Of more local lights than
a view's 16 slots, those that hold a slot in every view that sees them are offered. A second sun keeps its cascades.

**A light's `shadow`** is `0x8000`, for a local light with its place in `shadow_pages.lights`.

| Who draws | Where a served light's shadow is |
|---|---|
| An opaque surface of a camera (the first four, the main one first) | The masks |
| A blended surface | The pages, one bilinear compare |
| A froxel of the fog | The pages, as wide as a froxel |
| A probe's face, a mirror, a fifth camera | The pages the four cameras asked for, or a coarser level: they mark none |

In a World where some lights have maps of their own a probe's face and a mirror bind the pages, so those lights light them
without a shadow. A camera's pass binds the maps.

**The masks** (`masks.rs`). `project` writes `vsm.mask` (`rgba8unorm`, the sun) and `vsm.local_mask` (`rg32uint`, 4 bits a slot),
a texel a pixel, a set of targets. A full-screen pass a set packs them into `screen_light`: a channel is a whole number up to
2,047, which half a float holds exactly, of 4 bits of an even slot, 4 of the odd slot after it and 3 of the sun's 12. One
layer has the sun and the slots 0 to 7; the slots 8 to 15 have a second when more than eight lights cast.

**The uniform `vsm.receivers`** (`render_shader::lighting::pages`): the sun's levels, the pools' columns and the biases (48
bytes), 96 lights of 32 bytes, 110 maps of 128, and the frame's list of composed pages (4,128), which is copied on the device from
`vsm.lists` and `vsm.items` each frame. The rest is sent when it changed.

| Tier | Pools | Page table | Masks at 1920 × 1080 | A second layer |
|---|---|---|---|---|
| Medium | 24 MiB | 18.6 MB | 24.9 MB and a layer of `screen_light`, 16.6 | 16.6 MB |
| High | 80 MiB | 18.6 MB | the same | the same |
| Ultra | 160 MiB | 18.6 MB | the same | the same |

**The tests**: `render-shader/tests/shadow_pages.rs` (the lookups and the masks' layers run on the CPU, over pages drawn there),
`render-core/tests/virtual_shadow_receivers.rs` (which shadow each light has and who reads it, on the null device).
