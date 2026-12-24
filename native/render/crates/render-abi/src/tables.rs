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
        /// The GPU-culled passes may test it: its material is not blended. A pass without `SEEN_ONLY` lists its
        /// instances the view does not see, too (revision 2).
        GPU_CULLED = 7;
        /// The batch draws a model's impostor card (revision 2): a `clusters` view pass lists it for a clustered
        /// drawable, whose clusters draw only its mesh levels.
        IMPOSTOR = 8;
        /// The host's own shadow pass draws this batch's casters into the cascades (R58: the cascade feed's mark for a
        /// batch Babylon keeps): a cascade pass (kind 2) lists none of its instances; the casters pass still does.
        HOST_CASTS = 9;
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
    }
}

wire_flags! {
    /// Bits of `Pass.flags` (`proof-layouts.md` section 2.6).
    pub mod pass_flags: u16 {
        /// A cascade pass: the cluster-mesh variant, which leaves out the casters flagged `clustered`. A view pass
        /// (revision 2): the view draws clusters, so a `CLUSTERED` drawable is listed only at an impostor level.
        CLUSTERS = 0;
        /// Leaves out instances kept but not seen (`hidden` not 0). Clear for a view the GPU culls: it lists the
        /// unseen instances of `GPU_CULLED` batches too.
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

/// Values of `Mesh.vertex_layout` (`proof-layouts.md` section 2.3; revision 3 added the two with a normal).
/// `MESH_VERTEX_LAYOUT_*` in `CONSTS`. A vertex is 32-bit floats, interleaved, in the order named: the position
/// (3), the normal (3), one UV set (2).
pub mod mesh_vertex_layout {
    /// Position: 12 bytes a vertex.
    pub const POSITION: u16 = 0;
    /// Position and one UV set: 20 bytes.
    pub const POSITION_UV: u16 = 1;
    /// Position and normal: 24 bytes.
    pub const POSITION_NORMAL: u16 = 2;
    /// Position, normal and one UV set: 32 bytes.
    pub const POSITION_NORMAL_UV: u16 = 3;

    /// Bytes a vertex of `layout` takes, or `None` for a value that is no layout.
    pub const fn stride(layout: u16) -> Option<u32> {
        match layout {
            POSITION => Some(12),
            POSITION_UV => Some(20),
            POSITION_NORMAL => Some(24),
            POSITION_NORMAL_UV => Some(32),
            _ => None,
        }
    }

    /// Whether a vertex of `layout` has a normal, after its position.
    pub const fn has_normal(layout: u16) -> bool {
        matches!(layout, POSITION_NORMAL | POSITION_NORMAL_UV)
    }

    /// Whether a vertex of `layout` has a UV set, last.
    pub const fn has_uv(layout: u16) -> bool {
        matches!(layout, POSITION_UV | POSITION_NORMAL_UV)
    }
}

/// The seams `execute_seam` takes (revision 3; ruling R49). `SEAM_*` in `CONSTS`.
pub mod seam {
    /// Before the host's own shadow pass: the cascade passes whose `which` is all or still, each layer cleared first.
    pub const CASCADES_BEFORE: u32 = 0;
    /// After the host's own shadow pass: the cascade passes whose `which` is moving, over what the layers hold.
    pub const CASCADES_AFTER: u32 = 1;
}

/// The first import slot of the alpha textures (revision 3): a material row's `alpha_texture` `t` (1 and up) is the
/// texture imported into slot `IMPORT_SLOT_ALPHA_FIRST + t - 1`. `IMPORT_SLOT_ALPHA_FIRST` in `CONSTS`.
pub const IMPORT_SLOT_ALPHA_FIRST: u32 = 64;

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
        /// `TextureId` of the texture whose alpha is tested; 0: none. Until the core has a texture store (revision
        /// 2), the adapter's own number for the texture, which the task that imports textures maps to its handle.
        cold  alpha_texture: u32      @ Ts, group(ALL);
        /// Scale xy, offset xy of the alpha texture.
        cold  alpha_uv:      [f32; 4] @ Ts, group(ALL);
        /// Bumped by TypeScript on any change.
        cold  version:       u32      @ Ts, group(ALL);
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
        /// Jitter, x and y.
        hot   jitter:         [f32; 2] @ Ts, loop(views);
        /// The view's projection times view, depth 0 to 1.
        hot   view_projection: [f32; 16] @ Ts, loop(cull);
        /// Six planes of four floats: near, far, left, right, bottom, top; a point is inside where the value is at least 0.
        hot   planes:         [f32; 24] @ Ts, loop(cull);
        /// Draw calls per queue. Written by the core.
        hot   draws_per_queue: [u32; 8] @ Core, loop(views);
        // P2-L1 question: the spec gives no writer for `lod_counts` (unused in the proof); it is set to Core, which
        // writes the counts of the core's LOD pass.
        /// Draws per LOD level. Unused in the proof.
        hot   lod_counts:     [u32; 4] @ Core, loop(views);
    }
}

wire_columns! {
    /// The pass table (id 8), written by TypeScript each frame: what lists to build (`proof-layouts.md` 2.6).
    pub table Pass: family(RENDER, RENDER_VERSION), id(8), rows(u32), align(16) {
        /// 0 view, 1 casters, 2 cascade (`pass_kind` constants).
        hot   kind:          u8  @ Ts, loop(lists);
        /// Cascade only, one of `pass_which`: 0 all, 1 still, 2 moving.
        hot   which:         u8  @ Ts, loop(lists);
        /// Bit set of `pass_flags`: clusters, seenOnly.
        hot   flags:         u16 @ Ts, loop(lists);
        /// Kinds 0 and 1: the view's row. Kind 2: the cascade view's row.
        hot   view:          u16 @ Ts, loop(lists);
        /// The layers the pass draws, low 16.
        hot   layer_mask_lo: u16 @ Ts, loop(lists);
        /// The layers the pass draws, high 16.
        hot   layer_mask_hi: u16 @ Ts, loop(lists);
        /// The adapter's pass key, hashed, so the adapter matches ranges to its own passes.
        cold  key_hash:      u32 @ Ts;
    }
}

wire_columns! {
    /// The cascade view table (id 9), written by TypeScript from Babylon's generator and the cascade cache (`CascadeView`,
    /// `proof-layouts.md` 2.7).
    pub table CascadeView: family(RENDER, RENDER_VERSION), id(9), rows(u32), align(16) {
        /// The list index today's cascade keys use.
        cold  light:         u32      @ Ts;
        /// The texture array layer.
        cold  layer:         u8       @ Ts;
        /// Planes in use, at most 16. Read with `planes`, for every cascade.
        hot   plane_count:   u8       @ Ts, loop(cascades);
        /// Bit set of `cascade_flags`: cached, reverseZ.
        cold  flags:         u16      @ Ts;
        /// Map size.
        cold  map_size:      u16      @ Ts;
        /// The imported texture's slot (architecture §3.2).
        cold  texture_slot:  u16      @ Ts;
        /// The cascade's transform matrix.
        hot   view_projection: [f32; 16] @ Ts, loop(cascades);
        /// 16 planes of four floats, pointing inwards.
        hot   planes:        [f32; 64] @ Ts, loop(cascades);
        /// x, y, z, threshold: the small-caster rule.
        hot   caster_size:   [f32; 4]  @ Ts, loop(cascades);
        /// Depth bias.
        cold  depth_bias:    f32      @ Ts;
        /// Normal bias.
        cold  normal_bias:   f32      @ Ts;
        /// Minimum depth.
        cold  min_z:         f32      @ Ts;
        /// Maximum depth.
        cold  max_z:         f32      @ Ts;
        /// Revision 3. The direction the light travels, normalised (x, y, z; the fourth is unused): the normal bias
        /// moves a vertex against its normal by `normal_bias` times the sine of the angle between the normal and the
        /// way to the light.
        cold  light_dir:     [f32; 4] @ Ts;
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
        /// Seconds.
        time: f64,
        /// The writer has already subtracted it; the core keeps it for queries.
        render_origin: [f64; 3],
        /// How many frames a moved caster stays "moving" (today `ThinDrawable.settle`).
        settle_frames: u16,
        /// Reserved: the rest of the 512 payload bytes.
        reserved: [u32; 114],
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
        /// Reserved.
        reserved: [u32; 2],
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
        /// Bits of `frame_flags`: `FULL_RESYNC`.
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
        /// Live rows of each table, indexed by the table's id (entry 0 is no table's; ids 14 and 15 are free).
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
        /// Reserved, to 128 B.
        reserved: [u32; 6],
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
        name: "IMPORT_SLOT_ALPHA_FIRST",
        value: IMPORT_SLOT_ALPHA_FIRST,
        doc: "Revision 3. The texture a material row's `alpha_texture` names (1 and up) is the one imported into slot `IMPORT_SLOT_ALPHA_FIRST + alpha_texture - 1` (`seam_texture_import`). The slots below are for the maps the core draws into (`CascadeView.texture_slot`).",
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
    ],
};
