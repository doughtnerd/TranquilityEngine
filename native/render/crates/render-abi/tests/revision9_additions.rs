//! Layout revision 9, addition by addition (the core frame's wave 3, section "Layout revision 9"; `layouts.md` section
//! 10). As `revision8_additions.rs` does for revision 8, every number below is written out, not computed: a column's
//! index, scalar, lanes, writer, dirty group and its offset at two capacities (7 and 1,000 rows); a constant's value.
//! Each is checked against the declarations (`FAMILY`, the Rust constants), against the TypeScript the generator writes
//! (`abi.generated.ts`) and against the C header it writes (`render.h`).
//!
//! The numbers: `#1` `View.tone_curve` with the `TONE_CURVE_*` constants, `#2` `View.exposure`; `#3` the vertex
//! layouts with a colour (`MESH_VERTEX_LAYOUT_*` 4 to 7, `mesh_vertex_layout::has_color`); `#4` `Material.uv_rotation`;
//! `#5` `LodGroup.level`, `#6` `LodGroup.hidden` with the `HIDDEN_*` constants; `#7` `DrawLogEntry.viewport` with
//! `draw_log_flags::VIEWPORT_SET`, `#8` `DrawLogEntry.scissor` with `SCISSOR_SET` (appended: the record grows from 40
//! bytes to 80); `#9` the material textures' `TEXTURE_FORMAT_*` and `TEXTURE_GENERATE_MIPS`, `#10` the exports
//! `texture_stage` (A1) and `texture_free` (A2), appended (their bodies come with task C15's merge); `#11` the sampler
//! bit `material_sampler::MIRROR` (wave 3's review). Revision 9 adds no record, table or flag set; `Diagnostics.shaders_made` is revision 7's word, filled from revision 9 on
//! (`render-core`'s tests).

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, Scalar, TableDesc, WireRecord, Writer};
use render_abi::exports::{write_typescript, Class, EXPORTS};
use render_abi::tables::{
    draw_log_flags, hidden, material_sampler, mesh_vertex_layout, texture_format, tone_curve,
};
use render_abi::{
    Diagnostics, DrawLogEntry, FrameSettings, LodGroup, Material, View, ViewRequest, CONSTS, FAMILY,
};

use Scalar::{F32, U32, U8};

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
        Scalar::F32 => "f32",
        _ => unreachable!("revision 9 adds u8 and f32 columns only"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::U8 => 1,
        Scalar::F32 => 4,
        _ => unreachable!("revision 9 adds u8 and f32 columns only"),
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

/// A column revision 9 added: number, table, name, index, scalar, writer, dirty group, offset at 7 and 1,000 rows.
/// Every one is a single lane and cold.
type Col = (
    u32,
    &'static TableDesc,
    &'static str,
    usize,
    Scalar,
    Writer,
    Option<&'static str>,
    u64,
    u64,
);

const COLUMNS: &[Col] = &[
    (
        1,
        &View::DESC,
        "tone_curve",
        30,
        U8,
        Writer::Ts,
        None,
        3872,
        541024,
    ),
    (
        2,
        &View::DESC,
        "exposure",
        31,
        F32,
        Writer::Ts,
        None,
        3888,
        542032,
    ),
    (
        4,
        &Material::DESC,
        "uv_rotation",
        23,
        F32,
        Writer::Ts,
        Some("ALL"),
        944,
        122032,
    ),
    (
        5,
        &LodGroup::DESC,
        "level",
        10,
        U8,
        Writer::Core,
        None,
        512,
        68016,
    ),
    (
        6,
        &LodGroup::DESC,
        "hidden",
        11,
        U8,
        Writer::Core,
        None,
        528,
        69024,
    ),
];

/// Every constant revision 9 added: number, name, value.
const CONSTANTS: &[(u32, &str, u32)] = &[
    (3, "MESH_VERTEX_LAYOUT_POSITION_COLOR", 4),
    (3, "MESH_VERTEX_LAYOUT_POSITION_UV_COLOR", 5),
    (3, "MESH_VERTEX_LAYOUT_POSITION_NORMAL_COLOR", 6),
    (3, "MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV_COLOR", 7),
    (1, "TONE_CURVE_NONE", 0),
    (1, "TONE_CURVE_ACES", 1),
    (1, "TONE_CURVE_AGX", 2),
    (1, "TONE_CURVE_NEUTRAL", 3),
    (6, "HIDDEN_SEEN", 0),
    (6, "HIDDEN_OFF_SCREEN", 1),
    (6, "HIDDEN_OCCLUDED", 2),
    (9, "TEXTURE_FORMAT_RGBA8_SRGB", 1),
    (9, "TEXTURE_FORMAT_RGBA8", 2),
    (9, "TEXTURE_GENERATE_MIPS", 0),
];

#[test]
fn every_new_column_is_where_revision_9_put_it() {
    for &(n, d, name, index, scalar, writer, group, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, 1), "{label}");
        assert_eq!(column.stride(), scalar_bytes(scalar), "{label}");
        assert_eq!(column.writer, writer, "{label}: writer");
        assert_eq!(column.heat, Heat::Cold, "{label}: heat");
        assert_eq!(column.group, group, "{label}: dirty group");
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );
    }
    // they are the last columns of their tables, after revision 8's (and revision 7's, for the LOD group table);
    // revision 11 appended the material's shading model and values after them (revision11_additions.rs), revision 12
    // six more (revision12_additions.rs)
    assert_eq!(View::DESC.columns.len(), 32);
    assert_eq!(Material::DESC.columns.len(), 26 + 6);
    assert_eq!(Material::DESC.columns[23].name, "uv_rotation");
    assert_eq!(LodGroup::DESC.columns.len(), 12);
    assert_eq!(View::DESC.columns[29].name, "present_surface");
    assert_eq!(Material::DESC.columns[22].name, "f0_factor");
    assert_eq!(LodGroup::DESC.columns[9].name, "owner");
    // the view table is full: a packet section's mask is a u32, a bit a column
    assert_eq!(View::DESC.columns.len(), u32::BITS as usize);
    // the LOD group's answer holds a level 0 to 7 and the culled marker, and the states
    assert_eq!(value("LEVEL_CULLED"), 255);
    assert_eq!(
        [hidden::SEEN, hidden::OFF_SCREEN, hidden::OCCLUDED],
        [0, 1, 2]
    );
}

#[test]
fn every_new_column_is_where_the_generated_typescript_puts_it() {
    let ts = typescript();
    for &(n, d, name, index, scalar, writer, group, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let block = ts_table(&ts, d);
        let camel_name = camel(name);
        let writer = match writer {
            Writer::Ts => "ts",
            Writer::Core => "core",
            Writer::Both => "both",
        };
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"{}\", lanes: 1, stride: {}, alignment: 16, writer: \"{writer}\",",
            scalar_name(scalar),
            scalar_bytes(scalar),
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
    for &(n, d, name, index, scalar, _, _, _, at1000) in COLUMNS {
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
        assert_eq!(v(format!("{base}_LANES")), 1, "{label}");
        assert_eq!(
            v(format!("{base}_SIZE")),
            u64::from(scalar_bytes(scalar)),
            "{label}"
        );
        assert_eq!(v(format!("{base}_CHECK_OFFSET")), at1000, "{label}");
    }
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
    // the Rust constants the crates use are the same numbers
    assert_eq!(
        [
            tone_curve::NONE,
            tone_curve::ACES,
            tone_curve::AGX,
            tone_curve::NEUTRAL
        ],
        [0, 1, 2, 3]
    );
    assert_eq!(
        [
            mesh_vertex_layout::POSITION_COLOR,
            mesh_vertex_layout::POSITION_UV_COLOR,
            mesh_vertex_layout::POSITION_NORMAL_COLOR,
            mesh_vertex_layout::POSITION_NORMAL_UV_COLOR
        ],
        [4, 5, 6, 7]
    );
}

#[test]
fn the_vertex_layouts_with_a_colour_put_it_last() {
    // #3: the stride of each of the eight layouts, and what each holds; 8 and on are no layout
    assert_eq!(
        [0u16, 1, 2, 3, 4, 5, 6, 7, 8, 12, 0xffff].map(mesh_vertex_layout::stride),
        [
            Some(12),
            Some(20),
            Some(24),
            Some(32),
            Some(28),
            Some(36),
            Some(40),
            Some(48),
            None,
            None,
            None
        ]
    );
    assert_eq!(
        [0u16, 1, 2, 3, 4, 5, 6, 7, 8].map(mesh_vertex_layout::has_color),
        [false, false, false, false, true, true, true, true, false]
    );
    assert_eq!(
        [0u16, 1, 2, 3, 4, 5, 6, 7, 8].map(mesh_vertex_layout::has_normal),
        [false, false, true, true, false, false, true, true, false]
    );
    assert_eq!(
        [0u16, 1, 2, 3, 4, 5, 6, 7, 8].map(mesh_vertex_layout::has_uv),
        [false, true, false, true, false, true, false, true, false]
    );
}

#[test]
fn the_records_revision_9_did_not_grow_keep_their_strides() {
    // the view request fills the args block with 25 requests and the outcome: revision 9 left it as revision 8 did
    assert_eq!(ViewRequest::STRIDE, 160);
    assert_eq!(FrameSettings::STRIDE, 520);
    // (revision 11 appended its counters: revision11_additions.rs; revision 12 four words more; revision 14
    // one; revision 15 the sixteen of `rows_live_top`, `environment_settled` and `probe_capture`)
    assert_eq!(Diagnostics::STRIDE, 200 + 48 + 16 + 4 + 64 + 8);
}

#[test]
fn the_draw_log_entry_appends_the_viewport_and_the_scissor() {
    let ts = typescript();
    let defines = c_defines();
    let d = &DrawLogEntry::DESC;
    // #7 and #8: name, scalar, lanes, byte offset (the 4-byte header included), after revision 8's `pass_index` (38)
    for (n, name, scalar, lanes, offset) in [
        (7, "viewport", F32, 6u32, 40u32),
        (8, "scissor", U32, 4, 64),
    ] {
        let label = format!("#{n} DrawLogEntry.{name}");
        let i = d
            .fields
            .iter()
            .position(|x| *x == name)
            .unwrap_or_else(|| panic!("{label}: no field"));
        assert_eq!(
            (d.types[i], d.lanes(i), d.offset(i)),
            (scalar, lanes, offset),
            "{label}"
        );
        let ty = if scalar == F32 { "f32" } else { "u32" };
        let entry = format!(
            "    {}: {{ offset: {offset}, type: \"{ty}\", lanes: {lanes} }},\n",
            camel(name)
        );
        assert!(
            ts.contains(&entry),
            "{label}: the TypeScript lacks `{}`",
            entry.trim()
        );
        let base = format!("RENDER_{}_{}", screaming(d.name), name.to_ascii_uppercase());
        assert_eq!(
            c_check::value(&defines, &format!("{base}_OFFSET")),
            u64::from(offset),
            "{label}"
        );
    }
    assert_eq!(d.fields[d.fields.len() - 3], "pass_index");
    assert_eq!(DrawLogEntry::STRIDE, 80);
    assert_eq!(c_check::value(&defines, "RENDER_DRAW_LOG_ENTRY_STRIDE"), 80);
    // the bits that say each was given, after revision 8's two
    assert_eq!(
        [
            draw_log_flags::INDEXED,
            draw_log_flags::INDEX_U32,
            draw_log_flags::VIEWPORT_SET,
            draw_log_flags::SCISSOR_SET
        ],
        [1, 2, 4, 8]
    );
    assert!(ts.contains("  VIEWPORT_SET: 0x4,\n") && ts.contains("  SCISSOR_SET: 0x8,\n"));
    assert_eq!(
        c_check::value(&defines, "RENDER_DRAW_LOG_FLAGS_VIEWPORT_SET"),
        4
    );
    assert_eq!(
        c_check::value(&defines, "RENDER_DRAW_LOG_FLAGS_SCISSOR_SET"),
        8
    );
    // and a record round trips with them, at their bytes
    let draw = DrawLogEntry {
        frame: 3,
        count: 3,
        flags: draw_log_flags::VIEWPORT_SET | draw_log_flags::SCISSOR_SET,
        viewport: [0.0, 0.0, 640.0, 360.0, 0.0, 1.0],
        scissor: [8, 16, 320, 180],
        ..DrawLogEntry::default()
    };
    let bytes = draw.encode();
    assert_eq!(bytes.len(), 80);
    assert_eq!(&bytes[48..52], &640.0f32.to_le_bytes());
    assert_eq!(&bytes[72..76], &320u32.to_le_bytes());
    assert_eq!(DrawLogEntry::decode(&bytes), Ok(draw));
}

#[test]
fn the_texture_exports_are_appended_with_their_classes() {
    // #10: after the core frame's last, in this order, and in the generated `EXPORT_CLASS` and `MAY_GROW`
    let at = EXPORTS
        .iter()
        .position(|e| e.name == "device_attach_null")
        .unwrap();
    let tail: Vec<(&str, Class)> = EXPORTS[at + 1..]
        .iter()
        .map(|e| (e.name, e.class))
        .collect();
    assert_eq!(
        tail,
        [("texture_stage", Class::A1), ("texture_free", Class::A2)]
    );
    let ts = typescript();
    assert!(
        ts.contains("\n  texture_stage: \"A1\",\n") && ts.contains("\n  texture_free: \"A2\",\n")
    );
    assert!(ts.contains("\n  \"texture_stage\",\n") && ts.contains("\n  \"texture_free\",\n"));
    // #9: the Rust constants the core's texture table takes
    assert_eq!(
        [
            texture_format::RGBA8_SRGB,
            texture_format::RGBA8,
            texture_format::GENERATE_MIPS
        ],
        [1, 2, 0]
    );
}

#[test]
fn the_sampler_bit_mirror_is_bit_3_beside_revision_8s() {
    // #11: in the declarations, the TypeScript and the header; revision 8's bits where they were
    assert_eq!(
        [
            material_sampler::CLAMP_U,
            material_sampler::CLAMP_V,
            material_sampler::NEAREST,
            material_sampler::MIRROR
        ],
        [1, 2, 4, 8]
    );
    let ts = typescript();
    let at = ts
        .find("export const MATERIAL_SAMPLER = {")
        .expect("MATERIAL_SAMPLER");
    let block = &ts[at..at + ts[at..].find("} as const;").unwrap()];
    assert!(block.contains("MIRROR: 0x8,"), "{block}");
    let defines = c_defines();
    assert_eq!(
        c_check::value(&defines, "RENDER_MATERIAL_SAMPLER_MIRROR"),
        8,
        "the header"
    );
}
