//! Layout revision 12, addition by addition (milestone CM3's seam S0g, before wave 2 branches; `layouts.md` section
//! 13). As `revision11_additions.rs` does for revision 11, every number below is written out, not computed: a column's
//! index, scalar, lanes, writer, heat, dirty group and its offset at two capacities (7 and 1,000 rows); a record
//! field's offset; a constant's value; a bit. Each is checked against the declarations (`FAMILY`, the Rust
//! constants), against the TypeScript the generator writes (`abi.generated.ts`) and against the C header it writes
//! (`render.h`).
//!
//! The numbers: `#1` the material's shader words (`Material.shader`, `keywords`, `features`); `#2` the material's
//! own values and textures (`Material.values`, `textures`, `texture_samplers`: the table is full; the occlusion
//! map's slot; `surface_flags::NORMAL_MAP_OBJECT_SPACE`); `#3` the frame's texture filtering
//! (`FrameSettings.texture_anisotropy`, `texture_mip_bias`, two reserved words); `#4` the host's passes (the record
//! `pass_declare` reads, `PASS_RECORD_*`; the key range `KEY_RANGE_HOST`); `#5` the counters (`Diagnostics`:
//! revision 11's four reserved words named, four appended); `#6` `draw_log_flags::INDIRECT`; `#7`
//! `packet_flags::NEW_PAGE` (task FX20, in place). Revision 12 adds no table, no record and no export.

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, RecordDesc, Scalar, TableDesc, WireRecord, Writer};
use render_abi::exports::{write_typescript, EXPORTS};
use render_abi::tables::{
    draw_log_flags, material_texture, pass_record, surface_flags, KEY_RANGE_HOST,
    MATERIAL_SAMPLER_BITS,
};
use render_abi::{Diagnostics, Drawable, FrameSettings, Material, ABI_VERSION, CONSTS, FAMILY};

use Scalar::{F32, U32};

/// `ABI_VERSION` of layout revision 11 (`layouts.md` section 12), the modules built before this revision.
const REVISION_11: u32 = 0x2f5a_a420;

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
        Scalar::U32 => "u32",
        Scalar::F32 => "f32",
        _ => unreachable!("revision 12 adds u32 and f32 only"),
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

/// A column revision 12 added to the material table: number, name, index, lanes, offset at 7 and 1,000 rows. Each
/// is `u32`, written by TypeScript, cold, in the group `ALL`.
#[rustfmt::skip]
const COLUMNS: &[(u32, &str, usize, u32, u64, u64)] = &[
    // #1 the shader words, after revision 11's last column (`shading_params`, 25)
    (1, "shader", 26, 1, 1216, 159_040),
    (1, "keywords", 27, 2, 1248, 163_040),
    (1, "features", 28, 2, 1312, 171_040),
    // #2 the material's own values and textures
    (2, "values", 29, 4, 1376, 179_040),
    (2, "textures", 30, 8, 1488, 195_040),
    (2, "texture_samplers", 31, 1, 1712, 227_040),
];

/// A record field revision 12 added or named: number, record, name, scalar, lanes, offset.
#[rustfmt::skip]
const FIELDS: &[(u32, &RecordDesc, &str, Scalar, u32, u32)] = &[
    // #3 two of the settings' reserved words, from 328
    (3, &FrameSettings::DESC, "texture_anisotropy", U32, 1, 328),
    (3, &FrameSettings::DESC, "texture_mip_bias", F32, 1, 332),
    // (revision 14 took two more, a double at 336: revision14_additions.rs; revision 15 four: revision15_additions.rs)
    (3, &FrameSettings::DESC, "reserved", U32, 39, 360),
    // #5 revision 11's four reserved words, named, and four appended
    (5, &Diagnostics::DESC, "errors_reported", U32, 1, 232),
    (5, &Diagnostics::DESC, "readbacks_dropped", U32, 1, 236),
    (5, &Diagnostics::DESC, "dispatches_refused", U32, 1, 240),
    (5, &Diagnostics::DESC, "host_refusals", U32, 1, 244),
    // (revision 14 named the last two of the four where they were: revision14_additions.rs)
    // (the first of `reserved_kinds`' four words, which revisions 14 and 15 named)
    (5, &Diagnostics::DESC, "cluster_shadow_instances", U32, 1, 248),
];

/// Every constant revision 12 added: number, name, value.
#[rustfmt::skip]
const CONSTANTS: &[(u32, &str, u32)] = &[
    (2, "MATERIAL_TEXTURE_OCCLUSION", 4),
    (4, "KEY_RANGE_HOST", 255),
    (4, "PASS_RECORD_VERSION", 1),
    (4, "PASS_RECORD_HEADER_WORDS", 8),
    (4, "PASS_RECORD_BINDING_WORDS", 4),
    (4, "PASS_RECORD_STEP_WORDS", 6),
    (4, "PASS_RECORD_BINDINGS_MOST", 8),
    (4, "PASS_RECORD_STEPS_MOST", 16),
    (4, "PASS_RECORD_PASSES_MOST", 8),
    (4, "PASS_RECORD_MODULE_BYTES_MOST", 65_536),
    (4, "PASS_RECORD_WORK_COMPUTE", 0),
    (4, "PASS_RECORD_WORK_FULLSCREEN", 1),
    (4, "PASS_RECORD_TARGET_NONE", 0),
    (4, "PASS_RECORD_TARGET_FINISH", 1),
    (4, "PASS_RECORD_USE_UNIFORM", 0),
    (4, "PASS_RECORD_USE_STORAGE_READ", 1),
    (4, "PASS_RECORD_USE_STORAGE_READ_WRITE", 2),
    (4, "PASS_RECORD_SIZE_FIXED", 0),
    (4, "PASS_RECORD_SIZE_INDIRECT", 1),
    (4, "PASS_RECORD_WORD_VERSION", 0),
    (4, "PASS_RECORD_WORD_WORK", 1),
    (4, "PASS_RECORD_WORD_BEFORE", 2),
    (4, "PASS_RECORD_WORD_TARGET", 3),
    (4, "PASS_RECORD_WORD_BINDING_COUNT", 4),
    (4, "PASS_RECORD_WORD_STEP_COUNT", 5),
    (4, "PASS_RECORD_WORD_MODULE_OFFSET", 6),
    (4, "PASS_RECORD_WORD_MODULE_LENGTH", 7),
    (4, "PASS_RECORD_BINDING_WORD_BINDING", 0),
    (4, "PASS_RECORD_BINDING_WORD_USE", 1),
    (4, "PASS_RECORD_BINDING_WORD_BUFFER", 2),
    (4, "PASS_RECORD_BINDING_WORD_SIZE", 3),
    (4, "PASS_RECORD_STEP_WORD_SIZE", 0),
    (4, "PASS_RECORD_STEP_WORD_A", 1),
    (4, "PASS_RECORD_STEP_WORD_B", 2),
    (4, "PASS_RECORD_STEP_WORD_C", 3),
    (4, "PASS_RECORD_STEP_WORD_ENTRY_OFFSET", 4),
    (4, "PASS_RECORD_STEP_WORD_ENTRY_LENGTH", 5),
];

/// The bits revision 12 added: number, set, name, mask.
const BITS: &[(u32, &str, &str, u32)] = &[
    (2, "surface_flags", "NORMAL_MAP_OBJECT_SPACE", 0x20),
    (6, "draw_log_flags", "INDIRECT", 0x10),
    (7, "packet_flags", "NEW_PAGE", 0x4),
];

#[test]
fn every_new_column_is_where_revision_12_put_it() {
    let d = &Material::DESC;
    for &(n, name, index, lanes, at7, at1000) in COLUMNS {
        let label = format!("#{n} Material.{name}");
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (U32, lanes), "{label}");
        assert_eq!(column.stride(), 4 * lanes, "{label}");
        assert_eq!(column.writer, Writer::Ts, "{label}: writer");
        assert_eq!(column.heat, Heat::Cold, "{label}: heat");
        assert_eq!(column.group, Some("ALL"), "{label}: dirty group");
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );
    }
    // they come after revision 11's last column, which stands where it was (revision11_additions.rs)
    assert_eq!(d.columns[25].name, "shading_params");
    assert_eq!(d.column_offset(25, 1000), 127_040);
    // #2: the material table is full, as the drawable and view tables are: a packet section's mask is a u32, a bit
    // a column
    assert_eq!(d.columns.len(), u32::BITS as usize);
    assert_eq!(Drawable::DESC.columns.len(), u32::BITS as usize);
    // a row: 159 bytes of revision 11 and 72 more (4, 8, 8, 16, 32, 4)
    assert_eq!(d.columns.iter().map(|c| c.stride()).sum::<u32>(), 159 + 72);
    assert_eq!(d.block_bytes(1000), 231_040);
    // #2: the eight more textures are slots 4 to 11, the occlusion map the first; their samplers fill one word
    assert_eq!(material_texture::EMISSIVE + 1, material_texture::OCCLUSION);
    assert_eq!(d.columns[30].lanes * MATERIAL_SAMPLER_BITS, u32::BITS);
}

#[test]
fn every_new_column_is_where_the_generated_typescript_and_c_header_put_it() {
    let ts = typescript();
    let defines = c_defines();
    let d = &Material::DESC;
    let block = ts_table(&ts, d);
    for &(n, name, index, lanes, _, at1000) in COLUMNS {
        let label = format!("#{n} Material.{name}");
        let camel_name = camel(name);
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"u32\", lanes: {lanes}, stride: {}, alignment: 16, writer: \"ts\", heat: \"cold\", group: \"ALL\",",
            4 * lanes,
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
        let base = format!("RENDER_MATERIAL_COL_{}", name.to_ascii_uppercase());
        let v = |name: String| c_check::value(&defines, &name);
        assert_eq!(v(base.clone()), index as u64, "{label}: {base}");
        assert_eq!(
            v(format!("{base}_TYPE")),
            c_check::scalar_code(U32),
            "{label}"
        );
        assert_eq!(v(format!("{base}_LANES")), u64::from(lanes), "{label}");
        assert_eq!(v(format!("{base}_SIZE")), u64::from(4 * lanes), "{label}");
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
        assert!(offset + 4 * lanes <= d.stride, "{label}: past the stride");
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
}

#[test]
fn the_settings_keep_their_stride_and_the_diagnostics_grow_at_their_end() {
    // #3 took two of the settings' reserved words: 336 + 45 words is still the 512 payload bytes
    assert_eq!(FrameSettings::STRIDE, 520);
    assert_eq!(336 + 45 * 4, 4 + 512);
    // #5 named the four words revision 11 reserved (232 to 247) and appended four: 248 bytes to 264 (and revision 14
    // one more, `buffers_live`, to 268: revision14_additions.rs; and revision 15 eighteen, `rows_live_top`, `environment_settled` and `probe_capture`, to 340:
    // revision15_additions.rs)
    assert_eq!(Diagnostics::STRIDE, 264 + 4 + 64 + 8);
    assert_eq!(
        c_check::value(&c_defines(), "RENDER_DIAGNOSTICS_STRIDE"),
        264 + 4 + 64 + 8
    );
    assert_eq!(Diagnostics::DESC.fields.last(), Some(&"probe_capture"));
    // the counter before them stands where revision 11 put it
    let d = &Diagnostics::DESC;
    let tiles = d.fields.iter().position(|f| *f == "terrain_tiles").unwrap();
    assert_eq!(d.offset(tiles), 228);

    let settings = FrameSettings {
        texture_anisotropy: 16,
        texture_mip_bias: -0.5,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(&bytes[328..332], &16u32.to_le_bytes());
    assert_eq!(&bytes[332..336], &(-0.5f32).to_le_bytes());
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));

    let diagnostics = Diagnostics {
        errors_reported: 1,
        readbacks_dropped: 2,
        dispatches_refused: 3,
        host_refusals: 4,
        ..Diagnostics::default()
    };
    let bytes = diagnostics.encode();
    assert_eq!(bytes.len(), 264 + 4 + 72);
    for (k, at) in (232..248).step_by(4).enumerate() {
        assert_eq!(&bytes[at..at + 4], &(k as u32 + 1).to_le_bytes(), "byte {at}");
    }
    assert_eq!(Diagnostics::decode(&bytes), Ok(diagnostics));
    // every new field defaults to 0: what a frame of revision 11 does
    assert_eq!(Diagnostics::default().encode()[232..264], [0; 32]);
    assert_eq!(FrameSettings::default().encode()[328..336], [0; 8]);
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
    // every constant of the pass record is listed above: the record is whole in the layout
    assert_eq!(
        CONSTS
            .iter()
            .filter(|c| c.name.starts_with("PASS_RECORD_"))
            .count(),
        CONSTANTS.len() - 2
    );
    // the Rust constants the crates use are the same numbers
    assert_eq!(KEY_RANGE_HOST, 255);
    assert_eq!(
        (
            pass_record::VERSION,
            pass_record::HEADER_WORDS,
            pass_record::BINDING_WORDS,
            pass_record::STEP_WORDS
        ),
        (1, 8, 4, 6)
    );
    assert_eq!(
        (
            pass_record::BINDINGS_MOST,
            pass_record::STEPS_MOST,
            pass_record::PASSES_MOST
        ),
        (8, 16, 8)
    );
    // the header's words are its eight, a binding's its four, a step's its six, each once and in order
    assert_eq!(pass_record::word::MODULE_LENGTH + 1, pass_record::HEADER_WORDS);
    assert_eq!(pass_record::binding_word::SIZE + 1, pass_record::BINDING_WORDS);
    assert_eq!(pass_record::step_word::ENTRY_LENGTH + 1, pass_record::STEP_WORDS);
    // the words of the largest record there is: the header, eight bindings, sixteen steps
    let words = pass_record::HEADER_WORDS
        + pass_record::BINDINGS_MOST * pass_record::BINDING_WORDS
        + pass_record::STEPS_MOST * pass_record::STEP_WORDS;
    assert_eq!(words * 4, 544);
}

#[test]
fn the_new_bits_take_free_bits() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, set, name, mask) in BITS {
        let label = format!("#{n} {set}.{name}");
        let f = FAMILY
            .flags
            .iter()
            .find(|f| f.name == set)
            .unwrap_or_else(|| panic!("{label}: no set"));
        let bit = f
            .bits
            .iter()
            .find(|b| b.name == name)
            .unwrap_or_else(|| panic!("{label}: no bit"));
        assert_eq!(1u32 << bit.bit, mask, "{label}");
        // one bit, apart from every other bit of its set, and the set's last
        assert_eq!(f.bits.iter().filter(|b| b.bit == bit.bit).count(), 1, "{label}");
        assert_eq!(f.bits.last().map(|b| b.name), Some(name), "{label}");
        let upper = set.to_ascii_uppercase();
        let at = ts
            .find(&format!("export const {upper} = {{"))
            .unwrap_or_else(|| panic!("{label}: the TypeScript"));
        let block = &ts[at..at + ts[at..].find("} as const;").unwrap()];
        assert!(
            block.contains(&format!("  {name}: 0x{mask:x},")),
            "{label}: {block}"
        );
        assert_eq!(
            c_check::value(&defines, &format!("RENDER_{upper}_{name}")),
            u64::from(mask),
            "{label}: the header"
        );
    }
    // the Rust constants are the same bits, and the bits before them stand
    assert_eq!(surface_flags::NORMAL_MAP_OBJECT_SPACE, 0x20);
    assert_eq!(surface_flags::HASHED_ALPHA, 0x10);
    assert_eq!(draw_log_flags::INDIRECT, 0x10);
    assert_eq!(
        [
            draw_log_flags::INDEXED,
            draw_log_flags::INDEX_U32,
            draw_log_flags::VIEWPORT_SET,
            draw_log_flags::SCISSOR_SET
        ],
        [1, 2, 4, 8]
    );
}

#[test]
fn revision_12_adds_no_table_no_record_and_no_export_and_is_another_version() {
    // (31 tables and 25 records until revision 15's: revision15_additions.rs)
    assert_eq!(FAMILY.tables[30].name, "Lightmap");
    assert_eq!(FAMILY.records[24].name, "DrawLogEntry");
    // the pass exports are D8a's and the others the proof's, declared before this revision
    for name in ["pass_declare", "pass_free", "pass_ran", "mesh_free", "shader_register"] {
        assert!(EXPORTS.iter().any(|e| e.name == name), "{name}");
    }
    // a module of revision 11 is refused by a host of this one: the version is another
    assert_ne!(ABI_VERSION, REVISION_11);
    // the view's layers name both their readers (task O1's occlusion beside the lights loop): an annotation, which
    // is in no version (the `ABI_VERSION` `layouts.md` names, which `layouts_doc.rs` compares, stands with it)
    // (0x3ea2_9ab8 until `packet_flags::NEW_PAGE`, task FX20; 0x634e_d689 was revision 12's, until revision 13:
    // revision13_additions.rs)
    assert_ne!(ABI_VERSION, 0x634e_d689);
    let layers = render_abi::ViewParams::DESC
        .columns
        .iter()
        .find(|column| column.name == "layer_mask")
        .expect("ViewParams.layer_mask");
    assert_eq!(layers.loops, ["lights", "occlusion"]);
}
