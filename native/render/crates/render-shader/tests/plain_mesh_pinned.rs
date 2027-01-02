//! The vertex seam's first test (milestone CM3, wave 3): **an ordinary mesh's composed modules do not change by a
//! byte.** The digests below were computed on the templates as they were before the seam (the commit "CM3 wave 3:
//! step 1's briefs final, after S0i"), over every module a draw with no kind composes to: the scene passes' and the
//! casters', with the default key and with a material's code in the vertex and surface slots. They are never pinned
//! again for a change to what a kind hands the templates: every line such a change adds is inside a kind's
//! conditionals (`KIND_VERTEX`, `KIND_CASTER_VERTEX`, `KIND_WORLD`), which no module here has.
//!
//! `tests/kind_hooks.rs` pins the 400 scene variants that were there before the hooks; this file pins all of them
//! (the crossfade, the second UV set, the tangents, the object-space map and the hashed cutout too), the variants
//! with code, and the casters as the composer gives them (render-core's `passes/shader.rs` pins its own resolver's).

use render_shader::fill::Contribution;
use render_shader::fnv1a64;
use render_shader::frame::{
    Code, Plugin, Request, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::Define;

/// Every canonical geometry variant's text with no kind and the default key, each after its bits (2 bytes, LE).
///
/// Seam S3 of milestone CM4 pinned it again (from `0x28bf_d6a4_70de_5dbd`): the instance's record is 160 bytes
/// (`struct Instance`, the `LIT_*` constants, their notes), and a third of the variants are new (LIGHTMAP).
const GEOMETRY_ALL: u64 = 0xe175_03c4_ea5d_a605;
/// The same for the colour pass's text. Seam S3 of milestone CM4 pinned it again (from `0x1961_e2f8_e687_7fcd`), and
/// [`SCENE_WITH_CODE`] with it (from `0xde23_09c0_32d6_9f1f`): the frame's lighting group and its chunks are text of
/// every colour module (`tests/colour_fragment.rs` shows that the fragment answers what it did). Its task D13a pinned
/// both again (from `0xab09_5fb2_f971_ccb5` and `0xa893_78b7_94b4_f9ef`): the environment's chunk has its bodies.
///
/// Task D9s of milestone CM4 pinned both again (from `0xab09_5fb2_f971_ccb5` and `0xa893_78b7_94b4_f9ef`) for one
/// chunk of the colour texts, `lighting/local_shadows.wgsl`: the local lights' receiver where a stand-in was.
/// Task LM pinned the two again: `lighting/lightmap.wgsl` holds its decode; no geometry text moved.
/// Task D9a pinned both again: the lights' chunk of every colour module (`lighting/lights.wgsl`, `lighting/brdf.wgsl`,
/// the row's `ambient_masked`).
/// Task D11c pinned both again: `lighting/screen.wgsl`, and the two lines of `colour.wgsl` that use it.
/// Task D13b pinned both again: `lighting/captures.wgsl` reads the reflection probes and the probe volumes.
/// Task D12a pinned both again: `lighting/volumes.wgsl` reads the volumetric fog where a stand-in was.
/// Task D12b pinned both again: `lighting/fog.wgsl` has the closed fogs where stand-ins were, and the suns' light goes
/// through `lighting/clouds.wgsl`; the BRDF table is at level 1. No geometry text moved.
/// Task D9b pinned both again: the bodies of `lighting/area.wgsl` and `lighting/cookies.wgsl`, and the two lines of
/// `lighting/lights.wgsl` that ask the first how an area light reaches a point.
/// Pinned again when the lights' three loops became one (register K111).
/// Task D8b3b pinned both again: `lighting/page_pools.wgsl` and `lighting/pages.wgsl` are chunks of the colour pass, and
/// `lighting/screen.wgsl` and `lighting/lights.wgsl` read the virtual shadow maps' masks and pages. No geometry text moved.
/// Task D8c2 pinned both again: the lights' loop leaves a light of the many lights' table to their pass where it lit the
/// pixel (`lighting/lights.wgsl`), and `lighting/screen.wgsl` adds what it lit. No geometry text moved.
/// Finding K126 pinned both again: the suns' receiver (`lighting/cascades.wgsl`) has their bias, and `lighting/lights.wgsl`
/// gives it the surface's normal. No geometry text and no caster's moved.
/// The temporal upscaler pinned this, the geometry texts' and the texts with code again: every variant declares the view's whole record (`struct View`), and reads
/// its material's textures with the view's bias of their levels (`textureSampleBias`, `geometry.wgsl`).
const COLOUR_ALL: u64 = 0xf3b5_0a5d_c8a9_359d;
/// The geometry and colour texts of [`code_variants`] with [`SCENE_CODE`] placed, in that order.
const SCENE_WITH_CODE: u64 = 0x947d_c2c9_ac40_4b7d;
/// Both casters' texts, the cascades' first, for every set of their names, each after its set (2 bytes, LE).
///
/// Task D9s of milestone CM4 pinned this and [`CASTERS_WITH_CODE`] again (from `0xe1b4_68c4_2910_dc7d` and
/// `0xebcb_5527_ed4c_4e48`) for the local caster's own text, not for a kind: a local map holds the projected depth of
/// both kinds of light with no bias of its own (ruling R162), so the caster's distance, its normal bias, its colour
/// target and its discard over a kept layer are gone.
const CASTERS_ALL: u64 = 0x1740_2e04_519b_e6d9;
/// Both casters' texts of [`CASTER_CODE_SETS`] and [`LOCAL_CODE_SETS`] with [`CASTER_CODE`] placed.
const CASTERS_WITH_CODE: u64 = 0x3742_49a6_3bd2_83bd;

/// A material's code in every vertex slot of the scene templates, with a varying of its own read in the fragment
/// stage (so `SLOTS_VERTEX`, `SLOTS_SURFACE` and `SLOTS_OWN` all hold).
const SCENE_CODE: [(&str, &str); 7] = [
    ("vertex.definitions", "fn plain_scale() -> f32 {\n    return 2.0;\n}"),
    ("vertex.position", "vertex.pos_local += vertex.normal * plain_scale();"),
    ("vertex.world", "vertex.pos_world.y += vertex.uv.x + vertex.uv2.y + vertex.tangent.w + vertex.inst_st.z;"),
    ("worldPosition", "vertex.pos_world.z += f32(vertex.instance);"),
    ("previousPosition", "vertex.prev_world.y += 0.5;"),
    ("vertex.end", "vertex.own0 = vec4f(vertex.pos_local, 1.0);\nvertex.own1 = vec4f(vertex.normal, 0.0);"),
    ("fragment.begin", "surface.alpha *= surface.own0.w + surface.own1.x;"),
];

/// The same for the casters, which have no previous position.
const CASTER_CODE: [(&str, &str); 6] = [
    ("vertex.definitions", "fn plain_scale() -> f32 {\n    return 2.0;\n}"),
    ("vertex.position", "vertex.pos_local += vertex.normal * plain_scale();"),
    ("vertex.world", "vertex.pos_world.y += vertex.uv.x + vertex.uv2.y + vertex.tangent.w + vertex.inst_st.z;"),
    ("worldPosition", "vertex.pos_world.z += f32(vertex.instance);"),
    ("vertex.end", "vertex.own0 = vec4f(vertex.pos_local, 1.0);\nvertex.own1 = vec4f(vertex.normal, 0.0);"),
    ("fragment.begin", "surface.alpha *= surface.own0.w + surface.own1.x;"),
];

fn codes(code: &'static [(&'static str, &'static str)]) -> Vec<Code<'static>> {
    code.iter()
        .map(|(slot, text)| Code::new(Contribution::new("plain", slot, text, &[])))
        .collect()
}

fn composed(template: &Template<'_>, defines: &[Define<'_>], code: &[Code<'_>]) -> String {
    let plugins = [Plugin { feature: None, code }];
    let shaders = Shaders { shaders: &[], features: &[], plugins: &plugins };
    shaders
        .compose(&Request { template, defines, hooks: &Hooks::NONE, key: &ShaderKey::new(0) })
        .unwrap_or_else(|e| panic!("{} {defines:?}: {e}", template.name))
        .into_text()
}

fn extend(bytes: &mut Vec<u8>, tag: u16, text: &str) {
    bytes.extend_from_slice(&tag.to_le_bytes());
    bytes.extend_from_slice(text.as_bytes());
}

/// The scene variants the code is composed into: every stream and every bit the vertex stage reads, apart and
/// together.
fn code_variants() -> Vec<GeometryVariant> {
    use GeometryVariant as V;
    [
        0,
        V::NORMAL,
        V::NORMAL | V::UV,
        V::NORMAL | V::UV | V::TANGENT | V::UV2,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::ALPHA_HASHED,
        V::NORMAL | V::UV | V::FADE | V::VERTEX_COLOR,
        V::NORMAL | V::UV | V::NORMAL_MAP | V::NORMAL_MAP_OBJECT_SPACE | V::FADE,
        V::UV | V::NORMAL_MAP | V::METAL_ROUGHNESS_MAP | V::EMISSIVE_MAP | V::TWO_SIDED,
        V::ALL_BITS & !V::NORMAL_MAP_OBJECT_SPACE,
        V::ALL_BITS,
    ]
    .into_iter()
    .map(V::new)
    .collect()
}

const CASTER_NAMES: [&str; 7] = ["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "HASHED", "FRAGMENT"];
const LOCAL_NAMES: [&str; 6] = ["NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "FRAGMENT"];

/// The cascades' caster's sets the code is composed into (a material with code has `ATTRIBUTES` where it reads the
/// mesh's streams).
const CASTER_CODE_SETS: [&[&str]; 7] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "TURN", "CLAMP", "FADE", "HASHED", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT", "UV2"],
    &["NORMAL", "CUTOUT", "ATTRIBUTES", "TANGENT", "UV2", "FRAGMENT"],
    &["CUTOUT", "FADE", "ATTRIBUTES", "UV2", "FRAGMENT"],
];
const LOCAL_CODE_SETS: [&[&str]; 7] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "TURN", "FADE", "HASHED", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT", "UV2"],
    &["NORMAL", "CUTOUT", "ATTRIBUTES", "TANGENT", "UV2", "FRAGMENT"],
    &["CUTOUT", "FADE", "ATTRIBUTES", "UV2", "FRAGMENT"],
];

fn defines_of(names: &[&'static str]) -> Vec<Define<'static>> {
    names.iter().map(|name| Define::on(name)).collect()
}

#[test]
fn an_ordinary_meshs_scene_modules_are_the_bytes_they_were_before_the_vertex_seam() {
    let (mut geometry, mut colour, mut count) = (Vec::new(), Vec::new(), 0);
    for variant in GeometryVariant::all() {
        extend(&mut geometry, variant.bits(), variant.compose().unwrap().text());
        extend(&mut colour, variant.bits(), render_shader::colour::compose(variant).unwrap().text());
        count += 1;
    }
    let (g, c) = (fnv1a64(&geometry), fnv1a64(&colour));
    println!("variants {count} geometry {g:#018x} colour {c:#018x}");
    assert_eq!(g, GEOMETRY_ALL, "a geometry text of a draw with no kind moved");
    assert_eq!(c, COLOUR_ALL, "a colour text of a draw with no kind moved");
}

#[test]
fn an_ordinary_meshs_scene_modules_with_a_materials_code_are_the_bytes_they_were() {
    let code = codes(&SCENE_CODE);
    let mut bytes = Vec::new();
    for variant in code_variants() {
        for template in [&GEOMETRY, &COLOUR] {
            let text = composed(template, &variant.defines(), &code);
            assert!(text.contains("plain__vertex_end(&vertex);"), "{variant:?}: the code is not placed");
            extend(&mut bytes, variant.bits(), &text);
        }
    }
    let digest = fnv1a64(&bytes);
    println!("scene with code {digest:#018x}");
    assert_eq!(digest, SCENE_WITH_CODE, "a scene text with code and no kind moved");
}

#[test]
fn an_ordinary_meshs_caster_modules_are_the_bytes_they_were_before_the_vertex_seam() {
    let mut bytes = Vec::new();
    for (template, names) in [(&CASTER, &CASTER_NAMES[..]), (&LOCAL_CASTER, &LOCAL_NAMES[..])] {
        for set in 0..1u16 << names.len() {
            let on: Vec<&'static str> =
                names.iter().enumerate().filter(|(at, _)| set & (1 << at) != 0).map(|(_, n)| *n).collect();
            extend(&mut bytes, set, &composed(template, &defines_of(&on), &[]));
        }
    }
    let digest = fnv1a64(&bytes);
    println!("casters {digest:#018x}");
    assert_eq!(digest, CASTERS_ALL, "a caster text of a draw with no kind moved");
}

#[test]
fn an_ordinary_meshs_caster_modules_with_a_materials_code_are_the_bytes_they_were() {
    let code = codes(&CASTER_CODE);
    let mut bytes = Vec::new();
    for (template, sets) in [(&CASTER, &CASTER_CODE_SETS), (&LOCAL_CASTER, &LOCAL_CODE_SETS)] {
        for (at, names) in sets.iter().enumerate() {
            let text = composed(template, &defines_of(names), &code);
            assert!(text.contains("plain__vertex_end(&vertex);"), "{names:?}: the code is not placed");
            extend(&mut bytes, at as u16, &text);
        }
    }
    let digest = fnv1a64(&bytes);
    println!("casters with code {digest:#018x}");
    assert_eq!(digest, CASTERS_WITH_CODE, "a caster text with code and no kind moved");
}
