//! Seam S0c of milestone CM3: the kinds' hooks in the geometry and colour templates. The goldens below were pinned on
//! the templates before they had hooks: a variant with no kind composes to exactly those bytes, so they must never be
//! pinned again for a change that only adds hooks. (Seam S0h pinned the whole texts' two again for the slot markers
//! that left a text with no code, and pinned the texts less their markers on the templates before it: no line of code
//! moved.)
//!
//! Then a kind written here (its chunks as constants) that fills every hook: the geometry and colour modules of a
//! spread of variants composed with it, and with each hook alone where that makes sense, validate with naga (every
//! check, every capability, as `tests/geometry_variants.rs` and `colour_variants.rs`); so do the two casters composed
//! with its caster hooks (render-core's caster resolver gives the same lines as the composer, less empty ones: its own
//! tests compare them).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::fnv1a64;
use render_shader::geometry::GeometryVariant;
use render_shader::kind::{Hook, Hooks};
use render_shader::slots::SLOT_MARKER;
use render_shader::{compose, Define};

/// How many canonical geometry variants there were when the goldens were pinned: those without the crossfade
/// (`GeometryVariant::FADE`, a feature of the template added after them; a variant with the bit off composes to the
/// bytes it did, which is what the goldens show).
const VARIANT_COUNT: usize = 400;
/// FNV-1a 64 over every variant's geometry text, in variant order, each preceded by its bits (2 bytes, LE). Pinned
/// again by seam S0h (from `0x5d08_dc25_8618_b1c9`), for eleven comment lines: see [`GEOMETRY_CODE_DIGEST`].
///
/// All four digests were pinned again by task FX6 (from `0x306f_3c2a_54d3_9105`, `0xa700_ccad_b295_aff5`,
/// `0xdc9a_4852_beb1_e97d` and `0x3a82_49b4_018f_41ed`), for lines of code: `world_normal` is the matrix's cofactors
/// (its note and body, both texts), the geometry fragment names its flags once (`let flags = in.flags;` and its use),
/// the colour texts' `compose_colour` is bounded by the largest half float (its return and its note), and F90 is the
/// material's F0 factor (`surface_f90`, its use and two notes, both texts).
///
/// Seam S3 of milestone CM4 pinned the geometry texts' two again, for the instance's record of 160 bytes (`struct
/// Instance`, the `LIT_*` constants and their notes) and the second UV set's variants with a lightmap, which are new.
/// The temporal upscaler pinned all four again: every variant declares the view's whole record (`struct View`), and reads
/// its material's textures with the view's bias of their levels (`textureSampleBias`, `geometry.wgsl`).
const GEOMETRY_DIGEST: u64 = 0x85d0_1286_2e6c_47ed;
/// The same over every variant's colour text (before seam S0h, `0x7bc1_64d4_ccdb_5341`).
///
/// The colour texts' two digests were pinned again by seam S3 of milestone CM4 (from `0xe137_5088_ad65_3b1d` and
/// `0x7bcb_c1c9_3dce_e445`), which declares the whole frame group and splits the lighting into chunks: what holds there
/// is not the text but the picture (`tests/colour_fragment.rs`: the fragment run over a hundred cases before and after).
/// Then by its task D13a (from `0x102c_f436_0c6b_6dad` and `0xefdf_aba2_808e_cb35`): the environment's chunk has its
/// bodies, and those cases, which have no environment, gave the colours they gave.
///
/// Task D9s of milestone CM4 pinned the same two again (both moved in one merge with D13a) for
/// one chunk, `lighting/local_shadows.wgsl`: the local lights' receiver where a stand-in was. The geometry texts' did
/// not move.
///
/// Task LM pinned the two again: `lighting/lightmap.wgsl`
/// holds its decode, of which these variants, that have no lightmap, get the notes and `lightmap_alone`.
///
/// Task D9a pinned both again: the lights' chunk has its bodies.
/// Task D11c pinned both again: `lighting/screen.wgsl` reads the occlusion and the contact shadows, and the colour
/// pass lets both into the coat's light and the bounced one.
/// Task D13b pinned both again: `lighting/captures.wgsl` reads the reflection probes and the probe volumes.
/// Task D12a pinned both again: `lighting/volumes.wgsl` reads the volumetric fog where a stand-in was.
/// Task D12b pinned both again: `lighting/fog.wgsl` has the closed fogs where stand-ins were, and the suns' light goes
/// through `lighting/clouds.wgsl`; the BRDF table is at level 1. No geometry text moved.
/// Task D9b pinned both again: `lighting/area.wgsl` and `lighting/cookies.wgsl` have their bodies, and `toward_light` asks
/// the first how an area light reaches a point.
/// Pinned again when the lights' three loops became one (register K111): `lighting/lights.wgsl`'s `direct_light` alone.
/// Task D8b3b pinned both again: `lighting/pages.wgsl` and `lighting/page_pools.wgsl` look the virtual shadow maps' pages up,
/// `lighting/screen.wgsl` reads their masks where a stand-in was, and `light_shadow` asks no map of a light's own in a pass
/// that has the pages in its place.
/// Task D8c2 pinned both again: the lights' loop leaves a light of the many lights' table to their pass where it lit the
/// pixel (`lighting/lights.wgsl`), and `lighting/screen.wgsl` adds what it lit. No geometry text moved.
/// Finding K126 pinned both again: the suns' receiver (`lighting/cascades.wgsl`) has their bias, and `lighting/lights.wgsl`
/// gives it the surface's normal. No geometry text moved.
const COLOUR_DIGEST: u64 = 0xc921_104f_6e05_31dd;

/// The geometry digest over the same texts less their slot marker lines (`//@slot <name>`, comments), **computed on
/// the templates as they were before the slots** (seam S0h's base). The slots moved eleven markers under the
/// composer's conditionals, so [`GEOMETRY_DIGEST`] and [`COLOUR_DIGEST`] were pinned again then; these two were not,
/// and never are for a change that adds slots: they show that no line of code moved.
const GEOMETRY_CODE_DIGEST: u64 = 0xb160_2eea_5f37_5135;
/// The same for the colour texts.
const COLOUR_CODE_DIGEST: u64 = 0xad58_ce0a_d1e7_ee05;

fn digest(texts: &[(GeometryVariant, String)]) -> u64 {
    let mut bytes = Vec::new();
    for (variant, text) in texts {
        bytes.extend_from_slice(&variant.bits().to_le_bytes());
        bytes.extend_from_slice(text.as_bytes());
    }
    fnv1a64(&bytes)
}

/// [`digest`] of the texts less their slot marker lines.
fn code_digest(texts: &[(GeometryVariant, String)]) -> u64 {
    let code: Vec<(GeometryVariant, String)> = texts
        .iter()
        .map(|(variant, text)| {
            let mut kept = String::with_capacity(text.len());
            for line in text.split_inclusive('\n') {
                if !line.trim_start().starts_with(SLOT_MARKER) {
                    kept.push_str(line);
                }
            }
            (*variant, kept)
        })
        .collect();
    digest(&code)
}

/// The variants the goldens were pinned over: every one without the crossfade and without the second UV set and the
/// tangents (streams the template reads since task D3′), an object-space normal map and a hashed cutout (that task's
/// too); a variant with none of them composes to the bytes it did.
fn pinned_variants() -> impl Iterator<Item = GeometryVariant> {
    use GeometryVariant as V;
    let since = V::FADE | V::UV2 | V::TANGENT | V::NORMAL_MAP_OBJECT_SPACE | V::ALPHA_HASHED;
    GeometryVariant::all().filter(move |v| v.bits() & since == 0)
}

fn geometry_texts() -> Vec<(GeometryVariant, String)> {
    pinned_variants()
        .map(|v| {
            let text = v
                .compose()
                .unwrap_or_else(|e| panic!("{v:?}: {e}"))
                .into_text();
            (v, text)
        })
        .collect()
}

fn colour_texts() -> Vec<(GeometryVariant, String)> {
    pinned_variants()
        .map(|v| {
            let text = render_shader::colour::compose(v)
                .unwrap_or_else(|e| panic!("{v:?}: {e}"))
                .into_text();
            (v, text)
        })
        .collect()
}

#[test]
fn every_variant_without_a_kind_composes_to_the_text_pinned_before_the_hooks() {
    let geometry = geometry_texts();
    let colour = colour_texts();
    let (g, c) = (digest(&geometry), digest(&colour));
    let (g_code, c_code) = (code_digest(&geometry), code_digest(&colour));
    println!(
        "variants {} geometry {g:#018x} colour {c:#018x} code: geometry {g_code:#018x} colour {c_code:#018x}",
        geometry.len()
    );
    assert_eq!(
        g_code, GEOMETRY_CODE_DIGEST,
        "a line of the geometry texts that is no slot's marker moved"
    );
    assert_eq!(
        c_code, COLOUR_CODE_DIGEST,
        "a line of the colour texts that is no slot's marker moved"
    );
    assert_eq!(
        geometry.len(),
        VARIANT_COUNT,
        "the canonical variants moved"
    );
    assert_eq!(g, GEOMETRY_DIGEST, "the geometry texts moved");
    assert_eq!(c, COLOUR_DIGEST, "the colour texts moved");
}

#[test]
fn composing_with_no_hook_gives_composes_bytes_for_every_variant() {
    for variant in GeometryVariant::all() {
        assert_eq!(
            variant.compose_with(&Hooks::NONE).unwrap().text(),
            variant.compose().unwrap().text(),
            "{variant:?}"
        );
        assert_eq!(
            render_shader::colour::compose_with(variant, &Hooks::NONE)
                .unwrap()
                .text(),
            render_shader::colour::compose(variant).unwrap().text(),
            "{variant:?}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// A kind of the test's own: a vertex stream (an offset and a weight) that moves the position, a fade varying written
// from the weight, a coverage test on it, and a surface that darkens back faces.

const VERTEX_INPUTS: &str = "    @location(8) kind_offset: vec3f,
    @location(9) kind_weight: f32,
";

const VERTEX: &str = "// The test kind's vertex stage.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.previous = (*in).position + (*in).kind_offset * 0.5;
    kind.position = (*in).position + (*in).kind_offset * (*in).kind_weight;
#ifdef NORMAL
    kind.normal = normalize((*in).normal + (*in).kind_offset);
#endif
    return kind;
}
#ifdef KIND_VARYINGS

fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    (*out).kind_fade = in.kind_weight;
}
#endif
";

const VARYINGS: &str = "    @location(13) kind_fade: f32,
";

const COVERAGE: &str = "fn kind_keeps(in: VertexOut) -> bool {
#ifdef KIND_VARYINGS
    return in.kind_fade > 0.5;
#else
    return in.view_z > 0.0;
#endif
}
";

const SURFACE: &str =
    "fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour = (*surface).base_colour * select(0.5, 1.0, front);
}
";

const CASTER_VERTEX: &str = "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + (*in).kind_offset * (*in).kind_weight;
#ifdef NORMAL
    kind.normal = normalize((*in).normal + (*in).kind_offset);
#endif
    return kind;
}
";

/// Every scene hook the test kind fills.
const SCENE_KIND: Hooks = Hooks::NONE
    .with(Hook::VertexInputs, VERTEX_INPUTS)
    .with(Hook::Vertex, VERTEX)
    .with(Hook::Varyings, VARYINGS)
    .with(Hook::Coverage, COVERAGE)
    .with(Hook::Surface, SURFACE);

/// The variants the kind is tried with.
fn spread() -> Vec<GeometryVariant> {
    use GeometryVariant as V;
    [
        0,
        V::NORMAL,
        V::NORMAL | V::UV,
        V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        V::NORMAL | V::TWO_SIDED,
        V::TWO_SIDED,
        V::VERTEX_COLOR,
        V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_GREEN_DOWN,
        // a kind with varyings of its own has no object-space normal map (its matrix rides the kinds' locations)
        V::ALL_BITS & !V::NORMAL_MAP_OBJECT_SPACE,
    ]
    .into_iter()
    .map(V::new)
    .collect()
}

/// Parse, then validate with every check and every capability on.
fn validated(name: &str, text: &str) {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
}

fn geometry_with(variant: GeometryVariant, hooks: &Hooks) -> String {
    variant
        .compose_with(hooks)
        .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
        .into_text()
}

fn colour_with(variant: GeometryVariant, hooks: &Hooks) -> String {
    render_shader::colour::compose_with(variant, hooks)
        .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
        .into_text()
}

#[test]
fn a_kind_filling_every_scene_hook_composes_and_validates_in_both_scene_passes() {
    for variant in spread() {
        for (pass, text) in [
            ("geometry", geometry_with(variant, &SCENE_KIND)),
            ("colour", colour_with(variant, &SCENE_KIND)),
        ] {
            validated(&format!("{pass} {variant:?}"), &text);
            for needle in [
                "    @location(8) kind_offset: vec3f,",
                "    @location(13) kind_fade: f32,",
                "struct KindVertex {",
                "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {",
                "fn kind_bound(in: VertexIn) -> KindVertex {",
                "fn project(vertex: VertexIn, side: u32) -> VertexOut {",
                "    let kind = kind_vertex(&in);",
                "    let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);",
                "    return project(in, SIDE_PLAIN);",
                "fn kind_varyings(",
                "    kind_varyings(in, instance, &out);",
                "fn kind_keeps(in: VertexOut) -> bool {",
                "    return in.kind_fade > 0.5;",
                "    if (!kind_keeps(in)) {",
                "fn kind_surface(",
                "    kind_surface(in, front, &surface);",
            ] {
                assert!(text.contains(needle), "{pass} {variant:?}: no `{needle}`");
            }
            // the colour pass writes no motion
            assert_eq!(text.contains("instance.prev_world, kind.previous);"), pass == "geometry", "{variant:?}");
            assert!(!text.contains("KIND_"), "{pass} {variant:?}");
            assert!(
                !text.contains("fn project(in: VertexIn"),
                "{pass} {variant:?}"
            );
            assert_eq!(
                text.contains("kind.normal = normalize"),
                variant.has(GeometryVariant::NORMAL),
                "{pass} {variant:?}: the chunk's own conditional"
            );
            // the template reads no bound instance of its own under a kind: only `kind_bound` does, for the kind
            assert_eq!(text.matches("instances[in.instance]").count(), 1, "{pass} {variant:?}");
        }
    }
}

#[test]
fn each_hook_alone_composes_and_validates() {
    let alone = [
        ("coverage", Hooks::NONE.with(Hook::Coverage, COVERAGE)),
        ("surface", Hooks::NONE.with(Hook::Surface, SURFACE)),
        (
            "vertex inputs and vertex",
            Hooks::NONE
                .with(Hook::VertexInputs, VERTEX_INPUTS)
                .with(Hook::Vertex, VERTEX),
        ),
        (
            "vertex inputs, vertex and varyings",
            Hooks::NONE
                .with(Hook::VertexInputs, VERTEX_INPUTS)
                .with(Hook::Vertex, VERTEX)
                .with(Hook::Varyings, VARYINGS),
        ),
    ];
    for variant in spread() {
        for (name, hooks) in &alone {
            for (pass, text) in [
                ("geometry", geometry_with(variant, hooks)),
                ("colour", colour_with(variant, hooks)),
            ] {
                validated(&format!("{name}: {pass} {variant:?}"), &text);
                for hook in Hook::ALL {
                    if let Some(chunk) = hooks.get(hook) {
                        let first = chunk.lines().find(|l| !l.starts_with("//")).unwrap();
                        assert!(text.contains(first), "{name}: {pass} {variant:?}: {hook:?}");
                    }
                }
                assert_eq!(
                    text.contains("kind_keeps"),
                    hooks.get(Hook::Coverage).is_some(),
                    "{name}: {pass}"
                );
                assert_eq!(
                    text.contains("kind_surface"),
                    hooks.get(Hook::Surface).is_some(),
                    "{name}: {pass}"
                );
                assert_eq!(
                    text.contains("kind_varyings"),
                    hooks.get(Hook::Varyings).is_some(),
                    "{name}: {pass}"
                );
            }
        }
    }
}

/// The casters' kind: its vertex stream and its caster vertex stage.
const CASTER_KIND: Hooks = Hooks::NONE
    .with(Hook::VertexInputs, VERTEX_INPUTS)
    .with(Hook::CasterVertex, CASTER_VERTEX);

const CASTER: &str = include_str!("../../../shaders/caster.wgsl");
const LOCAL_CASTER: &str = include_str!("../../../shaders/local_caster.wgsl");

/// `text` composed for `names` and the hooks `hooks` fills (the composer drops the lines render-core's resolver
/// empties; otherwise the two give the same lines).
fn caster_with(module: &str, text: &str, names: &[&str], hooks: &Hooks) -> String {
    let mut defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
    for hook in Hook::ALL {
        if hooks.get(hook).is_some() {
            defines.push(Define::on(hook.define()));
        }
    }
    compose(module, text, &defines, hooks)
        .unwrap_or_else(|e| panic!("{module} {names:?}: {e}"))
        .into_text()
}

#[test]
fn the_casters_with_a_kinds_caster_hooks_compose_and_validate() {
    let cascades: [&[&str]; 5] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL", "CLAMP", "FADE", "FRAGMENT"],
        &["CUTOUT", "CLAMP", "FADE", "FRAGMENT"],
    ];
    let local: [&[&str]; 5] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL"],
        &["CUTOUT", "FADE", "FRAGMENT"],
    ];
    for (module, text, sets) in [
        ("caster", CASTER, cascades),
        ("local_caster", LOCAL_CASTER, local),
    ] {
        for names in sets {
            let hooked = caster_with(module, text, names, &CASTER_KIND);
            validated(&format!("{module} {names:?}"), &hooked);
            for needle in [
                "    @location(8) kind_offset: vec3f,",
                "struct KindVertex {",
                "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {",
                "fn kind_bound(in: VertexIn) -> KindVertex {",
                "fn project(vertex: VertexIn, side: u32) -> VertexOut {",
                "    let kind = kind_vertex(&in);",
                "    let world = kind.world;",
                "    return project(in, SIDE_MIRRORED);",
            ] {
                assert!(hooked.contains(needle), "{module} {names:?}: no `{needle}`");
            }
            assert!(!hooked.contains("KIND_"), "{module} {names:?}");
            // the template reads no bound matrix or crossfade of its own under a kind: only `kind_bound` does
            assert_eq!(hooked.matches("worlds[in.instance]").count(), 1, "{module} {names:?}");
            assert_eq!(
                hooked.matches("fades[in.instance]").count(),
                usize::from(names.contains(&"FADE")),
                "{module} {names:?}"
            );
            assert_eq!(
                hooked.contains("out.fade = bitcast<f32>(kind.tags.y);"),
                names.contains(&"FADE"),
                "{module} {names:?}"
            );
            // the vertex stream alone: no caster vertex stage, the plain `project`
            let inputs = Hooks::NONE.with(Hook::VertexInputs, VERTEX_INPUTS);
            let streamed = caster_with(module, text, names, &inputs);
            validated(&format!("{module} {names:?}, inputs alone"), &streamed);
            assert!(streamed.contains("fn project(in: VertexIn, world: mat4x4f)"));
            assert!(!streamed.contains("kind_vertex") && !streamed.contains("KindVertex"));
            // the scene passes' own hooks leave the casters as they are
            let scene_only = Hooks::NONE
                .with(Hook::Vertex, VERTEX)
                .with(Hook::Varyings, VARYINGS)
                .with(Hook::Coverage, COVERAGE)
                .with(Hook::Surface, SURFACE);
            assert_eq!(
                caster_with(module, text, names, &scene_only),
                caster_with(module, text, names, &Hooks::NONE),
                "{module} {names:?}"
            );
        }
    }
}

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

/// The handedness under a kind (the vertex seam's decision): the entry points that split a range by handedness hand
/// `project` the side they draw and read no matrix; `project` tests the matrix the kind's vertex is placed by, after
/// the kind has said it, and a vertex of the other side is left out with the ones the kind leaves out. So a kind
/// that places its own records is split by its own instance's matrix, not by the one bound at the instance index.
/// Without a kind the entry points test the bound matrix, as before.
#[test]
fn under_a_kind_a_range_is_split_by_the_handedness_of_the_kinds_own_matrix() {
    const SPLIT: &str = "    if (kind.left_out || (side != SIDE_ALL && (handedness(kind.world) < 0.0) != (side == SIDE_MIRRORED))) {
        return left_out();
    }";
    let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV);
    let caster = ["NORMAL", "FADE", "FRAGMENT"];
    for (name, text, plain) in [
        ("geometry", geometry_with(variant, &SCENE_KIND), geometry_with(variant, &Hooks::NONE)),
        ("colour", colour_with(variant, &SCENE_KIND), colour_with(variant, &Hooks::NONE)),
        ("caster", caster_with("caster", CASTER, &caster, &CASTER_KIND), caster_with("caster", CASTER, &caster, &Hooks::NONE)),
        (
            "local_caster",
            caster_with("local_caster", LOCAL_CASTER, &caster, &CASTER_KIND),
            caster_with("local_caster", LOCAL_CASTER, &caster, &Hooks::NONE),
        ),
    ] {
        let project = function(&text, "project");
        let (said, split) = (project.find("let kind = kind_vertex(&in);").expect("the kind's vertex"), project.find(SPLIT));
        assert!(split.is_some_and(|split| said < split), "{name}: the split is not by the kind's matrix");
        // nothing of the vertex is read before the split but the kind's own word
        assert!(split.unwrap() < project.find("in.position = kind.position;").expect("the kind's position"), "{name}");
        assert_eq!(text.matches("handedness(").count(), 2, "{name}: the function, and the one test");
        for (entry, side) in [("vertex_all", "SIDE_ALL"), ("vertex_plain", "SIDE_PLAIN"), ("vertex_mirrored", "SIDE_MIRRORED")] {
            let body = function(&text, entry);
            assert!(body.ends_with(&format!("{{\n    return project(in, {side});")), "{name} {entry}: {body}");
            // without a kind: the bound instance's matrix, tested by the entry point
            let bound = function(&plain, entry);
            assert_eq!(bound.contains("handedness("), entry != "vertex_all", "{name} {entry}");
            assert!(bound.contains("[in.instance]"), "{name} {entry}");
        }
        assert!(!plain.contains("SIDE_"), "{name}");
    }
}
