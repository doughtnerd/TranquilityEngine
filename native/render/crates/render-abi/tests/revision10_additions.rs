//! Layout revision 10, addition by addition (milestone CM2's seam S0a; `layouts.md` section 11). As
//! `revision9_additions.rs` does for revision 9, every number below is written out, not computed: a column's index,
//! scalar, lanes, writer, dirty group and its offset at two capacities (7 and 1,000 rows); a record field's offset; a
//! constant's value; a bit. Each is checked against the declarations (`FAMILY`, the Rust constants), against the
//! TypeScript the generator writes (`abi.generated.ts`) and against the C header it writes (`render.h`).
//!
//! The numbers: `#1` the pass table's and the cascade view table's writer, `Both` on every column (ruling R79: the
//! core's plan writes a core frame's shadow rows); `#2` `Pass.graph_target` with the `SHADOW_TARGET_*` constants; `#3`
//! `CascadeView.split`; `#4` `PlanSummary.cascade_count` (appended: the record grows from 96 bytes to 100); `#5` the
//! tier's shadow values in `FrameSettings`' reserved words (`shadow_map_log2`, `shadow_cascades`, `cascaded_lights`,
//! `cascade_lambda`, `cascade_blend`, `shadow_caster_threshold`); `#6` `tier_flags::SOFT_SHADOWS`; `#7`
//! `light_flags::CASCADED`; `#8` the reserved byte named `max_frames_in_flight`; `#9` the shadow maps' pass names
//! `PASS_NAME_SHADOW_FIRST` and `PASS_NAME_SHADOW_MOST`; `#10` `CASCADES_MOST` and `CASCADED_LIGHTS_MOST`. Revision 10
//! adds no table, record, flag set or export.

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, Scalar, TableDesc, WireRecord, Writer};
use render_abi::exports::write_typescript;
use render_abi::tables::{
    light_flags, pass_name, shadow_target, tier_flags, CASCADED_LIGHTS_MOST, CASCADES_MOST,
};
use render_abi::{CascadeView, FrameSettings, Pass, PlanSummary, CONSTS, FAMILY};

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
        Scalar::U32 => "u32",
        Scalar::F32 => "f32",
        _ => unreachable!("revision 10 adds u8, u32 and f32 fields only"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::U8 => 1,
        Scalar::U32 | Scalar::F32 => 4,
        _ => unreachable!("revision 10 adds u8, u32 and f32 fields only"),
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

fn writer_name(w: Writer) -> &'static str {
    match w {
        Writer::Ts => "ts",
        Writer::Core => "core",
        Writer::Both => "both",
    }
}

/// A column revision 10 added: number, table, name, index, scalar, lanes, writer, dirty group, offset at 7 and 1,000
/// rows. Every one is cold.
type Col = (
    u32,
    &'static TableDesc,
    &'static str,
    usize,
    Scalar,
    u32,
    Writer,
    Option<&'static str>,
    u64,
    u64,
);

const COLUMNS: &[Col] = &[
    (
        2,
        &Pass::DESC,
        "graph_target",
        15,
        U8,
        1,
        Writer::Both,
        None,
        256,
        27040,
    ),
    (
        3,
        &CascadeView::DESC,
        "split",
        17,
        F32,
        2,
        Writer::Both,
        None,
        2848,
        399024,
    ),
];

/// A record field revision 10 added or named: number, record, name, scalar, lanes, offset (the 4-byte header
/// included).
type Field = (
    u32,
    &'static myco_wire::RecordDesc,
    &'static str,
    Scalar,
    u32,
    u32,
);

const FIELDS: &[Field] = &[
    (4, &PlanSummary::DESC, "cascade_count", U32, 1, 96),
    (5, &FrameSettings::DESC, "shadow_map_log2", U8, 1, 280),
    (5, &FrameSettings::DESC, "shadow_cascades", U8, 1, 281),
    (5, &FrameSettings::DESC, "cascaded_lights", U8, 1, 282),
    (5, &FrameSettings::DESC, "reserved_shadow", U8, 1, 283),
    (5, &FrameSettings::DESC, "cascade_lambda", F32, 1, 284),
    (5, &FrameSettings::DESC, "cascade_blend", F32, 1, 288),
    (
        5,
        &FrameSettings::DESC,
        "shadow_caster_threshold",
        F32,
        1,
        292,
    ),
    // revision 11 took eight more (revision11_additions.rs), revision 12 two (revision12_additions.rs), revision 14
    // two (revision14_additions.rs), revision 15 four (revision15_additions.rs)
    (5, &FrameSettings::DESC, "reserved", U32, 39, 360),
    (8, &FrameSettings::DESC, "max_frames_in_flight", U8, 1, 63),
];

/// Every constant revision 10 added: number, name, value.
const CONSTANTS: &[(u32, &str, u32)] = &[
    (2, "SHADOW_TARGET_IMPORT", 0),
    (2, "SHADOW_TARGET_CASCADES", 1),
    (2, "SHADOW_TARGET_SPOT", 2),
    (2, "SHADOW_TARGET_POINT", 3),
    (9, "PASS_NAME_SHADOW_FIRST", 16),
    (9, "PASS_NAME_SHADOW_MOST", 64),
    (10, "CASCADES_MOST", 4),
    (10, "CASCADED_LIGHTS_MOST", 4),
];

#[test]
fn the_pass_and_cascade_view_tables_are_written_by_both() {
    // #1: every column, revision 1's to revision 10's, in the declarations, the TypeScript and the header
    let ts = typescript();
    let defines = c_defines();
    for d in [&Pass::DESC, &CascadeView::DESC] {
        let block = ts_table(&ts, d);
        // the hidden `dirty` and `gen` of a row table stay the core's
        for c in d
            .columns
            .iter()
            .filter(|c| c.name != "dirty" && c.name != "gen")
        {
            let label = format!("#1 {}.{}", d.name, c.name);
            assert_eq!(c.writer, Writer::Both, "{label}");
            let entry = format!("{{ name: \"{}\", ", camel(c.name));
            let line = block
                .lines()
                .find(|l| l.contains(&entry))
                .unwrap_or_else(|| panic!("{label}: no TypeScript entry"));
            assert!(line.contains("writer: \"both\","), "{label}: {line}");
            let base = format!(
                "RENDER_{}_COL_{}",
                screaming(d.name),
                c.name.to_ascii_uppercase()
            );
            assert_eq!(
                defines.get(&format!("{base}_WRITER")).map(String::as_str),
                Some("RENDER_WRITER_BOTH"),
                "{label}: the header"
            );
        }
    }
    // both stay lists of the same ids (R39), and nothing else changed writer
    assert_eq!((Pass::DESC.id, CascadeView::DESC.id), (8, 9));
}

#[test]
fn every_new_column_is_where_revision_10_put_it() {
    for &(n, d, name, index, scalar, lanes, writer, group, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, lanes), "{label}");
        assert_eq!(column.stride(), scalar_bytes(scalar) * lanes, "{label}");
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
    // they are the last columns of their tables, after revision 7's
    assert_eq!(Pass::DESC.columns.len(), 16);
    assert_eq!(CascadeView::DESC.columns.len(), 18);
    assert_eq!(Pass::DESC.columns[14].name, "group");
    assert_eq!(CascadeView::DESC.columns[16].name, "light_pos");
}

#[test]
fn every_new_column_is_where_the_generated_typescript_puts_it() {
    let ts = typescript();
    for &(n, d, name, index, scalar, lanes, writer, group, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let block = ts_table(&ts, d);
        let camel_name = camel(name);
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"{}\", lanes: {lanes}, stride: {}, alignment: 16, writer: \"{}\",",
            scalar_name(scalar),
            scalar_bytes(scalar) * lanes,
            writer_name(writer),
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
    for &(n, d, name, index, scalar, lanes, _, _, _, at1000) in COLUMNS {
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
            ts.contains(&entry),
            "{label}: the TypeScript lacks `{}`",
            entry.trim()
        );
        let base = format!("RENDER_{}_{}", screaming(d.name), name.to_ascii_uppercase());
        assert_eq!(
            c_check::value(&defines, &format!("{base}_OFFSET")),
            u64::from(offset),
            "{label}: the header"
        );
    }
    // #8: the byte keeps its offset and loses its old name
    assert!(!FrameSettings::DESC.fields.contains(&"reserved_byte"));
}

#[test]
fn the_plan_summary_grows_and_frame_settings_keep_their_stride() {
    // #4 appended to the summary; #5 took four of the settings' reserved words, so the payload is still 512 bytes
    assert_eq!(PlanSummary::STRIDE, 100);
    assert_eq!(
        c_check::value(&c_defines(), "RENDER_PLAN_SUMMARY_STRIDE"),
        100
    );
    assert_eq!(PlanSummary::DESC.fields.last(), Some(&"cascade_count"));
    assert_eq!(FrameSettings::STRIDE, 520);
    // (revision 11 took eight more and revision 12 two: 336 + 45 words)
    assert_eq!(336 + 45 * 4, 4 + 512);
    // and both round trip with them, at their bytes
    let summary = PlanSummary {
        pass_count: 9,
        cascade_count: 6,
        ..PlanSummary::default()
    };
    let bytes = summary.encode();
    assert_eq!(bytes.len(), 100);
    assert_eq!(&bytes[96..100], &6u32.to_le_bytes());
    assert_eq!(PlanSummary::decode(&bytes), Ok(summary));
    let settings = FrameSettings {
        max_frames_in_flight: 2,
        shadow_map_log2: 11,
        shadow_cascades: 4,
        cascaded_lights: 2,
        cascade_lambda: 0.8,
        cascade_blend: 0.1,
        shadow_caster_threshold: 0.02,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(bytes[63], 2);
    assert_eq!(&bytes[280..283], &[11, 4, 2]);
    assert_eq!(&bytes[284..288], &0.8f32.to_le_bytes());
    assert_eq!(&bytes[288..292], &0.1f32.to_le_bytes());
    assert_eq!(&bytes[292..296], &0.02f32.to_le_bytes());
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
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
            shadow_target::IMPORT,
            shadow_target::CASCADES,
            shadow_target::SPOT,
            shadow_target::POINT
        ],
        [0, 1, 2, 3]
    );
    assert_eq!((pass_name::SHADOW_FIRST, pass_name::SHADOW_MOST), (16, 64));
    // the shadow names follow the core frame's six and fit the timing tag's byte
    assert!(pass_name::SHADOW_FIRST > pass_name::PRESENT);
    assert!(pass_name::SHADOW_FIRST + pass_name::SHADOW_MOST <= 256);
    assert_eq!((CASCADES_MOST, CASCADED_LIGHTS_MOST), (4, 4));
}

#[test]
fn the_new_bits_take_free_bits() {
    // #6 bit 4 of the tier's flags, #7 bit 9 of the light's, in the declarations, the TypeScript and the header
    assert_eq!(tier_flags::SOFT_SHADOWS, 0x10);
    assert_eq!(light_flags::CASCADED, 0x200);
    let ts = typescript();
    for (set, name, hex) in [
        ("TIER_FLAGS", "SOFT_SHADOWS", "0x10"),
        ("LIGHT_FLAGS", "CASCADED", "0x200"),
    ] {
        let at = ts
            .find(&format!("export const {set} = {{"))
            .unwrap_or_else(|| panic!("{set}"));
        let block = &ts[at..at + ts[at..].find("} as const;").unwrap()];
        assert!(block.contains(&format!("  {name}: {hex},")), "{block}");
    }
    let defines = c_defines();
    assert_eq!(
        c_check::value(&defines, "RENDER_TIER_FLAGS_SOFT_SHADOWS"),
        0x10
    );
    assert_eq!(
        c_check::value(&defines, "RENDER_LIGHT_FLAGS_CASCADED"),
        0x200
    );
    // each one bit, apart from every other bit of its set
    let tier = FAMILY
        .flags
        .iter()
        .find(|f| f.name == "tier_flags")
        .unwrap();
    assert_eq!(tier.bits.iter().filter(|b| b.bit == 4).count(), 1);
    let light = FAMILY
        .flags
        .iter()
        .find(|f| f.name == "light_flags")
        .unwrap();
    assert_eq!(light.bits.iter().filter(|b| b.bit == 9).count(), 1);
}
