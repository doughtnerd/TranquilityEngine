//! The render family's tables and records (api-and-models.md sections 3.3 and 4.1; the proof's are `proof-layouts.md`
//! section 2, as amended by ruling R34): every table has an id and is declared with `wire_columns!`; every record has an
//! opcode kind and is declared with `wire_record!`; the flag bits are `wire_flags!` modules. [`FAMILY`] lists them all,
//! in declaration order, for the generator and for [`crate::ABI_VERSION`].
//!
//! **Worked examples (task P2): [`Drawable`], [`Capacities`], [`FrameSettings`] and [`PlanSummary`].** Every other
//! table and record is a stub, tagged `P2-L1`: its place (id, opcode, name) is fixed and in [`FAMILY`], and it has no
//! columns or fields yet. Task P2-L1 transcribes each from the section its stub names, column by column, in the
//! examples' style (a doc line, the heat, the writer, the loops that read it, the dirty group, the alignment).
//! Adding a column or field changes `ABI_VERSION`, which is the point.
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
        /// Has a crossfade (its `params` fade is used).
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
        /// A reserve of this frame's `frame_begin` was refused; the lists hold what fitted.
        MEMORY_REFUSED = 0;
        /// This plan treated every live row as written, as `frame_flags::FULL_RESYNC` asked.
        FULL_RESYNC_DONE = 1;
    }
}

// P2-L1: the flag bits of the other tables, each a `wire_flags!` module listed in `FAMILY.flags` below:
//   `batch_flags` (proof-layouts.md 2.2), `mesh_flags` (2.3), `submesh_flags` (2.3), `material_flags` (2.4),
//   `view_flags` and `view_kind` (2.5), `pass_flags` and `pass_kind` (2.6), `cascade_flags` (2.7),
//   `range_flags` (3.2), `caster_flags` (3.3).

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
        cold  skin_palette: u32       @ Ts,   loop(skin);
        /// The skin instance the core keeps the palette's data for. Unused in the proof.
        cold  skin_mesh_instance: u32 @ Ts,   loop(skin);
        /// The ECS entity id; returned by picking.
        cold  owner:        u32       @ Ts,   loop(pick, query);
    }
    dirty_groups { TRANSFORM, MESH, MATERIAL, FLAGS, PARAMS }
}

// P2-L1: the tables below are stubs, each with the id, name and place fixed and its columns to come. Transcribe the
// columns in the order the section lists them (declaration order is memory order), hot ones first, in `Drawable`'s
// style. R34 names the writer of each table; a column that has a row count is a column, not a record.

wire_columns! {
    /// P2-L1: the batch table (id 2): one row for each distinct draw today's `MeshBatches` makes. proof-layouts.md 2.2.
    pub table Batch: family(RENDER, RENDER_VERSION), id(2), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the mesh table (id 3), 96 B a row. proof-layouts.md 2.3.
    pub table Mesh: family(RENDER, RENDER_VERSION), id(3), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the submesh table (id 4), 12 B a row. proof-layouts.md 2.3.
    pub table Submesh: family(RENDER, RENDER_VERSION), id(4), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the material table (id 5), the proof's subset. proof-layouts.md 2.4.
    pub table Material: family(RENDER, RENDER_VERSION), id(5), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the view inputs (id 6): one row a visibility slot, capacity `vis_slots` times views. proof-layouts.md 2.5
    /// ("View inputs"): `levels`, `hidden`, `fade_levels`, `caster_levels`, `fade`.
    pub table ViewInputs: family(RENDER, RENDER_VERSION), id(6), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the view table (id 7), written by TypeScript (R34: a table, not a record). proof-layouts.md 2.5 (`ViewRow`).
    pub table View: family(RENDER, RENDER_VERSION), id(7), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the pass table (id 8), written by TypeScript each frame. proof-layouts.md 2.6 (`PassRow`).
    pub table Pass: family(RENDER, RENDER_VERSION), id(8), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the cascade view table (id 9), written by TypeScript. proof-layouts.md 2.7 (`CascadeView`).
    pub table CascadeView: family(RENDER, RENDER_VERSION), id(9), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the pass range table (id 10), written by the core: sorted by pass, then batch row. proof-layouts.md 3.2
    /// (`PassRange`).
    pub table PassRange: family(RENDER, RENDER_VERSION), id(10), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the caster table (id 11), written by the core, one row a casting instance and submesh. proof-layouts.md 3.3
    /// (`CasterRow`).
    pub table Caster: family(RENDER, RENDER_VERSION), id(11), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the moved list (id 12): one `u32` column, the caster rows whose `moved` flag is set. proof-layouts.md 3.3.
    pub table Moved: family(RENDER, RENDER_VERSION), id(12), rows(u32), align(16) {
    }
}

wire_columns! {
    /// P2-L1: the instance streams (id 13), written by the core; columns `inst_world`, `inst_prev`, `inst_fade`,
    /// `inst_st`, `inst_row` (R34), with capacities `ranges`, `casters`, `casters`, `instances` as the plan says.
    /// proof-layouts.md 3.2 ("Instance streams").
    pub table Instance: family(RENDER, RENDER_VERSION), id(13), rows(u32), align(16) {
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
        /// Visibility slots a view's inputs hold.
        vis_slots: u32,
        /// Instance stream entries.
        instances: u32,
        /// Pass range rows.
        ranges: u32,
        /// Caster rows.
        casters: u32,
        /// The frame arena's bytes.
        arena_bytes: u32,
        /// The written-rows log's rows.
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
    }
}

// P2-L1: the records below are stubs, each with its kind fixed. Transcribe the fields from the section named.

wire_record! {
    /// P2-L1: `PacketHeader` (kind 4), the worker packet's header. proof-layouts.md 5.
    pub struct PacketHeader: family(RENDER, RENDER_VERSION), kind(4) {
    }
}

wire_record! {
    /// P2-L1: `PacketSection` (kind 5), one table's written rows in a packet. proof-layouts.md 5.
    pub struct PacketSection: family(RENDER, RENDER_VERSION), kind(5) {
    }
}

wire_record! {
    /// P2-L1: `PassTime` (kind 6), a ring record. proof-layouts.md 4.
    pub struct PassTime: family(RENDER, RENDER_VERSION), kind(6) {
    }
}

wire_record! {
    /// P2-L1: `PipelineDone` (kind 7), a ring record. proof-layouts.md 4.
    pub struct PipelineDone: family(RENDER, RENDER_VERSION), kind(7) {
    }
}

wire_record! {
    /// P2-L1: `FrameDone` (kind 8), a ring record. proof-layouts.md 4.
    pub struct FrameDone: family(RENDER, RENDER_VERSION), kind(8) {
    }
}

wire_record! {
    /// P2-L1: `Counters` (kind 9), a ring record. proof-layouts.md 4.
    pub struct Counters: family(RENDER, RENDER_VERSION), kind(9) {
    }
}

wire_record! {
    /// P2-L1: `Error` (kind 10), a ring record. proof-layouts.md 4.
    pub struct Error: family(RENDER, RENDER_VERSION), kind(10) {
    }
}

wire_record! {
    /// P2-L1: `Diagnostics` (kind 11), the counters the host reads. proof-layouts.md 4.
    pub struct Diagnostics: family(RENDER, RENDER_VERSION), kind(11) {
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Constants

/// The constants the generated TypeScript carries: the export statuses and the table ids.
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
    // P2-L1: the constants of the other layouts (pass kinds, view kinds, packet magic, sentinels) go here.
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
    flags: &[drawable_flags::DESC, frame_flags::DESC, plan_flags::DESC],
};
