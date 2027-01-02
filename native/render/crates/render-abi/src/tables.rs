//! The render family's tables and records (api-and-models.md sections 3.3 and 4.1; the proof's are `proof-layouts.md`
//! section 2, as amended by rulings R34 and R38 to R45, "ABI revision 1"): every table has an id and is declared with
//! `wire_columns!`; every record has an opcode kind and is declared with `wire_record!`; the flag bits are `wire_flags!`
//! modules. [`FAMILY`] lists them all, in declaration order, for the generator and for [`crate::ABI_VERSION`].
//!
//! **Revision 2** (proof task P3b; `proof-layouts.md`, the lines marked "(rev 2)") only adds: `Drawable.caster_batch`,
//! `Batch.fade_batch` and `Batch.material_count` after their tables' last columns, and the flag bits
//! `drawable_flags::CLUSTERED`, `batch_flags::IMPOSTOR` and `caster_flags::CLUSTERED`. No column or field of revision
//! 1 changed its name, type, place or index.
//!
//! **Revision 3** (proof task P7b, rulings R48 to R51; `proof-layouts.md`, the lines marked "(rev 3)") only adds, for the
//! cascade pass the core draws: `CascadeView.light_dir` and `PlanSummary.pass_us` after their last column and field;
//! the flag bits `cascade_flags::DEPTH_CLAMP` and `FLIP_Y`, and `material_flags::ALPHA_CLAMP_U`, `ALPHA_CLAMP_V` and
//! `ALPHA_NEAREST`; the flag set [`caster_key`]; the constants `STATUS_NOT_READY`, `MESH_VERTEX_LAYOUT_*`,
//! `SEAM_CASCADES_*`, `PASS_NAME_CASCADES_*` and `IMPORT_SLOT_ALPHA_FIRST`; and the GPU-side structs of [`gpu`], which
//! are the shader's and no part of the boundary's hash.
//!
//! **Revision 4** (proof task P5d) only adds `Instance.inst_from` and `Instance.inst_run` after the instance streams'
//! last column, and the constants `INST_NEW` and `INST_WRITTEN`: which entries of a changed range are new to it and
//! which hold the values they had, so the adapter rewrites only the others.
//!
//! **Revision 5** (proof task P7e) only adds `batch_flags::HOST_CASTS`.
//!
//! **Revision 6** (stage (b), task B1 with the plan's seam T1; `api-and-models.md` sections 3.3, 3.5, 3.6 and 4.5) is
//! declared whole, so the tasks after it (B9, B11, B16, B17, B20) read it and never edit this crate:
//!
//! - B1's tables, after table 13: [`Light`] (14), [`Probe`] (15), [`FogVolume`] (16, the environment's table of many
//!   rows), the overlay's two lists [`OverlayVertex`] (17) and [`OverlayRange`] (18); the environment's one-of values
//!   (sky, image-based light, fog), the tier values and the frame's other constants in [`FrameSettings`]'s reserved
//!   words; the view request [`ViewRequest`] that `plan_views` reads, and six columns after the view table's last that
//!   `planFrame()`'s output needs; the ring records the proof did not have ([`Readback`], [`AssetReady`],
//!   [`DeviceLost`], [`DeviceRestored`]); the capacities of the new tables after [`Capacities`]' last field; and
//!   `rows_live_high` after [`Diagnostics`]' last field, for the table ids from 16.
//! - Section 4.5's rows for B17 and B20: `packet_flags::MERGED`, `Diagnostics.packets_dropped` and `packets_merged`
//!   (two of its six reserved words), `Capacities.import_slots` (the first of its two reserved words),
//!   `Material.alpha_texture` renamed `alpha_slot`, `IMPORT_SLOT_ALPHA_FIRST` retired from [`CONSTS`], and the export
//!   `seam_texture_release` (`exports.rs`). A field nobody fills yet is zero and its documentation names the task that
//!   fills it.
//!
//! Every column, field and bit of revision 5 keeps its name, type, place and index, but `Material.alpha_texture`,
//! renamed because its meaning changes (section 4.5's rule). Records that grew ([`Capacities`], [`Diagnostics`]) grew
//! after their last field, as [`PlanSummary`] did in revision 3.
//!
//! **Revision 7** (seam T10, before wave 4; the whole list, with each addition's meaning, is
//! `docs/plans/2026-12-render-core-stages-rev7.md`) only adds:
//!
//! - `api-and-models.md` section 4.5's group call: the pass columns `target_slot`, `target_layer`, `source_slot`,
//!   `source_layer`, `load_mask` and `group` after the pass table's last, pass kinds 3 to 6, `cascade_flags::LOCAL_SPOT`
//!   and `LOCAL_POINT` with `CascadeView.light_pos`, `Diagnostics.seams_last_frame` and `group_passes_left_last_frame`
//!   (two of its four reserved words), `STATUS_PARTIAL`, `GROUP_DEPTH`, and the exports `execute_group` and
//!   `seam_masks_ptr` (`exports.rs`);
//! - the stages' switches (`frame_flags::LOD_SELECT`, `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`) and inputs: the LOD group
//!   table [`LodGroup`] (19) with `Capacities.lod_groups`, the per-view list [`ViewParams`] (20), the drawable's
//!   `occlusion_role` and `occluder` and `drawable_flags::BOUNDS_PENDING`, `view_flags::TRANSIENT` and `OCCLUDE`, the
//!   tier values in `FrameSettings`' reserved words, the light's `shadow_caster_budget` and `light_flags::SHADOW_*`;
//! - what the page-side tasks listed: `view_flags::SCENE_POST`, the overlay's counts, `Diagnostics.shaders_made`,
//!   `Capacities.palette_joints`, `PlanSummary.stage_us_more`, the records [`OccluderGeometry`] and [`Occluder`], and
//!   the exports that read the stages' outputs.
//!
//! Every column, field and bit of revision 6 keeps its name, type, place and index; records grew after their last
//! field or into their reserved words ([`FrameSettings`] keeps its 520 bytes).
//!
//! **Revision 8** (task C16 of the core frame, `core-frame.md` section 5.2; `layouts.md` section 9 lists it whole)
//! only adds, so that nothing of the core frame's f1 needs another revision:
//!
//! - the view's `prev_view_projection`, `viewport`, `prev_jitter`, `origin_shift`, `geometry_targets` and
//!   `present_surface` after the view table's last column, with `ViewRequest.present_surface` and `geometry_targets`
//!   after its last field (which `plan_views` copies); pass kind 7 [`pass_kind::GEOMETRY`]; the flag sets
//!   [`geometry_targets`] and [`load_mask`] (revision 7's column, named);
//! - the material's surface (base colour, metallic, roughness, normal scale, emissive, four texture handles of the
//!   core's texture table, the UV transform, the samplers, `surface_flags` with `CORE_COMPOSES`, the geometry flags,
//!   the reactive mask) after the material table's last column, with [`surface_flags`], [`material_sampler`],
//!   [`material_texture`] and [`MATERIAL_SAMPLER_BITS`]; the view request's `target_slots` of the first form is not
//!   carried (the frame graph owns its targets);
//! - the build log's collected items: `FrameSettings.palette_bytes` (one of its reserved words), the queries' four
//!   records ([`QueryRay`], [`RayHit`], [`QueryRect`], [`DownGrid`]) with their own block (`query_args_ptr`,
//!   [`QUERY_ARGS_BYTES`]), `Diagnostics.pipeline_fallback_draws` and `pipeline_skipped_draws` (its last two reserved
//!   words), [`mesh_residency`], and the draw log's record [`DrawLogEntry`] with [`draw_log_flags`];
//! - the frame's [`frame_flags::CORE_FRAME`] and the core frame's pass names ([`pass_name`]).
//!
//! Gap G9's LOD seed is not carried (ruling R70). Every column, field and bit of revision 7 keeps its name, type,
//! place and index.
//!
//! **Revision 9** (the core frame's wave 3, `docs/plans/2026-12-core-frame-wave3.md`; `layouts.md` section 10 lists it
//! whole) only adds: the view's `tone_curve` and `exposure` (the view table's last two columns: it now has 32, the most
//! a packet section names) with [`tone_curve`]; the material's `uv_rotation`; the vertex layouts with a colour
//! (`MESH_VERTEX_LAYOUT_*` 4 to 7, [`mesh_vertex_layout::has_color`]); the LOD group's `level` and `hidden`, the LOD
//! stage's answer a group for the host, with [`hidden`]; the draw log's `DrawLogEntry.viewport` and `scissor` with
//! their bits `draw_log_flags::VIEWPORT_SET` and `SCISSOR_SET` (the record grows from 40 bytes to 80); the material
//! textures' `TEXTURE_FORMAT_*` and `TEXTURE_GENERATE_MIPS` ([`texture_format`]) and the exports `texture_stage` and
//! `texture_free`; the sampler bit `material_sampler::MIRROR`. `Diagnostics.shaders_made` (revision 7's) is filled from it
//! on. Every column, field and bit of revision 8 keeps its name, type, place and index.
//!
//! **Revision 10** (milestone CM2's seam S0a, `docs/plans/2026-12-core-frame-cm2.md`, rulings R78 to R82; `layouts.md`
//! section 11 lists it whole) only adds, for the core frame's shadow maps:
//!
//! - **Who writes the shadow rows** (ruling R79): the pass table's and the cascade view table's columns are written by
//!   both sides (`Writer::Both`). On a frame without `frame_flags::CORE_FRAME` (the hybrid frame) TypeScript writes
//!   every row as before. On a frame with it, TypeScript writes the view and geometry rows (kinds 0 and 7) from row 0,
//!   `FrameSettings.pass_count` of them, and no cascade view row (`FrameSettings.cascade_count` 0); the core's plan
//!   (task F8) appends the casters' row (kind 1) and the shadow rows (kinds 2 to 6) after them and writes the cascade
//!   view rows from row 0. [`PlanSummary`]'s `pass_count` and its new `cascade_count` give the rows the frame holds,
//!   whoever wrote them. The pass's new `graph_target` says which of the core frame's shadow targets a shadow row draws
//!   into, saves or restores (0 on the hybrid frame: `target_slot` is an import slot there, as before), and
//!   `target_layer` and `source_layer` are that target's layers; [`shadow_target`] names the values.
//! - `CascadeView.split`: each cascade's near and far distance in the view space of the view the cascades follow.
//! - The tier's shadow values F8 needs that no table carried: `FrameSettings.shadow_map_log2`, `shadow_cascades`,
//!   `cascaded_lights`, `cascade_lambda`, `cascade_blend` and `shadow_caster_threshold`, `tier_flags::SOFT_SHADOWS`,
//!   and the lighting writer's choice of the cascaded lights, `light_flags::CASCADED`; revision 6's reserved byte is
//!   named `max_frames_in_flight` (W4′).
//! - The pass names the core frame's shadow maps are timed under (`PASS_NAME_SHADOW_FIRST`, `PASS_NAME_SHADOW_MOST`:
//!   `shadow<i>`, as Babylon's frame graph names each light's task), and the limits `CASCADES_MOST` and
//!   `CASCADED_LIGHTS_MOST`.
//!
//! Every column, field and bit of revision 9 keeps its name, type, place and index; the pass and cascade view tables'
//! columns change only their writer, `FrameSettings` keeps its 520 bytes, and [`PlanSummary`] grows after its last
//! field.
//!
//! **Revision 11** (milestone CM3's seam S0a, `docs/plans/2026-12-core-frame-cm3.md`, rulings R93 to R106;
//! `layouts.md` section 12 lists it whole, with the task that reads each addition) only adds, so that the object
//! kinds' tasks never change the layout in parallel:
//!
//! - **Meshes of several streams:** `Mesh.streams` ([`mesh_streams`]: tangent, second UV set, colour, joints and
//!   weights of 4 or 8, morph deltas), `Mesh.morph_targets`, `Mesh.cluster_model` and the core's `Mesh.gpu_streams`.
//! - **Skinning and morphs** (R93): the skin instance table [`SkinInstance`] (21) with the core's output stream
//!   ([`SKIN_OUTPUT_STRIDE`]) and the morph weight list [`MorphWeight`] (22); `Drawable.skin_mesh_instance` names a row.
//! - **Static blocks and HLOD proxies:** [`StaticBlock`] (23), `Drawable.block` (the drawable table's 32nd column),
//!   [`occlusion_role::PROXY`].
//! - **Clusters:** [`ClusterModel`] (24) and [`ClusterPage`] (25), whose core columns carry the streaming's answers.
//! - **Crowds:** [`CrowdArchetype`] (26) and the agent list [`CrowdAgent`] (27), [`crowd_lod`].
//! - **Terrain:** [`Terrain`] (28), the patch list [`TerrainPatch`] (29), [`TerrainDetail`] (30), the details' wind in
//!   `FrameSettings`.
//! - **GPU culling:** `frame_flags::GPU_CULLING`, `batch_flags::INDIRECT`.
//! - **Materials:** `Material.shading_model` ([`shading_model`], the impostor card's among them) and
//!   `shading_params`, `surface_flags::HASHED_ALPHA`; the lightmap table [`Lightmap`] (31) with `Batch.lightmap`.
//! - The kinds' pass names (`pass_name::SKIN` to `HAIR_PREPASS`, 80 to 90), `Diagnostics`' kind counters (appended),
//!   the new tables' `Capacities` (appended) and the lists' counts in `FrameSettings`' reserved words.
//!
//! Every column, field and bit of revision 10 keeps its name, type, place and index; `FrameSettings` keeps its 520
//! bytes; `Capacities` and `Diagnostics` grow after their last field. Every new capacity is 0 until a kind's writer
//! raises it, so a frame of revision 10 draws as it did.
//!
//! **Revision 12** (milestone CM3's seam S0g, before wave 2 branches, `docs/plans/2026-12-core-frame-cm3.md`;
//! `layouts.md` section 13 lists it whole, with what was audited and left out) only adds, so that waves 2 and 3
//! change no layout:
//!
//! - **A material's shader words:** `Material.shader` (the material's shader id, 0 the built-in `lit`),
//!   `Material.keywords` and `Material.features` (64 bits each, two `u32`, the low word first): with revision 11's
//!   `shading_model` they are what the composer's key (`render_shader::key::ShaderKey`) holds beyond the pass's own
//!   template bits (tasks D6, D5a, D18′, D22).
//! - **A material's own values and textures**, the design's `valuesOffset`, `valuesSize` and `textures[16]`:
//!   `Material.values`, `textures` (eight more, the first the ambient occlusion map, `material_texture::OCCLUSION`)
//!   and `texture_samplers`. The material table is full (32 columns). `surface_flags::NORMAL_MAP_OBJECT_SPACE`
//!   (task D24b's proxies).
//! - **The frame's texture filtering:** `FrameSettings.texture_anisotropy` and `texture_mip_bias` (two of its
//!   reserved words): a tier's and the project's value, so not material columns.
//! - **The host's passes:** the record `pass_declare` reads ([`pass_record`]: its version, its words, their values
//!   and its limits; task D8a's, whose bytes are unchanged) and the key range the host's passes' pipelines are in
//!   ([`KEY_RANGE_HOST`]).
//! - **Counters:** `Diagnostics.errors_reported`, `readbacks_dropped`, `dispatches_refused` and `host_refusals` in
//!   revision 11's four reserved words, and four reserved words appended; `draw_log_flags::INDIRECT`.
//!
//! Every column, field and bit of revision 11 keeps its name, type, place and index, but `Diagnostics.reserved_kinds`,
//! whose four words are named and which is now the record's new last four; `Diagnostics` grows after its last field
//! and `FrameSettings` keeps its 520 bytes.
//! A row of revision 11 has shader 0 and no keyword or feature, and draws as it did.
//!
//! **Revision 13** (milestone CM3's seam S0j, wave 3's step 3, `docs/plans/2026-12-core-frame-cm3-wave3-briefs.md`;
//! `layouts.md` section 24 lists it whole) only adds: what wave 3's terrain tasks found the terrain's tables short of
//! (the review's K34 and K35, `layouts.md` sections 20 and 23).
//!
//! - **A terrain's matrix and its material row:** `Terrain.world` (its node's whole matrix: place, turn and scale)
//!   and `Terrain.material` (the material row its maps are bound in, which the core found by scanning the material
//!   table).
//! - **A patch in its terrain's own space:** `TerrainPatch.corner`. A turned terrain's patch has no corner in the
//!   world's x and z alone.
//! - **A detail row's own columns:** `TerrainDetail.first_instance`, `sway`, `density`, `mesh_height` and
//!   `material_count`, which rode in `healthy`'s fourth lane and in a head slot of the instances' buffer.
//!
//! Every column of revision 12 keeps its name, type, place and index. Two are **retired**, because the meaning they
//! had cannot hold a turn: `Terrain.origin` and `TerrainPatch.origin` are read by nothing and written 0 (`world` and
//! `corner` say it).
//!
//! **Revision 14** (milestone CM3's seam S0k, wave 4, `docs/plans/2026-12-core-frame-cm3-wave4-briefs.md`;
//! `layouts.md` section 25 lists it whole) only adds, in two records; no table changes.
//!
//! - **A fade clock of its own:** `FrameSettings.fade_time` (two of its reserved words; the review's K68). The LOD
//!   stage's crossfades advance by it and nothing else reads it. `time` stays the game's clock (scaled, standing
//!   still while the game is paused), which the shaders and the details' wind read: a crossfade that ran on it
//!   stopped with the game and ran twice as fast at a time scale of 2.
//! - **What the core holds, named:** `Diagnostics.meshes_held` and `textures_live`, the words 2 and 3 of
//!   `reserved_kinds` that wave 3's fix round gave those counts (K63), where they were; and `buffers_live`,
//!   appended: the host's buffers, which the wasm instance holds and no spare word was left for.
//! - Amended in place before anything shipped it: the bit `terrain_detail_flags::KEEPS_NORMALS` (K77).
//!
//! Every field of revision 13 keeps its name, place and meaning; `FrameSettings.reserved` is two words shorter and
//! `Diagnostics.reserved_kinds` is its first two words (the clusters' shadow counters, ruling R141, read by index as
//! before). `FrameSettings` keeps its 520 bytes; `Diagnostics` grows by a word after its last field.
//!
//! **Revision 15** (milestone CM4's task S2, `docs/plans/2026-12-core-frame-cm4.md`; `layouts.md` section 26 lists it
//! whole, with the TypeScript source of every field) adds what milestone CM4's lighting writes across the boundary.
//! Nothing reads it yet: a consumer comes with its own task, and a host that writes none of it writes zeros, each of
//! which says "off".
//!
//! - **The decal table** ([`Decal`], id 32) and its count, `Capacities.decals`; `Diagnostics.rows_live_top` counts the
//!   live rows of the tables from id 32.
//! - **The probe's capture:** `Probe.capture_slot`, `resolution` and `prefilter_version`.
//! - **The frame's:** `tier_flags` is a `u16` with bits for ambient occlusion, virtual shadows and global illumination;
//!   `environment_image` and `environment_prefilter_version`, with `environment_flags::STUDIO`; `cookie_atlas_size`;
//!   and `frame_record_bytes`, the bytes of the frame records that follow the settings.
//! - **The frame records** ([`SkyValues`], [`CloudValues`], [`AmbientOcclusion`], [`VirtualShadows`],
//!   [`GlobalIllumination`]): values there is one of, that a frame with no sky or no such effect does not send. How they
//!   follow the settings is `FrameSettings.frame_record_bytes`'s text.
//! - **The light atlases' records:** [`CookieRect`] and [`IesProfile`], which `Light.cookie` and `Light.ies` name.
//! - **Texture formats and kinds** for `texture_alloc`'s `fmt` ([`texture_format`], [`texture_kind`]), refused until
//!   the core's texture table takes them.
//! - `batch_flags::REFUSES_DECALS` (the review's K76): the drawable's flags and columns are full.
//! - `FrameSettings.many_lights`: the quality the sampled lights run at.
//! - Names for the clusters' two shadow counters, `Diagnostics.cluster_shadow_instances` and
//!   `cluster_shadow_layers`, where they were the last two words of `reserved_kinds`.
//! - `Diagnostics.environment_settled` (task D13a, amended in place): which environment image is shown.
//! - `Diagnostics.probe_capture` (task D13b, amended in place): how far a reflection probe's picture is.
//! - **The distance field's content** (seam S4, amended in place): the field instance table ([`FieldInstance`], id 33)
//!   and its count, `Capacities.field_instances`; `Mesh.field_shape`; and the record [`MeshField`] (33), which names a
//!   mesh's voxels.
//!
//! Every table's columns, and every field but one, keep the name, type and place revision 14 gave them. The one is
//! `FrameSettings.tier_flags`: a `u16` cannot stand at its odd offset 253, so it moved to 258, in what were reserved
//! bytes, and 253 holds `many_lights`, the quality the lights are sampled at.
//!
//! **Every table is held by the scene** (seam T3 gave it tables 14 to 18, revision 7 adds 19 and 20): its memory is
//! the scene module's, sized by `frame_begin` from the capacities (R38).
//!
//! **Row tables and lists** (R39). Tables 1 to 5 (drawable, batch, mesh, submesh, material) and 7 to 9 (view, pass,
//! cascade view) are row tables: the hidden `dirty` and `gen` columns come first, so their declared columns count from
//! 2. Tables 6 (view inputs), 10 (pass ranges), 11 (casters), 12 (moved) and 13 (instances) are lists, rewritten whole
//! each frame by one writer: no hidden column, no dirty group, no log, and their columns count from 0. The scene
//! module owns the memory of all thirteen (R38).
//!
//! **Worked examples: [`Drawable`], [`Capacities`], [`FrameSettings`] and [`PlanSummary`].** The other tables and
//! records were transcribed from `proof-layouts.md` by task P2-L1, in the examples' style (a doc line, the heat, the
//! writer, the loops that read it, the dirty group, the alignment). Adding a column or field changes `ABI_VERSION`,
//! which is the point.
//!
//! **Layout of a table**: the generated accessor (`Drawable::from_block`) and the TypeScript `makeViews` follow
//! `myco_wire::columns` ("the layout rule"). Declaration order is memory order: keep the columns a loop reads together
//! next to each other, hot ones first.
//!
//! **Matrices** are 16 `f32`, column-major, translation at `[12..14]`, left-handed, +Y up, +Z forward, relative to the
//! render origin (the TypeScript side's convention).

use myco_wire::{wire_columns, wire_flags, wire_record, AbiDesc, Const, WireRecord};

use crate::{Status, RENDER, RENDER_VERSION};

// ---------------------------------------------------------------------------------------------------------------------
// Flag bits

wire_flags! {
    /// Bits of `Drawable.flags` (`api-and-models.md` section 3.3, `proof-layouts.md` section 2.1).
    pub mod drawable_flags: u16 {
        /// The row holds a drawable.
        LIVE = 0;
        /// Drawn (an invisible row is still live: it keeps its place).
        VISIBLE = 1;
        /// Casts a shadow.
        CAST_SHADOW = 2;
        /// Receives shadows.
        RECEIVE_SHADOW = 3;
        /// Does not move: its matrix is written once.
        STATIC = 4;
        /// Has per-object material values (a batch of one).
        PER_OBJECT = 5;
        /// Picking may return it.
        PICKABLE = 6;
        /// Can crossfade: the batches of its levels have fade variants (`Batch.fade_batch`), which draw its two
        /// levels while a view's `fade` is not 0 (revision 2; the fade value itself is the view inputs').
        FADE = 7;
        /// Has a tint (its `params` tint is used).
        TINT = 8;
        /// Shows its lightmap alone (a debug view).
        LIGHTMAP_DEBUG = 9;
        /// The GPU-culled passes may test it against the depth pyramid.
        OCCLUDABLE = 10;
        /// Its material animates the silhouette, so it is always a moving caster.
        SHADOW_MOVES = 11;
        /// Skinned: its palette is read.
        SKINNED = 12;
        /// Negative determinant. The core writes it into the caster row; TypeScript does not set it here.
        MIRRORED = 13;
        /// Has a cluster instance (revision 2): a view pass flagged `clusters` draws its clusters instead of the
        /// mesh levels of its batches, and lists it only where its level's batch is the impostor's.
        CLUSTERED = 14;
        /// Revision 7. Its bounds are not known yet (`RendererBounds.hasLocal` is false: its model has not loaded):
        /// the core's occlusion neither occludes with it nor tests it. Clear: known, the occlusion stage's default.
        BOUNDS_PENDING = 15;
    }
}

wire_flags! {
    /// Bits of `FrameSettings.flags` (ADR 0829's switches are bits 1 to 3).
    pub mod frame_flags: u32 {
        /// Treat every live row as written (recovery after a new instance).
        FULL_RESYNC = 0;
        /// `Graphics.renderCore.extraction` (ADR 0829).
        EXTRACTION = 1;
        /// `Graphics.renderCore.casterFeed`.
        CASTER_FEED = 2;
        /// `Graphics.renderCore.cascades`.
        CASCADES = 3;
        /// Revision 6. The editor's scene view draws this frame (`RenderPolicy.sceneView`; `planFrame()`'s
        /// `sceneView`): `plan_views` gives the first canvas view the scene view's post settings and backdrop.
        SCENE_VIEW = 4;
        /// Revision 6. The renderer has an editor overlay to draw (`planFrame()`'s `overlay`): the first canvas view
        /// carries it, and the game's screen UI goes after that view instead of after the last.
        OVERLAY = 5;
        /// Revision 7. The core selects each view's LOD levels (`render_core::lod`): from the LOD group table (19),
        /// the view rows with their `ViewParams` (20) and the tier values here. Clear: the host's levels in the view
        /// inputs, as in the proof.
        LOD_SELECT = 6;
        /// Revision 7. The core finds each view's occluded drawables (`render_core::occlusion`), from the drawables'
        /// `occlusion_role` and `occluder`, the views flagged `OCCLUDE`, the tier values here and the occluders
        /// `occlusion_occluder` declared. Clear: nothing occluded by the core.
        OCCLUSION = 7;
        /// Revision 7. The core builds each view's light lists, cluster grid, fog volumes and probes
        /// (`render_core::lights`) from tables 14 to 16. Clear: none.
        LIGHTS = 8;
        /// Revision 7. The core lists the shadowed local lights' casters a face (`render_core::casters`' local
        /// lists), from the light table's `SHADOW_*` bits and `shadow_caster_budget`. Read with `LIGHTS` (the lists
        /// need the light stage's run). Clear: none.
        LOCAL_CASTERS = 9;
        /// Revision 8. The frame is the core's own (ADR 0834, `Graphics.renderCore.frame`): `execute_frame` draws it
        /// whole (geometry, colour, tone map, present) and nothing of Babylon's draws in it. Clear: the hybrid frame,
        /// whose host draws and calls the seams or the group.
        CORE_FRAME = 10;
        /// Revision 11 (task F25). The core culls the instances of the batches flagged `batch_flags::GPU_CULLED` on
        /// the GPU, against each view's planes and the depth pyramid of the frame before (ADR 0740,
        /// `render/visibility/gpuCulling.ts`), and draws those flagged `batch_flags::INDIRECT` from the arguments the
        /// cull writes. Read on a core frame only. Clear: every batch's instances are listed on the CPU, as before.
        GPU_CULLING = 11;
    }
}

wire_flags! {
    /// Revision 8. Bits of `View.geometry_targets`: which geometry outputs the view's geometry pass writes (pass kind
    /// 7; `api-and-models.md` section 4.5, from the host's pass plan). Bits 0 to 5 are colour targets. Each has a
    /// fixed location (the geometry template's fragment output and the pass's colour attachment), whatever else is
    /// set: view depth 0, normal 1, velocity 2, reflectivity 3, albedo 4, blur velocity 5 (motion blur's, task D11b′,
    /// when set). The core frame's f1 always writes the first five. A target at location `l` is the pass's
    /// `Pass.load_mask` bit `1 + l` (bit 0 the depth buffer, which the pass always has). `REACTIVE` is no target of
    /// its own: the reactive mask goes into the velocity target's blue.
    pub mod geometry_targets: u16 {
        /// Linear view depth (a colour target beside the depth buffer).
        VIEW_DEPTH = 0;
        /// The shading normal, view space (as Babylon's geometry renderer writes it), and the geometry flags in its
        /// alpha (ADR 0785 section 6.6).
        NORMAL = 1;
        /// Linear (screen-space) velocity.
        VELOCITY = 2;
        /// The motion blur's velocity.
        BLUR_VELOCITY = 3;
        /// Reflectivity, from metal and roughness, as Babylon's geometry renderer writes it.
        REFLECTIVITY = 4;
        /// Albedo.
        ALBEDO = 5;
        /// The reactive mask, in the velocity target's blue (`Material.reactive`); read with `VELOCITY`.
        REACTIVE = 6;
    }
}

wire_flags! {
    /// Revision 8. Bits of `Pass.load_mask` (revision 7's column, named here): bit 0 the depth target, bits 1 to 6 the
    /// colour targets in the pass's order; a bit set loads what the target holds, clear clears it. For a geometry pass
    /// (kind 7) colour target `i` is the output at location `i` (`geometry_targets`' fixed locations: view depth 0,
    /// normal 1, velocity 2, reflectivity 3, albedo 4, blur velocity 5).
    pub mod load_mask: u8 {
        /// The depth target.
        DEPTH = 0;
        /// Colour target 0.
        COLOR_0 = 1;
        /// Colour target 1.
        COLOR_1 = 2;
        /// Colour target 2.
        COLOR_2 = 3;
        /// Colour target 3.
        COLOR_3 = 4;
        /// Colour target 4.
        COLOR_4 = 5;
        /// Colour target 5.
        COLOR_5 = 6;
    }
}

wire_flags! {
    /// Revision 8. Bits of `Material.surface_flags` (`api-and-models.md` section 4.5): what the core frame reads of a
    /// material's surface beside its values.
    pub mod surface_flags: u16 {
        /// The core frame can draw this surface (`core-frame.md` section 5.2, C16): a built-in PBR or unlit surface
        /// with no slot contribution and no shader graph or asset, whose values are the material row's surface
        /// columns. The plan skips a batch whose material slots do not all have it, and counts it (`core-frame.md`
        /// section 2's warning). Clear: the core frame cannot draw it.
        CORE_COMPOSES = 0;
        /// The mesh's vertex colours multiply the base colour's rgb (linear, as Babylon's `VERTEXCOLOR` without
        /// vertex alpha).
        VERTEX_COLOR = 1;
        /// The normal map's green channel points down (DirectX's convention): it is turned round when read (`1 - g`,
        /// the tangent-space y negated).
        NORMAL_MAP_GREEN_DOWN = 2;
        /// A transparent surface that also lays depth first (Babylon's `needDepthPrePass`).
        DEPTH_PREPASS_TRANSPARENT = 3;
        /// Revision 11 (tasks D18′, D3′). The cutout is tested against a hashed threshold instead of `alpha_cutoff`
        /// alone (`render/hashedAlpha.ts`: hair always, and a cutout under TAA), so its edge is dithered.
        HASHED_ALPHA = 4;
        /// Revision 12 (task D24b's HLOD proxies, whose bake writes such an atlas). The normal map holds
        /// object-space normals (`n × 0.5 + 0.5` in rgb), turned by the instance's world matrix, not tangent-space
        /// ones: no tangent frame is read and `NORMAL_MAP_GREEN_DOWN` and `normal_scale` do not apply. Until the
        /// templates read it (a variant bit and its `#ifdef`: D3′), a host withholds such a map, since it would be
        /// read as tangent space.
        NORMAL_MAP_OBJECT_SPACE = 5;
    }
}

wire_flags! {
    /// Revision 8. The bits of one texture's sampler in `Material.sampler`, which holds four of these, one a texture,
    /// `MATERIAL_SAMPLER_BITS` (4) apart, in the order of the `MATERIAL_TEXTURE_*` constants (texture `t` at bits
    /// `4t` to `4t + 3`). All clear: repeated along u and v, filtered between texels and between mip levels.
    pub mod material_sampler: u8 {
        /// Not repeated along u: its edge texel goes on.
        CLAMP_U = 0;
        /// Not repeated along v.
        CLAMP_V = 1;
        /// Read at the nearest texel. Revision 9 reads it as Babylon's point filter: the nearest texel of the nearest
        /// mip level (`NEAREST_NEAREST_MIPNEAREST`); a texture made with one level (`texture_alloc`'s `mips` 1: an
        /// image whose import settings turn mips off) has no other.
        NEAREST = 2;
        /// Revision 9. Repeated mirrored, along the axes not clamped (an image whose import settings say `mirror`).
        MIRROR = 3;
    }
}

wire_flags! {
    /// Revision 8. Bits of `DrawLogEntry.flags`.
    pub mod draw_log_flags: u16 {
        /// An indexed draw: `first` and `count` are indices.
        INDEXED = 0;
        /// With `INDEXED`: the indices are 32-bit; clear, 16-bit.
        INDEX_U32 = 1;
        /// Revision 9. `viewport` holds the viewport the draw was given; clear, the pass's whole target (the
        /// field is not read).
        VIEWPORT_SET = 2;
        /// Revision 9. `scissor` holds the scissor rectangle the draw was given; clear, none (not read).
        SCISSOR_SET = 3;
        /// Revision 12. An indirect draw: the GPU reads its counts from a buffer, so the entry's counts are zero
        /// and say nothing (S0b's note; set by the draw log's writer once a kind draws indirect: task F25).
        INDIRECT = 4;
    }
}

wire_flags! {
    /// Revision 7. Bits of `FrameSettings.tier_flags`: the quality tier's switches the stages read (a `u8` until
    /// revision 15, which gave them a `u16` for the bits past 7).
    pub mod tier_flags: u16 {
        /// `lodCrossfade`: level changes may crossfade (read with `frame_flags::LOD_SELECT`).
        LOD_CROSSFADE = 0;
        /// The tier draws contact shadows (`Light.contactShadows` takes effect).
        CONTACT_SHADOWS = 1;
        /// The tier draws light cookies.
        COOKIES = 2;
        /// The many-lights pass runs (ADR 0785): lights past the shadow maps are traced.
        MANY_LIGHTS = 3;
        /// Revision 10. The tier's `softShadows`: a directional or spot light whose `Light.shadow_filter` is PCSS
        /// filters with PCSS (`render/lights/lightRules.ts`' `shadowFilterFor`); clear, every light with PCF. Read by
        /// task F8 and the colour pass's receiver on a core frame.
        SOFT_SHADOWS = 4;
        /// Revision 15. The tier runs ambient occlusion (`core/graphics.ts`' `postProcessing` with
        /// `ambientOcclusion` not `off`): a view darkens its indirect light where an [`AmbientOcclusion`] record says
        /// how (ruling R163). Not `frame_flags::OCCLUSION`, which is occlusion culling.
        AMBIENT_OCCLUSION = 5;
        /// Revision 15. The tier's shadows are virtual shadow maps (`core/graphics.ts`' `virtualShadows` with
        /// `shadows` `medium` or above, `render/lights/virtualShadowRules.ts`' `virtualShadowTier`), as the frame's
        /// [`VirtualShadows`] record sizes them.
        VIRTUAL_SHADOWS = 6;
        /// Revision 15. Dynamic global illumination runs (`core/graphics.ts`' `globalIllumination` not `off`, in a
        /// scene that does not ask for its bake: `render/gi/giRules.ts`' `giRules`), as the frame's
        /// [`GlobalIllumination`] record sizes it.
        GLOBAL_ILLUMINATION = 7;
    }
}

wire_flags! {
    /// Revision 15. Bits of `Decal.flags` (`render/decals.ts`' `DecalLook` and `DecalBatch`).
    pub mod decal_flags: u16 {
        /// The row holds a decal.
        LIVE = 0;
        /// The decal shows: its component is enabled, its node active and its material loaded. A row that is not
        /// keeps its handle.
        ENABLED = 1;
        /// An alpha decal changes the surface's colour (`DecalLook.affects.albedo`). Unread for the other blends.
        AFFECTS_ALBEDO = 2;
        /// An alpha decal changes the surface's normal (`affects.normal`).
        AFFECTS_NORMAL = 3;
        /// An alpha decal changes the surface's metalness, roughness and ambient occlusion (`affects.mask`).
        AFFECTS_MASK = 4;
        /// The red of its material's metal and roughness texture is ambient occlusion (the built-in decal material's
        /// `DecalLook.maskMap`). Clear: red says nothing, as a material asset's does.
        MASK_OCCLUSION = 5;
    }
}

wire_flags! {
    /// Revision 15 (seam S4). Bits of `FieldInstance.flags`.
    pub mod field_instance_flags: u16 {
        /// The row holds an instance of the distance field.
        LIVE = 0;
        /// It is in the field: its renderer (or terrain) shows and its `distanceField` is on, and an HLOD proxy's opacity
        /// is above 0. A row that is not keeps its handle.
        ENABLED = 1;
        /// A cutout surface: `albedo`'s fourth is its mean coverage, which the field's rays pass through by
        /// (`distanceField/layout.ts`' `INSTANCE_FLAGS.CUTOUT`). Clear: it covers whole, whatever the fourth says.
        CUTOUT = 2;
    }
}

wire_flags! {
    /// Revision 15 (seam S4). Bits of `MeshField.flags` (`models/distanceField/format.ts`' `FIELD_FLAG_*`).
    pub mod mesh_field_flags: u16 {
        /// Some voxels sit behind open or one-sided faces (`FIELD_FLAG_OPEN`).
        OPEN = 0;
        /// Built two-sided: every face a thin sheet (`FIELD_FLAG_TWO_SIDED`).
        TWO_SIDED = 1;
    }
}

wire_flags! {
    /// Revision 15. Bits of `SkyValues.flags` (`sky/skyFormat.ts`' `SkySettings`).
    pub mod sky_flags: u16 {
        /// The World has a procedural sky (its Environment's map is a `*.sky.json`). Clear: the record says nothing.
        LIVE = 0;
        /// `mode` is `gradient`: the three gradient colours, not the atmosphere's integral.
        GRADIENT = 1;
        /// `physicalUnits`: the sky's radiance is in nits (`unit_scale` times the unitless values), its air scatters
        /// more than once and has an ozone layer (ADR 0686, 0727), and its clouds' ambient light is the sky's own
        /// (ADR 0725).
        PHYSICAL = 2;
        /// `lighting.bake`: the sky lights the scene as its environment, baked to a cube of `bake_size` when
        /// `bake_version` changes. Clear: the environment stays the studio room's or the image's.
        BAKE = 3;
    }
}

wire_flags! {
    /// Revision 15. Bits of a layer's `CloudValues.layer_flags` (`sky/skyFormat.ts`' `SkyCloudLayer`).
    pub mod cloud_layer_flags: u8 {
        /// The layer draws (`enabled`).
        ENABLED = 0;
        /// `type` is `volumetric`: a shell between `bottom` and `top`, marched where `CloudValues.view_steps` is not
        /// 0, else drawn flat with its shadow on the sun kept (ADR 0689, 0713). Clear: flat noise on the dome.
        VOLUMETRIC = 1;
    }
}

wire_flags! {
    /// Revision 7. Bits of `LodGroup.flags`.
    pub mod lod_group_flags: u16 {
        /// The row holds a LOD group.
        LIVE = 0;
    }
}

wire_flags! {
    /// Revision 6. Bits of `PacketHeader.flags` (`proof-layouts.md` section 5, `api-and-models.md` section 4.5). Bit 0
    /// is `frame_flags::FULL_RESYNC`'s bit, which the header carried before this set had a name.
    pub mod packet_flags: u32 {
        /// The packet fills the worker whole: every table it carries is a `WHOLE` section.
        FULL_RESYNC = 0;
        /// The packet holds the rows of an unread packet it replaced: their masks OR-ed, the later values kept.
        /// Set by the page's merge, task B17; until it lands no packet has it.
        MERGED = 1;
        /// Revision 12, added by task FX20. The packet is a full resync from a page half this core has taken no packet
        /// of yet (its module died and was made again): its rows are other objects than the ones this core holds at
        /// the same places, whatever their generations, so nothing of theirs is kept (`prev_world` among it). Set by
        /// the page's packet feed (`worker/packetFeed.ts`) until a packet that carried it was applied.
        NEW_PAGE = 2;
    }
}

wire_flags! {
    /// Revision 6. Bits of `FrameSettings.fog_flags`: how the scene's `Fog` component (ADR 0071, 0110, 0675, 0701)
    /// draws. The fog's curve is `FrameSettings.fog_mode`.
    pub mod fog_flags: u8 {
        /// Height fog (ADR 0110) on top of distance fog: `FrameSettings.height_fog`.
        HEIGHT = 0;
        /// The sky fades to the fog colour by `fog_distance[3]` (`Fog.affectsSkybox`).
        AFFECTS_SKYBOX = 1;
        /// `Fog.colorMode` is `lit`: the colour tints the light reaching the fog (ADR 0701).
        LIT = 2;
        /// Volumetric fog (ADR 0675): `FrameSettings.volumetric_fog`, `fog_albedo`, `fog_wind`.
        VOLUMETRIC = 3;
        /// Volumetric fog blends each frame with the last (`Fog.temporal`).
        TEMPORAL = 4;
        /// `Fog.volumetricSampling` is `jittered` or `jitteredSupersampled` (clear: `stable`).
        SAMPLING_JITTERED = 5;
        /// With `SAMPLING_JITTERED`: `jitteredSupersampled`.
        SAMPLING_SUPERSAMPLED = 6;
    }
}

wire_flags! {
    /// Revision 6. Bits of `FrameSettings.environment_flags`: the scene's `Environment` component (ADR 0053, 0112).
    pub mod environment_flags: u8 {
        /// The environment map is drawn as the background (`Environment.skybox`).
        SKYBOX = 0;
        /// Bounced light comes from the bake on every tier (`Environment.indirectLighting` is `baked`).
        BAKED_INDIRECT = 1;
        /// Revision 15. The built-in studio room lights the scene (`render/studioRoom.ts`; a World with no
        /// Environment, or one whose `map` is empty): the core makes, prefilters and projects it itself. Read with
        /// `environment_image` 0; clear with 0, the core has no environment light.
        STUDIO = 2;
    }
}

wire_flags! {
    /// Revision 6. Bits of `Light.flags` (`api-and-models.md` section 3.3, light table).
    pub mod light_flags: u16 {
        /// The row holds a light.
        LIVE = 0;
        /// The light shines (its component is enabled and its node active). A disabled light keeps its row.
        ENABLED = 1;
        /// Casts shadows (`Light.castShadows`).
        CASTS_SHADOWS = 2;
        /// Short screen-space shadows toward the light (`Light.contactShadows`).
        CONTACT_SHADOWS = 3;
        /// The World's sun (`Light.main`, or the brightest directional light when none is flagged).
        MAIN = 4;
        /// Baked into the lightmaps: the bake carries its light, so a lightmapped surface does not add it again.
        BAKED = 5;
        /// Revision 7. Its map is split into still casters and movers this frame (`localShadows.ts`' `split`): its
        /// local caster lists have a still and a moving list a face.
        SHADOW_SPLIT = 6;
        /// Revision 7. Its map draws the scene's cluster casters this frame: the instances drawn through clusters
        /// are left out of its local caster lists.
        SHADOW_CLUSTERS = 7;
        /// Revision 7. It has no local map of Babylon's to list for (a virtual-shadow tier, or traced by the
        /// many-lights pass): no local caster list.
        SHADOW_LEFT = 8;
        /// Revision 10. A directional light that casts through cascades (ADR 0110): the lighting writer's choice, the
        /// first `FrameSettings.cascaded_lights` directional lights that cast and are on, in the World's order
        /// (`babylon/lighting.ts`' `syncLights`), on a tier with more than one cascade and a camera. Clear on a
        /// directional light that casts: one plain map. Read on a core frame by task F8, which gives such a light
        /// `shadow_cascades` cascade view rows (its own `cascade_count` where that is not 0).
        CASCADED = 9;
    }
}

wire_flags! {
    /// Revision 6. Bits of `Probe.flags` (`api-and-models.md` section 3.3, probe table).
    pub mod probe_flags: u16 {
        /// The row holds a probe.
        LIVE = 0;
        /// The probe is in use (its component is enabled and its node active).
        ENABLED = 1;
        /// Reflections are corrected as if the surroundings were the probe's box (ADR 0110).
        BOX_PROJECTION = 2;
        /// The probe captures every frame (`ReflectionProbe.refresh` is `everyFrame`; a planar probe that refreshes
        /// each frame).
        REALTIME = 3;
    }
}

wire_flags! {
    /// Revision 6. Bits of `FogVolume.flags` (ADR 0672, 0712).
    pub mod fog_volume_flags: u16 {
        /// The row holds a fog volume.
        LIVE = 0;
        /// The volume is in use (its component is enabled and its node active).
        ENABLED = 1;
        /// Only in volumetric fog (`FogVolume.volumetricOnly`, ADR 0712): left out where fog is analytic.
        VOLUMETRIC_ONLY = 2;
    }
}

wire_flags! {
    /// Revision 6. Bits of `OverlayVertex.flags` (`api-and-models.md` section 3.3, overlay table).
    pub mod overlay_vertex_flags: u32 {
        /// The vertex's position is in the view's pixels (x right and y down from the top left, z unused) instead of
        /// the origin-relative world: a screen-space guide.
        SCREEN = 0;
    }
}

wire_flags! {
    /// Revision 6. Bits of `OverlayRange.flags`.
    pub mod overlay_range_flags: u8 {
        /// Drawn over everything: no depth test.
        NO_DEPTH_TEST = 0;
        /// Writes no depth.
        NO_DEPTH_WRITE = 1;
        /// Blended by the vertices' alpha (premultiplied: no); clear, alpha is ignored.
        BLEND = 2;
    }
}

wire_flags! {
    /// Revision 6. Bits of `ViewRequest.flags`: what `planFrame()` reads of a camera (`render/framePlan.ts`,
    /// `FrameCamera`) that is not a number.
    pub mod view_request_flags: u16 {
        /// The camera belongs to a node in the editor's edit mode (ADR 0026): it never draws on the canvas.
        EDIT_MODE = 0;
        /// The camera has its own background colour (`ViewRequest.background`); clear, the frame's
        /// `FrameSettings.clear_color`.
        BACKGROUND = 1;
        /// The camera has an enabled `PostProcessing` component (`ViewRequest.post`).
        POST = 2;
        /// A preview inset's request whose own screen UI is ready to draw (`planFrame()`'s `preview.ui`).
        PREVIEW_UI = 3;
        /// The view's projection is jittered a frame (temporal antialiasing or upscaling).
        JITTER = 4;
        /// The view's drawn size follows the dynamic-resolution controller.
        DYNAMIC_RESOLUTION = 5;
    }
}

wire_flags! {
    /// Bits of `PlanSummary.flags`.
    pub mod plan_flags: u32 {
        /// A reserve of this frame's `frame_begin` was refused; the frame is skipped: no stage ran and the lists are empty (R35).
        MEMORY_REFUSED = 0;
        /// This plan treated every live row as written, as `frame_flags::FULL_RESYNC` asked.
        FULL_RESYNC_DONE = 1;
    }
}

wire_flags! {
    /// Bits of `Batch.flags` (`proof-layouts.md` section 2.2).
    pub mod batch_flags: u16 {
        /// The row holds a batch.
        LIVE = 0;
        /// Drawn instanced (thin instances).
        THIN = 1;
        /// Its instances cast shadows.
        CAST_SHADOW = 2;
        /// Its instances receive shadows.
        RECEIVE_SHADOW = 3;
        /// Has a crossfade (its instances carry `inst_fade`).
        FADE = 4;
        /// Has a lightmap (its instances carry `inst_st`).
        LIGHTMAP = 5;
        /// The cluster-mesh variant. Unused in the proof (revision 2: the clusters are not batches; the drawable's
        /// `CLUSTERED` and the pass's `CLUSTERS` say where they draw instead).
        CLUSTERED = 6;
        /// The GPU-culled passes may test it: its material is not blended. A geometry pass (the core's frame) without
        /// `SEEN_ONLY` hands its instances to the core's GPU cull, which tests what the CPU left: an instance the
        /// view does not see (`hidden` not 0) is listed in no geometry pass (ruling R147). A view pass (the hybrid
        /// frame's, drawn by the host) without `SEEN_ONLY` lists its instances the view does not see, too (revision
        /// 2: the host's own GPU cull tests every instance).
        GPU_CULLED = 7;
        /// The batch draws a model's impostor card (revision 2): a `clusters` view pass lists it for a clustered
        /// drawable, whose clusters draw only its mesh levels.
        IMPOSTOR = 8;
        /// The host's own shadow pass draws this batch's casters into the cascades (R58: the cascade feed's mark for a
        /// batch Babylon keeps): a cascade pass (kind 2) lists none of its instances; the casters pass still does.
        HOST_CASTS = 9;
        /// Revision 11 (task F25). With `GPU_CULLED`, on a frame with `frame_flags::GPU_CULLING`: the batch is drawn
        /// indirect, from the arguments the GPU cull writes (one indexed draw's arguments a submesh, its instance count
        /// the cull's), not from a CPU range. Clear: drawn from its range, as before.
        INDIRECT = 10;
        /// Revision 15 (the review's K76). Its renderer takes no decals (`MeshRenderer.receiveDecals` is false), so
        /// its surfaces keep the geometry pass's decal bit clear and it never draws as clusters. A batch's bit
        /// because the drawable's sixteen are taken; a batch that instances several renderers holds those of one
        /// answer alone. Clear: decals are received, as its material says.
        REFUSES_DECALS = 11;
    }
}

wire_flags! {
    /// Bits of `Mesh.flags` (`proof-layouts.md` section 2.3).
    pub mod mesh_flags: u16 {
        /// The row holds a mesh.
        LIVE = 0;
        /// The mesh keeps a CPU copy of its geometry.
        HAS_CPU_COPY = 1;
        /// The mesh is skinned.
        SKINNED = 2;
    }
}

wire_flags! {
    /// Bits of `Submesh.flags` (`proof-layouts.md` section 2.3). The spec names the column but no bits.
    pub mod submesh_flags: u16 {
    }
}

wire_flags! {
    /// Bits of `Material.flags` (`proof-layouts.md` section 2.4).
    pub mod material_flags: u8 {
        /// Drawn from both sides.
        DOUBLE_SIDED = 0;
        /// Has a depth prepass.
        DEPTH_PREPASS = 1;
        /// Its silhouette moves, so it is always a moving caster.
        SHADOW_MOVES = 2;
        /// Casts shadows.
        CASTS = 3;
        /// Revision 3. The alpha texture is not repeated along u: its edge texel goes on.
        ALPHA_CLAMP_U = 4;
        /// Revision 3. The alpha texture is not repeated along v.
        ALPHA_CLAMP_V = 5;
        /// Revision 3. The alpha texture is read at its nearest texel, with no mip levels; clear: filtered between
        /// texels and between mip levels.
        ALPHA_NEAREST = 6;
    }
}

wire_flags! {
    /// Bits of `View.flags` (`proof-layouts.md` section 2.5).
    pub mod view_flags: u16 {
        /// The main view.
        MAIN = 0;
        /// This view's inputs carry `caster_levels`.
        CASTERS = 1;
        /// Revision 6. The game's screen UI draws after this view (`planFrame()`'s `ui: "screen"`).
        UI_SCREEN = 2;
        /// Revision 6. The preview inset's own UI draws after this view (`ui: "preview"`).
        UI_PREVIEW = 3;
        /// Revision 6. The editor overlay draws after this view (at most one view a frame).
        OVERLAY = 4;
        /// Revision 6. The view sees editor-only content (the grid and axes).
        EDITOR_CONTENT = 5;
        /// Revision 6. The projection is orthographic.
        ORTHOGRAPHIC = 6;
        /// Revision 7. The view keeps no LOD hysteresis and no crossfade from frame to frame (a probe face, a
        /// thumbnail). Clear: it does (a camera, the scene view).
        TRANSIENT = 7;
        /// Revision 7. The view asks for the core's occlusion (`VisibilityView.occlusion`, and a perspective
        /// projection).
        OCCLUDE = 8;
        /// Revision 7. The row's `post` is the scene view's post settings (`planFrame()`'s scene post): the host
        /// turns depth of field and motion blur off for it (ADR 0685).
        SCENE_POST = 9;
    }
}

wire_flags! {
    /// Bits of `Pass.flags` (`proof-layouts.md` section 2.6).
    pub mod pass_flags: u16 {
        /// A cascade pass: the cluster-mesh variant, which leaves out the casters flagged `clustered`. A view pass
        /// (revision 2): the view draws clusters, so a `CLUSTERED` drawable is listed only at an impostor level.
        CLUSTERS = 0;
        /// The pass's `GPU_CULLED` ranges are drawn as every other range is, by the mesh kinds, direct. Clear for a
        /// view the GPU culls. On a geometry pass (the core's frame) that is all it says: the core's GPU cull draws
        /// the pass's `GPU_CULLED` ranges, indirect, and an instance not seen (`hidden` not 0) is left out either
        /// way (ruling R147). On a view pass (the hybrid frame's) a pass with it leaves out instances kept but not
        /// seen, and one without lists the unseen instances of `GPU_CULLED` batches too, for the host's GPU cull.
        SEEN_ONLY = 1;
    }
}

wire_flags! {
    /// Bits of `CascadeView.flags` (`proof-layouts.md` section 2.7).
    pub mod cascade_flags: u16 {
        /// Still casters are kept between frames.
        CACHED = 0;
        /// Reverse-Z depth.
        REVERSE_Z = 1;
        /// Revision 3. A caster nearer the light than the cascade's near plane is drawn at depth 0 instead of being
        /// cut away (Babylon's `depthClamp`, which percentage-closer soft shadows turn off).
        DEPTH_CLAMP = 2;
        /// Revision 3. The map is drawn upside down, as Babylon draws every render target on WebGPU: clip y is
        /// negated after `view_projection`, and the winding with it.
        FLIP_Y = 3;
        /// Revision 7. The row is a shadow view of a spot light's map (pass kind 3), not a cascade.
        LOCAL_SPOT = 4;
        /// Revision 7. The row is a shadow view of one face of a point light's map (pass kind 4): depth is the
        /// distance to `light_pos`, over its range.
        LOCAL_POINT = 5;
    }
}

wire_flags! {
    /// Bits of `PassRange.flags` (`proof-layouts.md` section 3.2).
    pub mod range_flags: u16 {
        /// The range's instances or their values differ from last frame, so the adapter uploads.
        CHANGED = 0;
    }
}

wire_flags! {
    /// Bits of `Caster.flags` (`proof-layouts.md` section 3.3).
    pub mod caster_flags: u16 {
        /// Moved this frame (in the log with TRANSFORM).
        MOVED = 0;
        /// Moved within `settle_frames`, skinned, fading or `shadow_moves`.
        MOVING = 1;
        /// Negative determinant.
        MIRRORED = 2;
        /// Hidden.
        HIDDEN = 3;
        /// Has a cutout.
        CUTOUT = 4;
        /// A view pass drew the instance through its clusters this frame (revision 2): a cascade pass flagged
        /// `clusters` leaves the row out, every other shadow map draws it.
        CLUSTERED = 5;
    }
}

wire_flags! {
    /// Revision 3. Bits of a caster pipeline's key (`proof-layouts.md` section 6): what `pipeline_request` takes, one
    /// `u32` a key, to have the cascade pass's pipelines made before a frame needs them. The pass works out the same
    /// key for each draw.
    pub mod caster_key: u32 {
        /// The mesh's vertices have a normal (its `vertex_layout`): where the cascade has a normal bias they move
        /// against it.
        NORMAL = 0;
        /// The mesh's vertices have a UV set (its `vertex_layout`), read only with `CUTOUT`.
        UV = 1;
        /// The cascade's `DEPTH_CLAMP`: the fragment stage writes the depth.
        CLAMP = 2;
        /// The material is a cutout with an alpha texture: fragments under its cutoff are discarded.
        CUTOUT = 3;
        /// The batch crossfades: each instance discards its share of a 4 by 4 Bayer pattern.
        FADE = 4;
        /// Back faces are drawn too (the material's `DOUBLE_SIDED`).
        DOUBLE_SIDED = 5;
        /// The draw is of instances whose matrix mirrors (a negative determinant): the winding is turned. Not with
        /// `DOUBLE_SIDED`, which culls nothing.
        MIRRORED = 6;
        /// The cascade's `FLIP_Y`.
        FLIP_Y = 7;
        /// The range holds instances of both handednesses and is drawn twice: this draw takes only its own
        /// (`MIRRORED` says which) and leaves the others out in the vertex stage.
        SPLIT = 8;
    }
}

wire_flags! {
    /// Bits of `PacketSection.flags` (`proof-layouts.md` section 5).
    pub mod section_flags: u32 {
        /// The section carries the whole table, every row and every column, and no row indices or dirty bytes: a list,
        /// the view, pass and cascade rows and the settings, which are rewritten each frame.
        WHOLE = 0;
    }
}

// Revision 11 (milestone CM3's seam S0a, `layouts.md` section 12): the flag sets of the object kinds' tables.

wire_flags! {
    /// Revision 11 (tasks D24, D14, D3′). Bits of `Mesh.streams`: the vertex streams a mesh has **beside** the one
    /// interleaved stream its `vertex_layout` names, each its own stream in the mesh's bytes (`mesh_alloc`), after the
    /// interleaved vertices and in this bit order, `vertex_count` entries each, 4-byte aligned ([`mesh_stream_bytes`]
    /// gives a stream's bytes a vertex). As the importer writes them (`models/animation/skinWeights.ts`,
    /// `skinData.ts`): a tangent is four `f32` (xyz and the handedness in w), a second UV set two `f32`, a colour four
    /// `f32` (linear rgba), joints `u16` and weights `f32` (normalised). 0: none, every mesh of revision 10.
    pub mod mesh_streams: u16 {
        /// Tangents: `f32` × 4 (16 bytes a vertex).
        TANGENT = 0;
        /// A second UV set (the lightmap's, `uvs2`): `f32` × 2 (8 bytes).
        UV2 = 1;
        /// Vertex colours in a stream of their own: `f32` × 4 (16 bytes). A mesh whose `vertex_layout` holds a colour
        /// (layouts 4 to 7) does not set it.
        COLOR = 2;
        /// Joints and weights: four influences, `u16` × 4 joints then `f32` × 4 weights (24 bytes a vertex).
        JOINTS = 3;
        /// With `JOINTS`: eight influences (`skin.influences === 8`, `skinKernel.ts`' `influencesOf`), `u16` × 8 then
        /// `f32` × 8 (48 bytes a vertex). Without `JOINTS` it means nothing.
        JOINTS_8 = 4;
        /// Morph deltas follow the other streams: `Mesh.morph_targets` targets, target-major, `MORPH_DELTA_STRIDE`
        /// (24) bytes a vertex a target (position delta xyz, normal delta xyz, `f32`; Babylon's kernel reads no
        /// tangent delta).
        MORPHS = 5;
    }
}

wire_flags! {
    /// Revision 11 (task D14). Bits of `SkinInstance.flags`.
    pub mod skin_flags: u16 {
        /// The row holds a skin instance.
        LIVE = 0;
    }
}

wire_flags! {
    /// Revision 11 (task D24). Bits of `StaticBlock.flags`.
    pub mod static_block_flags: u16 {
        /// The row holds a block.
        LIVE = 0;
        /// The block is an HLOD proxy (`babylon/hlodProxies.ts`), not a loaded cell (`babylon/staticBlocks.ts`).
        PROXY = 1;
    }
}

wire_flags! {
    /// Revision 11 (task D8b′). Bits of `ClusterModel.flags`.
    pub mod cluster_model_flags: u16 {
        /// The row holds a cluster model.
        LIVE = 0;
    }
}

wire_flags! {
    /// Revision 11 (task D8b′). Bits of `ClusterPage.flags`, the host's (`render/clusters/streaming.ts`).
    pub mod cluster_page_flags: u16 {
        /// The row holds a page.
        LIVE = 0;
        /// The page's bytes are loaded and given to the core: its groups may draw (`tables.setPage`).
        RESIDENT = 1;
        /// A root page: never evicted.
        PINNED = 2;
    }
}

wire_flags! {
    /// Revision 11 (task D8c′). Bits of `CrowdArchetype.flags`.
    pub mod crowd_archetype_flags: u16 {
        /// The row holds an archetype.
        LIVE = 0;
        /// Its agents may cast (each agent's own `CASTS` still says whether it does).
        CASTS = 1;
    }
}

wire_flags! {
    /// Revision 11 (task D8c′). Bits of `CrowdAgent.flags`, the agent row's flags as `render/crowds/layout.ts` packs
    /// them.
    pub mod crowd_agent_flags: u16 {
        /// Not drawn.
        HIDDEN = 0;
        /// Casts a shadow.
        CASTS = 1;
        /// New this frame: its row of the frame before is not its own (no velocity).
        NEW = 2;
    }
}

wire_flags! {
    /// Revision 11 (task D17a). Bits of `Terrain.flags`.
    pub mod terrain_flags: u16 {
        /// The row holds a terrain tile.
        LIVE = 0;
        /// Its patches cast shadows.
        CASTS = 1;
        /// Its layers have albedo textures (`Terrain.albedo` is read; Babylon's info uniform `hasAlbedo`).
        HAS_ALBEDO = 2;
        /// Its layers have normal maps (`Terrain.normal` is read; `hasNormal`).
        HAS_NORMAL = 3;
    }
}

wire_flags! {
    /// Revision 11 (task D17a). Bits of `TerrainPatch.stitch`: the edges whose neighbour is one level coarser, so
    /// the patch's mesh is the stitched one (`plugins/terrain/runtime/quadtree.ts`).
    pub mod patch_stitch: u8 {
        /// The edge towards −x.
        NEG_X = 0;
        /// The edge towards +x.
        POS_X = 1;
        /// The edge towards −z.
        NEG_Z = 2;
        /// The edge towards +z.
        POS_Z = 3;
    }
}

wire_flags! {
    /// Revision 11 (task D17a). Bits of `TerrainDetail.flags`.
    pub mod terrain_detail_flags: u16 {
        /// The row holds a detail chunk.
        LIVE = 0;
        /// Its instances cast shadows (the detail kind's `castShadows`).
        CASTS = 1;
        /// Revision 14, amended (the register's K77). A back face is lit by the mesh's own normal, not by the normal
        /// turned round: the plugin's grass clump, whose normals are bent towards up so that a blade is lit alike
        /// from both its sides.
        KEEPS_NORMALS = 2;
    }
}

wire_flags! {
    /// Revision 11 (tasks D5a, D21′; ruling R99). Bits of `Lightmap.flags`.
    pub mod lightmap_flags: u16 {
        /// The row holds a lightmap atlas.
        LIVE = 0;
        /// Directional: `Lightmap.direction` is read (`lightmapPlugin.ts`' `MYCO_LIGHTMAP_DIR`).
        DIRECTIONAL = 1;
        /// Read at the nearest texel (the bake's `"point"` filtering); clear, bilinear. Both at level 0.
        POINT = 2;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Enumerations. An enumerated column holds one of a set of values, not bits, so each set is a module of constants of
// the column's type here and `<SET>_<NAME>` entries of `CONSTS` for the TypeScript side (R45). `view_kind` and
// `pass_kind` (proof-layouts.md 2.5, 2.6) are in `CONSTS` alone.

/// Values of `Pass.which` (`proof-layouts.md` section 2.6): which casters a cascade pass takes. `PASS_WHICH_*` in
/// `CONSTS`.
pub mod pass_which {
    /// Every caster the cascade keeps.
    pub const ALL: u8 = 0;
    /// The casters that are still.
    pub const STILL: u8 = 1;
    /// The casters that are moving.
    pub const MOVING: u8 = 2;
}

/// Values of `Material.surface` (`proof-layouts.md` section 2.4; ADR 0779). `MATERIAL_SURFACE_*` in `CONSTS`.
pub mod material_surface {
    /// Opaque.
    pub const OPAQUE: u8 = 0;
    /// Cutout: its alpha is tested against `alpha_cutoff`.
    pub const CUTOUT: u8 = 1;
    /// Transmissive.
    pub const TRANSMISSIVE: u8 = 2;
    /// Transparent.
    pub const TRANSPARENT: u8 = 3;
}

/// Values of `Mesh.index_format` (`proof-layouts.md` section 2.3). `MESH_INDEX_FORMAT_*` in `CONSTS`.
pub mod mesh_index_format {
    /// 16-bit indices.
    pub const U16: u8 = 0;
    /// 32-bit indices.
    pub const U32: u8 = 1;
}

/// Values of `Mesh.vertex_layout` (`proof-layouts.md` section 2.3; revision 3 added the two with a normal, revision 9
/// the four with a vertex colour). `MESH_VERTEX_LAYOUT_*` in `CONSTS`. A vertex is 32-bit floats, interleaved, in the
/// order named: the position (3), the normal (3), one UV set (2), the vertex colour (4: linear rgba, the geometry
/// template's `VERTEX_COLOR` input). A value is bits: 1 a UV set, 2 a normal, 4 a colour.
pub mod mesh_vertex_layout {
    /// Position: 12 bytes a vertex.
    pub const POSITION: u16 = 0;
    /// Position and one UV set: 20 bytes.
    pub const POSITION_UV: u16 = 1;
    /// Position and normal: 24 bytes.
    pub const POSITION_NORMAL: u16 = 2;
    /// Position, normal and one UV set: 32 bytes.
    pub const POSITION_NORMAL_UV: u16 = 3;
    /// Revision 9. Position and colour: 28 bytes.
    pub const POSITION_COLOR: u16 = 4;
    /// Revision 9. Position, one UV set and colour: 36 bytes.
    pub const POSITION_UV_COLOR: u16 = 5;
    /// Revision 9. Position, normal and colour: 40 bytes.
    pub const POSITION_NORMAL_COLOR: u16 = 6;
    /// Revision 9. Position, normal, one UV set and colour: 48 bytes.
    pub const POSITION_NORMAL_UV_COLOR: u16 = 7;

    /// The bit of a layout with a UV set.
    const UV: u16 = 1;
    /// The bit of a layout with a normal.
    const NORMAL: u16 = 2;
    /// Revision 9. The bit of a layout with a vertex colour.
    const COLOR: u16 = 4;

    /// Bytes a vertex of `layout` takes, or `None` for a value that is no layout.
    pub const fn stride(layout: u16) -> Option<u32> {
        if layout > POSITION_NORMAL_UV_COLOR {
            return None;
        }
        let mut floats = 3;
        if layout & NORMAL != 0 {
            floats += 3;
        }
        if layout & UV != 0 {
            floats += 2;
        }
        if layout & COLOR != 0 {
            floats += 4;
        }
        Some(floats * 4)
    }

    /// Whether a vertex of `layout` has a normal, after its position.
    pub const fn has_normal(layout: u16) -> bool {
        layout <= POSITION_NORMAL_UV_COLOR && layout & NORMAL != 0
    }

    /// Whether a vertex of `layout` has a UV set, after its position and normal.
    pub const fn has_uv(layout: u16) -> bool {
        layout <= POSITION_NORMAL_UV_COLOR && layout & UV != 0
    }

    /// Revision 9. Whether a vertex of `layout` has a vertex colour, last.
    pub const fn has_color(layout: u16) -> bool {
        layout <= POSITION_NORMAL_UV_COLOR && layout & COLOR != 0
    }
}

/// Revision 9. Values of `texture_alloc`'s `fmt` (`TEXTURE_FORMAT_*` in `CONSTS`), the formats of a material texture
/// (`render-core/src/gpu/textures.rs`); `texture_alloc`'s `mips` takes [`texture_format::GENERATE_MIPS`] or the levels
/// the host writes.
pub mod texture_format {
    /// `rgba8unorm-srgb`: a colour texture (base colour, emissive), decoded to linear when sampled.
    pub const RGBA8_SRGB: u32 = 1;
    /// `rgba8unorm`: a data texture (normals, metal and roughness), read as it is.
    pub const RGBA8: u32 = 2;
    /// `texture_alloc`'s `mips` for the full chain, made by the core on the GPU from level 0; `n` above it: `n` levels
    /// the host writes.
    pub const GENERATE_MIPS: u32 = 0;
    // Revision 15 (milestone CM4): what an environment's image, a probe's baked cube and a compressed texture are held
    // in. `texture_alloc` answers 0 for each until the core's texture table takes it, as for any number it does not
    // know. The compressed ones are 4 × 4 blocks and need the device's feature (BC, ETC2, ASTC).
    /// Revision 15. `rgba16float`: light, four halves a texel (an environment's cube).
    pub const RGBA16_FLOAT: u32 = 3;
    /// Revision 15. `rgba32float`: an image decoded to floats and not yet filtered (no filtering on every device).
    pub const RGBA32_FLOAT: u32 = 4;
    /// Revision 15. `rgb9e5ufloat`: light with a shared exponent, one word a texel, never rendered to.
    pub const RGB9E5_FLOAT: u32 = 5;
    /// Revision 15. `rg11b10ufloat`: light without alpha, one word a texel.
    pub const RG11B10_FLOAT: u32 = 6;
    /// Revision 15. `bc1-rgba-unorm`.
    pub const BC1: u32 = 16;
    /// Revision 15. `bc1-rgba-unorm-srgb`.
    pub const BC1_SRGB: u32 = 17;
    /// Revision 15. `bc3-rgba-unorm`.
    pub const BC3: u32 = 18;
    /// Revision 15. `bc3-rgba-unorm-srgb`.
    pub const BC3_SRGB: u32 = 19;
    /// Revision 15. `bc4-r-unorm`.
    pub const BC4: u32 = 20;
    /// Revision 15. `bc5-rg-unorm`: a normal map's two channels.
    pub const BC5: u32 = 21;
    /// Revision 15. `bc6h-rgb-ufloat`: light.
    pub const BC6H: u32 = 22;
    /// Revision 15. `bc7-rgba-unorm`.
    pub const BC7: u32 = 23;
    /// Revision 15. `bc7-rgba-unorm-srgb`.
    pub const BC7_SRGB: u32 = 24;
    /// Revision 15. `etc2-rgb8unorm`.
    pub const ETC2_RGB: u32 = 32;
    /// Revision 15. `etc2-rgb8unorm-srgb`.
    pub const ETC2_RGB_SRGB: u32 = 33;
    /// Revision 15. `etc2-rgba8unorm`.
    pub const ETC2_RGBA: u32 = 34;
    /// Revision 15. `etc2-rgba8unorm-srgb`.
    pub const ETC2_RGBA_SRGB: u32 = 35;
    /// Revision 15. `eac-r11unorm`.
    pub const EAC_R11: u32 = 36;
    /// Revision 15. `eac-rg11unorm`.
    pub const EAC_RG11: u32 = 37;
    /// Revision 15. `astc-4x4-unorm`.
    pub const ASTC_4X4: u32 = 48;
    /// Revision 15. `astc-4x4-unorm-srgb`.
    pub const ASTC_4X4_SRGB: u32 = 49;
}

/// Revision 15. What a texture of `texture_alloc` is, OR-ed into its `fmt` above the format's 16 bits
/// (`TEXTURE_KIND_*` in `CONSTS`). 0 is what every texture was before: 2D, or a 2D array where `depth` is above 1. The
/// call keeps its five arguments, and a module that does not know a kind refuses it as a format it does not know.
pub mod texture_kind {
    /// A 2D texture; with `depth` above 1, an array of `depth` layers.
    pub const D2: u32 = 0;
    /// A cube: square, `depth` 6 (or 6 a cube of an array of cubes), the faces +X, -X, +Y, -Y, +Z, -Z.
    pub const CUBE: u32 = 1 << 16;
    /// A 3D texture, `depth` texels deep.
    pub const D3: u32 = 2 << 16;
    /// The bits the kind is in.
    pub const MASK: u32 = 0xffff << 16;
}

/// Revision 15. Values of `Decal.blend` (`render/decals.ts`' `DecalBlend`). `DECAL_BLEND_*` in `CONSTS`.
pub mod decal_blend {
    /// Changes the surface before it is lit (ADR 0785 section 6).
    pub const ALPHA: u8 = 0;
    /// Darkens the surface; unlit.
    pub const MULTIPLY: u8 = 1;
    /// Adds light; unlit.
    pub const ADDITIVE: u8 = 2;
}

/// Revision 15 (seam S4). Values of `Mesh.field_shape`: what the mesh is in the distance field, the kinds of
/// `distanceField/layout.ts`' `INSTANCE_SOURCE` by their own numbers. `FIELD_SHAPE_*` in `CONSTS`. The shapes have the
/// sizes of `scene/builtinMeshes.ts`, in the mesh's own space.
pub mod field_shape {
    /// Nothing: an instance of the mesh is in no field, whatever its row says.
    pub const NONE: u8 = 0;
    /// Its own voxels, the [`MeshField`](super::MeshField) sent for it; until they come it is in no field.
    pub const MESH: u8 = 1;
    /// The unit cube.
    pub const BOX: u8 = 2;
    /// The sphere of radius 0.5.
    pub const SPHERE: u8 = 3;
    /// The capsule of radius 0.5, 2 tall.
    pub const CAPSULE: u8 = 4;
    /// The cylinder of radius 0.5, 2 tall.
    pub const CYLINDER: u8 = 5;
    /// The 10 m plane, a two-sided sheet in local xz.
    pub const PLANE: u8 = 6;
    /// The 1 m quad, a two-sided sheet in local xy.
    pub const QUAD: u8 = 7;
}

/// Revision 15. Values of `CookieRect.projection` (`render/lights/cookieRows.ts`' `COOKIE_KINDS`): how a light projects
/// the cookie, which is how the rectangle's texels and border are made. `COOKIE_PROJECTION_*` in `CONSTS`.
pub mod cookie_projection {
    /// None: the row holds no cookie.
    pub const NONE: u8 = 0;
    /// A spot light's, through its cone; clamped at its border.
    pub const SPOT: u8 = 1;
    /// A point light's: a cube image drawn as one octahedral square.
    pub const POINT: u8 = 2;
    /// A directional light's, tiled over its plane; its border wraps.
    pub const DIRECTIONAL: u8 = 3;
    /// A rectangle area light's: its mips are filtered for the light's textured lookup.
    pub const AREA: u8 = 4;
}

/// Revision 15. Values of `GlobalIllumination.gather` (`render/gi/giRules.ts`' `GatherMode`). `GI_GATHER_*` in `CONSTS`.
pub mod gi_gather {
    /// `worldProbes`: no gather a camera; surfaces read the world probes.
    pub const WORLD_PROBES: u8 = 0;
    /// `screenProbes`: probes on the screen's grid.
    pub const SCREEN_PROBES: u8 = 1;
    /// `adaptiveProbes`: the grid's and adaptive ones.
    pub const ADAPTIVE_PROBES: u8 = 2;
}

/// Revision 15. Values of `GlobalIllumination.reflection_rays` (`render/gi/giRules.ts`' `ReflectionRays`).
/// `GI_REFLECTION_RAYS_*` in `CONSTS`.
pub mod gi_reflection_rays {
    /// `off`: no traced reflections.
    pub const OFF: u8 = 0;
    /// `quarter`: one ray per 2 × 2 pixels.
    pub const QUARTER: u8 = 1;
    /// `full`: one ray a pixel.
    pub const FULL: u8 = 2;
}

/// Revision 15. Values of `FrameSettings.many_lights` (`core/graphics.ts`' `ScreenEffectQuality`, the tier's
/// `manyLights`). `MANY_LIGHTS_*` in `CONSTS`.
pub mod many_lights {
    /// `off`: every light in reach is worked out, none sampled.
    pub const OFF: u8 = 0;
    /// `low`.
    pub const LOW: u8 = 1;
    /// `medium`.
    pub const MEDIUM: u8 = 2;
    /// `high`.
    pub const HIGH: u8 = 3;
}

/// Revision 15. Values of `VirtualShadows.raster_clip` (`render/lights/virtualShadowRules.ts`' `VsmRasterClip`).
/// `VSM_RASTER_CLIP_*` in `CONSTS`.
pub mod vsm_raster_clip {
    /// `discard`: the page's edges are cut in the fragment shader.
    pub const DISCARD: u8 = 0;
    /// `clipDistances`: by the device's clip distances.
    pub const CLIP_DISTANCES: u8 = 1;
}

/// Revision 15. The relative intensities of an [`IesProfile`] (`render/lights/ies.ts`' `IES_SPOT_SAMPLES`).
pub const IES_SAMPLES: u32 = 180;
/// Revision 15. The cloud layers a sky draws (`sky/skyFormat.ts`' `MAX_CLOUD_LAYERS`).
pub const CLOUD_LAYERS_MOST: u32 = 2;

/// Revision 9. Values of `View.tone_curve`: the curve the view's tone map draws with (`TONE_CURVE_*` in `CONSTS`).
/// Babylon's `TONE_MAPPING_CODE` (`src/engine/render/babylon/finishShader.ts:48`), the tone map shader's
/// `TONE_CURVE` (`native/render/shaders/tonemap.wgsl`); a camera with no PostProcessing component draws with none.
pub mod tone_curve {
    /// No curve: the colour clamped (0, what a host that said nothing leaves).
    pub const NONE: u8 = 0;
    /// ACES, fitted.
    pub const ACES: u8 = 1;
    /// AgX, the PostProcessing component's default.
    pub const AGX: u8 = 2;
    /// Khronos PBR Neutral.
    pub const NEUTRAL: u8 = 3;
}

/// Revision 9. Values of `LodGroup.hidden`, the core's answer for a group in the frame's main view, as the visibility
/// service's `hidden` (and the view inputs' `hidden`) has them (`HIDDEN_*` in `CONSTS`).
pub mod hidden {
    /// Seen: in the view's frustum and not occluded.
    pub const SEEN: u8 = 0;
    /// Off screen: outside the view's frustum.
    pub const OFF_SCREEN: u8 = 1;
    /// Occluded: in the frustum, and the occlusion stage proved it hidden.
    pub const OCCLUDED: u8 = 2;
}

/// The seams `execute_seam` takes (revision 3; ruling R49). `SEAM_*` in `CONSTS`.
pub mod seam {
    /// Before the host's own shadow pass: the cascade passes whose `which` is all or still, each layer cleared first.
    pub const CASCADES_BEFORE: u32 = 0;
    /// After the host's own shadow pass: the cascade passes whose `which` is moving, over what the layers hold.
    pub const CASCADES_AFTER: u32 = 1;
}

/// The first import slot of the alpha textures (revision 3): a material row's `alpha_slot` `t` (1 and up; revision 5
/// called the column `alpha_texture`) is the texture imported into slot `IMPORT_SLOT_ALPHA_FIRST + t - 1`.
///
/// **Retired from the boundary by revision 6** (`api-and-models.md` section 4.5): it is no longer in [`CONSTS`], the
/// generated TypeScript or the version hash. The proof's cascade pass reads it until task B20 makes `alpha_slot` the
/// import slot itself (every slot then comes from the host's `ImportSlots` table); after B20 nothing reads it.
pub const IMPORT_SLOT_ALPHA_FIRST: u32 = 64;

/// Revision 6. Values of `Light.kind` (`api-and-models.md` section 3.3; the `Light` component's `type`).
/// `LIGHT_KIND_*` in `CONSTS`.
pub mod light_kind {
    /// A directional light: `direction` is used, `position_range` is not.
    pub const DIRECTIONAL: u8 = 0;
    /// A point light.
    pub const POINT: u8 = 1;
    /// A spot light: `spot_angles` shape its cone.
    pub const SPOT: u8 = 2;
    /// An ambient (hemispheric) light: `direction` is its up.
    pub const AMBIENT: u8 = 3;
    /// An area light: `area_shape` and `area_size`, facing `direction`, its width along `tangent`.
    pub const AREA: u8 = 4;
}

/// Revision 6. Values of `Light.unit`: what `Light.intensity` is measured in (the `Light` component's `units`).
/// `LIGHT_UNIT_*` in `CONSTS`.
pub mod light_unit {
    /// The engine's unitless scale.
    pub const LEGACY: u8 = 0;
    /// Lux (a directional light).
    pub const LUX: u8 = 1;
    /// Lumen.
    pub const LUMEN: u8 = 2;
    /// Candela.
    pub const CANDELA: u8 = 3;
    /// Nits (an area light).
    pub const NITS: u8 = 4;
}

/// Revision 6. Values of `Light.area_shape` (`render/lights/areaShapes.ts`' `AREA_SHAPE_IDS`). `AREA_SHAPE_*` in
/// `CONSTS`.
pub mod area_shape {
    /// A rectangle facing the light's `direction`.
    pub const RECTANGLE: u8 = 0;
    /// A disc facing the light's `direction`.
    pub const DISC: u8 = 1;
    /// A tube along `tangent` that shines all around.
    pub const TUBE: u8 = 2;
}

/// Revision 6. Values of `Light.shadow_filter` (`Light.shadowQuality`). `SHADOW_FILTER_*` in `CONSTS`.
pub mod shadow_filter {
    /// Percentage-closer filtering: an even edge.
    pub const PCF: u8 = 0;
    /// Percentage-closer soft shadows: softer with distance from the caster.
    pub const PCSS: u8 = 1;
}

/// Revision 6. Values of `Light.shadow_method` (`Light.shadowMethod`, where Many Lights is on). `SHADOW_METHOD_*` in
/// `CONSTS`.
pub mod shadow_method {
    /// The nearest lights get a shadow map, the rest are traced.
    pub const AUTO: u8 = 0;
    /// First in line for a shadow map.
    pub const MAP: u8 = 1;
    /// Always traced.
    pub const TRACED: u8 = 2;
}

/// Revision 6. Values of `Probe.kind` (`api-and-models.md` section 3.3, probe table). `PROBE_KIND_*` in `CONSTS`.
pub mod probe_kind {
    /// A reflection probe's box (ADR 0054): a cube capture.
    pub const REFLECTION: u8 = 0;
    /// A planar reflection probe's mirror (ADR 0785 section 1): `extent` z is 0, its normal the rotation's +Z.
    pub const PLANAR: u8 = 1;
    /// A probe volume's box (baked light probes).
    pub const VOLUME: u8 = 2;
}

/// Revision 6. Values of `FrameSettings.fog_mode` (`Fog.mode`). `FOG_MODE_*` in `CONSTS`.
pub mod fog_mode {
    /// No distance fog (height fog alone, or no `Fog` component).
    pub const NONE: u8 = 0;
    /// Linear between `fog_distance[0]` and `fog_distance[1]`.
    pub const LINEAR: u8 = 1;
    /// Exponential by `fog_distance[2]`.
    pub const EXPONENTIAL: u8 = 2;
}

/// Revision 6. Values of `FrameSettings.shadow_quality` (the quality tier's `shadows`). `SHADOW_QUALITY_*` in `CONSTS`.
pub mod shadow_quality {
    /// No shadows.
    pub const OFF: u8 = 0;
    /// Low.
    pub const LOW: u8 = 1;
    /// Medium.
    pub const MEDIUM: u8 = 2;
    /// High.
    pub const HIGH: u8 = 3;
    /// Ultra.
    pub const ULTRA: u8 = 4;
}

/// Revision 6. Values of `FrameSettings.upscale_mode` (the quality tier's `upscaling`). `UPSCALE_MODE_*` in `CONSTS`.
pub mod upscale_mode {
    /// Every pixel drawn (`nativeAA`).
    pub const NATIVE: u8 = 0;
    /// Quality.
    pub const QUALITY: u8 = 1;
    /// Balanced.
    pub const BALANCED: u8 = 2;
    /// Performance.
    pub const PERFORMANCE: u8 = 3;
    /// Ultra performance.
    pub const ULTRA_PERFORMANCE: u8 = 4;
}

/// Revision 6. Values of `ViewRequest.projection`. `VIEW_PROJECTION_*` in `CONSTS`.
pub mod view_projection {
    /// Perspective, by `fov_y`.
    pub const PERSPECTIVE: u8 = 0;
    /// Orthographic, by `ortho_size`.
    pub const ORTHOGRAPHIC: u8 = 1;
}

/// Revision 6. Values of `OverlayRange.topology`. `OVERLAY_TOPOLOGY_*` in `CONSTS`.
pub mod overlay_topology {
    /// Each two vertices are a line.
    pub const LINES: u8 = 0;
    /// Each three vertices are a triangle.
    pub const TRIANGLES: u8 = 1;
    /// Each vertex is a point.
    pub const POINTS: u8 = 2;
}

/// Revision 6. `OverlayRange.view` of a range drawn in the view that carries the overlay (`view_flags::OVERLAY`),
/// whichever row that is. `OVERLAY_VIEW_ANY` in `CONSTS`.
pub const OVERLAY_VIEW_ANY: u16 = u16::MAX;

/// Revision 6. Values of `Readback.kind` (`api-and-models.md` section 3.6). `READBACK_KIND_*` in `CONSTS`.
pub mod readback_kind {
    /// The exposure value auto-exposure measured: `values[0]`, the linear multiplier.
    pub const EXPOSURE: u32 = 1;
    /// The cluster-ID pick pixel: `ids[0]` the drawable handle (0: none), `ids[1]` the cluster, `values[0]` the depth
    /// (0 to 1).
    pub const PICK: u32 = 2;
    /// The cloud shadow's mean over the view: `values[0]`, 0 (no shadow) to 1.
    pub const CLOUD_SHADOW: u32 = 3;
    /// The auto-exposure histogram's result: `values[0]` the mean log2 luminance, `values[1]` the target.
    pub const HISTOGRAM: u32 = 4;
}

/// Revision 6. Values of `Counters.kind` (`api-and-models.md` section 3.6). `COUNTERS_KIND_*` in `CONSTS`.
pub mod counters_kind {
    /// The many-lights pass's counters.
    pub const MANY_LIGHTS: u32 = 1;
    /// Global illumination's counters.
    pub const GI: u32 = 2;
    /// The virtual shadow maps' counters.
    pub const VSM: u32 = 3;
    /// The clusters' counters.
    pub const CLUSTERS: u32 = 4;
}

/// Revision 6. Values of `AssetReady.kind`. `ASSET_KIND_*` in `CONSTS`.
pub mod asset_kind {
    /// A mesh (table 3): `AssetReady.handle` is its `MeshId`.
    pub const MESH: u32 = 1;
    /// A texture: `AssetReady.handle` is its `TextureId`.
    pub const TEXTURE: u32 = 2;
}

/// Revision 6. Values of `DeviceLost.reason` (WebGPU's `GPUDeviceLostReason`). `DEVICE_LOST_*` in `CONSTS`.
pub mod device_lost_reason {
    /// Lost for a reason the device did not give.
    pub const UNKNOWN: u32 = 0;
    /// Destroyed on purpose (`destroy()`).
    pub const DESTROYED: u32 = 1;
}

/// Values of `Pass.kind` (`proof-layouts.md` section 2.6; revision 7 added 3 to 6, `api-and-models.md` section 4.5).
/// `PASS_KIND_*` in `CONSTS`.
///
/// **Revision 10, on a core frame** (`frame_flags::CORE_FRAME`): kinds 1 to 6 are the core's own rows (task F8, after
/// the host's), and a shadow row's target is the frame graph's ([`shadow_target`], `Pass.graph_target`), never an
/// import slot: kind 2 draws layer `target_layer` of `shadow.cascades`, kind 3 layer `target_layer` of `shadow.spot`,
/// kind 4 layer `target_layer` of `shadow.point` (a light's six faces six layers); kinds 5 and 6 copy between layer
/// `target_layer` of the target `graph_target` names and layer `source_layer` of that target's cache.
pub mod pass_kind {
    /// A pass of a view's drawn instances.
    pub const VIEW: u8 = 0;
    /// A pass of every instance that casts, at its caster level.
    pub const CASTERS: u8 = 1;
    /// A cascade pass.
    pub const CASCADE: u8 = 2;
    /// Revision 7. A spot light's shadow map (its shadow view: `cascade_flags::LOCAL_SPOT`).
    pub const LOCAL_SPOT: u8 = 3;
    /// Revision 7. One face of a point light's shadow map (`cascade_flags::LOCAL_POINT`).
    pub const LOCAL_POINT_FACE: u8 = 4;
    /// Revision 7. A cached layer's or face's still casters copied back into the target (from `source_slot`).
    pub const CACHE_RESTORE: u8 = 5;
    /// Revision 7. The target's still casters copied into the cache (to `source_slot`).
    pub const CACHE_SAVE: u8 = 6;
    /// Revision 8. The core frame's geometry pass of a view (`Pass.view` its row): the view's G-buffer, the outputs
    /// its `geometry_targets` names, from the view's lists of the batches whose materials have
    /// `surface_flags::CORE_COMPOSES`; `load_mask` covers its depth and its colour targets.
    pub const GEOMETRY: u8 = 7;
}

/// Revision 8. The names the core's passes report their GPU time under (`PassTime.pass_name`, the frame statistics'
/// `passMs` keys, `core / <name>`), and the pass a `DrawLogEntry` was drawn in. `PASS_NAME_*` in `CONSTS`. A pass row
/// of a group names its time by its row's `key_hash` instead (revision 7's rule 12).
pub mod pass_name {
    /// The cascades drawn before the host's own shadow pass (the hybrid frame; revision 3): `cascadesBefore`.
    pub const CASCADES_BEFORE: u32 = 1;
    /// The cascades drawn after it: `cascadesAfter`.
    pub const CASCADES_AFTER: u32 = 2;
    /// The core frame's geometry pass: `geometry`.
    pub const GEOMETRY: u32 = 3;
    /// The core frame's colour pass: `colour`.
    pub const COLOUR: u32 = 4;
    /// The core frame's tone map: `tonemap`.
    pub const TONEMAP: u32 = 5;
    /// The core frame's present: `present`.
    pub const PRESENT: u32 = 6;
    /// Revision 10. The first name of the core frame's shadow maps: the map of the frame's shadowed light `i` (its
    /// place among the lights the core draws a map for this frame, cascaded lights and local lights alike, in light
    /// row order) is timed as `SHADOW_FIRST + i`, read `shadow<i>`, as Babylon's frame graph names that light's task
    /// (`babylon/shadowPasses.ts`' `addShadowTask`, `shadow${i}`, `passMs` keys `shadow0`, `shadow1`, …): its
    /// cascades or faces, drawn, restored and saved, summed. Both the cascade pass (task C17) and the local shadow pass
    /// (C7a) time under it. Babylon's `i` counts in the World's order of the lights, which is light row order while
    /// rows are allocated as the lighting writer meets the lights.
    pub const SHADOW_FIRST: u32 = 16;
    /// Revision 10. How many names from [`SHADOW_FIRST`] are the shadow maps': a light past them is timed under the
    /// last (its time summed there). The timing tag holds 8 bits of a name (`render_core::passes::timing_tag`).
    pub const SHADOW_MOST: u32 = 64;
    // Revision 11 (seam S0a of CM3): the object kinds' passes, after the shadow maps' names (16 to 79), each the pass
    // the kind's task adds (`core-frame.md` section 5, the plan's step-2 stubs). A kind's draws inside the geometry,
    // colour and shadow passes stay timed under those passes' names.
    /// Revision 11. The skin and morph kernel (task D14, ruling R93): `skin`.
    pub const SKIN: u32 = 80;
    /// Revision 11. The GPU instance cull (task F25): `instanceCull`.
    pub const INSTANCE_CULL: u32 = 81;
    /// Revision 11. The depth pyramid's build (task F25): `pyramid`.
    pub const PYRAMID: u32 = 82;
    /// Revision 11. The clusters' early pass (task D8b′): `clustersEarly`.
    pub const CLUSTERS_EARLY: u32 = 83;
    /// Revision 11. The clusters' late pass (task D8b′): `clustersLate`.
    pub const CLUSTERS_LATE: u32 = 84;
    /// Revision 11. The clusters' cull for the shadow views (task D8b′): `clusterShadowCull`.
    pub const CLUSTER_SHADOW_CULL: u32 = 85;
    /// Revision 11. The crowds' cull for the shadow views (task D8c′): `crowdShadowCull`.
    pub const CROWD_SHADOW_CULL: u32 = 86;
    /// Revision 11. The crowds' cull, palettes and bins (task D8c′): `crowds`.
    pub const CROWDS: u32 = 87;
    /// Revision 11. The terrain's patches (task D17a): `terrain`.
    pub const TERRAIN: u32 = 88;
    /// Revision 11. The terrain's details (task D17a): `terrainDetails`.
    pub const TERRAIN_DETAILS: u32 = 89;
    /// Revision 11. The hair depth prepass (task D18′, `babylon/hairPrepass.ts`): `hairPrepass`.
    pub const HAIR_PREPASS: u32 = 90;
    /// Revision 15. The decals' DBuffer, its resolve and the patched targets (task D15a, ADR 0785 section 6): `decals`.
    pub const DECALS: u32 = 91;
    /// Revision 15. The ambient occlusion before the opaque pass (task D11c, ruling R163): `ambientOcclusion`.
    pub const AMBIENT_OCCLUSION: u32 = 92;
    /// Revision 15. The contact shadows' march (task D11c): `contactShadows`.
    pub const CONTACT_SHADOWS: u32 = 93;
    /// Revision 15. The volumetric fog's froxels (task D12a): `volumetricFog`.
    pub const VOLUMETRIC_FOG: u32 = 94;
    /// Revision 15. The virtual shadow maps' kernels and pages (tasks D8b2, D8b3; ADR 0782): `virtualShadows`.
    pub const VIRTUAL_SHADOWS: u32 = 95;
    /// Revision 15. The fog over the opaque surfaces and the sky (task D12b, ruling R165): `fog`.
    pub const FOG: u32 = 96;
    /// Revision 15. The sky behind the World, its tables and its bake (task D12b): `sky`.
    pub const SKY: u32 = 97;
    /// Revision 15. The volumetric clouds: their noise, their march and their shadow on the sun (task D12b): `clouds`.
    pub const CLOUDS: u32 = 98;
    /// Revision 15. The global distance field's merge (task D8c1): `distanceField`.
    pub const DISTANCE_FIELD: u32 = 99;
    /// Revision 15. Many lights sampled a pixel (task D8c2; ADR 0783): `manyLights`.
    pub const MANY_LIGHTS: u32 = 100;
    /// Revision 15. Global illumination (task D8c3; ADR 0784): `globalIllumination`.
    pub const GLOBAL_ILLUMINATION: u32 = 101;
    /// Revision 15. The temporal anti-aliasing (task D10′): `temporal`.
    pub const TEMPORAL: u32 = 102;
    /// Revision 15. The rays of global illumination's reflections, apart from the rest of it: `reflectionRays`.
    pub const REFLECTION_RAYS: u32 = 103;
    /// Revision 15. What makes a picture of those rays: `reflectionFilter`.
    pub const REFLECTION_FILTER: u32 = 104;
    /// Revision 15. The rays of the probes on the screen, and where those stand: `screenProbes`.
    pub const SCREEN_PROBES: u32 = 105;
    /// Revision 15. What the probes on the screen take of each other: `screenProbeFilter`.
    pub const SCREEN_PROBE_FILTER: u32 = 106;
    /// Revision 15. The light a pixel takes from the probes on the screen: `gather`.
    pub const GATHER: u32 = 107;
    /// Revision 15. That light and the reflections with the frames before: `gatherHistory`.
    pub const GATHER_HISTORY: u32 = 108;
    /// Revision 15. The blur of a reflection that is new or noisy: `reflectionBlur`.
    pub const REFLECTION_BLUR: u32 = 109;
    /// Revision 15. The rays to the lights a pixel picked: `manyLightsRays`.
    pub const MANY_LIGHTS_RAYS: u32 = 110;
    /// Revision 15. The light of those: `manyLightsShade`.
    pub const MANY_LIGHTS_SHADE: u32 = 111;
    /// Revision 15. That light with the frames before, and its filter: `manyLightsFilter`.
    pub const MANY_LIGHTS_FILTER: u32 = 112;
}

/// Revision 11. Values of `Material.shading_model` (task D18′): the engine's shading models in
/// `render/feature/slots.ts`' `SHADING_MODELS` order (0 to 6), and the impostor card's (7). Glass is no model of its
/// own (the physical shader with transmission, always blended: `materialSurface.ts`), nor is cloth (the physical
/// shader's sheen). `SHADING_MODEL_*` in `CONSTS`.
pub mod shading_model {
    /// The built-in PBR surface (`lit`, `physical`): what every row of revision 10 is.
    pub const DEFAULT: u8 = 0;
    /// Unlit.
    pub const UNLIT: u8 = 1;
    /// Hair: always a cutout, tested with a hashed threshold (`surface_flags::HASHED_ALPHA`).
    pub const HAIR: u8 = 2;
    /// Skin.
    pub const SKIN: u8 = 3;
    /// Eye: `shading_params` x to w are the iris radius, the iris depth (millimetres), the pupil scale and the
    /// cornea's index of refraction (`scene/material.ts`), which move the iris's UV (`eyeShading.ts`).
    pub const EYE: u8 = 4;
    /// Subsurface.
    pub const SUBSURFACE: u8 = 5;
    /// Sprite (lit or unlit; not CM3's).
    pub const SPRITE: u8 = 6;
    /// An impostor card (`babylon/impostorMaterial.ts`): `base_color_texture` the colour atlas (coverage in alpha),
    /// `normal_texture` the normal atlas (model-space normal in rgb, depth along the frame's direction in alpha),
    /// `roughness` and `metallic` the impostor's; `shading_params` x the frames a side, y a frame's pixels
    /// (`floor(resolution / frames)`), z 1 for a hemisphere layout and 0 for a sphere. The card's centre and radius
    /// are its mesh's: the card's bounds are its sphere's box (`models/impostor.ts`).
    pub const IMPOSTOR: u8 = 7;
}

/// Revision 11. Bytes a vertex of one stream of `mesh_streams` (a single bit, with `joints_8` for `JOINTS`): 16 a
/// tangent, 8 a second UV set, 16 a colour, 24 four influences or 48 eight, 24 a morph target's delta (each of
/// `Mesh.morph_targets`); 0 for any other bit.
pub const fn mesh_stream_bytes(bit: u16, joints_8: bool) -> u32 {
    match bit {
        mesh_streams::TANGENT => 16,
        mesh_streams::UV2 => 8,
        mesh_streams::COLOR => 16,
        mesh_streams::JOINTS if joints_8 => 48,
        mesh_streams::JOINTS => 24,
        mesh_streams::MORPHS => MORPH_DELTA_STRIDE,
        _ => 0,
    }
}

/// Revision 12. The high byte of the pipeline keys of the passes the host declares (`pass_declare`): the last
/// range, which no pass of the core's has (`render_core::pipeline::keys::HOST_RANGE`; the core's passes have 0 to 17
/// and the free ids end at 254). What a draw log entry's `pipeline_key` and a `PipelineDone.key_hash` of a host pass
/// begin with. `KEY_RANGE_HOST` in `CONSTS`.
pub const KEY_RANGE_HOST: u32 = 255;

/// Revision 12. **The record `pass_declare` reads** (task D8a's, moved here from `render-wasm`; its bytes are
/// unchanged): a host pass, a compute kernel or a full-screen draw over host buffers. Little-endian `u32` words, then
/// the text its offsets name (UTF-8, offsets in bytes from the record's start):
///
/// ```text
/// HEADER_WORDS words: VERSION; the work (WORK_*); the module of the core frame the pass runs before (a pipeline key
///     range of the core frame's: 1 the geometry pass, 2 colour, 3 tone map, 4 present, 5 the cascades, 6 the local
///     shadow maps); the target (TARGET_*); the bindings' count (at most BINDINGS_MOST); the steps' count (at most
///     STEPS_MOST); the module text's offset; its length
/// then BINDING_WORDS words a binding: the binding number; its use (USE_*); the host buffer's handle
///     (`buffer_alloc`); the bytes bound (0: to the buffer's end)
/// then STEP_WORDS words a step: its size (SIZE_*); x, y, z workgroups (SIZE_FIXED) or the host buffer's handle,
///     the byte offset of its three counts and 0 (SIZE_INDIRECT); the entry point's offset; its length
/// ```
///
/// A full-screen draw's steps are fragment entry points (their four size words are not read). A pass's handle is
/// `(generation << 16) | (slot + 1)`, never 0, at most [`PASSES_MOST`](pass_record::PASSES_MOST) live. The words
/// are named by their place ([`pass_record::word`], [`pass_record::binding_word`], [`pass_record::step_word`]).
/// `PASS_RECORD_*` in `CONSTS`.
pub mod pass_record {
    /// The record's version (word 0): a record of another is refused.
    pub const VERSION: u32 = 1;
    /// Words of the header, of a binding and of a step.
    pub const HEADER_WORDS: u32 = 8;
    pub const BINDING_WORDS: u32 = 4;
    pub const STEP_WORDS: u32 = 6;
    /// The bindings a pass has at most (each a host buffer; the buffers a pass names in all, its indirect steps'
    /// too, are at most this many).
    pub const BINDINGS_MOST: u32 = 8;
    /// The steps a pass has at most.
    pub const STEPS_MOST: u32 = 16;
    /// The host passes alive at once.
    pub const PASSES_MOST: u32 = 8;
    /// The bytes of a pass's module text at most.
    pub const MODULE_BYTES_MOST: u32 = 64 << 10;
    /// The work (header word 1): a compute pass, each step a dispatch.
    pub const WORK_COMPUTE: u32 = 0;
    /// The work: a full-screen draw, each step a triangle over the target drawn with its fragment entry point.
    pub const WORK_FULLSCREEN: u32 = 1;
    /// The target (header word 3) of a compute pass: none.
    pub const TARGET_NONE: u32 = 0;
    /// The target of a full-screen draw: the finished frame (tone mapped, before it is presented), drawn over what
    /// it holds; the pass then runs before present.
    pub const TARGET_FINISH: u32 = 1;
    /// A binding's use (binding word 1): `var<uniform>`.
    pub const USE_UNIFORM: u32 = 0;
    /// `var<storage, read>`.
    pub const USE_STORAGE_READ: u32 = 1;
    /// `var<storage, read_write>`.
    pub const USE_STORAGE_READ_WRITE: u32 = 2;
    /// A step's size (step word 0): the workgroups its next three words give.
    pub const SIZE_FIXED: u32 = 0;
    /// A step's size: three `u32` an earlier pass wrote into a host buffer (the next words: its handle, the byte
    /// offset).
    pub const SIZE_INDIRECT: u32 = 1;

    /// The header's words, by place.
    pub mod word {
        pub const VERSION: u32 = 0;
        pub const WORK: u32 = 1;
        pub const BEFORE: u32 = 2;
        pub const TARGET: u32 = 3;
        pub const BINDING_COUNT: u32 = 4;
        pub const STEP_COUNT: u32 = 5;
        pub const MODULE_OFFSET: u32 = 6;
        pub const MODULE_LENGTH: u32 = 7;
    }

    /// A binding's words, by place.
    pub mod binding_word {
        pub const BINDING: u32 = 0;
        pub const USE: u32 = 1;
        pub const BUFFER: u32 = 2;
        pub const SIZE: u32 = 3;
    }

    /// A step's words, by place: `A`, `B` and `C` are x, y, z, or the buffer's handle, the offset and 0.
    pub mod step_word {
        pub const SIZE: u32 = 0;
        pub const A: u32 = 1;
        pub const B: u32 = 2;
        pub const C: u32 = 3;
        pub const ENTRY_OFFSET: u32 = 4;
        pub const ENTRY_LENGTH: u32 = 5;
    }
}

/// Revision 11. Bytes of one morph target's delta for one vertex in a mesh's bytes: position delta xyz and normal
/// delta xyz, `f32` (`render/skinning/skinData.ts`' `MorphTargetData`). `MORPH_DELTA_STRIDE` in `CONSTS`.
pub const MORPH_DELTA_STRIDE: u32 = 24;

/// Revision 11. Bytes of one vertex of the skin output stream (task D14, ruling R93): position xyz and 1, normal xyz
/// and 0, tangent xyzw, `f32`, as `skinKernel.ts`' `SKIN_STRIDE` writes it, so every pass reads the skinned vertex at
/// `SkinInstance.output + v`. `SKIN_OUTPUT_STRIDE` in `CONSTS`.
pub const SKIN_OUTPUT_STRIDE: u32 = 48;

/// Revision 11. The slots of `CrowdArchetype.meshes`: the crowd's LOD slots (`render/crowds/rules.ts`,
/// `babylon/crowdDraws.ts`). `CROWD_LOD_*` in `CONSTS`.
pub mod crowd_lod {
    /// The near skinned mesh.
    pub const LOD0: u32 = 0;
    /// The skinned mesh past `CrowdArchetype.lod1`.
    pub const LOD1: u32 = 1;
    /// The far skinned mesh, its palette rebuilt every second frame.
    pub const FAR: u32 = 2;
    /// The vertex-animated mesh.
    pub const VAT: u32 = 3;
    /// The impostor card (8 yaw directions × 16 frames a clip, `render/crowds/impostor.ts`).
    pub const IMPOSTOR: u32 = 4;
}

/// Revision 11. The most layers a terrain's splat surface blends (`plugins/terrain/runtime/format.ts`): two RGBA8 splat
/// maps, four layers each. `TERRAIN_LAYERS_MOST` in `CONSTS`.
pub const TERRAIN_LAYERS_MOST: u32 = 8;

/// Revision 13. **A slot of a terrain's details' instances** (the host buffer `TerrainDetail.instances` names;
/// `layouts.md` section 23): an instance's matrix in its terrain's own space, column-major, 16 words of 4 bytes, whose
/// four `w` lanes (an affine matrix's 0, 0, 0, 1) hold values of the instance's instead. `TERRAIN_DETAIL_SLOT_*` in
/// `CONSTS`.
pub mod terrain_detail_slot {
    /// A slot's bytes: its stride in the buffer.
    pub const BYTES: u32 = 64;
    /// The word of the instance's thinning random, 0 to 1 (`f32`): under the share kept at its distance it is drawn.
    pub const RANDOM: u32 = 3;
    /// The word of its colour noise, 0 to 1 (`f32`): how dry its tint is.
    pub const NOISE: u32 = 7;
    /// The word of its row's index in the terrain detail table (`u32`).
    pub const ROW: u32 = 11;
}

/// Revision 10. Values of `Pass.graph_target`: which of the core frame's shadow targets (`render_core::graph::names`) a
/// shadow row (kinds 2 to 6) draws into, saves or restores. `SHADOW_TARGET_*` in `CONSTS`.
pub mod shadow_target {
    /// None of the core frame's: the hybrid frame's rows, whose `target_slot` and `source_slot` are import slots (and
    /// every row of kinds 0, 1 and 7).
    pub const IMPORT: u8 = 0;
    /// `shadow.cascades`: the cascaded lights' depth array, persistent, one layer a cascade.
    pub const CASCADES: u8 = 1;
    /// `shadow.spot`: the shadowed spot lights' depth array, one layer a light.
    pub const SPOT: u8 = 2;
    /// `shadow.point`: the shadowed point lights' faces, one layer a face, six a light.
    pub const POINT: u8 = 3;
}

/// Revision 10. The most cascades a light has (Babylon's `CascadedShadowGenerator`, the tier's `shadowCascades` 1 to
/// 4). `CASCADES_MOST` in `CONSTS`.
pub const CASCADES_MOST: u32 = 4;

/// Revision 10. The most directional lights with cascades a frame (the tier's `cascadedLights`, 1 to 4).
/// `CASCADED_LIGHTS_MOST` in `CONSTS`.
pub const CASCADED_LIGHTS_MOST: u32 = 4;

/// Revision 8. Values of `Mesh.residency` (`render/core/assetsMeshes.ts`'s `MESH_RESIDENCY`, ruling R12): what the core
/// keeps of a mesh's bytes on the CPU after upload. `MESH_RESIDENCY_*` in `CONSTS`.
pub mod mesh_residency {
    /// Nothing is kept: the core's queries answer on the mesh's box.
    pub const GPU_ONLY: u8 = 0;
    /// The core's geometry store keeps the positions and indices, for picking.
    pub const KEPT_FOR_PICKING: u8 = 1;
    /// As `KEPT_FOR_PICKING`, for generated content (terrain patches, procedural meshes).
    pub const KEPT_GENERATED: u8 = 2;
}

/// Revision 8. The material's textures, in the order `Material.sampler` holds their sampler bits (texture `t` at bits
/// `MATERIAL_SAMPLER_BITS × t`). `MATERIAL_TEXTURE_*` in `CONSTS`.
pub mod material_texture {
    /// `Material.base_color_texture`.
    pub const BASE_COLOR: u32 = 0;
    /// `Material.normal_texture`.
    pub const NORMAL: u32 = 1;
    /// `Material.metal_rough_texture`.
    pub const METAL_ROUGH: u32 = 2;
    /// `Material.emissive_texture`.
    pub const EMISSIVE: u32 = 3;
    /// Revision 12 (task D24b; the built-in lit material's `occlusionMap`). The ambient occlusion map, read by its
    /// red channel: `Material.textures[0]`, the first of revision 12's eight more, its sampler the low four bits of
    /// `Material.texture_samplers`. A packed occlusion, roughness and metal map (an HLOD proxy's baked atlas) is
    /// named here and in `metal_rough_texture` both. Its strength is 1 unless the material's values say otherwise.
    /// Revision 11 had no place for it: `metal_rough_texture` is read by its green and blue only.
    pub const OCCLUSION: u32 = 4;
}

/// Revision 8. The bits of `Material.sampler` a texture's sampler takes (bits of `material_sampler`).
/// `MATERIAL_SAMPLER_BITS` in `CONSTS`.
pub const MATERIAL_SAMPLER_BITS: u32 = 4;

/// Revision 8. The bytes of the queries' own argument block (`query_args_ptr`): the query record at its start, the
/// answer after it. `QUERY_ARGS_BYTES` in `CONSTS`.
pub const QUERY_ARGS_BYTES: u32 = 4096;

/// Revision 7. Values of `Pass.group` (`api-and-models.md` section 4.5): the group `execute_group` runs.
/// `GROUP_*` in `CONSTS`.
pub mod pass_group {
    /// In no group.
    pub const NONE: u8 = 0;
    /// The depth group G1: the shadow passes, run by one `execute_group(GROUP_DEPTH)` a frame.
    pub const DEPTH: u8 = 1;
}

/// Revision 7. Values of `Drawable.occlusion_role` (`render_core::occlusion::role`). `OCCLUSION_ROLE_*` in `CONSTS`.
pub mod occlusion_role {
    /// Occludes when it can (geometry, opaque, wide enough on screen), and is tested.
    pub const AUTO: u8 = 0;
    /// Occludes when it can, whatever its width, and is tested.
    pub const OCCLUDER: u8 = 1;
    /// Tested only.
    pub const OCCLUDEE: u8 = 2;
    /// Neither: its group is never hidden.
    pub const NONE: u8 = 3;
    /// Revision 11 (task D24, the HLOD proxies' occluder role B26 found missing). An HLOD proxy's drawable: it
    /// occludes with its `occluder` (the proxy's stand-ins, `models/hlod/proxyFile.ts`), whatever its width, only
    /// while its block (`Drawable.block`) is whole (`StaticBlock.fade` 0: opacity 1), as
    /// `render/visibility/occlusion/pass.ts` adds a proxy's stand-ins; and is tested as `AUTO` is.
    pub const PROXY: u8 = 4;
}

/// Revision 7. Values of `FrameSettings.occlusion_buffer` (the tier's `occlusionBuffer`). `OCCLUSION_BUFFER_*` in
/// `CONSTS`.
pub mod occlusion_buffer {
    /// No occlusion.
    pub const OFF: u8 = 0;
    /// 256 × 128.
    pub const LOW: u8 = 1;
    /// 320 × 180.
    pub const HIGH: u8 = 2;
}

/// Revision 7. Values of `FrameSettings.particle_quality` (the tier's `particles`). `PARTICLE_QUALITY_*` in `CONSTS`.
pub mod particle_quality {
    /// High (the default).
    pub const HIGH: u8 = 0;
    /// Medium.
    pub const MEDIUM: u8 = 1;
    /// Low.
    pub const LOW: u8 = 2;
}

/// Revision 7. Values of `lights_block`'s `which` (the light lists' blocks). `LIGHTS_BLOCK_*` in `CONSTS`.
pub mod lights_block {
    /// Eight `u32`: views, the main light, the grid's x, y and z, lights listed, cluster entries dropped, 0.
    pub const COUNTS: u32 = 0;
    /// Offsets into `LIGHTS`, `views + 1` `u32`.
    pub const LIGHT_FIRST: u32 = 1;
    /// Each view's lights, light rows (`u32`).
    pub const LIGHTS: u32 = 2;
    /// Each view's clustered lights, `views` `u32`.
    pub const CLUSTERED: u32 = 3;
    /// Each view's depth slicing, `[scale, bias]` (`f32 × 2`).
    pub const SLICES: u32 = 4;
    /// Each view's slices' `[first, last]` places in its list (`u32 × 2`).
    pub const SLICE_RANGES: u32 = 5;
    /// Each cluster's `[first, count]` in `CLUSTER_LIGHTS` (`u32 × 2`).
    pub const CLUSTER_RANGES: u32 = 6;
    /// Each cluster's lights, as places in its view's list (`u16`).
    pub const CLUSTER_LIGHTS: u32 = 7;
    /// Offsets into `FOG_VOLUMES`, `views + 1` `u32`.
    pub const FOG_FIRST: u32 = 8;
    /// Each view's fog volumes, nearest first (`u32` rows).
    pub const FOG_VOLUMES: u32 = 9;
    /// Each drawable row's probe row (`u32`).
    pub const PROBE_OF: u32 = 10;
    /// Each drawable row's blend probe row (`u32`).
    pub const PROBE_BLEND: u32 = 11;
    /// Each drawable row's primary probe's share (`f32`).
    pub const PROBE_WEIGHT: u32 = 12;
}

/// Revision 7. Bytes of one face list in the block `local_casters` names (`render_core::casters::LocalFace`,
/// `repr(C)`: `light` u32, `face` u8, `which` u8, two bytes of padding, `first_range`, `ranges`, `first_entry`,
/// `entries` u32). `LOCAL_FACE_STRIDE` in `CONSTS`.
pub const LOCAL_FACE_STRIDE: u32 = 24;
/// Revision 7. Bytes of one range in the block `local_casters` names (`LocalRange`: `batch`, `first`, `count`).
/// `LOCAL_RANGE_STRIDE` in `CONSTS`.
pub const LOCAL_RANGE_STRIDE: u32 = 12;
/// Revision 7. The most runs `batch_written` writes for a stream. `BATCH_RUNS_MOST` in `CONSTS`.
pub const BATCH_RUNS_MOST: u32 = 64;

/// `Instance.inst_from` of an instance last frame's range did not have (revision 4). `INST_NEW` in `CONSTS`.
pub const INST_NEW: u32 = u32::MAX;
/// The bit of `Instance.inst_from` set when the instance's values may not be the ones it had in last frame's range
/// (revision 4); the other bits are its place there. `INST_WRITTEN` in `CONSTS`.
pub const INST_WRITTEN: u32 = 1 << 31;

/// The GPU-side structs of the cascade pass (`proof-layouts.md` section 6, revision 3): what the pass writes into
/// uniform and storage buffers, laid out as `native/render/shaders/caster.wgsl` declares them. They never cross the
/// boundary, so they are not in [`FAMILY`] and not in the version hash; `tests/layout.rs` holds their sizes.
pub mod gpu {
    /// A cascade view's uniforms (bind group 0), 96 bytes.
    #[derive(Clone, Copy, Debug, Default, PartialEq)]
    #[repr(C)]
    pub struct CascadeUniforms {
        /// `CascadeView.view_projection`.
        pub view_projection: [f32; 16],
        /// x, y, z: the direction the light travels, normalised (`CascadeView.light_dir`). w: 1, or -1 where the
        /// map is drawn upside down (`cascade_flags::FLIP_Y`); clip y is multiplied by it.
        pub light: [f32; 4],
        /// Depth bias, normal bias, `min_z`, `min_z + max_z`: with the clamp a fragment's depth is
        /// `(z + min_z) / (min_z + max_z) + depth bias`, kept in 0..1.
        pub bias: [f32; 4],
    }

    /// A material's cutout values (bind group 1), 32 bytes, beside its alpha texture and sampler.
    #[derive(Clone, Copy, Debug, Default, PartialEq)]
    #[repr(C)]
    pub struct CasterMaterial {
        /// x: the alpha cutoff; a fragment whose alpha is under it is discarded. The rest is unused.
        pub alpha: [f32; 4],
        /// Scale x, y, then offset x, y, of the UV set (`Material.alpha_uv`).
        pub uv: [f32; 4],
    }

    /// Bytes of one instance's world matrix in the pass's instance buffer (bind group 2, binding 0): a `mat4x4f`,
    /// the stream's `inst_world` as it is. The fades (binding 1) are the stream's `inst_fade`, one `f32` an
    /// instance.
    pub const INSTANCE_WORLD_BYTES: u32 = 64;
    /// Bytes of one instance's fade.
    pub const INSTANCE_FADE_BYTES: u32 = 4;
}

// `submesh_flags` has no bits in the spec: an empty set for now.

// ---------------------------------------------------------------------------------------------------------------------
// Tables

wire_columns! {
    /// One drawn object or batched instance source (id 1; `api-and-models.md` section 3.3 with the additions of
    /// `proof-layouts.md` section 2.1). The hot working set of the cull loop is `flags`, `dirty`, `world_bounds`,
    /// `layer_mask` and `vis_mask`.
    ///
    /// Columns in the proof marked "unused" are declared and zero: they hold their place for stage (b).
    pub table Drawable: family(RENDER, RENDER_VERSION), id(1), rows(u32), align(16) {
        /// Bit set of `drawable_flags`: live, visible, castShadow, ...
        hot   flags:        u16       @ Ts,   loop(cull, batch, lists), group(FLAGS);
        /// World-space bounds: min xyz, pad, max xyz, pad. Local bounds (mesh table) times `world`; recomputed for
        /// rows in the log, and on demand by a query. Two 4-lane vectors, so a cull step is two aligned loads.
        hot   world_bounds: [f32; 8]  @ Core, loop(cull, occlusion);
        /// The layers the drawable is on; a pass draws the layers in its mask.
        hot   layer_mask:   u32       @ Ts,   loop(cull), group(FLAGS);
        /// The renderer's slot in the visibility service; indexes the view inputs. `0xFFFFFFFF`: none, always drawn
        /// at level 0.
        hot   vis_slot:     u32       @ Ts,   loop(lists), group(FLAGS);
        /// The order key inside a pass list (today `ThinDrawable.id`), so blended instances keep their order.
        hot   sort_id:      u32       @ Ts,   loop(lists, sort), group(FLAGS);
        /// One bit a view: in that view's lists this frame (up to 32 views a frame).
        hot   vis_mask:     u32       @ Core, loop(cull, lists);
        /// The LOD level the core chose. Unused in the proof (the level comes from the view inputs).
        hot   level:        u8        @ Core, loop(lod);
        /// Crossfade in. Unused in the proof.
        hot   fade_in:      f32       @ Core, loop(lod);
        /// Crossfade out. Unused in the proof.
        hot   fade_out:     f32       @ Core, loop(lod);
        /// Hash of (mesh, material slots, casting, queue, perObject). Unused in the proof (TypeScript assigns the
        /// batches, `level_batch`).
        hot   batch_key:    u64       @ Core, loop(batch, sort);
        /// `MeshRenderer.sortingOffset` (ADR 0779); read for transparent rows only. Unused in the proof.
        hot   sort_offset:  f32       @ Ts,   loop(sort), group(FLAGS);
        /// The batch row (table 2) of each LOD level; index 0 is the full mesh, an impostor is one more level; 0: no
        /// such level.
        dirty level_batch:  [u32; 8]  @ Ts,   loop(lists), group(MESH);
        /// From the ECS's `LocalToWorld`, origin-relative (the writer has subtracted the render origin).
        dirty world:        [f32; 16] @ Ts,   loop(bounds, upload), group(TRANSFORM), align(64);
        /// Copied from `world` in `frame_begin` for rows in the log: the previous frame's matrix (velocity).
        dirty prev_world:   [f32; 16] @ Core, loop(upload), align(64);
        /// `MeshId` of level 0.
        dirty mesh:         u32       @ Ts,   loop(batch), group(MESH);
        /// First entry in the material-slot arena. Unused in the proof.
        dirty mat_first:    u32       @ Ts,   loop(batch), group(MATERIAL);
        /// Entries in the material-slot arena. Unused in the proof.
        dirty mat_count:    u16       @ Ts,   loop(batch), group(MATERIAL);
        /// LOD group; 0: none. Unused in the proof.
        dirty lod_group:    u32       @ Ts,   loop(lod), group(MESH);
        /// LOD bias. Unused in the proof.
        dirty lod_bias:     f32       @ Ts,   loop(lod), group(MESH);
        /// The render layer (queue order within a pass).
        dirty render_layer: u8        @ Ts,   loop(batch), group(FLAGS);
        /// Four vec4: lightmap scale and offset, tint, fade (`x`), user data.
        dirty params:       [f32; 16] @ Ts,   loop(upload), group(PARAMS);
        /// Lightmap texture id. Unused in the proof.
        dirty lightmap:     u32       @ Ts,   loop(batch), group(MATERIAL);
        /// Probe volume index. Unused in the proof.
        dirty probe:        u32       @ Ts,   loop(batch), group(MATERIAL);
        /// Offset into the skin palette arena. Unused in the proof.
        cold  skin_palette: u32       @ Ts,   loop(skin), group(IDENTITY);
        /// The skin instance the core keeps the palette's data for. Unused in the proof.
        cold  skin_mesh_instance: u32 @ Ts,   loop(skin), group(IDENTITY);
        /// The ECS entity id; returned by picking.
        cold  owner:        u32       @ Ts,   loop(pick, query), group(IDENTITY);
        /// Revision 2 (appended: a revision adds columns after the ones it found). The batch row a casters pass
        /// draws at each LOD level, as `level_batch` for the view passes: the same batch but from the model's
        /// impostor level on, where a caster keeps its last mesh level (a card turned to the light would cast a flat
        /// shape); 0: no such level.
        dirty caster_batch: [u32; 8]  @ Ts,   loop(casters), group(MESH);
        /// Revision 7. Its occlusion role, one of the `OCCLUSION_ROLE_*` constants (`render_core::occlusion::role`):
        /// 0 auto (occludes when it can, and is tested), 1 occluder, 2 occludee, 3 none (its group is never hidden).
        /// Read with `frame_flags::OCCLUSION`.
        hot   occlusion_role: u8      @ Ts,   loop(occlusion), group(FLAGS);
        /// Revision 7. The occluder it occludes with (an id `occlusion_occluder` declared); 0: none.
        hot   occluder:     u32       @ Ts,   loop(occlusion), group(FLAGS);
        /// Revision 11 (task D24). The static block the drawable is a row of: a row (the handle's index, as
        /// `lod_group`) of the static block table (id 23), a loaded cell's or an HLOD proxy's; 0: none. A
        /// drawable of a block draws only where its `layer_mask` meets the block's, an HLOD proxy's with the block's
        /// `fade`. With this the table holds 32 columns, the most a packet section names.
        cold  block:        u32       @ Ts,   loop(lists), group(IDENTITY);
    }
    dirty_groups { TRANSFORM, MESH, MATERIAL, FLAGS, PARAMS, IDENTITY }
}

// Tables 2 to 13 (proof-layouts.md, as amended by R34 and R39). The spec gives the writer of each column, and the heat
// and the loops only for the drawable, so the rest follow `Drawable`'s rule: a column read every frame by a loop is
// `hot` and names the loop (the loop names are taken from the prose of sections 1 to 3); a column read only on an
// event or once at creation is `cold`. Revision 1 (R45) made four columns the review found read for every row `hot`.
//
// Dirty groups (R39): tables 2 to 5 each have one, `ALL`, on every column TypeScript writes, since a written row of a
// small table travels whole. Tables 7 to 9 have none, and a list cannot have one.

wire_columns! {
    /// The batch table (id 2): one row for each distinct draw today's `MeshBatches` makes (`proof-layouts.md` 2.2).
    pub table Batch: family(RENDER, RENDER_VERSION), id(2), rows(u32), align(16) {
        /// Bit set of `batch_flags`: live, thin, castShadow, receiveShadow, fade, lightmap, clustered, gpuCulled.
        hot   flags:         u16 @ Ts, loop(lists), group(ALL);
        /// `MeshId` of this batch's mesh (a LOD level's own mesh).
        cold  mesh:          u32 @ Ts, group(ALL);
        /// `MaterialId` (table 5); the proof reads its cutout state. The first of `material_count` rows (revision 2).
        cold  material:      u32 @ Ts, group(ALL);
        /// First primitive of the batch in the submesh table (table 4).
        cold  submesh_first: u32 @ Ts, group(ALL);
        /// Primitives of the batch in the submesh table.
        cold  submesh_count: u16 @ Ts, group(ALL);
        /// Revision 2. The batch row of this batch's crossfade variant (the same draw with `FADE`, whose instances
        /// carry `inst_fade`); 0: it has none, and its instances never crossfade. Read where a view's `fade` is not 0.
        hot   fade_batch:    u32 @ Ts, loop(lists), group(ALL);
        /// Revision 2. How many material rows the batch has, from `material` on, one a material slot: a primitive
        /// draws with row `material + min(Submesh.material_slot, material_count - 1)`.
        cold  material_count: u16 @ Ts, group(ALL);
        /// Revision 11 (tasks D5a, D21′; ruling R99: bound in CM3, received in CM4). The lightmap atlas its instances
        /// read, a row (the handle's index) of the lightmap table (id 31), as Babylon binds a lightmap a batch
        /// (`lightmapPlugin.ts`); read with `batch_flags::LIGHTMAP`, each instance's rectangle in its `inst_st`. 0:
        /// none. (`Drawable.lightmap`, the proof's "texture id", stays unused.)
        cold  lightmap:      u32 @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// The mesh table (id 3): written when a mesh is created or its geometry changes (`proof-layouts.md` 2.3).
    pub table Mesh: family(RENDER, RENDER_VERSION), id(3), rows(u32), align(16) {
        /// Bit set of `mesh_flags`: live, hasCpuCopy, skinned.
        cold  flags:           u16      @ Ts, group(ALL);
        /// Index into the generated vertex-layout table: position only, or position with one UV set.
        cold  vertex_layout:   u16      @ Ts, group(ALL);
        /// One of `mesh_index_format`: 0 16-bit indices, 1 32-bit.
        cold  index_format:    u8       @ Ts, group(ALL);
        // P2-L1 question: the spec gives no writer for `residency`, `lod_level`, `cpu_geom_offset` or `cpu_geom_len`
        // (all unused in the proof); each is set to Ts, which writes the mesh row. The rows sum to 92 B, 95 with the
        // hidden columns; the spec says 96 B (see tests/layout.rs).
        /// Residency. Unused in the proof.
        cold  residency:       u8       @ Ts, group(ALL);
        /// Vertices in the vertex buffer.
        cold  vertex_count:    u32      @ Ts, group(ALL);
        /// Indices in the index buffer.
        cold  index_count:     u32      @ Ts, group(ALL);
        /// Min xyz, max xyz, in model space. Read for every written drawable row: its world bounds are these times
        /// `world`.
        hot   local_bounds:    [f32; 6] @ Ts, loop(bounds), group(ALL);
        /// First submesh of the mesh (table 4).
        cold  submesh_first:   u32      @ Ts, group(ALL);
        /// Submeshes of the mesh.
        cold  submesh_count:   u16      @ Ts, group(ALL);
        /// LOD level data. Unused in the proof.
        cold  lod_level:       [u32; 8] @ Ts, group(ALL);
        /// Core-private GPU vertex buffer id; 0 until uploaded.
        cold  gpu_vertex:      u32      @ Core;
        /// Core-private GPU index buffer id; 0 until uploaded.
        cold  gpu_index:       u32      @ Core;
        /// Offset of the CPU copy. Unused in the proof.
        cold  cpu_geom_offset: u32      @ Ts, group(ALL);
        /// Length of the CPU copy. Unused in the proof.
        cold  cpu_geom_len:    u32      @ Ts, group(ALL);
        // Revision 11, appended (seam S0a of CM3): a mesh of several streams (task D24's arena), the skin and morph
        // kernel's inputs (D14, ruling R93), and the cluster model a mesh's clustered form is (D8b′).
        /// Revision 11. Bits of `mesh_streams`: the streams the mesh has beside its interleaved `vertex_layout`
        /// stream, in its bytes after the interleaved vertices, in bit order. 0: none (every mesh of revision 10).
        cold  streams:         u16      @ Ts, group(ALL);
        /// Revision 11. Morph targets in its `MORPHS` stream; 0: none.
        cold  morph_targets:   u16      @ Ts, group(ALL);
        /// Revision 11. The cluster model of the mesh's clustered form, a row (the handle's index) of the cluster
        /// model table (id 24): a `CLUSTERED` drawable whose level-0 `mesh` this is draws through it in a pass flagged
        /// `pass_flags::CLUSTERS`. 0: none.
        cold  cluster_model:   u32      @ Ts, group(ALL);
        /// Revision 11. Core-private: where the mesh's streams are in the core's mesh arena (task D24 says how); 0
        /// until uploaded.
        cold  gpu_streams:     u32      @ Core;
        // Revision 15, appended (CM4's seam S4).
        /// Revision 15. One of `field_shape`: what the mesh is in the distance field. 0: nothing.
        cold  field_shape:     u8       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// The submesh table (id 4), written with its mesh (`proof-layouts.md` 2.3).
    pub table Submesh: family(RENDER, RENDER_VERSION), id(4), rows(u32), align(16) {
        /// First index of the primitive.
        cold  index_start:   u32 @ Ts, group(ALL);
        /// Indices of the primitive.
        cold  index_count:   u32 @ Ts, group(ALL);
        /// The material slot the primitive draws with.
        cold  material_slot: u16 @ Ts, group(ALL);
        // P2-L1 question: the spec names `flags` but no bits, so `submesh_flags` is empty.
        /// Bit set of `submesh_flags`.
        cold  flags:         u16 @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// The material table (id 5), the proof's subset (`proof-layouts.md` 2.4).
    pub table Material: family(RENDER, RENDER_VERSION), id(5), rows(u32), align(16) {
        // P2-L1 question: the design's remaining material header (160 B in all) is not given as columns, so none of it
        // is declared here. The spec's "unused" rule needs a name and a type for each column.
        /// One of `material_surface`: 0 opaque, 1 cutout, 2 transmissive, 3 transparent (ADR 0779).
        cold  surface:       u8       @ Ts, group(ALL);
        /// Bit set of `material_flags`: doubleSided, depthPrepass, shadowMoves, casts.
        cold  flags:         u8       @ Ts, group(ALL);
        /// Alpha cutoff; cutout only.
        cold  alpha_cutoff:  f32      @ Ts, group(ALL);
        /// Revision 6 (`alpha_texture` renamed, `api-and-models.md` section 4.5): the import slot
        /// (`seam_texture_import`, the host's `ImportSlots` table) of the texture whose alpha is tested; 0: none.
        /// **Until task B20 lands** the host still writes what revision 5 did, its own number `t` (1 and up) for the
        /// texture, and the cascade pass samples slot `IMPORT_SLOT_ALPHA_FIRST + t - 1`; B20 makes the value the slot.
        cold  alpha_slot:    u32      @ Ts, group(ALL);
        /// Scale xy, offset xy of the alpha texture.
        cold  alpha_uv:      [f32; 4] @ Ts, group(ALL);
        /// Bumped by TypeScript on any change.
        cold  version:       u32      @ Ts, group(ALL);
        // Revision 8, appended (`core-frame.md` section 5.2, C16): the surface the core frame's geometry template
        // (C15) and colour pass (F5) read, with texture handles of the core's texture table (`texture_alloc`'s
        // `TextureId`) where revision 8's first form had import slots. Zero means "the host said nothing": a row the
        // host has not given these is drawn with zero base colour and no texture, and has no `CORE_COMPOSES`.
        /// Revision 8. The base colour: linear rgb (0 to 1), and alpha in w (the opacity a cutout tests against
        /// `alpha_cutoff`, and a transparent surface blends by). Multiplied by `base_color_texture`'s sample.
        cold  base_color:    [f32; 4] @ Ts, group(ALL);
        /// Revision 8. Metallic, 0 to 1; multiplied by `metal_rough_texture`'s blue.
        cold  metallic:      f32      @ Ts, group(ALL);
        /// Revision 8. Perceptual roughness, 0 to 1; multiplied by `metal_rough_texture`'s green.
        cold  roughness:     f32      @ Ts, group(ALL);
        /// Revision 8. How strongly `normal_texture` bends the normal (Babylon's `bumpTexture.level`; 1: as drawn).
        cold  normal_scale:  f32      @ Ts, group(ALL);
        /// Revision 8. Emitted light: linear rgb, already times its intensity; w unused. Multiplied by
        /// `emissive_texture`'s sample.
        cold  emissive:      [f32; 4] @ Ts, group(ALL);
        /// Revision 8. The base colour texture (sRGB colour, alpha the opacity), a `TextureId` of the core's texture
        /// table; 0: none.
        cold  base_color_texture: u32 @ Ts, group(ALL);
        /// Revision 8. The normal map (tangent space, xy in red and green), a `TextureId`; 0: none (the
        /// interpolated normal is the shading normal).
        cold  normal_texture: u32     @ Ts, group(ALL);
        /// Revision 8. The metal and roughness texture (glTF's: roughness in green, metal in blue), a `TextureId`;
        /// 0: none.
        cold  metal_rough_texture: u32 @ Ts, group(ALL);
        /// Revision 8. The emissive texture (sRGB colour), a `TextureId`; 0: none.
        cold  emissive_texture: u32   @ Ts, group(ALL);
        /// Revision 8. Scale x, y, then offset x, y of the UV set the four textures are read with (the material's
        /// tiling): `uv × scale + offset`, as Babylon's texture matrix with no rotation (`uScale`, `vScale`,
        /// `uOffset`, `vOffset`); a scale of zero is read as 1 (a row the host has not given it).
        cold  uv_transform:  [f32; 4] @ Ts, group(ALL);
        /// Revision 8. The four textures' samplers: bits of `material_sampler`, `MATERIAL_SAMPLER_BITS` a texture, in
        /// the order of the `MATERIAL_TEXTURE_*` constants; each texture is read with its own sampler.
        cold  sampler:       u16      @ Ts, group(ALL);
        /// Revision 8. Bits of `surface_flags`: `CORE_COMPOSES` (the core frame can draw it), vertex colour, the
        /// normal map's convention, a transparent depth prepass.
        cold  surface_flags: u16      @ Ts, group(ALL);
        /// Revision 8. The geometry flags its pixels carry in the normal target's alpha (`render/geometryFlags.ts`,
        /// ADR 0785 section 6.6: receives decals, planar receiver).
        cold  geometry_flags: u8      @ Ts, group(ALL);
        /// Revision 8. The reactive mask its pixels write into the velocity target's blue (0 to 1; with
        /// `geometry_targets::REACTIVE`).
        cold  reactive:      f32      @ Ts, group(ALL);
        /// Revision 8. The dielectric F0 factor (Babylon's `metallicF0Factor`, the material's specular intensity,
        /// `builtinMaterials.ts`): the dielectric F0 is 0.04 (IOR 1.5) times it. 1 for a basic material; 0 is no
        /// reflection (a row the host has not given it has no `surface_flags::CORE_COMPOSES` and is not drawn).
        cold  f0_factor:     f32      @ Ts, group(ALL);
        /// Revision 9, appended. The rotation of the UV set the four textures are read with, radians, about the UV
        /// origin and before `uv_transform`'s scale and offset: Babylon's `wAng` with `homogeneousRotationInUVTransform`
        /// and the rotation centre at 0 (`babylon/liveTextureTransforms.ts`, `babylon/textureTransform.ts`):
        /// `u' = sx·(cos·u − sin·v) + ox`, `v' = sy·(sin·u + cos·v) + oy`. 0: none.
        cold  uv_rotation:   f32      @ Ts, group(ALL);
        // Revision 11, appended (task D18′): the shading model and its values.
        /// Revision 11. One of `shading_model`: 0 the built-in surface (every row of revision 10), 1 unlit, 2 hair, 3
        /// skin, 4 eye, 5 subsurface, 6 sprite, 7 an impostor card.
        cold  shading_model: u8       @ Ts, group(ALL);
        /// Revision 11. The shading model's values, two vec4 (`render/feature/slots.ts`' `shadingParams`): what
        /// `shading_model` names of each (an eye's iris, an impostor's frames); 0 for the built-in surface. Words the
        /// model names nothing for are reserved and zero.
        cold  shading_params: [f32; 8] @ Ts, group(ALL);
        // Revision 12, appended (seam S0g; tasks D6, D5a, D22): the material's words of its pipelines' key. With
        // `shading_model` they are everything `render_shader::key::ShaderKey` holds beyond the pass's own first word
        // (the template's bits): the shader id, the keywords' word, the features' word and the models' word.
        /// Revision 12. The material's shader: 0 the built-in `lit` (every row of revision 11), 1 to 8 the other
        /// built-in shaders (`render_shader::context::BUILTIN_SHADERS`), from 9 on a registered shader's id (a
        /// shader graph's or a shader asset's: `shader_register`), the same from session to session. A shader
        /// nobody registered has no pipeline: its draws are skipped and counted.
        cold  shader:        u32      @ Ts, group(ALL);
        /// Revision 12. The keywords the material turns on, 64 bits as two words, the low word first: bit `i` is
        /// the `i`-th keyword of the material's shader (`KW_*`, in the order the shader was registered with). 0 for
        /// a built-in shader. A bit past the shader's keywords has no pipeline.
        cold  keywords:      [u32; 2] @ Ts, group(ALL);
        /// Revision 12. The frame's features the material turns on (a plugin's code behind a feature), 64 bits as
        /// two words, the low word first: bit `i` is the `i`-th feature the core has registered (append-only, the
        /// design's `features.json`). 0: none. A bit past the registered features has no pipeline.
        cold  features:      [u32; 2] @ Ts, group(ALL);
        /// Revision 12 (the design's `valuesOffset` and `valuesSize`, `api-and-models.md` section 3.3; tasks D6, D5a,
        /// D22). Where the material's own values are, the uniform block its registered shader or its plugins
        /// declare beyond the surface columns: the host buffer's handle (`buffer_alloc`, uniform usage) they are in,
        /// the byte offset of this material's block (a multiple of 256, the device's dynamic-offset alignment), the
        /// block's bytes, and one word reserved, zero. All 0: none, every row of revision 11. **Reserved for D6**,
        /// the first task with such a block, as revision 11 reserved the kinds' data handles: it binds what these
        /// name, and may read the handle as another store's if a host buffer proves the wrong one.
        cold  values:        [u32; 4] @ Ts, group(ALL);
        /// Revision 12 (the design's `textures[16]`, section 3.3; tasks D6, D5a, D22). The textures a registered
        /// shader or a plugin reads beyond the surface's four: `TextureId`s of the core's texture table, 0 none,
        /// slots 4 to 11 of the material, the first the built-in surface's ambient occlusion map
        /// (`material_texture::OCCLUSION`, task D24b's ask). 12 in all, not the design's 16: a pass binds its own
        /// textures beside a material's, and WebGPU's default limit is 16 sampled textures a stage; how many a
        /// shader may read is checked when it is registered.
        cold  textures:      [u32; 8] @ Ts, group(ALL);
        /// Revision 12. The samplers of `textures`: bits of `material_sampler`, `MATERIAL_SAMPLER_BITS` a texture,
        /// texture `4 + t` at bits `4t`, as `sampler` holds the first four's.
        cold  texture_samplers: u32   @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// The view inputs (id 6; a list): one row a visibility slot a view, `views × vis_slots` rows. View `v`'s block
    /// starts at row `v × vis_slots`: `table_column_ptr(6, column)` gives the column's base and the host adds the
    /// offset (R43). TypeScript fills them from the visibility service's answer, whole, each frame; the core only
    /// reads them (`proof-layouts.md` 2.5).
    pub list ViewInputs: family(RENDER, RENDER_VERSION), id(6), rows(u32), align(16) {
        /// The LOD level to draw; 255: culled by LOD.
        hot   levels:        u8  @ Ts, loop(lists);
        /// 0 seen; 1 off screen; 2 occluded.
        hot   hidden:        u8  @ Ts, loop(lists);
        /// The outgoing level while a crossfade runs; 255: none.
        hot   fade_levels:   u8  @ Ts, loop(lists);
        /// The level to cast with; 255: does not cast. Only for a view with the `casters` flag.
        hot   caster_levels: u8  @ Ts, loop(casters);
        /// The crossfade's progress.
        hot   fade:          f32 @ Ts, loop(lists);
    }
}

wire_columns! {
    /// The view table (id 7), written by TypeScript (R34: a table, not a record). One row a planned view (`ViewRow`,
    /// `proof-layouts.md` 2.5).
    pub table View: family(RENDER, RENDER_VERSION), id(7), rows(u32), align(16) {
        /// The view's id.
        hot   view_id:        u32      @ Ts, loop(views);
        /// The adapter's view key, hashed.
        hot   key_hash:       u32      @ Ts, loop(views);
        /// 0 camera, 1 texture, 2 scene view, 3 preview, 4 probe.
        hot   kind:           u8       @ Ts, loop(views);
        /// Cascades the view has.
        hot   cascade_count:  u8       @ Ts, loop(views);
        /// Bit set of `view_flags`: main, casters.
        hot   flags:          u16      @ Ts, loop(views);
        /// Drawn width.
        hot   width:          u16      @ Ts, loop(views);
        /// Drawn height.
        hot   height:         u16      @ Ts, loop(views);
        /// Dynamic resolution scale.
        hot   dr_scale:       f32      @ Ts, loop(views);
        /// Near plane distance.
        hot   near:           f32      @ Ts, loop(views);
        /// Far plane distance.
        hot   far:            f32      @ Ts, loop(views);
        /// Vertical field of view.
        hot   fov_y:          f32      @ Ts, loop(views);
        /// Jitter, x and y, in NDC units (`2 × pixels / size`): what the projection adds to x/w and y/w.
        hot   jitter:         [f32; 2] @ Ts, loop(views);
        /// The view's projection times view, depth 0 to 1, with this frame's `jitter` already in it.
        hot   view_projection: [f32; 16] @ Ts, loop(cull);
        /// Six planes of four floats: near, far, left, right, bottom, top; a point is inside where the value is at least 0.
        hot   planes:         [f32; 24] @ Ts, loop(cull);
        /// Draw calls per queue. Written by the core.
        hot   draws_per_queue: [u32; 8] @ Core, loop(views);
        // P2-L1 question: the spec gives no writer for `lod_counts` (unused in the proof); it is set to Core, which
        // writes the counts of the core's LOD pass.
        /// Draws per LOD level. Unused in the proof.
        hot   lod_counts:     [u32; 4] @ Core, loop(views);
        // Revision 6, appended (`api-and-models.md` sections 3.3 and 3.5): what `plan_views` (task B16, `render-plan`,
        // page-side in the worker build, so `@ Ts` as every view column the page writes) adds of `planFrame()`'s
        // output. Zero until B16 fills them; the proof's TypeScript writer leaves them zero.
        /// Revision 6. The view's world-to-view matrix: column-major, left-handed, +Y up, +Z forward, relative to
        /// the render origin (the inverse of the camera's `ViewRequest.world`).
        cold  view_matrix:    [f32; 16] @ Ts;
        /// Revision 6. The view's projection, depth 0 to 1, with this frame's jitter: `view_projection` is this times
        /// `view_matrix`.
        cold  projection:     [f32; 16] @ Ts;
        /// Revision 6. Where the view draws: x, y, width, height as fractions of its target, from the bottom left
        /// (ADR 0056; `planFrame()`'s output rectangle). A texture view's is the whole texture: 0, 0, 1, 1.
        cold  rect:           [f32; 4]  @ Ts;
        /// Revision 6. The colour the view clears to (rgb, sRGB 0 to 1) in xyz; w 1 to clear, 0 to draw over the
        /// views before it (`planFrame()`'s `clear`).
        cold  clear:          [f32; 4]  @ Ts;
        /// Revision 6. The editor's backdrop (ADR 0111): rgb (sRGB) shown behind the scene and not tone mapped with
        /// it; w 1 when the view has one, 0 for none.
        cold  backdrop:       [f32; 4]  @ Ts;
        /// Revision 6. The host's id of the view's resolved post settings (`ViewRequest.post` carried through; the
        /// host owns the id and what it names); 0: none.
        cold  post:           u32       @ Ts;
        // Revision 8, appended (`core-frame.md` section 5.2, C16): what the core frame's geometry pass reads of a
        // view, and where the view presents. `plan_views` writes them (`render-plan`'s `views.rs` says how): the
        // previous frame's values from what it kept of the view's id, the target values from the view's request.
        /// Revision 8. The view's `view_projection` of the frame before (velocity), with that frame's jitter in it;
        /// this frame's own for a view new this frame, so a still camera has no motion. Origin-relative to the frame before's render origin (see
        /// `origin_shift`).
        cold  prev_view_projection: [f32; 16] @ Ts;
        /// Revision 8. Where the view draws in its allocated targets: u0, v0, u1, v1 as fractions of the targets'
        /// size (`ViewportScale`, ADR 0780 section 2.1): the drawn size over the allocated, in texture coordinates (u
        /// from the left, v from the top). 0, 0, 1, 1 at full resolution.
        cold  viewport:       [f32; 4]  @ Ts;
        /// Revision 8. The view's `jitter` of the frame before (velocity), in NDC units as `jitter` is; this frame's
        /// own for a view new this frame.
        cold  prev_jitter:    [f32; 2]  @ Ts;
        /// Revision 8. How far the render origin moved since the frame before (ADR 0786): x, y, z in metres, this
        /// frame's `FrameSettings.render_origin` less the frame before's; w unused. A point's place in the frame
        /// before's origin-relative space is its place now plus this.
        cold  origin_shift:   [f32; 4]  @ Ts;
        /// Revision 8. Bits of `geometry_targets`: the outputs the view's geometry pass writes (the host's pass plan;
        /// a pipeline key's part). 0: the view has no geometry pass.
        cold  geometry_targets: u16     @ Ts;
        /// Revision 8. The present surface the view's finish is drawn onto (`present_surface_attach`'s handle, the
        /// core's); 0: none (a render-texture camera's view, or a frame that presents nothing).
        cold  present_surface: u32      @ Ts;
        // Revision 9, appended: the camera's tone map (Babylon's finish reads both from the camera's PostProcessing
        // component, `babylon/postChain.ts:307`; `postEffects.ts`' `resolvePostEffects`). The host writes them into
        // the planned rows after `plan_views`, which writes 0 in both for every row it writes. With these the view
        // table holds 32 columns, the most a packet section's mask names: a later view input goes into table 20.
        /// Revision 9. One of `tone_curve`: the curve the view's tone map draws with. 0, none: a camera with no
        /// enabled PostProcessing component.
        cold  tone_curve:     u8        @ Ts;
        /// Revision 9. What the view's linear colour is multiplied by before the curve (the camera's exposure,
        /// `resolvePostEffects`' `exposure`). A value that is not finite and above zero (0: a host that said nothing)
        /// reads 1, Babylon's exposure with no PostProcessing component; a host that means 0 writes the least normal
        /// `f32`.
        cold  exposure:       f32       @ Ts;
    }
}

wire_columns! {
    /// The pass table (id 8), rewritten each frame: what lists to build (`proof-layouts.md` 2.6).
    ///
    /// **Who writes** (revision 10, ruling R79; every column `Both`): on the hybrid frame, TypeScript writes every row.
    /// On a core frame (`frame_flags::CORE_FRAME`), TypeScript writes rows 0 to `FrameSettings.pass_count` (the views'
    /// geometry rows, kind 7, `frame/viewRows.ts`) between `frame_begin` and `plan`, and the core's plan (task F8,
    /// before batching) appends the casters' row (kind 1) and the shadow rows (kinds 2 to 6) after them, as many as
    /// `Capacities.passes` leaves room for (the rest left out and counted). `PlanSummary.pass_count` is the frame's
    /// rows, the core's included.
    pub table Pass: family(RENDER, RENDER_VERSION), id(8), rows(u32), align(16) {
        /// 0 view, 1 casters, 2 cascade (`pass_kind` constants).
        hot   kind:          u8  @ Both, loop(lists);
        /// Cascade only, one of `pass_which`: 0 all, 1 still, 2 moving.
        hot   which:         u8  @ Both, loop(lists);
        /// Bit set of `pass_flags`: clusters, seenOnly.
        hot   flags:         u16 @ Both, loop(lists);
        /// Kinds 0 and 1: the view's row. Kind 2: the cascade view's row.
        hot   view:          u16 @ Both, loop(lists);
        /// The layers the pass draws, low 16.
        hot   layer_mask_lo: u16 @ Both, loop(lists);
        /// The layers the pass draws, high 16.
        hot   layer_mask_hi: u16 @ Both, loop(lists);
        /// The adapter's pass key, hashed, so the adapter matches ranges to its own passes.
        cold  key_hash:      u32 @ Both;
        // Revision 7, appended (`api-and-models.md` section 4.5): the group call's columns. Zero for a pass of no group.
        /// Revision 7. The import slot (`seam_texture_import`) of the texture the pass draws into (a shadow map, a
        /// cache layer's target); 0: none. Always 0 on a core frame, whose targets are the frame graph's
        /// (`graph_target`).
        cold  target_slot:   u16 @ Both;
        /// Revision 7. The array layer of `target_slot` the pass draws into; on a core frame (revision 10), the layer
        /// of the frame graph's target `graph_target` names.
        cold  target_layer:  u16 @ Both;
        /// Revision 7. A cache copy's (kinds 5 and 6) source texture's import slot; 0: none. Always 0 on a core frame.
        cold  source_slot:   u16 @ Both;
        /// Revision 7. The array layer of `source_slot` it copies from; on a core frame (revision 10), the layer of the
        /// cache of the target `graph_target` names (kind 5 copies it into `target_layer`, kind 6 from it).
        cold  source_layer:  u16 @ Both;
        /// Revision 7. Bit 0 the depth target, bits 1 to 6 the colour targets: 1 loads what the target holds, 0
        /// clears it.
        cold  load_mask:     u8  @ Both;
        /// Revision 7. The group the pass runs in: 0 none (the proof's seams or `execute`), `GROUP_DEPTH` (1) the
        /// depth group, run by `execute_group(GROUP_DEPTH)` in row order.
        hot   group:         u8  @ Both, loop(lists);
        // Revision 10, appended (seam S0a): the core frame's shadow targets.
        /// Revision 10. One of `shadow_target`: the core frame's shadow target a row of kinds 2 to 6 draws into,
        /// saves or restores (1 `shadow.cascades`, 2 `shadow.spot`, 3 `shadow.point`), whose layers `target_layer`
        /// and `source_layer` are. 0 (`SHADOW_TARGET_IMPORT`): none of the core frame's, so `target_slot` and
        /// `source_slot` are import slots (every hybrid row, and rows of kinds 0, 1 and 7).
        cold  graph_target:  u8  @ Both;
    }
}

wire_columns! {
    /// The cascade view table (id 9; `CascadeView`, `proof-layouts.md` 2.7): one row a cascade or a local shadow view.
    ///
    /// **Who writes** (revision 10, ruling R79; every column `Both`): on the hybrid frame, TypeScript, from Babylon's
    /// generator and the cascade cache, `FrameSettings.cascade_count` rows. On a core frame (`frame_flags::CORE_FRAME`)
    /// the host writes none (`cascade_count` 0) and the core's plan (task F8) writes every row from row 0, from the
    /// light table and the tier values in `FrameSettings`: a cascaded light's rows one after another, nearest cascade
    /// first, the lights in light row order with the frame's main light (`light_flags::MAIN`) first when it is
    /// cascaded; then the local lights' shadow views. `PlanSummary.cascade_count` is the frame's rows.
    pub table CascadeView: family(RENDER, RENDER_VERSION), id(9), rows(u32), align(16) {
        /// The list index today's cascade keys use. On a core frame (revision 10): the light's row in the light table
        /// (14).
        cold  light:         u32      @ Both;
        /// The texture array layer. On a core frame (revision 10): the layer of the frame graph's target the row draws
        /// (`shadow.cascades`, or for a shadow view `shadow.spot` or `shadow.point`).
        cold  layer:         u8       @ Both;
        /// Planes in use, at most 16. Read with `planes`, for every cascade.
        hot   plane_count:   u8       @ Both, loop(cascades);
        /// Bit set of `cascade_flags`: cached, reverseZ.
        cold  flags:         u16      @ Both;
        /// Map size.
        cold  map_size:      u16      @ Both;
        /// The imported texture's slot (architecture §3.2). Always 0 on a core frame (revision 10).
        cold  texture_slot:  u16      @ Both;
        /// The cascade's transform matrix.
        hot   view_projection: [f32; 16] @ Both, loop(cascades);
        /// 16 planes of four floats, pointing inwards.
        hot   planes:        [f32; 64] @ Both, loop(cascades);
        /// x, y, z, threshold: the small-caster rule.
        hot   caster_size:   [f32; 4]  @ Both, loop(cascades);
        /// Depth bias.
        cold  depth_bias:    f32      @ Both;
        /// Normal bias.
        cold  normal_bias:   f32      @ Both;
        /// Minimum depth.
        cold  min_z:         f32      @ Both;
        /// Maximum depth.
        cold  max_z:         f32      @ Both;
        /// Revision 3. The direction the light travels, normalised (x, y, z; the fourth is unused): the normal bias
        /// moves a vertex against its normal by `normal_bias` times the sine of the angle between the normal and the
        /// way to the light.
        cold  light_dir:     [f32; 4] @ Both;
        /// Revision 7 (the row read as a **shadow view**, `cascade_flags::LOCAL_SPOT` or `LOCAL_POINT`): x, y, z the
        /// light's position, origin-relative metres; w its range in metres (a point map's depth is the distance to
        /// the light over it). Zero for a cascade.
        cold  light_pos:     [f32; 4] @ Both;
        // Revision 10, appended (seam S0a): what the receiver and the tests read of a cascade's split.
        /// Revision 10. The cascade's split: x its near and y its far distance, in metres along +Z of the view space
        /// of the view the cascades follow (the frame's first view row with `view_flags::MAIN`, Babylon's first
        /// camera): Babylon's `prevBreakDistance` and `breakDistance` times the camera's range, plus its near, so y is
        /// the receiver's `viewFrustumZ` and y − x its `frustumLengths` (`CascadedShadowGenerator`). Zero for a shadow
        /// view, and on the hybrid frame (its writer leaves it).
        cold  split:         [f32; 2] @ Both;
    }
}

wire_columns! {
    /// The pass ranges (id 10; a list), written by the core: sorted by pass, then by batch row (`PassRange`,
    /// `proof-layouts.md` 3.2). `capacities.ranges` rows (R44).
    pub list PassRange: family(RENDER, RENDER_VERSION), id(10), rows(u32), align(16) {
        /// The pass's row.
        hot   pass:    u16 @ Core, loop(upload);
        /// Bit set of `range_flags`: changed.
        hot   flags:   u16 @ Core, loop(upload);
        /// The batch's row.
        hot   batch:   u32 @ Core, loop(upload);
        /// First entry of the range in the instance streams.
        hot   first:   u32 @ Core, loop(upload);
        /// Entries of the range.
        hot   count:   u32 @ Core, loop(upload);
    }
}

wire_columns! {
    /// The casters (id 11; a list), written by the core, one row a casting instance and submesh (`CasterRow`,
    /// `proof-layouts.md` 3.3). `capacities.casters` rows (R44).
    pub list Caster: family(RENDER, RENDER_VERSION), id(11), rows(u32), align(16) {
        /// Stable while the drawable lives: the core assigns it, so nothing is matched by hash. The feed reads it for
        /// every row.
        hot   caster_id:   u32      @ Core, loop(feed);
        /// The drawable row.
        hot   drawable:    u32      @ Core, loop(casters);
        /// The submesh.
        cold  submesh:     u16      @ Core;
        /// Bit set of `caster_flags`: moved, moving, mirrored, hidden, cutout.
        hot   flags:       u16      @ Core, loop(feed);
        /// Index into the instance streams; its world matrix is `inst_world[instance]`.
        hot   instance:    u32      @ Core, loop(feed);
        /// World min xyz, max xyz.
        hot   bounds:      [f32; 6] @ Core, loop(cascades);
        /// Bumped when the row's matrix or mesh changes. The feed reads it for every row.
        hot   version:     u32      @ Core, loop(feed);
        // P2-L1 question: `batch` is marked (rev) in the spec; it is declared as the spec gives it.
        /// The batch's row (provisional).
        cold  batch:       u32      @ Core;
    }
}

wire_columns! {
    /// The moved list (id 12; a list): one `u32` column, the caster rows whose `moved` flag is set (`proof-layouts.md`
    /// 3.3). `capacities.casters` rows (R44).
    pub list Moved: family(RENDER, RENDER_VERSION), id(12), rows(u32), align(16) {
        // P2-L1 question: the spec does not name the one column; it is called `caster` here (the index of a caster row).
        /// The caster rows whose `moved` flag is set.
        hot   caster:  u32 @ Core, loop(feed);
    }
}

wire_columns! {
    /// The instance streams (id 13; a list), written by the core, all ranges back to back (`proof-layouts.md` 3.2). The
    /// columns are the R34 streams. `capacities.instances` rows (R44).
    pub list Instance: family(RENDER, RENDER_VERSION), id(13), rows(u32), align(16) {
        /// The format Babylon's thin-instance matrix buffer takes.
        hot   inst_world: [f32; 16] @ Core, loop(upload);
        /// The previous frame's matrix (`previousMatrix`).
        hot   inst_prev:  [f32; 16] @ Core, loop(upload);
        /// The crossfade; only where the batch has `fade`.
        hot   inst_fade:  f32       @ Core, loop(upload);
        /// The lightmap rectangle; only where the batch has `lightmap`.
        hot   inst_st:    [f32; 4]  @ Core, loop(upload);
        /// The drawable's row: the caster feed's map, and picking.
        hot   inst_row:   u32       @ Core, loop(feed, pick);
        /// Revision 4 (appended). Written for the entries of a range flagged `changed` only: where the instance was
        /// in last frame's range of the same pass row and batch row (counted from that range's first entry), with
        /// [`INST_WRITTEN`] set when its values may not be the ones it had there; [`INST_NEW`] for an instance that
        /// range did not have. What lets the adapter rewrite only what changed.
        hot   inst_from:  u32       @ Core, loop(feed);
        /// Revision 4 (appended; written where `inst_from` is): for an instance whose values are the ones it had,
        /// the end (counted from its range's first entry, exclusive) of the run of such instances it is in whose
        /// `inst_from` values follow one another; for any other, its own place plus one.
        hot   inst_run:   u32       @ Core, loop(feed);
    }
}

// Revision 6: B1's tables (`api-and-models.md` section 3.3). Ids follow the last table's. The light, probe and fog
// volume tables are row tables with handles (`LightId` and the others: the core allocates, the TypeScript writer
// writes and frees, section 3.2) and one dirty group, `ALL`, as the small tables of R39: a written row travels whole.
// The overlay's two are lists, rewritten whole each frame by the editor's overlay writer. **Declared, not held**: the
// scene module holds tables 1 to 13; until a later task gives it these, nothing allocates or reads their rows.
//
// Positions are metres relative to the render origin (`FrameSettings.render_origin`, ADR 0786: the writer subtracts
// it), left-handed, +Y up, +Z forward (ADR 0164). Directions are unit vectors in the same frame.

wire_columns! {
    /// Revision 6. The light table (id 14; `api-and-models.md` section 3.3): one row a `Light` component, written by
    /// the lighting writer (TypeScript). The core builds the per-view light lists, the cluster grid and the shadow
    /// work from it (task B9). The light culling loop reads `flags`, `kind`, `position_range`, `layer_mask` and
    /// `importance`; the rest is read when a light's GPU row is made again (dirty) or on an event (cold).
    pub table Light: family(RENDER, RENDER_VERSION), id(14), rows(u32), align(16) {
        /// Bit set of `light_flags`: live, enabled, castsShadows, contactShadows, main, baked.
        hot   flags:          u16      @ Ts, loop(lights), group(ALL);
        /// One of `light_kind`: 0 directional, 1 point, 2 spot, 3 ambient, 4 area.
        hot   kind:           u8       @ Ts, loop(lights), group(ALL);
        /// x, y, z: the light's position, metres, origin-relative; w: its range in metres, 0 for no limit. One
        /// aligned load a light for the culling loop's sphere test. Unused for a directional or ambient light.
        hot   position_range: [f32; 4] @ Ts, loop(lights), group(ALL);
        /// The layers the light lights (`1 << layer` of what it reaches); a view's list takes a light whose mask
        /// meets the view's.
        hot   layer_mask:     u32      @ Ts, loop(lights), group(ALL);
        /// The order a view's list keeps lights in when it holds more than its tier allows: larger first. Unitless,
        /// written by the host (today the many-lights rules' score).
        hot   importance:     f32      @ Ts, loop(lights), group(ALL);
        /// x, y, z: the way the light points (a node's +Z), a unit vector; an ambient light's up. w unused.
        dirty direction:      [f32; 4] @ Ts, loop(upload), group(ALL);
        /// r, g, b: the light's colour as linear light (the host decodes the component's by the exact sRGB curve: ruling
        /// R131; the core does not convert it). w unused.
        dirty color:          [f32; 4] @ Ts, loop(upload), group(ALL);
        /// The light's intensity, in `unit`.
        dirty intensity:      f32      @ Ts, loop(upload), group(ALL);
        /// One of `light_unit`: what `intensity` is measured in.
        cold  unit:           u8       @ Ts, group(ALL);
        /// A spot light's cone: the outer angle, then the inner angle where it is at full strength, each the whole
        /// cone's angle in radians (Babylon's `angle` and `angle × (1 − softness)`).
        dirty spot_angles:    [f32; 2] @ Ts, loop(upload), group(ALL);
        /// x, y, z: the light node's +X, a unit vector: an area light's width and a tube's length lie along it, and
        /// a cookie's x. w unused.
        dirty tangent:        [f32; 4] @ Ts, loop(upload), group(ALL);
        /// One of `area_shape`: 0 rectangle, 1 disc, 2 tube. An area light only.
        dirty area_shape:     u8       @ Ts, loop(upload), group(ALL);
        /// An area light's width (along `tangent`) and height, metres: a tube's length and diameter.
        dirty area_size:      [f32; 2] @ Ts, loop(upload), group(ALL);
        /// The emitter's size for soft shadows: a point or spot light's radius in metres, a directional light's
        /// angular diameter in radians (the sun is about 0.0093).
        dirty source_size:    f32      @ Ts, loop(upload), group(ALL);
        /// One of `shadow_filter`: 0 PCF, 1 PCSS. Read with `light_flags::CASTS_SHADOWS`.
        dirty shadow_filter:  u8       @ Ts, loop(shadows), group(ALL);
        /// One of `shadow_method`: 0 auto, 1 shadow map, 2 traced (where Many Lights is on).
        dirty shadow_method:  u8       @ Ts, loop(shadows), group(ALL);
        /// The shadow map's size as a power of two, `1 << shadow_size_log2` texels a side; 0: the quality tier's.
        dirty shadow_size_log2: u8     @ Ts, loop(shadows), group(ALL);
        /// A directional light's cascades; 0: the quality tier's.
        dirty cascade_count:  u8       @ Ts, loop(shadows), group(ALL);
        /// Depth bias, normal bias, softness (0 hard to 1), and a directional light's shadowed distance in metres
        /// (`Light.shadowArea`).
        dirty shadow_params:  [f32; 4] @ Ts, loop(shadows), group(ALL);
        /// The light's cookie: its rectangle's row in the cookie atlas (`CookieRect.row`) plus one; 0: none, and so
        /// does a row whose rectangle is not placed. (The text said an import slot until revision 15; no writer had
        /// written one and no reader read one. An area light's cookie is here as well: it needs no other column.)
        dirty cookie:         u32      @ Ts, loop(upload), group(ALL);
        /// A directional light's cookie tiling: metres one repeat covers (x, y), then its offset in metres (z, w).
        dirty cookie_tiling:  [f32; 4] @ Ts, loop(upload), group(ALL);
        /// The host's photometric profile for a spot light: its row in the host's IES atlas (since revision 15 an
        /// `IesProfile.row`) plus one; 0: none.
        dirty ies:            u32      @ Ts, loop(upload), group(ALL);
        /// How strongly the light lights volumetric fog, times its intensity; 0 keeps it out of the fog.
        dirty volumetric:     f32      @ Ts, loop(upload), group(ALL);
        /// How far contact shadows reach toward the light, metres. Read with `light_flags::CONTACT_SHADOWS`.
        dirty contact_shadow_length: f32 @ Ts, loop(upload), group(ALL);
        /// The ECS entity id of the light's node (the TypeScript side owns it); returned to the editor.
        cold  owner:          u32      @ Ts, group(ALL);
        /// Revision 7, appended. The most instances one face list of the light's local map holds (the rest is left
        /// out from its end and counted); 0: no limit. Read with `frame_flags::LOCAL_CASTERS`.
        dirty shadow_caster_budget: u32 @ Ts, loop(shadows), group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 6. The probe table (id 15; `api-and-models.md` section 3.3): one row a reflection probe, planar
    /// reflection probe or probe volume, written by TypeScript. The core's probe lookup (task B9) reads `flags`,
    /// `kind`, `position`, `extent`, `layer_mask` and `priority` for every live probe.
    pub table Probe: family(RENDER, RENDER_VERSION), id(15), rows(u32), align(16) {
        /// Bit set of `probe_flags`: live, enabled, boxProjection, realtime.
        hot   flags:          u16      @ Ts, loop(probes), group(ALL);
        /// One of `probe_kind`: 0 reflection, 1 planar, 2 volume.
        hot   kind:           u8       @ Ts, loop(probes), group(ALL);
        /// x, y, z: the box's centre (a planar probe's mirror's centre), metres, origin-relative. w unused.
        hot   position:       [f32; 4] @ Ts, loop(probes), group(ALL);
        /// x, y, z: half the box's size along its own axes, metres (a planar probe's z is 0). w unused.
        hot   extent:         [f32; 4] @ Ts, loop(probes), group(ALL);
        /// The layers the probe serves; a drawable whose `layer_mask` meets it may take it.
        hot   layer_mask:     u32      @ Ts, loop(probes), group(ALL);
        /// Where boxes overlap, the larger wins; at equal priority, the smaller box (ADR 0054's rule).
        hot   priority:       i32      @ Ts, loop(probes), group(ALL);
        /// The box's orientation as a unit quaternion (x, y, z, w; 0, 0, 0, 1 for a box along the world's axes). A
        /// planar probe's normal is its +Z.
        dirty rotation:       [f32; 4] @ Ts, loop(upload), group(ALL);
        /// Metres inside the box's faces where a surface starts blending towards this probe from a neighbour.
        dirty blend_distance: f32      @ Ts, loop(upload), group(ALL);
        /// Strength of the reflections (1 unchanged).
        dirty intensity:      f32      @ Ts, loop(upload), group(ALL);
        /// The import slot of the probe's capture (a cube, a planar reflection, a volume's atlas; the host's
        /// `ImportSlots` table, task B20); 0: not captured yet. On a frame the core draws (revision 15, task D13b) it
        /// is a `TextureId`, as a lightmap's are: a baked probe's cube or a volume's atlas; 0 for a probe the core
        /// captures (`capture_slot`).
        dirty texture:        u32      @ Ts, loop(upload), group(ALL);
        /// Bumped by TypeScript when the capture changes.
        dirty version:        u32      @ Ts, loop(upload), group(ALL);
        /// The ECS entity id of the probe's node (the TypeScript side owns it).
        cold  owner:          u32      @ Ts, group(ALL);
        // Revision 15 (milestone CM4, task D13b): the captures the core makes and filters itself (ruling R164).
        /// Revision 15, appended. The slot of the core's live captures the probe draws into, plus one: a cube for a
        /// reflection probe, a layer for a planar one. 0: the core captures nothing for it (a baked probe, whose
        /// cube is `texture`; a probe volume; a hybrid frame). With a slot, a change of `version` asks for a capture
        /// (`ReflectionProbe.capture()`, a move, a load), and `REALTIME` for one every frame.
        dirty capture_slot:  u16      @ Ts, loop(upload), group(ALL);
        /// Revision 15. Texels a side of the capture's faces: the tier's `reflectionProbes` through
        /// `render/probeBoxes.ts`' `PROBE_RESOLUTION` (128, 256 or 512); 0: probes are off, no capture.
        dirty resolution:     u16      @ Ts, loop(upload), group(ALL);
        /// Revision 15. The version of `texture`'s texels to prefilter by GGX: the host adds one when it has written
        /// others, and the core filters once a version. 0: `texture` is filtered as it comes (a baked `.env`) or
        /// there is none. A live capture (`capture_slot`) is filtered whenever it is drawn, whatever this holds.
        dirty prefilter_version: u32   @ Ts, loop(upload), group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 6. The fog volume table (id 16; ADR 0672, 0712): the environment's table of many rows
    /// (`api-and-models.md` section 3.3, "Environment (sky, IBL, fog volumes) are small tables of the same style"),
    /// one row a `FogVolume` component, written by TypeScript. The environment's one-of values are in
    /// `FrameSettings`. The core keeps the nearest volumes in view for the fog values (task B9).
    pub table FogVolume: family(RENDER, RENDER_VERSION), id(16), rows(u32), align(16) {
        /// Bit set of `fog_volume_flags`: live, enabled, volumetricOnly.
        hot   flags:          u16       @ Ts, loop(fog), group(ALL);
        /// World-space bounds of the ellipsoid: min xyz, pad, max xyz, pad, origin-relative metres. The core derives
        /// them from `world` for rows in the log.
        hot   world_bounds:   [f32; 8]  @ Core, loop(fog);
        /// The unit sphere's matrix: the node's `LocalToWorld` times the volume's radius, so the ellipsoid is the
        /// unit sphere under it. Column-major, left-handed, origin-relative (as `Drawable.world`).
        dirty world:          [f32; 16] @ Ts, loop(bounds, upload), group(ALL), align(64);
        /// r, g, b: the fog's colour (0 to 1, as the component gives it); w: its density at the centre, per metre.
        dirty color_density:  [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// 0: uniform with a hard edge; 1: thinning from the centre to nothing at the surface.
        dirty falloff:        f32       @ Ts, loop(upload), group(ALL);
        /// Volumetric fog's noise: x how much it breaks the volume up (0 to 1), y the patches' size in metres; z, w
        /// unused.
        dirty noise:          [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// How the noise drifts: x, y, z in metres a second; w unused.
        dirty wind:           [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// The host's id of the fog graph that makes the volume's medium in volumetric fog (ADR 0676); 0: the
        /// built-in one.
        dirty material:       u32       @ Ts, loop(upload), group(ALL);
        /// The ECS entity id of the volume's node (the TypeScript side owns it).
        cold  owner:          u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 6. The overlay's vertices (id 17; a list; `api-and-models.md` section 3.3, `OverlayVertex`, and section
    /// 9): the editor's gizmos, grid and guides, rewritten whole each frame by the overlay writer (TypeScript), drawn
    /// by the ranges of table 18. `capacities.overlay_vertices` rows.
    pub list OverlayVertex: family(RENDER, RENDER_VERSION), id(17), rows(u32), align(16) {
        /// The vertex: metres, origin-relative; with `overlay_vertex_flags::SCREEN`, the view's pixels from its top
        /// left (x, y; z unused).
        hot   position:       [f32; 3] @ Ts, loop(overlay);
        /// RGBA, 8 bits each, sRGB, red in the low byte.
        hot   color:          u32      @ Ts, loop(overlay);
        /// Bit set of `overlay_vertex_flags`: screen.
        hot   flags:          u32      @ Ts, loop(overlay);
    }
}

wire_columns! {
    /// Revision 6. The overlay's draw ranges (id 18; a list): which vertices of table 17 draw how, and in which view,
    /// in row order. Rewritten whole each frame with the vertices. `capacities.overlay_ranges` rows.
    pub list OverlayRange: family(RENDER, RENDER_VERSION), id(18), rows(u32), align(16) {
        /// The range's first row of table 17.
        hot   first:          u32 @ Ts, loop(overlay);
        /// The range's rows of table 17.
        hot   count:          u32 @ Ts, loop(overlay);
        /// The view's row (table 7) it draws in; `OVERLAY_VIEW_ANY`: the view flagged `OVERLAY`.
        hot   view:           u16 @ Ts, loop(overlay);
        /// One of `overlay_topology`: 0 lines, 1 triangles, 2 points.
        hot   topology:       u8  @ Ts, loop(overlay);
        /// Bit set of `overlay_range_flags`: noDepthTest, noDepthWrite, blend.
        hot   flags:          u8  @ Ts, loop(overlay);
    }
}

// Revision 7: the stages' inputs (seam T10; `docs/plans/2026-12-render-core-stages-rev7.md`). Ids follow table 18's.

wire_columns! {
    /// Revision 7. The LOD group table (id 19; task B4's input): one row a `LODGroup`, written by TypeScript, as the
    /// visibility service's selection input holds it (`SelectionGroups`, a row). A row table with handles and one dirty
    /// group, `ALL`, as the light table. Row 0 is "no group". A drawable names its group in `Drawable.lod_group`, by
    /// **row** (the handle's index, not the handle). `Capacities.lod_groups` rows. Read with `frame_flags::LOD_SELECT`.
    pub table LodGroup: family(RENDER, RENDER_VERSION), id(19), rows(u32), align(16) {
        /// Bit set of `lod_group_flags`: live.
        hot   flags:          u16       @ Ts, loop(lod), group(ALL);
        /// World bounding sphere: x, y, z origin-relative metres, radius.
        hot   sphere:         [f32; 4]  @ Ts, loop(lod), group(ALL);
        /// World size, the measure a level's height is taken of.
        hot   size:           f32       @ Ts, loop(lod), group(ALL);
        /// The transition heights (a share of the view's height), one a level, descending; entries from `count` on
        /// are not read.
        hot   heights:        [f32; 8]  @ Ts, loop(lod), group(ALL);
        /// Levels: 1 to 8.
        hot   count:          u8        @ Ts, loop(lod), group(ALL);
        /// -1 chooses; `n >= 0` always draws level `n`.
        hot   force_level:    i16       @ Ts, loop(lod), group(ALL);
        /// Seconds a level change crossfades over; 0 snaps.
        hot   fade_duration:  f32       @ Ts, loop(lod), group(ALL);
        /// The ECS entity id of the group's node (the TypeScript side owns it).
        cold  owner:          u32       @ Ts, group(ALL);
        // Revision 9, appended: the LOD stage's answer a group, which the host reads after `plan` (scripts'
        // `LODGroup.currentLevel` and `visibility` on the core frame, `frame/visibilityAnswer.ts`). Written for every
        // group row the stage holds, on a frame with `frame_flags::LOD_SELECT` only; a row never written reads 0 and 0,
        // level 0 drawn, as the visibility service answers with no camera.
        /// Revision 9. The level the group draws in the frame's main view (the first view row with `view_flags::MAIN`),
        /// after the hysteresis; `LEVEL_CULLED` (255): culled by LOD. 0 on a frame with no main view.
        cold  level:          u8        @ Core, loop(lod);
        /// Revision 9. One of `hidden`, in the same view: 0 seen, 1 off screen (the group's sphere outside the view's
        /// planes, the visibility service's own test), 2 occluded (the occlusion stage proved its drawables hidden,
        /// on a frame it ran for the view). 0 on a frame with no main view.
        cold  hidden:         u8        @ Core, loop(lod, occlusion);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 7. The views' parameters (id 20; a list): row `v` is view row `v` of table 7, `Capacities.views` rows,
    /// rewritten whole each frame by TypeScript with the view rows (`plan_views` writes the columns it knows). What the
    /// stages read of a camera in doubles (as the TypeScript computes: task B4 selects another level in `f32`), and
    /// what the view table has no room for (a packet section names at most 32 columns, and revision 8 takes six of the
    /// view table's eight left).
    pub list ViewParams: family(RENDER, RENDER_VERSION), id(20), rows(u32), align(16) {
        /// The camera's position, origin-relative metres: LOD's distance, occlusion's eye, the lights' camera.
        hot   eye:            [f64; 3] @ Ts, loop(lod, occlusion, lights);
        /// The vertical field of view of a perspective camera, radians (`View.fov_y` in doubles).
        hot   fov_y:          f64      @ Ts, loop(lod);
        /// Half the view's height of an orthographic camera, metres.
        hot   ortho_half_height: f64   @ Ts, loop(lod);
        /// The near plane's distance, metres (`View.near` in doubles).
        hot   near:           f64      @ Ts, loop(occlusion);
        /// The far plane's distance, metres.
        hot   far:            f64      @ Ts, loop(occlusion);
        /// The projection's x scale, `cot(fovY / 2) / aspect`.
        hot   sx:             f64      @ Ts, loop(occlusion);
        /// The projection's y scale, `cot(fovY / 2)`.
        hot   sy:             f64      @ Ts, loop(occlusion);
        /// The layers the camera draws (its culling mask). The occlusion stage reads it too (task O1: on a core
        /// frame a row is a member of a view only on one of the view's layers); the annotation, which is in no
        /// version, says so from revision 12.
        hot   layer_mask:     u32      @ Ts, loop(lights, occlusion);
        /// LOD levels coarser than the height chooses (a planar reflection's mirrored view: 1).
        hot   level_offset:   u8       @ Ts, loop(lod);
        /// 0: the view selects its own levels; `n`: it takes view row `n - 1`'s levels this frame (`levelsFrom:
        /// "parent"`). Only an earlier row: a later one (or its own) selects for itself.
        hot   lod_parent:     u8       @ Ts, loop(lod);
        /// The scene view's previewed LOD group (its row; 0: none).
        hot   preview_group:  u32      @ Ts, loop(lod);
        /// The level the previewed group draws; -1: culled.
        hot   preview_level:  i16      @ Ts, loop(lod);
        /// The target's width in pixels (the canvas's, or the render texture's): what the view is shown at.
        cold  target_width:   u16      @ Ts;
        /// The target's height in pixels.
        cold  target_height:  u16      @ Ts;
        /// The ECS entity id of the camera's node (the TypeScript side owns it).
        cold  owner:          u32      @ Ts;
        /// Revision 15, appended (task D10′). How strongly the picture put together over the frames is sharpened, 0 (not
        /// at all) to 1: the camera's `PostProcessing.sharpening` (`postEffects.ts`' `sharpeningOf`).
        cold  sharpening:     f32      @ Ts;
    }
}

// Revision 11: the object kinds' tables (milestone CM3's seam S0a; `layouts.md` section 12). Ids follow table 20's, up
// to 31, the last id `Diagnostics.rows_live_high` counts. The row tables have handles (the core allocates, the
// TypeScript writer writes and frees) and one dirty group, `ALL`, as the light table; their row 0 is "none", and every
// reference to one of their rows from another table is the **row** (the handle's index), as `Drawable.lod_group` is. The
// three lists (22, 27, 29) are rewritten whole each frame by TypeScript, as many rows as a `FrameSettings` count says.
// Positions are origin-relative metres. Nothing reads a table until its task's merge: every capacity is 0 until a writer
// raises it, so a frame of revision 10 draws as it did.

wire_columns! {
    /// Revision 11 (task D14, ruling R93). The skin instance table (id 21): one row a skinned mesh instance the skin
    /// and morph kernel runs for once a frame, whose output stream every pass of its drawables reads (Babylon's
    /// `skinKernel.ts` and `skinRuns.ts`: one run a mesh instance, its LOD levels' drawables sharing the output). A
    /// drawable names it in `Drawable.skin_mesh_instance`, by row. `Capacities.skin_instances` rows.
    pub table SkinInstance: family(RENDER, RENDER_VERSION), id(21), rows(u32), align(16) {
        /// Bit set of `skin_flags`: live.
        hot   flags:          u16       @ Ts, loop(skin), group(ALL);
        /// The `MeshId` whose streams the kernel reads (its interleaved position, normal and its `TANGENT`, `JOINTS`
        /// and `MORPHS` streams): the mesh of level 0, whose vertices every level shares.
        hot   mesh:           u32       @ Ts, loop(skin), group(ALL);
        /// The palette's first joint in the palette arena (`skin_palette_ptr`, `Palettes.ts`' run; the header joint
        /// is 0, so 0 is none): the joints are `model × inverse bind`, 12 floats each. Its drawables' `skin_palette`.
        hot   palette:        u32       @ Ts, loop(skin), group(ALL);
        /// Joints of its palette from `palette` (a joint index of the mesh's `JOINTS` stream at or past it reads the
        /// identity).
        hot   joints:         u16       @ Ts, loop(skin), group(ALL);
        /// The first of its morph weights in the morph weight list (id 22): an index into **this frame's** list.
        hot   morph_first:    u32       @ Ts, loop(skin), group(ALL);
        /// Its morph weights from `morph_first`, one a target of its mesh's (at most `Mesh.morph_targets`; a target
        /// past them weighs 0); 0: no morphs.
        hot   morph_count:    u16       @ Ts, loop(skin), group(ALL);
        /// Where its skinned vertices start in the core's skin output stream, in vertices of `SKIN_OUTPUT_STRIDE`
        /// (48) bytes; 0: not given yet (vertex 0 is reserved, as each of Babylon's output chunks reserves it).
        cold  output:         u32       @ Core, loop(skin);
        /// The ECS entity id of the renderer's node (the TypeScript side owns it).
        cold  owner:          u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D14). The morph weights (id 22; a list): rewritten whole each frame by TypeScript,
    /// `FrameSettings.morph_weight_count` rows, each skin instance's from its `morph_first` (`SkinnedMeshRenderer.
    /// morphWeights`, a missing weight 0). `Capacities.morph_weights` rows.
    pub list MorphWeight: family(RENDER, RENDER_VERSION), id(22), rows(u32), align(16) {
        /// The target's weight (Babylon's kernel skips a target of weight 0).
        hot   weight:         f32       @ Ts, loop(skin);
    }
}

wire_columns! {
    /// Revision 11 (task D24). The static block table (id 23): one row a loaded partition cell's block
    /// (`babylon/staticBlocks.ts`, whose rows each make drawables of their own) or an HLOD proxy
    /// (`babylon/hlodProxies.ts`, `static_block_flags::PROXY`). Its drawables name it in `Drawable.block`, by row.
    /// `Capacities.static_blocks` rows.
    pub table StaticBlock: family(RENDER, RENDER_VERSION), id(23), rows(u32), align(16) {
        /// Bit set of `static_block_flags`: live, proxy.
        hot   flags:          u16       @ Ts, loop(lists), group(ALL);
        /// The layers the block shows (`staticBlocks.ts`' `show(id, layers)`, the content layers' runs): a drawable of
        /// the block draws where its own `layer_mask` meets this. 0xFFFFFFFF: every layer.
        hot   layer_mask:     u32       @ Ts, loop(lists), group(ALL);
        /// An HLOD proxy's crossfade, as `inst_fade` is signed (`hlodProxies.ts`' `mycoLodFade`): minus its opacity
        /// while it fades (opacity moving by `1 / hlodFadeFrames` a frame), 0 when whole. 0 for a cell.
        hot   fade:           f32       @ Ts, loop(lists), group(ALL);
        /// World bounds, min xyz then max xyz, origin-relative metres.
        hot   bounds:         [f32; 6]  @ Ts, loop(cull), group(ALL);
        /// An HLOD proxy casts only into a cascade whose texel (metres) is at least this (`proxyFile.ts`'
        /// `casterTexel`); 0: every shadow map. 0 for a cell.
        cold  caster_texel:   f32       @ Ts, group(ALL);
        /// The host's cell id (a cell), or the FNV-1a hash of the proxy's key `"L,x,z"`.
        cold  cell:           u32       @ Ts, group(ALL);
        /// The proxy's HLOD layer (0 the finest); 0 for a cell.
        cold  level:          u8        @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D8b′). The cluster model table (id 24): one row a model's cluster hierarchy
    /// (`render/clusters/layout.ts`' `MESH` record: its BVH nodes, groups, clusters and pages). A mesh names it in
    /// `Mesh.cluster_model`, by row. `Capacities.cluster_models` rows.
    pub table ClusterModel: family(RENDER, RENDER_VERSION), id(24), rows(u32), align(16) {
        /// Bit set of `cluster_model_flags`: live.
        hot   flags:          u16       @ Ts, loop(clusters), group(ALL);
        /// BVH8 nodes.
        cold  nodes:          u32       @ Ts, group(ALL);
        /// Groups.
        cold  groups:         u32       @ Ts, group(ALL);
        /// Clusters.
        cold  clusters:       u32       @ Ts, group(ALL);
        /// Pages (rows of the cluster page table that name this model, `index` 0 to this less 1).
        cold  pages:          u32       @ Ts, group(ALL);
        /// Surfaces (material slots) its clusters draw with.
        cold  surfaces:       u16       @ Ts, group(ALL);
        /// **Reserved for task D8b′:** the handle of the model's node, group and cluster records as they cross to the
        /// core (how they cross is D8b′'s to say); 0 until then.
        cold  data:           u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D8b′). The cluster page table (id 25): one row a page of a cluster model, the streaming's
    /// unit (`models/clusters/types.ts`' page table, 128 KiB a page). TypeScript writes what the page is and whether its
    /// bytes are resident (`render/clusters/streaming.ts`); the core writes back what its passes read back of the
    /// streaming marks (the requests), a few frames late as Babylon's `counters.ts` reads them.
    /// `Capacities.cluster_pages` rows.
    pub table ClusterPage: family(RENDER, RENDER_VERSION), id(25), rows(u32), align(16) {
        /// Bit set of `cluster_page_flags`: live, resident, pinned.
        hot   flags:          u16       @ Ts, loop(clusters), group(ALL);
        /// Its model, a row of the cluster model table.
        hot   model:          u32       @ Ts, loop(clusters), group(ALL);
        /// Its place among its model's pages, from 0.
        cold  index:          u32       @ Ts, group(ALL);
        /// Its first group in its model.
        cold  first_group:    u32       @ Ts, group(ALL);
        /// Its groups.
        cold  group_count:    u16       @ Ts, group(ALL);
        /// Its level (0 the finest).
        cold  level:          u8        @ Ts, group(ALL);
        /// Its bytes in the pool.
        cold  bytes:          u32       @ Ts, group(ALL);
        /// Core-private: its byte offset in the cluster pool plus 1; 0 while not in the pool.
        cold  pool_offset:    u32       @ Core;
        /// The last frame (the core's frame number) a view wanted one of its groups and found it not resident: the
        /// streaming request. 0: never.
        cold  wanted:         u32       @ Core, loop(clusters);
        /// The last frame a view drew one of its groups (eviction takes the least recently drawn). 0: never.
        cold  drawn:          u32       @ Core, loop(clusters);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D8c′). The crowd archetype table (id 26): one row a crowd archetype, its meshes by LOD slot
    /// and its impostor card (`render/crowds/`, `babylon/crowdDraws.ts`). `Capacities.crowd_archetypes` rows.
    pub table CrowdArchetype: family(RENDER, RENDER_VERSION), id(26), rows(u32), align(16) {
        /// Bit set of `crowd_archetype_flags`: live, casts.
        hot   flags:          u16       @ Ts, loop(crowds), group(ALL);
        /// `MeshId`s by `CROWD_LOD_*` slot (LOD0, LOD1, far, vertex-animated, impostor card); 0: no such slot.
        hot   meshes:         [u32; 5]  @ Ts, loop(crowds), group(ALL);
        /// The material row its meshes draw with.
        cold  material:       u32       @ Ts, group(ALL);
        /// The impostor card's material row (`shading_model::IMPOSTOR`); 0: none.
        cold  impostor_material: u32    @ Ts, group(ALL);
        /// Metres from the eye past which LOD1 draws (15 by default, `rules.ts`).
        hot   lod1:           f32       @ Ts, loop(crowds), group(ALL);
        /// Metres past which no agent draws.
        hot   max_distance:   f32       @ Ts, loop(crowds), group(ALL);
        /// An agent's bounding radius and height, metres (the cull's sphere and the shadow box).
        hot   size:           [f32; 2]  @ Ts, loop(crowds), group(ALL);
        /// **Reserved for task D8c′:** the handle of the baked clips' and bones' records (`CLIP`, `BONE`) as they
        /// cross to the core; 0 until then.
        cold  clips:          u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D8c′). The crowd agents (id 27; a list): rewritten whole each frame by TypeScript,
    /// `FrameSettings.crowd_agent_count` rows, the 32-byte agent row of `render/crowds/layout.ts` as columns (the world
    /// matrix is made from `position` and `heading` on the GPU, as Babylon's fill makes it). The agent rows of the
    /// frame before are the core's to keep. `Capacities.crowd_agents` rows.
    pub list CrowdAgent: family(RENDER, RENDER_VERSION), id(27), rows(u32), align(16) {
        /// Its position, origin-relative metres.
        hot   position:       [f32; 3]  @ Ts, loop(crowds);
        /// Its heading, radians about +Y.
        hot   heading:        f32       @ Ts, loop(crowds);
        /// Its clips: A in the low 16 bits, B in the high.
        hot   clips:          u32       @ Ts, loop(crowds);
        /// Its clips' phases: A's and B's, unorm16 each, A low.
        hot   phases:         u32       @ Ts, loop(crowds);
        /// Its look, a byte each from the low: the clips' blend, its variant, its tier (`CROWD` tiers 0 promoted to 4
        /// impostor), its fade.
        hot   look:           u32       @ Ts, loop(crowds);
        /// Its archetype, a row of the crowd archetype table.
        hot   archetype:      u16       @ Ts, loop(crowds);
        /// Bit set of `crowd_agent_flags`: hidden, casts, new.
        hot   flags:          u16       @ Ts, loop(crowds);
    }
}

wire_columns! {
    /// Revision 11 (task D17a). The terrain table (id 28): one row a terrain tile, its height texture and its splat
    /// surface (`plugins/terrain/runtime/`, `babylon/terrain/`). Its patches are the patch list's rows that name it.
    /// `Capacities.terrains` rows.
    pub table Terrain: family(RENDER, RENDER_VERSION), id(28), rows(u32), align(16) {
        /// Bit set of `terrain_flags`: live, casts, albedo, normal.
        hot   flags:          u16       @ Ts, loop(terrain), group(ALL);
        /// **Retired at revision 13** (`world` says it, with the turn and the scale an origin cannot): not read,
        /// written 0. Until then: x, y, z of the tile's corner (its least x and z, height 0), origin-relative metres.
        hot   origin:         [f32; 4]  @ Ts, loop(terrain), group(ALL);
        /// The tile's size along x and z in metres, its height range in metres (a sample's metres are its value over
        /// 65,535 times this), and its heightmap's resolution in samples a side (2ⁿ + 1).
        hot   size:           [f32; 4]  @ Ts, loop(terrain), group(ALL);
        /// The height texture, a `TextureId` of the core's texture table: an RGBA8 data texture, each sample's high
        /// byte in red and low byte in green (Babylon's RG8), read at the nearest texel.
        cold  height:         u32       @ Ts, group(ALL);
        /// The two splat maps (`TextureId`s, RGBA8, four layers' weights each, layer `4m + channel`); 0: none (a
        /// second map's absence reads black).
        cold  splat:          [u32; 2]  @ Ts, group(ALL);
        /// The layers' albedo array (`TextureId`, a layer a splat layer, mask in alpha); read with `HAS_ALBEDO`.
        cold  albedo:         u32       @ Ts, group(ALL);
        /// The layers' normal map array (`TextureId`); read with `HAS_NORMAL`.
        cold  normal:         u32       @ Ts, group(ALL);
        /// Splat layers, 0 to `TERRAIN_LAYERS_MOST` (8).
        cold  layer_count:    u8        @ Ts, group(ALL);
        /// A vec4 a layer: tint r, g, b, then tiling (metres a repeat); layers from `layer_count` on are not read.
        cold  layers:         [f32; 32] @ Ts, group(ALL);
        /// The cosine of the slope angle past which a layer is sampled triplanar (`triplanarAngle`, 45° by default).
        cold  triplanar:      f32       @ Ts, group(ALL);
        /// The ECS entity id of the terrain's node (the TypeScript side owns it).
        cold  owner:          u32       @ Ts, group(ALL);
        // Revision 13, appended (seam S0j; the review's K34 and K35).
        /// Revision 13. The terrain's matrix, its node's whole one (place, turn, scale): the terrain's own space
        /// (x and z metres from its corner, y metres above its lowest height) to origin-relative metres. Its
        /// patches, its normals (by the inverse transpose), its shadows and its details follow it. A terrain whose
        /// matrix holds a value that is no number is not drawn, and counted.
        hot   world:          [f32; 16] @ Ts, loop(terrain), group(ALL);
        /// Revision 13. The material row (`MaterialId`, table 5) whose own textures are the terrain's maps (slot 5
        /// the height map, slots 6 and 7 the splat maps) and whose surface columns its pixels read. A terrain that
        /// names no live row is not drawn, and counted.
        cold  material:       u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (task D17a). The terrain patches (id 29; a list): the patches the quadtree selected this frame,
    /// rewritten whole by TypeScript, `FrameSettings.terrain_patch_count` rows (`quadtree.ts`' `PatchSelection`, which
    /// Babylon draws as one thin instance a patch, `terrainDrawing.ts`). `Capacities.terrain_patches` rows.
    pub list TerrainPatch: family(RENDER, RENDER_VERSION), id(29), rows(u32), align(16) {
        /// Its terrain, a row of the terrain table.
        hot   terrain:        u32       @ Ts, loop(terrain);
        /// **Retired at revision 13** (`corner` says it in the terrain's own space, where a turned terrain's patch
        /// has a corner): not read, written 0. Until then: x and z of its corner, origin-relative metres.
        hot   origin:         [f32; 2]  @ Ts, loop(terrain);
        /// Metres a side along x, in its terrain's own space (its 32 cells' span); its span along z is the
        /// terrain's own ratio of it (a patch is as many cells along each).
        hot   span:           f32       @ Ts, loop(terrain);
        /// Its skirt's depth, metres.
        hot   skirt:          f32       @ Ts, loop(terrain);
        /// Its lowest and highest height, shares (0 to 1) of the terrain's height range.
        hot   range:          [f32; 2]  @ Ts, loop(terrain);
        /// Its quadtree level.
        hot   level:          u8        @ Ts, loop(terrain);
        /// Bits of `patch_stitch`.
        hot   stitch:         u8        @ Ts, loop(terrain);
        /// Revision 13 (seam S0j; the review's K34). x and z of its corner in its terrain's own space: metres from
        /// the terrain's corner along the terrain's own axes (`Terrain.world` places it).
        hot   corner:         [f32; 2]  @ Ts, loop(terrain);
    }
}

wire_columns! {
    /// Revision 11 (task D17a). The terrain details (id 30): one row a detail chunk of one detail kind (a 64-metre
    /// chunk's instances of a kind, which Babylon draws as one instance buffer, `detailField.ts`), placed on the CPU.
    /// `Capacities.terrain_details` rows.
    pub table TerrainDetail: family(RENDER, RENDER_VERSION), id(30), rows(u32), align(16) {
        /// Bit set of `terrain_detail_flags`: live, casts, keeps its normals.
        hot   flags:          u16       @ Ts, loop(terrain), group(ALL);
        /// Its terrain, a row of the terrain table.
        hot   terrain:        u32       @ Ts, loop(terrain), group(ALL);
        /// The chunk's box: min x, y, z, max x, y, z, origin-relative metres.
        hot   bounds:         [f32; 6]  @ Ts, loop(terrain), group(ALL);
        /// Metres past which its instances do not draw (the kind's distance times the tier's `detailDistance`); they
        /// fade over the last fifth.
        hot   distance:       f32       @ Ts, loop(terrain), group(ALL);
        /// Its kind's mesh (`builtin:grass` or a model's), a `MeshId`.
        cold  mesh:           u32       @ Ts, group(ALL);
        /// Its kind's material row.
        cold  material:       u32       @ Ts, group(ALL);
        /// Its kind's healthy colour (linear rgb; w unused).
        cold  healthy:        [f32; 4]  @ Ts, group(ALL);
        /// Its kind's dry colour (linear rgb; w unused).
        cold  dry:            [f32; 4]  @ Ts, group(ALL);
        /// Its instances.
        cold  instance_count: u32       @ Ts, group(ALL);
        /// The host buffer its instances are in (a buffer handle; 0: none): slots of `TERRAIN_DETAIL_SLOT_BYTES`
        /// (64) bytes, an instance a slot: its matrix in its terrain's own space, column-major, whose four `w`
        /// lanes hold the instance's thinning random, its colour noise, its row's index in this table, and 0
        /// (`layouts.md` section 23). Slot 0 is no row's.
        cold  instances:      u32       @ Ts, group(ALL);
        /// Its kind's index in its terrain (0 to 63).
        cold  kind:           u8        @ Ts, group(ALL);
        // Revision 13, appended (seam S0j): what rode in `healthy`'s fourth lane and in a head slot of the buffer.
        /// Revision 13. The slot of its first instance in `instances`; its `instance_count` slots follow. 0: none
        /// (slot 0 is no row's), and the row is not drawn.
        cold  first_instance: u32       @ Ts, group(ALL);
        /// Revision 13. How far its kind sways in the wind, 0 to 1.
        cold  sway:           f32       @ Ts, group(ALL);
        /// Revision 13. The share of its instances drawn near the camera (the tier's `detailDensity`), 0 to 1;
        /// fewer with distance.
        cold  density:        f32       @ Ts, group(ALL);
        /// Revision 13. Its mesh's height in mesh units (its tallest vertex), which the bend is measured along.
        cold  mesh_height:    f32       @ Ts, group(ALL);
        /// Revision 13. The rows of its material run, from `material`: a submesh draws with the row its slot is at,
        /// and with the default material where its slot is past the run (as a batch's `material_count`). 0 is read
        /// as 1.
        cold  material_count: u16       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 11 (tasks D5a, D21′; ruling R99: bound in CM3, received in CM4). The lightmap table (id 31): one row a
    /// lightmap atlas (`render/lightmaps/`' `LightmapAtlas`), which a batch names in `Batch.lightmap`, by row.
    /// `Capacities.lightmaps` rows.
    pub table Lightmap: family(RENDER, RENDER_VERSION), id(31), rows(u32), align(16) {
        /// Bit set of `lightmap_flags`: live, directional, point.
        hot   flags:          u16       @ Ts, loop(lists), group(ALL);
        /// The light texture, RGBD (`TextureId`): the irradiance is `pow(rgb, 2.2) / max(a, 1/255) × scale`.
        cold  light:          u32       @ Ts, group(ALL);
        /// The direction texture (`TextureId`): rgb the direction × 0.5 + 0.5, a the normalising term; read with
        /// `DIRECTIONAL`.
        cold  direction:      u32       @ Ts, group(ALL);
        /// The RGBD scale: a power of two, at least 1 (`rgbdScaleFor`; Babylon compiles it as a define).
        cold  scale:          f32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 15 (task D15a; ADR 0395, 0785 section 6). The decal table (id 32): one row a decal, a
    /// `DecalProjector`'s or a spawned 3D decal's (`plugins/decals/runtime/decalRenderer.ts`), a box that projects its
    /// material along its +Z. `Capacities.decals` rows. The core derives the box's inverse and its bounds from
    /// `world`, and how far a decal has faded with distance from each view's eye. A 2D decal is a layered quad and no
    /// row here. No decal is on a layer: every camera draws them all (`babylon/decals.ts`), so there is no mask.
    pub table Decal: family(RENDER, RENDER_VERSION), id(32), rows(u32), align(16) {
        /// Bit set of `decal_flags`: live, enabled, what an alpha decal affects.
        hot   flags:          u16       @ Ts, loop(decals), group(ALL);
        /// One of `decal_blend`: 0 alpha, 1 multiply, 2 additive (`DecalLook.blend`).
        hot   blend:          u8        @ Ts, loop(decals), group(ALL);
        /// The unit cube (-0.5 to 0.5) to origin-relative metres: the node's matrix times the projector's `pivot` and
        /// `size`. Column-major, left-handed, as `Drawable.world`. One with no inverse draws nothing.
        hot   world:          [f32; 16] @ Ts, loop(decals), group(ALL), align(64);
        /// Metres from a view's eye to the box's centre past which the view does not draw it
        /// (`DecalProjector.drawDistance`); 0: no limit (a spawned decal; the host clears `ENABLED` for a projector
        /// whose own distance is 0).
        hot   draw_distance:  f32       @ Ts, loop(decals), group(ALL);
        /// Metres before `draw_distance` over which it fades out (`fadeRange`); 0: none, it stops at the distance.
        hot   fade_range:     f32       @ Ts, loop(decals), group(ALL);
        /// Among overlapping decals the higher draws on top (`order`; any number from -1e9 to 1e9, not only a whole
        /// one); equal ones in row order.
        hot   order:          f32       @ Ts, loop(decals), group(ALL);
        /// The material row it projects (a handle): the built-in decal material's texture, normal map, mask map,
        /// roughness and metalness are that row's, as a material asset's are. 0: the default material.
        hot   material:       u32       @ Ts, loop(decals), group(ALL);
        /// r, g, b: what the material's colour is multiplied by, linear by the exact sRGB curve (ruling R131); a: its
        /// opacity, 0 to 1 (`color.a` times `opacity`, times a spawned decal's own fade in time). 0 shows nothing.
        dirty color:          [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// The texture across the box: its scale (x, y), then its offset (z, w), in UV units.
        dirty uv:             [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// The cosines of the angles between a surface's normal and the projection where it starts to fade and where
        /// it is gone (`angleFade`, radians, through `cos`): the second is less than the first.
        dirty angle_fade:     [f32; 2]  @ Ts, loop(upload), group(ALL);
        /// The soft edges, as fractions of the box: each side's width (0 to 0.5), the height from the bottom and from
        /// the top (0 to 1); 0: a hard edge (`edgeFade`, ADR 0775).
        dirty edge_fade:      [f32; 3]  @ Ts, loop(upload), group(ALL);
        /// How much of an alpha decal's normal replaces the surface's, 0 to 1 (`normalBlend`). Read with
        /// `AFFECTS_NORMAL`.
        dirty normal_blend:   f32       @ Ts, loop(upload), group(ALL);
        /// The ECS entity id of the projector's node (the TypeScript side owns it); 0: a spawned decal.
        cold  owner:          u32       @ Ts, group(ALL);
    }
    dirty_groups { ALL }
}

wire_columns! {
    /// Revision 15 (seam S4; ADR 0784 section 2). The field instance table (id 33): one row a thing that may be in the
    /// scene's distance field, a drawable's or a terrain's, with the one colour and light that global illumination gives
    /// it (`babylon/distanceFieldFeed.ts`, `giMaterialFeed.ts`). `Capacities.field_instances` rows. A row names its
    /// drawable or its terrain and repeats nothing of it: the matrix, the mesh and its shape or voxels, the static block
    /// and so an HLOD proxy's place are that row's, and the core's own dirty rows say which moved. The world box, the
    /// inverse matrix and the scales are the core's to derive, as whether an instance is still.
    pub table FieldInstance: family(RENDER, RENDER_VERSION), id(33), rows(u32), align(16) {
        /// Bit set of `field_instance_flags`: live, enabled, cutout.
        hot   flags:          u16       @ Ts, loop(field), group(ALL);
        /// Its drawable (a handle): a renderer's, a static block's, an HLOD proxy's mesh's. The field holds the mesh of
        /// level 0, whatever level draws. 0: none, `terrain` says.
        hot   drawable:       u32       @ Ts, loop(field), group(ALL);
        /// Its terrain (a handle), read when `drawable` is 0: a heightmap over `Terrain.size` from the samples of
        /// `Terrain.height`, under `Terrain.world`. 0: none, and with no drawable the row holds nothing.
        hot   terrain:        u32       @ Ts, loop(field), group(ALL);
        /// A terrain's lowest and highest height in metres, in its own space: its box in the field. Both 0: the whole of
        /// its height range (`Terrain.size[2]`). Unread for a drawable.
        dirty heights:        [f32; 2]  @ Ts, loop(upload), group(ALL);
        /// r, g, b: the colour the field's hits are lit with, linear: the mean by triangle area of its materials' colour
        /// times their albedo texture's mean (a terrain's: its layers' by their share); a: its opacity by the same mean,
        /// 0 to 1, read with `CUTOUT`.
        dirty albedo:         [f32; 4]  @ Ts, loop(upload), group(ALL);
        /// The light it emits, r, g, b, linear, before exposure in the frame's light units, by the same mean; 0: none.
        dirty emission:       [f32; 3]  @ Ts, loop(upload), group(ALL);
    }
    dirty_groups { ALL }
}

// ---------------------------------------------------------------------------------------------------------------------
// Records (R34: a thing there is one of, and a ring's record). Opcode kinds follow declaration order from 1.

wire_record! {
    /// `FrameSettings` (kind 1; proof-layouts.md 2.8): written once a frame, in the args block, latched by
    /// `frame_begin`. Its stride is 520: the header, a padded `f64`, 512 payload bytes.
    pub struct FrameSettings: family(RENDER, RENDER_VERSION), kind(1) {
        /// The frame number.
        frame: u32,
        /// Bits of `frame_flags`.
        flags: u32,
        /// Seconds since the last frame.
        dt: f32,
        /// Rows written this frame.
        view_count: u16,
        /// Rows written this frame.
        pass_count: u16,
        /// Rows written this frame.
        cascade_count: u16,
        /// Seconds: the game's clock (scaled by the time scale, standing still while the game is paused). The
        /// shaders' time and the details' wind; a crossfade runs on `fade_time`.
        time: f64,
        /// The writer has already subtracted it; the core keeps it for queries.
        render_origin: [f64; 3],
        /// How many frames a moved caster stays "moving" (today `ThinDrawable.settle`).
        settle_frames: u16,
        // Revision 6 (`api-and-models.md` section 3.3, "Environment and per-frame settings"): the tier values, the
        // exposure, the fog constants, the environment's one-of values and the frame plan's clear colour, in what was
        // reserved, so every field before keeps its offset and the payload stays 512 bytes. Zero until the writers
        // of stage (b) fill them (B9 reads the fog and environment, B16 the clear colour and the resolution limits).
        /// Revision 6. One of `shadow_quality`: the quality tier's shadows.
        shadow_quality: u8,
        /// Revision 6. One of `upscale_mode`: the quality tier's upscaling.
        upscale_mode: u8,
        /// Revision 6. One of `fog_mode`: the distance fog's curve (`Fog.mode`); 0 with no `Fog` component.
        fog_mode: u8,
        /// Revision 6. Bits of `fog_flags`.
        fog_flags: u8,
        /// Revision 6. Bits of `environment_flags`.
        environment_flags: u8,
        /// Revision 6, named by revision 10 (task W4′; `api-and-models.md` section 4.5's byte): the most frames the
        /// worker may have in flight, sent and not yet answered with a `FrameDone`; a frame past it waits, or merges
        /// into the next (`packet_flags::MERGED`). 0: the worker's own default. The page build reads nothing of it.
        max_frames_in_flight: u8,
        /// Revision 6. The dynamic-resolution controller's smallest scale of a view's drawn size (0 to 1).
        dr_scale_min: f32,
        /// Revision 6. Its largest scale (1: the full size).
        dr_scale_max: f32,
        /// Revision 6. The linear multiplier the frame's light is scaled by before tone mapping: the manual exposure,
        /// or the last value auto-exposure read back (`Readback` of kind `EXPOSURE`).
        exposure: f32,
        /// Revision 6. Which timings the host wants this frame: bit `i` asks for stage `i`'s `stage_us` and pass `i`'s
        /// `PassTime`; 0 asks for none. Read by task B11.
        timing_wanted: u32,
        /// Revision 6. A seed for a capture's noise, so two captures of one frame draw the same (0 in a normal frame).
        capture_seed: u32,
        /// Revision 6. Pipelines the core may create this frame; 0: the core's default, two (section 3.4).
        pipeline_budget: u32,
        /// Revision 6. The import slot of the environment's prefiltered cube (the host's `ImportSlots` table, task
        /// B20); 0: the built-in studio room.
        environment_map: u32,
        /// Revision 6. The host's id of volumetric fog's graph (`Fog.material`, ADR 0676); 0: the built-in one.
        fog_material: u32,
        /// Revision 6. The frame's clear colour (rgb, sRGB 0 to 1): the project's background, or the editor's in an
        /// editor World (`planFrame()`'s `clearColor`). w unused.
        clear_color: [f32; 4],
        /// Revision 6. The fog's colour (rgb, 0 to 1, as `Fog.color` gives it). w unused.
        fog_color: [f32; 4],
        /// Revision 6. Distance fog: linear fog's start and end in metres, exponential fog's density per metre, and how
        /// far the sky fades to the fog colour (0 to 1, with `fog_flags::AFFECTS_SKYBOX`).
        fog_distance: [f32; 4],
        /// Revision 6. Height fog: its density at its base height (per metre), the base height in metres
        /// **origin-relative** (the world height less `render_origin[1]`), how fast it thins (per metre up); w
        /// unused.
        height_fog: [f32; 4],
        /// Revision 6. Volumetric fog: how far it reaches (metres), its anisotropy (-0.9 to 0.9), how much ambient
        /// light it scatters (0 to 1), how much noise breaks it up (0 to 1).
        volumetric_fog: [f32; 4],
        /// Revision 6. Volumetric fog's albedo (rgb, 0 to 1); w: its noise's patch size in metres.
        fog_albedo: [f32; 4],
        /// Revision 6. How volumetric fog's noise drifts: x, y, z in metres a second.
        fog_wind: [f32; 3],
        /// Revision 15 (it was `fog_wind`'s unused w). The grid the quality tier gives volumetric fog
        /// (`Graphics.tier.volumetricFog`): 1 low, 2 medium, 3 high; 0: none. Read with `fog_flags::VOLUMETRIC`.
        fog_grid: f32,
        /// Revision 6. The environment: its light's intensity, the skybox's intensity, the skybox's blur (0 to 1),
        /// and its rotation about +Y in radians.
        environment: [f32; 4],
        // Revision 7 (seam T10): the stages' tier values and the overlay's counts, in what was reserved, so every field
        // before keeps its offset and the record its stride. Each is read only with the flag it names.
        /// Revision 7. The tier's `lodBias` (1: none), read with `frame_flags::LOD_SELECT`. A double, as the
        /// TypeScript computes heights.
        lod_bias: f64,
        /// Revision 7. The tier's `shadowDistance`: how far, in metres, groups LOD culls keep casting at their
        /// coarsest level. Read with `LOD_SELECT`. Revision 10: also the cascades' reach on a core frame (Babylon's
        /// `shadowMaxZ`, `babylon/lighting.ts`' `request.shadowMaxZ`), read by task F8.
        shadow_distance: f64,
        /// Revision 7. Rows of the overlay's vertices (table 17) the editor filled this frame.
        overlay_vertex_count: u32,
        /// Revision 7. Rows of the overlay's ranges (table 18) filled this frame.
        overlay_range_count: u32,
        /// Revision 7. The tier's `occluderBudget`: occluder triangles a view, at most 200,000. Read with
        /// `frame_flags::OCCLUSION`.
        occluder_budget: u32,
        /// Revision 7. The tier's `lodFirstLevel`. Read with `LOD_SELECT`.
        lod_first_level: u8,
        /// Revision 15. The tier's `manyLights`, one of the `MANY_LIGHTS_*` constants: what the sampled lights pass runs
        /// at (`render/lights/manyLightRules.ts`' `MANY_LIGHTS_TIERS`, which the core holds as its own table). Read with
        /// `tier_flags::MANY_LIGHTS`; 0: off. (The byte `tier_flags` was in until this revision widened it.)
        many_lights: u8,
        /// Revision 7. The tier's `occlusionBuffer`, one of the `OCCLUSION_BUFFER_*` constants: 0 off, 1 low (256 ×
        /// 128), 2 high (320 × 180). Read with `OCCLUSION`.
        occlusion_buffer: u8,
        /// Revision 7. The tier's `occlusionViews`: views the core's occlusion runs for a frame. Read with
        /// `OCCLUSION`.
        occlusion_views: u8,
        /// Revision 7. The tier's particle quality, one of the `PARTICLE_QUALITY_*` constants: 0 high, 1 medium, 2
        /// low (low applies at most four fog volumes a view).
        particle_quality: u8,
        /// Revision 7. Reserved, to the next field (three bytes until revision 15 took two for `tier_flags`).
        reserved_bytes: u8,
        /// Revision 15 (revision 7's field, a `u8` at 253 until then). Bits of `tier_flags`: the tier's switches.
        tier_flags: u16,
        /// Revision 7. The fog's light: rgb the light reaching the fog in the `lit` colour mode (0 to 1, as
        /// `fog_flags::LIT` reads it; all zero: none given, the fog's colour stays constant); w one minus the camera's
        /// `IndoorFog` share (0: outside every zone, the fog whole).
        fog_light: [f32; 4],
        /// Revision 8 (B8's collected item). Bytes of skin palettes the page copied into the palette arena
        /// (`skin_palette_ptr`) this frame, which the skin stage reports back as its `copied_bytes`.
        palette_bytes: u32,
        // Revision 10 (seam S0a): the tier's shadow values task F8 reads on a core frame (`babylon/lighting.ts`'
        // `syncLights` and `babylon/shadowPasses.ts`' `addShadowTask` feed Babylon's generators the same), in what was
        // reserved. The hybrid frame reads none of them.
        /// Revision 10. The tier's shadow map size as a power of two, `1 << shadow_map_log2` texels a side (the
        /// quality tier's `shadows` through `SHADOW_MAP_SIZE`: 9 low, 10 medium, 11 high, 12 ultra; 0 with
        /// `shadow_quality` off). The value, not the tier, so the core keeps no copy of `core/graphics.ts`' table;
        /// `shadow_quality` off still means no maps whatever this holds.
        /// A directional light's map is at least 1,024, a spot light's half and a point light's face a quarter, each
        /// at least 256 (`lighting.ts`' `localShadowMapSize`); a light's own `shadow_size_log2` replaces it.
        shadow_map_log2: u8,
        /// Revision 10. The tier's `shadowCascades`: cascades a cascaded light has, 1 to 4 (a light's own
        /// `cascade_count` replaces it where that is not 0). With 1 no light has cascades (`light_flags::CASCADED`
        /// is clear on every row).
        shadow_cascades: u8,
        /// Revision 10. The most directional lights with cascades: the tier's `cascadedLights` (1 to 4), lowered to 1
        /// on a device with 16 or fewer inter-stage values (`lighting.ts`' `cascadeLimit`). What sizes
        /// `shadow.cascades`: `cascaded_lights × shadow_cascades` layers, so a light that starts casting makes no new
        /// texture.
        cascaded_lights: u8,
        /// Revision 10. Reserved, to the next word.
        reserved_shadow: u8,
        /// Revision 10. The split scheme's blend of logarithmic and uniform splits (Babylon's
        /// `CascadedShadowGenerator.lambda`; the engine's 0.8, `shadowPasses.ts`): 1 logarithmic, towards 0 uniform.
        /// A value that is not finite, above 0 and at most 1 (0: a host that said nothing) reads 0.8, as
        /// `View.exposure` reads 1; a host that means 0 writes the least normal `f32`.
        cascade_lambda: f32,
        /// Revision 10. The share of a cascade blended into the next at its far end (Babylon's
        /// `cascadeBlendPercentage`; the engine's 0.1), which the receiver reads as its `cascadeBlendFactor`, the
        /// reciprocal. A value that is not finite, above 0 and at most 1 (0: a host that said nothing) reads 0.1; a
        /// host that means no blend writes the least normal `f32`.
        cascade_blend: f32,
        /// Revision 10. The small-caster rule's threshold for a directional light's casters (ADR 0710; `lighting.ts`'
        /// `SMALL_CASTER` of the tier's `shadows`: 0.06 low, 0.04 medium, 0.02 high, 0.01 ultra): a caster casts
        /// where its radius over its distance from the camera is at least this; 0: every caster. What F8 writes into
        /// a cascade row's `caster_size` w.
        shadow_caster_threshold: f32,
        // Revision 11 (seam S0a of CM3): the kinds' lists' counts and the details' wind, in what was reserved.
        /// Revision 11. Rows of the morph weight list (table 22) the host filled this frame (task D14).
        morph_weight_count: u32,
        /// Revision 11. Rows of the crowd agent list (table 27) filled this frame (task D8c′).
        crowd_agent_count: u32,
        /// Revision 11. Rows of the terrain patch list (table 29) filled this frame (task D17a).
        terrain_patch_count: u32,
        /// Revision 11. The terrain details' wind (task D17a; `render/feature/terrain.ts`' per-frame values): its
        /// direction x and z (a unit vector in the ground plane), its strength and its turbulence.
        detail_wind: [f32; 4],
        /// Revision 11. The wind's pulse (gusts a second).
        detail_pulse: f32,
        // Revision 12 (seam S0g; `core-frame.md` section 5.4's row "anisotropy and textureMipBias"): both are the
        // frame's, a tier's and the project's value, not a material's, so they are here and not columns.
        /// Revision 12. The tier's `anisotropy`, 1 (off) to 16: the anisotropic filtering of a material's
        /// textures. 0, a host that said nothing: the core's 4 (Babylon's default level, which Babylon's path
        /// gives every material whatever the tier). Unread until a task takes the tier's value.
        texture_anisotropy: u32,
        /// Revision 12. The project's `textureMipBias`, -2 to 2 (ADR 0780 section 1.2): added to the mip bias each
        /// view takes from its drawn scale (`passes::rect::mip_bias`). A device sampler has no bias, so the
        /// templates add it where they sample.
        texture_mip_bias: f32,
        // Revision 14 (seam S0k; the review's K68): the crossfades' own clock, in two of the reserved words.
        /// Revision 14. The fade clock, in seconds: what the LOD stage's crossfades advance by (a view's fades step
        /// by its change since that view was last selected), and nothing else reads. The host writes real time
        /// here, as the visibility service's clock runs (`render/visibility/service.ts`): it moves while the game
        /// is paused and at any time scale, by a 60th of a second for a frame drawn of a World that did not step.
        /// `time` is the game's clock, which the shaders and the details' wind read. A double, as `time` is.
        fade_time: f64,
        // Revision 15 (milestone CM4, task S2): the environment the core prefilters itself, the light cookies' atlas
        // and the bytes of the frame records, in four of the reserved words.
        /// Revision 15. The environment's image (`TextureId`: an equirectangular 2D texture or a cube, not
        /// prefiltered), linear light, from which the core makes the prefiltered cube and its spherical harmonics
        /// (the harmonics are the core's own: no field holds them). 0: no image (`environment_flags::STUDIO`, a
        /// baked sky, or none). `environment_map` stays the hybrid frame's: a cube Babylon prefiltered.
        environment_image: u32,
        /// Revision 15. The version of the image's texels: the host adds one when it has written others, and the
        /// core filters again when the image or this changes.
        environment_prefilter_version: u32,
        /// Revision 15. Texels a side of the cookie atlas: the tier's `cookieAtlas` (1,024, 2,048 or 4,096); 0: no
        /// atlas, every light draws without its cookie. `CookieRect`'s texels count in it.
        cookie_atlas_size: u32,
        /// Revision 15. Bytes of the **frame records** that follow this record, from its end: any of `SkyValues`,
        /// `CloudValues`, `AmbientOcclusion`, `VirtualShadows` and `GlobalIllumination`, back to back, each starting on
        /// 8 bytes and known by its header; an `AmbientOcclusion` for each view that has one, the others once at most.
        /// A kind that is not there is off, and a reader steps over one it does not know. They end in the args block
        /// (`ARGS_BYTES`), and in a packet they follow the settings in its frame section. 0: none.
        frame_record_bytes: u32,
        /// Reserved: the rest of the 512 payload bytes (revision 6 took 41 of the 114 words, revision 7 13 more,
        /// revision 8 one, revision 10 four, revision 11 eight, revision 12 two, revision 14 two, revision 15 four).
        reserved: [u32; 39],
    }
}

wire_record! {
    /// `Capacities` (kind 2; proof-layouts.md 2.8): how many rows of each kind the frame may hold. `frame_begin` grows
    /// the tables, the frame arena and `plan`'s scratch to at least these.
    pub struct Capacities: family(RENDER, RENDER_VERSION), kind(2) {
        /// Drawable table rows.
        drawables: u32,
        /// Batch table rows.
        batches: u32,
        /// Mesh table rows.
        meshes: u32,
        /// Submesh table rows.
        submeshes: u32,
        /// Material table rows.
        materials: u32,
        /// View rows.
        views: u32,
        /// Pass rows.
        passes: u32,
        /// Cascade view rows.
        cascades: u32,
        /// Visibility slots a view's inputs hold: the view inputs have `views × vis_slots` rows (R43).
        vis_slots: u32,
        /// Instance stream entries.
        instances: u32,
        /// Pass range rows.
        ranges: u32,
        /// Caster rows, and entries of the moved list.
        casters: u32,
        /// The frame arena's bytes.
        arena_bytes: u32,
        /// Rows in each row table's log of written rows (five logs, R40).
        log_rows: u32,
        /// Revision 6 (the first of the two reserved words, `api-and-models.md` section 4.5): import slots the
        /// backend holds; `frame_begin` grows its slot list to it. The host sets it from its `ImportSlots` table's
        /// high-water mark. 0 until task B20, and the backend keeps its fixed 4,096 then.
        import_slots: u32,
        /// Reserved.
        reserved: u32,
        /// Revision 6, appended. Light table rows (table 14).
        lights: u32,
        /// Revision 6. Probe table rows (table 15).
        probes: u32,
        /// Revision 6. Fog volume table rows (table 16).
        fog_volumes: u32,
        /// Revision 6. Overlay vertex rows (table 17).
        overlay_vertices: u32,
        /// Revision 6. Overlay range rows (table 18).
        overlay_ranges: u32,
        /// Revision 7, appended. LOD group table rows (table 19).
        lod_groups: u32,
        /// Revision 7. Joints the skin palette arena holds (`skin_palette_ptr`; 12 floats a joint, task B8).
        palette_joints: u32,
        /// Revision 11, appended. Skin instance table rows (table 21).
        skin_instances: u32,
        /// Revision 11. Morph weight list rows (table 22).
        morph_weights: u32,
        /// Revision 11. Static block table rows (table 23).
        static_blocks: u32,
        /// Revision 11. Cluster model table rows (table 24).
        cluster_models: u32,
        /// Revision 11. Cluster page table rows (table 25).
        cluster_pages: u32,
        /// Revision 11. Crowd archetype table rows (table 26).
        crowd_archetypes: u32,
        /// Revision 11. Crowd agent list rows (table 27).
        crowd_agents: u32,
        /// Revision 11. Terrain table rows (table 28).
        terrains: u32,
        /// Revision 11. Terrain patch list rows (table 29).
        terrain_patches: u32,
        /// Revision 11. Terrain detail table rows (table 30).
        terrain_details: u32,
        /// Revision 11. Lightmap table rows (table 31).
        lightmaps: u32,
        /// Revision 15, appended. Decal table rows (table 32).
        decals: u32,
        /// Revision 15, appended (seam S4). Field instance table rows (table 33).
        field_instances: u32,
    }
}

wire_record! {
    /// `PlanSummary` (kind 3; proof-layouts.md 3.1, R34): what `plan()` writes for the host. The counts, then the
    /// stage timers. The addresses of the lists and streams are not here: they are the columns' addresses from
    /// `table_column_ptr`, valid from `frame_begin` until the next one.
    pub struct PlanSummary: family(RENDER, RENDER_VERSION), kind(3) {
        /// The frame number.
        frame: u32,
        /// Bits of `plan_flags`.
        flags: u32,
        /// Views planned.
        view_count: u32,
        /// Passes planned.
        pass_count: u32,
        /// Rows in the pass range table.
        range_count: u32,
        /// Entries in the instance streams.
        instance_count: u32,
        /// Rows in the caster table.
        caster_count: u32,
        /// Entries in the moved list.
        moved_count: u32,
        /// Draw calls the lists make.
        draw_calls: u32,
        /// Triangles the lists draw.
        triangles: u32,
        /// Microseconds of each stage of `plan()` (`log`, `bounds`, `cull`, `lists`, `streams`, `casters`), by index.
        stage_us: [u32; 6],
        /// Revision 3. Microseconds of the passes' part of `plan()`: the cascade pass's draws worked out from the
        /// ranges. What a seam takes on the device is a `PassTime` record in the results ring.
        pass_us: u32,
        /// Revision 7, appended. Microseconds of the stages `stage_us` has no slot for, by index: 0 `occlusion`,
        /// 1 `lod`, 2 `lights`, 3 `skin`, 4 `gpu`, 5 `pipeline` (`render_core::frame::Stage` 6 to 11).
        stage_us_more: [u32; 6],
        /// Revision 10, appended (seam S0a). Rows of the cascade view table (9) the frame holds: the host's
        /// `FrameSettings.cascade_count` on the hybrid frame, the rows the core's plan wrote on a core frame (task
        /// F8). `pass_count` likewise counts the core's pass rows on a core frame.
        cascade_count: u32,
    }
}

wire_record! {
    /// `PacketHeader` (kind 4): the worker packet's header (`proof-layouts.md` section 5). Payload 24 B.
    pub struct PacketHeader: family(RENDER, RENDER_VERSION), kind(4) {
        /// `0x4D52504B`, `PACKET_MAGIC`.
        magic: u32,
        /// The ABI version the packet was packed for.
        abi_version: u32,
        /// The frame number.
        frame: u32,
        /// Bits of `packet_flags` (revision 6 named the set): `FULL_RESYNC`, `MERGED`, `NEW_PAGE`.
        flags: u32,
        /// Sections that follow.
        section_count: u16,
        /// Reserved.
        reserved: u16,
        /// The packet's length in bytes, header included.
        byte_length: u32,
    }
}

wire_record! {
    /// `PacketSection` (kind 5): one table's written rows in a packet (`proof-layouts.md` section 5). The row indices,
    /// the dirty bytes and the columns follow the header as variable data; a section flagged `WHOLE` carries every
    /// row of every column and neither row indices nor dirty bytes.
    pub struct PacketSection: family(RENDER, RENDER_VERSION), kind(5) {
        /// The table's id.
        table: u32,
        /// Written rows in the section.
        rows: u32,
        /// Bit `i`: column `i` of the table follows.
        column_mask: u32,
        /// The section's length in bytes, header included.
        byte_length: u32,
        /// Bits of `section_flags`.
        flags: u32,
    }
}

wire_record! {
    /// `PassTime` (kind 6): a ring record of one pass's GPU time (`proof-layouts.md` section 4).
    pub struct PassTime: family(RENDER, RENDER_VERSION), kind(6) {
        /// The pass's name, as a text id.
        pass_name: u32,
        /// Microseconds.
        micros: u32,
        /// The frame number.
        frame: u32,
    }
}

wire_record! {
    /// `PipelineDone` (kind 7): a ring record of a pipeline's compile (`proof-layouts.md` section 4).
    pub struct PipelineDone: family(RENDER, RENDER_VERSION), kind(7) {
        /// The pipeline's key, hashed.
        key_hash: u32,
        /// A status code (`STATUS_*`).
        status: u32,
        /// Microseconds.
        micros: u32,
    }
}

wire_record! {
    /// `FrameDone` (kind 8): a ring record of a frame's GPU time (`proof-layouts.md` section 4).
    pub struct FrameDone: family(RENDER, RENDER_VERSION), kind(8) {
        /// The frame number.
        frame: u32,
        /// Microseconds of GPU time.
        gpu_micros: u32,
    }
}

wire_record! {
    /// `Counters` (kind 9): a ring record of counter values (`proof-layouts.md` section 4).
    pub struct Counters: family(RENDER, RENDER_VERSION), kind(9) {
        /// The frame number.
        frame: u32,
        /// Which counter set the values are.
        kind: u32,
        /// The values.
        values: [u32; 8],
    }
}

wire_record! {
    /// `Error` (kind 10): a ring record of an error (`proof-layouts.md` section 4).
    pub struct Error: family(RENDER, RENDER_VERSION), kind(10) {
        /// Severity.
        severity: u8,
        /// The error's code.
        code: u16,
        /// A text id.
        text_id: u32,
        /// One argument.
        arg: u32,
    }
}

wire_record! {
    /// `Diagnostics` (kind 11): the counters the host reads (`proof-layouts.md` section 4). Payload 128 B.
    pub struct Diagnostics: family(RENDER, RENDER_VERSION), kind(11) {
        /// Writes to stale handles.
        stale_writes: u32,
        /// Creates refused.
        create_refused: u32,
        /// Log overflows.
        log_overflows: u32,
        /// Bytes in use.
        memory_bytes: u32,
        /// Grows of the memory.
        grow_count: u32,
        /// Live rows of each table, indexed by the table's id (entry 0 is no table's; revision 6 gave ids 14 and 15 to
        /// the light and probe tables; ids from 16 are in `rows_live_high`).
        rows_live: [u32; 16],
        /// Pipelines waiting to compile.
        pipelines_pending: u32,
        /// Pipelines compiled.
        pipelines_done: u32,
        /// Pipelines that failed.
        pipelines_failed: u32,
        /// Results the ring lost.
        results_lost: u32,
        /// Errors the ring lost.
        errors_lost: u32,
        /// Revision 6 (`api-and-models.md` section 4.5). Worker packets the worker's `packet_apply` dropped whole
        /// (a refused structure, another layout, another frame). Filled by task B17; until then 0, and a dropped
        /// packet counts in `stale_writes` as the proof had it.
        packets_dropped: u32,
        /// Revision 6. Unread packets the page merged into the next one (`packet_flags::MERGED`). Filled by task B17;
        /// 0 until then.
        packets_merged: u32,
        /// Revision 7 (section 4.5; the first of the four reserved words). Hand-over pairs this frame (R63): one
        /// `execute_group` call is one pair (Babylon to the core and back). The gates read it.
        seams_last_frame: u32,
        /// Revision 7. Pass rows of the last group call the host left to Babylon (`leave` bits set).
        group_passes_left_last_frame: u32,
        /// Revision 8 (C4a's collected item; the first of the two reserved words left). Draws of the last frame
        /// drawn with their pipeline's fallback (`Pipelines::resolve`), their own not ready yet.
        pipeline_fallback_draws: u32,
        /// Revision 8 (the last reserved word). Draws of the last frame skipped and counted: neither their pipeline
        /// nor a fallback was ready (a pass that is not ready skips its draws and counts them).
        pipeline_skipped_draws: u32,
        /// Revision 6, appended: live rows of the tables whose id is 16 to 31, by id less 16 (`rows_live` holds ids
        /// 0 to 15). As `rows_live`: a row table's live handles, a list's rows filled in the last frame.
        rows_live_high: [u32; 16],
        /// Revision 7, appended. Shader modules the core has made since start: those the pipeline manager made for the
        /// core frame's passes (filled since revision 9; the hybrid frame's cascade pass keeps its own modules, not
        /// counted). The host takes the difference between two frames for `FrameStats.shadersMade`.
        shaders_made: u32,
        // Revision 11, appended (seam S0a of CM3): the object kinds' counters, each of the last frame the core read
        // it for. A count the GPU makes (a culled instance, a drawn page) is the last one read back, a few frames late,
        // as Babylon's own readbacks are; 0 until the kind's task fills it.
        /// Revision 11 (task F25). Instances the GPU cull left out (frustum and pyramid), all views.
        gpu_culled_instances: u32,
        /// Revision 11 (tasks F25, S0b). Indirect draws the frame made (every pass).
        indirect_draws: u32,
        /// Revision 11 (task D14). Vertices the skin and morph kernel wrote.
        skinned_vertices: u32,
        /// Revision 11 (task D8b′). Cluster pages a view drew from.
        cluster_pages_drawn: u32,
        /// Revision 11 (task D8b′). Cluster pages a view wanted and found not resident (the streaming's requests).
        cluster_pages_requested: u32,
        /// Revision 11 (task D8c′). Crowd agents drawn, every tier.
        crowd_instances: u32,
        /// Revision 11 (task D17a). Terrain patches drawn (the patch list's rows the frame drew, every tile).
        terrain_patches: u32,
        /// Revision 11 (task D17a). Terrain tiles (rows of the terrain table) with a patch drawn.
        terrain_tiles: u32,
        // Revision 12 (seam S0g): revision 11's four reserved words, named. Each counts since the core started and
        // wraps past 2^32; the host takes the difference between two reads.
        /// Revision 12. Errors the core reported: every record it put in the error ring and every one the full ring
        /// lost (`errors_lost` is those). The host warns of an error's code once; this says how many there were
        /// (a light limited after the first, a key table refused again).
        errors_reported: u32,
        /// Revision 12 (S0b's note). Readbacks dropped: asked and never answered (their buffer freed, eight frames
        /// passed, the device's ring full), a kind's and the host's. 0 until the first kernel that reads back fills
        /// it (tasks F25, D8b′).
        readbacks_dropped: u32,
        /// Revision 12 (S0b's note). Dispatches and passes run from a spec that were refused: a step past the
        /// device's workgroup limit, a buffer short of what the frame binds of it, a repetition left out. 0 until
        /// the first kernel fills it (tasks F25, D8b′).
        dispatches_refused: u32,
        /// Revision 12 (W12a's note). Calls of the host's the core refused for want of memory or of a free slot (a
        /// host buffer, a readback, a host pass): in a worker the page never saw the status. 0 until the worker's
        /// host passes fill it (task W12b).
        host_refusals: u32,
        /// Revision 15 (word 0 of revision 12's `reserved_kinds`, ruling R141, task D8b4). Cluster instances drawn into
        /// cascades, every shadow view summed (an instance once a view that takes it), as last read back.
        cluster_shadow_instances: u32,
        /// Revision 15 (word 1 of `reserved_kinds`). The cascade layers the clusters drew into in the last frame.
        cluster_shadow_layers: u32,
        // Revision 14 (seam S0k; the review's K63): what is held for the host now, whatever was drawn. A host that
        // frees what it loaded reads what it read before it loaded.
        /// Revision 14 (word 2 of `reserved_kinds` since wave 3's fix round). Meshes the core holds anything for:
        /// those `mesh_alloc` gave room that `mesh_free` has not given back.
        meshes_held: u32,
        /// Revision 14 (word 3 of `reserved_kinds` since wave 3's fix round). Textures live: those `texture_alloc`
        /// made that `texture_free` has not freed.
        textures_live: u32,
        /// Revision 14, appended. Host buffers live on the attached device: those `buffer_alloc` made that
        /// `buffer_free` has not freed. A buffer dies with its device, so a device replaced starts at 0. The wasm
        /// instance holds them, not the core, and writes this word itself; a core without it reports 0.
        buffers_live: u32,
        /// Revision 15, appended. Live rows of each table from id 32, indexed by the table's id less 32: `rows_live`
        /// holds ids 0 to 15 and `rows_live_high` 16 to 31, neither of which can grow where it stands.
        rows_live_top: [u32; 16],
        /// Revision 15, appended by task D13a. The `FrameSettings.environment_prefilter_version` of the last frame
        /// whose `environment_image` is what the frame was lit by, or was refused for good on this device; 0: none
        /// since the device came. A host that gives every image and every rewrite of one a number of its own, from 1,
        /// reads from it that what it asked for is settled (a load waits for that, ADR 0189).
        environment_settled: u32,
        /// Revision 15, appended by task D13b. The picture of a reflection probe that the core last worked on: bits 8 to
        /// 31 the low 24 bits of the `Probe.version` it is of; bit 7: it is shown; bit 6: the device refused it for good;
        /// bits 0 to 5: its faces (+X, -X, +Y, -Y, +Z, -Z) that are taken. 0: none since the device came. The host sends the
        /// faces of a live picture that are not taken, and asks for no other before one of the two bits is set.
        probe_capture: u32,
    }
}

wire_record! {
    /// `RingHeader` (kind 12; R45, `api-and-models.md` section 3.6): the header of each result ring, at the address
    /// `results_ptr` and `errors_ptr` return.
    pub struct RingHeader: family(RENDER, RENDER_VERSION), kind(12) {
        /// Where the core produces the next record.
        head: u32,
        /// Where the host consumes next.
        tail: u32,
        /// The ring's capacity (`CoreConfig.result_ring_bytes` or `error_ring_bytes`).
        capacity: u32,
        /// Records lost: overwritten in the results ring, refused by the error ring.
        lost: u32,
    }
}

wire_record! {
    /// `CoreConfig` (kind 13; R45): what `core_init` reads, once. A field of 0 asks for the core's default, so the
    /// all-zero record is the defaults; `core_init` with a length of 0 is the same.
    pub struct CoreConfig: family(RENDER, RENDER_VERSION), kind(13) {
        /// The results ring's bytes; 0: 64 KiB (`api-and-models.md` section 3.6).
        result_ring_bytes: u32,
        /// The error ring's bytes; 0: 16 KiB.
        error_ring_bytes: u32,
        /// Bytes the frame arena holds before the first `frame_begin`; 0: none.
        initial_arena_bytes: u32,
        /// The tier the host runs at. Unused in the proof.
        tier: u32,
    }
}

// Revision 6: the result ring's kinds the proof did not have (`api-and-models.md` section 3.6), then the view request
// `plan_views` reads (sections 3.3 and 3.5). Opcodes go on from 14.

wire_record! {
    /// Revision 6. `Readback` (kind 14; section 3.6, results ring): a value the GPU wrote and the core read back,
    /// at most a few frames late. The reader drops a readback older than 8 frames (`frame` against the current).
    pub struct Readback: family(RENDER, RENDER_VERSION), kind(14) {
        /// The frame the value describes (the core's frame number).
        frame: u32,
        /// One of `readback_kind`: what `values` and `ids` hold.
        kind: u32,
        /// The view's row (table 7) in that frame the value was read for.
        view: u32,
        /// The kind's numbers (`readback_kind` names each).
        values: [f32; 4],
        /// The kind's ids (a pick's drawable handle and cluster); 0 where unused.
        ids: [u32; 4],
    }
}

wire_record! {
    /// Revision 6. `AssetReady` (kind 15; section 3.6, results ring): an asset the core finished taking (uploaded,
    /// or refused), for load readiness.
    pub struct AssetReady: family(RENDER, RENDER_VERSION), kind(15) {
        /// The asset's handle: a `MeshId` or `TextureId`, the core's (section 3.2).
        handle: u32,
        /// One of `asset_kind`: which handle kind.
        kind: u32,
        /// A status code (`STATUS_*`): `STATUS_OK` when it is ready.
        status: u32,
        /// The frame it became ready in.
        frame: u32,
    }
}

wire_record! {
    /// Revision 6. `DeviceLost` (kind 16; section 3.6, results ring, section 5.4): the device was lost; the host takes
    /// the loss path.
    pub struct DeviceLost: family(RENDER, RENDER_VERSION), kind(16) {
        /// The frame it was found in.
        frame: u32,
        /// One of `device_lost_reason`.
        reason: u32,
        /// A text id for the device's message; 0: none.
        text_id: u32,
    }
}

wire_record! {
    /// Revision 6. `DeviceRestored` (kind 17; section 3.6, results ring): a new device is attached and every GPU
    /// resource is made again from what the core keeps (section 5.4).
    pub struct DeviceRestored: family(RENDER, RENDER_VERSION), kind(17) {
        /// The frame the new device first draws.
        frame: u32,
    }
}

wire_record! {
    /// Revision 6. `ViewRequest` (kind 18; sections 3.3 and 3.5): one camera that may draw this frame, what
    /// `planFrame()` consumes today (`render/framePlan.ts`'s `FrameCamera`, and its preview inset). `plan_views
    /// (requests_ptr, n)` (task B16, `render-plan`) reads `n` of these back to back, a stride apart, and writes the
    /// frame's view rows (table 7) in draw order. The frame-wide inputs are `FrameSettings`' `clear_color`, fog
    /// (`fog_flags::AFFECTS_SKYBOX`) and `frame_flags::SCENE_VIEW` and `OVERLAY`.
    pub struct ViewRequest: family(RENDER, RENDER_VERSION), kind(18) {
        /// FNV-1a (32 bits) of the view's key string, which the host owns and keeps from frame to frame; the core
        /// keeps a view's `ViewId` by it, and frees the id in a frame no request names it (section 3.2).
        key_hash: u32,
        /// The ECS entity id of the camera's node (the TypeScript side owns it), handed back to the host with the view.
        owner: u32,
        /// The host's id of the render texture the camera draws into (ADR 0109); 0: the canvas.
        target: u32,
        /// The host's id of the camera's post settings (the host resolves them); read with
        /// `view_request_flags::POST`.
        post: u32,
        /// The layers the camera draws (its culling mask).
        layer_mask: u32,
        /// One of the `VIEW_KIND_*` constants: 0 camera, 1 texture, 2 scene view, 3 preview, 4 probe.
        kind: u8,
        /// One of `view_projection`: 0 perspective, 1 orthographic.
        projection: u8,
        /// Bits of `view_request_flags`.
        flags: u16,
        /// The target's width in pixels (the canvas's, or the render texture's).
        target_width: u16,
        /// The target's height in pixels.
        target_height: u16,
        /// The camera's depth: views on one target draw in ascending depth, ties in request order.
        depth: f32,
        /// A preview inset's width over height, which an orthographic camera takes instead of its target's; 0
        /// otherwise.
        aspect: f32,
        /// The vertical field of view of a perspective camera, radians.
        fov_y: f32,
        /// Half the view's height of an orthographic camera, metres.
        ortho_size: f32,
        /// The near plane's distance, metres.
        near: f32,
        /// The far plane's distance, metres.
        far: f32,
        /// The camera's viewport on its target: x, y, width, height as fractions, from the bottom left (ADR 0056),
        /// already clamped; a preview inset's rectangle on the canvas.
        rect: [f32; 4],
        /// The camera's own background (rgb, sRGB 0 to 1), read with `view_request_flags::BACKGROUND`. w unused.
        background: [f32; 4],
        /// The camera's `LocalToWorld`: column-major, left-handed, +Y up, +Z forward, origin-relative (the writer
        /// has subtracted the render origin, as for `Drawable.world`).
        world: [f32; 16],
        /// Revision 8, appended. The present surface the view is shown on (`present_surface_attach`'s handle), which
        /// `plan_views` copies into `View.present_surface`; 0: none.
        present_surface: u32,
        /// Revision 8. Bits of `geometry_targets` (the host's pass plan), which `plan_views` copies into
        /// `View.geometry_targets`; 0: no geometry pass.
        geometry_targets: u16,
        /// Revision 8. Reserved, to the next word.
        reserved: u16,
    }
}

// Revision 7: what the occlusion stage's two declarations read (task B5's inputs). Opcodes go on from 19.

wire_record! {
    /// Revision 7. `OccluderGeometry` (kind 19): one mesh's occluder geometry, model space, which
    /// `occlusion_geometry(id, desc_ptr)` reads at `desc_ptr` (`render_core::occlusion::set_geometry`). The arrays are
    /// addresses in the core's memory, read only during the call.
    pub struct OccluderGeometry: family(RENDER, RENDER_VERSION), kind(19) {
        /// The address of `3 × vertex_count` `f32`: the positions, model space.
        positions: u32,
        /// Vertices.
        vertex_count: u32,
        /// The address of `3 × triangle_count` `u32`: the triangles, as indices into the positions.
        indices: u32,
        /// Triangles.
        triangle_count: u32,
        /// The address of `triangle_count` `f32`: each triangle's error, a share of `diagonal`, before doubling.
        errors: u32,
        /// The address of `3 × triangle_count` `u32`: the triangle across edge a to b, b to c, c to a (an index into
        /// this geometry's triangles), or `0xFFFFFFFF` for none.
        neighbors: u32,
        /// The mesh's diagonal, metres: what the errors are shares of.
        diagonal: f64,
    }
}

wire_record! {
    /// Revision 7. `Occluder` (kind 20): what a renderer occludes with, which `occlusion_occluder(id, desc_ptr)` reads
    /// at `desc_ptr` (`render_core::occlusion::set_occluder`). A drawable names it in `Drawable.occluder`.
    pub struct Occluder: family(RENDER, RENDER_VERSION), kind(20) {
        /// The address of `geometry_count` `u32`: the geometries of the renderer's meshes, in order (ids
        /// `occlusion_geometry` declared; one not declared counts no triangles).
        geometries: u32,
        /// Geometries.
        geometry_count: u32,
        /// The model-space box of every mesh it draws: min x, y, z, max x, y, z.
        local: [f32; 6],
        /// Non-zero when its material is opaque (only an opaque occluder occludes).
        opaque: u32,
    }
}

// Revision 8: the live queries' four records (B10's collected item: `render_plan::query`'s `repr(C)` structs, moved into
// the layout, each of the stride the build log gave it with the record's header in the place a pad held), read and
// written in the queries' own argument block (`query_args_ptr`, `QUERY_ARGS_BYTES`), so a query never shares the view
// requests' block; then the null device's draw log record. Opcodes go on from 21.

wire_record! {
    /// Revision 8. `QueryRay` (kind 21): `query_ray(ray_ptr, mask, out_ptr, cap)`'s ray, at the start of the queries'
    /// block. Origin-relative metres (the caller subtracts the render origin).
    pub struct QueryRay: family(RENDER, RENDER_VERSION), kind(21) {
        /// Where the ray starts.
        origin: [f32; 3],
        /// How far along it to look, metres; infinity for no limit.
        length: f32,
        /// Its direction (need not be unit length; the distance is measured along the world ray).
        direction: [f32; 3],
    }
}

wire_record! {
    /// Revision 8. `RayHit` (kind 22): one hit `query_ray` writes, nearest first, after the ray in the queries' block.
    pub struct RayHit: family(RENDER, RENDER_VERSION), kind(22) {
        /// The drawable's handle.
        drawable: u32,
        /// Metres along the ray.
        distance: f32,
        /// The submesh hit, from 0 in its mesh's order (`Mesh.submesh_count` is a `u16`); 0 for a box hit.
        submesh: u16,
        /// Bit 0 (`RAY_HIT_BOX`): the hit is on the mesh's local box, because the core keeps no copy of its geometry.
        flags: u16,
    }
}

wire_record! {
    /// Revision 8. `QueryRect` (kind 23): `query_rect(rect_ptr, mask, out_ptr, cap)`'s box select, at the start of the
    /// queries' block; the handles (`u32`) follow it.
    pub struct QueryRect: family(RENDER, RENDER_VERSION), kind(23) {
        /// The planned view's row in the view table.
        view: u32,
        /// x, y, width, height in fractions of the view's target, from the bottom left (ADR 0056).
        rect: [f32; 4],
        /// The drawable row to start at (0 or 1 for the first): a caller whose list filled asks again from the row
        /// after the last handle it got.
        first_row: u32,
        /// Reserved.
        reserved: u32,
    }
}

wire_record! {
    /// Revision 8. `DownGrid` (kind 24): `query_probe_ray_down(grid_ptr, out_ptr)`'s grid of downward rays
    /// (`castRaysDown`), at the start of the queries' block. Ray (i, j) starts at `(origin[0] + i·i_step[0] +
    /// j·j_step[0], top, origin[1] + i·i_step[1] + j·j_step[1])` and ends at `bottom`, for `i` in `0..columns` and `j`
    /// in `row_start..row_start + rows`. Origin-relative metres.
    pub struct DownGrid: family(RENDER, RENDER_VERSION), kind(24) {
        /// x and z of ray (0, 0).
        origin: [f32; 2],
        /// x and z from one column to the next.
        i_step: [f32; 2],
        /// x and z from one row to the next.
        j_step: [f32; 2],
        /// Where the rays start, y.
        top: f32,
        /// Where they end, y.
        bottom: f32,
        /// The layers of the drawables cast against.
        mask: u32,
        /// The first row.
        row_start: i32,
        /// Columns (rays a row).
        columns: u16,
        /// Rows from `row_start`.
        rows: u16,
    }
}

wire_record! {
    /// Revision 8. `DrawLogEntry` (kind 25): one draw of the null device's log, which `draw_log(out_ptr, cap)` copies
    /// out, `cap` records back to back, oldest first (G8; F10 reads them as `diagnostics().draws`). The core's ids,
    /// not labels: the pass by name id, the pipeline by its key.
    pub struct DrawLogEntry: family(RENDER, RENDER_VERSION), kind(25) {
        /// The frame it was drawn in (the core's frame number).
        frame: u32,
        /// The pass it was drawn in, one of the `PASS_NAME_*` constants (a group pass: its row's `key_hash`).
        pass_name: u32,
        /// The pipeline it was drawn with: its key (`pass << 24 | local`, `render_core::pipeline::keys`); 0: none.
        pipeline_key: u32,
        /// The first vertex, or the first index of an indexed draw.
        first: u32,
        /// Vertices, or indices of an indexed draw.
        count: u32,
        /// Added to each index (indexed draws).
        base_vertex: i32,
        /// The first instance.
        first_instance: u32,
        /// Instances drawn.
        instance_count: u32,
        /// Bits of `draw_log_flags`.
        flags: u16,
        /// The pass's place among the frame's passes the log recorded, from 0: draws of one pass share it.
        pass_index: u16,
        /// Revision 9, appended. The viewport in force at the draw, as the pass's `Command::SetViewport` gave it:
        /// x, y, width, height in pixels of the pass's target, from the top left, then the min and max depth. Read
        /// with `draw_log_flags::VIEWPORT_SET`.
        viewport: [f32; 6],
        /// Revision 9, appended. The scissor rectangle in force at the draw, as the pass's `Command::SetScissor`
        /// gave it: x, y, width, height in pixels, from the top left. Read with `draw_log_flags::SCISSOR_SET`.
        scissor: [u32; 4],
    }
}

// Revision 15 (milestone CM4, task S2). Five **frame records**, which follow the settings of a frame that has them
// (`FrameSettings.frame_record_bytes`), then the two atlases' records, which a call of their consumer's task hands over
// as `OccluderGeometry` is. Colours are linear, by the exact sRGB curve (ruling R131); directions are unit vectors in the
// world's axes (left-handed, +Y up, +Z forward). What the core can work out is not here: matrices and their inverses, a
// disc's cosine, day and night from the sun's height, the fog on the sky (the settings' fog fields), the sky's own
// ambient light and the environment's harmonics (from the cubes the core bakes).

wire_record! {
    /// Revision 15 (tasks D12b, D13a). `SkyValues` (kind 26): the World's procedural sky this frame, as
    /// `render/sky/skyUniforms.ts`' `packSkyUniforms` takes it from the sky asset (`sky/skyFormat.ts`' `SkySettings`),
    /// the time of day (`sky/skyMath.ts`) and the quality tier. A frame record. Drawn where
    /// `environment_flags::SKYBOX` is set, times `environment[1]`; its directions already hold the Environment's
    /// rotation.
    pub struct SkyValues: family(RENDER, RENDER_VERSION), kind(26) {
        /// Bits of `sky_flags`: live, gradient, physical, bake.
        flags: u16,
        /// The atmosphere's steps along a view ray (`SKY_QUALITY`, by the tier's `shaderLevel`: 6, 8 or 12).
        view_steps: u8,
        /// Its steps along each light ray (3, 4 or 6).
        light_steps: u8,
        /// Real seconds (`Time.realtimeSinceStartup`): the stars' twinkle and the clouds' drift. A double, so a layer
        /// that has blown for days still moves smoothly.
        seconds: f64,
        /// The octaves of a flat cloud layer's noise (3, 4 or 5).
        cloud_octaves: u8,
        /// Reserved.
        reserved: u8,
        /// Texels a side of the environment's cube baked from the sky: `lighting.bakeSize`, at most the tier's
        /// (`SKY_QUALITY.maxBakeSize`). Read with `sky_flags::BAKE`.
        bake_size: u16,
        /// The bakes the host has asked for (`SkyBakeScheduler`: the settings changed, the time of day moved on, the
        /// fog changed): the core bakes when it differs from the last one it baked. 0: none asked for yet.
        bake_version: u32,
        /// The moon's image, wrapped on its disc (`TextureId`; `moon.texture`); 0: a plain disc.
        moon_texture: u32,
        /// The Milky Way's image, equirectangular (`TextureId`; `stars.milkyWay`); 0: none drawn.
        milky_way_texture: u32,
        /// `exposure`, in stops: the sky is drawn 2 to this times as bright; 0: unchanged.
        exposure: f32,
        /// What the sky's radiance is multiplied by for the frame's units (`skyUnitScale`: 1, or 100,000 / 3 with
        /// `PHYSICAL`); 0 draws a black sky.
        unit_scale: f32,
        /// The way to the sun (`bodyDirections`).
        sun_direction: [f32; 3],
        /// The sunlight the atmosphere scatters, in the sky's units (`sunRadiance`: 30, or with `PHYSICAL` the sun
        /// above the air).
        sun_radiance: f32,
        /// The way to the moon.
        moon_direction: [f32; 3],
        /// The moonlight of its phase, 0 (new, or `moon.enabled` false) to 1 (full): the night sky is up to three
        /// times as bright with it.
        moon_light: f32,
        /// What the air leaves of the sun's light at its height, each channel relative to noon (`sunTint`).
        sun_tint: [f32; 3],
        /// The sun disc's angular diameter in degrees (`sunDisc.size`).
        sun_disc_size: f32,
        /// The sun disc's colour (`sunDisc.color`), before `sun_tint`.
        sun_disc_color: [f32; 3],
        /// The disc's brightness relative to the sky (`sunDisc.intensity`); 0: no disc (`sunDisc.enabled` false).
        sun_disc_intensity: f32,
        /// The halo round the disc, 0 to 1 (`sunDisc.glow`).
        sun_disc_glow: f32,
        /// The moon's angular diameter in degrees (`moon.size`).
        moon_disc_size: f32,
        /// Its brightness (`moon.intensity`); 0: no moon (`moon.enabled` false).
        moon_disc_intensity: f32,
        /// The halo round it, 0 to 1 (`moon.glow`).
        moon_disc_glow: f32,
        /// Its colour (`moon.color`).
        moon_color: [f32; 3],
        /// Air (Rayleigh) scattering relative to Earth's (`atmosphere.rayleigh`; 1 is Earth's, 0 none).
        rayleigh: f32,
        /// Haze (Mie) scattering relative to a clear day's (`atmosphere.mie`; 0 none).
        mie: f32,
        /// How forward the haze scatters, 0 to 0.99 (`atmosphere.mieAnisotropy`).
        mie_anisotropy: f32,
        /// The ground's albedo below the horizon (`atmosphere.groundColor`).
        ground_albedo: [f32; 3],
        /// The sky's driven light on level ground over pi, in the sky's units before `exposure` and `unit_scale`
        /// (`skyLight`'s colour times its intensity times the light's height): the ground shows it times its albedo.
        ground_light: [f32; 3],
        /// The gradient's zenith (`gradient.zenith`). Read, as the three after it, with
        /// `sky_flags::GRADIENT`.
        gradient_zenith: [f32; 3],
        /// Its horizon.
        gradient_horizon: [f32; 3],
        /// Its ground.
        gradient_ground: [f32; 3],
        /// How tight its horizon band is (`gradient.sharpness`; 1 a smooth fade).
        gradient_sharpness: f32,
        /// How many stars, 0 to 1 (`stars.density`).
        star_density: f32,
        /// Their brightness (`stars.brightness`); 0: no stars and no Milky Way (`stars.enabled` false).
        star_brightness: f32,
        /// How much they flicker, 0 to 1 (`stars.twinkle`).
        star_twinkle: f32,
        /// The Milky Way image's brightness (`stars.milkyWayIntensity`).
        milky_way_intensity: f32,
        /// The star field's turn: a column-major 3 × 3 matrix from a world direction to the star sphere's axes, which
        /// mirror z (`starRotation`).
        star_rotation: [f32; 9],
        /// The colour the horizon fades to in a World with no `Fog` (`horizon.color`), before the day's light dims it;
        /// with one, the settings' fog colour stands for it.
        horizon_color: [f32; 3],
        /// How far the horizon fades to it, 0 to 1 (`horizon.fogBlend`).
        horizon_blend: f32,
        /// Degrees above the horizon the fade reaches (`horizon.height`, at least 0.5 when read).
        horizon_height: f32,
    }
}

wire_record! {
    /// Revision 15 (task D12b). `CloudValues` (kind 27): the sky's cloud layers, flat and volumetric, as
    /// `packSkyUniforms` and `render/clouds/cloudFrame.ts`' `packCloudUniforms` take them from the sky asset
    /// (`clouds`, two at most) and the tier. A frame record, read with a `SkyValues`. Lane or byte `i` of a layer's
    /// field is layer `i`, in the asset's order; a colour's lanes are layer 0's rgb, then layer 1's. The march's and
    /// its noise's constants are the kernels' own (`cloudFrame.ts`).
    pub struct CloudValues: family(RENDER, RENDER_VERSION), kind(27) {
        /// Bits of `cloud_layer_flags`, a byte a layer: enabled, volumetric. 0: the layer does not draw.
        layer_flags: [u8; 2],
        /// The march's steps along a view ray (`VOLUMETRIC_CLOUD_STEPS` of the tier's `volumetricClouds`: 48, 64 or
        /// 96); 0 (`off`): nothing is marched, and a volumetric layer draws flat and still shadows the sun.
        view_steps: u8,
        /// Reserved.
        reserved: u8,
        /// The direct light on the clouds, in the sky's units before `exposure` and `unit_scale` (`cloudLight`'s
        /// `lit`).
        light: [f32; 3],
        /// The light on them from all around (`cloudLight`'s `ambient`); with `sky_flags::PHYSICAL`, only until the
        /// sky's first bake, whose upper hemisphere's light takes its place (ADR 0725).
        ambient: [f32; 3],
        /// How much of the sky a layer covers, 0 to 1.
        coverage: [f32; 2],
        /// How thick and opaque it is, 0 to 1.
        density: [f32; 2],
        /// The size of its shapes (1: 12 km to a repeat of a volumetric layer's noise); at least 0.05 when read.
        scale: [f32; 2],
        /// Its drift: about cloud widths a minute (flat), tens of metres a second (volumetric).
        speed: [f32; 2],
        /// The way the wind blows, radians clockwise from +Z seen from above: the layer's `direction` with the sky's
        /// north and the Environment's rotation added.
        direction: [f32; 2],
        /// A flat layer's height in kilometres.
        altitude: [f32; 2],
        /// A volumetric layer's base, metres above the ground (a world height, not origin-relative).
        bottom: [f32; 2],
        /// Its top, metres above the ground.
        top: [f32; 2],
        /// Its shape over its height, 0 (stratus) to 1 (cumulus).
        cloud_type: [f32; 2],
        /// The layers' colours.
        color: [f32; 6],
    }
}

wire_record! {
    /// Revision 15 (task D11c; ruling R163). `AmbientOcclusion` (kind 28): one view's ambient occlusion
    /// (`render/postEffects.ts`: the camera's `PostProcessing` and `AO_SETTINGS` of the tier's quality). A frame record,
    /// one a view that has it; read with `tier_flags::AMBIENT_OCCLUSION`. A view none names has none.
    pub struct AmbientOcclusion: family(RENDER, RENDER_VERSION), kind(28) {
        /// The view (a handle of the view table).
        view: u32,
        /// How strongly the occlusion darkens indirect light (`aoIntensity`; 2 is the component's default); 0: none.
        intensity: f32,
        /// How far it looks for occluders, metres (`aoRadius`); 0: none.
        radius: f32,
        /// The share of the view's drawn size it is worked out at, each way (`AO_SETTINGS.ratio`: 0.5).
        ratio: f32,
        /// Samples a pixel (`AO_SETTINGS.samples`: 8 low, 16 medium, 32 high, 48 ultra); 0: none.
        samples: u16,
        /// Reserved.
        reserved: u16,
    }
}

wire_record! {
    /// Revision 15 (tasks D8b2, D8b3). `VirtualShadows` (kind 29): the tier's virtual shadow maps
    /// (`render/lights/virtualShadowRules.ts`' `VirtualShadowTier`; ADR 0782 section 9). A frame record, read with
    /// `tier_flags::VIRTUAL_SHADOWS`. What a light brings is in its row (`shadow_method`, `shadow_params`,
    /// `source_size`), and how far the sun's shadows reach is `FrameSettings.shadow_distance`; which light has which
    /// slot, and the level the pool's pressure adds, are the core's.
    pub struct VirtualShadows: family(RENDER, RENDER_VERSION), kind(29) {
        /// Pages of the static pool (`staticPages`: 256, 1,024 or 2,048); 0: no virtual maps.
        static_pages: u16,
        /// The static pool's texture, texels wide (`staticPool`; a page is 128 a side).
        static_pool_width: u16,
        /// And high.
        static_pool_height: u16,
        /// Pages of the composite pool (`compositePages`: pages a mover is in).
        composite_pages: u16,
        /// Its texture's width in texels (`compositePool`).
        composite_pool_width: u16,
        /// And its height.
        composite_pool_height: u16,
        /// Pages drawn from scratch a frame at most, the coarsest first (`pagesPerFrame`).
        pages_per_frame: u16,
        /// The sun's shadow rays (`sunRays`).
        sun_rays: u8,
        /// Steps a ray of the sun's (`sunSteps`).
        sun_steps: u8,
        /// A local light's shadow rays (`localRays`).
        local_rays: u8,
        /// Steps a ray of a local light's (`localSteps`).
        local_steps: u8,
        /// One pixel of each square this many wide marks its page a frame, in turn (`markStride`: 1 or 2).
        mark_stride: u8,
        /// Local lights a view shadows by virtual maps (`slots`: 16).
        slots: u8,
        /// The sun's finest clipmap level (`firstLevel`).
        first_level: u8,
        /// Its coarsest (`lastLevel`).
        last_level: u8,
        /// One of `vsm_raster_clip`: how the raster cuts at a page's edge (`rasterClip`).
        raster_clip: u8,
        /// Reserved.
        reserved: u8,
        /// Added to the sun's level, each one half the resolution (`lodBias`); 0: none.
        lod_bias: f32,
        /// Added to a local light's mip (`localLodBias`).
        local_lod_bias: f32,
        /// Caster and page pairs a frame at most; the rest are dropped and counted (`pairs`).
        pairs: u32,
        /// Metres from the camera past which a caster whose material moves casts its rest pose and counts as still
        /// (`shadowMovesDistance`); 0: at every distance.
        shadow_moves_distance: f32,
    }
}

wire_record! {
    /// Revision 15 (task D8c). `GlobalIllumination` (kind 30): the sizes and budgets of the distance field, the world's
    /// lighting, the gather and the traced reflections (`render/gi/giRules.ts`' `GiRules`; ADR 0784 section 9). A frame
    /// record. A part whose first number is 0 is off: the field alone (`field_size`, with `tier_flags::MANY_LIGHTS` and
    /// no global illumination) lights nothing. What `giRules` works out from these is not here: the bricks merged a
    /// frame (half of the field's) and the bricks its stash holds. Its other inputs are elsewhere: the sun and the
    /// lights in their rows, the sky in the environment's cube, each camera in its view.
    pub struct GlobalIllumination: family(RENDER, RENDER_VERSION), kind(30) {
        /// Voxels an axis of each of the field's clipmaps (`field.fieldSize`: 128, 192 or 256); 0: no field, and
        /// nothing else of the record is read.
        field_size: u16,
        /// The most steps a ray takes through it (`field.steps`).
        field_steps: u16,
        /// The mesh fields' atlas in bytes (`field.atlasBytes`, whole pages of 16 MB).
        field_atlas_bytes: u32,
        /// Instances it holds (`field.instances`).
        field_instances: u32,
        /// Mesh fields at once (`field.meshFields`).
        field_meshes: u16,
        /// Voxels an axis of each clipmap of the world's lighting (`world.voxelSize`: 48 or 64); 0: no world lighting,
        /// so no gather and no reflections.
        voxel_size: u16,
        /// Lighting voxels a brick of the field an axis (`world.voxelsPerBrick`).
        voxels_per_brick: u8,
        /// Local lights a voxel's face samples a frame (`world.voxelLights`).
        voxel_lights: u8,
        /// World probes a clipmap along x, y and z (`world.probeGrid`).
        probe_grid: [u8; 3],
        /// One of `gi_gather`: how a camera gathers (`gather.mode`).
        gather: u8,
        /// World probes traced a frame (`world.probesPerFrame`).
        probes_per_frame: u16,
        /// Rays a probe (`world.probeRays`).
        probe_rays: u16,
        /// Steps a gather ray takes on the screen before the field (`gather.screenSteps`).
        gather_screen_steps: u16,
        /// One of `gi_reflection_rays`: traced reflections (`reflections.rays`); 0: none.
        reflection_rays: u8,
        /// Reserved.
        reserved: u8,
        /// The share of a screen probe's directions traced a frame, 0 to 1 (`gather.directionShare`).
        gather_direction_share: f32,
        /// Metres a gather ray goes through the field before the world probes answer (`gather.probeTraceDistance`).
        gather_trace_distance: f32,
        /// The roughness past which a pixel takes the gather and no reflection ray (`reflections.maxRoughnessToTrace`).
        reflection_roughness_most: f32,
        /// Metres a reflection ray goes through the field before the world probes answer (`reflections.traceDistance`).
        reflection_trace_distance: f32,
    }
}

wire_record! {
    /// Revision 15 (task D9b). `CookieRect` (kind 31): one cookie's place in the light cookies' atlas
    /// (`render/lights/cookieAtlas.ts`' allocator, `cookies.ts`' `CookieRect`; ADR 0785 section 2.2), one a cookie image
    /// and projection. The rectangle is the cookie's own texels, with `COOKIE_BORDER` of border round it, which the core
    /// draws from `image` and which its mips keep to.
    pub struct CookieRect: family(RENDER, RENDER_VERSION), kind(31) {
        /// The row, from 0: a light names it as `Light.cookie` = `row` + 1.
        row: u32,
        /// The cookie's image (`TextureId`; for a point light's a cube image as it is stored, `cookieTexels.ts`'
        /// `cubeLayout`); 0: the row is free.
        image: u32,
        /// The version of the image's texels: the core draws the rectangle again when it, the image or the place
        /// changes (each frame for a render texture's).
        version: u32,
        /// The rectangle's left edge in atlas texels.
        x: u16,
        /// Its top edge.
        y: u16,
        /// Its width, a power of two (4 to 512); 0: not placed (the atlas is full), so its lights draw without it.
        width: u16,
        /// Its height, a power of two.
        height: u16,
        /// Levels of its mip chain (down to 4 texels on the shorter side).
        mips: u8,
        /// One of `cookie_projection`.
        projection: u8,
        /// Reserved.
        reserved: u16,
    }
}

wire_record! {
    /// Revision 15 (task D9b). `IesProfile` (kind 32): one photometric profile, a row of the IES atlas
    /// (`render/lights/iesAtlas.ts`; ADR 0688, 0783). The profile's peak in candela is in the light's own `intensity`.
    pub struct IesProfile: family(RENDER, RENDER_VERSION), kind(32) {
        /// The row, from 0: a light names it as `Light.ies` = `row` + 1.
        row: u32,
        /// The intensity at `i` + 0.5 degrees from the axis for sample `i`, averaged round it, over the profile's
        /// largest (`iesSpotRow`): 0 to 255, as `IesAtlas.acquire` rounds them. All 0: a profile that lights nothing.
        samples: [u8; 180],
    }
}

wire_record! {
    /// Revision 15 (seam S4; ADR 0784 section 2). `MeshField` (kind 33): a mesh's own distance field
    /// (`models/distanceField/format.ts`' `MeshField`), read for a mesh whose `Mesh.field_shape` is `field_shape::MESH`.
    /// Its bytes follow the record: level 0's `dims[0] * dims[1] * dims[2]`, then its half-resolution mip's, each axis
    /// `ceil(dims / 2)`; x fastest, then y; one byte a voxel, a signed distance over four voxels of its own level each
    /// way (0 inside, 255 outside). It crosses by a call the reading task adds.
    pub struct MeshField: family(RENDER, RENDER_VERSION), kind(33) {
        /// The mesh (a handle). One sent again replaces its field; a mesh freed frees it.
        mesh: u32,
        /// The field box's least corner, in the mesh's own space.
        min: [f32; 3],
        /// Level 0's voxel edge, in the mesh's units: the box is `min` to `min` + `dims` × `voxel`.
        voxel: f32,
        /// Level 0's voxels an axis; one of them 0: the mesh has no field, and no bytes follow.
        dims: [u16; 3],
        /// Bits of `mesh_field_flags`.
        flags: u16,
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Constants

/// The constants the generated TypeScript carries: the export statuses, the table ids and the enumerations' values.
pub const CONSTS: &[Const] = &[
    Const {
        name: "STATUS_OK",
        value: Status::Ok.code(),
        doc: "Done.",
    },
    Const {
        name: "STATUS_NOT_IMPLEMENTED",
        value: Status::NotImplemented.code(),
        doc: "The export exists and its body does not yet.",
    },
    Const {
        name: "STATUS_NOT_INITIALISED",
        value: Status::NotInitialised.code(),
        doc: "No core: `core_init` has not run, or `core_dispose` has.",
    },
    Const {
        name: "STATUS_ALREADY_INITIALISED",
        value: Status::AlreadyInitialised.code(),
        doc: "`core_init` while a core exists.",
    },
    Const {
        name: "STATUS_BAD_ARGUMENT",
        value: Status::BadArgument.code(),
        doc: "A null address, a length that cannot hold the record, an unknown table or handle.",
    },
    Const {
        name: "STATUS_MEMORY_REFUSED",
        value: Status::MemoryRefused.code(),
        doc: "The memory a reserve asked for was refused. The core keeps what it had.",
    },
    Const {
        name: "STATUS_NO_DEVICE",
        value: Status::NoDevice.code(),
        doc: "The export draws and no device is attached.",
    },
    Const {
        name: "STATUS_DEVICE",
        value: Status::Device.code(),
        doc: "The device refused a call (the error ring says which).",
    },
    Const {
        name: "STATUS_NOT_READY",
        value: Status::NotReady.code(),
        doc: "Revision 3. `execute_seam`: the core drew nothing this frame, in either seam, because something a draw needs is not there yet (a pipeline still being made, a mesh's geometry, an imported texture). The host draws the frame's cascades itself.",
    },
    Const {
        name: "TABLE_DRAWABLE",
        value: Drawable::DESC.id,
        doc: "The drawable table's id.",
    },
    Const {
        name: "TABLE_BATCH",
        value: Batch::DESC.id,
        doc: "The batch table's id.",
    },
    Const {
        name: "TABLE_MESH",
        value: Mesh::DESC.id,
        doc: "The mesh table's id.",
    },
    Const {
        name: "TABLE_SUBMESH",
        value: Submesh::DESC.id,
        doc: "The submesh table's id.",
    },
    Const {
        name: "TABLE_MATERIAL",
        value: Material::DESC.id,
        doc: "The material table's id.",
    },
    Const {
        name: "TABLE_VIEW_INPUTS",
        value: ViewInputs::DESC.id,
        doc: "The view inputs' id.",
    },
    Const {
        name: "TABLE_VIEW",
        value: View::DESC.id,
        doc: "The view table's id.",
    },
    Const {
        name: "TABLE_PASS",
        value: Pass::DESC.id,
        doc: "The pass table's id.",
    },
    Const {
        name: "TABLE_CASCADE_VIEW",
        value: CascadeView::DESC.id,
        doc: "The cascade view table's id.",
    },
    Const {
        name: "TABLE_PASS_RANGE",
        value: PassRange::DESC.id,
        doc: "The pass range table's id.",
    },
    Const {
        name: "TABLE_CASTER",
        value: Caster::DESC.id,
        doc: "The caster table's id.",
    },
    Const {
        name: "TABLE_MOVED",
        value: Moved::DESC.id,
        doc: "The moved list's id.",
    },
    Const {
        name: "TABLE_INSTANCE",
        value: Instance::DESC.id,
        doc: "The instance streams' id.",
    },
    Const {
        name: "PASS_KIND_VIEW",
        value: 0,
        doc: "A pass of a view's drawn instances.",
    },
    Const {
        name: "PASS_KIND_CASTERS",
        value: 1,
        doc: "A pass of every instance that casts, at its caster level.",
    },
    Const {
        name: "PASS_KIND_CASCADE",
        value: 2,
        doc: "A cascade pass.",
    },
    Const {
        name: "PASS_WHICH_ALL",
        value: pass_which::ALL as u32,
        doc: "`Pass.which` of a cascade pass: every caster the cascade keeps.",
    },
    Const {
        name: "PASS_WHICH_STILL",
        value: pass_which::STILL as u32,
        doc: "`Pass.which` of a cascade pass: the casters that are still.",
    },
    Const {
        name: "PASS_WHICH_MOVING",
        value: pass_which::MOVING as u32,
        doc: "`Pass.which` of a cascade pass: the casters that are moving.",
    },
    Const {
        name: "MATERIAL_SURFACE_OPAQUE",
        value: material_surface::OPAQUE as u32,
        doc: "`Material.surface`: opaque.",
    },
    Const {
        name: "MATERIAL_SURFACE_CUTOUT",
        value: material_surface::CUTOUT as u32,
        doc: "`Material.surface`: cutout.",
    },
    Const {
        name: "MATERIAL_SURFACE_TRANSMISSIVE",
        value: material_surface::TRANSMISSIVE as u32,
        doc: "`Material.surface`: transmissive.",
    },
    Const {
        name: "MATERIAL_SURFACE_TRANSPARENT",
        value: material_surface::TRANSPARENT as u32,
        doc: "`Material.surface`: transparent.",
    },
    Const {
        name: "MESH_INDEX_FORMAT_U16",
        value: mesh_index_format::U16 as u32,
        doc: "`Mesh.index_format`: 16-bit indices.",
    },
    Const {
        name: "MESH_INDEX_FORMAT_U32",
        value: mesh_index_format::U32 as u32,
        doc: "`Mesh.index_format`: 32-bit indices.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION",
        value: mesh_vertex_layout::POSITION as u32,
        doc: "`Mesh.vertex_layout`: position (3 floats), 12 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_UV",
        value: mesh_vertex_layout::POSITION_UV as u32,
        doc: "`Mesh.vertex_layout`: position, then one UV set (2 floats), 20 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_NORMAL",
        value: mesh_vertex_layout::POSITION_NORMAL as u32,
        doc: "Revision 3. `Mesh.vertex_layout`: position, then the normal (3 floats), 24 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV",
        value: mesh_vertex_layout::POSITION_NORMAL_UV as u32,
        doc: "Revision 3. `Mesh.vertex_layout`: position, the normal, then one UV set, 32 bytes a vertex.",
    },
    Const {
        name: "SEAM_CASCADES_BEFORE",
        value: seam::CASCADES_BEFORE,
        doc: "Revision 3. `execute_seam`: before the host's own shadow pass. The core clears the layers of the cascade passes whose `which` is all or still, and draws them.",
    },
    Const {
        name: "SEAM_CASCADES_AFTER",
        value: seam::CASCADES_AFTER,
        doc: "Revision 3. `execute_seam`: after the host's own shadow pass. The core draws the cascade passes whose `which` is moving over what the layers hold.",
    },
    Const {
        name: "PASS_NAME_CASCADES_BEFORE",
        value: 1,
        doc: "Revision 3. `PassTime.pass_name`: the seam before the host's shadow pass; the record's microseconds are the call's, on the host's clock.",
    },
    Const {
        name: "PASS_NAME_CASCADES_AFTER",
        value: 2,
        doc: "Revision 3. `PassTime.pass_name`: the seam after the host's shadow pass.",
    },
    Const {
        name: "INST_NEW",
        value: INST_NEW,
        doc: "Revision 4. `Instance.inst_from` of an instance last frame's range of the same pass row and batch row did not have.",
    },
    Const {
        name: "INST_WRITTEN",
        value: INST_WRITTEN,
        doc: "Revision 4. The bit of `Instance.inst_from` set when the instance's values may not be the ones it had in last frame's range; the other bits are its place there.",
    },
    Const {
        name: "VIEW_KIND_CAMERA",
        value: 0,
        doc: "A camera view.",
    },
    Const {
        name: "VIEW_KIND_TEXTURE",
        value: 1,
        doc: "A texture view.",
    },
    Const {
        name: "VIEW_KIND_SCENE",
        value: 2,
        doc: "A scene view.",
    },
    Const {
        name: "VIEW_KIND_PREVIEW",
        value: 3,
        doc: "A preview view.",
    },
    Const {
        name: "VIEW_KIND_PROBE",
        value: 4,
        doc: "A probe view.",
    },
    Const {
        name: "PACKET_MAGIC",
        value: 0x4D52_504B,
        doc: "The worker packet's magic (`PacketHeader.magic`).",
    },
    Const {
        name: "VIS_SLOT_NONE",
        value: 0xFFFF_FFFF,
        doc: "A drawable's `vis_slot` with no visibility slot: always drawn at level 0.",
    },
    Const {
        name: "LEVEL_CULLED",
        value: 255,
        doc: "A view input's `levels`: culled by LOD.",
    },
    Const {
        name: "FADE_NONE",
        value: 255,
        doc: "A view input's `fade_levels`: no outgoing level.",
    },
    Const {
        name: "CASTER_NONE",
        value: 255,
        doc: "A view input's `caster_levels`: the instance does not cast.",
    },
    Const {
        name: "BATCH_NONE",
        value: 0,
        doc: "A drawable's `level_batch` entry: no such LOD level.",
    },
    // Revision 6.
    Const {
        name: "TABLE_LIGHT",
        value: Light::DESC.id,
        doc: "Revision 6. The light table's id.",
    },
    Const {
        name: "TABLE_PROBE",
        value: Probe::DESC.id,
        doc: "Revision 6. The probe table's id.",
    },
    Const {
        name: "TABLE_FOG_VOLUME",
        value: FogVolume::DESC.id,
        doc: "Revision 6. The fog volume table's id.",
    },
    Const {
        name: "TABLE_OVERLAY_VERTEX",
        value: OverlayVertex::DESC.id,
        doc: "Revision 6. The overlay vertices' id.",
    },
    Const {
        name: "TABLE_OVERLAY_RANGE",
        value: OverlayRange::DESC.id,
        doc: "Revision 6. The overlay ranges' id.",
    },
    Const {
        name: "LIGHT_KIND_DIRECTIONAL",
        value: light_kind::DIRECTIONAL as u32,
        doc: "Revision 6. `Light.kind`: a directional light.",
    },
    Const {
        name: "LIGHT_KIND_POINT",
        value: light_kind::POINT as u32,
        doc: "Revision 6. `Light.kind`: a point light.",
    },
    Const {
        name: "LIGHT_KIND_SPOT",
        value: light_kind::SPOT as u32,
        doc: "Revision 6. `Light.kind`: a spot light.",
    },
    Const {
        name: "LIGHT_KIND_AMBIENT",
        value: light_kind::AMBIENT as u32,
        doc: "Revision 6. `Light.kind`: an ambient (hemispheric) light.",
    },
    Const {
        name: "LIGHT_KIND_AREA",
        value: light_kind::AREA as u32,
        doc: "Revision 6. `Light.kind`: an area light.",
    },
    Const {
        name: "LIGHT_UNIT_LEGACY",
        value: light_unit::LEGACY as u32,
        doc: "Revision 6. `Light.unit`: the engine's unitless scale.",
    },
    Const {
        name: "LIGHT_UNIT_LUX",
        value: light_unit::LUX as u32,
        doc: "Revision 6. `Light.unit`: lux.",
    },
    Const {
        name: "LIGHT_UNIT_LUMEN",
        value: light_unit::LUMEN as u32,
        doc: "Revision 6. `Light.unit`: lumen.",
    },
    Const {
        name: "LIGHT_UNIT_CANDELA",
        value: light_unit::CANDELA as u32,
        doc: "Revision 6. `Light.unit`: candela.",
    },
    Const {
        name: "LIGHT_UNIT_NITS",
        value: light_unit::NITS as u32,
        doc: "Revision 6. `Light.unit`: nits.",
    },
    Const {
        name: "AREA_SHAPE_RECTANGLE",
        value: area_shape::RECTANGLE as u32,
        doc: "Revision 6. `Light.area_shape`: a rectangle.",
    },
    Const {
        name: "AREA_SHAPE_DISC",
        value: area_shape::DISC as u32,
        doc: "Revision 6. `Light.area_shape`: a disc.",
    },
    Const {
        name: "AREA_SHAPE_TUBE",
        value: area_shape::TUBE as u32,
        doc: "Revision 6. `Light.area_shape`: a tube.",
    },
    Const {
        name: "SHADOW_FILTER_PCF",
        value: shadow_filter::PCF as u32,
        doc: "Revision 6. `Light.shadow_filter`: percentage-closer filtering.",
    },
    Const {
        name: "SHADOW_FILTER_PCSS",
        value: shadow_filter::PCSS as u32,
        doc: "Revision 6. `Light.shadow_filter`: percentage-closer soft shadows.",
    },
    Const {
        name: "SHADOW_METHOD_AUTO",
        value: shadow_method::AUTO as u32,
        doc: "Revision 6. `Light.shadow_method`: the nearest lights get a map, the rest are traced.",
    },
    Const {
        name: "SHADOW_METHOD_MAP",
        value: shadow_method::MAP as u32,
        doc: "Revision 6. `Light.shadow_method`: first in line for a shadow map.",
    },
    Const {
        name: "SHADOW_METHOD_TRACED",
        value: shadow_method::TRACED as u32,
        doc: "Revision 6. `Light.shadow_method`: always traced.",
    },
    Const {
        name: "PROBE_KIND_REFLECTION",
        value: probe_kind::REFLECTION as u32,
        doc: "Revision 6. `Probe.kind`: a reflection probe's box.",
    },
    Const {
        name: "PROBE_KIND_PLANAR",
        value: probe_kind::PLANAR as u32,
        doc: "Revision 6. `Probe.kind`: a planar reflection probe's mirror.",
    },
    Const {
        name: "PROBE_KIND_VOLUME",
        value: probe_kind::VOLUME as u32,
        doc: "Revision 6. `Probe.kind`: a probe volume's box.",
    },
    Const {
        name: "FOG_MODE_NONE",
        value: fog_mode::NONE as u32,
        doc: "Revision 6. `FrameSettings.fog_mode`: no distance fog.",
    },
    Const {
        name: "FOG_MODE_LINEAR",
        value: fog_mode::LINEAR as u32,
        doc: "Revision 6. `FrameSettings.fog_mode`: linear distance fog.",
    },
    Const {
        name: "FOG_MODE_EXPONENTIAL",
        value: fog_mode::EXPONENTIAL as u32,
        doc: "Revision 6. `FrameSettings.fog_mode`: exponential distance fog.",
    },
    Const {
        name: "SHADOW_QUALITY_OFF",
        value: shadow_quality::OFF as u32,
        doc: "Revision 6. `FrameSettings.shadow_quality`: off.",
    },
    Const {
        name: "SHADOW_QUALITY_LOW",
        value: shadow_quality::LOW as u32,
        doc: "Revision 6. `FrameSettings.shadow_quality`: low.",
    },
    Const {
        name: "SHADOW_QUALITY_MEDIUM",
        value: shadow_quality::MEDIUM as u32,
        doc: "Revision 6. `FrameSettings.shadow_quality`: medium.",
    },
    Const {
        name: "SHADOW_QUALITY_HIGH",
        value: shadow_quality::HIGH as u32,
        doc: "Revision 6. `FrameSettings.shadow_quality`: high.",
    },
    Const {
        name: "SHADOW_QUALITY_ULTRA",
        value: shadow_quality::ULTRA as u32,
        doc: "Revision 6. `FrameSettings.shadow_quality`: ultra.",
    },
    Const {
        name: "UPSCALE_MODE_NATIVE",
        value: upscale_mode::NATIVE as u32,
        doc: "Revision 6. `FrameSettings.upscale_mode`: every pixel drawn (`nativeAA`).",
    },
    Const {
        name: "UPSCALE_MODE_QUALITY",
        value: upscale_mode::QUALITY as u32,
        doc: "Revision 6. `FrameSettings.upscale_mode`: quality.",
    },
    Const {
        name: "UPSCALE_MODE_BALANCED",
        value: upscale_mode::BALANCED as u32,
        doc: "Revision 6. `FrameSettings.upscale_mode`: balanced.",
    },
    Const {
        name: "UPSCALE_MODE_PERFORMANCE",
        value: upscale_mode::PERFORMANCE as u32,
        doc: "Revision 6. `FrameSettings.upscale_mode`: performance.",
    },
    Const {
        name: "UPSCALE_MODE_ULTRA_PERFORMANCE",
        value: upscale_mode::ULTRA_PERFORMANCE as u32,
        doc: "Revision 6. `FrameSettings.upscale_mode`: ultra performance.",
    },
    Const {
        name: "VIEW_PROJECTION_PERSPECTIVE",
        value: view_projection::PERSPECTIVE as u32,
        doc: "Revision 6. `ViewRequest.projection`: perspective.",
    },
    Const {
        name: "VIEW_PROJECTION_ORTHOGRAPHIC",
        value: view_projection::ORTHOGRAPHIC as u32,
        doc: "Revision 6. `ViewRequest.projection`: orthographic.",
    },
    Const {
        name: "OVERLAY_TOPOLOGY_LINES",
        value: overlay_topology::LINES as u32,
        doc: "Revision 6. `OverlayRange.topology`: lines.",
    },
    Const {
        name: "OVERLAY_TOPOLOGY_TRIANGLES",
        value: overlay_topology::TRIANGLES as u32,
        doc: "Revision 6. `OverlayRange.topology`: triangles.",
    },
    Const {
        name: "OVERLAY_TOPOLOGY_POINTS",
        value: overlay_topology::POINTS as u32,
        doc: "Revision 6. `OverlayRange.topology`: points.",
    },
    Const {
        name: "OVERLAY_VIEW_ANY",
        value: OVERLAY_VIEW_ANY as u32,
        doc: "Revision 6. `OverlayRange.view`: the view flagged `OVERLAY`, whichever row it is.",
    },
    Const {
        name: "READBACK_KIND_EXPOSURE",
        value: readback_kind::EXPOSURE,
        doc: "Revision 6. `Readback.kind`: the measured exposure, `values[0]`.",
    },
    Const {
        name: "READBACK_KIND_PICK",
        value: readback_kind::PICK,
        doc: "Revision 6. `Readback.kind`: the cluster-ID pick pixel: `ids[0]` drawable, `ids[1]` cluster, `values[0]` depth.",
    },
    Const {
        name: "READBACK_KIND_CLOUD_SHADOW",
        value: readback_kind::CLOUD_SHADOW,
        doc: "Revision 6. `Readback.kind`: the cloud shadow's mean, `values[0]`.",
    },
    Const {
        name: "READBACK_KIND_HISTOGRAM",
        value: readback_kind::HISTOGRAM,
        doc: "Revision 6. `Readback.kind`: the histogram's mean log2 luminance and target, `values[0]` and `values[1]`.",
    },
    Const {
        name: "COUNTERS_KIND_MANY_LIGHTS",
        value: counters_kind::MANY_LIGHTS,
        doc: "Revision 6. `Counters.kind`: the many-lights pass's counters.",
    },
    Const {
        name: "COUNTERS_KIND_GI",
        value: counters_kind::GI,
        doc: "Revision 6. `Counters.kind`: global illumination's counters.",
    },
    Const {
        name: "COUNTERS_KIND_VSM",
        value: counters_kind::VSM,
        doc: "Revision 6. `Counters.kind`: the virtual shadow maps' counters.",
    },
    Const {
        name: "COUNTERS_KIND_CLUSTERS",
        value: counters_kind::CLUSTERS,
        doc: "Revision 6. `Counters.kind`: the clusters' counters.",
    },
    Const {
        name: "ASSET_KIND_MESH",
        value: asset_kind::MESH,
        doc: "Revision 6. `AssetReady.kind`: a mesh.",
    },
    Const {
        name: "ASSET_KIND_TEXTURE",
        value: asset_kind::TEXTURE,
        doc: "Revision 6. `AssetReady.kind`: a texture.",
    },
    Const {
        name: "DEVICE_LOST_UNKNOWN",
        value: device_lost_reason::UNKNOWN,
        doc: "Revision 6. `DeviceLost.reason`: no reason given.",
    },
    Const {
        name: "DEVICE_LOST_DESTROYED",
        value: device_lost_reason::DESTROYED,
        doc: "Revision 6. `DeviceLost.reason`: destroyed on purpose.",
    },
    Const {
        name: "LIGHT_RANGE_UNLIMITED",
        value: 0,
        doc: "Revision 6. `Light.position_range` w: a light whose reach has no limit.",
    },
    // Revision 7.
    Const {
        name: "STATUS_PARTIAL",
        value: Status::Partial.code(),
        doc: "Revision 7. `execute_group`: the core found, before encoding anything, that some chains not left could not be encoded; the `done` bitset names the rows it encoded, and the host draws the others whole.",
    },
    Const {
        name: "GROUP_DEPTH",
        value: pass_group::DEPTH as u32,
        doc: "Revision 7. `Pass.group` and `execute_group`'s argument: the depth group (the shadow passes).",
    },
    Const {
        name: "GROUP_NONE",
        value: pass_group::NONE as u32,
        doc: "Revision 7. `Pass.group`: in no group.",
    },
    Const {
        name: "PASS_KIND_LOCAL_SPOT",
        value: pass_kind::LOCAL_SPOT as u32,
        doc: "Revision 7. A spot light's shadow map.",
    },
    Const {
        name: "PASS_KIND_LOCAL_POINT_FACE",
        value: pass_kind::LOCAL_POINT_FACE as u32,
        doc: "Revision 7. One face of a point light's shadow map.",
    },
    Const {
        name: "PASS_KIND_CACHE_RESTORE",
        value: pass_kind::CACHE_RESTORE as u32,
        doc: "Revision 7. A cached layer's or face's still casters copied back into the target.",
    },
    Const {
        name: "PASS_KIND_CACHE_SAVE",
        value: pass_kind::CACHE_SAVE as u32,
        doc: "Revision 7. The target's still casters copied into the cache.",
    },
    Const {
        name: "TABLE_LOD_GROUP",
        value: LodGroup::DESC.id,
        doc: "Revision 7. The LOD group table's id.",
    },
    Const {
        name: "TABLE_VIEW_PARAMS",
        value: ViewParams::DESC.id,
        doc: "Revision 7. The view parameters' id.",
    },
    Const {
        name: "LOD_PARENT_NONE",
        value: 0,
        doc: "Revision 7. `ViewParams.lod_parent`: the view selects its own levels.",
    },
    Const {
        name: "OCCLUSION_ROLE_AUTO",
        value: occlusion_role::AUTO as u32,
        doc: "Revision 7. `Drawable.occlusion_role`: occludes when it can, and is tested.",
    },
    Const {
        name: "OCCLUSION_ROLE_OCCLUDER",
        value: occlusion_role::OCCLUDER as u32,
        doc: "Revision 7. `Drawable.occlusion_role`: occludes whatever its width, and is tested.",
    },
    Const {
        name: "OCCLUSION_ROLE_OCCLUDEE",
        value: occlusion_role::OCCLUDEE as u32,
        doc: "Revision 7. `Drawable.occlusion_role`: tested only.",
    },
    Const {
        name: "OCCLUSION_ROLE_NONE",
        value: occlusion_role::NONE as u32,
        doc: "Revision 7. `Drawable.occlusion_role`: neither; its group is never hidden.",
    },
    Const {
        name: "OCCLUSION_BUFFER_OFF",
        value: occlusion_buffer::OFF as u32,
        doc: "Revision 7. `FrameSettings.occlusion_buffer`: no occlusion.",
    },
    Const {
        name: "OCCLUSION_BUFFER_LOW",
        value: occlusion_buffer::LOW as u32,
        doc: "Revision 7. `FrameSettings.occlusion_buffer`: 256 by 128.",
    },
    Const {
        name: "OCCLUSION_BUFFER_HIGH",
        value: occlusion_buffer::HIGH as u32,
        doc: "Revision 7. `FrameSettings.occlusion_buffer`: 320 by 180.",
    },
    Const {
        name: "PARTICLE_QUALITY_HIGH",
        value: particle_quality::HIGH as u32,
        doc: "Revision 7. `FrameSettings.particle_quality`: high.",
    },
    Const {
        name: "PARTICLE_QUALITY_MEDIUM",
        value: particle_quality::MEDIUM as u32,
        doc: "Revision 7. `FrameSettings.particle_quality`: medium.",
    },
    Const {
        name: "PARTICLE_QUALITY_LOW",
        value: particle_quality::LOW as u32,
        doc: "Revision 7. `FrameSettings.particle_quality`: low.",
    },
    Const {
        name: "LIGHTS_BLOCK_COUNTS",
        value: lights_block::COUNTS,
        doc: "Revision 7. `lights_block`: eight u32, views, the main light, the grid's x, y, z, lights listed, cluster entries dropped, 0.",
    },
    Const {
        name: "LIGHTS_BLOCK_LIGHT_FIRST",
        value: lights_block::LIGHT_FIRST,
        doc: "Revision 7. `lights_block`: offsets into the lights, views + 1 u32.",
    },
    Const {
        name: "LIGHTS_BLOCK_LIGHTS",
        value: lights_block::LIGHTS,
        doc: "Revision 7. `lights_block`: each view's lights (u32 rows).",
    },
    Const {
        name: "LIGHTS_BLOCK_CLUSTERED",
        value: lights_block::CLUSTERED,
        doc: "Revision 7. `lights_block`: each view's clustered lights (u32).",
    },
    Const {
        name: "LIGHTS_BLOCK_SLICES",
        value: lights_block::SLICES,
        doc: "Revision 7. `lights_block`: each view's depth slicing, scale and bias (f32 x 2).",
    },
    Const {
        name: "LIGHTS_BLOCK_SLICE_RANGES",
        value: lights_block::SLICE_RANGES,
        doc: "Revision 7. `lights_block`: each view's slices' first and last places (u32 x 2).",
    },
    Const {
        name: "LIGHTS_BLOCK_CLUSTER_RANGES",
        value: lights_block::CLUSTER_RANGES,
        doc: "Revision 7. `lights_block`: each cluster's first and count (u32 x 2).",
    },
    Const {
        name: "LIGHTS_BLOCK_CLUSTER_LIGHTS",
        value: lights_block::CLUSTER_LIGHTS,
        doc: "Revision 7. `lights_block`: each cluster's lights, places in its view's list (u16).",
    },
    Const {
        name: "LIGHTS_BLOCK_FOG_FIRST",
        value: lights_block::FOG_FIRST,
        doc: "Revision 7. `lights_block`: offsets into the fog volumes, views + 1 u32.",
    },
    Const {
        name: "LIGHTS_BLOCK_FOG_VOLUMES",
        value: lights_block::FOG_VOLUMES,
        doc: "Revision 7. `lights_block`: each view's fog volumes, nearest first (u32 rows).",
    },
    Const {
        name: "LIGHTS_BLOCK_PROBE_OF",
        value: lights_block::PROBE_OF,
        doc: "Revision 7. `lights_block`: each drawable row's probe row (u32).",
    },
    Const {
        name: "LIGHTS_BLOCK_PROBE_BLEND",
        value: lights_block::PROBE_BLEND,
        doc: "Revision 7. `lights_block`: each drawable row's blend probe row (u32).",
    },
    Const {
        name: "LIGHTS_BLOCK_PROBE_WEIGHT",
        value: lights_block::PROBE_WEIGHT,
        doc: "Revision 7. `lights_block`: each drawable row's primary probe's share (f32).",
    },
    Const {
        name: "LOCAL_FACE_STRIDE",
        value: LOCAL_FACE_STRIDE,
        doc: "Revision 7. Bytes of one face list in the block `local_casters` names.",
    },
    Const {
        name: "LOCAL_RANGE_STRIDE",
        value: LOCAL_RANGE_STRIDE,
        doc: "Revision 7. Bytes of one range in the block `local_casters` names.",
    },
    Const {
        name: "BATCH_RUNS_MOST",
        value: BATCH_RUNS_MOST,
        doc: "Revision 7. The most runs `batch_written` writes for a stream.",
    },
    // Revision 8.
    Const {
        name: "PASS_KIND_GEOMETRY",
        value: pass_kind::GEOMETRY as u32,
        doc: "Revision 8. The core frame's geometry pass of a view: its G-buffer.",
    },
    Const {
        name: "PASS_NAME_GEOMETRY",
        value: pass_name::GEOMETRY,
        doc: "Revision 8. `PassTime.pass_name` of the core frame's geometry pass (`core / geometry`).",
    },
    Const {
        name: "PASS_NAME_COLOUR",
        value: pass_name::COLOUR,
        doc: "Revision 8. `PassTime.pass_name` of the core frame's colour pass (`core / colour`).",
    },
    Const {
        name: "PASS_NAME_TONEMAP",
        value: pass_name::TONEMAP,
        doc: "Revision 8. `PassTime.pass_name` of the core frame's tone map (`core / tonemap`).",
    },
    Const {
        name: "PASS_NAME_PRESENT",
        value: pass_name::PRESENT,
        doc: "Revision 8. `PassTime.pass_name` of the core frame's present (`core / present`).",
    },
    Const {
        name: "MESH_RESIDENCY_GPU_ONLY",
        value: mesh_residency::GPU_ONLY as u32,
        doc: "Revision 8. `Mesh.residency`: nothing kept on the CPU.",
    },
    Const {
        name: "MESH_RESIDENCY_KEPT_FOR_PICKING",
        value: mesh_residency::KEPT_FOR_PICKING as u32,
        doc: "Revision 8. `Mesh.residency`: positions and indices kept for picking.",
    },
    Const {
        name: "MESH_RESIDENCY_KEPT_GENERATED",
        value: mesh_residency::KEPT_GENERATED as u32,
        doc: "Revision 8. `Mesh.residency`: kept, for generated content.",
    },
    Const {
        name: "MATERIAL_TEXTURE_BASE_COLOR",
        value: material_texture::BASE_COLOR,
        doc: "Revision 8. `Material.sampler`'s texture 0: the base colour texture.",
    },
    Const {
        name: "MATERIAL_TEXTURE_NORMAL",
        value: material_texture::NORMAL,
        doc: "Revision 8. `Material.sampler`'s texture 1: the normal map.",
    },
    Const {
        name: "MATERIAL_TEXTURE_METAL_ROUGH",
        value: material_texture::METAL_ROUGH,
        doc: "Revision 8. `Material.sampler`'s texture 2: the metal and roughness texture.",
    },
    Const {
        name: "MATERIAL_TEXTURE_EMISSIVE",
        value: material_texture::EMISSIVE,
        doc: "Revision 8. `Material.sampler`'s texture 3: the emissive texture.",
    },
    Const {
        name: "MATERIAL_SAMPLER_BITS",
        value: MATERIAL_SAMPLER_BITS,
        doc: "Revision 8. Bits of `Material.sampler` a texture's `material_sampler` bits take.",
    },
    Const {
        name: "QUERY_ARGS_BYTES",
        value: QUERY_ARGS_BYTES,
        doc: "Revision 8. Bytes of the queries' own argument block at `query_args_ptr`.",
    },
    Const {
        name: "RAY_HIT_BOX",
        value: 1,
        doc: "Revision 8. `RayHit.flags`: a hit on the mesh's local box (the core keeps no copy of its geometry).",
    },
    // Revision 9 (`layouts.md` section 10): the vertex layouts with a colour, the tone curves, the group answer's states.
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_COLOR",
        value: mesh_vertex_layout::POSITION_COLOR as u32,
        doc: "Revision 9. `Mesh.vertex_layout`: position, then the vertex colour (linear rgba), 28 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_UV_COLOR",
        value: mesh_vertex_layout::POSITION_UV_COLOR as u32,
        doc: "Revision 9. `Mesh.vertex_layout`: position, one UV set, then the vertex colour, 36 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_NORMAL_COLOR",
        value: mesh_vertex_layout::POSITION_NORMAL_COLOR as u32,
        doc: "Revision 9. `Mesh.vertex_layout`: position, the normal, then the vertex colour, 40 bytes a vertex.",
    },
    Const {
        name: "MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV_COLOR",
        value: mesh_vertex_layout::POSITION_NORMAL_UV_COLOR as u32,
        doc: "Revision 9. `Mesh.vertex_layout`: position, the normal, one UV set, then the vertex colour, 48 bytes a vertex.",
    },
    Const {
        name: "TONE_CURVE_NONE",
        value: tone_curve::NONE as u32,
        doc: "Revision 9. `View.tone_curve`: no curve, the colour clamped (a camera with no PostProcessing component).",
    },
    Const {
        name: "TONE_CURVE_ACES",
        value: tone_curve::ACES as u32,
        doc: "Revision 9. `View.tone_curve`: ACES, fitted.",
    },
    Const {
        name: "TONE_CURVE_AGX",
        value: tone_curve::AGX as u32,
        doc: "Revision 9. `View.tone_curve`: AgX, the PostProcessing component's default.",
    },
    Const {
        name: "TONE_CURVE_NEUTRAL",
        value: tone_curve::NEUTRAL as u32,
        doc: "Revision 9. `View.tone_curve`: Khronos PBR Neutral.",
    },
    Const {
        name: "HIDDEN_SEEN",
        value: hidden::SEEN as u32,
        doc: "Revision 9. `LodGroup.hidden`: in the main view's frustum and not occluded.",
    },
    Const {
        name: "HIDDEN_OFF_SCREEN",
        value: hidden::OFF_SCREEN as u32,
        doc: "Revision 9. `LodGroup.hidden`: outside the main view's frustum.",
    },
    Const {
        name: "TEXTURE_FORMAT_RGBA8_SRGB",
        value: texture_format::RGBA8_SRGB,
        doc: "Revision 9. `texture_alloc`'s `fmt`: rgba8unorm-srgb, a colour texture (base colour, emissive).",
    },
    Const {
        name: "TEXTURE_FORMAT_RGBA8",
        value: texture_format::RGBA8,
        doc: "Revision 9. `texture_alloc`'s `fmt`: rgba8unorm, a data texture (normals, metal and roughness).",
    },
    Const {
        name: "TEXTURE_GENERATE_MIPS",
        value: texture_format::GENERATE_MIPS,
        doc: "Revision 9. `texture_alloc`'s `mips`: the full chain, made by the core on the GPU from level 0 (n above 0: n levels the host writes).",
    },
    Const {
        name: "HIDDEN_OCCLUDED",
        value: hidden::OCCLUDED as u32,
        doc: "Revision 9. `LodGroup.hidden`: occluded in the main view.",
    },
    // Revision 10 (`layouts.md` section 11): the core frame's shadow targets, names and limits.
    Const {
        name: "SHADOW_TARGET_IMPORT",
        value: shadow_target::IMPORT as u32,
        doc: "Revision 10. `Pass.graph_target`: none of the core frame's targets; `target_slot` and `source_slot` are import slots (the hybrid frame).",
    },
    Const {
        name: "SHADOW_TARGET_CASCADES",
        value: shadow_target::CASCADES as u32,
        doc: "Revision 10. `Pass.graph_target`: `shadow.cascades`, the cascaded lights' depth array, a layer a cascade.",
    },
    Const {
        name: "SHADOW_TARGET_SPOT",
        value: shadow_target::SPOT as u32,
        doc: "Revision 10. `Pass.graph_target`: `shadow.spot`, the spot lights' depth array, a layer a light.",
    },
    Const {
        name: "SHADOW_TARGET_POINT",
        value: shadow_target::POINT as u32,
        doc: "Revision 10. `Pass.graph_target`: `shadow.point`, the point lights' faces, a layer a face.",
    },
    Const {
        name: "PASS_NAME_SHADOW_FIRST",
        value: pass_name::SHADOW_FIRST,
        doc: "Revision 10. `PassTime.pass_name` of the frame's shadowed light 0's map; light i's is this plus i (`core / shadow<i>`, as Babylon's `shadow<i>` task).",
    },
    Const {
        name: "PASS_NAME_SHADOW_MOST",
        value: pass_name::SHADOW_MOST,
        doc: "Revision 10. How many pass names from `PASS_NAME_SHADOW_FIRST` are the shadow maps'.",
    },
    Const {
        name: "CASCADES_MOST",
        value: CASCADES_MOST,
        doc: "Revision 10. The most cascades a light has.",
    },
    Const {
        name: "CASCADED_LIGHTS_MOST",
        value: CASCADED_LIGHTS_MOST,
        doc: "Revision 10. The most directional lights with cascades a frame.",
    },
    // Revision 11 (`layouts.md` section 12): the object kinds' tables, passes, models and strides.
    Const { name: "TABLE_SKIN_INSTANCE", value: 21, doc: "Revision 11. The skin instance table's id." },
    Const { name: "TABLE_MORPH_WEIGHT", value: 22, doc: "Revision 11. The morph weight list's id." },
    Const { name: "TABLE_STATIC_BLOCK", value: 23, doc: "Revision 11. The static block table's id." },
    Const { name: "TABLE_CLUSTER_MODEL", value: 24, doc: "Revision 11. The cluster model table's id." },
    Const { name: "TABLE_CLUSTER_PAGE", value: 25, doc: "Revision 11. The cluster page table's id." },
    Const { name: "TABLE_CROWD_ARCHETYPE", value: 26, doc: "Revision 11. The crowd archetype table's id." },
    Const { name: "TABLE_CROWD_AGENT", value: 27, doc: "Revision 11. The crowd agent list's id." },
    Const { name: "TABLE_TERRAIN", value: 28, doc: "Revision 11. The terrain table's id." },
    Const { name: "TABLE_TERRAIN_PATCH", value: 29, doc: "Revision 11. The terrain patch list's id." },
    Const { name: "TABLE_TERRAIN_DETAIL", value: 30, doc: "Revision 11. The terrain detail table's id." },
    Const { name: "TABLE_LIGHTMAP", value: 31, doc: "Revision 11. The lightmap table's id." },
    Const {
        name: "OCCLUSION_ROLE_PROXY",
        value: occlusion_role::PROXY as u32,
        doc: "Revision 11. `Drawable.occlusion_role`: an HLOD proxy, which occludes with its occluder only while its block is whole.",
    },
    Const { name: "PASS_NAME_SKIN", value: pass_name::SKIN, doc: "Revision 11. `PassTime.pass_name` of the skin and morph kernel (`core / skin`)." },
    Const { name: "PASS_NAME_INSTANCE_CULL", value: pass_name::INSTANCE_CULL, doc: "Revision 11. The GPU instance cull (`core / instanceCull`)." },
    Const { name: "PASS_NAME_PYRAMID", value: pass_name::PYRAMID, doc: "Revision 11. The depth pyramid's build (`core / pyramid`)." },
    Const { name: "PASS_NAME_CLUSTERS_EARLY", value: pass_name::CLUSTERS_EARLY, doc: "Revision 11. The clusters' early pass (`core / clustersEarly`)." },
    Const { name: "PASS_NAME_CLUSTERS_LATE", value: pass_name::CLUSTERS_LATE, doc: "Revision 11. The clusters' late pass (`core / clustersLate`)." },
    Const { name: "PASS_NAME_CLUSTER_SHADOW_CULL", value: pass_name::CLUSTER_SHADOW_CULL, doc: "Revision 11. The clusters' shadow cull (`core / clusterShadowCull`)." },
    Const { name: "PASS_NAME_CROWD_SHADOW_CULL", value: pass_name::CROWD_SHADOW_CULL, doc: "Revision 11. The crowds' shadow cull (`core / crowdShadowCull`)." },
    Const { name: "PASS_NAME_CROWDS", value: pass_name::CROWDS, doc: "Revision 11. The crowds' cull, palettes and bins (`core / crowds`)." },
    Const { name: "PASS_NAME_TERRAIN", value: pass_name::TERRAIN, doc: "Revision 11. The terrain's patches (`core / terrain`)." },
    Const { name: "PASS_NAME_TERRAIN_DETAILS", value: pass_name::TERRAIN_DETAILS, doc: "Revision 11. The terrain's details (`core / terrainDetails`)." },
    Const { name: "PASS_NAME_HAIR_PREPASS", value: pass_name::HAIR_PREPASS, doc: "Revision 11. The hair depth prepass (`core / hairPrepass`)." },
    Const { name: "PASS_NAME_DECALS", value: pass_name::DECALS, doc: "Revision 15. The decals' DBuffer, its resolve and the patched targets (`core / decals`)." },
    Const { name: "PASS_NAME_AMBIENT_OCCLUSION", value: pass_name::AMBIENT_OCCLUSION, doc: "Revision 15. The ambient occlusion before the opaque pass (`core / ambientOcclusion`)." },
    Const { name: "PASS_NAME_CONTACT_SHADOWS", value: pass_name::CONTACT_SHADOWS, doc: "Revision 15. The contact shadows' march (`core / contactShadows`)." },
    Const { name: "PASS_NAME_VOLUMETRIC_FOG", value: pass_name::VOLUMETRIC_FOG, doc: "Revision 15. The volumetric fog's froxels (`core / volumetricFog`)." },
    Const { name: "PASS_NAME_VIRTUAL_SHADOWS", value: pass_name::VIRTUAL_SHADOWS, doc: "Revision 15. The virtual shadow maps (`core / virtualShadows`)." },
    Const { name: "PASS_NAME_FOG", value: pass_name::FOG, doc: "Revision 15. The fog over the opaque surfaces and the sky (`core / fogOver`)." },
    Const { name: "PASS_NAME_SKY", value: pass_name::SKY, doc: "Revision 15. The sky, its tables and its bake (`core / sky`)." },
    Const { name: "PASS_NAME_CLOUDS", value: pass_name::CLOUDS, doc: "Revision 15. The volumetric clouds: noise, march and shadow (`core / clouds`)." },
    Const { name: "PASS_NAME_DISTANCE_FIELD", value: pass_name::DISTANCE_FIELD, doc: "Revision 15. The global distance field's merge (`core / distanceField`)." },
    Const { name: "PASS_NAME_MANY_LIGHTS", value: pass_name::MANY_LIGHTS, doc: "Revision 15. The many lights' kernels and what lays them out (`core / manyLights`)." },
    Const { name: "PASS_NAME_GLOBAL_ILLUMINATION", value: pass_name::GLOBAL_ILLUMINATION, doc: "Revision 15. Global illumination's kernels and what lays them out (`core / globalIllumination`)." },
    Const { name: "PASS_NAME_TEMPORAL", value: pass_name::TEMPORAL, doc: "Revision 15. The temporal anti-aliasing (`core / temporal`)." },
    Const { name: "PASS_NAME_REFLECTION_RAYS", value: pass_name::REFLECTION_RAYS, doc: "Revision 15. The rays of the reflections (`core / reflectionRays`)." },
    Const { name: "PASS_NAME_REFLECTION_FILTER", value: pass_name::REFLECTION_FILTER, doc: "Revision 15. The reflections made of those rays (`core / reflectionFilter`)." },
    Const { name: "PASS_NAME_SCREEN_PROBES", value: pass_name::SCREEN_PROBES, doc: "Revision 15. The rays of the probes on the screen, and where those stand (`core / screenProbes`)." },
    Const { name: "PASS_NAME_SCREEN_PROBE_FILTER", value: pass_name::SCREEN_PROBE_FILTER, doc: "Revision 15. What the probes on the screen take of each other (`core / screenProbeFilter`)." },
    Const { name: "PASS_NAME_GATHER", value: pass_name::GATHER, doc: "Revision 15. The light a pixel takes from the probes on the screen (`core / gather`)." },
    Const { name: "PASS_NAME_GATHER_HISTORY", value: pass_name::GATHER_HISTORY, doc: "Revision 15. That light and the reflections with the frames before (`core / gatherHistory`)." },
    Const { name: "PASS_NAME_REFLECTION_BLUR", value: pass_name::REFLECTION_BLUR, doc: "Revision 15. The blur of a reflection that is new or noisy (`core / reflectionBlur`)." },
    Const { name: "PASS_NAME_MANY_LIGHTS_RAYS", value: pass_name::MANY_LIGHTS_RAYS, doc: "Revision 15. The rays to the lights a pixel picked (`core / manyLightsRays`)." },
    Const { name: "PASS_NAME_MANY_LIGHTS_SHADE", value: pass_name::MANY_LIGHTS_SHADE, doc: "Revision 15. The light of those (`core / manyLightsShade`)." },
    Const { name: "PASS_NAME_MANY_LIGHTS_FILTER", value: pass_name::MANY_LIGHTS_FILTER, doc: "Revision 15. That light with the frames before, and its filter (`core / manyLightsFilter`)." },
    Const { name: "SHADING_MODEL_DEFAULT", value: shading_model::DEFAULT as u32, doc: "Revision 11. `Material.shading_model`: the built-in surface." },
    Const { name: "SHADING_MODEL_UNLIT", value: shading_model::UNLIT as u32, doc: "Revision 11. `Material.shading_model`: unlit." },
    Const { name: "SHADING_MODEL_HAIR", value: shading_model::HAIR as u32, doc: "Revision 11. `Material.shading_model`: hair." },
    Const { name: "SHADING_MODEL_SKIN", value: shading_model::SKIN as u32, doc: "Revision 11. `Material.shading_model`: skin." },
    Const { name: "SHADING_MODEL_EYE", value: shading_model::EYE as u32, doc: "Revision 11. `Material.shading_model`: eye." },
    Const { name: "SHADING_MODEL_SUBSURFACE", value: shading_model::SUBSURFACE as u32, doc: "Revision 11. `Material.shading_model`: subsurface." },
    Const { name: "SHADING_MODEL_SPRITE", value: shading_model::SPRITE as u32, doc: "Revision 11. `Material.shading_model`: sprite." },
    Const { name: "SHADING_MODEL_IMPOSTOR", value: shading_model::IMPOSTOR as u32, doc: "Revision 11. `Material.shading_model`: an impostor card." },
    Const { name: "MORPH_DELTA_STRIDE", value: MORPH_DELTA_STRIDE, doc: "Revision 11. Bytes of one morph target's delta for one vertex: position and normal deltas, f32 xyz each." },
    Const { name: "SKIN_OUTPUT_STRIDE", value: SKIN_OUTPUT_STRIDE, doc: "Revision 11. Bytes of one vertex of the skin output stream: position, normal, tangent, f32 × 4 each." },
    Const { name: "CROWD_LOD_LOD0", value: crowd_lod::LOD0, doc: "Revision 11. `CrowdArchetype.meshes`' slot of the near skinned mesh." },
    Const { name: "CROWD_LOD_LOD1", value: crowd_lod::LOD1, doc: "Revision 11. The slot of the skinned mesh past `lod1`." },
    Const { name: "CROWD_LOD_FAR", value: crowd_lod::FAR, doc: "Revision 11. The slot of the far skinned mesh." },
    Const { name: "CROWD_LOD_VAT", value: crowd_lod::VAT, doc: "Revision 11. The slot of the vertex-animated mesh." },
    Const { name: "CROWD_LOD_IMPOSTOR", value: crowd_lod::IMPOSTOR, doc: "Revision 11. The slot of the impostor card." },
    Const { name: "TERRAIN_LAYERS_MOST", value: TERRAIN_LAYERS_MOST, doc: "Revision 11. The most splat layers a terrain blends." },
    // Revision 12 (`layouts.md` section 13): the host's passes' key range and the record `pass_declare` reads.
    Const { name: "MATERIAL_TEXTURE_OCCLUSION", value: material_texture::OCCLUSION, doc: "Revision 12. The ambient occlusion map (red): `Material.textures[0]`, the first of the eight more." },
    Const { name: "KEY_RANGE_HOST", value: KEY_RANGE_HOST, doc: "Revision 12. The high byte of the pipeline keys of the passes the host declares (`hostPasses`)." },
    Const { name: "PASS_RECORD_VERSION", value: pass_record::VERSION, doc: "Revision 12. The version of the record `pass_declare` reads: its word 0." },
    Const { name: "PASS_RECORD_HEADER_WORDS", value: pass_record::HEADER_WORDS, doc: "Revision 12. Words (u32) of the pass record's header." },
    Const { name: "PASS_RECORD_BINDING_WORDS", value: pass_record::BINDING_WORDS, doc: "Revision 12. Words of each binding of a pass record, after the header." },
    Const { name: "PASS_RECORD_STEP_WORDS", value: pass_record::STEP_WORDS, doc: "Revision 12. Words of each step of a pass record, after the bindings." },
    Const { name: "PASS_RECORD_BINDINGS_MOST", value: pass_record::BINDINGS_MOST, doc: "Revision 12. The bindings (and the host buffers in all) a host pass has at most." },
    Const { name: "PASS_RECORD_STEPS_MOST", value: pass_record::STEPS_MOST, doc: "Revision 12. The steps a host pass has at most." },
    Const { name: "PASS_RECORD_PASSES_MOST", value: pass_record::PASSES_MOST, doc: "Revision 12. The host passes alive at once." },
    Const { name: "PASS_RECORD_MODULE_BYTES_MOST", value: pass_record::MODULE_BYTES_MOST, doc: "Revision 12. The bytes of a host pass's module text at most." },
    Const { name: "PASS_RECORD_WORK_COMPUTE", value: pass_record::WORK_COMPUTE, doc: "Revision 12. A pass record's work: a compute pass." },
    Const { name: "PASS_RECORD_WORK_FULLSCREEN", value: pass_record::WORK_FULLSCREEN, doc: "Revision 12. A pass record's work: a full-screen draw." },
    Const { name: "PASS_RECORD_TARGET_NONE", value: pass_record::TARGET_NONE, doc: "Revision 12. A pass record's target: none (a compute pass)." },
    Const { name: "PASS_RECORD_TARGET_FINISH", value: pass_record::TARGET_FINISH, doc: "Revision 12. A pass record's target: the finished frame, before present." },
    Const { name: "PASS_RECORD_USE_UNIFORM", value: pass_record::USE_UNIFORM, doc: "Revision 12. A binding's use: a uniform block." },
    Const { name: "PASS_RECORD_USE_STORAGE_READ", value: pass_record::USE_STORAGE_READ, doc: "Revision 12. A binding's use: storage, read." },
    Const { name: "PASS_RECORD_USE_STORAGE_READ_WRITE", value: pass_record::USE_STORAGE_READ_WRITE, doc: "Revision 12. A binding's use: storage, read and written." },
    Const { name: "PASS_RECORD_SIZE_FIXED", value: pass_record::SIZE_FIXED, doc: "Revision 12. A step's size: fixed workgroups (x, y, z)." },
    Const { name: "PASS_RECORD_SIZE_INDIRECT", value: pass_record::SIZE_INDIRECT, doc: "Revision 12. A step's size: three counts in a host buffer (its handle, the byte offset)." },
    Const { name: "PASS_RECORD_WORD_VERSION", value: pass_record::word::VERSION, doc: "Revision 12. Header word: the version." },
    Const { name: "PASS_RECORD_WORD_WORK", value: pass_record::word::WORK, doc: "Revision 12. Header word: the work." },
    Const { name: "PASS_RECORD_WORD_BEFORE", value: pass_record::word::BEFORE, doc: "Revision 12. Header word: the module of the core frame the pass runs before (its key range)." },
    Const { name: "PASS_RECORD_WORD_TARGET", value: pass_record::word::TARGET, doc: "Revision 12. Header word: the target." },
    Const { name: "PASS_RECORD_WORD_BINDING_COUNT", value: pass_record::word::BINDING_COUNT, doc: "Revision 12. Header word: the bindings' count." },
    Const { name: "PASS_RECORD_WORD_STEP_COUNT", value: pass_record::word::STEP_COUNT, doc: "Revision 12. Header word: the steps' count." },
    Const { name: "PASS_RECORD_WORD_MODULE_OFFSET", value: pass_record::word::MODULE_OFFSET, doc: "Revision 12. Header word: the module text's offset, bytes from the record's start." },
    Const { name: "PASS_RECORD_WORD_MODULE_LENGTH", value: pass_record::word::MODULE_LENGTH, doc: "Revision 12. Header word: the module text's bytes." },
    Const { name: "PASS_RECORD_BINDING_WORD_BINDING", value: pass_record::binding_word::BINDING, doc: "Revision 12. Binding word: the binding number." },
    Const { name: "PASS_RECORD_BINDING_WORD_USE", value: pass_record::binding_word::USE, doc: "Revision 12. Binding word: its use." },
    Const { name: "PASS_RECORD_BINDING_WORD_BUFFER", value: pass_record::binding_word::BUFFER, doc: "Revision 12. Binding word: the host buffer's handle." },
    Const { name: "PASS_RECORD_BINDING_WORD_SIZE", value: pass_record::binding_word::SIZE, doc: "Revision 12. Binding word: the bytes bound; 0 to the buffer's end." },
    Const { name: "PASS_RECORD_STEP_WORD_SIZE", value: pass_record::step_word::SIZE, doc: "Revision 12. Step word: how the step is sized." },
    Const { name: "PASS_RECORD_STEP_WORD_A", value: pass_record::step_word::A, doc: "Revision 12. Step word: x workgroups, or the indirect buffer's handle." },
    Const { name: "PASS_RECORD_STEP_WORD_B", value: pass_record::step_word::B, doc: "Revision 12. Step word: y workgroups, or the byte offset of the indirect counts." },
    Const { name: "PASS_RECORD_STEP_WORD_C", value: pass_record::step_word::C, doc: "Revision 12. Step word: z workgroups, or 0." },
    Const { name: "PASS_RECORD_STEP_WORD_ENTRY_OFFSET", value: pass_record::step_word::ENTRY_OFFSET, doc: "Revision 12. Step word: the entry point's offset, bytes from the record's start." },
    Const { name: "PASS_RECORD_STEP_WORD_ENTRY_LENGTH", value: pass_record::step_word::ENTRY_LENGTH, doc: "Revision 12. Step word: the entry point's bytes." },
    // Revision 13 (`layouts.md` section 24): a slot of a terrain's details' instances.
    Const { name: "TERRAIN_DETAIL_SLOT_BYTES", value: terrain_detail_slot::BYTES, doc: "Revision 13. Bytes of a slot of a terrain's details' instances (`TerrainDetail.instances`): a matrix of 16 words." },
    Const { name: "TERRAIN_DETAIL_SLOT_RANDOM", value: terrain_detail_slot::RANDOM, doc: "Revision 13. The word of a slot that holds the instance's thinning random (f32)." },
    Const { name: "TERRAIN_DETAIL_SLOT_NOISE", value: terrain_detail_slot::NOISE, doc: "Revision 13. The word of a slot that holds the instance's colour noise (f32)." },
    Const { name: "TERRAIN_DETAIL_SLOT_ROW", value: terrain_detail_slot::ROW, doc: "Revision 13. The word of a slot that holds its row's index in the terrain detail table (u32)." },
    // Revision 15 (`layouts.md` section 26): the decal table, the textures' formats and kinds, and the values of the
    // new columns and records.
    Const { name: "TABLE_DECAL", value: 32, doc: "Revision 15. The decal table's id." },
    Const { name: "DECAL_BLEND_ALPHA", value: decal_blend::ALPHA as u32, doc: "Revision 15. `Decal.blend`: changes the surface before it is lit." },
    Const { name: "DECAL_BLEND_MULTIPLY", value: decal_blend::MULTIPLY as u32, doc: "Revision 15. `Decal.blend`: darkens the surface, unlit." },
    Const { name: "DECAL_BLEND_ADDITIVE", value: decal_blend::ADDITIVE as u32, doc: "Revision 15. `Decal.blend`: adds light, unlit." },
    Const { name: "TABLE_FIELD_INSTANCE", value: 33, doc: "Revision 15. The field instance table's id." },
    Const { name: "FIELD_SHAPE_NONE", value: field_shape::NONE as u32, doc: "Revision 15. `Mesh.field_shape`: nothing in the distance field." },
    Const { name: "FIELD_SHAPE_MESH", value: field_shape::MESH as u32, doc: "Revision 15. `Mesh.field_shape`: its own voxels, a `MeshField`." },
    Const { name: "FIELD_SHAPE_BOX", value: field_shape::BOX as u32, doc: "Revision 15. `Mesh.field_shape`: the unit cube." },
    Const { name: "FIELD_SHAPE_SPHERE", value: field_shape::SPHERE as u32, doc: "Revision 15. `Mesh.field_shape`: the sphere of radius 0.5." },
    Const { name: "FIELD_SHAPE_CAPSULE", value: field_shape::CAPSULE as u32, doc: "Revision 15. `Mesh.field_shape`: the capsule of radius 0.5, 2 tall." },
    Const { name: "FIELD_SHAPE_CYLINDER", value: field_shape::CYLINDER as u32, doc: "Revision 15. `Mesh.field_shape`: the cylinder of radius 0.5, 2 tall." },
    Const { name: "FIELD_SHAPE_PLANE", value: field_shape::PLANE as u32, doc: "Revision 15. `Mesh.field_shape`: the 10 m plane, a sheet in local xz." },
    Const { name: "FIELD_SHAPE_QUAD", value: field_shape::QUAD as u32, doc: "Revision 15. `Mesh.field_shape`: the 1 m quad, a sheet in local xy." },
    Const { name: "TEXTURE_FORMAT_RGBA16_FLOAT", value: texture_format::RGBA16_FLOAT, doc: "Revision 15. `texture_alloc`'s `fmt`: rgba16float, light." },
    Const { name: "TEXTURE_FORMAT_RGBA32_FLOAT", value: texture_format::RGBA32_FLOAT, doc: "Revision 15. `texture_alloc`'s `fmt`: rgba32float, an image decoded to floats." },
    Const { name: "TEXTURE_FORMAT_RGB9E5_FLOAT", value: texture_format::RGB9E5_FLOAT, doc: "Revision 15. `texture_alloc`'s `fmt`: rgb9e5ufloat, light with a shared exponent." },
    Const { name: "TEXTURE_FORMAT_RG11B10_FLOAT", value: texture_format::RG11B10_FLOAT, doc: "Revision 15. `texture_alloc`'s `fmt`: rg11b10ufloat, light without alpha." },
    Const { name: "TEXTURE_FORMAT_BC1", value: texture_format::BC1, doc: "Revision 15. `texture_alloc`'s `fmt`: bc1-rgba-unorm." },
    Const { name: "TEXTURE_FORMAT_BC1_SRGB", value: texture_format::BC1_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: bc1-rgba-unorm-srgb." },
    Const { name: "TEXTURE_FORMAT_BC3", value: texture_format::BC3, doc: "Revision 15. `texture_alloc`'s `fmt`: bc3-rgba-unorm." },
    Const { name: "TEXTURE_FORMAT_BC3_SRGB", value: texture_format::BC3_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: bc3-rgba-unorm-srgb." },
    Const { name: "TEXTURE_FORMAT_BC4", value: texture_format::BC4, doc: "Revision 15. `texture_alloc`'s `fmt`: bc4-r-unorm." },
    Const { name: "TEXTURE_FORMAT_BC5", value: texture_format::BC5, doc: "Revision 15. `texture_alloc`'s `fmt`: bc5-rg-unorm." },
    Const { name: "TEXTURE_FORMAT_BC6H", value: texture_format::BC6H, doc: "Revision 15. `texture_alloc`'s `fmt`: bc6h-rgb-ufloat." },
    Const { name: "TEXTURE_FORMAT_BC7", value: texture_format::BC7, doc: "Revision 15. `texture_alloc`'s `fmt`: bc7-rgba-unorm." },
    Const { name: "TEXTURE_FORMAT_BC7_SRGB", value: texture_format::BC7_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: bc7-rgba-unorm-srgb." },
    Const { name: "TEXTURE_FORMAT_ETC2_RGB", value: texture_format::ETC2_RGB, doc: "Revision 15. `texture_alloc`'s `fmt`: etc2-rgb8unorm." },
    Const { name: "TEXTURE_FORMAT_ETC2_RGB_SRGB", value: texture_format::ETC2_RGB_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: etc2-rgb8unorm-srgb." },
    Const { name: "TEXTURE_FORMAT_ETC2_RGBA", value: texture_format::ETC2_RGBA, doc: "Revision 15. `texture_alloc`'s `fmt`: etc2-rgba8unorm." },
    Const { name: "TEXTURE_FORMAT_ETC2_RGBA_SRGB", value: texture_format::ETC2_RGBA_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: etc2-rgba8unorm-srgb." },
    Const { name: "TEXTURE_FORMAT_EAC_R11", value: texture_format::EAC_R11, doc: "Revision 15. `texture_alloc`'s `fmt`: eac-r11unorm." },
    Const { name: "TEXTURE_FORMAT_EAC_RG11", value: texture_format::EAC_RG11, doc: "Revision 15. `texture_alloc`'s `fmt`: eac-rg11unorm." },
    Const { name: "TEXTURE_FORMAT_ASTC_4X4", value: texture_format::ASTC_4X4, doc: "Revision 15. `texture_alloc`'s `fmt`: astc-4x4-unorm." },
    Const { name: "TEXTURE_FORMAT_ASTC_4X4_SRGB", value: texture_format::ASTC_4X4_SRGB, doc: "Revision 15. `texture_alloc`'s `fmt`: astc-4x4-unorm-srgb." },
    Const { name: "TEXTURE_KIND_2D", value: texture_kind::D2, doc: "Revision 15. OR-ed into `texture_alloc`'s `fmt`: a 2D texture, or an array of `depth` layers above 1 (every texture before revision 15)." },
    Const { name: "TEXTURE_KIND_CUBE", value: texture_kind::CUBE, doc: "Revision 15. OR-ed into `fmt`: a cube, `depth` 6 (6 a cube of an array)." },
    Const { name: "TEXTURE_KIND_3D", value: texture_kind::D3, doc: "Revision 15. OR-ed into `fmt`: a 3D texture, `depth` texels deep." },
    Const { name: "TEXTURE_KIND_MASK", value: texture_kind::MASK, doc: "Revision 15. The bits of `fmt` the kind is in; the format's are the 16 below." },
    Const { name: "MANY_LIGHTS_OFF", value: many_lights::OFF as u32, doc: "Revision 15. `FrameSettings.many_lights`: no light is sampled." },
    Const { name: "MANY_LIGHTS_LOW", value: many_lights::LOW as u32, doc: "Revision 15. `FrameSettings.many_lights`: the tier's `low`." },
    Const { name: "MANY_LIGHTS_MEDIUM", value: many_lights::MEDIUM as u32, doc: "Revision 15. `FrameSettings.many_lights`: the tier's `medium`." },
    Const { name: "MANY_LIGHTS_HIGH", value: many_lights::HIGH as u32, doc: "Revision 15. `FrameSettings.many_lights`: the tier's `high`." },
    Const { name: "CLOUD_LAYERS_MOST", value: CLOUD_LAYERS_MOST, doc: "Revision 15. The cloud layers a sky draws at most." },
    Const { name: "COOKIE_PROJECTION_NONE", value: cookie_projection::NONE as u32, doc: "Revision 15. `CookieRect.projection`: no cookie." },
    Const { name: "COOKIE_PROJECTION_SPOT", value: cookie_projection::SPOT as u32, doc: "Revision 15. `CookieRect.projection`: a spot light's, through its cone." },
    Const { name: "COOKIE_PROJECTION_POINT", value: cookie_projection::POINT as u32, doc: "Revision 15. `CookieRect.projection`: a point light's, an octahedral square." },
    Const { name: "COOKIE_PROJECTION_DIRECTIONAL", value: cookie_projection::DIRECTIONAL as u32, doc: "Revision 15. `CookieRect.projection`: a directional light's, tiled." },
    Const { name: "COOKIE_PROJECTION_AREA", value: cookie_projection::AREA as u32, doc: "Revision 15. `CookieRect.projection`: a rectangle area light's." },
    Const { name: "IES_SAMPLES", value: IES_SAMPLES, doc: "Revision 15. The samples of an `IesProfile`, one a degree from the axis." },
    Const { name: "VSM_RASTER_CLIP_DISCARD", value: vsm_raster_clip::DISCARD as u32, doc: "Revision 15. `VirtualShadows.raster_clip`: the fragment shader cuts at the page's edge." },
    Const { name: "VSM_RASTER_CLIP_CLIP_DISTANCES", value: vsm_raster_clip::CLIP_DISTANCES as u32, doc: "Revision 15. `VirtualShadows.raster_clip`: the device's clip distances do." },
    Const { name: "GI_GATHER_WORLD_PROBES", value: gi_gather::WORLD_PROBES as u32, doc: "Revision 15. `GlobalIllumination.gather`: no gather a camera, the world probes alone." },
    Const { name: "GI_GATHER_SCREEN_PROBES", value: gi_gather::SCREEN_PROBES as u32, doc: "Revision 15. `GlobalIllumination.gather`: screen probes on the grid." },
    Const { name: "GI_GATHER_ADAPTIVE_PROBES", value: gi_gather::ADAPTIVE_PROBES as u32, doc: "Revision 15. `GlobalIllumination.gather`: the grid's and adaptive ones." },
    Const { name: "GI_REFLECTION_RAYS_OFF", value: gi_reflection_rays::OFF as u32, doc: "Revision 15. `GlobalIllumination.reflection_rays`: no traced reflections." },
    Const { name: "GI_REFLECTION_RAYS_QUARTER", value: gi_reflection_rays::QUARTER as u32, doc: "Revision 15. `GlobalIllumination.reflection_rays`: one ray per 2 × 2 pixels." },
    Const { name: "GI_REFLECTION_RAYS_FULL", value: gi_reflection_rays::FULL as u32, doc: "Revision 15. `GlobalIllumination.reflection_rays`: one ray a pixel." },
];

/// The whole boundary, in declaration order: what the generator writes and `ABI_VERSION` hashes. Adding a record, a
/// table or a flag set means listing it here.
pub const FAMILY: AbiDesc = AbiDesc {
    name: "render",
    id: RENDER,
    version: RENDER_VERSION,
    doc: "The render core's boundary (ADR 0827): the tables and records the TypeScript side and the core share, declared once in render-abi (native/render/crates/render-abi/src/tables.rs).",
    records: &[
        FrameSettings::DESC,
        Capacities::DESC,
        PlanSummary::DESC,
        PacketHeader::DESC,
        PacketSection::DESC,
        PassTime::DESC,
        PipelineDone::DESC,
        FrameDone::DESC,
        Counters::DESC,
        Error::DESC,
        Diagnostics::DESC,
        RingHeader::DESC,
        CoreConfig::DESC,
        Readback::DESC,
        AssetReady::DESC,
        DeviceLost::DESC,
        DeviceRestored::DESC,
        ViewRequest::DESC,
        OccluderGeometry::DESC,
        Occluder::DESC,
        QueryRay::DESC,
        RayHit::DESC,
        QueryRect::DESC,
        DownGrid::DESC,
        DrawLogEntry::DESC,
        SkyValues::DESC,
        CloudValues::DESC,
        AmbientOcclusion::DESC,
        VirtualShadows::DESC,
        GlobalIllumination::DESC,
        CookieRect::DESC,
        IesProfile::DESC,
        MeshField::DESC,
    ],
    tables: &[
        Drawable::DESC,
        Batch::DESC,
        Mesh::DESC,
        Submesh::DESC,
        Material::DESC,
        ViewInputs::DESC,
        View::DESC,
        Pass::DESC,
        CascadeView::DESC,
        PassRange::DESC,
        Caster::DESC,
        Moved::DESC,
        Instance::DESC,
        Light::DESC,
        Probe::DESC,
        FogVolume::DESC,
        OverlayVertex::DESC,
        OverlayRange::DESC,
        LodGroup::DESC,
        ViewParams::DESC,
        SkinInstance::DESC,
        MorphWeight::DESC,
        StaticBlock::DESC,
        ClusterModel::DESC,
        ClusterPage::DESC,
        CrowdArchetype::DESC,
        CrowdAgent::DESC,
        Terrain::DESC,
        TerrainPatch::DESC,
        TerrainDetail::DESC,
        Lightmap::DESC,
        Decal::DESC,
        FieldInstance::DESC,
    ],
    consts: CONSTS,
    flags: &[
        drawable_flags::DESC,
        frame_flags::DESC,
        plan_flags::DESC,
        batch_flags::DESC,
        mesh_flags::DESC,
        submesh_flags::DESC,
        material_flags::DESC,
        view_flags::DESC,
        pass_flags::DESC,
        cascade_flags::DESC,
        range_flags::DESC,
        caster_flags::DESC,
        section_flags::DESC,
        caster_key::DESC,
        packet_flags::DESC,
        fog_flags::DESC,
        environment_flags::DESC,
        light_flags::DESC,
        probe_flags::DESC,
        fog_volume_flags::DESC,
        overlay_vertex_flags::DESC,
        overlay_range_flags::DESC,
        view_request_flags::DESC,
        tier_flags::DESC,
        lod_group_flags::DESC,
        geometry_targets::DESC,
        load_mask::DESC,
        surface_flags::DESC,
        material_sampler::DESC,
        draw_log_flags::DESC,
        mesh_streams::DESC,
        skin_flags::DESC,
        static_block_flags::DESC,
        cluster_model_flags::DESC,
        cluster_page_flags::DESC,
        crowd_archetype_flags::DESC,
        crowd_agent_flags::DESC,
        terrain_flags::DESC,
        patch_stitch::DESC,
        terrain_detail_flags::DESC,
        lightmap_flags::DESC,
        decal_flags::DESC,
        sky_flags::DESC,
        cloud_layer_flags::DESC,
        field_instance_flags::DESC,
        mesh_field_flags::DESC,
    ],
};
