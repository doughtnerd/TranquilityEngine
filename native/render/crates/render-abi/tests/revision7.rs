//! Layout revision 7 (seam T10; `docs/plans/2026-12-render-core-stages-rev7.md`), through the crate's public
//! interface: every addition is after what revision 6 had (no offset, index or bit of revision 6 moved), the two new
//! tables and records, the records that grew, the new bits, constants and exports.

use myco_wire::{Heat, Scalar, TableKind, WireRecord, Writer};
use render_abi::exports::{Class, EXPORTS};
use render_abi::tables::{
    cascade_flags, lights_block, lod_group_flags, occlusion_role, pass_group, pass_kind,
    tier_flags, view_flags, LOCAL_FACE_STRIDE, LOCAL_RANGE_STRIDE,
};
use render_abi::{
    drawable_flags, frame_flags, Capacities, CascadeView, Diagnostics, Drawable, FrameSettings,
    Light, LodGroup, Occluder, OccluderGeometry, Pass, PlanSummary, Status, View, ViewParams,
    CONSTS, FAMILY,
};

fn names(d: &myco_wire::TableDesc) -> Vec<&'static str> {
    d.columns.iter().map(|c| c.name).collect()
}

fn at(d: &myco_wire::RecordDesc, name: &str) -> u32 {
    d.offset(
        d.fields
            .iter()
            .position(|f| *f == name)
            .unwrap_or_else(|| panic!("no field {name}")),
    )
}

fn value(name: &str) -> u32 {
    CONSTS
        .iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no constant {name}"))
        .value
}

#[test]
fn the_new_columns_come_after_the_last_of_revision_6() {
    let tail = |d: &myco_wire::TableDesc, n: usize| names(d)[d.columns.len() - n..].to_vec();
    // the same, with the last `after` columns (a later revision's) left out
    let tail_before = |d: &myco_wire::TableDesc, n: usize, after: usize| {
        names(d)[d.columns.len() - n - after..d.columns.len() - after].to_vec()
    };
    // revision 11 appended `block` to the drawable table (revision11_additions.rs)
    assert_eq!(
        tail_before(&Drawable::DESC, 3, 1),
        ["caster_batch", "occlusion_role", "occluder"]
    );
    // revision 10 appended `graph_target` to the pass table and `split` to the cascade view table
    // (revision10_additions.rs)
    assert_eq!(
        tail_before(&Pass::DESC, 7, 1),
        [
            "key_hash",
            "target_slot",
            "target_layer",
            "source_slot",
            "source_layer",
            "load_mask",
            "group"
        ]
    );
    assert_eq!(
        tail_before(&CascadeView::DESC, 2, 1),
        ["light_dir", "light_pos"]
    );
    assert_eq!(tail(&Light::DESC, 2), ["owner", "shadow_caster_budget"]);
    // the view table did not grow: revision 8 needed six of its eight free columns (a section's mask is 32 bits),
    // and took them after `post` (revision8_additions.rs)
    assert_eq!(View::DESC.columns[23].name, "post");
    assert!(View::DESC.columns.len() <= 32);

    let role = &Drawable::DESC.columns[Drawable::occlusion_role.index()];
    assert_eq!(
        (role.scalar, role.lanes, role.writer),
        (Scalar::U8, 1, Writer::Ts)
    );
    assert_eq!(role.group, Some("FLAGS"));
    assert_eq!(
        Drawable::DESC.columns[Drawable::occluder.index()].scalar,
        Scalar::U32
    );
    assert_eq!(
        Pass::DESC.columns[Pass::target_slot.index()].scalar,
        Scalar::U16
    );
    assert_eq!(
        Pass::DESC.columns[Pass::load_mask.index()].scalar,
        Scalar::U8
    );
    assert_eq!(Pass::DESC.columns[Pass::group.index()].heat, Heat::Hot);
    let pos = &CascadeView::DESC.columns[CascadeView::light_pos.index()];
    assert_eq!((pos.scalar, pos.lanes), (Scalar::F32, 4));
    let budget = &Light::DESC.columns[Light::shadow_caster_budget.index()];
    assert_eq!((budget.scalar, budget.group), (Scalar::U32, Some("ALL")));
}

#[test]
fn the_lod_group_table_is_a_row_table_of_one_group() {
    let d = &LodGroup::DESC;
    assert_eq!((d.id, d.kind, d.rows), (19, TableKind::Row, Scalar::U32));
    assert_eq!(d.groups, ["ALL"]);
    // revision 7's ten columns, first; layout revision 9 appended the core's answer after them
    // (`revision9_additions.rs`), so the writer rule below holds for these ten
    assert_eq!(
        names(d)[..10],
        [
            "dirty",
            "gen",
            "flags",
            "sphere",
            "size",
            "heights",
            "count",
            "force_level",
            "fade_duration",
            "owner"
        ]
    );
    let heights = &d.columns[LodGroup::heights.index()];
    assert_eq!((heights.scalar, heights.lanes), (Scalar::F32, 8));
    assert_eq!(d.columns[LodGroup::force_level.index()].scalar, Scalar::I16);
    assert!(d.columns[2..10]
        .iter()
        .all(|c| c.writer == Writer::Ts && c.group == Some("ALL")));
    assert_eq!(lod_group_flags::LIVE, 1);
    assert_eq!(value("TABLE_LOD_GROUP"), 19);
}

#[test]
fn the_view_parameters_are_a_list_of_doubles_and_ids() {
    let d = &ViewParams::DESC;
    assert_eq!((d.id, d.kind), (20, TableKind::List));
    assert_eq!(
        names(d),
        [
            "eye",
            "fov_y",
            "ortho_half_height",
            "near",
            "far",
            "sx",
            "sy",
            "layer_mask",
            "level_offset",
            "lod_parent",
            "preview_group",
            "preview_level",
            "target_width",
            "target_height",
            "owner",
            // revision 15's
            "sharpening"
        ]
    );
    let eye = &d.columns[ViewParams::eye.index()];
    assert_eq!((eye.scalar, eye.lanes), (Scalar::F64, 3));
    for column in [
        ViewParams::fov_y,
        ViewParams::ortho_half_height,
        ViewParams::near,
        ViewParams::far,
        ViewParams::sx,
        ViewParams::sy,
    ] {
        assert_eq!(d.columns[column.index()].scalar, Scalar::F64);
    }
    assert_eq!(
        d.columns[ViewParams::preview_level.index()].scalar,
        Scalar::I16
    );
    assert!(d.columns.iter().all(|c| c.writer == Writer::Ts));
    assert_eq!(value("TABLE_VIEW_PARAMS"), 20);
}

#[test]
fn frame_settings_keep_their_stride_and_take_reserved_words() {
    let d = &FrameSettings::DESC;
    assert_eq!(FrameSettings::STRIDE, 520);
    // revision 6's last field where it was
    assert_eq!(at(d, "environment"), 208);
    for (name, offset) in [
        ("lod_bias", 224),
        ("shadow_distance", 232),
        ("overlay_vertex_count", 240),
        ("overlay_range_count", 244),
        ("occluder_budget", 248),
        ("lod_first_level", 252),
        // (`tier_flags` was here, a u8, until revision 15 widened it at 258)
        ("many_lights", 253),
        ("occlusion_buffer", 254),
        ("occlusion_views", 255),
        ("particle_quality", 256),
        ("reserved_bytes", 257),
        ("tier_flags", 258),
        ("fog_light", 260),
        // revision 8 took the next word (revision8_additions.rs)
        ("palette_bytes", 276),
        // and revision 10 four more (revision10_additions.rs)
        ("shadow_map_log2", 280),
        // and revision 11 eight more (revision11_additions.rs)
        ("morph_weight_count", 296),
        // and revision 12 two more (revision12_additions.rs)
        ("texture_anisotropy", 328),
        // and revision 14 two more (revision14_additions.rs)
        ("fade_time", 336),
        // and revision 15 four more (revision15_additions.rs)
        ("environment_image", 344),
        ("reserved", 360),
    ] {
        assert_eq!(at(d, name), offset, "{name}");
    }
    let reserved = d.fields.iter().position(|f| *f == "reserved").unwrap();
    assert_eq!(360 + d.lanes(reserved) * 4, 4 + 512);
    let settings = FrameSettings {
        lod_bias: 1.25,
        shadow_distance: 1.0e5,
        overlay_vertex_count: 7,
        tier_flags: tier_flags::LOD_CROSSFADE | tier_flags::MANY_LIGHTS,
        fog_light: [0.5, 0.25, 1.0, 0.75],
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
    assert_eq!(&bytes[224..232], &1.25f64.to_le_bytes());
}

#[test]
fn the_records_grow_after_their_last_field() {
    let c = &Capacities::DESC;
    assert_eq!(at(c, "overlay_ranges"), 84);
    assert_eq!((at(c, "lod_groups"), at(c, "palette_joints")), (88, 92));
    // revision 11 appended eleven capacities after them (revision11_additions.rs), revision 15 two
    assert_eq!(at(c, "skin_instances"), 96);
    assert_eq!(Capacities::STRIDE, 96 + 44 + 8);

    let d = &Diagnostics::DESC;
    assert_eq!(at(d, "packets_merged"), 112);
    assert_eq!(at(d, "seams_last_frame"), 116);
    assert_eq!(at(d, "group_passes_left_last_frame"), 120);
    // the two reserved words revision 7 left, which revision 8 took (revision8_additions.rs)
    assert_eq!(at(d, "pipeline_fallback_draws"), 124);
    assert_eq!(at(d, "rows_live_high"), 132);
    assert_eq!(at(d, "shaders_made"), 196);
    // revision 11 appended its counters after it (revision11_additions.rs)
    assert_eq!(at(d, "gpu_culled_instances"), 200);
    // and revision 12 four words after those (revision12_additions.rs), revision 14 one (revision14_additions.rs) and
    // revision 15 eighteen (revision15_additions.rs)
    assert_eq!(Diagnostics::STRIDE, 200 + 48 + 16 + 4 + 72);

    let p = &PlanSummary::DESC;
    assert_eq!(at(p, "pass_us"), 68);
    assert_eq!(at(p, "stage_us_more"), 72);
    // revision 10 appended `cascade_count` (revision10_additions.rs)
    assert_eq!(at(p, "cascade_count"), 96);
    assert_eq!(PlanSummary::STRIDE, 100);
}

#[test]
fn the_occluder_records_follow_the_last_record() {
    // revision 6's last record, then these two; revision 8's come after them (revision8_additions.rs)
    let n = FAMILY
        .records
        .iter()
        .position(|r| r.name == "ViewRequest")
        .unwrap()
        + 3;
    assert_eq!(FAMILY.records[n - 2].name, "OccluderGeometry");
    assert_eq!(FAMILY.records[n - 1].name, "Occluder");
    assert_eq!(OccluderGeometry::OPCODE & 0xff, 19);
    assert_eq!(Occluder::OPCODE & 0xff, 20);
    let g = &OccluderGeometry::DESC;
    assert_eq!(at(g, "diagonal"), 32, "six u32 from 4, then the f64 on 8");
    assert_eq!(OccluderGeometry::STRIDE, 40);
    assert_eq!(at(&Occluder::DESC, "local"), 12);
    assert_eq!(Occluder::STRIDE, 40);
}

#[test]
fn the_new_bits_take_free_bits() {
    assert_eq!(
        (
            frame_flags::LOD_SELECT,
            frame_flags::OCCLUSION,
            frame_flags::LIGHTS,
            frame_flags::LOCAL_CASTERS
        ),
        (1 << 6, 1 << 7, 1 << 8, 1 << 9)
    );
    assert_eq!(frame_flags::OVERLAY, 1 << 5);
    assert_eq!(drawable_flags::BOUNDS_PENDING, 1 << 15);
    assert_eq!(
        (
            view_flags::ORTHOGRAPHIC,
            view_flags::TRANSIENT,
            view_flags::OCCLUDE,
            view_flags::SCENE_POST
        ),
        (1 << 6, 1 << 7, 1 << 8, 1 << 9)
    );
    assert_eq!(
        (
            cascade_flags::FLIP_Y,
            cascade_flags::LOCAL_SPOT,
            cascade_flags::LOCAL_POINT
        ),
        (1 << 3, 1 << 4, 1 << 5)
    );
    use render_abi::tables::light_flags;
    assert_eq!(
        (
            light_flags::BAKED,
            light_flags::SHADOW_SPLIT,
            light_flags::SHADOW_CLUSTERS,
            light_flags::SHADOW_LEFT
        ),
        (1 << 5, 1 << 6, 1 << 7, 1 << 8)
    );
    let flags: Vec<&str> = FAMILY.flags.iter().map(|f| f.name).collect();
    // revision 8's sets come after these two (revision8_additions.rs)
    assert_eq!(flags[23..25], ["tier_flags", "lod_group_flags"]);
}

#[test]
fn the_constants_are_the_rust_values() {
    assert_eq!(Status::Partial.code(), 9);
    assert_eq!(value("STATUS_PARTIAL"), 9);
    assert_eq!(value("GROUP_DEPTH"), u32::from(pass_group::DEPTH));
    assert_eq!(value("GROUP_DEPTH"), 1);
    for (name, kind) in [
        ("PASS_KIND_LOCAL_SPOT", pass_kind::LOCAL_SPOT),
        ("PASS_KIND_LOCAL_POINT_FACE", pass_kind::LOCAL_POINT_FACE),
        ("PASS_KIND_CACHE_RESTORE", pass_kind::CACHE_RESTORE),
        ("PASS_KIND_CACHE_SAVE", pass_kind::CACHE_SAVE),
    ] {
        assert_eq!(value(name), u32::from(kind), "{name}");
    }
    assert_eq!((pass_kind::LOCAL_SPOT, pass_kind::CACHE_SAVE), (3, 6));
    assert_eq!(
        value("OCCLUSION_ROLE_NONE"),
        u32::from(occlusion_role::NONE)
    );
    assert_eq!(
        value("LIGHTS_BLOCK_PROBE_WEIGHT"),
        lights_block::PROBE_WEIGHT
    );
    assert_eq!((LOCAL_FACE_STRIDE, LOCAL_RANGE_STRIDE), (24, 12));
    assert_eq!(value("BATCH_RUNS_MOST"), 64);
}

#[test]
fn the_new_exports_are_declared_last_with_their_class() {
    // Last when revision 7 declared them; the core frame's (seam T11, `core_frame_exports.rs`) follow them now.
    let first = EXPORTS
        .iter()
        .position(|e| e.name == "execute_group")
        .expect("revision 7's group call is declared");
    let tail: Vec<(&str, Class)> = EXPORTS[first..first + 10]
        .iter()
        .map(|e| (e.name, e.class))
        .collect();
    assert_eq!(
        tail,
        [
            ("execute_group", Class::A2),
            ("seam_masks_ptr", Class::A0),
            ("occlusion_geometry", Class::A1),
            ("occlusion_occluder", Class::A1),
            ("occlusion_block", Class::A0),
            ("lights_block", Class::A0),
            ("local_casters", Class::A0),
            ("batch_writes", Class::A0),
            ("batch_written", Class::A0),
            ("skin_palette_ptr", Class::A0),
        ]
    );
}
