//! Layout revision 7, addition by addition (task C19; `docs/plans/2026-12-render-core-stages-rev7.md` section 1, whose
//! numbers `#1` to `#66` label the rows here). Every number below is written out, not computed: a column's index,
//! scalar, lanes, stride, writer, dirty group and its offset at two capacities (7 and 1,000 rows); a record field's
//! scalar, lanes and byte offset; a flag's bit; a constant's value; an export's class and place. Each is checked three
//! ways: against the declarations (`FAMILY`, the Rust constants), against the TypeScript the generator writes
//! (`abi.generated.ts`) and against the C header it writes (`render.h`). So a revision 7 addition that moves, in the
//! declarations or in either generator, fails here by its number.
//!
//! Revision 8 appends after these (the specification's additive rule): it may grow the tables' blocks and the records'
//! strides, so those are checked as "at least" where a later revision may append, and exactly where the layout says
//! they never change (`FrameSettings`' 520, revision 7's own two records).
//!
//! What section 1 lists that is not a layout (the rule #12, the stage order of section 4, the correction of 1.8) is
//! tested where it is built (`render-core`'s frame tests), not here.

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{RecordDesc, Scalar, TableDesc, TableKind, WireRecord, Writer};
use render_abi::exports::{write_typescript, Class, EXPORTS};
use render_abi::tables::{
    cascade_flags, light_flags, lights_block, lod_group_flags, occlusion_buffer, occlusion_role,
    particle_quality, pass_group, pass_kind, tier_flags, view_flags, BATCH_RUNS_MOST,
    LOCAL_FACE_STRIDE, LOCAL_RANGE_STRIDE,
};
use render_abi::{
    drawable_flags, frame_flags, Capacities, CascadeView, Diagnostics, Drawable, FrameSettings,
    Light, LodGroup, Occluder, OccluderGeometry, Pass, PlanSummary, Status, ViewParams, CONSTS,
    FAMILY,
};

use Scalar::{F32, F64, I16, U16, U32, U8};

// ---------------------------------------------------------------------------------------------------------------
// The generators' outputs, and readers of them
// ---------------------------------------------------------------------------------------------------------------

/// The TypeScript file as `render-abi-gen` writes it (the family, then the exports by class).
fn typescript() -> String {
    let mut files = outputs(&FAMILY);
    write_typescript(&mut files[0].contents).unwrap();
    files.swap_remove(0).contents
}

/// The C header's `#define`s, by name.
fn c_defines() -> BTreeMap<String, String> {
    c_check::defines(&header(&FAMILY))
}

fn scalar_name(s: Scalar) -> &'static str {
    match s {
        Scalar::U8 => "u8",
        Scalar::I8 => "i8",
        Scalar::U16 => "u16",
        Scalar::I16 => "i16",
        Scalar::U32 => "u32",
        Scalar::I32 => "i32",
        Scalar::F32 => "f32",
        Scalar::U64 => "u64",
        Scalar::F64 => "f64",
    }
}

fn writer_name(w: Writer) -> &'static str {
    match w {
        Writer::Ts => "ts",
        Writer::Core => "core",
        Writer::Both => "both",
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::U8 | Scalar::I8 => 1,
        Scalar::U16 | Scalar::I16 => 2,
        Scalar::U32 | Scalar::I32 | Scalar::F32 => 4,
        Scalar::U64 | Scalar::F64 => 8,
    }
}

/// The text of one table's `export const … = { … } as const;` block in the TypeScript.
fn ts_table<'a>(ts: &'a str, d: &TableDesc) -> &'a str {
    let key = format!("  name: \"{}\",\n  id: {},\n", d.name, d.id);
    let start = ts
        .find(&key)
        .unwrap_or_else(|| panic!("the TypeScript has no table {}", d.name));
    let end = start + ts[start..].find("} as const;").unwrap();
    &ts[start..end]
}

/// The text of one record's block in the TypeScript, found by its opcode.
fn ts_record<'a>(ts: &'a str, d: &RecordDesc) -> &'a str {
    let key = format!("  opcode: 0x{:04x},\n", d.opcode);
    let start = ts
        .find(&key)
        .unwrap_or_else(|| panic!("the TypeScript has no record {}", d.name));
    let end = start + ts[start..].find("} as const;").unwrap();
    &ts[start..end]
}

/// The offsets a table's `check` gives at 1,000 rows.
fn ts_check_offsets(block: &str) -> Vec<u64> {
    let start = block
        .find("check: { capacity: 1000, offsets: [")
        .expect("a check at 1000 rows")
        + "check: { capacity: 1000, offsets: [".len();
    let end = start + block[start..].find(']').unwrap();
    block[start..end]
        .split(", ")
        .map(|w| w.parse().unwrap())
        .collect()
}

fn value(name: &str) -> u32 {
    CONSTS
        .iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no constant {name}"))
        .value
}

// ---------------------------------------------------------------------------------------------------------------
// The additions, written out
// ---------------------------------------------------------------------------------------------------------------

/// A table column revision 7 added.
struct Col {
    /// The specification's number.
    n: u32,
    table: &'static TableDesc,
    name: &'static str,
    index: usize,
    scalar: Scalar,
    lanes: u32,
    writer: Writer,
    group: Option<&'static str>,
    /// The column's offset in a block of 7 rows and of 1,000 rows.
    at7: u64,
    at1000: u64,
}

#[allow(clippy::too_many_arguments)]
const fn col(
    n: u32,
    table: &'static TableDesc,
    name: &'static str,
    index: usize,
    scalar: Scalar,
    lanes: u32,
    writer: Writer,
    group: Option<&'static str>,
    at7: u64,
    at1000: u64,
) -> Col {
    Col {
        n,
        table,
        name,
        index,
        scalar,
        lanes,
        writer,
        group,
        at7,
        at1000,
    }
}

const TS: Writer = Writer::Ts;
const BOTH: Writer = Writer::Both;
const FLAGS: Option<&str> = Some("FLAGS");
const ALL: Option<&str> = Some("ALL");

/// Every column revision 7 added, in the order of section 1.
const COLUMNS: &[Col] = &[
    // 1.1 the group call: the pass table (8) and the shadow view (9); revision 10 made both tables' columns `Both`
    // (the core's plan writes a core frame's shadow rows, revision10_additions.rs)
    col(
        4,
        &Pass::DESC,
        "target_slot",
        9,
        U16,
        1,
        BOTH,
        None,
        160,
        17024,
    ),
    col(
        4,
        &Pass::DESC,
        "target_layer",
        10,
        U16,
        1,
        BOTH,
        None,
        176,
        19024,
    ),
    col(
        4,
        &Pass::DESC,
        "source_slot",
        11,
        U16,
        1,
        BOTH,
        None,
        192,
        21024,
    ),
    col(
        4,
        &Pass::DESC,
        "source_layer",
        12,
        U16,
        1,
        BOTH,
        None,
        208,
        23024,
    ),
    col(
        5,
        &Pass::DESC,
        "load_mask",
        13,
        U8,
        1,
        BOTH,
        None,
        224,
        25024,
    ),
    col(6, &Pass::DESC, "group", 14, U8, 1, BOTH, None, 240, 26032),
    col(
        8,
        &CascadeView::DESC,
        "light_pos",
        16,
        F32,
        4,
        BOTH,
        None,
        2736,
        383024,
    ),
    // 1.3 LOD: table 19 (#17), behind its two hidden columns
    col(
        17,
        &LodGroup::DESC,
        "dirty",
        0,
        U8,
        1,
        Writer::Both,
        None,
        0,
        0,
    ),
    col(
        17,
        &LodGroup::DESC,
        "gen",
        1,
        U16,
        1,
        Writer::Core,
        None,
        16,
        1008,
    ),
    col(18, &LodGroup::DESC, "flags", 2, U16, 1, TS, ALL, 32, 3008),
    col(19, &LodGroup::DESC, "sphere", 3, F32, 4, TS, ALL, 48, 5008),
    col(20, &LodGroup::DESC, "size", 4, F32, 1, TS, ALL, 160, 21008),
    col(
        21,
        &LodGroup::DESC,
        "heights",
        5,
        F32,
        8,
        TS,
        ALL,
        192,
        25008,
    ),
    col(22, &LodGroup::DESC, "count", 6, U8, 1, TS, ALL, 416, 57008),
    col(
        23,
        &LodGroup::DESC,
        "force_level",
        7,
        I16,
        1,
        TS,
        ALL,
        432,
        58016,
    ),
    col(
        24,
        &LodGroup::DESC,
        "fade_duration",
        8,
        F32,
        1,
        TS,
        ALL,
        448,
        60016,
    ),
    col(25, &LodGroup::DESC, "owner", 9, U32, 1, TS, ALL, 480, 64016),
    // table 20 (#27): a list, so no hidden column; #48, #57 and #58 are its columns too
    col(28, &ViewParams::DESC, "eye", 0, F64, 3, TS, None, 0, 0),
    col(
        29,
        &ViewParams::DESC,
        "fov_y",
        1,
        F64,
        1,
        TS,
        None,
        176,
        24000,
    ),
    col(
        30,
        &ViewParams::DESC,
        "ortho_half_height",
        2,
        F64,
        1,
        TS,
        None,
        240,
        32000,
    ),
    col(
        31,
        &ViewParams::DESC,
        "near",
        3,
        F64,
        1,
        TS,
        None,
        304,
        40000,
    ),
    col(
        31,
        &ViewParams::DESC,
        "far",
        4,
        F64,
        1,
        TS,
        None,
        368,
        48000,
    ),
    col(32, &ViewParams::DESC, "sx", 5, F64, 1, TS, None, 432, 56000),
    col(32, &ViewParams::DESC, "sy", 6, F64, 1, TS, None, 496, 64000),
    col(
        48,
        &ViewParams::DESC,
        "layer_mask",
        7,
        U32,
        1,
        TS,
        None,
        560,
        72000,
    ),
    col(
        33,
        &ViewParams::DESC,
        "level_offset",
        8,
        U8,
        1,
        TS,
        None,
        592,
        76000,
    ),
    col(
        34,
        &ViewParams::DESC,
        "lod_parent",
        9,
        U8,
        1,
        TS,
        None,
        608,
        77008,
    ),
    col(
        35,
        &ViewParams::DESC,
        "preview_group",
        10,
        U32,
        1,
        TS,
        None,
        624,
        78016,
    ),
    col(
        35,
        &ViewParams::DESC,
        "preview_level",
        11,
        I16,
        1,
        TS,
        None,
        656,
        82016,
    ),
    col(
        58,
        &ViewParams::DESC,
        "target_width",
        12,
        U16,
        1,
        TS,
        None,
        672,
        84016,
    ),
    col(
        58,
        &ViewParams::DESC,
        "target_height",
        13,
        U16,
        1,
        TS,
        None,
        688,
        86016,
    ),
    col(
        57,
        &ViewParams::DESC,
        "owner",
        14,
        U32,
        1,
        TS,
        None,
        704,
        88016,
    ),
    // 1.4 occlusion: the drawable table (1), group FLAGS
    col(
        41,
        &Drawable::DESC,
        "occlusion_role",
        29,
        U8,
        1,
        TS,
        FLAGS,
        2720,
        369056,
    ),
    col(
        42,
        &Drawable::DESC,
        "occluder",
        30,
        U32,
        1,
        TS,
        FLAGS,
        2736,
        370064,
    ),
    // 1.5 local casters: the light table (14), group ALL
    col(
        54,
        &Light::DESC,
        "shadow_caster_budget",
        27,
        U32,
        1,
        TS,
        ALL,
        1248,
        160064,
    ),
];

/// A record field revision 7 added (or the reserved words it left).
struct Field {
    n: u32,
    record: &'static RecordDesc,
    name: &'static str,
    scalar: Scalar,
    lanes: u32,
    offset: u32,
}

const fn field(
    n: u32,
    record: &'static RecordDesc,
    name: &'static str,
    scalar: Scalar,
    lanes: u32,
    offset: u32,
) -> Field {
    Field {
        n,
        record,
        name,
        scalar,
        lanes,
        offset,
    }
}

/// Every record field revision 7 added, and the reserved words around them that keep the strides.
const FIELDS: &[Field] = &[
    // #9: two of the four reserved words; two stayed reserved, which revision 8 took (revision8_additions.rs)
    field(9, &Diagnostics::DESC, "seams_last_frame", U32, 1, 116),
    field(
        9,
        &Diagnostics::DESC,
        "group_passes_left_last_frame",
        U32,
        1,
        120,
    ),
    field(26, &Capacities::DESC, "lod_groups", U32, 1, 88),
    // `FrameSettings`' new fields, in its reserved words (#38 to #40, #44, #49 to #51, #60)
    field(38, &FrameSettings::DESC, "lod_bias", F64, 1, 224),
    field(38, &FrameSettings::DESC, "shadow_distance", F64, 1, 232),
    field(
        60,
        &FrameSettings::DESC,
        "overlay_vertex_count",
        U32,
        1,
        240,
    ),
    field(60, &FrameSettings::DESC, "overlay_range_count", U32, 1, 244),
    field(44, &FrameSettings::DESC, "occluder_budget", U32, 1, 248),
    field(39, &FrameSettings::DESC, "lod_first_level", U8, 1, 252),
    // a u8 at 253 until revision 15 widened it, in the first two of the three reserved bytes of the word at 256
    field(40, &FrameSettings::DESC, "tier_flags", U16, 1, 258),
    field(44, &FrameSettings::DESC, "occlusion_buffer", U8, 1, 254),
    field(44, &FrameSettings::DESC, "occlusion_views", U8, 1, 255),
    field(50, &FrameSettings::DESC, "particle_quality", U8, 1, 256),
    field(50, &FrameSettings::DESC, "reserved_bytes", U8, 1, 257),
    field(51, &FrameSettings::DESC, "fog_light", F32, 4, 260),
    // revision 7 left 60 reserved words at 276; revision 8 took the first (revision8_additions.rs)
    // #45: the two records the occlusion exports read
    field(45, &OccluderGeometry::DESC, "positions", U32, 1, 4),
    field(45, &OccluderGeometry::DESC, "vertex_count", U32, 1, 8),
    field(45, &OccluderGeometry::DESC, "indices", U32, 1, 12),
    field(45, &OccluderGeometry::DESC, "triangle_count", U32, 1, 16),
    field(45, &OccluderGeometry::DESC, "errors", U32, 1, 20),
    field(45, &OccluderGeometry::DESC, "neighbors", U32, 1, 24),
    field(45, &OccluderGeometry::DESC, "diagonal", F64, 1, 32),
    field(45, &Occluder::DESC, "geometries", U32, 1, 4),
    field(45, &Occluder::DESC, "geometry_count", U32, 1, 8),
    field(45, &Occluder::DESC, "local", F32, 6, 12),
    field(45, &Occluder::DESC, "opaque", U32, 1, 36),
    field(61, &Diagnostics::DESC, "shaders_made", U32, 1, 196),
    field(62, &Capacities::DESC, "palette_joints", U32, 1, 92),
    field(64, &PlanSummary::DESC, "stage_us_more", U32, 6, 72),
];

/// A flag bit revision 7 added: its set's name, the bit's name, the bit.
const BITS: &[(u32, &str, &str, u32)] = &[
    (7, "cascade_flags", "LOCAL_SPOT", 4),
    (7, "cascade_flags", "LOCAL_POINT", 5),
    (13, "frame_flags", "LOD_SELECT", 6),
    (14, "frame_flags", "OCCLUSION", 7),
    (15, "frame_flags", "LIGHTS", 8),
    (16, "frame_flags", "LOCAL_CASTERS", 9),
    (18, "lod_group_flags", "LIVE", 0),
    (36, "view_flags", "TRANSIENT", 7),
    (37, "view_flags", "OCCLUDE", 8),
    (40, "tier_flags", "LOD_CROSSFADE", 0),
    (43, "drawable_flags", "BOUNDS_PENDING", 15),
    (49, "tier_flags", "CONTACT_SHADOWS", 1),
    (49, "tier_flags", "COOKIES", 2),
    (49, "tier_flags", "MANY_LIGHTS", 3),
    (53, "light_flags", "SHADOW_SPLIT", 6),
    (53, "light_flags", "SHADOW_CLUSTERS", 7),
    (53, "light_flags", "SHADOW_LEFT", 8),
    (59, "view_flags", "SCENE_POST", 9),
];

/// A constant revision 7 added (section 1.7's list): its name in `CONSTS` and its value.
const CONSTANTS: &[(u32, &str, u32)] = &[
    (3, "PASS_KIND_LOCAL_SPOT", 3),
    (3, "PASS_KIND_LOCAL_POINT_FACE", 4),
    (3, "PASS_KIND_CACHE_RESTORE", 5),
    (3, "PASS_KIND_CACHE_SAVE", 6),
    (10, "STATUS_PARTIAL", 9),
    (11, "GROUP_DEPTH", 1),
    (17, "TABLE_LOD_GROUP", 19),
    (27, "TABLE_VIEW_PARAMS", 20),
    (41, "OCCLUSION_ROLE_AUTO", 0),
    (41, "OCCLUSION_ROLE_OCCLUDER", 1),
    (41, "OCCLUSION_ROLE_OCCLUDEE", 2),
    (41, "OCCLUSION_ROLE_NONE", 3),
    (44, "OCCLUSION_BUFFER_OFF", 0),
    (44, "OCCLUSION_BUFFER_LOW", 1),
    (44, "OCCLUSION_BUFFER_HIGH", 2),
    (50, "PARTICLE_QUALITY_HIGH", 0),
    (50, "PARTICLE_QUALITY_MEDIUM", 1),
    (50, "PARTICLE_QUALITY_LOW", 2),
    (52, "LIGHTS_BLOCK_COUNTS", 0),
    (52, "LIGHTS_BLOCK_LIGHT_FIRST", 1),
    (52, "LIGHTS_BLOCK_LIGHTS", 2),
    (52, "LIGHTS_BLOCK_CLUSTERED", 3),
    (52, "LIGHTS_BLOCK_SLICES", 4),
    (52, "LIGHTS_BLOCK_SLICE_RANGES", 5),
    (52, "LIGHTS_BLOCK_CLUSTER_RANGES", 6),
    (52, "LIGHTS_BLOCK_CLUSTER_LIGHTS", 7),
    (52, "LIGHTS_BLOCK_FOG_FIRST", 8),
    (52, "LIGHTS_BLOCK_FOG_VOLUMES", 9),
    (52, "LIGHTS_BLOCK_PROBE_OF", 10),
    (52, "LIGHTS_BLOCK_PROBE_BLEND", 11),
    (52, "LIGHTS_BLOCK_PROBE_WEIGHT", 12),
    (56, "LOCAL_FACE_STRIDE", 24),
    (56, "LOCAL_RANGE_STRIDE", 12),
    (66, "BATCH_RUNS_MOST", 64),
];

/// The exports revision 7 added (section 2), in their declared order, with their classes.
const NEW_EXPORTS: &[(u32, &str, Class)] = &[
    (1, "execute_group", Class::A2),
    (2, "seam_masks_ptr", Class::A0),
    (46, "occlusion_geometry", Class::A1),
    (46, "occlusion_occluder", Class::A1),
    (47, "occlusion_block", Class::A0),
    (52, "lights_block", Class::A0),
    (55, "local_casters", Class::A0),
    (65, "batch_writes", Class::A0),
    (65, "batch_written", Class::A0),
    (63, "skin_palette_ptr", Class::A0),
];

// ---------------------------------------------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------------------------------------------

#[test]
fn every_new_column_is_where_revision_7_put_it() {
    for c in COLUMNS {
        let d = c.table;
        let label = format!("#{} {}.{}", c.n, d.name, c.name);
        let column = d
            .columns
            .get(c.index)
            .unwrap_or_else(|| panic!("{label}: no column {}", c.index));
        assert_eq!(column.name, c.name, "{label}: the column at {}", c.index);
        assert_eq!(column.scalar, c.scalar, "{label}: scalar");
        assert_eq!(column.lanes, c.lanes, "{label}: lanes");
        assert_eq!(
            column.stride(),
            scalar_bytes(c.scalar) * c.lanes,
            "{label}: stride"
        );
        assert_eq!(column.writer, c.writer, "{label}: writer");
        assert_eq!(column.group, c.group, "{label}: dirty group");
        assert_eq!(
            d.column_offset(c.index, 7),
            c.at7,
            "{label}: offset at 7 rows"
        );
        assert_eq!(
            d.column_offset(c.index, 1000),
            c.at1000,
            "{label}: offset at 1000 rows"
        );
    }
}

#[test]
fn every_new_column_is_where_the_generated_typescript_puts_it() {
    let ts = typescript();
    for c in COLUMNS {
        let label = format!("#{} {}.{}", c.n, c.table.name, c.name);
        let block = ts_table(&ts, c.table);
        let name = camel(c.name);
        let entry = format!(
            "{{ name: \"{name}\", scalar: \"{}\", lanes: {}, stride: {}, alignment: 16, writer: \"{}\",",
            scalar_name(c.scalar),
            c.lanes,
            scalar_bytes(c.scalar) * c.lanes,
            writer_name(c.writer)
        );
        assert!(block.contains(&entry), "{label}: no column entry `{entry}`");
        let group = match c.group {
            Some(g) => format!("group: \"{g}\","),
            None => "group: null,".to_string(),
        };
        let line = block.lines().find(|l| l.contains(&entry)).unwrap();
        assert!(line.contains(&group), "{label}: {line}");
        assert!(
            block.contains(&format!("\n    {name}: {},\n", c.index)),
            "{label}: the column index {}",
            c.index
        );
        assert_eq!(
            ts_check_offsets(block).get(c.index).copied(),
            Some(c.at1000),
            "{label}: the generated check offset at 1000 rows"
        );
    }
}

#[test]
fn every_new_column_is_where_the_generated_c_header_puts_it() {
    let defines = c_defines();
    let v = |name: String| c_check::value(&defines, &name);
    for c in COLUMNS {
        let label = format!("#{} {}.{}", c.n, c.table.name, c.name);
        let base = format!(
            "RENDER_{}_COL_{}",
            screaming(c.table.name),
            c.name.to_ascii_uppercase()
        );
        assert_eq!(v(base.clone()), c.index as u64, "{label}: {base}");
        assert_eq!(
            v(format!("{base}_TYPE")),
            c_check::scalar_code(c.scalar),
            "{label}: type"
        );
        assert_eq!(
            v(format!("{base}_LANES")),
            u64::from(c.lanes),
            "{label}: lanes"
        );
        assert_eq!(
            v(format!("{base}_SIZE")),
            u64::from(scalar_bytes(c.scalar) * c.lanes),
            "{label}: size"
        );
        assert_eq!(
            v(format!("{base}_CHECK_OFFSET")),
            c.at1000,
            "{label}: check offset"
        );
    }
}

#[test]
fn the_two_new_tables_have_their_ids_kinds_and_groups() {
    // #17: a row table with handles and one dirty group, ALL; its rows' index is a u32
    let g = &LodGroup::DESC;
    assert_eq!(
        (g.id, g.kind, g.rows, g.align),
        (19, TableKind::Row, U32, 16)
    );
    assert_eq!(g.groups, ["ALL"]);
    // #27: a list (no dirty group, no hidden column), rewritten whole each frame
    let p = &ViewParams::DESC;
    assert_eq!(
        (p.id, p.kind, p.rows, p.align),
        (20, TableKind::List, U32, 16)
    );
    assert!(p.groups.is_empty());
    // revision 7 declared these columns; a later revision only appends
    assert!(g.columns.len() >= 10 && p.columns.len() >= 15);
    // the blocks hold at least revision 7's columns at both capacities
    for (d, at7, at1000) in [(g, 508u64, 68016u64), (p, 732, 92016)] {
        assert!(d.block_bytes(7) >= at7, "{}", d.name);
        assert!(d.block_bytes(1000) >= at1000, "{}", d.name);
    }
    // a section's column mask is a u32 (section 3): both tables fit
    assert!(g.columns.len() <= 32 && p.columns.len() <= 32);

    let ts = typescript();
    assert!(ts_table(&ts, g).contains("  kind: \"row\",\n"));
    assert!(ts_table(&ts, g).contains("    ALL: 0x1,\n"));
    assert!(ts_table(&ts, p).contains("  kind: \"list\",\n"));
    assert!(ts_table(&ts, p).contains("  groups: {\n  },\n"));
    assert!(
        ts.contains("export const LOD_GROUP = {\n")
            && ts.contains("export const VIEW_PARAMS = {\n")
    );

    let defines = c_defines();
    let v = |name: &str| c_check::value(&defines, name);
    assert_eq!(v("RENDER_LOD_GROUP_TABLE_ID"), 19);
    assert_eq!(v("RENDER_VIEW_PARAMS_TABLE_ID"), 20);
    assert_eq!(v("RENDER_LOD_GROUP_GROUP_ALL"), 1);
    assert_eq!(v("RENDER_LOD_GROUP_KIND"), v("RENDER_TABLE_KIND_ROW"));
    assert_eq!(v("RENDER_VIEW_PARAMS_KIND"), v("RENDER_TABLE_KIND_LIST"));
}

#[test]
fn every_new_record_field_is_at_its_offset() {
    let ts = typescript();
    let defines = c_defines();
    for f in FIELDS {
        let d = f.record;
        let label = format!("#{} {}.{}", f.n, d.name, f.name);
        let i = d
            .fields
            .iter()
            .position(|x| *x == f.name)
            .unwrap_or_else(|| panic!("{label}: no such field"));
        assert_eq!(d.types[i], f.scalar, "{label}: type");
        assert_eq!(d.lanes(i), f.lanes, "{label}: lanes");
        assert_eq!(d.offset(i), f.offset, "{label}: offset");
        assert!(
            f.offset + scalar_bytes(f.scalar) * f.lanes <= d.stride,
            "{label}: past the stride"
        );

        let entry = format!(
            "    {}: {{ offset: {}, type: \"{}\", lanes: {} }},\n",
            camel(f.name),
            f.offset,
            scalar_name(f.scalar),
            f.lanes
        );
        assert!(
            ts_record(&ts, d).contains(&entry),
            "{label}: the TypeScript lacks `{}`",
            entry.trim()
        );

        let base = format!(
            "RENDER_{}_{}",
            screaming(d.name),
            f.name.to_ascii_uppercase()
        );
        let v = |suffix: &str| c_check::value(&defines, &format!("{base}_{suffix}"));
        assert_eq!(v("OFFSET"), u64::from(f.offset), "{label}: {base}_OFFSET");
        assert_eq!(v("LANES"), u64::from(f.lanes), "{label}: lanes");
        assert_eq!(v("TYPE"), c_check::scalar_code(f.scalar), "{label}: type");
    }
}

#[test]
fn the_records_keep_or_grow_their_strides_as_revision_7_says() {
    // FrameSettings keeps 520: its new fields are in its reserved words, which end the record
    assert_eq!(FrameSettings::STRIDE, 520);
    // the two new records (#45), kinds 19 and 20 of the render family
    assert_eq!((OccluderGeometry::STRIDE, Occluder::STRIDE), (40, 40));
    assert_eq!(
        (OccluderGeometry::OPCODE, Occluder::OPCODE),
        (0x2013, 0x2014)
    );
    // the records that grew (section 1.7): Capacities 88 to 96, Diagnostics 196 to 200, PlanSummary by 24
    assert!(Capacities::STRIDE >= 96);
    assert!(Diagnostics::STRIDE >= 200);
    assert!(PlanSummary::STRIDE >= 72 + 24);

    let ts = typescript();
    let defines = c_defines();
    let v = |name: &str| c_check::value(&defines, name);
    for (d, stride) in [
        (&FrameSettings::DESC, 520u32),
        (&OccluderGeometry::DESC, 40),
        (&Occluder::DESC, 40),
    ] {
        assert!(
            ts_record(&ts, d).contains(&format!("  stride: {stride},\n")),
            "{}",
            d.name
        );
        assert_eq!(
            v(&format!("RENDER_{}_STRIDE", screaming(d.name))),
            u64::from(stride),
            "{}",
            d.name
        );
    }
    assert_eq!(v("RENDER_OCCLUDER_GEOMETRY_OPCODE"), 0x2013);
    assert_eq!(v("RENDER_OCCLUDER_OPCODE"), 0x2014);
}

#[test]
fn every_new_bit_has_its_value() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, set, bit, at) in BITS {
        let label = format!("#{n} {set}::{bit}");
        let flags = FAMILY
            .flags
            .iter()
            .find(|f| f.name == set)
            .unwrap_or_else(|| panic!("{label}: no flag set"));
        let found = flags
            .bits
            .iter()
            .find(|b| b.name == bit)
            .unwrap_or_else(|| panic!("{label}: no such bit"));
        assert_eq!(found.bit, at, "{label}");
        let start = ts
            .find(&format!("export const {} = {{\n", set.to_ascii_uppercase()))
            .unwrap_or_else(|| panic!("{label}: no set in the TypeScript"));
        let block = &ts[start..start + ts[start..].find("} as const;").unwrap()];
        assert!(
            block.contains(&format!("  {bit}: 0x{:x},\n", 1u64 << at)),
            "{label}: the TypeScript's value"
        );
        assert_eq!(
            c_check::value(
                &defines,
                &format!("RENDER_{}_{bit}", set.to_ascii_uppercase())
            ),
            1u64 << at,
            "{label}: the header's value"
        );
    }

    // the Rust constants the stages read, at the same bits and of the sets' widths (a set's width is its type)
    let tier: u16 = tier_flags::LOD_CROSSFADE
        | tier_flags::CONTACT_SHADOWS
        | tier_flags::COOKIES
        | tier_flags::MANY_LIGHTS;
    assert_eq!(tier, 0b1111);
    let live: u16 = lod_group_flags::LIVE;
    assert_eq!(live, 1);
    assert_eq!(
        [
            frame_flags::LOD_SELECT,
            frame_flags::OCCLUSION,
            frame_flags::LIGHTS,
            frame_flags::LOCAL_CASTERS
        ],
        [1 << 6, 1 << 7, 1 << 8, 1 << 9]
    );
    assert_eq!(u64::from(drawable_flags::BOUNDS_PENDING), 1 << 15);
    assert_eq!(
        [
            view_flags::TRANSIENT,
            view_flags::OCCLUDE,
            view_flags::SCENE_POST
        ]
        .map(u64::from),
        [1 << 7, 1 << 8, 1 << 9]
    );
    assert_eq!(
        [cascade_flags::LOCAL_SPOT, cascade_flags::LOCAL_POINT].map(u64::from),
        [1 << 4, 1 << 5]
    );
    assert_eq!(
        [
            light_flags::SHADOW_SPLIT,
            light_flags::SHADOW_CLUSTERS,
            light_flags::SHADOW_LEFT
        ]
        .map(u64::from),
        [1 << 6, 1 << 7, 1 << 8]
    );
    // the fields that hold the two new sets are of their widths
    let frame = &FrameSettings::DESC;
    let at = frame
        .fields
        .iter()
        .position(|f| *f == "tier_flags")
        .unwrap();
    assert_eq!(frame.types[at], U16);
    assert_eq!(LodGroup::DESC.columns[LodGroup::flags.index()].scalar, U16);
}

#[test]
fn every_new_constant_has_its_value() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, name, v) in CONSTANTS {
        let label = format!("#{n} {name}");
        assert_eq!(value(name), v, "{label}");
        assert!(
            ts.contains(&format!("\nexport const {name} = {v};\n")),
            "{label}: the TypeScript"
        );
        assert_eq!(
            c_check::value(&defines, &format!("RENDER_{name}")),
            u64::from(v),
            "{label}: the header"
        );
    }
    // and the Rust constants the crates use are the same numbers
    assert_eq!(Status::Partial.code(), 9);
    assert_eq!(pass_group::DEPTH, 1);
    assert_eq!(
        [
            pass_kind::LOCAL_SPOT,
            pass_kind::LOCAL_POINT_FACE,
            pass_kind::CACHE_RESTORE,
            pass_kind::CACHE_SAVE
        ],
        [3, 4, 5, 6]
    );
    assert_eq!(pass_kind::CASCADE, 2, "kind 2 stays");
    assert_eq!(
        [
            occlusion_role::AUTO,
            occlusion_role::OCCLUDER,
            occlusion_role::OCCLUDEE,
            occlusion_role::NONE
        ],
        [0, 1, 2, 3]
    );
    assert_eq!(
        [
            occlusion_buffer::OFF,
            occlusion_buffer::LOW,
            occlusion_buffer::HIGH
        ],
        [0, 1, 2]
    );
    assert_eq!(
        [
            particle_quality::HIGH,
            particle_quality::MEDIUM,
            particle_quality::LOW
        ],
        [0, 1, 2]
    );
    assert_eq!(
        [
            lights_block::COUNTS,
            lights_block::LIGHT_FIRST,
            lights_block::LIGHTS,
            lights_block::CLUSTERED,
            lights_block::SLICES,
            lights_block::SLICE_RANGES,
            lights_block::CLUSTER_RANGES,
            lights_block::CLUSTER_LIGHTS,
            lights_block::FOG_FIRST,
            lights_block::FOG_VOLUMES,
            lights_block::PROBE_OF,
            lights_block::PROBE_BLEND,
            lights_block::PROBE_WEIGHT,
        ],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    );
    // #56: the strides of `render_core::casters::LocalFace` (u32, u8, u8, 2 pad, four u32) and `LocalRange` (three u32)
    assert_eq!(
        (LOCAL_FACE_STRIDE, LOCAL_RANGE_STRIDE),
        (4 + 1 + 1 + 2 + 4 * 4, 3 * 4)
    );
    assert_eq!(BATCH_RUNS_MOST, 64);
}

#[test]
fn every_new_export_is_declared_with_its_class_and_generated() {
    // section 2: declared after revision 6's, in this order
    let start = EXPORTS
        .iter()
        .position(|e| e.name == "execute_group")
        .expect("execute_group is declared");
    assert_eq!(
        EXPORTS[start - 1].name,
        "source_hash",
        "revision 6's last export"
    );
    for (k, &(n, name, class)) in NEW_EXPORTS.iter().enumerate() {
        let e = &EXPORTS[start + k];
        assert_eq!(
            (e.name, e.class),
            (name, class),
            "#{n} {name}: the export at {}",
            start + k
        );
    }

    let ts = typescript();
    let (classes, may_grow) = ts.split_once("export const MAY_GROW = [").unwrap();
    // every export is in the built module's export list too (`native/render/tests/smoke.test.mjs`, section 2)
    let smoke = include_str!("../../../tests/smoke.test.mjs");
    for &(n, name, class) in NEW_EXPORTS {
        assert!(
            classes.contains(&format!("\n  {name}: \"{}\",\n", class.name())),
            "#{n} {name}: EXPORT_CLASS"
        );
        // A1 and A2 can allocate (ruling R2): the host makes its views again after them
        assert_eq!(
            may_grow.contains(&format!("\n  \"{name}\",\n")),
            class != Class::A0,
            "#{n} {name}: MAY_GROW"
        );
        assert!(
            smoke.contains(&format!("\"{name}\"")),
            "#{n} {name}: the module's export list"
        );
    }
}

#[test]
fn a_group_pass_time_can_carry_its_pass_rows_key() {
    // #12 is a rule, not a field: a group pass's `PassTime.pass_name` is its pass row's `key_hash`. The layout's part
    // is that the two are the same width, so the host's `passMs` key reads the same number from either.
    let time = &render_abi::PassTime::DESC;
    let at = time.fields.iter().position(|f| *f == "pass_name").unwrap();
    assert_eq!((time.types[at], time.lanes(at)), (U32, 1));
    let key = &Pass::DESC.columns[Pass::key_hash.index()];
    assert_eq!((key.scalar, key.lanes), (U32, 1));
}

#[test]
fn every_one_of_the_66_additions_has_a_row_here() {
    let mut seen = [false; 67];
    for c in COLUMNS {
        seen[c.n as usize] = true;
    }
    for f in FIELDS {
        seen[f.n as usize] = true;
    }
    for &(n, ..) in BITS {
        seen[n as usize] = true;
    }
    for &(n, ..) in CONSTANTS {
        seen[n as usize] = true;
    }
    for &(n, ..) in NEW_EXPORTS {
        seen[n as usize] = true;
    }
    seen[12] = true; // the rule, `a_group_pass_time_can_carry_its_pass_rows_key`
    let missing: Vec<usize> = (1..=66).filter(|&n| !seen[n]).collect();
    assert!(
        missing.is_empty(),
        "additions with no layout row: {missing:?}"
    );
}
