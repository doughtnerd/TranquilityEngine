//! The generators (TypeScript and C, feature `gen`) on the shapes the render core's layout revision 7 brought to them
//! (task C19; `docs/plans/2026-12-render-core-stages-rev7.md`): a list of doubles led by an `f64 × 3` column, whose
//! 24-byte stride is the first that is not a power of two (table 20, `ViewParams`); an `i16` column (`LodGroup.force_level`,
//! `ViewParams.preview_level`); a row table of a single dirty group (table 19); a flag set one byte wide whose top bit is
//! used (`tier_flags`); a record whose `f64` follows an odd count of `u32` (`OccluderGeometry`) and one with an `f32 × 6`
//! array (`Occluder`). The offsets are written out by hand from the layout rule (every column on 16 bytes; a record's
//! field on its own width, after the 4-byte header), so a generator that lays any of these out another way fails here,
//! whatever the render family declares. Run with `cargo test --features gen`.
#![cfg(feature = "gen")]

#[path = "support/c_check.rs"]
mod c_check;

use myco_wire::gen::c::header;
use myco_wire::gen::typescript;
use myco_wire::{wire_columns, wire_flags, wire_record, AbiDesc, Const, WireRecord};

wire_columns! {
    /// Table 20's shape: a list, doubles first.
    pub list Params: family(0x73, 1), id(20), rows(u32), align(16) {
        /// Three doubles: 24 bytes a row.
        hot   eye: [f64; 3] @ Ts, loop(lod);
        /// A double.
        hot   fov_y: f64 @ Ts, loop(lod);
        /// Another.
        hot   near: f64 @ Ts, loop(lod);
        /// A mask.
        hot   layer_mask: u32 @ Ts, loop(lod);
        /// A byte.
        hot   level_offset: u8 @ Ts, loop(lod);
        /// A byte after a byte.
        hot   lod_parent: u8 @ Ts, loop(lod);
        /// A signed half word.
        hot   preview_level: i16 @ Ts, loop(lod);
        /// An unsigned half word.
        cold  target_width: u16 @ Ts;
        /// A word.
        cold  owner: u32 @ Ts;
    }
}

wire_columns! {
    /// Table 19's shape: a row table of one dirty group.
    pub table Groups: family(0x73, 1), id(19), rows(u32), align(16) {
        /// Flags.
        hot   flags: u16 @ Ts, loop(lod), group(ALL);
        /// A sphere.
        hot   sphere: [f32; 4] @ Ts, loop(lod), group(ALL);
        /// A size.
        hot   size: f32 @ Ts, loop(lod), group(ALL);
        /// Eight heights.
        hot   heights: [f32; 8] @ Ts, loop(lod), group(ALL);
        /// A count.
        hot   count: u8 @ Ts, loop(lod), group(ALL);
        /// A signed level, -1 for none.
        hot   force_level: i16 @ Ts, loop(lod), group(ALL);
    }
    dirty_groups { ALL }
}

wire_record! {
    /// `OccluderGeometry`'s shape: six words, then a double on 8.
    pub struct Geometry: family(0x73, 1), kind(19) {
        /// An address.
        positions: u32,
        /// A count.
        vertex_count: u32,
        /// An address.
        indices: u32,
        /// A count.
        triangle_count: u32,
        /// An address.
        errors: u32,
        /// An address.
        neighbors: u32,
        /// A double after an odd count of words (with the header): 4 bytes of padding before it.
        diagonal: f64,
    }
}

wire_record! {
    /// `Occluder`'s shape: two words, six floats, a word.
    pub struct Box6: family(0x73, 1), kind(20) {
        /// An address.
        geometries: u32,
        /// A count.
        geometry_count: u32,
        /// A box: min xyz, max xyz.
        local: [f32; 6],
        /// A word.
        opaque: u32,
    }
}

wire_flags! {
    /// `tier_flags`' shape: a byte, its top bit used.
    pub mod tier_bits: u8 {
        /// The low bit.
        FIRST = 0;
        /// The top bit of the byte.
        TOP = 7;
    }
}

const ABI: AbiDesc = AbiDesc {
    name: "seven",
    id: 0x73,
    version: 1,
    doc: "Revision 7's shapes.",
    records: &[Geometry::DESC, Box6::DESC],
    tables: &[Groups::DESC, Params::DESC],
    consts: &[Const {
        name: "BATCH_RUNS_MOST",
        value: 64,
        doc: "A constant.",
    }],
    flags: &[tier_bits::DESC],
};

/// The list's columns at 7 and at 1,000 rows, and its block's bytes: each column starts on 16 bytes after the last.
/// At 7: eye 0 (168 bytes, to 176), fov_y 176 (56, to 240), near 240 (to 304), layer_mask 304 (28, to 336),
/// level_offset 336 (7, to 352), lod_parent 352 (to 368), preview_level 368 (14, to 384), target_width 384 (to 400),
/// owner 400 (28: 428 bytes).
const PARAMS_AT_7: [u64; 9] = [0, 176, 240, 304, 336, 352, 368, 384, 400];
const PARAMS_AT_1000: [u64; 9] = [0, 24000, 32000, 40000, 44000, 45008, 46016, 48016, 50016];
/// The row table's, its hidden `dirty` (u8) and `gen` (u16) first.
const GROUPS_AT_7: [u64; 8] = [0, 16, 32, 48, 160, 192, 416, 432];
const GROUPS_AT_1000: [u64; 8] = [0, 1008, 3008, 5008, 21008, 25008, 57008, 58016];

#[test]
fn the_layout_rule_puts_the_columns_where_the_hand_counts_say() {
    for (i, (&at7, &at1000)) in PARAMS_AT_7.iter().zip(&PARAMS_AT_1000).enumerate() {
        assert_eq!(
            Params::DESC.column_offset(i, 7),
            at7,
            "Params column {i} at 7"
        );
        assert_eq!(
            Params::DESC.column_offset(i, 1000),
            at1000,
            "Params column {i} at 1000"
        );
    }
    assert_eq!(
        (Params::block_bytes(7), Params::block_bytes(1000)),
        (428, 54016)
    );
    for (i, (&at7, &at1000)) in GROUPS_AT_7.iter().zip(&GROUPS_AT_1000).enumerate() {
        assert_eq!(
            Groups::DESC.column_offset(i, 7),
            at7,
            "Groups column {i} at 7"
        );
        assert_eq!(
            Groups::DESC.column_offset(i, 1000),
            at1000,
            "Groups column {i} at 1000"
        );
    }
    assert_eq!(
        (Groups::block_bytes(7), Groups::block_bytes(1000)),
        (446, 60016)
    );
    // the records: header 4, six words to 28, padding to 32, the double: 40
    assert_eq!(Geometry::STRIDE, 40);
    assert_eq!(Box6::STRIDE, 40);
}

#[test]
fn the_typescript_carries_the_shapes() {
    let ts = typescript(&ABI);
    // the list: the 24-byte column, the doubles, the signed half word; its check offsets at 1,000 rows
    assert!(ts.contains(
        "{ name: \"eye\", scalar: \"f64\", lanes: 3, stride: 24, alignment: 16, writer: \"ts\", heat: \"hot\", group: null, loops: [\"lod\"] },"
    ));
    assert!(ts.contains(
        "{ name: \"previewLevel\", scalar: \"i16\", lanes: 1, stride: 2, alignment: 16, writer: \"ts\", heat: \"hot\", group: null, loops: [\"lod\"] },"
    ));
    let list: Vec<String> = PARAMS_AT_1000.iter().map(u64::to_string).collect();
    assert!(ts.contains(&format!(
        "check: {{ capacity: 1000, offsets: [{}], bytes: 54016 }},",
        list.join(", ")
    )));
    // the row table: one group, ALL, bit 0; its `forceLevel` an i16
    assert!(ts.contains("  groups: {\n    ALL: 0x1,\n  },"));
    assert!(ts.contains(
        "{ name: \"forceLevel\", scalar: \"i16\", lanes: 1, stride: 2, alignment: 16, writer: \"ts\", heat: \"hot\", group: \"ALL\", loops: [\"lod\"] },"
    ));
    let rows: Vec<String> = GROUPS_AT_1000.iter().map(u64::to_string).collect();
    assert!(ts.contains(&format!(
        "check: {{ capacity: 1000, offsets: [{}], bytes: 60016 }},",
        rows.join(", ")
    )));
    // the views over an i16 and an f64 column
    assert!(ts.contains("i16: Int16Array,") && ts.contains("f64: Float64Array,"));
    // the records
    assert!(ts.contains("    diagonal: { offset: 32, type: \"f64\", lanes: 1 },"));
    assert!(ts.contains("    neighbors: { offset: 24, type: \"u32\", lanes: 1 },"));
    assert!(ts.contains("    local: { offset: 12, type: \"f32\", lanes: 6 },"));
    assert!(ts.contains("    opaque: { offset: 36, type: \"u32\", lanes: 1 },"));
    assert_eq!(ts.matches("  stride: 40,\n").count(), 2);
    // the byte-wide set: its top bit
    assert!(ts.contains("export const TIER_BITS = {"));
    assert!(ts.contains("  TOP: 0x80,"));
    assert!(ts.contains("export const BATCH_RUNS_MOST = 64;"));
}

#[test]
fn the_c_header_carries_the_shapes() {
    let h = header(&ABI);
    assert!(c_check::agrees(&ABI, &h) > 60);
    let d = c_check::defines(&h);
    let v = |name: &str| c_check::value(&d, name);
    for (i, &at1000) in PARAMS_AT_1000.iter().enumerate() {
        let column = Params::DESC.columns[i].name.to_ascii_uppercase();
        assert_eq!(
            v(&format!("SEVEN_PARAMS_COL_{column}_CHECK_OFFSET")),
            at1000,
            "{column}"
        );
    }
    for (i, &at1000) in GROUPS_AT_1000.iter().enumerate() {
        let column = Groups::DESC.columns[i].name.to_ascii_uppercase();
        assert_eq!(
            v(&format!("SEVEN_GROUPS_COL_{column}_CHECK_OFFSET")),
            at1000,
            "{column}"
        );
    }
    assert_eq!(v("SEVEN_PARAMS_COL_EYE_SIZE"), 24);
    assert!(h.contains("typedef double SevenParamsEye[3];\n"));
    assert!(h.contains("typedef int16_t SevenParamsPreviewLevel;\n"));
    assert!(h.contains("typedef int16_t SevenGroupsForceLevel;\n"));
    assert_eq!(v("SEVEN_GROUPS_GROUP_ALL"), 1);
    // the record: 4 bytes of padding before the double, which C would also insert, written out
    assert_eq!(v("SEVEN_GEOMETRY_DIAGONAL_OFFSET"), 32);
    assert_eq!(v("SEVEN_GEOMETRY_STRIDE"), 40);
    let pad = h
        .find("    uint32_t neighbors;\n    uint8_t pad_0_[4];\n")
        .expect("the padding is written out after the sixth word");
    assert!(h[pad..].find("    double diagonal;\n").is_some());
    assert_eq!(v("SEVEN_BOX6_LOCAL_OFFSET"), 12);
    assert_eq!(v("SEVEN_BOX6_LOCAL_LANES"), 6);
    assert!(h.contains("    float local[6];\n"));
    assert_eq!(v("SEVEN_TIER_BITS_TOP"), 0x80);
    assert_eq!(v("SEVEN_BATCH_RUNS_MOST"), 64);
}

#[test]
fn a_c_compiler_builds_the_shapes_and_their_static_asserts() {
    match c_check::compile(&ABI, &header(&ABI), "seven.h", "seven") {
        Some(cc) => eprintln!("gen_revision7_shapes: compiled with {cc}"),
        None => eprintln!("gen_revision7_shapes: no C compiler found; compile check skipped"),
    }
}
