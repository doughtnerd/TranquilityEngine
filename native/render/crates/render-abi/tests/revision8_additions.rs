//! Layout revision 8, addition by addition (task C16 of the core frame; `layouts.md` section 9, whose items are
//! numbered `#1` to `#36` here). As `revision7_additions.rs` does for revision 7, every number below is written out,
//! not computed: a column's index, scalar, lanes, writer, dirty group and its offset at two capacities (7 and 1,000
//! rows); a record field's scalar, lanes and byte offset; a flag's bit; a constant's value. Revision 8 declares no
//! export yet (`query_args_ptr` comes with its body at the merge). Each is checked against the declarations
//! (`FAMILY`, the Rust constants), against the TypeScript the generator writes (`abi.generated.ts`) and against the C
//! header it writes (`render.h`).
//!
//! The numbers:
//!
//! - the view: `#1` `prev_view_projection`, `#2` `viewport`, `#3` `prev_jitter`, `#4` `origin_shift`, `#5`
//!   `geometry_targets` (the column, `ViewRequest`'s field and the flag set), `#6` `present_surface` (the column and
//!   `ViewRequest`'s field, with its reserved half word), `#7` pass kind 7, `#8` `load_mask`'s bits;
//! - the material's surface: `#9` to `#22`, its fourteen columns in order; `#23` `surface_flags`; `#24`
//!   `material_sampler` with `MATERIAL_SAMPLER_BITS` and the `MATERIAL_TEXTURE_*` constants;
//! - the build log's items: `#25` `FrameSettings.palette_bytes`; `#26` `QueryRay`, `#27` `RayHit` (and
//!   `RAY_HIT_BOX`), `#28` `QueryRect`, `#29` `DownGrid`, `#30` their block (`query_args_ptr`, `QUERY_ARGS_BYTES`);
//!   `#31` `Diagnostics.pipeline_fallback_draws`, `#32` `pipeline_skipped_draws`; `#33` `MESH_RESIDENCY_*`; `#34`
//!   `DrawLogEntry` and `draw_log_flags`;
//! - the frame: `#35` the core frame's pass names, `#36` `frame_flags::CORE_FRAME`;
//! - amended in place by wave 1's review (nothing read revision 8 yet): `#37` the material's `f0_factor` (column 22,
//!   after `reactive`).
//!
//! A later revision appends after these, so the blocks and the strides of records that may grow are "at least";
//! `FrameSettings`' 520 and `Diagnostics`' 200 are exact (revision 8 took reserved words, it did not append).

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{RecordDesc, Scalar, TableDesc, WireRecord, Writer};
use render_abi::exports::{write_typescript, EXPORTS};
use render_abi::tables::{
    draw_log_flags, geometry_targets, load_mask, material_sampler, material_texture,
    mesh_residency, pass_kind, pass_name, surface_flags, MATERIAL_SAMPLER_BITS, QUERY_ARGS_BYTES,
};
use render_abi::{
    frame_flags, Diagnostics, DownGrid, DrawLogEntry, FrameSettings, Material, Mesh, QueryRay,
    QueryRect, RayHit, View, ViewRequest, CONSTS, FAMILY,
};

use Scalar::{F32, I32, U16, U32, U8};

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

/// A table column revision 8 added: number, table, name, index, scalar, lanes, dirty group, offset at 7 and 1,000 rows.
type Col = (
    u32,
    &'static TableDesc,
    &'static str,
    usize,
    Scalar,
    u32,
    Option<&'static str>,
    u64,
    u64,
);

const ALL: Option<&str> = Some("ALL");

/// Every column revision 8 added; every one is the host's (`Writer::Ts`) and cold.
const COLUMNS: &[Col] = &[
    (
        1,
        &View::DESC,
        "prev_view_projection",
        24,
        F32,
        16,
        None,
        3088,
        431024,
    ),
    (2, &View::DESC, "viewport", 25, F32, 4, None, 3536, 495024),
    (
        3,
        &View::DESC,
        "prev_jitter",
        26,
        F32,
        2,
        None,
        3648,
        511024,
    ),
    (
        4,
        &View::DESC,
        "origin_shift",
        27,
        F32,
        4,
        None,
        3712,
        519024,
    ),
    (
        5,
        &View::DESC,
        "geometry_targets",
        28,
        U16,
        1,
        None,
        3824,
        535024,
    ),
    (
        6,
        &View::DESC,
        "present_surface",
        29,
        U32,
        1,
        None,
        3840,
        537024,
    ),
    (9, &Material::DESC, "base_color", 8, F32, 4, ALL, 272, 33024),
    (10, &Material::DESC, "metallic", 9, F32, 1, ALL, 384, 49024),
    (
        11,
        &Material::DESC,
        "roughness",
        10,
        F32,
        1,
        ALL,
        416,
        53024,
    ),
    (
        12,
        &Material::DESC,
        "normal_scale",
        11,
        F32,
        1,
        ALL,
        448,
        57024,
    ),
    (13, &Material::DESC, "emissive", 12, F32, 4, ALL, 480, 61024),
    (
        14,
        &Material::DESC,
        "base_color_texture",
        13,
        U32,
        1,
        ALL,
        592,
        77024,
    ),
    (
        15,
        &Material::DESC,
        "normal_texture",
        14,
        U32,
        1,
        ALL,
        624,
        81024,
    ),
    (
        16,
        &Material::DESC,
        "metal_rough_texture",
        15,
        U32,
        1,
        ALL,
        656,
        85024,
    ),
    (
        17,
        &Material::DESC,
        "emissive_texture",
        16,
        U32,
        1,
        ALL,
        688,
        89024,
    ),
    (
        18,
        &Material::DESC,
        "uv_transform",
        17,
        F32,
        4,
        ALL,
        720,
        93024,
    ),
    (19, &Material::DESC, "sampler", 18, U16, 1, ALL, 832, 109024),
    (
        20,
        &Material::DESC,
        "surface_flags",
        19,
        U16,
        1,
        ALL,
        848,
        111024,
    ),
    (
        21,
        &Material::DESC,
        "geometry_flags",
        20,
        U8,
        1,
        ALL,
        864,
        113024,
    ),
    (
        22,
        &Material::DESC,
        "reactive",
        21,
        F32,
        1,
        ALL,
        880,
        114032,
    ),
    (
        37,
        &Material::DESC,
        "f0_factor",
        22,
        F32,
        1,
        ALL,
        912,
        118032,
    ),
];

/// A record field revision 8 added: number, record, name, scalar, lanes, byte offset (the 4-byte header included).
type Field = (u32, &'static RecordDesc, &'static str, Scalar, u32, u32);

const FIELDS: &[Field] = &[
    (6, &ViewRequest::DESC, "present_surface", U32, 1, 152),
    (5, &ViewRequest::DESC, "geometry_targets", U16, 1, 156),
    (6, &ViewRequest::DESC, "reserved", U16, 1, 158),
    (25, &FrameSettings::DESC, "palette_bytes", U32, 1, 276),
    // revision 10 took four of the reserved words (revision10_additions.rs)
    // and revision 11 eight more (revision11_additions.rs), revision 12 two (revision12_additions.rs)
    // (revision 14 took two more: revision14_additions.rs; revision 15 four: revision15_additions.rs)
    (25, &FrameSettings::DESC, "reserved", U32, 39, 360),
    (26, &QueryRay::DESC, "origin", F32, 3, 4),
    (26, &QueryRay::DESC, "length", F32, 1, 16),
    (26, &QueryRay::DESC, "direction", F32, 3, 20),
    (27, &RayHit::DESC, "drawable", U32, 1, 4),
    (27, &RayHit::DESC, "distance", F32, 1, 8),
    (27, &RayHit::DESC, "submesh", U16, 1, 12),
    (27, &RayHit::DESC, "flags", U16, 1, 14),
    (28, &QueryRect::DESC, "view", U32, 1, 4),
    (28, &QueryRect::DESC, "rect", F32, 4, 8),
    (28, &QueryRect::DESC, "first_row", U32, 1, 24),
    (28, &QueryRect::DESC, "reserved", U32, 1, 28),
    (29, &DownGrid::DESC, "origin", F32, 2, 4),
    (29, &DownGrid::DESC, "i_step", F32, 2, 12),
    (29, &DownGrid::DESC, "j_step", F32, 2, 20),
    (29, &DownGrid::DESC, "top", F32, 1, 28),
    (29, &DownGrid::DESC, "bottom", F32, 1, 32),
    (29, &DownGrid::DESC, "mask", U32, 1, 36),
    (29, &DownGrid::DESC, "row_start", I32, 1, 40),
    (29, &DownGrid::DESC, "columns", U16, 1, 44),
    (29, &DownGrid::DESC, "rows", U16, 1, 46),
    (
        31,
        &Diagnostics::DESC,
        "pipeline_fallback_draws",
        U32,
        1,
        124,
    ),
    (
        32,
        &Diagnostics::DESC,
        "pipeline_skipped_draws",
        U32,
        1,
        128,
    ),
    (34, &DrawLogEntry::DESC, "frame", U32, 1, 4),
    (34, &DrawLogEntry::DESC, "pass_name", U32, 1, 8),
    (34, &DrawLogEntry::DESC, "pipeline_key", U32, 1, 12),
    (34, &DrawLogEntry::DESC, "first", U32, 1, 16),
    (34, &DrawLogEntry::DESC, "count", U32, 1, 20),
    (34, &DrawLogEntry::DESC, "base_vertex", I32, 1, 24),
    (34, &DrawLogEntry::DESC, "first_instance", U32, 1, 28),
    (34, &DrawLogEntry::DESC, "instance_count", U32, 1, 32),
    (34, &DrawLogEntry::DESC, "flags", U16, 1, 36),
    (34, &DrawLogEntry::DESC, "pass_index", U16, 1, 38),
];

/// The new records: number, record, kind (the opcode's low byte), stride.
const RECORDS: &[(u32, &RecordDesc, u16, u32)] = &[
    (26, &QueryRay::DESC, 21, 32),
    (27, &RayHit::DESC, 22, 16),
    (28, &QueryRect::DESC, 23, 32),
    (29, &DownGrid::DESC, 24, 48),
    // 40 as revision 8 made it; layout revision 9 appended the viewport and the scissor (`revision9_additions.rs`)
    (34, &DrawLogEntry::DESC, 25, 80),
];

/// Every bit revision 8 named: number, set, bit name, bit index.
const BITS: &[(u32, &str, &str, u32)] = &[
    (5, "geometry_targets", "VIEW_DEPTH", 0),
    (5, "geometry_targets", "NORMAL", 1),
    (5, "geometry_targets", "VELOCITY", 2),
    (5, "geometry_targets", "BLUR_VELOCITY", 3),
    (5, "geometry_targets", "REFLECTIVITY", 4),
    (5, "geometry_targets", "ALBEDO", 5),
    (5, "geometry_targets", "REACTIVE", 6),
    (8, "load_mask", "DEPTH", 0),
    (8, "load_mask", "COLOR_0", 1),
    (8, "load_mask", "COLOR_1", 2),
    (8, "load_mask", "COLOR_2", 3),
    (8, "load_mask", "COLOR_3", 4),
    (8, "load_mask", "COLOR_4", 5),
    (8, "load_mask", "COLOR_5", 6),
    (23, "surface_flags", "CORE_COMPOSES", 0),
    (23, "surface_flags", "VERTEX_COLOR", 1),
    (23, "surface_flags", "NORMAL_MAP_GREEN_DOWN", 2),
    (23, "surface_flags", "DEPTH_PREPASS_TRANSPARENT", 3),
    (24, "material_sampler", "CLAMP_U", 0),
    (24, "material_sampler", "CLAMP_V", 1),
    (24, "material_sampler", "NEAREST", 2),
    (34, "draw_log_flags", "INDEXED", 0),
    (34, "draw_log_flags", "INDEX_U32", 1),
    (36, "frame_flags", "CORE_FRAME", 10),
];

/// Every constant revision 8 added: number, name, value.
const CONSTANTS: &[(u32, &str, u32)] = &[
    (7, "PASS_KIND_GEOMETRY", 7),
    (24, "MATERIAL_TEXTURE_BASE_COLOR", 0),
    (24, "MATERIAL_TEXTURE_NORMAL", 1),
    (24, "MATERIAL_TEXTURE_METAL_ROUGH", 2),
    (24, "MATERIAL_TEXTURE_EMISSIVE", 3),
    (24, "MATERIAL_SAMPLER_BITS", 4),
    (27, "RAY_HIT_BOX", 1),
    (30, "QUERY_ARGS_BYTES", 4096),
    (33, "MESH_RESIDENCY_GPU_ONLY", 0),
    (33, "MESH_RESIDENCY_KEPT_FOR_PICKING", 1),
    (33, "MESH_RESIDENCY_KEPT_GENERATED", 2),
    (35, "PASS_NAME_GEOMETRY", 3),
    (35, "PASS_NAME_COLOUR", 4),
    (35, "PASS_NAME_TONEMAP", 5),
    (35, "PASS_NAME_PRESENT", 6),
];

// ---------------------------------------------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------------------------------------------

#[test]
fn every_new_column_is_where_revision_8_put_it() {
    for &(n, d, name, index, scalar, lanes, group, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, lanes), "{label}");
        assert_eq!(column.stride(), scalar_bytes(scalar) * lanes, "{label}");
        assert_eq!(column.writer, Writer::Ts, "{label}: writer");
        assert_eq!(column.group, group, "{label}: dirty group");
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );
    }
    // they came after revision 7's last columns, and a section can still name them all; layout revision 9 appended
    // the view's two and the material's one after them (`revision9_additions.rs`), so these are the counts it left;
    // layout revision 11 appended the material's two more (`revision11_additions.rs`), revision 12 six
    // (`revision12_additions.rs`)
    assert_eq!(View::DESC.columns.len(), 32);
    assert_eq!(Material::DESC.columns.len(), 26 + 6);
    assert_eq!(View::DESC.columns[29].name, "present_surface");
    assert_eq!(Material::DESC.columns[22].name, "f0_factor");
    assert_eq!(View::DESC.columns[23].name, "post");
    assert_eq!(Material::DESC.columns[7].name, "version");
}

#[test]
fn every_new_column_is_where_the_generated_typescript_puts_it() {
    let ts = typescript();
    for &(n, d, name, index, scalar, lanes, group, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let block = ts_table(&ts, d);
        let camel_name = camel(name);
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"{}\", lanes: {lanes}, stride: {}, alignment: 16, writer: \"ts\",",
            scalar_name(scalar),
            scalar_bytes(scalar) * lanes,
        );
        assert!(block.contains(&entry), "{label}: no column entry `{entry}`");
        let line = block.lines().find(|l| l.contains(&entry)).unwrap();
        let group = match group {
            Some(g) => format!("group: \"{g}\","),
            None => "group: null,".to_string(),
        };
        assert!(line.contains(&group), "{label}: {line}");
        assert!(
            block.contains(&format!("\n    {camel_name}: {index},\n")),
            "{label}: the column index {index}"
        );
        assert_eq!(
            ts_check_offsets(block).get(index).copied(),
            Some(at1000),
            "{label}: the generated check offset at 1000 rows"
        );
    }
}

#[test]
fn every_new_column_is_where_the_generated_c_header_puts_it() {
    let defines = c_defines();
    let v = |name: String| c_check::value(&defines, &name);
    for &(n, d, name, index, scalar, lanes, _, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let base = format!(
            "RENDER_{}_COL_{}",
            screaming(d.name),
            name.to_ascii_uppercase()
        );
        assert_eq!(v(base.clone()), index as u64, "{label}: {base}");
        assert_eq!(
            v(format!("{base}_TYPE")),
            c_check::scalar_code(scalar),
            "{label}"
        );
        assert_eq!(v(format!("{base}_LANES")), u64::from(lanes), "{label}");
        assert_eq!(
            v(format!("{base}_SIZE")),
            u64::from(scalar_bytes(scalar) * lanes),
            "{label}"
        );
        assert_eq!(v(format!("{base}_CHECK_OFFSET")), at1000, "{label}");
    }
}

#[test]
fn every_new_record_field_is_at_its_offset() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, d, name, scalar, lanes, offset) in FIELDS {
        let label = format!("#{n} {}.{name}", d.name);
        let i = d
            .fields
            .iter()
            .position(|x| *x == name)
            .unwrap_or_else(|| panic!("{label}: no such field"));
        assert_eq!(
            (d.types[i], d.lanes(i), d.offset(i)),
            (scalar, lanes, offset),
            "{label}"
        );
        assert!(
            offset + scalar_bytes(scalar) * lanes <= d.stride,
            "{label}: past the stride"
        );
        let entry = format!(
            "    {}: {{ offset: {offset}, type: \"{}\", lanes: {lanes} }},\n",
            camel(name),
            scalar_name(scalar),
        );
        assert!(
            ts_record(&ts, d).contains(&entry),
            "{label}: the TypeScript lacks `{}`",
            entry.trim()
        );
        let base = format!("RENDER_{}_{}", screaming(d.name), name.to_ascii_uppercase());
        let v = |suffix: &str| c_check::value(&defines, &format!("{base}_{suffix}"));
        assert_eq!(v("OFFSET"), u64::from(offset), "{label}: {base}_OFFSET");
        assert_eq!(v("LANES"), u64::from(lanes), "{label}: lanes");
        assert_eq!(v("TYPE"), c_check::scalar_code(scalar), "{label}: type");
    }
}

#[test]
fn the_records_keep_or_take_their_strides_as_revision_8_says() {
    // revision 8 took reserved words of these two, so their strides are exact
    assert_eq!(FrameSettings::STRIDE, 520);
    // (revision 11 appended its counters after `shaders_made`: revision11_additions.rs; revision 12 four words more;
    // revision 14 one; revision 15 the sixteen of `rows_live_top`, `environment_settled` and `probe_capture`)
    assert_eq!(Diagnostics::STRIDE, 200 + 48 + 16 + 4 + 64 + 8);
    assert!(Diagnostics::DESC.fields.iter().all(|f| *f != "reserved"));
    // the view request grew after `world` by two fields and a half word, to the next word
    assert!(ViewRequest::STRIDE >= 160);
    let ts = typescript();
    let defines = c_defines();
    let v = |name: &str| c_check::value(&defines, name);
    // the new records follow revision 7's last, kinds 21 to 25 of the render family, at the strides B10 gave
    let first = FAMILY
        .records
        .iter()
        .position(|r| r.name == "Occluder")
        .unwrap()
        + 1;
    for (k, &(n, d, kind, stride)) in RECORDS.iter().enumerate() {
        let label = format!("#{n} {}", d.name);
        assert_eq!(FAMILY.records[first + k].name, d.name, "{label}: its place");
        let opcode = (u16::from(render_abi::RENDER) << 8) | kind;
        assert_eq!((d.opcode, d.stride), (opcode, stride), "{label}");
        let block = ts_record(&ts, d);
        assert!(
            block.contains(&format!("  stride: {stride},\n")),
            "{label}: the TypeScript"
        );
        assert_eq!(
            v(&format!("RENDER_{}_STRIDE", screaming(d.name))),
            u64::from(stride),
            "{label}"
        );
        assert_eq!(
            v(&format!("RENDER_{}_OPCODE", screaming(d.name))),
            u64::from(opcode),
            "{label}"
        );
    }
    assert_eq!(
        (
            QueryRay::STRIDE,
            RayHit::STRIDE,
            QueryRect::STRIDE,
            DownGrid::STRIDE,
            DrawLogEntry::STRIDE
        ),
        (32, 16, 32, 48, 80)
    );
}

#[test]
fn the_new_records_round_trip() {
    let ray = QueryRay {
        origin: [1.0, 2.0, 3.0],
        length: f32::INFINITY,
        direction: [0.0, -1.0, 0.0],
    };
    assert_eq!(QueryRay::decode(&ray.encode()), Ok(ray));
    let hit = RayHit {
        drawable: 9,
        distance: 2.5,
        submesh: 3,
        flags: 1,
    };
    assert_eq!(RayHit::decode(&hit.encode()), Ok(hit));
    let rect = QueryRect {
        view: 1,
        rect: [0.25, 0.25, 0.5, 0.5],
        first_row: 17,
        reserved: 0,
    };
    assert_eq!(QueryRect::decode(&rect.encode()), Ok(rect));
    let grid = DownGrid {
        origin: [-4.0, 4.0],
        i_step: [0.5, 0.0],
        j_step: [0.0, 0.5],
        top: 100.0,
        bottom: -100.0,
        mask: 0xffff_ffff,
        row_start: -3,
        columns: 16,
        rows: 8,
    };
    assert_eq!(DownGrid::decode(&grid.encode()), Ok(grid));
    let draw = DrawLogEntry {
        frame: 12,
        pass_name: pass_name::GEOMETRY,
        pipeline_key: 1 << 24 | 5,
        first: 0,
        count: 36,
        base_vertex: -2,
        first_instance: 4,
        instance_count: 2,
        flags: draw_log_flags::INDEXED | draw_log_flags::INDEX_U32,
        pass_index: 1,
        ..DrawLogEntry::default()
    };
    let bytes = draw.encode();
    assert_eq!(DrawLogEntry::decode(&bytes), Ok(draw));
    assert_eq!(&bytes[24..28], &(-2i32).to_le_bytes());
    // a reader refuses a record of another kind
    assert!(RayHit::decode(&ray.encode()).is_err());
    // and the two records that took reserved words keep what they had
    let settings = FrameSettings {
        palette_bytes: 4096,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(&bytes[276..280], &4096u32.to_le_bytes());
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
    let diagnostics = Diagnostics {
        pipeline_fallback_draws: 3,
        pipeline_skipped_draws: 4,
        ..Diagnostics::default()
    };
    let bytes = diagnostics.encode();
    assert_eq!(
        (&bytes[124..128], &bytes[128..132]),
        (&3u32.to_le_bytes()[..], &4u32.to_le_bytes()[..])
    );
    assert_eq!(Diagnostics::decode(&bytes), Ok(diagnostics));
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
    // the five new sets come after revision 7's last, in this order
    let names: Vec<&str> = FAMILY.flags.iter().map(|f| f.name).collect();
    let at = names.iter().position(|n| *n == "lod_group_flags").unwrap();
    assert_eq!(
        names[at + 1..at + 6],
        [
            "geometry_targets",
            "load_mask",
            "surface_flags",
            "material_sampler",
            "draw_log_flags"
        ]
    );
    // the Rust constants, of the widths of the columns and fields that hold them
    let targets: u16 = geometry_targets::VIEW_DEPTH | geometry_targets::REACTIVE;
    assert_eq!(targets, 0b100_0001);
    let load: u8 = load_mask::DEPTH | load_mask::COLOR_5;
    assert_eq!(load, 0b100_0001);
    let surface: u16 = surface_flags::CORE_COMPOSES;
    assert_eq!(surface, 1);
    let sampler: u8 =
        material_sampler::CLAMP_U | material_sampler::CLAMP_V | material_sampler::NEAREST;
    assert!(
        u32::from(sampler) < 1 << MATERIAL_SAMPLER_BITS,
        "a texture's sampler bits fit its nibble"
    );
    // four textures' nibbles fill the sampler column's u16
    assert_eq!(MATERIAL_SAMPLER_BITS * 4, 16);
    assert_eq!(
        Material::DESC.columns[Material::sampler.index()].scalar,
        U16
    );
    assert_eq!(
        View::DESC.columns[View::geometry_targets.index()].scalar,
        U16
    );
    assert_eq!(frame_flags::CORE_FRAME, 1 << 10);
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
    assert_eq!(pass_kind::GEOMETRY, 7);
    assert_eq!(
        [
            pass_name::CASCADES_BEFORE,
            pass_name::CASCADES_AFTER,
            pass_name::GEOMETRY,
            pass_name::COLOUR
        ],
        [1, 2, 3, 4]
    );
    assert_eq!([pass_name::TONEMAP, pass_name::PRESENT], [5, 6]);
    assert_eq!(
        [
            mesh_residency::GPU_ONLY,
            mesh_residency::KEPT_FOR_PICKING,
            mesh_residency::KEPT_GENERATED
        ],
        [0, 1, 2]
    );
    // `Mesh.residency` holds them
    assert_eq!(Mesh::DESC.columns[Mesh::residency.index()].scalar, U8);
    assert_eq!(
        [
            material_texture::BASE_COLOR,
            material_texture::NORMAL,
            material_texture::METAL_ROUGH,
            material_texture::EMISSIVE
        ],
        [0, 1, 2, 3]
    );
    assert_eq!(QUERY_ARGS_BYTES, 4096);
    // the block holds the largest query's record and a full answer after it
    assert!(QUERY_ARGS_BYTES >= DownGrid::STRIDE + 64 * RayHit::STRIDE);
}

#[test]
fn the_exports_are_not_changed_here() {
    // `query_args_ptr` (#30) is declared with its body at C16's merge (the committed module, and the host's typing of
    // its exports, `CoreMemory.ts`, are the coordinator's): until then the core frame's last export is the last
    // (layout revision 9 appended `texture_stage` and `texture_free` after it: `revision9_additions.rs`)
    let ts = typescript();
    let at = EXPORTS
        .iter()
        .position(|e| e.name == "device_attach_null")
        .unwrap();
    assert_eq!(
        EXPORTS[at + 1..].iter().map(|e| e.name).collect::<Vec<_>>(),
        ["texture_stage", "texture_free"]
    );
    assert!(
        !ts.contains("\n  query_args_ptr: \""),
        "not in EXPORT_CLASS"
    );
}

#[test]
fn every_one_of_the_37_additions_has_a_row_here() {
    let mut seen = [false; 38];
    for c in COLUMNS {
        seen[c.0 as usize] = true;
    }
    for f in FIELDS {
        seen[f.0 as usize] = true;
    }
    for r in RECORDS {
        seen[r.0 as usize] = true;
    }
    for b in BITS {
        seen[b.0 as usize] = true;
    }
    for c in CONSTANTS {
        seen[c.0 as usize] = true;
    }
    let missing: Vec<usize> = (1..=37).filter(|&n| !seen[n]).collect();
    assert!(
        missing.is_empty(),
        "additions with no layout row: {missing:?}"
    );
}
