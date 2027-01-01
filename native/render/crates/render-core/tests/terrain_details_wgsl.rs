//! The details' WGSL names the layout's constants (task D17a part 2): every `const NAME: u32 = Nu;` of the two
//! vertex chunks is a constant of `render_core::terrain::details::layout` with the same name and value, and the
//! reverse; the two buffers are declared where the kind's data layout binds them; a slot's words are the bytes
//! the plan measures a buffer by. (That the texts compile is render-shader's `kinds_terrain_details.rs`, which has
//! naga.)

use render_core::passes::kinds::{Kind, TerrainDetails};
use render_core::terrain::details::{chunks as kind, layout as l};

macro_rules! table {
    ($($name:ident)*) => { &[$((stringify!($name), l::$name as u32)),*] };
}

/// The layout's constants the texts name.
const LAYOUT: &[(&str, u32)] = table! {
    DETAIL_FRAME_EYE DETAIL_FRAME_TIME DETAIL_FRAME_PREV_EYE DETAIL_FRAME_PREV_TIME DETAIL_FRAME_WIND
    DETAIL_FRAME_PREV_WIND DETAIL_FRAME_PULSE DETAIL_FRAME_PREV_PULSE DETAIL_FRAME_ORIGIN
    DETAIL_FRAME_STILL_EYE DETAIL_FRAME_PREV_STILL_EYE DETAIL_FRAME_WORDS
    DETAIL_ROW_WORLD DETAIL_ROW_WORLD_WORDS DETAIL_ROW_HEALTHY DETAIL_ROW_GEOMETRY_FLAGS DETAIL_ROW_DRY
    DETAIL_ROW_DISTANCE DETAIL_ROW_SWAY DETAIL_ROW_DENSITY DETAIL_ROW_HEIGHT DETAIL_ROW_KEEPS_NORMALS
    DETAIL_ROW_WORDS
    DETAIL_SLOT_WORDS DETAIL_INSTANCE_RANDOM DETAIL_INSTANCE_NOISE DETAIL_INSTANCE_ROW
};

/// The `const NAME: u32 = ...;` lines of `text`.
fn constants(text: &str) -> Vec<(&str, u32)> {
    text.lines()
        .filter_map(|line| line.trim().strip_prefix("const ")?.split_once(": u32 = "))
        .map(|(name, value)| {
            let digits = value.trim_end_matches(';').trim_end_matches('u');
            (name, digits.parse().expect("a u32 constant"))
        })
        .collect()
}

#[test]
fn every_constant_of_the_wgsl_is_the_layouts_and_the_reverse() {
    for (which, text) in [("vertex", kind::VERTEX), ("caster", kind::CASTER_VERTEX)] {
        let mut found = constants(text);
        let mut expected = LAYOUT.to_vec();
        found.sort_unstable();
        expected.sort_unstable();
        assert_eq!(found, expected, "{which}");
    }
    // the surface and the varyings read no record
    assert_eq!(constants(kind::SURFACE), []);
    assert_eq!(constants(kind::VARYINGS), []);
}

#[test]
fn the_records_fit_what_the_layout_says_they_hold() {
    // the header: two halves of an eye and a time, two winds, two pulses, the origin, the kept shadows' two places
    assert_eq!(l::DETAIL_FRAME_TIME, l::DETAIL_FRAME_EYE + 3);
    assert_eq!(l::DETAIL_FRAME_PREV_TIME, l::DETAIL_FRAME_PREV_EYE + 3);
    assert_eq!(l::DETAIL_FRAME_PREV_WIND, l::DETAIL_FRAME_WIND + 4);
    assert_eq!(l::DETAIL_FRAME_STILL_EYE, l::DETAIL_FRAME_ORIGIN + 2);
    assert_eq!(l::DETAIL_FRAME_PREV_STILL_EYE, l::DETAIL_FRAME_STILL_EYE + 3);
    assert_eq!(l::DETAIL_FRAME_WORDS, l::DETAIL_FRAME_PREV_STILL_EYE + 3);
    // a row's record: its terrain's matrix (three axes and a place), two colours each with a word after it, then
    // the kind's own words, in 24 words
    assert_eq!((l::DETAIL_ROW_WORLD, l::DETAIL_ROW_WORLD_WORDS), (0, 12));
    assert_eq!(l::DETAIL_ROW_HEALTHY, l::DETAIL_ROW_WORLD + l::DETAIL_ROW_WORLD_WORDS);
    assert!(l::DETAIL_ROW_GEOMETRY_FLAGS == l::DETAIL_ROW_HEALTHY + 3 && l::DETAIL_ROW_DRY == l::DETAIL_ROW_HEALTHY + 4);
    assert!(l::DETAIL_ROW_DISTANCE == l::DETAIL_ROW_DRY + 3 && l::DETAIL_ROW_SWAY == l::DETAIL_ROW_DISTANCE + 1);
    assert!(l::DETAIL_ROW_DENSITY == l::DETAIL_ROW_SWAY + 1 && l::DETAIL_ROW_HEIGHT == l::DETAIL_ROW_DENSITY + 1);
    assert!(l::DETAIL_ROW_KEEPS_NORMALS == l::DETAIL_ROW_HEIGHT + 1);
    assert!(l::DETAIL_ROW_KEEPS_NORMALS + 1 == l::DETAIL_ROW_WORDS && l::DETAIL_ROW_WORDS == 24);
    // a slot is a matrix's 16 floats, as the layout says (`TERRAIN_DETAIL_SLOT_BYTES`), and the instance's own
    // words are the matrix's `w` lanes
    assert_eq!(l::DETAIL_SLOT_WORDS, 16);
    assert_eq!(l::DETAIL_SLOT_BYTES, u64::from(render_abi::tables::terrain_detail_slot::BYTES));
    assert_eq!(l::DETAIL_SLOT_BYTES, 64);
    for lane in [l::DETAIL_INSTANCE_RANDOM, l::DETAIL_INSTANCE_NOISE, l::DETAIL_INSTANCE_ROW] {
        assert_eq!(lane % 4, 3);
    }
}

/// A binding's declaration in `text`: its type.
fn declared(text: &str, group: u32, binding: u32) -> Option<&str> {
    let start = format!("@group({group}) @binding({binding}) var");
    let line = text.lines().find(|line| line.starts_with(&start))?;
    Some(line.split_once(": ")?.1.trim_end_matches(';'))
}

#[test]
fn the_two_buffers_are_declared_where_the_kinds_data_layout_binds_them() {
    // two buffers of the kind's own, both the vertex stage's: group 2 from binding 8
    let layout = TerrainDetails::default().data_layout();
    assert_eq!(layout, render_core::passes::kinds::DataLayout::buffers(2));
    for text in [kind::VERTEX, kind::CASTER_VERTEX] {
        assert_eq!(declared(text, 2, 8), Some("array<u32>"));
        assert_eq!(declared(text, 2, 9), Some("array<u32>"));
        assert_eq!(declared(text, 2, 10), None);
        assert!(text.contains("var<storage, read> detail_frame:") && text.contains("var<storage, read> detail_slots:"));
    }
    // the pixels read neither
    assert!(!kind::SURFACE.contains("detail_frame") && !kind::SURFACE.contains("detail_slots"));
}
