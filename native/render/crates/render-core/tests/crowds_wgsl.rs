//! The crowds' WGSL names the layout's constants (task D8c′): every `const NAME: u32 = Nu;` of the kernels and of
//! the vertex chunks is a constant of `render_core::crowds::layout` with the same name and value, and the view
//! block's struct has the layout's words where the layout says. (That the texts compile is render-shader's
//! `kinds_crowds.rs`, which has naga.)

use render_core::crowds::{kernels, layout as l};

macro_rules! table {
    ($($name:ident)*) => { &[$((stringify!($name), l::$name as u32)),*] };
}

/// The layout's constants the texts name.
const LAYOUT: &[(&str, u32)] = table! {
    CROWD_GROUP CROWD_NONE CROWD_STEP CROWD_SLOTS CROWD_SLOT_FAR CROWD_SLOT_CARD CROWD_TIER_SKINNED CROWD_TIER_FAR
    CROWD_TIER_CARD CROWD_PLANES CROWD_CASTERS CROWD_RULE_LAYER CROWD_RULE_EYE
    CROWD_FRAME_AGENTS_AT CROWD_FRAME_BINS_AT CROWD_FRAME_VIEWS_AT CROWD_FRAME_SKINNED_AT CROWD_FRAME_ARCHETYPES_AT
    CROWD_FRAME_AGENTS CROWD_FRAME_SKINNED CROWD_FRAME_STRIDE
    CROWD_AGENT_POSITION CROWD_AGENT_HEADING CROWD_AGENT_BEFORE CROWD_AGENT_HEADING_BEFORE CROWD_AGENT_CLIPS
    CROWD_AGENT_PHASES CROWD_AGENT_LOOK CROWD_AGENT_ARCHETYPE CROWD_AGENT_CLIPS_BEFORE CROWD_AGENT_PHASES_BEFORE
    CROWD_AGENT_BLEND_BEFORE CROWD_AGENT_PALETTE CROWD_AGENT_WORDS CROWD_HIDDEN CROWD_AGENT_CASTS
    CROWD_ARCHETYPE_BINS CROWD_ARCHETYPE_RADIUS CROWD_ARCHETYPE_HEIGHT CROWD_ARCHETYPE_LOD1
    CROWD_ARCHETYPE_DISTANCE CROWD_ARCHETYPE_FLAGS CROWD_ARCHETYPE_WORDS CROWD_ARCHETYPE_CASTS
    CROWD_BIN_FIRST CROWD_BIN_VIEW CROWD_BIN_PART CROWD_BIN_CHUNKS CROWD_BIN_FLAGS CROWD_BIN_WORDS
    CROWD_FACING_WORDS CROWD_ARGS_WORDS CROWD_JOINT_ROWS
    BAKE_HEADER_ROWS_AT BAKE_HEADER_CLIPS BAKE_HEADER_CLIPS_AT
    BAKE_CLIP_ROWS_AT BAKE_CLIP_FRAMES BAKE_CLIP_JOINTS BAKE_CLIP_VAT_FIRST BAKE_CLIP_VAT_FRAMES BAKE_CLIP_CARD
    BAKE_CLIP_WORDS BAKE_JOINT_WORDS
    BAKE_ROW_TINTS_AT BAKE_ROW_TINT_SLOTS BAKE_ROW_VARIANTS BAKE_ROW_PARTS BAKE_ROW_WORDS
    BAKE_PART_CORNERS BAKE_PART_INDICES_AT BAKE_PART_VERTICES_AT BAKE_PART_STRIDE BAKE_PART_VERTICES
    BAKE_PART_INFLUENCES BAKE_PART_VAT_AT BAKE_PART_TANGENT BAKE_PART_HALF_WIDTH BAKE_PART_BOTTOM BAKE_PART_TOP BAKE_PART_COLUMNS
    BAKE_PART_ROWS BAKE_PART_DIRECTIONS BAKE_PART_FRAMES
    BAKE_VERTEX_NORMAL BAKE_VERTEX_UV BAKE_VERTEX_MASK BAKE_VERTEX_JOINTS BAKE_TEXEL_WORDS
};

/// The `const NAME: u32 = ...;` lines of `text`.
fn constants(text: &str) -> Vec<(&str, u32)> {
    text.lines()
        .filter_map(|line| line.trim().strip_prefix("const ")?.split_once(": u32 = "))
        .map(|(name, value)| {
            let digits = value.trim_end_matches(';').trim_end_matches('u');
            let value = match digits.strip_prefix("0x") {
                Some(hex) => u32::from_str_radix(hex, 16),
                None => digits.parse(),
            };
            (name, value.expect("a u32 constant"))
        })
        .collect()
}

#[test]
fn every_constant_of_the_wgsl_is_the_layouts_and_the_reverse() {
    for (which, text) in [
        ("palette", kernels::PALETTE),
        ("cull", kernels::CULL),
        ("skinned", kernels::SKINNED_VERTEX),
        ("skinned caster", kernels::SKINNED_CASTER),
        ("animated", kernels::ANIMATED_VERTEX),
        ("animated caster", kernels::ANIMATED_CASTER),
        ("cards", kernels::CARD_VERTEX),
        ("cards caster", kernels::CARD_CASTER),
    ] {
        let mut found = constants(text);
        let mut expected = LAYOUT.to_vec();
        found.sort_unstable();
        expected.sort_unstable();
        assert_eq!(found, expected, "{which}");
    }
}

#[test]
fn the_view_blocks_struct_has_the_layouts_words() {
    let body = kernels::CULL.split("struct CrowdView {").nth(1).expect("the struct");
    let body = body.split('}').next().expect("its end");
    let mut at = 0;
    let mut places = Vec::new();
    for line in body.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let (name, ty) = line.trim_end_matches(',').split_once(": ").expect("a member");
        places.push((name, at));
        at += match ty {
            "array<vec4f, 16>" => 64,
            "vec4f" => 4,
            "u32" | "f32" => 1,
            other => panic!("a member type the test does not know: {other}"),
        };
    }
    assert_eq!(
        places,
        [
            ("planes", l::CROWD_VIEW_PLANES),
            ("eye", l::CROWD_VIEW_EYE),
            ("size", l::CROWD_VIEW_SIZE),
            ("plane_count", l::CROWD_VIEW_PLANE_COUNT),
            ("flags", l::CROWD_VIEW_FLAGS),
            ("first_bin", l::CROWD_VIEW_FIRST_BIN),
            ("near", l::CROWD_VIEW_NEAR),
        ]
    );
    assert_eq!(at, l::CROWD_VIEW_WORDS);
    assert!(l::CROWD_VIEW_BYTES <= l::CROWD_VIEW_STRIDE && l::CROWD_VIEW_STRIDE % 256 == 0);
}
