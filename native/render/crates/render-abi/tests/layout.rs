//! The render family's declarations, through the crate's public interface: the generated strides and offsets, the
//! drawable table's layout, record round trips, the ids the plan fixes, and what ABI revision 1 (R38 to R45) made of
//! them: which tables are lists, the dirty groups, the heat of four columns, the new records and constants.

use std::alloc::{alloc_zeroed, dealloc, Layout};

use myco_wire::{Heat, Scalar, TableKind, WireRecord, Writer};
use render_abi::tables::{material_surface, mesh_index_format, pass_which, section_flags};
use render_abi::{
    drawable_flags, frame_flags, plan_flags, Capacities, CoreConfig, Drawable, FrameSettings,
    PlanSummary, RingHeader, ABI_VERSION, CONSTS, FAMILY, RENDER, RENDER_VERSION,
};

#[test]
fn the_family_lists_the_records_and_tables_in_the_order_the_plan_fixes() {
    assert_eq!((FAMILY.id, FAMILY.version), (RENDER, RENDER_VERSION));
    let records: Vec<&str> = FAMILY.records.iter().map(|r| r.name).collect();
    assert_eq!(
        records,
        [
            "FrameSettings",
            "Capacities",
            "PlanSummary",
            "PacketHeader",
            "PacketSection",
            "PassTime",
            "PipelineDone",
            "FrameDone",
            "Counters",
            "Error",
            "Diagnostics",
            "RingHeader",
            "CoreConfig",
            // revision 6
            "Readback",
            "AssetReady",
            "DeviceLost",
            "DeviceRestored",
            "ViewRequest",
            // revision 7
            "OccluderGeometry",
            "Occluder",
            // revision 8
            "QueryRay",
            "RayHit",
            "QueryRect",
            "DownGrid",
            "DrawLogEntry",
            // revision 15
            "SkyValues",
            "CloudValues",
            "AmbientOcclusion",
            "VirtualShadows",
            "GlobalIllumination",
            "CookieRect",
            "IesProfile",
            "MeshField",
        ]
    );
    for (i, r) in FAMILY.records.iter().enumerate() {
        assert_eq!(
            r.opcode,
            ((RENDER as u16) << 8) | (i as u16 + 1),
            "{}: opcodes follow declaration order from 1",
            r.name
        );
        assert_eq!(r.version, RENDER_VERSION);
    }
    let tables: Vec<(&str, u32)> = FAMILY.tables.iter().map(|t| (t.name, t.id)).collect();
    assert_eq!(
        tables,
        [
            ("Drawable", 1),
            ("Batch", 2),
            ("Mesh", 3),
            ("Submesh", 4),
            ("Material", 5),
            ("ViewInputs", 6),
            ("View", 7),
            ("Pass", 8),
            ("CascadeView", 9),
            ("PassRange", 10),
            ("Caster", 11),
            ("Moved", 12),
            ("Instance", 13),
            // revision 6
            ("Light", 14),
            ("Probe", 15),
            ("FogVolume", 16),
            ("OverlayVertex", 17),
            ("OverlayRange", 18),
            // revision 7
            ("LodGroup", 19),
            ("ViewParams", 20),
            // revision 11
            ("SkinInstance", 21),
            ("MorphWeight", 22),
            ("StaticBlock", 23),
            ("ClusterModel", 24),
            ("ClusterPage", 25),
            ("CrowdArchetype", 26),
            ("CrowdAgent", 27),
            ("Terrain", 28),
            ("TerrainPatch", 29),
            ("TerrainDetail", 30),
            ("Lightmap", 31),
            // revision 15
            ("Decal", 32),
            ("FieldInstance", 33),
        ]
    );
    for t in FAMILY.tables {
        assert_eq!(
            (t.family, t.version),
            (RENDER, RENDER_VERSION),
            "{}",
            t.name
        );
    }
}

#[test]
fn seven_tables_are_lists_and_the_rest_are_row_tables() {
    // R39: 6 view inputs, 10 pass ranges, 11 casters, 12 moved and 13 instances are rewritten whole each frame;
    // revision 6 adds the overlay's vertices (17) and ranges (18), revision 7 the views' parameters (20), revision 11
    // the morph weights (22), the crowd agents (27) and the terrain patches (29).
    let lists: Vec<u32> = FAMILY
        .tables
        .iter()
        .filter(|t| t.kind == TableKind::List)
        .map(|t| t.id)
        .collect();
    assert_eq!(lists, [6, 10, 11, 12, 13, 17, 18, 20, 22, 27, 29]);
    for t in FAMILY.tables {
        match t.kind {
            TableKind::Row => {
                assert_eq!(t.columns[0].name, "dirty", "{}", t.name);
                assert_eq!(t.columns[1].name, "gen", "{}", t.name);
            }
            TableKind::List => {
                assert!(
                    t.columns
                        .iter()
                        .all(|c| c.name != "dirty" && c.name != "gen"),
                    "{}: a list has no hidden column",
                    t.name
                );
                assert!(t.groups.is_empty(), "{}: a list has no dirty group", t.name);
                assert!(t.columns.iter().all(|c| c.group.is_none()), "{}", t.name);
            }
        }
    }
    // A list's columns count from 0, a row table's from 2: what `table_column_ptr` takes.
    use render_abi::{Batch, Caster, Instance, Moved, PassRange, ViewInputs};
    assert_eq!(ViewInputs::levels.index(), 0);
    assert_eq!(ViewInputs::fade.index(), 4);
    assert_eq!(PassRange::pass.index(), 0);
    assert_eq!(Caster::caster_id.index(), 0);
    assert_eq!(Moved::caster.index(), 0);
    assert_eq!(Instance::inst_world.index(), 0);
    assert_eq!(Instance::inst_row.index(), 4);
    // revision 4 appended inst_from and inst_run
    assert_eq!(Instance::inst_from.index(), 5);
    assert_eq!(Instance::inst_run.index(), 6);
    assert_eq!(Instance::COLUMNS, 7);
    assert_eq!(Batch::flags.index(), 2);
    assert_eq!(Drawable::flags.index(), 2);
}

#[test]
fn the_small_row_tables_have_one_dirty_group_on_every_column_typescript_writes() {
    use render_abi::{Batch, FogVolume, Light, Material, Mesh, Probe, Submesh};
    // R39: a written row of a small table travels whole. Revision 6's three row tables follow the rule.
    for d in [
        &Batch::DESC,
        &Mesh::DESC,
        &Submesh::DESC,
        &Material::DESC,
        &Light::DESC,
        &Probe::DESC,
        &FogVolume::DESC,
    ] {
        assert_eq!(d.groups, ["ALL"], "{}", d.name);
        for c in &d.columns[2..] {
            let expected = match c.writer {
                Writer::Ts => Some("ALL"),
                _ => None,
            };
            assert_eq!(c.group, expected, "{}.{}", d.name, c.name);
        }
    }
    // The mesh's two core-written columns are the only ones outside the group.
    let outside: Vec<&str> = Mesh::DESC.columns[2..]
        .iter()
        .filter(|c| c.group.is_none())
        .map(|c| c.name)
        .collect();
    // (revision 11 adds a third, `gpu_streams`)
    assert_eq!(outside, ["gpu_vertex", "gpu_index", "gpu_streams"]);
    // The drawable: every column TypeScript writes names a group, the cold ones `IDENTITY`.
    let d = &Drawable::DESC;
    for c in &d.columns[2..] {
        assert_eq!(
            c.group.is_some(),
            c.writer == Writer::Ts,
            "Drawable.{}",
            c.name
        );
    }
    let identity: Vec<&str> = d
        .columns
        .iter()
        .filter(|c| c.group == Some("IDENTITY"))
        .map(|c| c.name)
        .collect();
    // (revision 11 adds `block`, set once when the drawable is made for its block)
    assert_eq!(
        identity,
        ["skin_palette", "skin_mesh_instance", "owner", "block"]
    );
    assert!(d
        .columns
        .iter()
        .filter(|c| c.group == Some("IDENTITY"))
        .all(|c| c.heat == Heat::Cold));
}

#[test]
fn four_columns_read_for_every_row_are_hot_and_name_their_loop() {
    use render_abi::{CascadeView, Caster, Mesh};
    // R45 (the second wave's review, finding 7).
    let hot = |d: &myco_wire::TableDesc, index: usize, reader: &str| {
        let c = &d.columns[index];
        assert_eq!(c.heat, Heat::Hot, "{}.{}", d.name, c.name);
        assert_eq!(c.loops, [reader], "{}.{}", d.name, c.name);
    };
    hot(&Mesh::DESC, Mesh::local_bounds.index(), "bounds");
    hot(
        &CascadeView::DESC,
        CascadeView::plane_count.index(),
        "cascades",
    );
    hot(&Caster::DESC, Caster::caster_id.index(), "feed");
    hot(&Caster::DESC, Caster::version.index(), "feed");
}

#[test]
fn the_enumerations_and_the_section_flag_have_their_constants() {
    let value = |name: &str| {
        CONSTS
            .iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("no constant {name}"))
            .value
    };
    // proof-layouts.md 2.6: cascade only, 0 all, 1 still, 2 moving.
    assert_eq!(
        (pass_which::ALL, pass_which::STILL, pass_which::MOVING),
        (0, 1, 2)
    );
    assert_eq!(value("PASS_WHICH_ALL"), 0);
    assert_eq!(value("PASS_WHICH_STILL"), 1);
    assert_eq!(value("PASS_WHICH_MOVING"), 2);
    // 2.4: 0 opaque, 1 cutout, 2 transmissive, 3 transparent.
    assert_eq!(
        [
            material_surface::OPAQUE,
            material_surface::CUTOUT,
            material_surface::TRANSMISSIVE,
            material_surface::TRANSPARENT
        ],
        [0, 1, 2, 3]
    );
    assert_eq!(value("MATERIAL_SURFACE_OPAQUE"), 0);
    assert_eq!(value("MATERIAL_SURFACE_CUTOUT"), 1);
    assert_eq!(value("MATERIAL_SURFACE_TRANSMISSIVE"), 2);
    assert_eq!(value("MATERIAL_SURFACE_TRANSPARENT"), 3);
    // 2.3: 0 16-bit, 1 32-bit.
    assert_eq!((mesh_index_format::U16, mesh_index_format::U32), (0, 1));
    assert_eq!(value("MESH_INDEX_FORMAT_U16"), 0);
    assert_eq!(value("MESH_INDEX_FORMAT_U32"), 1);
    // Section 5: bit 0 of a packet section's flags.
    assert_eq!(section_flags::WHOLE, 1);
    assert!(FAMILY.flags.iter().any(|f| f.name == "section_flags"));
    // A constant's name is unique in the family.
    for (i, c) in CONSTS.iter().enumerate() {
        assert!(
            CONSTS[..i].iter().all(|other| other.name != c.name),
            "{}",
            c.name
        );
    }
}

#[test]
fn the_version_is_the_hash_of_the_family_and_not_zero() {
    assert_eq!(ABI_VERSION, FAMILY.version_hash());
    assert_ne!(ABI_VERSION, 0);
}

#[test]
fn the_generated_strides_are_the_truth() {
    // R34: a record is its 4-byte header and its payload, rounded up to its widest field (8 with an f64).
    assert_eq!(
        Capacities::STRIDE,
        96 + 44 + 8,
        "4 + 64, revision 6's five table capacities (20) and revision 7's two (8); revision 11's eleven (44); \
         revision 15's two (8)"
    );
    assert_eq!(
        PlanSummary::STRIDE,
        100,
        "4 + 64, revision 3's pass_us (4), revision 7's stage_us_more (24) and revision 10's cascade_count (4)"
    );
    assert_eq!(
        FrameSettings::STRIDE,
        520,
        "4, padding to 8, and 512 payload bytes"
    );
    assert_eq!(Capacities::DESC.stride, 148);
    // PacketHeader: a 4-byte header, then 24 bytes of payload.
    assert_eq!(render_abi::PacketHeader::STRIDE, 28);
}

/// A table's row: the sum of every column's stride, a row table's hidden `dirty` and `gen` included.
fn row_bytes(d: &myco_wire::TableDesc) -> u32 {
    d.columns.iter().map(|c| c.stride()).sum()
}

#[test]
fn the_proof_tables_have_the_rows_the_layouts_give() {
    use render_abi::{
        Batch, CascadeView, Caster, Instance, Material, Mesh, Moved, Pass, PassRange, Submesh,
        View, ViewInputs,
    };
    // Payload, from the columns of proof-layouts.md sections 2 and 3; a row table has 3 hidden bytes more, a list
    // (R39) none.
    assert_eq!(
        row_bytes(&Batch::DESC),
        16 + 6 + 3 + 4,
        "revision 2 added fade_batch (4) and material_count (2), revision 11 lightmap (4)"
    );
    assert_eq!(
        row_bytes(&Submesh::DESC),
        12 + 3,
        "the spec's 12 B is the payload"
    );
    assert_eq!(
        row_bytes(&Material::DESC),
        30 + 3 + 89 + 4 + 33 + 20 + 52,
        "revision 8 added the surface: three f32x4 (48), three f32, the reactive mask and the F0 factor (20), four \
         texture handles (16), two u16 (4) and a u8 (1); revision 9 the UV rotation (4); revision 11 the shading \
         model (1) and its values (32); revision 12 the shader (4), the keywords (8) and the features (8), then \
         the material's own values (16), eight more textures (32) and their samplers (4)"
    );
    assert_eq!(row_bytes(&ViewInputs::DESC), 8);
    assert_eq!(
        row_bytes(&View::DESC),
        248 + 3 + 64 + 64 + 16 + 16 + 16 + 4 + 64 + 16 + 8 + 16 + 2 + 4 + 1 + 4,
        "the spec's 256 B less the 4 B header is 252: see the report; revision 6 added view_matrix, projection, rect, \
         clear, backdrop (176) and post (4); revision 8 prev_view_projection (64), viewport (16), prev_jitter (8), \
         origin_shift (16), geometry_targets (2) and present_surface (4); revision 9 tone_curve (1) and exposure (4)"
    );
    assert_eq!(
        row_bytes(&Pass::DESC),
        14 + 3 + 10 + 1,
        "the spec's 16 B is 14 of columns, 2 of padding; revision 7 added four u16 slots and layers and two u8 (10), \
         revision 10 graph_target (1)"
    );
    assert_eq!(
        row_bytes(&CascadeView::DESC),
        364 + 16 + 3 + 16 + 8,
        "the spec's 400 B is 364 of columns: see the report; revision 3 added light_dir (16), revision 7 light_pos \
         (16), revision 10 split (8)"
    );
    assert_eq!(row_bytes(&PassRange::DESC), 16, "the spec's 16 B");
    assert_eq!(row_bytes(&Caster::DESC), 48, "the spec's 48 B");
    assert_eq!(row_bytes(&Moved::DESC), 4);
    assert_eq!(
        row_bytes(&Instance::DESC),
        152 + 8,
        "revision 4 added inst_from and inst_run (4 each)"
    );
    // The spec's 96 B mesh row is 92 of columns; this is the one row the spec and the columns disagree on.
    assert_eq!(
        row_bytes(&Mesh::DESC),
        92 + 3 + 12 + 1,
        "the spec says 96 B: see the report; revision 11 added streams and morph_targets (4), cluster_model and \
         gpu_streams (8), revision 15 field_shape (1)"
    );
}

#[test]
fn the_proof_records_have_the_strides_the_layouts_give() {
    use render_abi::{
        Counters, Diagnostics, Error, FrameDone, PacketSection, PassTime, PipelineDone,
    };
    assert_eq!(
        PacketSection::STRIDE,
        24,
        "4 + 16, and the flags of revision 1"
    );
    assert_eq!(
        PacketSection::DESC.fields,
        ["table", "rows", "column_mask", "byte_length", "flags"]
    );
    assert_eq!(PassTime::STRIDE, 16, "4 + 12");
    assert_eq!(PipelineDone::STRIDE, 16, "4 + 12");
    assert_eq!(FrameDone::STRIDE, 12, "4 + 8");
    assert_eq!(Counters::STRIDE, 44, "4 + 4 + 4 + 32");
    assert_eq!(Error::STRIDE, 16, "4 + 1, padded to 2, 2, 4, 4: 12");
    assert_eq!(
        Diagnostics::STRIDE,
        200 + 48 + 16 + 4 + 64 + 8,
        "4 + 128 payload, revision 6's rows_live_high (64) and revision 7's shaders_made (4); revision 11's eight \
         kind counters (32) and four reserved words (16), which revision 12 named, appending four more (16); \
         revision 14's buffers_live (4) and revision 15's rows_live_top (64), environment_settled and probe_capture (8)"
    );
    // R45: a slot of `rows_live` for each table id, in the reserved space, so the payload is still 128 B; revision 6
    // appended `rows_live_high` for the ids from 16 and revision 15 `rows_live_top` for those from 32.
    let d = &Diagnostics::DESC;
    let rows_live = d.fields.iter().position(|f| *f == "rows_live").unwrap();
    assert_eq!(d.lanes(rows_live), 16);
    let high = d
        .fields
        .iter()
        .position(|f| *f == "rows_live_high")
        .unwrap();
    assert_eq!(d.lanes(high), 16);
    let top = d.fields.iter().position(|f| *f == "rows_live_top").unwrap();
    assert_eq!(d.lanes(top), 16);
    assert!(FAMILY
        .tables
        .iter()
        .all(|t| t.id < d.lanes(rows_live) + d.lanes(high) + d.lanes(top)));
    assert_eq!(RingHeader::STRIDE, 20, "4 + 16");
    assert_eq!(
        RingHeader::DESC.fields,
        ["head", "tail", "capacity", "lost"]
    );
    assert_eq!(CoreConfig::STRIDE, 20, "4 + 16");
    assert_eq!(
        CoreConfig::DESC.fields,
        [
            "result_ring_bytes",
            "error_ring_bytes",
            "initial_arena_bytes",
            "tier"
        ]
    );
    assert_eq!(
        (RingHeader::OPCODE & 0xff, CoreConfig::OPCODE & 0xff),
        (12, 13)
    );
}

#[test]
fn frame_settings_offsets() {
    let d = &FrameSettings::DESC;
    let at = |name: &str| d.offset(d.fields.iter().position(|f| *f == name).unwrap());
    assert_eq!(at("frame"), 4);
    assert_eq!(at("flags"), 8);
    assert_eq!(at("dt"), 12);
    assert_eq!(at("view_count"), 16);
    assert_eq!(at("pass_count"), 18);
    assert_eq!(at("cascade_count"), 20);
    assert_eq!(at("time"), 24);
    assert_eq!(at("render_origin"), 32);
    assert_eq!(at("settle_frames"), 56);
    // revision 6 took 41 of the 114 reserved words, from offset 58; the bytes before keep their offsets
    assert_eq!(at("shadow_quality"), 58);
    // revision 10 named the reserved byte `max_frames_in_flight`, at the same offset
    assert_eq!(at("max_frames_in_flight"), 63);
    assert_eq!(at("dr_scale_min"), 64);
    assert_eq!(at("fog_material"), 92);
    assert_eq!(at("clear_color"), 96);
    assert_eq!(at("environment"), 208);
    // revision 7 took 13 more words, from offset 224, where revision 6's reserved words began
    assert_eq!(at("lod_bias"), 224);
    assert_eq!(at("fog_light"), 260);
    // revision 8 took one more, at 276
    assert_eq!(at("palette_bytes"), 276);
    // revision 10 took four more, from 280
    assert_eq!(at("shadow_map_log2"), 280);
    assert_eq!(at("shadow_caster_threshold"), 292);
    // revision 11 took eight more, from 296
    assert_eq!(at("morph_weight_count"), 296);
    assert_eq!(at("detail_pulse"), 324);
    // revision 12 took two more, from 328
    assert_eq!(at("texture_anisotropy"), 328);
    assert_eq!(at("texture_mip_bias"), 332);
    // revision 14 took two more, from 336: a double
    assert_eq!(at("fade_time"), 336);
    // revision 15 took four more, from 344
    assert_eq!(at("environment_image"), 344);
    assert_eq!(at("frame_record_bytes"), 356);
    assert_eq!(at("reserved"), 360);
    assert_eq!(
        d.lanes(d.fields.iter().position(|f| *f == "reserved").unwrap()),
        39
    );
    // 360 + 39 * 4 = 516 = 4 + 512: the payload is still 512 bytes and the stride 520.
    assert_eq!(360 + 39 * 4, 4 + 512);
    assert_eq!(FrameSettings::STRIDE, 520);
}

#[test]
fn plan_summary_has_counts_and_timers_and_no_addresses() {
    let d = &PlanSummary::DESC;
    assert_eq!(
        d.fields.len(),
        14,
        "revision 3 added pass_us, revision 7 stage_us_more, revision 10 cascade_count, last"
    );
    assert!(d.fields.iter().all(|f| !f.ends_with("_ptr")));
    assert_eq!(d.fields[10], "stage_us");
    assert_eq!(d.lanes(10), 6);
    assert_eq!(d.offset(10), 44);
    assert_eq!(d.fields[11], "pass_us");
    assert_eq!(d.offset(11), 68);
    assert_eq!(d.fields[12], "stage_us_more");
    assert_eq!((d.offset(12), d.lanes(12)), (72, 6));
    assert_eq!(d.fields[13], "cascade_count");
    assert_eq!(d.offset(13), 96);
}

#[test]
fn the_records_round_trip_and_default_to_zero() {
    let capacities = Capacities {
        drawables: 100_000,
        batches: 2,
        meshes: 3,
        submeshes: 4,
        materials: 5,
        views: 6,
        passes: 7,
        cascades: 8,
        vis_slots: 9,
        instances: 10,
        ranges: 11,
        casters: 12,
        arena_bytes: 13,
        log_rows: 14,
        import_slots: 15,
        reserved: 16,
        lights: 17,
        probes: 18,
        fog_volumes: 19,
        overlay_vertices: 20,
        overlay_ranges: 21,
        lod_groups: 22,
        palette_joints: 23,
        // revision 11's tables, 21 to 31
        skin_instances: 24,
        morph_weights: 25,
        static_blocks: 26,
        cluster_models: 27,
        cluster_pages: 28,
        crowd_archetypes: 29,
        crowd_agents: 30,
        terrains: 31,
        terrain_patches: 32,
        terrain_details: 33,
        lightmaps: 34,
        // revision 15's, 32 and 33
        decals: 35,
        field_instances: 36,
    };
    assert_eq!(Capacities::decode(&capacities.encode()), Ok(capacities));
    assert_eq!(Capacities::default().drawables, 0);

    let mut settings = FrameSettings {
        frame: 77,
        flags: frame_flags::FULL_RESYNC | frame_flags::CASCADES,
        dt: 1.0 / 60.0,
        view_count: 3,
        pass_count: 9,
        cascade_count: 4,
        time: 1.0e9 + 0.125,
        render_origin: [123_456_789.5, -2.0, 0.25],
        settle_frames: 6,
        ..FrameSettings::default()
    };
    // the last reserved word (revision 7 took 13 of revision 6's 73, revision 8 one more, revision 10 four, revision
    // 11 eight, revision 12 two, revision 14 two, revision 15 four)
    settings.reserved[38] = 0xFFFF_FFFF;
    settings.fog_color = [0.7, 0.75, 0.8, 0.0];
    settings.height_fog = [0.05, -12.5, 0.2, 0.0];
    let bytes = settings.encode();
    assert_eq!(bytes.len(), 520);
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
    assert_eq!(&bytes[24..32], &(1.0e9f64 + 0.125).to_le_bytes());

    let summary = PlanSummary {
        frame: 5,
        flags: plan_flags::MEMORY_REFUSED,
        draw_calls: 116,
        triangles: 9_000_000,
        stage_us: [1, 2, 3, 4, 5, 6],
        ..PlanSummary::default()
    };
    assert_eq!(PlanSummary::decode(&summary.encode()), Ok(summary));

    let config = CoreConfig {
        result_ring_bytes: 65_536,
        error_ring_bytes: 16_384,
        initial_arena_bytes: 1 << 20,
        tier: 3,
    };
    assert_eq!(CoreConfig::decode(&config.encode()), Ok(config));
    let ring = RingHeader {
        head: 40,
        tail: 12,
        capacity: 65_536,
        lost: 2,
    };
    assert_eq!(RingHeader::decode(&ring.encode()), Ok(ring));
    // Another record's bytes are refused.
    assert!(CoreConfig::decode(&ring.encode()).is_err());
}

#[test]
fn flag_bits_are_the_ones_the_plan_names() {
    assert_eq!(frame_flags::FULL_RESYNC, 1);
    assert_eq!(frame_flags::EXTRACTION, 2);
    assert_eq!(frame_flags::CASTER_FEED, 4);
    assert_eq!(frame_flags::CASCADES, 8);
    // revision 11
    assert_eq!(frame_flags::GPU_CULLING, 1 << 11);
    assert_eq!(plan_flags::MEMORY_REFUSED, 1);
    assert_eq!(plan_flags::FULL_RESYNC_DONE, 2);
    assert_eq!(drawable_flags::LIVE, 1);
    assert_eq!(drawable_flags::MIRRORED, 1 << 13);
    // revision 2: one bit more in each of three sets, after the bits of revision 1
    assert_eq!(drawable_flags::CLUSTERED, 1 << 14);
    // revision 7 adds BOUNDS_PENDING (15) after them
    assert_eq!(drawable_flags::DESC.bits.len(), 16);
    assert_eq!(drawable_flags::BOUNDS_PENDING, 1 << 15);
    assert_eq!(render_abi::tables::batch_flags::GPU_CULLED, 1 << 7);
    assert_eq!(render_abi::tables::batch_flags::IMPOSTOR, 1 << 8);
    assert_eq!(render_abi::tables::batch_flags::HOST_CASTS, 1 << 9);
    // revision 11 adds INDIRECT (10), revision 15 REFUSES_DECALS (11)
    assert_eq!(render_abi::tables::batch_flags::INDIRECT, 1 << 10);
    assert_eq!(render_abi::tables::batch_flags::REFUSES_DECALS, 1 << 11);
    assert_eq!(render_abi::tables::batch_flags::DESC.bits.len(), 12);
    assert_eq!(render_abi::tables::caster_flags::CUTOUT, 1 << 4);
    assert_eq!(render_abi::tables::caster_flags::CLUSTERED, 1 << 5);
    assert_eq!(render_abi::tables::caster_flags::DESC.bits.len(), 6);
}

/// Revision 2 only adds (the proof's task P3b): every column of revision 1 keeps its index, so a stage built on
/// revision 1 reads what it read, and the new columns come after the last one of their table.
#[test]
fn revision_2_adds_columns_after_the_ones_of_revision_1() {
    use render_abi::Batch;
    // the drawable: revision 1's columns in their places, hidden `dirty` and `gen` first
    let names: Vec<&str> = Drawable::DESC.columns.iter().map(|c| c.name).collect();
    // revision 7 appended `occlusion_role` and `occluder` after them (revision7.rs)
    assert_eq!(
        names[..29],
        [
            "dirty",
            "gen",
            "flags",
            "world_bounds",
            "layer_mask",
            "vis_slot",
            "sort_id",
            "vis_mask",
            "level",
            "fade_in",
            "fade_out",
            "batch_key",
            "sort_offset",
            "level_batch",
            "world",
            "prev_world",
            "mesh",
            "mat_first",
            "mat_count",
            "lod_group",
            "lod_bias",
            "render_layer",
            "params",
            "lightmap",
            "probe",
            "skin_palette",
            "skin_mesh_instance",
            "owner",
            "caster_batch",
        ]
    );
    let caster_batch = &Drawable::DESC.columns[Drawable::caster_batch.index()];
    assert_eq!((caster_batch.lanes, caster_batch.scalar), (8, Scalar::U32));
    assert_eq!(caster_batch.writer, Writer::Ts);
    // written with `level_batch`, so one dirty group names both
    assert_eq!(
        caster_batch.group,
        Drawable::DESC.columns[Drawable::level_batch.index()].group
    );

    let names: Vec<&str> = Batch::DESC.columns.iter().map(|c| c.name).collect();
    assert_eq!(
        names,
        [
            "dirty",
            "gen",
            "flags",
            "mesh",
            "material",
            "submesh_first",
            "submesh_count",
            "fade_batch",
            "material_count",
            // revision 11
            "lightmap",
        ]
    );
    assert_eq!(
        Batch::DESC.columns[Batch::fade_batch.index()].scalar,
        Scalar::U32
    );
    assert_eq!(
        Batch::DESC.columns[Batch::material_count.index()].scalar,
        Scalar::U16
    );
}

#[test]
fn the_drawable_table_is_the_design_row() {
    let d = &Drawable::DESC;
    assert_eq!((d.id, d.rows), (1, Scalar::U32));
    assert_eq!(
        d.groups,
        [
            "TRANSFORM",
            "MESH",
            "MATERIAL",
            "FLAGS",
            "PARAMS",
            "IDENTITY"
        ]
    );
    assert_eq!(d.kind, TableKind::Row);
    // The row's bytes: the design's 296 B plus vis_slot, sort_id and level_batch (40 B) and revision 2's caster_batch
    // (32 B), counting the hidden `dirty` and `gen`: the sum of every column's stride. Revision 7 added
    // `occlusion_role` (1 B) and `occluder` (4 B), revision 11 `block` (4 B).
    let row: u32 = d.columns.iter().map(|c| c.stride()).sum();
    assert_eq!(row, 337 + 32 + 5 + 4);
    // The hot working set of the cull loop: flags, dirty, world_bounds, layer_mask, vis_mask.
    let cull_hot: u32 = d
        .columns
        .iter()
        .filter(|c| c.heat == Heat::Hot && c.loops.contains(&"cull"))
        .map(|c| c.stride())
        .sum();
    assert_eq!(
        cull_hot,
        2 + 32 + 4 + 4,
        "flags, world_bounds, layer_mask, vis_mask (the hidden dirty is read by the log)"
    );
    // Writers: the core owns the derived columns.
    assert_eq!(
        d.columns[Drawable::world_bounds.index()].writer,
        Writer::Core
    );
    assert_eq!(d.columns[Drawable::world.index()].writer, Writer::Ts);
    assert_eq!(d.columns[Drawable::prev_world.index()].writer, Writer::Core);
    assert_eq!(d.columns[Drawable::batch_key.index()].scalar, Scalar::U64);
    // The matrices sit on 64.
    assert_eq!(d.columns[Drawable::world.index()].base_align(), 64);
    assert_eq!(d.columns[Drawable::prev_world.index()].base_align(), 64);
    assert_eq!(d.block_align(), 64);
    // A write to `world` sets the TRANSFORM bit.
    assert_eq!(d.columns[Drawable::world.index()].group, Some("TRANSFORM"));
    assert_eq!(d.columns[Drawable::level_batch.index()].lanes, 8);
}

#[test]
fn the_drawable_column_offsets_at_a_thousand_rows() {
    let offsets: Vec<u64> = (0..Drawable::COLUMNS)
        .map(|i| Drawable::DESC.column_offset(i, 1000))
        .collect();
    // dirty, gen, flags, world_bounds, layer_mask, vis_slot, sort_id, vis_mask, level, fade_in, fade_out, batch_key,
    // sort_offset, level_batch, world, prev_world, mesh, ...
    assert_eq!(
        &offsets[..8],
        &[0, 1008, 3008, 5008, 37008, 41008, 45008, 49008]
    );
    assert_eq!(offsets[Drawable::world.index()], 106_048);
    assert_eq!(offsets[Drawable::world.index()] % 64, 0);
    assert_eq!(offsets[Drawable::prev_world.index()], 170_048);
    // revision 2: `caster_batch` (32 B a row) after `owner`, which ended the block of revision 1 at 337,056
    assert_eq!(offsets[Drawable::caster_batch.index()], 337_056);
    // revision 7: `occlusion_role` (1 B a row, so 1,008 with the 16-byte start of the next) and `occluder` (4 B)
    assert_eq!(offsets[Drawable::occlusion_role.index()], 369_056);
    assert_eq!(offsets[Drawable::occluder.index()], 370_064);
    // revision 11: `block` (4 B) after them
    assert_eq!(offsets[Drawable::block.index()], 374_064);
    assert_eq!(Drawable::block_bytes(1000), 378_064);
    // Every column starts on 16, and no column overlaps the next.
    for i in 0..offsets.len() - 1 {
        assert_eq!(offsets[i] % 16, 0);
        assert!(offsets[i] + 1000 * Drawable::DESC.columns[i].stride() as u64 <= offsets[i + 1]);
    }
}

#[test]
fn the_drawable_accessor_reads_and_writes_in_place() {
    let capacity = 64u32;
    let layout = Layout::from_size_align(
        Drawable::block_bytes(capacity) as usize,
        Drawable::DESC.block_align() as usize,
    )
    .unwrap();
    // SAFETY: the layout has a non-zero size.
    let block = unsafe { alloc_zeroed(layout) };
    assert!(!block.is_null());
    // SAFETY: `block` is `block_bytes(capacity)` long, aligned to the block alignment.
    let t = unsafe { Drawable::from_block(block, capacity) };
    // SAFETY: each column is borrowed once at a time and columns do not overlap.
    unsafe {
        let flags = t.column_mut(Drawable::flags);
        flags[3] = drawable_flags::LIVE | drawable_flags::VISIBLE;
        let world = t.column_mut(Drawable::world);
        world[3][12..15].copy_from_slice(&[1.0, 2.0, 3.0]);
        t.column_mut(Drawable::batch_key)[3] = u64::MAX - 5;
        t.column_mut(Drawable::dirty)[3] = 0x1;
        assert_eq!(t.column(Drawable::flags)[3], 3);
        assert_eq!(t.column(Drawable::world)[3][13], 2.0);
        assert_eq!(t.column(Drawable::world)[2], [0.0; 16]);
        assert_eq!(t.column(Drawable::batch_key)[3], u64::MAX - 5);
        assert_eq!(t.column(Drawable::level_batch).len(), 64);
        assert_eq!(t.column(Drawable::world_bounds)[3], [0.0; 8]);
    }
    assert_eq!(t.ptr_at(Drawable::world.index()) as usize % 64, 0);
    // SAFETY: allocated above with this layout.
    unsafe { dealloc(block, layout) };
}

/// Revision 3 (task P7b) only adds: every column, field, bit and constant of revision 2 is where it was.
#[test]
fn revision_three_only_adds() {
    use render_abi::tables::{
        cascade_flags, caster_key, gpu, material_flags, mesh_vertex_layout, seam,
        IMPORT_SLOT_ALPHA_FIRST,
    };
    use render_abi::{CascadeView, Status};
    let value = |name: &str| {
        CONSTS
            .iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("no constant {name}"))
            .value
    };
    // The cascade view: the new column is the last, and the ones before it kept their index.
    // (revision 7 appended `light_pos` after it)
    let d = &CascadeView::DESC;
    assert_eq!(d.columns[CascadeView::light_dir.index()].name, "light_dir");
    assert_eq!(
        CascadeView::max_z.index() + 1,
        CascadeView::light_dir.index()
    );
    assert_eq!(CascadeView::view_projection.index(), 8);
    // The summary: after the stage timers (revision 7 appended `stage_us_more` after it).
    let fields = PlanSummary::DESC.fields;
    let pass_us = fields.iter().position(|f| *f == "pass_us").unwrap();
    assert_eq!(fields[pass_us - 1], "stage_us");
    // The flag bits: after the ones revision 2 had.
    assert_eq!(
        (cascade_flags::CACHED, cascade_flags::REVERSE_Z),
        (1 << 0, 1 << 1)
    );
    assert_eq!(
        (cascade_flags::DEPTH_CLAMP, cascade_flags::FLIP_Y),
        (1 << 2, 1 << 3)
    );
    assert_eq!(material_flags::CASTS, 1 << 3);
    assert_eq!(
        (
            material_flags::ALPHA_CLAMP_U,
            material_flags::ALPHA_CLAMP_V,
            material_flags::ALPHA_NEAREST
        ),
        (1 << 4, 1 << 5, 1 << 6)
    );
    // The caster key's bits were the last flag set of revision 5; revision 6's sets follow it.
    assert_eq!(FAMILY.flags[13].name, "caster_key");
    assert_eq!(
        [
            caster_key::NORMAL,
            caster_key::UV,
            caster_key::CLAMP,
            caster_key::CUTOUT,
            caster_key::FADE,
            caster_key::DOUBLE_SIDED,
            caster_key::MIRRORED,
            caster_key::FLIP_Y,
            caster_key::SPLIT
        ],
        [1, 2, 4, 8, 16, 32, 64, 128, 256]
    );
    // The vertex layouts: 0 and 1 are what the adapter already wrote (no UV set, one).
    assert_eq!(value("MESH_VERTEX_LAYOUT_POSITION"), 0);
    assert_eq!(value("MESH_VERTEX_LAYOUT_POSITION_UV"), 1);
    assert_eq!(value("MESH_VERTEX_LAYOUT_POSITION_NORMAL"), 2);
    assert_eq!(value("MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV"), 3);
    // (revision 9 gave 4 to 7 the layouts with a colour, `revision9_additions.rs`; 8 is still none)
    assert_eq!(
        [0u16, 1, 2, 3, 8].map(mesh_vertex_layout::stride),
        [Some(12), Some(20), Some(24), Some(32), None]
    );
    assert_eq!(
        [0u16, 1, 2, 3].map(mesh_vertex_layout::has_normal),
        [false, false, true, true]
    );
    assert_eq!(
        [0u16, 1, 2, 3].map(mesh_vertex_layout::has_uv),
        [false, true, false, true]
    );
    // The seams, the status a seam answers while it cannot draw, and the alpha textures' slots.
    assert_eq!((seam::CASCADES_BEFORE, seam::CASCADES_AFTER), (0, 1));
    assert_eq!(value("SEAM_CASCADES_BEFORE"), 0);
    assert_eq!(value("SEAM_CASCADES_AFTER"), 1);
    assert_eq!(Status::NotReady.code(), 8);
    assert_eq!(value("STATUS_NOT_READY"), 8);
    assert_eq!(value("STATUS_DEVICE"), 7);
    // revision 6 retired the constant from the boundary (section 4.5); the Rust one stays for the proof's cascade pass
    // until task B20
    assert!(CONSTS.iter().all(|c| c.name != "IMPORT_SLOT_ALPHA_FIRST"));
    assert_eq!(IMPORT_SLOT_ALPHA_FIRST, 64);
    assert_eq!(value("PASS_NAME_CASCADES_BEFORE"), 1);
    assert_eq!(value("PASS_NAME_CASCADES_AFTER"), 2);
    // The GPU-side structs are the sizes the shader declares (WGSL: a mat4x4f is 64 bytes, a vec4f 16).
    assert_eq!(core::mem::size_of::<gpu::CascadeUniforms>(), 96);
    assert_eq!(core::mem::offset_of!(gpu::CascadeUniforms, light), 64);
    assert_eq!(core::mem::offset_of!(gpu::CascadeUniforms, bias), 80);
    assert_eq!(core::mem::size_of::<gpu::CasterMaterial>(), 32);
    assert_eq!(core::mem::offset_of!(gpu::CasterMaterial, uv), 16);
    assert_eq!(
        (gpu::INSTANCE_WORLD_BYTES, gpu::INSTANCE_FADE_BYTES),
        (64, 4)
    );
}
