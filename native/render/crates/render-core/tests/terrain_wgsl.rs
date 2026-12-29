//! The terrain's WGSL names the layout's constants (task D17a): every `const NAME: u32 = Nu;` of the vertex chunks
//! is a constant of `render_core::terrain::layout` with the same name and value, and the reverse; the grid the
//! chunks assume is the grid the core makes; the maps are declared at the bindings of the slots the layout names.
//! (That the texts compile is render-shader's `kinds_terrain.rs`, which has naga.)

use render_core::terrain::{chunks as kind, grid, layout as l};
use render_shader::geometry::bind;

macro_rules! table {
    ($($name:ident)*) => { &[$((stringify!($name), l::$name as u32)),*] };
}

/// The layout's constants the texts name.
const LAYOUT: &[(&str, u32)] = table! {
    TERRAIN_FRAME_PATCHES_AT
    TERRAIN_WORLD TERRAIN_WORLD_WORDS TERRAIN_FLAGS TERRAIN_SIZE TERRAIN_HEIGHT TERRAIN_SAMPLES TERRAIN_LAYER_COUNT TERRAIN_TRIPLANAR
    TERRAIN_GEOMETRY_FLAGS TERRAIN_LAYERS TERRAIN_LAYER_WORDS TERRAIN_LAYERS_MOST
    TERRAIN_HAS_ALBEDO TERRAIN_HAS_NORMAL TERRAIN_SPLAT_0 TERRAIN_SPLAT_1
    TERRAIN_PATCH_ORIGIN TERRAIN_PATCH_SPAN TERRAIN_PATCH_SKIRT TERRAIN_PATCH_TERRAIN TERRAIN_PATCH_WORDS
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
    // the surface and the varyings name the vertex chunk's constants and add none
    assert_eq!(constants(kind::SURFACE), []);
    assert_eq!(constants(kind::VARYINGS), []);
}

#[test]
fn the_records_fit_what_the_layout_says_they_hold() {
    // a terrain's record: its last layer ends where the record does
    assert_eq!(l::TERRAIN_LAYERS + l::TERRAIN_LAYERS_MOST * l::TERRAIN_LAYER_WORDS, l::TERRAIN_RECORD_WORDS);
    assert!(l::TERRAIN_GEOMETRY_FLAGS < l::TERRAIN_LAYERS && l::TERRAIN_TRIPLANAR < l::TERRAIN_GEOMETRY_FLAGS);
    // its matrix is its first twelve words (three axes and a place, three words each), then its flags
    assert_eq!((l::TERRAIN_WORLD, l::TERRAIN_WORLD_WORDS), (0, 12));
    assert_eq!(l::TERRAIN_WORLD + l::TERRAIN_WORLD_WORDS, l::TERRAIN_FLAGS);
    assert_eq!(l::TERRAIN_RECORD_WORDS, 52);
    // the table's layers, each a tint and a tiling
    assert_eq!(l::TERRAIN_LAYERS_MOST * l::TERRAIN_LAYER_WORDS, 32);
    assert_eq!(l::TERRAIN_PATCH_TERRAIN + 1, l::TERRAIN_PATCH_WORDS);
    // the flag bits the record keeps from the table's row are the table's
    assert_eq!(l::TERRAIN_HAS_ALBEDO, u32::from(render_abi::tables::terrain_flags::HAS_ALBEDO));
    assert_eq!(l::TERRAIN_HAS_NORMAL, u32::from(render_abi::tables::terrain_flags::HAS_NORMAL));
    assert_eq!(l::TERRAIN_SPLAT_0 & (l::TERRAIN_HAS_ALBEDO | l::TERRAIN_HAS_NORMAL), 0);
}

/// A binding's declaration in `text`: its type.
fn declared(text: &str, group: u32, binding: u32) -> Option<&str> {
    let start = format!("@group({group}) @binding({binding}) var");
    let line = text.lines().find(|line| line.starts_with(&start))?;
    Some(line.split_once(": ")?.1.trim_end_matches(';'))
}

#[test]
fn the_maps_are_declared_at_the_bindings_of_their_slots() {
    let height = l::TERRAIN_SLOT_HEIGHT as u32;
    let splat = l::TERRAIN_SLOT_SPLAT as u32;
    for text in [kind::VERTEX, kind::CASTER_VERTEX] {
        assert_eq!(declared(text, 1, bind::own_texture(height)), Some("texture_2d<f32>"));
        assert_eq!(declared(text, 1, bind::own_sampler(height)), Some("sampler"));
        assert_eq!(declared(text, 2, 8), Some("array<u32>"));
    }
    for map in 0..2 {
        assert_eq!(declared(kind::SURFACE, 1, bind::own_texture(splat + map)), Some("texture_2d<f32>"));
        assert_eq!(declared(kind::SURFACE, 1, bind::own_sampler(splat + map)), Some("sampler"));
    }
    // the layer arrays: the draw's own textures
    for slot in bind::DRAW_TEXTURE_SLOTS {
        assert_eq!(declared(kind::SURFACE, 1, bind::own_texture(slot)), Some("texture_2d_array<f32>"));
        assert_eq!(declared(kind::SURFACE, 1, bind::own_sampler(slot)), Some("sampler"));
    }
    // the three maps' slots are a material row's own, below the draw's
    assert!(height >= bind::OWN_TEXTURE_FIRST && splat + 1 < bind::DRAW_TEXTURE_SLOTS[0]);
    assert_ne!(height, render_abi::tables::material_texture::OCCLUSION, "slot 4 is the occlusion map's");
}

#[test]
fn the_grid_is_the_cells_the_patch_list_counts_in() {
    // 32 cells a side: a patch of level L spans 32 × 2^L samples, as the plugin's quadtree cuts it
    assert_eq!(l::TERRAIN_CELLS, 32);
    assert_eq!(grid::GRID_VERTICES, 33 * 33);
    assert_eq!(grid::VERTEX_COUNT, 33 * 33 + 4 * 33);
    assert!(grid::VERTEX_COUNT <= u32::from(u16::MAX), "the indices are 16-bit");
    let mut indices = grid::Indices::default();
    assert!(indices.reserve());
    indices.build();
    assert!(indices.built());
    let most = indices.words().iter().copied().max().expect("indices");
    assert_eq!(u32::from(most), grid::VERTEX_COUNT - 1);
    // the runs follow one another and fill the buffer the kind declares
    let mut at = 0;
    for run in 0..grid::RUNS {
        let (first, count) = indices.run(run);
        assert_eq!(first, at);
        assert_eq!(count % 3, 0);
        at += count;
    }
    assert_eq!(at as usize, indices.words().len());
    assert!(indices.words().len() as u64 * 2 <= grid::Indices::BYTES);
    // the bare run reaches no skirt vertex
    let (first, count) = indices.run(grid::RUN_BARE);
    let bare = &indices.words()[first as usize..(first + count) as usize];
    assert!(bare.iter().all(|&index| u32::from(index) < grid::GRID_VERTICES));
}
