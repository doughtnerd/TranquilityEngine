//! Layout revision 14, addition by addition (milestone CM3's seam S0k, wave 4; `layouts.md` section 25). As
//! `revision13_additions.rs` does for revision 13, every number below is written out, not computed: a record field's
//! scalar, lanes and offset. Each is checked against the declarations (`FAMILY`), against the TypeScript the generator
//! writes (`abi.generated.ts`) and against the C header it writes (`render.h`).
//!
//! The numbers: `#1` the fade clock (`FrameSettings.fade_time`, two of its reserved words; the review's K68); `#2`
//! what the core holds, named (`Diagnostics.meshes_held` and `textures_live`, which were words 2 and 3 of
//! `reserved_kinds`; K63); `#3` the host's buffers live (`Diagnostics.buffers_live`, appended; K63). Revision 14 adds
//! no table, no column, no record, no constant and no export (its one bit, `terrain_detail_flags::KEEPS_NORMALS`, came
//! by amendment: `tests/revision11_additions.rs`).

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{RecordDesc, Scalar, WireRecord};
use render_abi::exports::{write_typescript, EXPORTS};
use render_abi::{Diagnostics, FrameSettings, ABI_VERSION, FAMILY};

use Scalar::{F64, U32};

/// `ABI_VERSION` of layout revision 13 (`layouts.md` section 24), the modules built before this revision.
const REVISION_13: u32 = 0xdf9e_2d41;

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
        Scalar::F64 => "f64",
        _ => unreachable!("revision 14 adds u32 and f64 only"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::F64 => 8,
        _ => 4,
    }
}

/// A record field revision 14 added, named or shortened: number, record, name, scalar, lanes, offset.
#[rustfmt::skip]
const FIELDS: &[(u32, &RecordDesc, &str, Scalar, u32, u32)] = &[
    // #1 two of the settings' reserved words, from 336 (a double: on an 8-byte boundary); of the 43 left from 344
    // revision 15 took four (revision15_additions.rs)
    (1, &FrameSettings::DESC, "fade_time", F64, 1, 336),
    (1, &FrameSettings::DESC, "reserved", U32, 39, 360),
    // #2 words 2 and 3 of `reserved_kinds`, named where they were; words 0 and 1 were the clusters' (R141) until
    // revision 15 named them (revision15_additions.rs)
    (2, &Diagnostics::DESC, "meshes_held", U32, 1, 256),
    (2, &Diagnostics::DESC, "textures_live", U32, 1, 260),
    // #3 appended
    (3, &Diagnostics::DESC, "buffers_live", U32, 1, 264),
];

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
}

#[test]
fn the_settings_keep_their_stride_and_the_diagnostics_grow_by_a_word() {
    // #1 took two of the settings' reserved words: 344 + 43 words is still the 512 payload bytes
    assert_eq!(FrameSettings::DESC.stride, 520);
    assert_eq!(344 + 43 * 4, 4 + 512);
    // the fields before stand where revision 12 put them, the game's clock where the proof did
    let at = |d: &RecordDesc, name: &str| d.offset(d.fields.iter().position(|f| *f == name).unwrap());
    assert_eq!(at(&FrameSettings::DESC, "time"), 24);
    assert_eq!(at(&FrameSettings::DESC, "texture_mip_bias"), 332);
    // #2 named two words in place and #3 appended one: 264 bytes to 268
    // (and revision 15 appended sixteen more, `rows_live_top`, `environment_settled` and `probe_capture`: revision15_additions.rs)
    assert_eq!(Diagnostics::DESC.stride, 268 + 64 + 8);
    assert_eq!(
        c_check::value(&c_defines(), "RENDER_DIAGNOSTICS_STRIDE"),
        268 + 64 + 8
    );
    assert_eq!(at(&Diagnostics::DESC, "host_refusals"), 244);
}

#[test]
fn the_new_fields_are_encoded_at_their_bytes_and_default_to_zero() {
    let settings = FrameSettings {
        time: 2.0,
        fade_time: 7.25,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(bytes.len(), 520);
    assert_eq!(&bytes[24..32], &2.0f64.to_le_bytes());
    assert_eq!(&bytes[336..344], &7.25f64.to_le_bytes());
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));

    let diagnostics = Diagnostics {
        cluster_shadow_instances: 1,
        cluster_shadow_layers: 2,
        meshes_held: 3,
        textures_live: 4,
        buffers_live: 5,
        ..Diagnostics::default()
    };
    let bytes = diagnostics.encode();
    assert_eq!(bytes.len(), 268 + 68);
    // the four words revision 12 called `reserved_kinds` hold what they held, and the new one follows them
    for (k, at) in (248..268).step_by(4).enumerate() {
        assert_eq!(&bytes[at..at + 4], &(k as u32 + 1).to_le_bytes(), "byte {at}");
    }
    assert_eq!(Diagnostics::decode(&bytes), Ok(diagnostics));
    // a host that says nothing leaves the fade clock 0, and a core that holds nothing reports 0
    assert_eq!(FrameSettings::default().encode()[336..344], [0; 8]);
    assert_eq!(Diagnostics::default().encode()[248..268], [0; 20]);
}

#[test]
fn revision_14_adds_no_table_no_record_and_no_export_and_is_another_version() {
    // (31 tables and 25 records until revision 15's: revision15_additions.rs)
    assert_eq!(FAMILY.tables[30].name, "Lightmap");
    assert_eq!(FAMILY.records[24].name, "DrawLogEntry");
    // the export the diagnostics cross by is older than this revision
    assert!(EXPORTS.iter().any(|e| e.name == "diagnostics"));
    // a module of revision 13 is refused by a host of this one: the version is another
    assert_ne!(ABI_VERSION, REVISION_13);
    // (0x69e9_0505, which K77's `KEEPS_NORMALS` amended in place, was revision 14's, until revision 15:
    // revision15_additions.rs)
    assert_ne!(ABI_VERSION, 0x69e9_0505);
}
