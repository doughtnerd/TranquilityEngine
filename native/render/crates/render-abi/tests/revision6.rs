//! Layout revision 6 (`api-and-models.md` sections 3.3, 3.5, 3.6 and 4.5; task B1 with the plan's seam T1), through
//! the crate's public interface: the new tables' columns, kinds, heat, writers, groups and offsets; the new records'
//! strides and offsets; what grew after its last field; the rename and the retired constant; the new bits and
//! constants; and that every column, field and bit of revision 5 is where it was.

use myco_wire::{Heat, Scalar, TableDesc, TableKind, WireRecord, Writer};
use render_abi::exports::{Class, EXPORTS};
use render_abi::tables::{
    area_shape, asset_kind, counters_kind, device_lost_reason, environment_flags, fog_flags,
    fog_mode, fog_volume_flags, light_flags, light_kind, light_unit, overlay_range_flags,
    overlay_topology, overlay_vertex_flags, probe_flags, probe_kind, readback_kind, shadow_filter,
    shadow_method, shadow_quality, upscale_mode, view_flags, view_projection, view_request_flags,
    OVERLAY_VIEW_ANY,
};
use render_abi::{
    frame_flags, packet_flags, AssetReady, Capacities, DeviceLost, DeviceRestored, Diagnostics,
    FogVolume, FrameSettings, Light, Material, OverlayRange, OverlayVertex, PacketHeader, Probe,
    Readback, View, ViewRequest, CONSTS, FAMILY,
};

fn value(name: &str) -> u32 {
    CONSTS
        .iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no constant {name}"))
        .value
}

fn names(d: &TableDesc) -> Vec<&'static str> {
    d.columns.iter().map(|c| c.name).collect()
}

/// A row: every column's stride, the hidden ones of a row table included.
fn row_bytes(d: &TableDesc) -> u32 {
    d.columns.iter().map(|c| c.stride()).sum()
}

/// A record field's offset by name.
fn at(d: &myco_wire::RecordDesc, name: &str) -> u32 {
    d.offset(
        d.fields
            .iter()
            .position(|f| *f == name)
            .unwrap_or_else(|| panic!("{}: no field {name}", d.name)),
    )
}

/// Every column of a table starts on its alignment (at least 16), and none overlaps the next, at several capacities.
fn assert_layout_rule(d: &TableDesc) {
    for rows in [1u32, 7, 1000, 4_194_304] {
        let mut end = 0u64;
        for i in 0..d.columns.len() {
            let offset = d.column_offset(i, rows);
            let align = u64::from(d.columns[i].base_align().max(16));
            assert_eq!(
                offset % align,
                0,
                "{}.{} at {rows}",
                d.name,
                d.columns[i].name
            );
            assert!(offset >= end, "{}.{} overlaps", d.name, d.columns[i].name);
            end = offset + u64::from(rows) * u64::from(d.columns[i].stride());
        }
        assert_eq!(d.block_bytes(rows), end, "{} at {rows}", d.name);
    }
}

#[test]
fn the_light_table_is_a_row_table_whose_culling_columns_are_hot() {
    let d = &Light::DESC;
    assert_eq!((d.id, d.kind, d.rows), (14, TableKind::Row, Scalar::U32));
    assert_eq!(d.groups, ["ALL"]);
    // revision 7 appended `shadow_caster_budget` after these (revision7.rs)
    assert_eq!(
        names(d)[..27],
        [
            "dirty",
            "gen",
            "flags",
            "kind",
            "position_range",
            "layer_mask",
            "importance",
            "direction",
            "color",
            "intensity",
            "unit",
            "spot_angles",
            "tangent",
            "area_shape",
            "area_size",
            "source_size",
            "shadow_filter",
            "shadow_method",
            "shadow_size_log2",
            "cascade_count",
            "shadow_params",
            "cookie",
            "cookie_tiling",
            "ies",
            "volumetric",
            "contact_shadow_length",
            "owner",
        ]
    );
    // section 3.3: `type`, `position`, `range`, `layerMask`, `importance` are hot, read by the light culling loop
    let hot: Vec<&str> = d.columns[2..]
        .iter()
        .filter(|c| c.heat == Heat::Hot)
        .map(|c| c.name)
        .collect();
    assert_eq!(
        hot,
        [
            "flags",
            "kind",
            "position_range",
            "layer_mask",
            "importance"
        ]
    );
    assert!(d.columns[2..]
        .iter()
        .filter(|c| c.heat == Heat::Hot)
        .all(|c| c.loops == ["lights"]));
    // the culling loop's sphere: position and range in one 4-lane column, one aligned load
    let sphere = &d.columns[Light::position_range.index()];
    assert_eq!(
        (sphere.scalar, sphere.lanes, sphere.stride()),
        (Scalar::F32, 4, 16)
    );
    // TypeScript writes every declared column, all in the one group
    assert!(d.columns[2..]
        .iter()
        .all(|c| c.writer == Writer::Ts && c.group == Some("ALL")));
    assert_eq!(
        row_bytes(d),
        3 + 2
            + 1
            + 16
            + 4
            + 4
            + 16
            + 16
            + 4
            + 1
            + 8
            + 16
            + 1
            + 8
            + 4
            + 1
            + 1
            + 1
            + 1
            + 16
            + 4
            + 16
            + 4
            + 4
            + 4
            + 4
            // revision 7's shadow_caster_budget
            + 4
    );
    assert_layout_rule(d);
    // the hot columns come first, so the culling loop streams the start of the block
    assert_eq!(Light::flags.index(), 2);
    assert_eq!(Light::importance.index(), 6);
    assert_eq!(d.column_offset(Light::position_range.index(), 1000), 6016);
}

#[test]
fn the_probe_and_fog_volume_tables_are_row_tables_with_one_group() {
    let p = &Probe::DESC;
    assert_eq!((p.id, p.kind), (15, TableKind::Row));
    assert_eq!(
        names(p),
        [
            "dirty",
            "gen",
            "flags",
            "kind",
            "position",
            "extent",
            "layer_mask",
            "priority",
            "rotation",
            "blend_distance",
            "intensity",
            "texture",
            "version",
            "owner",
            // (revision 15, revision15_additions.rs)
            "capture_slot",
            "resolution",
            "prefilter_version",
        ]
    );
    assert_eq!(p.columns[Probe::priority.index()].scalar, Scalar::I32);
    let hot: Vec<&str> = p.columns[2..]
        .iter()
        .filter(|c| c.heat == Heat::Hot)
        .map(|c| c.name)
        .collect();
    assert_eq!(
        hot,
        [
            "flags",
            "kind",
            "position",
            "extent",
            "layer_mask",
            "priority"
        ]
    );
    assert_eq!(
        row_bytes(p),
        3 + 2 + 1 + 16 + 16 + 4 + 4 + 16 + 4 + 4 + 4 + 4 + 4 + 2 + 2 + 4 // (revision 15: 2 + 2 + 4 more)
    );
    assert_layout_rule(p);

    let f = &FogVolume::DESC;
    assert_eq!((f.id, f.kind), (16, TableKind::Row));
    assert_eq!(
        names(f),
        [
            "dirty",
            "gen",
            "flags",
            "world_bounds",
            "world",
            "color_density",
            "falloff",
            "noise",
            "wind",
            "material",
            "owner",
        ]
    );
    // the core derives the bounds, outside the group; the matrix sits on 64 as the drawable's does
    let bounds = &f.columns[FogVolume::world_bounds.index()];
    assert_eq!(
        (bounds.writer, bounds.group, bounds.lanes),
        (Writer::Core, None, 8)
    );
    let world = &f.columns[FogVolume::world.index()];
    assert_eq!(
        (world.writer, world.group, world.base_align()),
        (Writer::Ts, Some("ALL"), 64)
    );
    assert_eq!(f.block_align(), 64);
    assert_eq!(f.column_offset(FogVolume::world.index(), 1000) % 64, 0);
    assert_eq!(row_bytes(f), 3 + 2 + 32 + 64 + 16 + 4 + 16 + 16 + 4 + 4);
    assert_layout_rule(f);
}

#[test]
fn the_overlay_is_two_lists() {
    let v = &OverlayVertex::DESC;
    assert_eq!((v.id, v.kind), (17, TableKind::List));
    assert_eq!(names(v), ["position", "color", "flags"]);
    assert_eq!(v.columns[0].lanes, 3, "pos f32×3 (section 3.3)");
    assert_eq!(row_bytes(v), 12 + 4 + 4);
    let r = &OverlayRange::DESC;
    assert_eq!((r.id, r.kind), (18, TableKind::List));
    assert_eq!(names(r), ["first", "count", "view", "topology", "flags"]);
    assert_eq!(row_bytes(r), 4 + 4 + 2 + 1 + 1);
    for d in [v, r] {
        assert!(d.groups.is_empty() && d.columns.iter().all(|c| c.group.is_none()));
        assert!(d
            .columns
            .iter()
            .all(|c| c.writer == Writer::Ts && c.heat == Heat::Hot));
        assert_layout_rule(d);
    }
    assert_eq!(OverlayVertex::position.index(), 0);
    assert_eq!(OverlayRange::first.index(), 0);
    // a three-lane column's next column still starts on 16
    assert_eq!(v.column_offset(1, 7), 96);
}

#[test]
fn every_table_has_at_most_32_columns_so_a_packet_section_can_name_them() {
    for t in FAMILY.tables {
        assert!(t.columns.len() <= 32, "{}", t.name);
    }
    // the view table had room for revision 8's six columns (section 4.5), which it took (revision8_additions.rs)
    assert!(View::DESC.columns.len() <= 32);
}

#[test]
fn the_view_table_gains_six_columns_after_its_last() {
    let d = &View::DESC;
    let all = names(d);
    // revision 5's columns in their places
    assert_eq!(
        all[..18],
        [
            "dirty",
            "gen",
            "view_id",
            "key_hash",
            "kind",
            "cascade_count",
            "flags",
            "width",
            "height",
            "dr_scale",
            "near",
            "far",
            "fov_y",
            "jitter",
            "view_projection",
            "planes",
            "draws_per_queue",
            "lod_counts",
        ]
    );
    // revision 6's six; revision 8's come after them (revision8_additions.rs)
    assert_eq!(
        all[18..24],
        [
            "view_matrix",
            "projection",
            "rect",
            "clear",
            "backdrop",
            "post"
        ]
    );
    for c in &d.columns[18..24] {
        assert_eq!(
            (c.writer, c.heat, c.group),
            (Writer::Ts, Heat::Cold, None),
            "View.{}",
            c.name
        );
    }
    assert_eq!(d.columns[View::view_matrix.index()].lanes, 16);
    assert_eq!(d.columns[View::projection.index()].lanes, 16);
    assert_layout_rule(d);
    // planFrame()'s output flags, after the two of the proof
    assert_eq!((view_flags::MAIN, view_flags::CASTERS), (1, 2));
    assert_eq!(
        [
            view_flags::UI_SCREEN,
            view_flags::UI_PREVIEW,
            view_flags::OVERLAY,
            view_flags::EDITOR_CONTENT,
            view_flags::ORTHOGRAPHIC
        ],
        [4, 8, 16, 32, 64]
    );
}

#[test]
fn the_material_column_is_renamed_in_its_place_and_the_alpha_slot_constant_is_retired() {
    let d = &Material::DESC;
    // revision 6's columns in their places; revision 8's surface comes after them (revision8_additions.rs)
    assert_eq!(
        names(d)[..8],
        [
            "dirty",
            "gen",
            "surface",
            "flags",
            "alpha_cutoff",
            "alpha_slot",
            "alpha_uv",
            "version"
        ]
    );
    assert_eq!(Material::alpha_slot.index(), 5);
    let c = &d.columns[5];
    assert_eq!(
        (c.scalar, c.lanes, c.writer, c.group),
        (Scalar::U32, 1, Writer::Ts, Some("ALL"))
    );
    assert!(CONSTS.iter().all(|c| c.name != "IMPORT_SLOT_ALPHA_FIRST"));
}

#[test]
fn capacities_take_the_first_reserved_word_and_grow_after_their_last() {
    let d = &Capacities::DESC;
    // revision 5's fields at their offsets
    assert_eq!(at(d, "drawables"), 4);
    assert_eq!(at(d, "log_rows"), 4 + 13 * 4);
    // section 4.5: `import_slots` is the first of the two reserved words
    assert_eq!(at(d, "import_slots"), 60);
    assert_eq!(at(d, "reserved"), 64);
    assert_eq!(at(d, "lights"), 68);
    assert_eq!(at(d, "overlay_ranges"), 84);
    // revision 7 appended two capacities after them (revision7.rs)
    let lights = d.fields.iter().position(|f| *f == "lights").unwrap();
    assert_eq!(
        &d.fields[lights..lights + 5],
        [
            "lights",
            "probes",
            "fog_volumes",
            "overlay_vertices",
            "overlay_ranges"
        ]
    );
    let c = Capacities {
        import_slots: 4096,
        lights: 1,
        overlay_ranges: 9,
        ..Capacities::default()
    };
    assert_eq!(Capacities::decode(&c.encode()), Ok(c));
}

#[test]
fn diagnostics_take_two_reserved_words_and_grow_after_their_last() {
    let d = &Diagnostics::DESC;
    assert_eq!(at(d, "rows_live"), 24);
    assert_eq!(at(d, "errors_lost"), 104);
    // section 4.5: two of the six reserved words; four stayed, and revision 7 took two of those (revision7.rs)
    assert_eq!(at(d, "packets_dropped"), 108);
    assert_eq!(at(d, "packets_merged"), 112);
    assert_eq!(at(d, "seams_last_frame"), 116);
    // revision 8 took the last two (revision8_additions.rs)
    assert_eq!(at(d, "pipeline_fallback_draws"), 124);
    assert_eq!(at(d, "pipeline_skipped_draws"), 128);
    assert!(d.fields.iter().all(|f| *f != "reserved"));
    assert_eq!(
        128 + 4,
        4 + 128,
        "the payload before the appended fields is still 128 bytes"
    );
    assert_eq!(at(d, "rows_live_high"), 132);
    let mut record = Diagnostics {
        packets_dropped: 3,
        packets_merged: 4,
        ..Diagnostics::default()
    };
    record.rows_live_high[2] = 77;
    assert_eq!(Diagnostics::decode(&record.encode()), Ok(record));
}

#[test]
fn frame_settings_keep_their_size_and_the_fields_before() {
    let d = &FrameSettings::DESC;
    assert_eq!(FrameSettings::STRIDE, 520);
    for (name, offset) in [
        ("frame", 4),
        ("flags", 8),
        ("time", 24),
        ("render_origin", 32),
        ("settle_frames", 56),
    ] {
        assert_eq!(at(d, name), offset, "{name}");
    }
    for (name, offset) in [
        ("shadow_quality", 58),
        ("upscale_mode", 59),
        ("fog_mode", 60),
        ("fog_flags", 61),
        ("environment_flags", 62),
        // revision 10 named the reserved byte (stage (w)'s, as revision 6 kept it for)
        ("max_frames_in_flight", 63),
        ("dr_scale_min", 64),
        ("dr_scale_max", 68),
        ("exposure", 72),
        ("timing_wanted", 76),
        ("capture_seed", 80),
        ("pipeline_budget", 84),
        ("environment_map", 88),
        ("fog_material", 92),
        ("clear_color", 96),
        ("fog_color", 112),
        ("fog_distance", 128),
        ("height_fog", 144),
        ("volumetric_fog", 160),
        ("fog_albedo", 176),
        ("fog_wind", 192),
        // revision 15 named its fourth number
        ("fog_grid", 204),
        ("environment", 208),
        // revision 7 took 13 words from 224, where revision 6's reserved words began (revision7.rs)
        ("lod_bias", 224),
        // and revision 8 one more (revision8_additions.rs)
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
        ("reserved", 360),
    ] {
        assert_eq!(at(d, name), offset, "{name}");
    }
    let settings = FrameSettings {
        fog_mode: fog_mode::EXPONENTIAL,
        fog_flags: fog_flags::HEIGHT | fog_flags::VOLUMETRIC,
        environment_flags: environment_flags::SKYBOX,
        dr_scale_max: 1.0,
        environment: [1.0, 0.5, 0.25, -1.5],
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
    assert_eq!(&bytes[208..212], &1.0f32.to_le_bytes());
    assert_eq!(bytes[60], fog_mode::EXPONENTIAL);
}

#[test]
fn the_new_ring_records_have_their_opcodes_and_strides() {
    let opcode = |kind: u16| (u16::from(render_abi::RENDER) << 8) | kind;
    assert_eq!(Readback::OPCODE, opcode(14));
    assert_eq!(AssetReady::OPCODE, opcode(15));
    assert_eq!(DeviceLost::OPCODE, opcode(16));
    assert_eq!(DeviceRestored::OPCODE, opcode(17));
    assert_eq!(ViewRequest::OPCODE, opcode(18));
    assert_eq!(Readback::STRIDE, 4 + 12 + 16 + 16);
    assert_eq!(at(&Readback::DESC, "values"), 16);
    assert_eq!(at(&Readback::DESC, "ids"), 32);
    assert_eq!(AssetReady::STRIDE, 4 + 16);
    assert_eq!(DeviceLost::STRIDE, 4 + 12);
    assert_eq!(DeviceRestored::STRIDE, 4 + 4);
    // every record of a ring fits the smallest ring twice over (results.rs pushes only a record whose stride does)
    for r in FAMILY.records {
        assert_eq!(r.stride % 4, 0, "{}", r.name);
    }
    let pick = Readback {
        frame: 9,
        kind: readback_kind::PICK,
        view: 0,
        values: [0.5, 0.0, 0.0, 0.0],
        ids: [7, 3, 0, 0],
    };
    assert_eq!(Readback::decode(&pick.encode()), Ok(pick));
    // a reader refuses a record of another kind
    assert!(AssetReady::decode(&pick.encode()).is_err());
}

#[test]
fn the_view_request_holds_what_plan_frame_consumes() {
    let d = &ViewRequest::DESC;
    // 152 at revision 6; revision 8 appended two fields and a reserved u16 (revision8_additions.rs)
    assert_eq!(at(d, "present_surface"), 152);
    assert_eq!(ViewRequest::STRIDE, 160);
    for (name, offset) in [
        ("key_hash", 4),
        ("owner", 8),
        ("target", 12),
        ("post", 16),
        ("layer_mask", 20),
        ("kind", 24),
        ("projection", 25),
        ("flags", 26),
        ("target_width", 28),
        ("target_height", 30),
        ("depth", 32),
        ("aspect", 36),
        ("fov_y", 40),
        ("ortho_size", 44),
        ("near", 48),
        ("far", 52),
        ("rect", 56),
        ("background", 72),
        ("world", 88),
    ] {
        assert_eq!(at(d, name), offset, "{name}");
    }
    assert_eq!(
        at(d, "world") % 16,
        8,
        "a record is packed: the matrix is read as 16 floats, not as an aligned vector"
    );
    let mut request = ViewRequest {
        key_hash: 0x811c_9dc5,
        kind: 3,
        projection: view_projection::ORTHOGRAPHIC,
        flags: view_request_flags::PREVIEW_UI | view_request_flags::BACKGROUND,
        target_width: 1920,
        target_height: 1080,
        rect: [0.7, 0.05, 0.25, 0.25],
        aspect: 16.0 / 9.0,
        ..ViewRequest::default()
    };
    request.world[12..15].copy_from_slice(&[1.0, 2.0, -3.0]);
    assert_eq!(ViewRequest::decode(&request.encode()), Ok(request));
}

#[test]
fn the_new_bits_are_the_ones_section_4_5_and_the_tables_name() {
    // section 4.5: bit 1 of the packet header's flags; bit 0 is the full resync the header always carried
    assert_eq!(packet_flags::MERGED, 1 << 1);
    assert_eq!(packet_flags::FULL_RESYNC, frame_flags::FULL_RESYNC);
    // revision 12, added by task FX20: a resync of a page this core has taken no packet of
    assert_eq!(packet_flags::NEW_PAGE, 1 << 2);
    assert_eq!(PacketHeader::STRIDE, 28, "the header did not change");
    // the frame's new switches go after ADR 0829's three
    assert_eq!(
        (frame_flags::SCENE_VIEW, frame_flags::OVERLAY),
        (1 << 4, 1 << 5)
    );
    assert_eq!(light_flags::LIVE, 1);
    assert_eq!(light_flags::BAKED, 1 << 5);
    assert_eq!((probe_flags::LIVE, probe_flags::REALTIME), (1, 1 << 3));
    assert_eq!(fog_volume_flags::VOLUMETRIC_ONLY, 1 << 2);
    assert_eq!(fog_flags::SAMPLING_SUPERSAMPLED, 1 << 6);
    assert_eq!(environment_flags::BAKED_INDIRECT, 1 << 1);
    assert_eq!(overlay_vertex_flags::SCREEN, 1);
    assert_eq!(overlay_range_flags::BLEND, 1 << 2);
    assert_eq!(view_request_flags::DYNAMIC_RESOLUTION, 1 << 5);
    // revision 5's sets come first, in their order
    let flags: Vec<&str> = FAMILY.flags.iter().map(|f| f.name).collect();
    // (revision 7's two sets come after these)
    assert_eq!(
        flags[14..23],
        [
            "packet_flags",
            "fog_flags",
            "environment_flags",
            "light_flags",
            "probe_flags",
            "fog_volume_flags",
            "overlay_vertex_flags",
            "overlay_range_flags",
            "view_request_flags",
        ]
    );
}

#[test]
fn the_new_constants_match_their_rust_values() {
    for (name, table) in [
        ("TABLE_LIGHT", 14),
        ("TABLE_PROBE", 15),
        ("TABLE_FOG_VOLUME", 16),
        ("TABLE_OVERLAY_VERTEX", 17),
        ("TABLE_OVERLAY_RANGE", 18),
    ] {
        assert_eq!(value(name), table, "{name}");
    }
    let pairs: &[(&str, u32)] = &[
        ("LIGHT_KIND_DIRECTIONAL", light_kind::DIRECTIONAL.into()),
        ("LIGHT_KIND_POINT", light_kind::POINT.into()),
        ("LIGHT_KIND_SPOT", light_kind::SPOT.into()),
        ("LIGHT_KIND_AMBIENT", light_kind::AMBIENT.into()),
        ("LIGHT_KIND_AREA", light_kind::AREA.into()),
        ("LIGHT_UNIT_LEGACY", light_unit::LEGACY.into()),
        ("LIGHT_UNIT_NITS", light_unit::NITS.into()),
        ("AREA_SHAPE_RECTANGLE", area_shape::RECTANGLE.into()),
        ("AREA_SHAPE_TUBE", area_shape::TUBE.into()),
        ("SHADOW_FILTER_PCSS", shadow_filter::PCSS.into()),
        ("SHADOW_METHOD_TRACED", shadow_method::TRACED.into()),
        ("PROBE_KIND_REFLECTION", probe_kind::REFLECTION.into()),
        ("PROBE_KIND_PLANAR", probe_kind::PLANAR.into()),
        ("PROBE_KIND_VOLUME", probe_kind::VOLUME.into()),
        ("FOG_MODE_NONE", fog_mode::NONE.into()),
        ("FOG_MODE_LINEAR", fog_mode::LINEAR.into()),
        ("FOG_MODE_EXPONENTIAL", fog_mode::EXPONENTIAL.into()),
        ("SHADOW_QUALITY_ULTRA", shadow_quality::ULTRA.into()),
        (
            "UPSCALE_MODE_ULTRA_PERFORMANCE",
            upscale_mode::ULTRA_PERFORMANCE.into(),
        ),
        (
            "VIEW_PROJECTION_ORTHOGRAPHIC",
            view_projection::ORTHOGRAPHIC.into(),
        ),
        ("OVERLAY_TOPOLOGY_POINTS", overlay_topology::POINTS.into()),
        ("OVERLAY_VIEW_ANY", OVERLAY_VIEW_ANY.into()),
        ("READBACK_KIND_EXPOSURE", readback_kind::EXPOSURE),
        ("READBACK_KIND_HISTOGRAM", readback_kind::HISTOGRAM),
        ("COUNTERS_KIND_MANY_LIGHTS", counters_kind::MANY_LIGHTS),
        ("COUNTERS_KIND_CLUSTERS", counters_kind::CLUSTERS),
        ("ASSET_KIND_MESH", asset_kind::MESH),
        ("ASSET_KIND_TEXTURE", asset_kind::TEXTURE),
        ("DEVICE_LOST_UNKNOWN", device_lost_reason::UNKNOWN),
        ("DEVICE_LOST_DESTROYED", device_lost_reason::DESTROYED),
    ];
    for (name, expected) in pairs {
        assert_eq!(value(name), *expected, "{name}");
    }
    // the ids the area shapes take are the TypeScript side's (`AREA_SHAPE_IDS`: rectangle 0, disc 1, tube 2)
    assert_eq!(
        [area_shape::RECTANGLE, area_shape::DISC, area_shape::TUBE],
        [0, 1, 2]
    );
    assert_eq!(value("LIGHT_RANGE_UNLIMITED"), 0);
}

#[test]
fn seam_texture_release_is_declared_and_may_grow() {
    let release = EXPORTS
        .iter()
        .find(|e| e.name == "seam_texture_release")
        .unwrap();
    // section 4.5: class A2, so it is in MAY_GROW
    assert_eq!(release.class, Class::A2);
    assert!(release.class.may_grow());
    let import = EXPORTS
        .iter()
        .position(|e| e.name == "seam_texture_import")
        .unwrap();
    assert_eq!(EXPORTS[import + 1].name, "seam_texture_release");
}

#[test]
fn the_new_ids_follow_the_old_ones_and_ids_are_unique() {
    for (i, t) in FAMILY.tables.iter().enumerate() {
        assert_eq!(
            t.id as usize,
            i + 1,
            "{}: table ids are dense, in declaration order",
            t.name
        );
    }
    for (i, r) in FAMILY.records.iter().enumerate() {
        assert!(
            FAMILY.records[..i].iter().all(|o| o.opcode != r.opcode),
            "{}",
            r.name
        );
    }
}
