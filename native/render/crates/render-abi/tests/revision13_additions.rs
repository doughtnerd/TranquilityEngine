//! Layout revision 13, addition by addition (milestone CM3's seam S0j, wave 3's step 3; `layouts.md` section 24). As
//! `revision12_additions.rs` does for revision 12, every number below is written out, not computed: a column's index,
//! scalar, lanes, writer, heat, dirty group and its offset at two capacities (7 and 1,000 rows); a constant's value.
//! Each is checked against the declarations (`FAMILY`, the Rust constants), against the TypeScript the generator
//! writes (`abi.generated.ts`) and against the C header it writes (`render.h`).
//!
//! The numbers: `#1` a terrain's matrix (`Terrain.world`; the review's K34); `#2` its material row
//! (`Terrain.material`; K35); `#3` a patch's corner in its terrain's own space (`TerrainPatch.corner`; K34); `#4` a
//! detail row's own columns (`TerrainDetail.first_instance`, `sway`, `density`, `mesh_height`, `material_count`);
//! `#5` a slot of the details' instances (`TERRAIN_DETAIL_SLOT_*`). Revision 13 adds no table, no record, no bit and
//! no export, and retires two columns in place (`Terrain.origin`, `TerrainPatch.origin`: kept, read by nothing).

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, Scalar, TableDesc, Writer};
use render_abi::exports::{write_typescript, EXPORTS};
use render_abi::tables::terrain_detail_slot;
use render_abi::{Terrain, TerrainDetail, TerrainPatch, ABI_VERSION, CONSTS, FAMILY};

use Heat::{Cold, Hot};
use Scalar::{F32, U16, U32};

/// `ABI_VERSION` of layout revision 12 (`layouts.md` section 13), the modules built before this revision.
const REVISION_12: u32 = 0x634e_d689;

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
        Scalar::U16 => "u16",
        Scalar::U32 => "u32",
        Scalar::F32 => "f32",
        _ => unreachable!("revision 13 adds u16, u32 and f32 only"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::U16 => 2,
        _ => 4,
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

/// A column revision 13 added: number, table, name, index (a row table's hidden two counted), scalar, lanes, heat,
/// dirty group, offset at 7 and 1,000 rows. Each is written by TypeScript.
type Column = (
    u32,
    &'static TableDesc,
    &'static str,
    usize,
    Scalar,
    u32,
    Heat,
    Option<&'static str>,
    u64,
    u64,
);

const ALL: Option<&str> = Some("ALL");

#[rustfmt::skip]
const COLUMNS: &[Column] = &[
    // #1, #2: after revision 11's last column of the terrain table (`owner`, 12)
    (1, &Terrain::DESC, "world", 13, F32, 16, Hot, ALL, 1408, 194_016),
    (2, &Terrain::DESC, "material", 14, U32, 1, Cold, ALL, 1856, 258_016),
    // #3: after the patch list's last (`stitch`, 6); a list has no hidden column and no dirty group
    (3, &TerrainPatch::DESC, "corner", 7, F32, 2, Hot, None, 256, 30_016),
    // #4: after the detail table's last (`kind`, 12)
    (4, &TerrainDetail::DESC, "first_instance", 13, U32, 1, Cold, ALL, 656, 86_016),
    (4, &TerrainDetail::DESC, "sway", 14, F32, 1, Cold, ALL, 688, 90_016),
    (4, &TerrainDetail::DESC, "density", 15, F32, 1, Cold, ALL, 720, 94_016),
    (4, &TerrainDetail::DESC, "mesh_height", 16, F32, 1, Cold, ALL, 752, 98_016),
    (4, &TerrainDetail::DESC, "material_count", 17, U16, 1, Cold, ALL, 784, 102_016),
];

/// A table revision 13 appended to: its columns (a row table's hidden two included), a row's bytes, its block's
/// bytes at 1,000 rows, before and after.
#[rustfmt::skip]
const TABLES: &[(&TableDesc, [usize; 2], [u32; 2], [u64; 2])] = &[
    (&Terrain::DESC, [13, 15], [194, 262], [194_016, 262_016]),
    (&TerrainPatch::DESC, [7, 8], [30, 38], [30_008, 38_016]),
    (&TerrainDetail::DESC, [13, 18], [86, 104], [86_008, 104_016]),
];

/// Every constant revision 13 added: number, name, value.
const CONSTANTS: &[(u32, &str, u32)] = &[
    (5, "TERRAIN_DETAIL_SLOT_BYTES", 64),
    (5, "TERRAIN_DETAIL_SLOT_RANDOM", 3),
    (5, "TERRAIN_DETAIL_SLOT_NOISE", 7),
    (5, "TERRAIN_DETAIL_SLOT_ROW", 11),
];

#[test]
fn every_new_column_is_where_revision_13_put_it() {
    for &(n, d, name, index, scalar, lanes, heat, group, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, lanes), "{label}");
        assert_eq!(column.stride(), scalar_bytes(scalar) * lanes, "{label}");
        assert_eq!(column.writer, Writer::Ts, "{label}: writer");
        assert_eq!(column.heat, heat, "{label}: heat");
        assert_eq!(column.group, group, "{label}: dirty group");
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );
    }
}

#[test]
fn the_three_tables_grow_at_their_ends_and_nothing_before_moves() {
    for &(d, columns, row, block) in TABLES {
        assert_eq!(d.columns.len(), columns[1], "{}: columns", d.name);
        assert_eq!(
            d.columns.iter().map(|c| c.stride()).sum::<u32>(),
            row[1],
            "{}: a row's bytes",
            d.name
        );
        assert_eq!(d.block_bytes(1000), block[1], "{}: 1,000 rows", d.name);
        // what revision 12 had: the columns before the new ones, a row of them
        assert_eq!(
            d.columns[..columns[0]].iter().map(|c| c.stride()).sum::<u32>(),
            row[0],
            "{}: a row of revision 12",
            d.name
        );
        // the first new column starts where revision 12's block ended, on its alignment
        assert_eq!(
            d.column_offset(columns[0], 1000),
            block[0].next_multiple_of(16),
            "{}",
            d.name
        );
    }
    // revision 11's last columns stand where they were (revision11_additions.rs), the retired ones among them
    let at = |d: &TableDesc, name: &str| {
        let index = d.columns.iter().position(|c| c.name == name).unwrap();
        (index, d.column_offset(index, 1000))
    };
    assert_eq!(at(&Terrain::DESC, "owner"), (12, 190_016));
    assert_eq!(at(&Terrain::DESC, "origin"), (3, 5008));
    assert_eq!(at(&TerrainPatch::DESC, "stitch"), (6, 29_008));
    assert_eq!(at(&TerrainPatch::DESC, "origin"), (1, 4000));
    assert_eq!(at(&TerrainDetail::DESC, "kind"), (12, 85_008));
    assert_eq!(at(&TerrainDetail::DESC, "healthy"), (8, 45_008));
    // a retired column keeps its type: a module's offsets after it do not move
    let origin = &Terrain::DESC.columns[3];
    assert_eq!((origin.scalar, origin.lanes), (F32, 4));
    let origin = &TerrainPatch::DESC.columns[1];
    assert_eq!((origin.scalar, origin.lanes), (F32, 2));
    // every table still fits a packet section's mask, a bit a column
    for &(d, ..) in TABLES {
        assert!(d.columns.len() <= u32::BITS as usize, "{}", d.name);
    }
}

#[test]
fn every_new_column_is_where_the_generated_typescript_and_c_header_put_it() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, d, name, index, scalar, lanes, heat, group, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let block = ts_table(&ts, d);
        let camel_name = camel(name);
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"{}\", lanes: {lanes}, stride: {}, alignment: 16, writer: \"ts\", heat: \"{}\", group: {},",
            scalar_name(scalar),
            scalar_bytes(scalar) * lanes,
            if heat == Hot { "hot" } else { "cold" },
            match group {
                Some(g) => format!("\"{g}\""),
                None => "null".to_string(),
            },
        );
        assert!(block.contains(&entry), "{label}: no column entry `{entry}`");
        assert!(
            block.contains(&format!("\n    {camel_name}: {index},\n")),
            "{label}: the column index {index}"
        );
        assert_eq!(
            ts_check_offsets(block).get(index).copied(),
            Some(at1000),
            "{label}: the generated check offset at 1000 rows"
        );
        let base = format!(
            "RENDER_{}_COL_{}",
            screaming(d.name),
            name.to_ascii_uppercase()
        );
        let v = |name: String| c_check::value(&defines, &name);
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
    // every constant of a slot is listed above
    assert_eq!(
        CONSTS
            .iter()
            .filter(|c| c.name.starts_with("TERRAIN_DETAIL_SLOT_"))
            .count(),
        CONSTANTS.len()
    );
    // a slot is a matrix of 16 words; the values ride in three of its four `w` lanes (words 3, 7, 11, 15), where an
    // affine matrix holds 0, 0, 0, 1
    assert_eq!(terrain_detail_slot::BYTES, 16 * 4);
    for word in [
        terrain_detail_slot::RANDOM,
        terrain_detail_slot::NOISE,
        terrain_detail_slot::ROW,
    ] {
        assert_eq!(word % 4, 3, "word {word} is a `w` lane");
        assert!(word * 4 < terrain_detail_slot::BYTES);
    }
}

#[test]
fn revision_13_adds_no_table_no_record_and_no_export_and_is_another_version() {
    // (31 tables and 25 records until revision 15's: revision15_additions.rs)
    assert_eq!(FAMILY.tables[30].name, "Lightmap");
    assert_eq!(FAMILY.records[24].name, "DrawLogEntry");
    // the exports the terrain's host half calls are older than this revision
    for name in ["texture_alloc", "texture_write", "table_column_ptr"] {
        assert!(EXPORTS.iter().any(|e| e.name == name), "{name}");
    }
    // a module of revision 12 is refused by a host of this one: the version is another
    assert_ne!(ABI_VERSION, REVISION_12);
    // (0xdf9e_2d41 was revision 13's, until revision 14: revision14_additions.rs)
    assert_ne!(ABI_VERSION, 0xdf9e_2d41);
}
