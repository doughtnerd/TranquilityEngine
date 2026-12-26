//! Layout revision 9, addition by addition (the core frame's wave 3, section "Layout revision 9"; `layouts.md` section
//! 10). As `revision8_additions.rs` does for revision 8, every number below is written out, not computed: a column's
//! index, scalar, lanes, writer, dirty group and its offset at two capacities (7 and 1,000 rows); a constant's value.
//! Each is checked against the declarations (`FAMILY`, the Rust constants), against the TypeScript the generator writes
//! (`abi.generated.ts`) and against the C header it writes (`render.h`).
//!
//! The numbers: `#1` `View.tone_curve` with the `TONE_CURVE_*` constants, `#2` `View.exposure`; `#3` the vertex
//! layouts with a colour (`MESH_VERTEX_LAYOUT_*` 4 to 7, `mesh_vertex_layout::has_color`); `#4` `Material.uv_rotation`;
//! `#5` `LodGroup.level`, `#6` `LodGroup.hidden` with the `HIDDEN_*` constants. Revision 9 adds no record, field, flag
//! or export; `Diagnostics.shaders_made` is revision 7's word, filled from revision 9 on (`render-core`'s tests).

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, Scalar, TableDesc, Writer};
use render_abi::exports::write_typescript;
use render_abi::tables::{hidden, mesh_vertex_layout, tone_curve};
use render_abi::{
    Diagnostics, FrameSettings, LodGroup, Material, View, ViewRequest, CONSTS, FAMILY,
};

use Scalar::{F32, U8};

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
    // they are the last columns of their tables, after revision 8's (and revision 7's, for the LOD group table)
    assert_eq!(View::DESC.columns.len(), 32);
    assert_eq!(Material::DESC.columns.len(), 24);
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
fn no_record_changed_its_stride() {
    // the view request fills the args block with 25 requests and the outcome: revision 9 left it as revision 8 did
    assert_eq!(ViewRequest::STRIDE, 160);
    assert_eq!(FrameSettings::STRIDE, 520);
    assert_eq!(Diagnostics::STRIDE, 200);
}
